/**
 * Bookmeter links to the listing readers use (design `bookmeter-listings.md`; asked by the user
 * 2026-11-25, plan approved the same day): Bookmeter keeps a listing per edition (paperback,
 * Kindle版, sometimes two), and many saved `bookmeter` ids were the first listing the search
 * showed, not the one readers log. One pass over the saved ids, with its own Off / Preview / On
 * (bookmeter_listing_state, cleanup.db v35).
 *
 * Phases, each resumable (cursors and rows in cleanup.db), in slices of about 25 ms:
 *   search  every book with a saved id (the reader's snapshot) queued under its first author;
 *           each author's listings read page by page ("recommended": by registrations) through
 *           the fetch queue at Bookmeter's own pace, behind everything else, until the counts
 *           fall under the lowest saved listing among the author's books (at most
 *           `bookmeterAuthorPages` pages). Second look (bookmeter-listings.md 8): this replaces the
 *           author-field search, whose keyword Bookmeter ignores; the AI check's ids are looked at
 *           like the others (user's decision 2). Books whose identifiers are the user's are never
 *           looked at.
 *   pick    once the author's walk ends: the book's listings from every stored search (stage
 *           4's, More Bookmeter's Q1/Q2) and the author's pages, judged as acceptBookmeter judges
 *           a match (judgeBookmeter: today's checks, the chosen rules, the comic and adaptation
 *           guards) plus every other listing of the same book (bookmeter-same.ts, once the book's
 *           own listing is known), and the most registered of them. The saved id changes only to
 *           a listing with more registrations, or when the saved one is a comic or an adaptation
 *           of a text book and this book's own listing was found. An adaptation with nothing
 *           better is listed.
 *   propose one identifiers proposal per changed book under this pass's analysis id: the reader's
 *           current identifiers with only `bookmeter` replaced (every other id byte for byte;
 *           stage 2's write path writes the set only while Calibre still holds the old one).
 *   spot    50 changes drawn by hash; the user marks each one. On needs every one marked and
 *           none wrong.
 *   write   On only: the proposals made again from the reader's current snapshot, then written
 *           through stage 4's field batches (Undo per batch).
 *
 * Never: a book whose identifiers are the user's is touched, a change the user undid is proposed
 * again, an identifier other than `bookmeter` is added, changed or removed.
 */
import { repairTookOff } from '../data-repair';
import { isEmptyLook } from '../pipeline/empty-look';
import type Database from 'better-sqlite3';
import { proposalCountsByPrefix, proposalCountsByState } from '../proposal-counts';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import { loadGold, mapLabeledIds } from '../stage2-gate';
import type { Stage2Batches } from '../stage2-batches';
import { getSettings } from '../settings';
import { bookmeterAnswers, type BookmeterFacts, type Stage4Analysis } from './analysis';
import {
  COMIC_LABEL,
  audioListing,
  listingPageAudio,
  type ListingAudio,
  judge,
  mainTitle,
  novelListingForComic,
  type Gold,
} from './bookmeter-rules';
import { otherSplit } from '../series-links/natively-series';
import { compareIds, listingIds } from './bookmeter-proof';
import { listingText, sameBook } from './bookmeter-same';
import { nfkc } from './ref-text';
import { listingPagePublisher, ownPublisher } from './listing-publisher';
import type { FetchQueue } from './queue';
import {
  BOOKMETER_AUTHOR_SEARCH_KEY,
  BOOKMETER_SEARCH_KEY,
  authorWalkGoesOn,
  walkPagesLeft,
  bookListings,
  bookmeterAuthor,
  bookmeterAuthorPage,
  bookmeterListingSearch,
  bookmeterStoresUrl,
  judgeBookmeter,
  mostRegistered,
  parseBookmeterSearch,
  type BookListing,
  type BookmeterBook,
  type BookmeterGuard,
  type BookmeterHit,
} from './store-links';
import { found, listDb } from '../list-search';

export const BL_PHASES = ['search', 'propose', 'spot', 'write', 'done'] as const;
export type BlPhase = (typeof BL_PHASES)[number];
export type BlMode = 'off' | 'analyse' | 'on';
/**
 * A book's outcome: search (its new search is open), keep (the saved id is the most registered
 * listing that is the book), change (a listing with more registrations, or the saved one is not
 * the book), adaptation (the saved id is a comic or an adaptation and no listing of the book was
 * found: listed, never changed), unseen (the saved listing was in none of the answers: its count
 * is unknown, so nothing is changed), unsearched (Bookmeter answered the book's search "not
 * found" (404/410): listed, nothing changed, asked again by "Look again from the start"), ai (the
 * AI check chose the saved id: kept), nofacts (stage 4's answers for the book are gone), yours
 * (the user's identifiers). A search Bookmeter refuses (busy, blocked, errors) never decides a
 * book: it is asked again until it is answered (user, 2026-11-25: a book quietly left with its
 * wrong link is a wrong link).
 */
export type BlState =
  | 'search'
  | 'keep'
  | 'change'
  | 'adaptation'
  | 'unseen'
  | 'unsearched'
  | 'ai'
  | 'nofacts'
  | 'yours';

/** The spot check: this many changes, and On only with none of them wrong (as More direct links). */
export const BL_SPOT_SIZE = 50;
export const BL_SPOT_MAX_WRONG = 0;
/** The pass's requests wait behind everything else (labeled books' at -3, the others' at -4). */
export const BL_PRIORITY = -3;

const SLICE_MS = 25;
/**
 * The search step's rules. 2: a refused search is asked again, never decided from the stored
 * answers (a run of version 1 starts again by itself). 3 (bookmeter-listings.md 8, second look):
 * the author's listings page by page instead of the author-field search (Bookmeter ignores its
 * keyword), every listing of the same book (bookmeter-same.ts), and the AI check's ids looked at
 * like the others (user's decision 2).
 */
export const BL_SEARCH_VERSION = 3;
/** The waiter of an author walk's page (bookmeter_listing_waiters.calibre_uuid): '@' + author. */
export const AUTHOR_WAITER = '@';
/** The wait before a refused search is put back in line: 10 min, doubled each time, at most 2 h. */
export function refusedWaitMs(retries: number): number {
  return Math.min(2 * 3600_000, 10 * 60_000 * 2 ** Math.max(0, retries - 1));
}
const ANALYSIS_PREFIX = 'bookmeter-listing:';
export const listingAnalysisId = (run: number): string => `${ANALYSIS_PREFIX}${run}`;
/**
 * The daily pass (one pipeline P3): the card's own search and pick for the books a new-arrivals
 * run added (and, once, every book with a saved id the card's run never looked at). Its rows
 * are under `<library>#new`; its changes under `bookmeter-listing:new:<run>`. Every book of
 * each such book's first author is queued with it, so an author's walk stops where the card's
 * whole-library run stops it; a change is proposed only for the pass's own books.
 */
export const BL_NEW_KEY = '#new';
const NEW_PREFIX = `${ANALYSIS_PREFIX}new:`;
/**
 * The rules' version (this pass's pick and store-links.ts / bookmeter-same.ts behind it). The
 * daily pass writes only while the card is On and the version the user passed a whole-library
 * spot check under is this one (bookmeter_listing_state.approved_rules);
 * tests/pipeline-p3.test.ts pins the rule files to it.
 */
export const BL_RULES_VERSION = 8;

/** Calibre's マンガ and 画像のみ tags, for decideListing. */
/** A 読書メーター listing another, different book of the library holds (see `decideListing`). */
const heldListing = (a: Stage4Analysis, lib: string, uuid: string): ((id: string) => boolean) => {
  const held = a.heldElsewhere(lib, uuid);
  return (id) => held('bookmeter', id);
};

const mangaOf = (f: BookmeterFacts): { mangaTag: boolean; pictureTag: boolean } => {
  const tags = Array.isArray(f.book.tags) ? f.book.tags : [];
  return { mangaTag: tags.includes('マンガ'), pictureTag: tags.includes('画像のみ') };
};

export const bookmeterUrl = (id: string): string => `https://bookmeter.com/books/${id}`;

// ---------------------------------------------------------------- the pick (pure)

/** A listing as the pass keeps it (evidence and the page). */
export interface BlListing {
  id: string;
  title: string;
  authors: string[];
  registrations: number | null;
}

export interface BlDecision {
  state: 'keep' | 'change' | 'adaptation' | 'unseen';
  /** The saved listing as the answers show it (null: in none of them). */
  saved: BlListing | null;
  /** The listing the book's link goes to (change), or the best one found (keep). */
  pick: BlListing | null;
  /** Why the saved listing is not this book's (a guard), when that decided it. */
  savedGuard: BookmeterGuard | null;
  /** How many listings were judged to be this book. */
  listings: number;
  /** How the pick was found to be this book: the checks' tier or the same-book form. */
  via?: BookListing['via'] | null;
  /** A more registered listing left alone: another publisher's edition, or not proven otherwise. */
  otherPublisher?: BlListing;
}

type ListingOpts = {
  mangaTag?: boolean;
  pictureTag?: boolean;
  /**
   * The listing another book of the library holds that is not this book by the shared ids' own
   * test (`Stage4Analysis.heldElsewhere`: one series number, stage 3's text answer, the title
   * with editions aside), as stage 4, More Bookmeter matches and store links already refuse it.
   */
  held?: (id: string) => boolean;
  /**
   * Whether a listing is proven the edition's own by its stored store list
   * (`BookmeterListings.soldFor`): true when a store sells it and it names no id against the
   * book's own, false when it names no store (a listing a reader made, 読書メーター's
   * 「オリジナル本」) or another book's id, null when a list it needs was never read. Asked only
   * before a revised edition is put on its edition's listing whatever the counts.
   */
  sold?: (id: string) => boolean | null;
  /**
   * A 「[N巻] …」 listing's own page (`BookmeterListings.audioFor`, bookmeter-rules.ts
   * `listingPageAudio`): KADOKAWA's, 小学館's and Kラノベブックス' own e-book listings are titled as
   * Audible titles its audiobooks (2026-12-22). A listing whose page proves it a book's is judged
   * like any other; one whose page is not read yet stays an audiobook's, as before.
   */
  audio?: ListingAudio;
  /**
   * Whether a listing is the book's own publisher's edition (listing-publisher.ts, by the
   * listings' own pages; `BookmeterListings.publisherFor`): false when it is not proven so, null
   * while a page it needs is not read. Asked only about a listing the link would move to.
   */
  publisher?: (
    pick: BlListing,
    saved: BlListing | null,
    guard: BookmeterGuard | null,
  ) => boolean | null;
};

const listingOf = (h: BookmeterHit): BlListing => ({
  id: h.id,
  title: h.title,
  authors: h.authors,
  registrations: typeof h.registrations === 'number' ? h.registrations : null,
});

const regOf = (h: { registrations?: number | null }): number =>
  typeof h.registrations === 'number' && h.registrations >= 0 ? h.registrations : -1;

/**
 * One book's saved Bookmeter id against its listings (the answers merged: the first appearance
 * keeps Bookmeter's order, the last answer that shows a listing gives its count). The rule
 * (user, 2026-11-25): among the listings that are this book, the one with the most registrations.
 */
