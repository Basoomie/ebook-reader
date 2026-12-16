/**
 * Rules 4 (the user, 2026-12-16: "Remove, add if proven"): a 読書メーター listing of the same
 * work's other form (the novel's listing on a manga, the manga's on a novel) is taken off with the
 * store ids its store list gave, and the book's own listing put in its place only where proven.
 *
 * Measured on the snapshot of 2026-12-15 (both libraries, 47,468 books with a listing): the
 * listing's own ISBN (its store list's Kinokuniya or Amazon link), judged by the card's kind rule
 * (isbnKind: the label, and for a novel the credits too), found 10 books, every one read and
 * wrong: 5 manga with the novel's listing, 5 novels with the まんがで読破 / 電撃コミックス one. A
 * listing's BOOK☆WALKER link alone proves nothing (6 of the store lists link an unrelated book).
 * A manga whose novel record credits everyone the book does (a manga printed in a 文庫 edition, or
 * Calibre naming only the novelist) needs the listing's BOOK☆WALKER page to say so too.
 *
 * The book's own listing, from the 読書メーター answers already saved (nothing is fetched):
 *  1. the one listing whose saved store list names an id the book keeps (ISBN, BOOK☆WALKER,
 *     Amazon) and none it differs on, the same book by bookmeter-same.ts apart from the title's
 *     wording (More Bookmeter's two proofs, P2); else
 *  2. for a manga holding none of those ids: the most registered listing stage 4's own match
 *     takes (judgeBookmeter: the title, an author and the volume) on the book's own (Calibre's)
 *     authors, whose title carries a comic label and whose authors include the book's first
 *     author. Calibre's authors, not stage 4's: on the manga measured, stage 4 had decided the
 *     novelist alone (that is how it took the novel's listing).
 * Never a listing another book holds, one whose own ISBN is the other form, or one whose store
 * list names an id the book holds otherwise.
 */
import { bookmeterAnswers, mergeHits, type BookmeterFacts } from '../stage4/analysis';
import { compareIds, sameBookInput, type ListingIds } from '../stage4/bookmeter-proof';
import { COMIC_LABEL, mainTitle } from '../stage4/bookmeter-rules';
import { sameBook } from '../stage4/bookmeter-same';
import {
  BOOKMETER_AUTHOR_SEARCH_KEY,
  BOOKMETER_SEARCH_KEY,
  bookmeterAuthor,
  bookmeterAuthorPage,
  bookmeterListingSearch,
  judgeBookmeter,
  mostRegistered,
  parseBookmeterSearch,
  type BookmeterHit,
} from '../stage4/store-links';
import { nfkc } from '../title-rules';
import { sameAuthor } from './author';
import { creditsDiffer } from './kind';
import { bookKind, isbnKind, type KindBook, type OpenbdRecord } from './rules';

/** The store ids a 読書メーター store list gives (stage 4 adds them with the listing). */
export const LISTING_STORE_KEYS = ['rakuten', 'honto', 'ebookjapan', 'unext', 'bookwalker'];

/** At most this many of an author's saved pages are read for the book's own listing. */
const AUTHOR_PAGES_MAX = 100;

export type ListingClash = { why: string; title: string } | { ask: string } | null;

/**
 * The book's listing is the other form: every ISBN its store list names (but the book's own,
 * which the card judges already) is, by the card's kind rule. `ask`: an ISBN whose openBD record
 * must be read first. Null: not proven.
 */
export function listingClash(
  book: KindBook,
  ownIsbn: string | null,
  listing: ListingIds,
  recordOf: (isbn: string) => OpenbdRecord | null,
  mayAsk: (isbn: string) => boolean,
  otherFormPage: () => boolean,
): ListingClash {
  const kind = bookKind(book.tags, book.chars);
  if (!kind) return null;
  const isbns = [...new Set(listing.isbns)].filter((i) => i !== ownIsbn);
  const read: OpenbdRecord[] = [];
  for (const isbn of isbns) {
    const rec = recordOf(isbn);
    if (rec) read.push(rec);
    else if (mayAsk(isbn)) return { ask: isbn };
  }
  if (!read.length) return null;
  let guarded = false;
  for (const rec of read) {
    if (isbnKind(book, rec)?.verdict !== 'wrong') return null;
    const people = { authors: book.authors ?? [], illustrators: book.illustrators ?? [] };
    if (kind === 'manga' && creditsDiffer('manga', people, rec.credits ?? null) === false)
      guarded = true;
  }
  if (guarded && !otherFormPage()) return null;
  const r = read[0];
  return {
    why:
      kind === 'manga'
        ? `its 読書メーター listing is the novel's (${r.label ?? 'a text edition'})`
        : `its 読書メーター listing is the manga's (${r.label ?? 'a comic edition'})`,
    title: r.label ? `${r.title} [${r.label}]` : r.title,
  };
}

/**
 * A listing never put on the book: an ISBN its store list names (but the book's own) is, by its
 * openBD label, the other form, proven or not.
 */
export function listingOtherKind(
  book: KindBook,
  ownIsbn: string | null,
  listing: ListingIds,
  recordOf: (isbn: string) => OpenbdRecord | null,
): boolean {
  for (const isbn of new Set(listing.isbns)) {
    if (isbn === ownIsbn) continue;
    const rec = recordOf(isbn);
    const v = rec ? isbnKind(book, rec)?.verdict : null;
    if (v === 'wrong' || v === 'unproven' || v === 'kept') return true;
  }
  return false;
}