export function decideListing(
  saved: string,
  hits: BookmeterHit[],
  book: BookmeterBook,
  opts: ListingOpts = {},
): BlDecision {
  if (opts.audio) book = { ...book, listingAudio: opts.audio };
  // A comic: Calibre's マンガ tag (stage 4 decides many tagged manga a picture book,
  // 'image-only', and the comic guards below it only know 'manga'), or stage 4's format unless
  // Calibre tags the book 画像のみ (an art book filed under a comics label: 三嶋くろね画集).
  const comic = !!opts.mangaTag || (book.chosen?.fmt === 'manga' && !opts.pictureTag);
  const j = judgeBookmeter(hits, book);
  // Second look (bookmeter-listings.md 8): today's checks, plus every other listing of the same
  // book once the book's own listing is known (a listing the checks take, or the saved one).
  const si = hits.findIndex((h) => h.id === saved);
  const savedHit = si >= 0 ? hits[si] : null;
  // An audiobook's listing is one whatever its title agrees with: the saved one is told by its
  // own title, also where today's checks would not have taken it.
  const savedGuard: BookmeterGuard | null =
    si >= 0
      ? (j.guard[si] ?? (savedHit && audioListing(savedHit, book.listingAudio) ? 'audio' : null))
      : null;
  // A translated book's saved listing names its imprint: a listing of another imprint, or of
  // none, may be another translation (夜間飛行 of 光文社古典新訳文庫 → PHP研究所's, 2026-12-20).
  const savedLabel =
    savedHit && savedGuard === null && translatedBook(book) ? listingLabel(savedHit.title) : '';
  const listings = bookListings(hits, book, j, saved).filter(
    (l) =>
      l.hit.id === saved ||
      !(
        audioListing(l.hit, book.listingAudio) ||
        (comic && textListingForComic(l.hit, savedHit, book)) ||
        (l.via === 'reading' && latinBeforeNumber(l.hit.title, book.title)) ||
        (savedLabel !== '' && listingLabel(l.hit.title) !== savedLabel)
      ),
  );
  if (savedHit && (savedGuard === null || savedGuard === 'audio'))
    listings.push(
      ...kanjiNumberListings(hits, book, j, savedHit, listings).filter(
        (l) => savedLabel === '' || listingLabel(l.hit.title) === savedLabel,
      ),
    );
  // The book's own listing is known (a listing the checks take, or the saved one): the listings
  // a store's tag before the title hid from the checks join the pick.
  if (
    j.tier.some((t) => t !== null) ||
    (savedHit && (savedGuard === null || savedGuard === 'audio'))
  )
    listings.push(
      ...leadingTagListings(hits, book, j, listings).filter(
        (l) =>
          !(comic && textListingForComic(l.hit, savedHit, book)) &&
          (savedLabel === '' || listingLabel(l.hit.title) === savedLabel),
      ),
    );
  // A revised edition keeps its own listing (the user, 2026-12-22: "it keeps its own listing,
  // not another books listing"): for a book whose own title names one (改訂版, 新版, 完全版 …),
  // only the listings that name that edition are the book; with none of them among the
  // listings the book keeps its saved one. A saved listing that lacks the word (the card moved
  // 25 such books to the earlier edition's on 2026-11-26 and 12-20) goes back to the edition's.
  // The book's own titles are stage 4's decided one and Calibre's: the decided title may drop an
  // edition word Calibre's keeps (美少女戦士セーラームーン 完全版（4） was decided without it and
  // offered 新装版's volume 4, manga-library's look of 2026-12-22).
  const titles = `${book.title} ${book.chosen?.calTitle ?? ''}`;
  // A comic never moves to an edition cut into other volumes (the same look: 【愛蔵版】新世紀
  // エヴァンゲリオン（6） of 7 to the ordinary volume 6 of 14, 新装版 2001夜物語 to the first
  // edition's): the same number of two such editions is not the same book. Holds only.
  const own = comic
    ? listings.filter((l) => l.hit.id === saved || !otherSplit(titles, l.hit.title))
    : listings;
  const edition = revisedEdition(titles);
  const named = edition.length > 0 ? own.filter((l) => namesEdition(l.hit.title, edition)) : [];
  const whole = edition.length > 0 && named.length > 0 ? named : own;
  // A link never moves to another publisher's edition (the user, 2026-12-24: "Keep its own
  // listing"; 青春の源流 of 角川文庫 was offered 講談社's hardcover): the next most registered
  // listing is judged in its place, and with none left the book keeps the one it has. Undecided
  // while a page the proof needs is not read: the book keeps its listing until it is.
  let refused: BlListing | undefined;
  for (let pool = whole; ; ) {
    const d = pickFrom(pool);
    if (d.state !== 'change' || !d.pick || !opts.publisher)
      return refused ? { ...d, otherPublisher: refused } : d;
    const own = opts.publisher(d.pick, d.saved, savedGuard);
    if (own) return refused ? { ...d, otherPublisher: refused } : d;
    refused ??= d.pick;
    if (own === null) return { ...d, state: 'keep', pick: d.saved, otherPublisher: refused };
    const id = d.pick.id;
    pool = pool.filter((l) => l.hit.id !== id);
  }

  function pickFrom(pool: BookListing[]): BlDecision {
    const offEdition = named.length > 0 && !!savedHit && !namesEdition(savedHit.title, edition);
    const taken = pool.map((l) => l.hit);
    const best = mostRegistered(taken);
    const out = (state: BlDecision['state'], pick: BookmeterHit | null): BlDecision => ({
      state,
      saved: savedHit ? listingOf(savedHit) : null,
      pick: pick ? listingOf(pick) : null,
      savedGuard,
      listings: taken.length,
      via: pick ? (listings.find((l) => l.hit === pick)?.via ?? null) : null,
    });
    if (!best) return out(savedGuard ? 'adaptation' : 'keep', null);
    if (best.id === saved) return out('keep', best);
    // Never a listing another book of the library holds (2026-12-22: 三国志 02 桃園の巻, ゴマブックス'
    // digital part of 11, had been moved to 「三国志 (2) (吉川英治歴史時代文庫 34)」, the listing the
    // library's own 三国志（二） of that 8-volume edition holds: an edition split another way prints
    // the same number). Held only: the book keeps its saved listing, nothing else is picked.
    if (opts.held?.(best.id)) return out('keep', savedHit);
    // No listing names the book's revised edition: never another edition's in its place.
    if (edition.length > 0 && named.length === 0 && savedHit && savedGuard === null)
      return out('keep', savedHit);
    // Whatever the counts, so only to a listing its store list proves: one a reader made up may be
    // titled anything (新版 放浪記 and 新版 遠野物語's, 26 and 6 registered, 2026-12-22), one that
    // names another Kindle id or ISBN than the book's may be a later revision (改訂第２版), and one
    // whose list was never read is not proven either. The most registered of the edition's that
    // passes; else the book stays where it is.
    if (offEdition) {
      let rest = taken;
      for (let pick: BookmeterHit | null = best; pick; pick = mostRegistered(rest)) {
        const at = pick;
        if (opts.held?.(at.id)) break;
        const sold = opts.sold ? opts.sold(at.id) : true;
        if (sold === true) return out('change', at);
        if (sold === null) break;
        rest = rest.filter((h) => h !== at);
      }
      return out('keep', savedHit);
    }
    // The saved listing is a comic, an adaptation or an audiobook's: the book's own listing. A
    // comic's saved listing set aside as a novel's only for its imprint (「双葉文庫」 is a comic
    // imprint too) is left for a listing that credits one of the book's authors it does not (the
    // artist of the comic of a novel); without that it is judged by registrations like any other.
    if (savedGuard && (savedGuard !== 'novel' || !savedHit || creditsMore(best, savedHit, book)))
      return out('change', best);
    if (!savedHit || regOf(savedHit) < 0 || regOf(best) < 0) return out('unseen', best);
    return out(regOf(best) > regOf(savedHit) ? 'change' : 'keep', best);
  }
}

/**
 * The words that say a book is a revised edition: other content than the edition before it. A
 * 新装版, 文庫版, 特装版 or 電子版 is the same text in another dress and stays one book with its
 * work (decision 1).
 */
/**
 * A listing's store list read for whether a store sells it: true with at least one store named,
 * false with none, null when the answer is not a store list.
 */
export function storeListSold(body: Buffer | string): boolean | null {
  try {
    const res = (
      JSON.parse(typeof body === 'string' ? body : body.toString('utf8')) as {
        resources?: unknown;
      }
    )?.resources;
    return Array.isArray(res) ? res.length > 0 : null;
  } catch {
    return null;
  }
}

const REVISED_WORDS = /新装改訂版|増補改訂版|改訂新版|改訂版|増補版|改版|新版|完全版|決定版/gu;

/** The revised-edition words a title names (the longest first: 新装改訂版 is not 改訂版). */
export function revisedEdition(title: string): string[] {
  return [...new Set(nfkc(title).match(REVISED_WORDS) ?? [])].sort();
}

/** The listing names every revised-edition word of the book's title. */
function namesEdition(listing: string, edition: string[]): boolean {
  const has = revisedEdition(listing);
  return edition.every((w) => has.includes(w));
}

/** A listing's authors as one key (「糸杉柾宏,まじかり」; spaces and ・ aside). */
const creditKey = (s: string): string => nfkc(s).replace(/[\s・･]/gu, '');

/** `pick` credits one of the book's authors that `saved` does not. */
function creditsMore(pick: BookmeterHit, saved: BookmeterHit, book: BookmeterBook): boolean {
  const p = creditKey((pick.authors ?? []).join(','));
  const s = creditKey((saved.authors ?? []).join(','));
  return book.authors.some((a) => {
    const k = creditKey(a);
    return k.length >= 2 && p.includes(k) && !s.includes(k);
  });
}

/** A listing's imprint, the stores' own format words aside (「羅生門（kindle）」 names none). */
const imprintOf = (title: string): string => {
  const label = listingLabel(title);
  return /^(?:kindle|キンドル|電子書籍|電子版|ebook)/iu.test(label) ? '' : label;
};

/**
 * A text book's listing offered to a comic (2026-12-21, manga-library's first look: 13 of 143
 * changes). Two kinds, both the work the comic is drawn from, with many more registrations:
 * a listing under a novel's imprint and no comic's (「破戒 (新潮文庫)」 for まんがで読破's 破戒; the
 * guard in judgeBookmeter knows it only for books stage 4 decided 'manga'), and, for a comic
 * whose saved listing names a comic imprint, a listing that names no imprint at all (「こころ」,
 * 「武士道」, 「異世界のんびり農家 08」: the novel's; a search result has only its title to tell
 * by). A listing under another imprint that is no novel's stays (アフタヌーンKC, 少年マガジンKC).
 */
export function textListingForComic(
  hit: BookmeterHit,
  savedHit: BookmeterHit | null,
  book: BookmeterBook,
): boolean {
  const own = (book.own ?? []).filter((t): t is string => typeof t === 'string');
  const titles = [book.title, ...own];
  if (
    novelListingForComic(hit.title, titles) ||
    (hit.listTitle !== undefined && novelListingForComic(hit.listTitle, titles))
  )
    return true;
  return (
    !!savedHit &&
    COMIC_LABEL.test(nfkc(savedHit.title)) &&
    !COMIC_LABEL.test(nfkc(hit.title)) &&
    imprintOf(hit.title) === ''
  );
}

/**
 * A book whose authors are all written in katakana or Latin letters: a translated work (or a pen
 * name, for which the hold below only keeps a link where it is). Its editions of other imprints
 * are other translations as often as not, and a search result does not name the translator.
 */
export function translatedBook(book: Pick<BookmeterBook, 'authors'>): boolean {
  return (
    book.authors.length > 0 &&
    book.authors.every((a) => /^[\p{Script=Katakana}ー・=＝.\sA-Za-z]+$/u.test(nfkc(a).trim()))
  );
}

/** A word that only marks the volume (Vol.2, Episode 3), not a name. */
const VOLUME_WORD =
  /^(?:vol|volume|no|ep|episode|part|act|file|folder|stage|chapter|level|lv|case|season)$/iu;

/**
 * Latin words standing between the title and its volume number that the book's own title lacks
 * (「私の推しは悪役令嬢。-Revolution-(2) (一迅社ノベルス)」 for the e-book 「私の推しは悪役令嬢。2」:
 * the print edition retitled, 3 volumes of 323 pages against 5 of 457; 「機動戦士ガンダム THE
 * ORIGIN (1)」 for 「機動戦士ガンダムⅠ」): the shared check reads them as a ruby reading. A link is
 * never moved to such a listing (2026-12-20; the saved link is left as it is). A reading or an
 * English subtitle after the number (「半分の月がのぼる空2 waiting for the half-moon」) is not this.
 */
export function latinBeforeNumber(listing: string, bookTitle: string): boolean {
  let t = nfkc(listing).trim();
  // The trailing label (「(一迅社ノベルス)」), never the number's own brackets.
  for (;;) {
    const m = /\s*\(([^()]*)\)\s*$/u.exec(t);
    if (!m || /^[0-9]+$/u.test(m[1].trim())) break;
    t = t.slice(0, m.index).trim();
  }
  const m = /([A-Za-z]{3,})[\s\-‐―─~・.!?]*[([〈<]?\s*[0-9]+\s*[)\]〉>]?\s*巻?$/u.exec(t);
  if (!m || VOLUME_WORD.test(m[1])) return false;
  return !nfkc(bookTitle).toLowerCase().includes(m[1].toLowerCase());
}

const KANJI_NUMBER = /([(（])\s*([一二三四五六七八九十]{1,3})\s*([)）])/gu;
const KANJI_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 「（十二）」 as 「(12)」: a kanji number standing alone in brackets, written as its digits. */
export function kanjiParensAsDigits(t: string): string {
  return t.replace(KANJI_NUMBER, (_m, open: string, k: string, close: string) => {
    let v = 0;
    let cur = 0;
    for (const ch of k) {
      if (ch === '十') {
        v += (cur || 1) * 10;
        cur = 0;
      } else cur = KANJI_DIGITS[ch] ?? 0;
    }
    return `${open}${v + cur}${close}`;
  });
}

/** A listing's imprint: its last bracket that is no number, its code and marks aside. */
export function listingLabel(title: string): string {
  const groups = [...nfkc(title).matchAll(/\(([^()]*)\)/gu)].map((m) => m[1].trim());
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i].replace(/(?:\s+\S{1,2})?\s+[0-9][0-9-]*$/u, '').replace(/[・･\s]/gu, '');
    if (g.length >= 2 && !/^[0-9一二三四五六七八九十上中下]+$/u.test(g)) return g;
  }
  return '';
}

/** The words after a title's last number (its volume's subtitle), as a key; '' when none. */
function afterNumber(title: string): string {
  const t = listingText(kanjiParensAsDigits(title));
  const all = [...t.matchAll(/[0-9]+/gu)];
  const last = all[all.length - 1];
  if (!last) return '';
  return t.slice(last.index + last[0].length).replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * Listings that are the book once a kanji number alone in brackets is read as its digits
 * (三国志（二） = 三国志 (2)), which the shared check does not do: the card took another
 * edition's 「新装版 三国志(二)」 (5 volumes) for 三国志（二） of 吉川英治歴史時代文庫 (8) and
 * never saw that edition's own 「三国志 (2)」 (2026-12-16). Taken only with a second sign that it
 * is the same volume, because two editions may cut a work into different volumes: the saved
 * listing's own imprint, or the same subtitle after the number. Without one, measured on a copy
 * of 2026-12-15, it took 風と共に去りぬ（一） (岩波文庫, 6 volumes) to 新潮文庫's (1) of 5 and
 * 存在と時間1 (古典新訳文庫, 8) to 岩波文庫's (一) of 4. Only the title as written; never a
 * listing a guard set aside.
 */
function kanjiNumberListings(
  hits: BookmeterHit[],
  book: BookmeterBook,
  j: ReturnType<typeof judgeBookmeter>,
  savedHit: BookmeterHit,
  have: BookListing[],
): BookListing[] {
  const marked = (t: string) => /[(（]\s*[一二三四五六七八九十]{1,3}\s*[)）]/u.test(t);
  const own = (book.own ?? [book.title]).filter((t): t is string => typeof t === 'string');
  const sb = {
    title: kanjiParensAsDigits(book.title),
    authors: book.authors,
    series: book.chosen?.series ?? null,
    fmt: book.chosen ? book.chosen.fmt : undefined,
    own: own.map(kanjiParensAsDigits),
    audio: book.listingAudio,
  };
  const label = listingLabel(savedHit.title);
  const sub = afterNumber(book.title);
  const out: BookListing[] = [];
  hits.forEach((h, i) => {
    if (j.tier[i] !== null || j.guard[i] !== null || have.some((l) => l.hit === h)) return;
    if (!marked(h.title) && !marked(book.title)) return;
    const s = sameBook({ ...h, title: kanjiParensAsDigits(h.title) }, sb);
    if (s.fails.length !== 0 || s.how !== 'as-written') return;
    const sameLabel = label !== '' && listingLabel(h.title) === label;
    const sameSubtitle = [...sub].length >= 3 && afterNumber(h.title) === sub;
    if (sameLabel || sameSubtitle) out.push({ hit: h, via: 'as-written' });
  });
  return out;
}

/**
 * A store's tag before a listing's title that is no part of the title: TOブックス's 「【小説N巻】」
 * (the form and the count through the whole series), 「【文庫】」, and ポプラ文庫's label code
 * 「([も]3-1)」, which the same listing prints again in its trailing label. Never a bracket that is
 * the title itself (「【推しの子】」) or names an edition of its own (「【TOジュニア文庫】」, 「【合本版】」).
 */
const LEADING_TAG =
  /^\s*(?:【(?:小説|文庫)\s*(?:[0-9]+\s*巻)?】|\(P?\[[ぁ-ん]\][0-9]+-[0-9]+\))\s*/u;

/** The listing's title without a store's tag before it (the title itself when it has none). */
export function dropLeadingTag(title: string): string {
  const t = nfkc(title);
  const s = t.replace(LEADING_TAG, '').trim();
  return s === '' || s === t.trim() ? title : s;
}

/**
 * Listings that are the book once a store's tag before the title is set aside, which the shared
 * check does not do: it reads 「【小説2巻】本好きの下剋上～…～第一部「兵士の娘2」」 (TOブックス's print
 * listing, 3,847 registered) as another title (「小説…」) printing one number more, so 本好きの下剋上
 * 第一部「兵士の娘Ⅱ」 was moved off its audiobook listing to a reader-made duplicate of 13
 * registrations, and thirty volumes of the series sat on such listings (2026-12-21). The rest of
 * the title goes through the shared same-book check as it is: title, volume and author must
 * agree, and a comic, an adaptation, a set or an audiobook is never taken. Never a listing a
 * guard set aside.
 */
function leadingTagListings(
  hits: BookmeterHit[],
  book: BookmeterBook,
  j: ReturnType<typeof judgeBookmeter>,
  have: BookListing[],
): BookListing[] {
  const sb = {
    title: book.title,
    authors: book.authors,
    series: book.chosen?.series ?? null,
    fmt: book.chosen ? book.chosen.fmt : undefined,
    own: (book.own ?? [book.title]).filter((t): t is string => typeof t === 'string'),
    audio: book.listingAudio,
  };
  const out: BookListing[] = [];
  hits.forEach((h, i) => {
    if (j.tier[i] !== null || j.guard[i] !== null || have.some((l) => l.hit === h)) return;
    const title = dropLeadingTag(h.title);
    if (title === h.title) return;
    const s = sameBook({ ...h, title }, sb);
    if (s.fails.length === 0 && s.how) out.push({ hit: h, via: s.how });
  });
  return out;
}

/** The answers merged in order, each listing once (see decideListing). */
export function mergeAnswers(answers: BookmeterHit[][]): BookmeterHit[] {
  const out = new Map<string, BookmeterHit>();
  for (const hits of answers)
    for (const h of hits) {
      const had = out.get(h.id);
      if (!had) out.set(h.id, h);
      else if (typeof h.registrations === 'number')
        out.set(h.id, { ...had, registrations: h.registrations });
    }
  return [...out.values()];
}

/** The proposal's new identifiers: the current ones with only `bookmeter` replaced. */
export function replaceBookmeter(
  current: Record<string, string>,
  id: string,
): Record<string, string> {
  return { ...current, bookmeter: id };
}

// ---------------------------------------------------------------- progress and state

export interface BlProgress {
  run: number;
  /** The rules' version the run was made under (BL_RULES_VERSION). */
  rules?: number;
  /** The daily pass: its own books (the scope) and whether their authors are all queued. */
  daily?: { books: number; scopeQueued: boolean; closed: boolean };
  /** BL_SEARCH_VERSION the run's search step follows (missing = 1). */
  searchVersion?: number;
  libraryId: string | null;
  phase: BlPhase;
  cursor: string;
  startedAt: number | null;
  phaseStartedAt: number | null;
  /** Books with a saved id in the snapshot (the search phase's total). */
  books: number;
  search: {
    looked: number;
    asked: number;
    answered: number;
    enqueued: boolean;
    /**
     * Searches Bookmeter refused (busy, blocked, errors after the queue's own tries): each one
     * put back in line, its book still open. Counted each time.
     */
    failed: number;
    /** Books whose search is waiting to be asked again now. */
    refusedOpen?: number;
    /** Books Bookmeter answered "not found" for (state unsearched). */
    gone?: number;
    /** Books without an author to search with: decided from the stored searches. */
    noAuthor?: number;
    /** Version 3: authors to walk, walks ended, pages read, books decided after their walk. */
    authors?: number;
    walked?: number;
    pages?: number;
    decided?: number;
    /**
     * When every search was queued, with the answers handled and ready then: the pace is
     * measured from there (answers already in the cache come at once).
     */
    since: { at: number; answered: number } | null;
    /** Pages read by time (every 5 minutes, the last hour and a bit): the card's pace. */
    paceMarks?: [number, number][];
  };
  propose: {
    total: number;
    done: number;
    proposed: number;
    held: number;
    yours: number;
    gone: number;
    /** Books no longer in Calibre (removed since the search, e.g. a better copy arrived). */
    removed?: number;
  };
  spot: { drawnAt: number | null; size: number };
  write: {
    rebuilt: boolean;
    batches: string[];
    waiting: string | null;
    finishedAt: number | null;
    /** The card's counts of unwritten books were taken from the database (see recountUnwritten). */
    recounted?: boolean;
  };
  labeled: {
    changes: number;
    flagged: { calibreId: number; why: string[] }[];
  } | null;
  times: Record<string, number>;
  longestStepMs: number;
  finishedAt: number | null;
}

export function emptyBlProgress(run = 1, libraryId: string | null = null): BlProgress {
  return {
    run,
    searchVersion: BL_SEARCH_VERSION,
    libraryId,
    phase: 'search',
    cursor: '',
    startedAt: null,
    phaseStartedAt: null,
    books: 0,
    search: { looked: 0, asked: 0, answered: 0, enqueued: false, failed: 0, since: null },
    propose: { total: 0, done: 0, proposed: 0, held: 0, yours: 0, gone: 0 },
    spot: { drawnAt: null, size: 0 },
    write: { rebuilt: false, batches: [], waiting: null, finishedAt: null },
    labeled: null,
    times: {},
    longestStepMs: 0,
    finishedAt: null,
  };
}

export interface BlState0 {
  libraryId: string | null;
  mode: BlMode;
  progress: BlProgress;
  pausedReason: string | null;
  pausedDetail: string | null;
  updatedAt: number;
}

export function getBlState(db: Database.Database, libraryId: string): BlState0 {
  db.prepare(
    `INSERT OR IGNORE INTO bookmeter_listing_state (library_id, updated_at) VALUES (?, 0)`,
  ).run(libraryId);
  const r = db
    .prepare('SELECT * FROM bookmeter_listing_state WHERE library_id = ?')
    .get(libraryId) as {
    library_id: string | null;
    mode: BlMode;
    progress_json: string;
    paused_reason: string | null;
    paused_detail: string | null;
    updated_at: number;
  };
  const stored = JSON.parse(r.progress_json) as Partial<BlProgress>;
  return {
    libraryId: r.library_id,
    mode: r.mode,
    // A run saved before BL_SEARCH_VERSION existed is version 1 (never the default's number).
    progress: stored.phase
      ? { ...emptyBlProgress(), ...stored, searchVersion: stored.searchVersion ?? 1 }
      : emptyBlProgress(),
    pausedReason: r.paused_reason,
    pausedDetail: r.paused_detail,
    updatedAt: r.updated_at,
  };
}

function saveProgress(db: Database.Database, libraryId: string, p: BlProgress): void {
  db.prepare(
    `INSERT OR IGNORE INTO bookmeter_listing_state (library_id, updated_at) VALUES (?, 0)`,
  ).run(libraryId);
  db.prepare(
    'UPDATE bookmeter_listing_state SET progress_json = ?, updated_at = ? WHERE library_id = ?',
  ).run(JSON.stringify(p), Date.now(), libraryId);
}

/** The draw's order: a fixed hash of the run and the book. */
export function listingSpotOrderKey(run: number, uuid: string): string {
  return createHash('sha256').update(`bookmeter-listing-spot:${run}:${uuid}`).digest('hex');
}

export interface BookmeterListingDeps {
  db: Database.Database;
  analysis: Stage4Analysis;
  queue: FetchQueue;
  batches: Stage2Batches;
  targetLibrary: () => string | null;
  /** Stage 4's analysis, one-time passes and AI check are done. */
  stage4Done: () => boolean;
  /** Why a write must wait now, else null. */
  writeWait: (libraryId: string) => string | null;
  /** The labeled books' file (stage 4's gate), for the labeled line on the card. */
  referenceFile: () => string | null;
  /** The daily pass (one pipeline P3): see BL_NEW_KEY. */
  scoped?: boolean;
  log?: (m: string) => void;
}

export type BlStep = 'more' | 'wait' | 'idle';

interface BookRow {
  calibre_uuid: string;
  calibre_id: number;
  labeled: number;
  saved_id: string;
  state: BlState;
  decision_json: string | null;
  proposed: number;
}

/** A book on the page: its title, the saved listing and the one the link goes to. */
export interface BlBook {
  uuid: string;
  calibreId: number;
  labeled: boolean;
  state: BlState;
  book: { title: string | null; authors: string[]; decidedTitle: string | null };
  saved: (BlListing & { url: string }) | { id: string; url: string };
  pick: (BlListing & { url: string }) | null;
  savedGuard: BookmeterGuard | null;
  proposal: string | null;
}

export class BookmeterListings {
  /** Manga part B: the library this pass works on (one instance per library). */
  private lib(): string {
    return this.deps.targetLibrary() ?? '';
  }

  private readonly scoped: boolean;
  /** The key of the pass's own rows (state, books, walks, waiters, spot). */
  private k(lib: string): string {
    return this.scoped && lib ? `${lib}${BL_NEW_KEY}` : lib;
  }
  private key(): string {
    return this.k(this.lib());
  }
  private aid(run: number): string {
    return this.scoped ? `${NEW_PREFIX}${run}` : listingAnalysisId(run);
  }
  /** The daily pass looked for its backlog (once per library per server start). */
  private readonly backlogLooked = new Set<string>();

  private readonly db: Database.Database;
  private saved: {
    lib: string;
    stamp: number;
    list: { uuid: string; calibreId: number; saved: string }[];
  } | null = null;

  constructor(private readonly deps: BookmeterListingDeps) {
    this.db = deps.db;
    this.scoped = deps.scoped === true;
  }

  state(): BlState0 {
    return getBlState(this.db, this.key());
  }

  /** The rules' version the user passed a whole-library spot check under (null = none yet). */
  approvedRules(): number | null {
    const r = this.db
      .prepare('SELECT approved_rules AS v FROM bookmeter_listing_state WHERE library_id = ?')
      .get(this.lib()) as { v: number | null } | undefined;
    return r?.v ?? null;
  }

  /** Off / Preview / On. On only after the spot check passed. */
  setMode(mode: BlMode): void {
    if (this.scoped) throw new Error('The daily pass follows the card’s setting');
    if (mode === 'on' && !this.spotPassed() && !this.emptyLook())
      throw new Error('On needs the spot check first: every one of its books marked, none wrong');
    this.db
      .prepare(
        `INSERT OR IGNORE INTO bookmeter_listing_state (library_id, updated_at) VALUES (?, 0)`,
      )
      .run(this.key());
    this.db
      .prepare('UPDATE bookmeter_listing_state SET mode = ?, updated_at = ? WHERE library_id = ?')
      .run(mode, Date.now(), this.key());
    // The spot check passed for a run made under today's rules (or its look left nothing to
    // write and nothing waiting): they are the approved ones.
    if (mode === 'on' && this.state().progress.rules === BL_RULES_VERSION) this.approve();
    this.deps.log?.(`Bookmeter links: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  private approve(): void {
    this.db
      .prepare('UPDATE bookmeter_listing_state SET approved_rules = ? WHERE library_id = ?')
      .run(BL_RULES_VERSION, this.lib());
  }

  /**
   * The card's whole-library look, made under today's rules, ended with no link listed and none
   * waiting behind another open change: it stands in for the spot check (pipeline/empty-look.ts).
   */
  emptyLook(): boolean {
    if (this.scoped) return false;
    return isEmptyLook(this.state().progress, BL_RULES_VERSION, this.spotCounts().size);
  }

  /**
   * Starts a new run (books added or matched since the last one). Refused while a run's changes
   * are being written. What was written stays; open proposals never written are removed.
   */
  again(): void {
    if (this.scoped) throw new Error('The daily pass runs with each new-arrivals run');
    const p = this.state().progress;
    if (p.phase === 'write') throw new Error('The links are being written: wait for that to end');
    this.startRun(emptyBlProgress(p.run + 1, null));
    this.deps.log?.('Bookmeter links: looking again from the start');
  }

  private startRun(fresh: BlProgress): void {
    const db = this.db;
    fresh.rules = BL_RULES_VERSION;
    db.transaction(() => {
      // The card's new run withdraws the daily pass's open changes too; the daily pass only its own.
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
           AND analysis_id LIKE '${this.scoped ? NEW_PREFIX : ANALYSIS_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
      ).run(this.lib());
      db.prepare('DELETE FROM bookmeter_listing_books WHERE library_id = ?').run(this.key());
      db.prepare('DELETE FROM bookmeter_listing_waiters WHERE library_id = ?').run(this.key());
      db.prepare('DELETE FROM bookmeter_author_walks WHERE library_id = ?').run(this.key());
      db.prepare('DELETE FROM bookmeter_listing_spot WHERE library_id = ?').run(this.key());
      saveProgress(db, this.key(), fresh);
    })();
  }

  /** One step of the pass; 'idle' when there is nothing to do now. */
  async step(): Promise<BlStep> {
    if (this.scoped) return this.dailyStep();
    const st = this.state();
    if (st.mode === 'off') return 'idle';
    const lib = this.deps.targetLibrary();
    if (!lib || !this.deps.stage4Done()) return 'idle';
    const p = st.progress;
    if (p.libraryId !== lib) {
      this.startRun(emptyBlProgress(p.run + (p.libraryId ? 1 : 0), lib));
      return 'more';
    }
    // A run whose searches followed older rules (a refused search decided from the stored answers)
    // starts again; answers fetched before come from the cache, refused ones are asked again.
    if (
      (p.searchVersion ?? 1) < BL_SEARCH_VERSION &&
      (p.phase === 'search' || p.phase === 'propose' || p.phase === 'spot')
    ) {
      this.deps.log?.(
        `Bookmeter links: run ${p.run} searched by older rules; starting again (run ${p.run + 1})`,
      );
      this.startRun(emptyBlProgress(p.run + 1, lib));
      return 'more';
    }
    if (p.phase === 'done') return 'idle';
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const phase = p.phase;
    const t = performance.now();
    let r: BlStep;
    try {
      r = await this.phaseStep(st, p, lib);
    } finally {
      const ms = performance.now() - t;
      p.times[phase] = (p.times[phase] ?? 0) + ms;
      if (phase !== 'write' && ms > p.longestStepMs) p.longestStepMs = Math.round(ms);
      saveProgress(this.db, this.key(), p);
    }
    return r;
  }

  /**
   * One step of the daily pass. It follows the card: Off = nothing; it writes only while the
   * card is On and today's rules are the ones the user passed a spot check under, else it lists.
   */
  private async dailyStep(): Promise<BlStep> {
    const lib = this.deps.targetLibrary();
    if (!lib) return 'idle';
    const card = getBlState(this.db, lib);
    if (card.mode === 'off') return 'idle';
    const write = card.mode === 'on' && this.approvedRules() === BL_RULES_VERSION;
    let st = this.state();
    const mode: BlMode = write ? 'on' : 'analyse';
    if (st.mode !== mode) {
      this.db
        .prepare('UPDATE bookmeter_listing_state SET mode = ?, updated_at = ? WHERE library_id = ?')
        .run(mode, Date.now(), this.key());
      st = this.state();
    }
    let p = st.progress;
    // The card left On (or its rules are no longer the approved ones) while the pass wrote: what
    // is not written stays listed, and the pass ends so the next books are looked at.
    if (p.libraryId === lib && p.phase === 'write' && !write) {
      this.next(p, 'done');
      this.closeDaily(lib, p);
      saveProgress(this.db, this.key(), p);
    }
    if (p.libraryId !== lib || p.phase === 'done') {
      if (p.libraryId === lib && p.daily && !p.daily.closed) this.closeDaily(lib, p);
      if (!this.startNext(lib, p, write)) return 'idle';
      st = this.state();
      p = st.progress;
    }
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const phase = p.phase;
    const t = performance.now();
    let r: BlStep;
    try {
      r = await this.phaseStep(st, p, lib);
      if (p.phase === 'done') {
        this.closeDaily(lib, p);
        r = 'more';
      }
    } finally {
      const ms = performance.now() - t;
      p.times[phase] = (p.times[phase] ?? 0) + ms;
      if (phase !== 'write' && ms > p.longestStepMs) p.longestStepMs = Math.round(ms);
      saveProgress(this.db, this.key(), p);
    }
    return r;
  }

  /** The pass's books were looked at: each is recorded with the saved id it was looked at with. */
  private closeDaily(lib: string, p: BlProgress): void {
    this.db
      .prepare(
        `UPDATE bookmeter_listing_queue SET state = 'looked', updated_at = ?,
           saved_id = COALESCE((SELECT b.saved_id FROM bookmeter_listing_books b
             WHERE b.library_id = ? AND b.calibre_uuid = bookmeter_listing_queue.calibre_uuid), '')
         WHERE library_id = ? AND state = 'scope'`,
      )
      .run(Date.now(), this.k(lib), lib);
    if (p.daily) p.daily.closed = true;
    this.saved = null;
    this.deps.log?.(`Bookmeter links: the daily pass ${p.run} is done`);
  }

  /** The daily new-arrivals run hands over its books (its phase `ids`); the pass works beside it. */
  noteRun(uuids: string[]): number {
    const lib = this.deps.targetLibrary();
    if (!this.scoped || !lib || !uuids.length) return 0;
    const put = this.db.prepare(
      `INSERT INTO bookmeter_listing_queue (library_id, calibre_uuid, state, saved_id, updated_at)
       VALUES (?, ?, 'queued', NULL, ?)
       ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET state = 'queued', updated_at = excluded.updated_at
         WHERE bookmeter_listing_queue.state = 'looked'`,
    );
    const now = Date.now();
    let n = 0;
    this.db.transaction(() => {
      for (const u of new Set(uuids)) n += put.run(lib, u, now).changes;
    })();
    return n;
  }

  /**
   * The books with a saved id that neither the card's run nor a daily pass looked at with that
   * id (added since, or their id saved or changed since). None while the card has not listed
   * every book of a run for the library (that run looks at them itself).
   */
  backlog(lib: string): string[] {
    const card = getBlState(this.db, lib).progress;
    if (card.libraryId !== lib || !card.search.enqueued) return [];
    const seen = new Map<string, string>();
    for (const r of this.db
      .prepare(
        'SELECT calibre_uuid AS u, saved_id AS s FROM bookmeter_listing_books WHERE library_id = ?',
      )
      .iterate(lib) as IterableIterator<{ u: string; s: string }>)
      seen.set(r.u, r.s);
    const looked = new Map<string, string | null>();
    for (const r of this.db
      .prepare(
        `SELECT calibre_uuid AS u, saved_id AS s FROM bookmeter_listing_queue WHERE library_id = ? AND state = 'looked'`,
      )
      .iterate(lib) as IterableIterator<{ u: string; s: string | null }>)
      looked.set(r.u, r.s);
    return this.deps.analysis
      .bookmeterSaved(lib)
      .filter((b) => seen.get(b.uuid) !== b.saved && looked.get(b.uuid) !== b.saved)
      .map((b) => b.uuid);
  }

  /** Starts the next daily pass when books wait for it. */
  private startNext(lib: string, p: BlProgress, write: boolean): boolean {
    const db = this.db;
    const waits = !!db
      .prepare(
        `SELECT 1 FROM bookmeter_listing_queue WHERE library_id = ? AND state IN ('queued', 'scope') LIMIT 1`,
      )
      .get(lib);
    // Changes an earlier pass listed and never wrote: made again with the next pass, and by
    // themselves once the card is On under today's rules.
    const listed = (
      db
        .prepare(
          `SELECT DISTINCT calibre_uuid AS u FROM proposed_changes INDEXED BY proposed_changes_counts
           WHERE stage = 4 AND library_id = ? AND state = 'proposed' AND field = 'identifiers'
             AND analysis_id LIKE '${NEW_PREFIX}%' AND batch_id IS NULL`,
        )
        .all(lib) as { u: string }[]
    ).map((r) => r.u);
    // The backlog starts the first pass by itself, looked for once per library per server start.
    const seed = this.backlogLooked.has(lib) ? [] : this.backlog(lib);
    this.backlogLooked.add(lib);
    if (!waits && !seed.length && !(write && listed.length)) return false;
    const fresh = emptyBlProgress(p.libraryId === lib ? p.run + 1 : 1, lib);
    const now = Date.now();
    db.transaction(() => {
      const put = db.prepare(
        `INSERT INTO bookmeter_listing_queue (library_id, calibre_uuid, state, saved_id, updated_at)
         VALUES (?, ?, 'queued', NULL, ?)
         ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET state = 'queued', updated_at = excluded.updated_at`,
      );
      for (const u of seed) put.run(lib, u, now);
      for (const u of listed) put.run(lib, u, now);
      db.prepare(
        `UPDATE bookmeter_listing_queue SET state = 'scope', updated_at = ? WHERE library_id = ? AND state = 'queued'`,
      ).run(now, lib);
      fresh.daily = {
        books: (
          db
            .prepare(
              `SELECT COUNT(*) AS n FROM bookmeter_listing_queue WHERE library_id = ? AND state = 'scope'`,
            )
            .get(lib) as { n: number }
        ).n,
        scopeQueued: false,
        closed: false,
      };
      this.startRun(fresh);
    })();
    this.deps.log?.(
      `Bookmeter links: the daily pass ${fresh.run} starts (${fresh.daily?.books ?? 0} books${seed.length ? `, ${seed.length} of them never looked at before` : ''})`,
    );
    return true;
  }

  private inScope(lib: string, uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM bookmeter_listing_queue WHERE library_id = ? AND calibre_uuid = ? AND state = 'scope'`,
      )
      .get(lib, uuid);
  }

  private next(p: BlProgress, phase: BlPhase): void {
    this.deps.log?.(`Bookmeter links: ${p.phase} done; ${phase} next`);
    p.phase = phase;
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    if (phase === 'done') p.finishedAt = Date.now();
  }

  private async phaseStep(st: BlState0, p: BlProgress, lib: string): Promise<BlStep> {
    switch (p.phase) {
      case 'search':
        return this.searchStep(p, lib);
      case 'propose':
        return this.proposeStep(p, lib);
      case 'spot':
        return this.spotStep(st, p, lib);
      case 'write':
        return this.writeStep(st, p, lib);
      default:
        return 'idle';
    }
  }

  // ------------------------------------------------------------ the books and their searches

  private isYours(lib: string, uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .get(lib, uuid);
  }

  /**
   * A listing's stored store list (`stores:<id>`, the key stage 4, More Bookmeter matches and
   * store links share); null when it was never read. A list nobody asked for is asked for now
   * and nobody waits for it: the book keeps its listing and the next look reads the answer.
   */
  private storeList(id: string): Buffer | null {
    const key = `stores:${id}`;
    const r = this.db
      .prepare(`SELECT id, state FROM fetch_requests WHERE site = 'bookmeter' AND key = ?`)
      .get(key) as { id: number; state: string } | undefined;
    if (!r) {
      this.deps.queue.enqueue(
        {
          site: 'bookmeter',
          key,
          url: bookmeterStoresUrl(id),
          accept: 'application/json, text/javascript, */*; q=0.01',
          priority: BL_PRIORITY - 1,
        },
        null,
      );
      return null;
    }
    return r.state === 'done' ? this.deps.queue.readAnswer(r.id) : null;
  }

  /**
   * `decideListing`'s `sold` for one book: a listing a store sells (`storeListSold`) that names
   * no BOOK☆WALKER id, ISBN or Kindle id other than the book's (the two-proof rule's reading,
   * `compareIds`). An id that differs is no word against the listing when the listing the book
   * leaves names that very id: it came to the book with that listing (総理の夫 新版 held the
   * first edition's listing and its ISBN).
   */
  private soldFor(ids: Record<string, string | undefined>, saved: string) {
    return (id: string): boolean | null => {
      const body = this.storeList(id);
      if (!body) return null;
      const sold = storeListSold(body);
      if (sold !== true) return sold;
      const { differ } = compareIds(ids, listingIds(body));
      if (!differ.length) return true;
      const left = this.storeList(saved);
      if (!left) return null;
      const came = compareIds(ids, listingIds(left)).agree;
      return differ.every((k) => came.includes(k));
    };
  }

  /**
   * `decideListing`'s `audio`: what a 「[N巻] …」 listing's own page (`book:<id>`, the key the shared
   * ids' records use) says it is (`listingPageAudio`). A page nobody asked for is asked for now and
   * nobody waits for it: until it is read the listing stays an audiobook's, as before, and the
   * next look reads the answer. Asked only for listings titled so (`audioListing` asks it last).
   */
  private readonly audioFor: ListingAudio = (id: string): boolean | null => {
    if (!/^\d{1,10}$/.test(id)) return null;
    const key = `book:${id}`;
    const r = this.db
      .prepare(`SELECT id, state FROM fetch_requests WHERE site = 'bookmeter' AND key = ?`)
      .get(key) as { id: number; state: string } | undefined;
    if (!r) {
      this.deps.queue.enqueue(
        { site: 'bookmeter', key, url: bookmeterUrl(id), priority: BL_PRIORITY - 1 },
        null,
      );
      return null;
    }
    const body = r.state === 'done' ? this.deps.queue.readAnswer(r.id) : null;
    return body ? listingPageAudio(body) : null;
  };

  /**
   * `decideListing`'s `publisher` for one book (listing-publisher.ts), from the listings' own pages
   * (`book:<id>`, the key `audioFor` shares). A page not read yet is asked for and its request
   * noted in `asked`: the book waits for it (`decideBook`). A page 読書メーター does not have
   * names no publisher.
   */
  private publisherFor(f: BookmeterFacts, asked: number[]): NonNullable<ListingOpts['publisher']> {
    const page = (l: BlListing): { title: string; publisher: string } | null => {
      const r = this.deps.queue.enqueue(
        {
          site: 'bookmeter',
          key: `book:${l.id}`,
          url: bookmeterUrl(l.id),
          priority: BL_PRIORITY - 1,
        },
        null,
      );
      if (r.state === 'gone') return { title: l.title, publisher: '' };
      const body = r.state === 'done' ? this.deps.queue.readAnswer(r.id) : null;
      if (body) return { title: l.title, publisher: listingPagePublisher(body) };
      asked.push(r.id);
      return null;
    };
    const own = f.input.own ?? [];
    const book = {
      // bookmeterOwnTexts: the file's front pages and colophon are the last two.
      text: own.slice(3).filter(Boolean).join('\n'),
      storeTitles: f.storeTitles,
      publisher: typeof f.book.publisher === 'string' ? f.book.publisher : null,
    };
    return (pick, saved, guard) => {
      const p = page(pick);
      // A saved listing that is not this book's at all says nothing about its publisher.
      const s = saved && guard === null ? page(saved) : null;
      if (!p || (saved && guard === null && !s)) return null;
      return ownPublisher(book, s, p);
    };
  }

  /**
   * One book decided from its stored answers and its author's pages (`fresh`), and its row
   * written. While a listing's page the decision needs is not read, the book stays open and waits
   * for it (a waiter under its own uuid): a book left with an unread page would be decided "keep"
   * and, by the daily pass, never looked at again.
   */
  private decideBook(
    p: BlProgress,
    lib: string,
    b: { uuid: string; calibreId: number; labeled: boolean; saved: string },
    f: BookmeterFacts,
    author: string | null,
    fresh: BookmeterHit[] | null,
  ): void {
    const asked: number[] = [];
    const stored = this.answersOf(f, null);
    const d = decideListing(b.saved, fresh ? mergeAnswers([stored, fresh]) : stored, f.input, {
      ...mangaOf(f),
      held: heldListing(this.deps.analysis, lib, b.uuid),
      sold: this.soldFor(f.book.identifiers, b.saved),
      audio: this.audioFor,
      publisher: this.publisherFor(f, asked),
    });
    if (!asked.length) {
      this.putBook(lib, b.uuid, b.calibreId, b.labeled, b.saved, d.state, d, author);
      if (author) p.search.decided = (p.search.decided ?? 0) + 1;
      return;
    }
    this.putBook(lib, b.uuid, b.calibreId, b.labeled, b.saved, 'search', null);
    // Out of the author's open books (`decideWalked`) until its pages are read.
    this.db
      .prepare(
        'UPDATE bookmeter_listing_books SET author = NULL WHERE library_id = ? AND calibre_uuid = ?',
      )
      .run(this.k(lib), b.uuid);
    for (const id of new Set(asked)) {
      const st = this.db.prepare('SELECT state FROM fetch_requests WHERE id = ?').get(id) as {
        state: string;
      };
      // Read before but its cached file is gone, or refused earlier: asked again.
      if (st.state === 'done' || st.state === 'failed')
        this.deps.queue.requeue(id, BL_PRIORITY - 1);
      this.db
        .prepare(
          `INSERT INTO bookmeter_listing_waiters (request_id, library_id, calibre_uuid, ready)
           VALUES (?, ?, ?, 0) ON CONFLICT DO UPDATE SET ready = 0`,
        )
        .run(id, this.k(lib), b.uuid);
    }
  }

  /** A listing's page a book waited for came back: the book is decided once it waits for none. */
  private pageBack(
    p: BlProgress,
    lib: string,
    w: { request_id: number; waiter: string; rstate: string },
  ): void {
    const db = this.db;
    if (w.rstate === 'failed') {
      // Refused: asked again after a while; the book stays open.
      p.search.failed++;
      this.deps.queue.requeue(
        w.request_id,
        BL_PRIORITY - 1,
        Date.now(),
        Date.now() + refusedWaitMs(2),
      );
      db.prepare(
        'UPDATE bookmeter_listing_waiters SET ready = 0 WHERE request_id = ? AND library_id = ? AND calibre_uuid = ?',
      ).run(w.request_id, this.k(lib), w.waiter);
      return;
    }
    db.prepare(
      'DELETE FROM bookmeter_listing_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ?',
    ).run(w.request_id, this.k(lib), w.waiter);
    const more = db
      .prepare('SELECT 1 FROM bookmeter_listing_waiters WHERE library_id = ? AND calibre_uuid = ?')
      .get(this.k(lib), w.waiter);
    const row = db
      .prepare(
        `SELECT calibre_id, labeled, saved_id FROM bookmeter_listing_books
         WHERE library_id = ? AND calibre_uuid = ? AND state = 'search'`,
      )
      .get(this.k(lib), w.waiter) as
      | { calibre_id: number; labeled: number; saved_id: string }
      | undefined;
    if (more || !row) return;
    const b = {
      uuid: w.waiter,
      calibreId: row.calibre_id,
      labeled: row.labeled === 1,
      saved: row.saved_id,
    };
    const f = this.deps.analysis.bookmeterFacts(lib, b.uuid);
    if (!f) {
      this.putBook(lib, b.uuid, b.calibreId, b.labeled, b.saved, 'nofacts', null);
      return;
    }
    const author = bookmeterAuthor(f.input.authors);
    const walk = author
      ? (db
          .prepare('SELECT pages FROM bookmeter_author_walks WHERE library_id = ? AND author = ?')
          .get(this.k(lib), author) as { pages: number } | undefined)
      : undefined;
    this.decideBook(
      p,
      lib,
      b,
      f,
      author,
      author && walk ? this.authorHits(author, walk.pages) : null,
    );
  }

  /** A stored Bookmeter answer by its queue key (null when never fetched or gone). */
  private stored(key: string): BookmeterHit[] | null {
    const r = this.db
      .prepare(
        `SELECT id FROM fetch_requests WHERE site = 'bookmeter' AND key = ? AND state = 'done'`,
      )
      .get(key) as { id: number } | undefined;
    const body = r ? this.deps.queue.readAnswer(r.id) : null;
    return body ? parseBookmeterSearch(body) : null;
  }

  /**
   * Every Bookmeter answer the book has, in order: stage 4's search (read again from the cache:
   * the stored hits have no counts) and its author-field search, More Bookmeter coverage's Q1 and
   * Q2, then `fresh` (more listings: the author's pages). Stage 4's stored hits when its page is
   * gone.
   */
  answersOf(f: BookmeterFacts, fresh: BookmeterHit[] | null): BookmeterHit[] {
    const lists: BookmeterHit[][] = [];
    const s4 = f.searchRequest !== null ? this.deps.queue.readAnswer(f.searchRequest) : null;
    lists.push(s4 ? parseBookmeterSearch(s4) : bookmeterAnswers({ bookmeter: f.bookmeter }));
    if (s4) lists.push(f.bookmeter.listing?.hits ?? []);
    const q1 = mainTitle(f.queryTitle);
    const au = (f.input.authors[0] ?? '').replace(/\s/gu, '');
    if (q1 && q1 !== f.queryTitle) lists.push(this.stored(`${BOOKMETER_SEARCH_KEY}${q1}`) ?? []);
    if (au && q1) lists.push(this.stored(`${BOOKMETER_AUTHOR_SEARCH_KEY}${au}\n${q1}`) ?? []);
    // The earlier runs' own author-field search (version 2, by the decided title): it showed the
    // saved listing of many books (its count is what a better listing must beat).
    const v2 = bookmeterListingSearch(f.input.title, f.input.authors);
    if (v2 && v2.key !== `${BOOKMETER_AUTHOR_SEARCH_KEY}${au}\n${q1}`)
      lists.push(this.stored(v2.key) ?? []);
    if (fresh) lists.push(fresh);
    return mergeAnswers(lists);
  }

  private putBook(
    lib: string,
    uuid: string,
    calibreId: number,
    labeled: boolean,
    saved: string,
    state: BlState,
    decision: BlDecision | null,
    author: string | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO bookmeter_listing_books
           (library_id, calibre_uuid, calibre_id, labeled, saved_id, state, decision_json, proposed, updated_at, author)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
           labeled = excluded.labeled, saved_id = excluded.saved_id, state = excluded.state,
           decision_json = excluded.decision_json, proposed = 0, updated_at = excluded.updated_at,
           author = COALESCE(excluded.author, author)`,
      )
      .run(
        this.k(lib),
        uuid,
        calibreId,
        labeled ? 1 : 0,
        saved,
        state,
        decision ? JSON.stringify(decision) : null,
        Date.now(),
        author,
      );
  }

  /** The books with a saved id, by UUID (the reader's snapshot; kept while it is unchanged). */
  private savedBooks(lib: string): { uuid: string; calibreId: number; saved: string }[] {
    const stamp = this.deps.analysis.snapshotStamp(lib);
    if (!this.saved || this.saved.lib !== lib || this.saved.stamp !== stamp)
      this.saved = { lib, stamp, list: this.deps.analysis.bookmeterSaved(lib) };
    return this.saved.list;
  }

  /**
   * Search, version 3 (bookmeter-listings.md 8): each book is queued under its first author; each
   * author's listings are read page by page ("recommended": by registrations) until the counts
   * fall under the lowest saved listing among the author's books, at most `authorPages` pages;
   * then the author's books are decided from their stored answers and the author's pages. A
   * page Bookmeter refuses is asked again (10 min, doubling, at most 2 h); no book is decided
   * before its author's walk ends.
   */
  private searchStep(p: BlProgress, lib: string): BlStep {
    const db = this.db;
    const a = this.deps.analysis;
    a.loadSnapshot(lib);
    const t0 = performance.now();
    if (this.scoped && p.daily && !p.daily.scopeQueued) return this.queueScope(p, lib, t0);
    if (!p.search.enqueued) {
      const all = this.savedBooks(lib);
      if (!this.scoped) p.books = all.length;
      let i = 0;
      if (p.cursor) {
        let lo = 0;
        let hi = all.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (all[mid].uuid <= p.cursor) lo = mid + 1;
          else hi = mid;
        }
        i = lo;
      }
      if (i >= all.length) {
        p.search.enqueued = true;
        p.cursor = '';
        p.search.authors = this.walkCount(lib);
        p.search.since = { at: Date.now(), answered: 0 };
        return 'more';
      }
      const labeledOf = db.prepare(
        'SELECT labeled FROM stage4_books WHERE library_id = ? AND calibre_uuid = ?',
      );
      const walk = db.prepare(
        `INSERT INTO bookmeter_author_walks (library_id, author, stop, pages, state, retries, updated_at)
         VALUES (?, ?, ?, 0, 'wait', 0, ?)
         ON CONFLICT (library_id, author) DO UPDATE SET stop = MIN(stop, excluded.stop)`,
      );
      // The daily pass: the other books of its books' authors only (their saved listings set
      // where each author's walk stops, as in the card's run); its own books are queued already.
      const mate = this.scoped;
      const hasWalk = db.prepare(
        'SELECT 1 FROM bookmeter_author_walks WHERE library_id = ? AND author = ?',
      );
      const hasRow = db.prepare(
        'SELECT 1 FROM bookmeter_listing_books WHERE library_id = ? AND calibre_uuid = ?',
      );
      const one = (b: { uuid: string; calibreId: number; saved: string }): void => {
        const labeled =
          (labeledOf.get(lib, b.uuid) as { labeled: number } | undefined)?.labeled === 1;
        if (this.isYours(lib, b.uuid)) {
          if (!mate) this.putBook(lib, b.uuid, b.calibreId, labeled, b.saved, 'yours', null);
          return;
        }
        const f = a.bookmeterFacts(lib, b.uuid);
        if (!f) {
          if (!mate) this.putBook(lib, b.uuid, b.calibreId, labeled, b.saved, 'nofacts', null);
          return;
        }
        const author = bookmeterAuthor(f.input.authors);
        if (mate && (!author || !hasWalk.get(this.k(lib), author))) return;
        const stored = this.answersOf(f, null);
        if (!author) {
          // No author to walk: the stored searches are all there is (counted on the card).
          p.search.noAuthor = (p.search.noAuthor ?? 0) + 1;
          this.decideBook(p, lib, { ...b, labeled }, f, null, null);
          return;
        }
        // What a better listing must beat: the saved listing's count (unknown: walk to the cap).
        const savedHit = stored.find((h) => h.id === b.saved);
        const stop =
          typeof savedHit?.registrations === 'number' && savedHit.registrations >= 0
            ? savedHit.registrations
            : 0;
        this.putBook(lib, b.uuid, b.calibreId, labeled, b.saved, 'search', null, author);
        walk.run(this.k(lib), author, stop, Date.now());
        p.search.asked++;
      };
      db.transaction(() => {
        for (; i < all.length; i++) {
          if (performance.now() - t0 > SLICE_MS) break;
          const b = all[i];
          p.cursor = b.uuid;
          p.search.looked++;
          if (mate && hasRow.get(this.k(lib), b.uuid)) continue;
          one(b);
        }
      })();
      return 'more';
    }
    // Every author's first page, queued in slices once every book is listed (stops are final).
    const waiting = db
      .prepare(
        `SELECT author FROM bookmeter_author_walks INDEXED BY bookmeter_author_walks_state
         WHERE library_id = ? AND state = 'wait' LIMIT 200`,
      )
      .all(this.k(lib)) as { author: string }[];
    if (waiting.length) {
      db.transaction(() => {
        for (const w of waiting) {
          if (performance.now() - t0 > SLICE_MS) break;
          this.askPage(lib, w.author, 1);
        }
      })();
      return 'more';
    }
    // The pages that came back.
    const ready = db
      .prepare(
        `SELECT w.request_id, w.calibre_uuid AS waiter, r.state AS rstate, r.key AS rkey
         FROM bookmeter_listing_waiters w JOIN fetch_requests r ON r.id = w.request_id
         WHERE w.ready = 1 AND w.library_id = ? LIMIT 100`,
      )
      .all(this.k(lib)) as { request_id: number; waiter: string; rstate: string; rkey: string }[];
    const cap = Math.max(1, getSettings(db).fetch.bookmeterAuthorPages ?? 8);
    for (const w of ready) {
      if (performance.now() - t0 > SLICE_MS) break;
      if (!w.waiter.startsWith(AUTHOR_WAITER)) {
        db.transaction(() => this.pageBack(p, lib, w))();
        continue;
      }
      const author = w.waiter.slice(AUTHOR_WAITER.length);
      const walk = db
        .prepare(
          'SELECT stop, pages, retries, first_reg FROM bookmeter_author_walks WHERE library_id = ? AND author = ?',
        )
        .get(this.k(lib), author) as
        | { stop: number; pages: number; retries: number; first_reg: number | null }
        | undefined;
      const page = Number(w.rkey.slice(w.rkey.lastIndexOf('\n') + 1)) || 1;
      db.transaction(() => {
        if (walk && w.rstate === 'failed') {
          // Refused: asked again after a growing wait; the author's books stay open.
          const retries = walk.retries + 1;
          p.search.failed++;
          this.deps.queue.requeue(w.request_id, BL_PRIORITY - 1);
          db.prepare('UPDATE fetch_requests SET next_at = ? WHERE id = ? AND state = ?').run(
            Date.now() + refusedWaitMs(retries),
            w.request_id,
            'queued',
          );
          db.prepare(
            'UPDATE bookmeter_listing_waiters SET ready = 0 WHERE request_id = ? AND library_id = ? AND calibre_uuid = ?',
          ).run(w.request_id, this.k(lib), w.waiter);
          db.prepare(
            'UPDATE bookmeter_author_walks SET retries = ?, updated_at = ? WHERE library_id = ? AND author = ?',
          ).run(retries, Date.now(), this.k(lib), author);
          return;
        }
        db.prepare(
          'DELETE FROM bookmeter_listing_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ?',
        ).run(w.request_id, this.k(lib), w.waiter);
        if (!walk) return;
        p.search.answered++;
        if (w.rstate === 'gone') {
          // Bookmeter knows no such page: the walk ends with the pages read.
          this.endWalk(p, lib, author, walk.pages);
          return;
        }
        const body = this.deps.queue.readAnswer(w.request_id);
        if (!body) {
          // Answered, but the answer can't be read (its cached file is gone): asked again.
          p.search.failed++;
          this.deps.queue.requeue(w.request_id, BL_PRIORITY - 1);
          db.prepare(
            'INSERT OR REPLACE INTO bookmeter_listing_waiters (request_id, library_id, calibre_uuid, ready) VALUES (?, ?, ?, 0)',
          ).run(w.request_id, this.k(lib), w.waiter);
          return;
        }
        const hits = parseBookmeterSearch(body);
        p.search.pages = (p.search.pages ?? 0) + 1;
        if (authorWalkGoesOn(hits, page, walk.stop, cap)) {
          const firstReg = page === 1 ? countOf(hits[0]) : walk.first_reg;
          const left = walkPagesLeft(
            firstReg,
            countOf(hits[hits.length - 1]),
            page,
            walk.stop,
            cap,
          );
          db.prepare(
            'UPDATE bookmeter_author_walks SET pages = ?, retries = 0, first_reg = ?, left_pages = ?, updated_at = ? WHERE library_id = ? AND author = ?',
          ).run(page, firstReg, left, Date.now(), this.k(lib), author);
          this.askPage(lib, author, page + 1);
        } else this.endWalk(p, lib, author, page);
      })();
    }
    this.estimateOpenWalks(lib, cap, t0);
    markPace(p, Date.now());
    // The books of the authors whose walk ended.
    const decided = this.decideWalked(p, lib, t0);
    const open = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_listing_books INDEXED BY bookmeter_listing_books_state
           WHERE library_id = ? AND state = 'search'`,
        )
        .get(this.k(lib)) as { n: number }
    ).n;
    if (open === 0) {
      p.propose.total = this.countState(lib, 'change');
      this.next(p, 'propose');
      return 'more';
    }
    return ready.length || decided ? 'more' : 'wait';
  }

  /**
   * The daily pass's own books, queued as the card's run queues a book (the user's, a book
   * without stage 4's answers or without an author decided at once; the others under their
   * first author). A book without a saved id has nothing to look at.
   */
  private queueScope(p: BlProgress, lib: string, t0: number): BlStep {
    const db = this.db;
    const a = this.deps.analysis;
    const rows = db
      .prepare(
        `SELECT calibre_uuid AS u FROM bookmeter_listing_queue
         WHERE library_id = ? AND state = 'scope' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(lib, p.cursor) as { u: string }[];
    if (!rows.length) {
      p.daily!.scopeQueued = true;
      p.cursor = '';
      return 'more';
    }
    const labeledOf = db.prepare(
      'SELECT labeled FROM stage4_books WHERE library_id = ? AND calibre_uuid = ?',
    );
    const walk = db.prepare(
      `INSERT INTO bookmeter_author_walks (library_id, author, stop, pages, state, retries, updated_at)
       VALUES (?, ?, ?, 0, 'wait', 0, ?)
       ON CONFLICT (library_id, author) DO UPDATE SET stop = MIN(stop, excluded.stop)`,
    );
    db.transaction(() => {
      let first = true;
      for (const r of rows) {
        if (!first && performance.now() - t0 > SLICE_MS) break;
        first = false;
        p.cursor = r.u;
        const book = a.snapshotBook(lib, r.u);
        const saved = book?.identifiers.bookmeter;
        if (!book || !saved) continue;
        p.books++;
        const labeled = (labeledOf.get(lib, r.u) as { labeled: number } | undefined)?.labeled === 1;
        if (this.isYours(lib, r.u)) {
          this.putBook(lib, r.u, book.calibreId, labeled, saved, 'yours', null);
          continue;
        }
        const f = a.bookmeterFacts(lib, r.u);
        if (!f) {
          this.putBook(lib, r.u, book.calibreId, labeled, saved, 'nofacts', null);
          continue;
        }
        const stored = this.answersOf(f, null);
        const author = bookmeterAuthor(f.input.authors);
        if (!author) {
          p.search.noAuthor = (p.search.noAuthor ?? 0) + 1;
          const one = { uuid: r.u, calibreId: book.calibreId, labeled, saved };
          this.decideBook(p, lib, one, f, null, null);
          continue;
        }
        const savedHit = stored.find((h) => h.id === saved);
        const stop =
          typeof savedHit?.registrations === 'number' && savedHit.registrations >= 0
            ? savedHit.registrations
            : 0;
        this.putBook(lib, r.u, book.calibreId, labeled, saved, 'search', null, author);
        walk.run(this.k(lib), author, stop, Date.now());
        p.search.asked++;
      }
    })();
    return 'more';
  }

  /** Authors with a walk in this run. */
  private walkCount(lib: string): number {
    return (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM bookmeter_author_walks WHERE library_id = ?')
        .get(this.k(lib)) as { n: number }
    ).n;
  }

  /** One page of an author's listings, through the queue at the pass's priority. */
  private askPage(lib: string, author: string, page: number): void {
    const spec = bookmeterAuthorPage(author, page);
    const r = this.deps.queue.enqueue(
      { site: 'bookmeter', ...spec, priority: BL_PRIORITY - 1 },
      null,
    );
    const ready = r.state === 'done' || r.state === 'gone' || r.state === 'failed' ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO bookmeter_listing_waiters (request_id, library_id, calibre_uuid, ready)
         VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET ready = excluded.ready`,
      )
      .run(r.id, this.k(lib), `${AUTHOR_WAITER}${author}`, ready);
    this.db
      .prepare(
        `UPDATE bookmeter_author_walks SET state = 'walk', updated_at = ? WHERE library_id = ? AND author = ?`,
      )
      .run(Date.now(), this.k(lib), author);
  }

  private endWalk(p: BlProgress, lib: string, author: string, pages: number): void {
    this.db
      .prepare(
        `UPDATE bookmeter_author_walks SET state = 'done', pages = ?, updated_at = ? WHERE library_id = ? AND author = ?`,
      )
      .run(pages, Date.now(), this.k(lib), author);
    p.search.walked = (p.search.walked ?? 0) + 1;
  }

  /** The listings on an author's pages read in this walk (from the cache, by their keys). */
  authorHits(author: string, pages: number): BookmeterHit[] {
    const lists: BookmeterHit[][] = [];
    for (let n = 1; n <= pages; n++)
      lists.push(this.stored(bookmeterAuthorPage(author, n).key) ?? []);
    return mergeAnswers(lists);
  }

  /** Decides, in a slice, the open books whose author's walk ended. Returns how many. */
  private decideWalked(p: BlProgress, lib: string, t0: number): number {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT b.calibre_uuid, b.calibre_id, b.labeled, b.saved_id, b.author, w.pages
         FROM bookmeter_author_walks w INDEXED BY bookmeter_author_walks_state
         JOIN bookmeter_listing_books b INDEXED BY bookmeter_listing_books_author
           ON b.library_id = w.library_id AND b.author = w.author AND b.state = 'search'
         WHERE w.library_id = ? AND w.state = 'done' LIMIT 50`,
      )
      .all(this.k(lib)) as {
      calibre_uuid: string;
      calibre_id: number;
      labeled: number;
      saved_id: string;
      author: string;
      pages: number;
    }[];
    const pages = new Map<string, BookmeterHit[]>();
    let n = 0;
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS * 2) break;
      n++;
      const f = this.deps.analysis.bookmeterFacts(lib, r.calibre_uuid);
      if (!f) {
        this.putBook(
          lib,
          r.calibre_uuid,
          r.calibre_id,
          r.labeled === 1,
          r.saved_id,
          'nofacts',
          null,
        );
        continue;
      }
      let ah = pages.get(r.author);
      if (!ah) {
        ah = this.authorHits(r.author, r.pages);
        pages.set(r.author, ah);
      }
      const b = {
        uuid: r.calibre_uuid,
        calibreId: r.calibre_id,
        labeled: r.labeled === 1,
        saved: r.saved_id,
      };
      this.decideBook(p, lib, b, f, r.author, ah);
    }
    return n;
  }

  private countState(lib: string, state: BlState): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_listing_books INDEXED BY bookmeter_listing_books_state
           WHERE library_id = ? AND state = ?`,
        )
        .get(this.k(lib), state) as { n: number }
    ).n;
  }

  // ------------------------------------------------------------ proposals

  /**
   * The book's identifiers proposal under the pass's analysis id, from the reader's current
   * snapshot: the same identifiers with only `bookmeter` replaced. Its earlier open row is
   * replaced. Never made when the saved id changed since the search, for a book whose
   * identifiers are the user's, nor after an Undo; held while another identifiers change of the
   * book is open.
   */
  proposeOne(
    lib: string,
    run: number,
    uuid: string,
  ): 'proposed' | 'held' | 'yours' | 'gone' | 'removed' | 'written' {
    const db = this.db;
    const row = db
      .prepare(
        `SELECT saved_id, decision_json FROM bookmeter_listing_books
         WHERE library_id = ? AND calibre_uuid = ? AND state = 'change'`,
      )
      .get(this.k(lib), uuid) as { saved_id: string; decision_json: string } | undefined;
    const book = this.deps.analysis.snapshotBook(lib, uuid);
    if (!row || !book) {
      // Nothing to write: an open proposal made before (the Preview's) goes too, or the planner
      // would count the book as changed in Calibre and pause stage 4.
      this.dropOpen(lib, this.aid(run), uuid);
      return book ? 'gone' : 'removed';
    }
    const d = JSON.parse(row.decision_json) as BlDecision;
    const aid = this.aid(run);
    const rows = db
      .prepare(
        `SELECT id, state, analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .all(lib, uuid) as { id: number; state: string; analysis_id: string | null }[];
    const ours = (r: { analysis_id: string | null }) =>
      (r.analysis_id ?? '').startsWith(ANALYSIS_PREFIX);
    // Undone by the user in any run of this pass: never proposed again.
    if (rows.some((r) => ours(r) && r.state === 'undone')) return 'written';
    const mine = rows.filter((r) => r.analysis_id === aid);
    if (mine.some((m) => m.state === 'applied' || m.state === 'queued')) return 'written';
    const other = rows.some(
      (r) => r.analysis_id !== aid && (r.state === 'proposed' || r.state === 'queued'),
    );
    const yours = this.isYours(lib, uuid);
    // The saved id changed since the search (by you or another pass): nothing to replace. Nor
    // when the pick is a listing the user gave to another edition on the list of Ids on several
    // books (an edition's own listing is never swapped for the other edition's).
    // Nor a listing a written repair took off the book (`repairTookOff`).
    const away = this.deps.analysis.chosenAway(lib, uuid);
    const repaired = repairTookOff(db, lib, uuid);
    const gone =
      !d.pick ||
      book.identifiers.bookmeter !== row.saved_id ||
      away('bookmeter', d.pick.id) ||
      repaired('bookmeter', d.pick.id);
    const now = Date.now();
    let out: 'proposed' | 'held' | 'yours' | 'gone' = 'proposed';
    db.transaction(() => {
      for (const m of mine)
        if (m.state === 'proposed')
          db.prepare(
            'DELETE FROM proposed_changes WHERE id = ? AND state = ? AND batch_id IS NULL',
          ).run(m.id, 'proposed');
      db.prepare(
        'UPDATE bookmeter_listing_books SET proposed = 0 WHERE library_id = ? AND calibre_uuid = ?',
      ).run(this.k(lib), uuid);
      if (yours) out = 'yours';
      else if (gone) out = 'gone';
      else if (other) out = 'held';
      if (out !== 'proposed') return;
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'bookmeter', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        lib,
        book.calibreId,
        uuid,
        JSON.stringify(book.identifiers),
        JSON.stringify(replaceBookmeter(book.identifiers, d.pick!.id)),
        JSON.stringify({
          replaced: { bookmeter: { from: row.saved_id, to: d.pick!.id } },
          listing: { saved: d.saved, pick: d.pick, savedGuard: d.savedGuard },
        }),
        aid,
        now,
        now,
      );
      db.prepare(
        'UPDATE bookmeter_listing_books SET proposed = 1 WHERE library_id = ? AND calibre_uuid = ?',
      ).run(this.k(lib), uuid);
    })();
    return out;
  }

  /** Deletes this run's open (unbatched) proposal of one book and marks the book unproposed. */
  private dropOpen(lib: string, aid: string, uuid: string): number {
    const db = this.db;
    return db.transaction(() => {
      const n = db
        .prepare(
          `DELETE FROM proposed_changes WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'
             AND analysis_id = ? AND state = 'proposed' AND batch_id IS NULL`,
        )
        .run(lib, uuid, aid).changes;
      db.prepare(
        'UPDATE bookmeter_listing_books SET proposed = 0 WHERE library_id = ? AND calibre_uuid = ?',
      ).run(this.k(lib), uuid);
      return n;
    })();
  }

  /**
   * Before each batch: this run's open proposals of books no longer in Calibre (removed while
   * the pass waited or wrote, e.g. by a new-arrivals run's better copy) are dropped. Stage 4's
   * planner counts a book that is gone as changed in Calibre and pauses the stage when enough of
   * the next books are; these have nothing to write, so they never reach it.
   */
  dropRemoved(p: BlProgress, lib: string): number {
    const aid = this.aid(p.run);
    // Run on every tick of the write step, also while a batch is applied: without stage = 4 it
    // walked every change of the library (686,674 rows, 6.8 s, the server unreachable for an
    // hour on 2026-11-26); the counts index reads only this run's open changes.
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage = 4 AND library_id = ? AND state = 'proposed' AND field = 'identifiers'
           AND analysis_id = ? AND batch_id IS NULL`,
      )
      .all(lib, aid) as { calibre_uuid: string }[];
    if (!rows.length) return 0;
    this.deps.analysis.loadSnapshot(lib);
    let dropped = 0;
    for (const r of rows) {
      if (this.deps.analysis.snapshotBook(lib, r.calibre_uuid)) continue;
      if (this.dropOpen(lib, aid, r.calibre_uuid) > 0) dropped++;
    }
    if (dropped)
      this.deps.log?.(
        `Bookmeter links: ${dropped} books no longer in Calibre, their changes dropped`,
      );
    return dropped;
  }

  /**
   * The card's counts of the books to change, from the database as it is now: proposed, the
   * user's, no longer in Calibre, saved link changed since the search, held by another open
   * change. Counting each drop on top of the counts the rebuild made would count a book twice
   * (the rebuild may already have set it aside).
   */
  recountUnwritten(p: BlProgress, lib: string): void {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid, saved_id, decision_json, proposed FROM bookmeter_listing_books
         WHERE library_id = ? AND state = 'change'`,
      )
      .all(this.k(lib)) as {
      calibre_uuid: string;
      saved_id: string;
      decision_json: string;
      proposed: number;
    }[];
    this.deps.analysis.loadSnapshot(lib);
    const c = { proposed: 0, held: 0, yours: 0, gone: 0, removed: 0 };
    for (const r of rows) {
      if (this.scoped && !this.inScope(lib, r.calibre_uuid)) continue;
      if (r.proposed) {
        c.proposed++;
        continue;
      }
      if (this.isYours(lib, r.calibre_uuid)) {
        c.yours++;
        continue;
      }
      const book = this.deps.analysis.snapshotBook(lib, r.calibre_uuid);
      const d = JSON.parse(r.decision_json) as BlDecision;
      if (!book) c.removed++;
      else if (!d.pick || book.identifiers.bookmeter !== r.saved_id) c.gone++;
      else c.held++;
    }
    p.propose = { ...p.propose, ...c };
    p.write.recounted = true;
  }

  private proposeChunk(p: BlProgress, lib: string): boolean {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM bookmeter_listing_books
         WHERE library_id = ? AND state = 'change' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(this.k(lib), p.cursor) as { calibre_uuid: string }[];
    if (p.cursor === '')
      p.propose = { ...p.propose, done: 0, proposed: 0, held: 0, yours: 0, gone: 0, removed: 0 };
    if (!rows.length) return false;
    this.deps.analysis.loadSnapshot(lib);
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      p.cursor = r.calibre_uuid;
      // The daily pass proposes only for its own books (an author's other books wait for the card's run).
      if (this.scoped && !this.inScope(lib, r.calibre_uuid)) continue;
      p.propose.done++;
      const o = this.proposeOne(lib, p.run, r.calibre_uuid);
      if (o !== 'written') p.propose[o] = (p.propose[o] ?? 0) + 1;
    }
    return true;
  }

  private proposeStep(p: BlProgress, lib: string): BlStep {
    if (this.proposeChunk(p, lib)) return 'more';
    if (this.scoped) {
      // No spot check of its own: it writes under the card's approved rules, else it lists.
      this.next(p, p.propose.proposed > 0 && this.state().mode === 'on' ? 'write' : 'done');
      return 'more';
    }
    this.labeledLine(p, lib);
    this.next(p, p.propose.proposed > 0 ? 'spot' : 'done');
    // An On card whose look under today's rules left nothing: the rules are the approved ones.
    if (this.state().mode === 'on' && isEmptyLook(p, BL_RULES_VERSION, this.spotCounts().size)) {
      this.approve();
      this.deps.log?.('Bookmeter links: the look listed nothing; its rules are approved');
    }
    return 'more';
  }

  /** The labeled books' changes and the checker's flags (the new listing against the label). */
  private labeledLine(p: BlProgress, lib: string): void {
    const file = this.deps.referenceFile();
    if (!file) return;
    try {
      const { gold } = loadGold(file);
      if (!gold) return;
      const byCid = new Map<number, Gold>();
      for (const [gid, cid] of mapLabeledIds(this.db, lib, Object.keys(gold)))
        byCid.set(cid, gold[gid] as unknown as Gold);
      const rows = this.db
        .prepare(
          `SELECT calibre_id, decision_json FROM bookmeter_listing_books
           WHERE library_id = ? AND state = 'change' AND labeled = 1 AND proposed = 1`,
        )
        .all(this.k(lib)) as { calibre_id: number; decision_json: string }[];
      const flagged: { calibreId: number; why: string[] }[] = [];
      let changes = 0;
      for (const r of rows) {
        const g = byCid.get(r.calibre_id);
        const pick = (JSON.parse(r.decision_json) as BlDecision).pick;
        if (!g || !pick) continue;
        changes++;
        const why = judge({ ...pick, pages: null, edOk: true }, g).why;
        if (why.length) flagged.push({ calibreId: r.calibre_id, why });
      }
      p.labeled = { changes, flagged };
    } catch (err) {
      this.deps.log?.(`Bookmeter links: the labeled books' line failed: ${String(err)}`);
    }
  }

  // ------------------------------------------------------------ the spot check

  private spotStep(st: BlState0, p: BlProgress, lib: string): BlStep {
    if (p.spot.drawnAt === null) {
      this.drawSpot(p, lib);
      return 'more';
    }
    if (st.mode === 'on' && this.spotPassed()) {
      this.next(p, 'write');
      return 'more';
    }
    return 'idle';
  }

  /** Draws the spot check's books from those proposed (a fixed hash order). */
  drawSpot(p: BlProgress, lib: string): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT calibre_uuid FROM bookmeter_listing_books
         WHERE library_id = ? AND state = 'change' AND proposed = 1`,
      )
      .all(this.k(lib)) as { calibre_uuid: string }[];
    const pick = rows
      .map((r) => ({ uuid: r.calibre_uuid, k: listingSpotOrderKey(p.run, r.calibre_uuid) }))
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
      .slice(0, BL_SPOT_SIZE);
    const put = db.prepare(
      `INSERT OR REPLACE INTO bookmeter_listing_spot (library_id, calibre_uuid, position, verdict, decided_at)
       VALUES (?, ?, ?, NULL, NULL)`,
    );
    db.transaction(() => {
      db.prepare('DELETE FROM bookmeter_listing_spot WHERE library_id = ?').run(this.key());
      pick.forEach((x, i) => put.run(this.k(lib), x.uuid, i));
    })();
    p.spot.drawnAt = Date.now();
    p.spot.size = pick.length;
    this.deps.log?.(`Bookmeter links: the spot check is ready (${pick.length} books)`);
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare(
        'SELECT verdict, COUNT(*) AS n FROM bookmeter_listing_spot WHERE library_id = ? GROUP BY verdict',
      )
      .all(this.key()) as { verdict: string | null; n: number }[];
    const n = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const size = rows.reduce((a, r) => a + r.n, 0);
    return { size, right: n('right'), wrong: n('wrong'), open: n(null) };
  }

  /** Every book of the spot check marked and none wrong. */
  spotPassed(): boolean {
    const c = this.spotCounts();
    return c.size > 0 && c.open === 0 && c.wrong <= BL_SPOT_MAX_WRONG;
  }

  setVerdict(uuid: string, verdict: 'right' | 'wrong' | null): void {
    const st = this.state();
    if (st.progress.phase === 'write' || st.progress.phase === 'done')
      throw new Error('The spot check is closed: its links are being written or were written');
    const r = this.db
      .prepare(
        'UPDATE bookmeter_listing_spot SET verdict = ?, decided_at = ? WHERE calibre_uuid = ?',
      )
      .run(verdict, verdict ? Date.now() : null, uuid);
    if (r.changes === 0) throw new Error('Not one of the spot check’s books');
    if (st.mode === 'on' && !this.spotPassed()) this.setMode('analyse');
  }

  // ------------------------------------------------------------ writing (On)

  private async writeStep(st: BlState0, p: BlProgress, lib: string): Promise<BlStep> {
    if (st.mode !== 'on') return 'idle';
    if (!p.write.rebuilt) {
      // Made again from the reader's current snapshot (a book changed since the Preview gets
      // its identifiers as Calibre has them now; the planner skips a row whose old differs).
      if (this.proposeChunk(p, lib)) return 'more';
      p.write.rebuilt = true;
      p.cursor = '';
      this.recountUnwritten(p, lib);
      return 'more';
    }
    // Also while stage 4 is paused: a pause these books caused clears with Resume once they're gone.
    if (this.dropRemoved(p, lib) > 0 || !p.write.recounted) this.recountUnwritten(p, lib);
    const wait = this.deps.writeWait(lib);
    if (wait) {
      p.write.waiting = wait;
      return 'wait';
    }
    const r = await this.deps.batches.plan(lib, { analysisId: this.aid(p.run) });
    if (r.batch) {
      p.write.batches.push(r.batch.id);
      p.write.waiting = 'A batch is being applied';
      this.deps.log?.(`Bookmeter links: batch ${r.batch.id} planned`);
      return 'wait';
    }
    if (r.reason && !/nothing/i.test(r.reason)) {
      p.write.waiting = r.reason;
      return 'wait';
    }
    p.write.waiting = null;
    p.write.finishedAt = Date.now();
    this.next(p, 'done');
    return 'more';
  }

  // ------------------------------------------------------------ the page

  private bookOf(lib: string, run: number, row: BookRow): BlBook {
    const a = this.deps.analysis;
    const snap = a.snapshotBook(lib, row.calibre_uuid);
    const d = row.decision_json ? (JSON.parse(row.decision_json) as BlDecision) : null;
    const f = a.bookmeterFacts(lib, row.calibre_uuid);
    const prop = this.db
      .prepare(
        `SELECT state FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers' AND analysis_id = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(lib, row.calibre_uuid, this.aid(run)) as { state: string } | undefined;
    const withUrl = (l: BlListing) => ({ ...l, url: bookmeterUrl(l.id) });
    return {
      uuid: row.calibre_uuid,
      calibreId: row.calibre_id,
      labeled: row.labeled === 1,
      state: row.state,
      book: {
        title: snap?.title ?? null,
        authors: snap?.authors ?? [],
        decidedTitle: f && snap && f.input.title !== snap.title ? f.input.title : null,
      },
      saved: d?.saved ? withUrl(d.saved) : { id: row.saved_id, url: bookmeterUrl(row.saved_id) },
      pick: d?.pick ? withUrl(d.pick) : null,
      savedGuard: d?.savedGuard ?? null,
      proposal: row.state === 'change' && row.proposed === 1 ? (prop?.state ?? null) : null,
    };
  }

  /** The books, a page at a time, by state. */
  listBooks(
    lib: string,
    run: number,
    state: BlState,
    offset: number,
    limit: number,
  ): { total: number; items: BlBook[] } {
    const ofBook = found.book('calibre_uuid');
    const total = ofBook
      ? (
          listDb(this.db)
            .prepare(
              `SELECT COUNT(*) AS n FROM bookmeter_listing_books INDEXED BY bookmeter_listing_books_state
               WHERE library_id = ? AND state = ?${ofBook}`,
            )
            .get(this.k(lib), state) as { n: number }
        ).n
      : this.countState(lib, state);
    const rows = listDb(this.db)
      .prepare(
        `SELECT * FROM bookmeter_listing_books INDEXED BY bookmeter_listing_books_state
         WHERE library_id = ? AND state = ?${ofBook} ORDER BY calibre_uuid LIMIT ? OFFSET ?`,
      )
      .all(this.k(lib), state, limit, offset) as BookRow[];
    this.deps.analysis.loadSnapshot(lib);
    return { total, items: rows.map((r) => this.bookOf(lib, run, r)) };
  }

  /** The spot check's books in their order, each with its verdict. */
  listSpot(lib: string, run: number): (BlBook & { verdict: 'right' | 'wrong' | null })[] {
    const rows = this.db
      .prepare(
        `SELECT b.*, s.verdict FROM bookmeter_listing_spot s
         JOIN bookmeter_listing_books b ON b.library_id = s.library_id AND b.calibre_uuid = s.calibre_uuid
         WHERE s.library_id = ? ORDER BY s.position`,
      )
      .all(this.k(lib)) as (BookRow & { verdict: 'right' | 'wrong' | null })[];
    this.deps.analysis.loadSnapshot(lib);
    return rows.map((r) => ({ ...this.bookOf(lib, run, r), verdict: r.verdict }));
  }

  /** The card's counts: the books by state (one covering index). */
  bookCounts(lib: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT state, COUNT(*) AS n FROM bookmeter_listing_books INDEXED BY bookmeter_listing_books_state
         WHERE library_id = ? GROUP BY state`,
      )
      .all(this.k(lib)) as { state: string; n: number }[])
      out[r.state] = r.n;
    return out;
  }

  /** The pass's proposals by state (written, still to write, set aside). */
  proposalCounts(lib: string, run: number): Record<string, number> {
    // From the counts cleanup.db 49's triggers keep (2026-11-30: counted on every card poll).
    return proposalCountsByState(this.db, {
      library: lib,
      stage: 4,
      analysis: this.aid(run),
      fields: ['identifiers'],
      states: ['proposed', 'queued', 'applied', 'skipped', 'undone'],
    });
  }

  /** Authors whose page Bookmeter refused and that wait to be asked again. */
  refusedOpen(lib: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_author_walks INDEXED BY bookmeter_author_walks_state
           WHERE library_id = ? AND state = 'walk' AND retries > 0`,
        )
        .get(this.k(lib)) as { n: number }
    ).n;
  }

  /**
   * Walks open from before their estimate was kept (a deploy mid-run): pages left from the
   * pages already read (the cache), a few per step.
   */
  private estimateOpenWalks(lib: string, cap: number, t0: number): void {
    const rows = this.db
      .prepare(
        `SELECT author, stop, pages FROM bookmeter_author_walks INDEXED BY bookmeter_author_walks_state
         WHERE library_id = ? AND state = 'walk' AND pages > 0 AND left_pages IS NULL LIMIT 50`,
      )
      .all(this.k(lib)) as { author: string; stop: number; pages: number }[];
    const set = this.db.prepare(
      'UPDATE bookmeter_author_walks SET first_reg = ?, left_pages = ? WHERE library_id = ? AND author = ?',
    );
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      const first = this.stored(bookmeterAuthorPage(r.author, 1).key) ?? [];
      const last =
        r.pages === 1 ? first : (this.stored(bookmeterAuthorPage(r.author, r.pages).key) ?? []);
      const firstReg = countOf(first[0]);
      const left = walkPagesLeft(firstReg, countOf(last[last.length - 1]), r.pages, r.stop, cap);
      set.run(firstReg, left, this.k(lib), r.author);
    }
  }

  /**
   * Pages the open walks still read: each walk's estimate, a walk not estimated yet counted as
   * the mean pages of the walks ended in this run (at least one).
   */
  pagesLeft(lib: string): number {
    const open = this.db
      .prepare(
        `SELECT COUNT(*) AS n, SUM(CASE WHEN w.left_pages IS NULL THEN 1 ELSE 0 END) AS unknown,
                SUM(COALESCE(w.left_pages, 0)) AS left
         FROM bookmeter_author_walks w INDEXED BY bookmeter_author_walks_state
         WHERE w.library_id = ? AND w.state IN ('wait', 'walk')`,
      )
      .get(this.k(lib)) as { n: number; unknown: number | null; left: number | null };
    if (!open.n) return 0;
    const ended = this.db
      .prepare(
        `SELECT COUNT(*) AS n, SUM(pages) AS pages FROM bookmeter_author_walks INDEXED BY bookmeter_author_walks_state
         WHERE library_id = ? AND state = 'done'`,
      )
      .get(this.k(lib)) as { n: number; pages: number | null };
    const mean = ended.n ? Math.max(1, (ended.pages ?? 0) / ended.n) : 1;
    // An estimated walk's estimate counts its page in flight; a walk without one has it in mean.
    return Math.round((open.left ?? 0) + (open.unknown ?? 0) * mean);
  }

  /** Authors whose walk has not ended. */
  openSearches(lib: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_author_walks INDEXED BY bookmeter_author_walks_state
           WHERE library_id = ? AND state IN ('wait', 'walk')`,
        )
        .get(this.k(lib)) as { n: number }
    ).n;
  }

  /** The write's pace from its last finished batches (as More direct links'). */
  private writePace(batchIds: string[]): { ms: number; items: number } | null {
    const recent = batchIds.slice(-12);
    if (!recent.length) return null;
    const rows = this.db
      .prepare(
        `SELECT created_at, finished_at, item_count FROM batches
         WHERE id IN (${recent.map(() => '?').join(', ')}) AND finished_at IS NOT NULL
         ORDER BY finished_at DESC LIMIT 5`,
      )
      .all(...recent) as { created_at: number; finished_at: number; item_count: number }[];
    if (!rows.length) return null;
    const first = Math.min(...rows.map((r) => r.created_at));
    const items = rows.reduce((a, r) => a + r.item_count, 0);
    return rows[0].finished_at > first && items > 0
      ? { ms: rows[0].finished_at - first, items }
      : null;
  }

  /** The card: mode, phase, the phase's bar with the time left, the counts and the spot check. */
  status(lib: string | null, now = Date.now(), siteWait: string | null = null): unknown {
    const st = this.state();
    const p = st.progress;
    const proposals = lib ? this.proposalCounts(lib, p.run) : {};
    return {
      mode: st.mode,
      pausedReason: st.pausedReason,
      pausedDetail: st.pausedDetail,
      stage4Done: this.deps.stage4Done(),
      progress: p,
      bar: listingBar(p, now, {
        open: p.phase === 'search' && lib ? this.openSearches(lib) : 0,
        pagesLeft: p.phase === 'search' && p.search.enqueued && lib ? this.pagesLeft(lib) : null,
        written: (proposals.applied ?? 0) + (proposals.skipped ?? 0),
        toWrite: (proposals.proposed ?? 0) + (proposals.queued ?? 0),
        pace: p.phase === 'write' ? this.writePace(p.write.batches) : null,
      }),
      books: lib ? this.bookCounts(lib) : {},
      refusedOpen: lib && p.phase === 'search' ? this.refusedOpen(lib) : 0,
      proposals,
      spot: this.spotCounts(),
      spotPassed: this.spotPassed(),
      emptyLook: this.emptyLook(),
      spotSize: BL_SPOT_SIZE,
      siteWait,
      rules: { version: BL_RULES_VERSION, approved: this.approvedRules() },
    };
  }

  /** The daily pass as the card shows it. */
  daily(): {
    run: number | null;
    phase: BlPhase;
    books: number;
    /** Books a run handed over that wait for the next pass. */
    queued: number;
    authorsOpen: number;
    listed: number;
    written: number;
    waiting: string | null;
    /** Its runs are its own passes, not the new-arrivals runs. */
    pass: true;
  } | null {
    const lib = this.deps.targetLibrary();
    if (!this.scoped || !lib) return null;
    const p = this.state().progress;
    const started = p.libraryId === lib && !!p.daily;
    const counts = proposalCountsByPrefix(this.db, {
      library: lib,
      stage: 4,
      prefix: NEW_PREFIX,
      field: 'identifiers',
      states: ['proposed', 'queued', 'applied'],
    });
    const queued = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_listing_queue WHERE library_id = ? AND state = 'queued'`,
        )
        .get(lib) as { n: number }
    ).n;
    return {
      run: started ? p.run : null,
      phase: started ? p.phase : 'done',
      books: started ? (p.daily?.books ?? 0) : 0,
      queued,
      authorsOpen: started && p.phase === 'search' ? this.openSearches(lib) : 0,
      listed: (counts.proposed ?? 0) + (counts.queued ?? 0),
      written: counts.applied ?? 0,
      waiting: started && p.phase === 'write' ? p.write.waiting : null,
      pass: true,
    };
  }
}