/** The listing and the store ids its store list gave, while the book holds them. */
export function listingRemovals(
  ids: Record<string, string>,
  listingId: string,
  listing: ListingIds,
): Record<string, string> {
  const out: Record<string, string> = { bookmeter: listingId };
  const stores = listing.stores as Record<string, string | undefined>;
  for (const k of LISTING_STORE_KEYS) if (stores[k] && ids[k] === stores[k]) out[k] = ids[k];
  return out;
}

/** Every 読書メーター answer saved for the book: stage 4's searches, More Bookmeter's, its author's pages. */
export function savedListings(
  f: BookmeterFacts,
  stored: (key: string) => Buffer | null,
  readRequest: (id: number) => Buffer | null,
): BookmeterHit[] {
  const parse = (b: Buffer | null) => (b ? parseBookmeterSearch(b) : []);
  const lists: BookmeterHit[][] = [];
  const s4 = f.searchRequest !== null ? readRequest(f.searchRequest) : null;
  lists.push(s4 ? parseBookmeterSearch(s4) : bookmeterAnswers({ bookmeter: f.bookmeter }));
  if (s4) lists.push(f.bookmeter.listing?.hits ?? []);
  const q1 = mainTitle(f.queryTitle);
  const au = (f.input.authors[0] ?? '').replace(/\s/gu, '');
  const keys = new Set<string>();
  if (q1 && q1 !== f.queryTitle) keys.add(`${BOOKMETER_SEARCH_KEY}${q1}`);
  if (au && q1) keys.add(`${BOOKMETER_AUTHOR_SEARCH_KEY}${au}\n${q1}`);
  const v2 = bookmeterListingSearch(f.input.title, f.input.authors);
  if (v2) keys.add(v2.key);
  for (const k of keys) lists.push(parse(stored(k)));
  const author = bookmeterAuthor(f.input.authors);
  if (author)
    for (let n = 1; n <= AUTHOR_PAGES_MAX; n++) {
      const page = stored(bookmeterAuthorPage(author, n).key);
      if (!page) break;
      lists.push(parseBookmeterSearch(page));
    }
  return lists.reduce((a, b) => mergeHits(a, b), []);
}

/**
 * The listing's Amazon page is another than the one the book keeps, print or e-book alike: an
 * edition of its own. 学問のすすめ (2026-12-16): the book is the 青空文庫 Kindle text (B009B1KN4M);
 * Calibre's ISBN and the listing it agrees with are a print edition (4777162362).
 */
function otherAmazon(kept: Record<string, string>, l: ListingIds): boolean {
  const held = [kept.amazon_jp, kept.asin, kept['mobi-asin']].filter((x): x is string => !!x);
  return !!l.amazon && held.length > 0 && !held.includes(l.amazon);
}

export interface OwnListingBook {
  kind: 'text' | 'manga';
  /** Calibre's authors (the first is the one a manga's listing must name). */
  authors: string[];
  /** The ids the book keeps once the wrong ones are off. */
  kept: Record<string, string>;
  facts: BookmeterFacts;
}

/**
 * The book's own listing among the saved answers (see the top of the file), with why; null when
 * none is proven. `refused`: a listing never put on the book (another book holds it, or its own
 * ISBN is the other form).
 */
export function ownListing(
  book: OwnListingBook,
  hits: BookmeterHit[],
  storesOf: (id: string) => ListingIds | null,
  refused: (id: string, listing: ListingIds | null) => boolean,
): { id: string; why: string } | null {
  const strict: { hit: BookmeterHit; agree: string[] }[] = [];
  for (const h of hits) {
    const l = storesOf(h.id);
    if (!l) continue;
    const c = compareIds(book.kept, l);
    if (c.agree.length && !c.differ.length && !otherAmazon(book.kept, l))
      strict.push({ hit: h, agree: c.agree });
  }
  if (strict.length > 1) return null;
  if (strict.length === 1) {
    const { hit, agree } = strict[0];
    const fails = sameBook(hit, sameBookInput(book.facts)).fails;
    if (fails.some((f) => f !== 'title') || refused(hit.id, storesOf(hit.id))) return null;
    const names: Record<string, string> = {
      bookwalker: 'BOOK☆WALKER id',
      isbn: 'ISBN',
      amazon: 'Amazon id',
    };
    return {
      id: hit.id,
      why: `its store list names the book's own ${agree.map((k) => names[k]).join(' and ')}`,
    };
  }
  if (book.kind !== 'manga') return null;
  const first = book.authors[0];
  if (!first) return null;
  const j = judgeBookmeter(hits, { ...book.facts.input, authors: book.authors });
  const taken = hits.filter(
    (h, i) =>
      j.tier[i] !== null &&
      // The whole title: the list's text is cut short and often loses the label.
      (COMIC_LABEL.test(nfkc(h.title)) || COMIC_LABEL.test(nfkc(h.listTitle ?? ''))) &&
      h.authors.some((a) => sameAuthor(a, first)),
  );
  const best = mostRegistered(taken);
  if (!best) return null;
  const l = storesOf(best.id);
  if (l && compareIds(book.kept, l).differ.length) return null;
  if (refused(best.id, l)) return null;
  return {
    id: best.id,
    why: "the manga's own listing: its title, volume, author and comic label agree",
  };
}