// ---------------------------------------------------------------- the card's bar

export interface BlBar {
  phase: BlPhase;
  done: number;
  total: number | null;
  leftMs: number | null;
}

/** A listing's registrations, or null. */
function countOf(h: BookmeterHit | undefined): number | null {
  return h && typeof h.registrations === 'number' ? h.registrations : null;
}

const PACE_MARK_MS = 5 * 60_000;
const PACE_WINDOW_MS = 60 * 60_000;
/** Pages a page pace is measured from before it is trusted. */
const MIN_PAGES = 30;

/** Adds a mark of the pages read every 5 minutes, keeping a little over the last hour. */
export function markPace(p: BlProgress, now: number): void {
  if (!p.search.enqueued) return;
  const marks = (p.search.paceMarks ??= []);
  const last = marks[marks.length - 1];
  if (last && now - last[0] < PACE_MARK_MS) return;
  marks.push([now, p.search.pages ?? 0]);
  while (marks.length > 2 && now - marks[1][0] >= PACE_WINDOW_MS) marks.shift();
}

/** Milliseconds per page over the last hour (the oldest mark kept), or null. */
export function pagePace(marks: [number, number][], pages: number, now: number): number | null {
  const from = marks[0];
  if (!from) return null;
  const read = pages - from[1];
  const ms = now - from[0];
  return read >= MIN_PAGES && ms > 0 ? ms / read : null;
}

/** Answers or steps a rate is measured from before it is trusted. */
const MIN_MEASURED = 100;

/**
 * The phase's bar and time left: what is open, at the pace this phase has had since it started
 * (WP20 lessons 4: from what is open, never a mean over another stretch). The search's pace is
 * the answers since the phase started; the write's its last finished batches'.
 */
export function listingBar(
  p: BlProgress,
  now: number,
  w: {
    open: number;
    /** Pages the open walks still read (estimated), else null. */
    pagesLeft?: number | null;
    written: number;
    toWrite: number;
    pace: { ms: number; items: number } | null;
  },
): BlBar {
  const ms = now - (p.phaseStartedAt ?? now);
  switch (p.phase) {
    case 'search': {
      if (!p.search.enqueued)
        return { phase: p.phase, done: p.search.looked, total: p.books || null, leftMs: null };
      // Version 3: the authors' walks (w.open: walks not ended), paced by walks ended since every
      // book was queued. A run of version 2 is never shown here (it starts again by itself).
      const walked = p.search.walked ?? 0;
      const total = walked + w.open;
      const since = p.search.since;
      const paced = since ? walked - since.answered : 0;
      const pacedMs = since ? now - since.at : 0;
      // Paced by pages over the last hour (walks differ: one page or up to the cap).
      const pace = pagePace(p.search.paceMarks ?? [], p.search.pages ?? 0, now);
      const left =
        w.open === 0
          ? 0
          : typeof w.pagesLeft === 'number' && pace
            ? Math.round(w.pagesLeft * pace)
            : paced >= MIN_MEASURED && pacedMs > 0
              ? Math.round((w.open * pacedMs) / paced)
              : null;
      return { phase: p.phase, done: walked, total: total || null, leftMs: left };
    }
    case 'propose': {
      const t = p.propose.total;
      const left =
        t && p.propose.done >= MIN_MEASURED && ms > 0
          ? Math.round(((t - p.propose.done) * ms) / p.propose.done)
          : null;
      return { phase: p.phase, done: p.propose.done, total: t || null, leftMs: left };
    }
    case 'write': {
      if (!p.write.rebuilt)
        return {
          phase: p.phase,
          done: p.propose.done,
          total: p.propose.total || null,
          leftMs: null,
        };
      const total = w.written + w.toWrite;
      return {
        phase: p.phase,
        done: w.written,
        total: total || null,
        leftMs: w.pace && w.toWrite > 0 ? Math.round((w.toWrite * w.pace.ms) / w.pace.items) : null,
      };
    }
    default:
      return { phase: p.phase, done: 0, total: null, leftMs: null };
  }
}
