/**
 * The store-link lookups (WP20d; plan section 6 "Store-link lookups", decided 2026-11-15):
 * Bookmeter, Natively and the Web NDL Authorities readings. Formats checked on real answers
 * fetched through the VPN on 2026-11-17 (probes in data/backups/wp20d-probe):
 *
 * - Bookmeter's search page loads its results from `/search?…&partial=true` (an HTML list:
 *   /books/<id>, title, authors, pages). Its "書店で詳細を見る" box loads
 *   `/api/v1/books/<id>/external_book_stores.json` ({resources: [{alphabet_name, url}]}), which
 *   holds every store link the book page shows. robots.txt disallows only /users/linkages/.
 * - Natively's sitemap.xml is one file (148,749 entries, of them exactly 50,000 /book/ pages: the
 *   sitemap format's limit per file, so later books may be missing). A book page carries Next.js
 *   data (self.__next_f.push) with the item's isbn, isbn13 and its store links; the Kindle one
 *   (bookProvider slug amazon-kindle-jp) gives the ASIN. Its search must never be used.
 * - NDL: the SPARQL endpoint answers application/sparql-results+json (ndl_sparql.py's query).
 *
 * Store ids are kept without any affiliate or tracking part (decided 2026-11-15).
 */
import { N, NA, nfkc, pyStrip } from '../title-rules';
import { decodeIgnore, textOf, unescapeHtml } from './ref-text';
import { clean } from './rules-v3';
import { nums, pyQuote } from './pick';
import {
  COMIC_LABEL,
  adaptationListing,
  audioListing,
  type ListingAudio,
  chosenDecision,
  novelListingForComic,
  type ChosenBook,
} from './bookmeter-rules';
import { sameBook, type SameHow } from './bookmeter-same';

// ---------------------------------------------------------------- Bookmeter

export interface BookmeterHit {
  id: string;
  /**
   * The whole title: the cover picture's alt text (Bookmeter's list cuts long titles at about 22
   * characters with "…"; More Bookmeter coverage, step 2), else the list's text. Results stored
   * before step 2 hold the list's text here and have no listTitle.
   */
  title: string;
  /** The list's own text (cut when long); set by the parser since step 2. */
  listTitle?: string;
  authors: string[];
  pages: number | null;
  /**
   * The listing's 登録 count as the search list shows it (Bookmeter listings, 2026-11-25: the
   * link goes to the listing readers log). Missing for results stored before then.
   */
  registrations?: number | null;
}

/**
 * Bookmeter's search of Japanese books. Not type=japanese_v2: that index misses many books the
 * plain one finds (proven 2026-11-19: 13,955 of 30,168 searches came back empty with v2; of 19
 * of them asked again with type=japanese, 15 found the exact book first). Its requests use
 * BOOKMETER_SEARCH_KEY so an answer from the old index is never reused.
 */
export function bookmeterSearchUrl(title: string, author?: string | null): string {
  // More Bookmeter coverage's second search (Q2): the first author in Bookmeter's own author
  // field, as step 1 asked it (encodeURIComponent; the keyword keeps pyQuote).
  const au = author ? encodeURIComponent(author) : '';
  return `https://bookmeter.com/search?author=${au}&keyword=${pyQuote(title)}&partial=true&sort=recommended&type=japanese`;
}

/** The queue key of More Bookmeter coverage's Q2 search (the author field filled). */
export const BOOKMETER_AUTHOR_SEARCH_KEY = 'search-jp-au:';

/** The queue key of a Bookmeter search (type=japanese); the old index's were `search:<title>`. */
export const BOOKMETER_SEARCH_KEY = 'search-jp:';

/**
 * Bookmeter listings (2026-11-25): the book searched with Bookmeter's author field (its decided
 * title, the first author without spaces), as the blind sample was searched. The key is More
 * Bookmeter coverage's Q2 form, so an answer fetched for the same title and author is reused.
 */
export function bookmeterListingSearch(
  title: string,
  authors: string[],
): { key: string; url: string; accept: string } | null {
  const au = (authors[0] ?? '').replace(/\s/gu, '');
  const t = title.trim();
  if (!au || au.toLowerCase() === 'unknown' || !t) return null;
  return {
    key: `${BOOKMETER_AUTHOR_SEARCH_KEY}${au}\n${t}`,
    url: bookmeterSearchUrl(t, au),
    accept: 'text/html, */*; q=0.01',
  };
}

/**
 * Bookmeter listings, second look (bookmeter-listings.md 8, 2026-11-25): Bookmeter IGNORES the
 * keyword when its author field is filled (checked live: エロマンガ先生 + 伏見つかさ returns
 * 俺の妹… first, whatever the keyword), so the author-field search above only ever returned the
 * author's 20 most-read books. What it is good for is the author's listings in "recommended"
 * order (by registrations), page by page: every listing with more readers than a book's saved
 * one comes before the page where the counts fall under it. One walk per author; the pages are
 * shared by every book of the author, the pass and stage 4 (the same queue keys).
 */
export const BOOKMETER_AUTHOR_LIST_KEY = 'author-list:';

/** Bookmeter lists 20 listings a page. */
export const BOOKMETER_PAGE_SIZE = 20;

/** The author an author walk is keyed by: the first author without spaces (null: none). */
export function bookmeterAuthor(authors: string[]): string | null {
  const au = (authors[0] ?? '').replace(/\s/gu, '');
  return au && au.toLowerCase() !== 'unknown' ? au : null;
}

/** One page of an author's listings, most registered first. */
export function bookmeterAuthorPage(
  author: string,
  page: number,
): { key: string; url: string; accept: string } {
  return {
    key: `${BOOKMETER_AUTHOR_LIST_KEY}${author}\n${page}`,
    url: `https://bookmeter.com/search?author=${encodeURIComponent(author)}&keyword=&partial=true&sort=recommended&type=japanese&page=${page}`,
    accept: 'text/html, */*; q=0.01',
  };
}

/**
 * The walk reads the next page: this page was full, under the page limit, and its last listing
 * still has more registrations than `stop` (what a better listing must beat). An unknown count
 * goes on.
 */
export function authorWalkGoesOn(
  hits: BookmeterHit[],
  page: number,
  stop: number,
  maxPages: number,
): boolean {
  if (hits.length < BOOKMETER_PAGE_SIZE || page >= maxPages) return false;
  const last = hits[hits.length - 1].registrations;
  return typeof last !== 'number' || last > stop;
}

/**
 * The pages an author walk still reads after `page` (for the card's time left only; it decides
 * nothing). The listings come most registered first, so the fall from page 1's first count to
 * this page's last one, per listing, says how many listings more it takes to reach `stop`.
 * Unknown counts, no fall or no stop: to the cap.
 */
export function walkPagesLeft(
  firstReg: number | null,
  lastReg: number | null,
  page: number,
  stop: number,
  maxPages: number,
): number {
  const most = Math.max(0, maxPages - page);
  if (most === 0) return 0;
  if (typeof firstReg !== 'number' || typeof lastReg !== 'number') return most;
  if (lastReg <= stop) return 0;
  const listings = page * BOOKMETER_PAGE_SIZE - 1;
  if (stop <= 0 || firstReg <= lastReg || lastReg <= 0 || listings <= 0) return most;
  const fall = Math.log(lastReg / firstReg) / listings; // < 0
  const more = Math.log(stop / lastReg) / fall; // listings until the count reaches stop
  return Math.min(most, Math.max(1, Math.ceil(more / BOOKMETER_PAGE_SIZE)));
}

/** True for a Bookmeter search address that asked the old index. */
export function oldBookmeterSearch(url: string): boolean {
  return url.includes('type=japanese_v2');
}

export function bookmeterStoresUrl(id: string): string {
  return `https://bookmeter.com/api/v1/books/${id}/external_book_stores.json`;
}

/** The search answer's books, in Bookmeter's order. */
export function parseBookmeterSearch(body: Buffer | string): BookmeterHit[] {
  const h = typeof body === 'string' ? body : decodeIgnore(body);
  const out: BookmeterHit[] = [];
  for (const li of h.split('<li class="group__book">').slice(1)) {
    const t = /<div class="detail__title"><a href="\/books\/(\d+)">([\s\S]*?)<\/a>/.exec(li);
    if (!t) continue;
    // The same item's cover picture carries the whole title (on the 777,100 stored results:
    // present for every one, still cut for 116).
    const alt = /<a href="\/books\/(\d+)"><img alt="([^"]*)"/.exec(li);
    const whole = alt && alt[1] === t[1] ? unescapeHtml(alt[2]).trim() : '';
    const listTitle = textOf(t[2]);
    const authorsBlock = /<ul class="detail__authors">([\s\S]*?)<\/ul>/.exec(li)?.[1] ?? '';
    const authors = [...authorsBlock.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((m) =>
      pyStrip(unescapeHtml(m[1])),
    );
    const pages = /<div class="detail__page">(\d+)<\/div>/.exec(li);
    const reg =
      /<dt class="options__title">登録<\/dt>\s*<dd class="options__item">([\d,]+)<\/dd>/.exec(li);
    out.push({
      id: t[1],
      title: whole || listTitle,
      listTitle,
      authors: authors.filter((a) => a !== ''),
      pages: pages ? parseInt(pages[1], 10) : null,
      registrations: reg ? parseInt(reg[1].replace(/,/g, ''), 10) : null,
    });
  }
  return out;
}

export interface StoreIds {
  bookwalker?: string;
  isbn?: string;
  rakuten?: string;
  honto?: string;
  ebookjapan?: string;
  unext?: string;
}

/** The real address inside an affiliate redirect (valuecommerce vc_url, moshimo url, a8 a8ejpredirect). */
function unwrap(url: string): string {
  let u = url.startsWith('//') ? 'https:' + url : url;
  for (let i = 0; i < 3; i++) {
    let parsed: URL;
    try {
      parsed = new URL(u);
    } catch {
      return u;
    }
    const inner =
      parsed.searchParams.get('vc_url') ??
      parsed.searchParams.get('url') ??
      parsed.searchParams.get('a8ejpredirect') ??
      parsed.searchParams.get('pc');
    if (!inner || !/^https?:\/\//.test(inner)) return u;
    u = inner;
  }
  return u;
}

/** Store ids from Bookmeter's store list (only ebook pages for honto; print-only links ignored). */
export function parseBookmeterStores(body: Buffer | string): StoreIds {
  let data: unknown;
  try {
    data = JSON.parse(typeof body === 'string' ? body : body.toString('utf8'));
  } catch {
    return {};
  }
  const res = (data as { resources?: unknown })?.resources;
  if (!Array.isArray(res)) return {};
  const out: StoreIds = {};
  for (const r of res) {
    const url =
      typeof (r as { url?: unknown }).url === 'string' ? unwrap((r as { url: string }).url) : '';
    let m: RegExpExecArray | null;
    if ((m = /bookwalker\.jp\/de([0-9a-f-]{36})/.exec(url))) out.bookwalker ??= m[1];
    else if ((m = /kinokuniya\.co\.jp\/f\/dsg-0[0-9]-(97[89]\d{10})/.exec(url))) out.isbn ??= m[1];
    else if ((m = /books\.rakuten\.co\.jp\/(rk|rb)\/([0-9a-z]+)/.exec(url)))
      out.rakuten ??= `${m[1]}/${m[2]}`;
    else if ((m = /honto\.jp\/ebook\/pd_(\d+)\.html/.exec(url))) out.honto ??= m[1];
    else if ((m = /ebookjapan\.yahoo\.co\.jp\/books\/(\d+)\/([0-9A-Za-z]+)/.exec(url)))
      out.ebookjapan ??= `${m[1]}/${m[2]}`;
    else if ((m = /unext\.jp\/book\/title\/(BSD\d+)(?:\/(BID\d+))?/.exec(url)))
      out.unext ??= m[2] ? `${m[1]}/${m[2]}` : m[1];
  }
  return out;
}

const VOLUME_NOTE = /^(?:第?[0-9一二三四五六七八九十百]+[巻話部]?|[上中下]|前編|中編|後編)$/u;
/** A store bonus of the e-book itself (【電子特典付き】, 【イラスト特典付き】, 【電子書籍限定短編】). */
const BONUS_NOTE = /特典|限定|SS|書き下ろし|書下ろし|イラスト付|イラスト入|短編/u;
/** Still an edition when a bonus is named with it (【新装版・イラスト三枚入り】). */
const EDITION_NOTE = /特別版|新装版|特装|完全版|増補|改訂|大活字|横書き|合本|総集編|愛蔵版|復刻/u;

/**
 * The 【…】 notes of a title that name an edition or a collection (【大活字シリーズ】,
 * 【新装版】, 【合本版】): not a volume number (【3】, 【第3巻】, 【上】) and not a store bonus,
 * which marks the e-book itself (measured on the library, WP20e: 【イラスト特典付き】 and
 * 【電子書籍限定書き下ろしSS付き】 hits were the books' own e-book editions, by their ASIN).
 */
export function editionNotes(title: string): string[] {
  return [...nfkc(title).matchAll(/【([^】]*)】/gu)]
    .map((m) => m[1].trim())
    .filter(
      (x) => x !== '' && !VOLUME_NOTE.test(x) && (EDITION_NOTE.test(x) || !BONUS_NOTE.test(x)),
    );
}

/** The reason of a match the chosen rules accepted (acceptBookmeter's second tier). */
export const WHOLE_TITLE_REASON =
  'the whole titles agree (labels, series brackets and a trailing series name set aside), an author and the volume';

/** A hit's 登録 count for the pick (unknown = below every count, so Bookmeter's order decides). */
const regOf = (h: BookmeterHit): number =>
  typeof h.registrations === 'number' && h.registrations >= 0 ? h.registrations : -1;

/**
 * The listing readers log among those that are the book: the most registrations (登録数), on a
 * tie the first in the order given (Bookmeter's). Bookmeter listings, 2026-11-25 (user: "among
 * the listings that are this book, the one with the most registrations").
 */
export function mostRegistered<T extends BookmeterHit>(hits: T[]): T | null {
  let best: T | null = null;
  for (const h of hits) if (!best || regOf(h) > regOf(best)) best = h;
  return best;
}

export type BookmeterBook = {
  title: string;
  authors: string[];
  own?: (string | null | undefined)[];
  /** The chosen rules' other inputs (stage 4's decided series and format, Calibre's title). */
  chosen?: Omit<ChosenBook, 'title' | 'authors'>;
  /**
   * The reading log (bookmeter/match.ts): what the user logged is matched to their book whatever
   * its form, so an audiobook's listing of the book counts. Never set where a link is chosen.
   */
  anyForm?: boolean;
  /**
   * A 「[N巻] …」 listing's own page (bookmeter-rules.ts `listingPageAudio`): one whose page proves
   * it a book's is no audiobook's. Without it (or for a page not read) the title decides, as before.
   */
  listingAudio?: ListingAudio;
};

/** Why a hit that is not this book's listing was set aside by a guard. */
export type BookmeterGuard = 'comic' | 'adaptation' | 'novel' | 'audio';

export interface BookmeterJudged {
  /** Per hit, in the order given: the tier that takes it as this book (null: neither). */
  tier: (1 | 2 | null)[];
  /** Per hit: the guard that set it aside (a comic or an adaptation of a text book, an audiobook). */
  guard: (BookmeterGuard | null)[];
  /** A hit set aside only for an edition note the book does not have. */
  edition: boolean;
  /** The book has no title to compare. */
  noTitle: boolean;
}

/**
 * Every hit judged as acceptBookmeter judges it, each on its own: today's checks on the list's
 * text (tier 1), the chosen rules on the whole titles (tier 2, when `chosen` is given), and
 * (Bookmeter listings, 2026-11-25) two guards on both tiers for a book that is not manga or
 * image-only: a listing with a comic label the book's own title lacks, and an adaptation (the
 * book's author named on the listing only as 原作/原案, beside someone else: a manga of the
 * light novel). Tier 2 keeps its own comic guard (comicFmt) too.
 */
export function judgeBookmeter(hits: BookmeterHit[], book: BookmeterBook): BookmeterJudged {
  const own = (book.own ?? [book.title])
    .filter((t): t is string => typeof t === 'string')
    .map((t) => nfkc(t));
  const edOk = (title: string) => !editionNotes(title).some((n) => !own.some((t) => t.includes(n)));
  const out: BookmeterJudged = {
    tier: hits.map(() => null),
    guard: hits.map(() => null),
    edition: false,
    noTitle: false,
  };
  const want = N(clean(book.title)) ?? '';
  if (!want) {
    out.noTitle = true;
    return out;
  }
  const fmt = book.chosen ? book.chosen.fmt : undefined;
  const textBook = book.chosen !== undefined && fmt !== 'manga' && fmt !== 'image-only';
  const bookComic = COMIC_LABEL.test(nfkc(book.title));
  const comicBook = book.chosen !== undefined && fmt === 'manga';
  const guardOf = (h: BookmeterHit): BookmeterGuard | null => {
    // An audiobook's listing is never a book's link, text or comic (bookmeter-rules.ts).
    if (!book.anyForm && audioListing(h, book.listingAudio)) return 'audio';
    // A comic never takes the novel's listing (manga D2).
    if (comicBook)
      return novelListingForComic(h.listTitle ?? h.title, [book.title, ...own]) ||
        novelListingForComic(h.title, [book.title, ...own])
        ? 'novel'
        : null;
    if (!textBook) return null;
    if (adaptationListing(book.authors, h.authors)) return 'adaptation';
    const listed = h.listTitle ?? h.title;
    if (!bookComic && (COMIC_LABEL.test(nfkc(listed)) || COMIC_LABEL.test(nfkc(h.title))))
      return 'comic';
    return null;
  };
  const authors = new Set(book.authors.map((a) => NA(a)));
  const wantNums = [...nums(book.title)].sort().join(',');
  hits.forEach((h, i) => {
    const listed = h.listTitle ?? h.title;
    if ((N(clean(listed)) ?? '') !== want) return;
    if (!h.authors.some((a) => authors.has(NA(a)))) return;
    if ([...nums(listed)].sort().join(',') !== wantNums) return;
    if (!edOk(listed)) {
      out.edition = true;
      return;
    }
    out.tier[i] = 1;
  });
  if (book.chosen && hits.length) {
    const r = chosenDecision(
      hits.map((h) => ({
        ...h,
        title: h.listTitle ?? h.title,
        full: h.listTitle !== undefined ? h.title : null,
      })),
      { ...book.chosen, title: book.title, authors: book.authors },
      edOk,
    );
    r.failed.forEach((f, i) => {
      if (f.length === 0 && out.tier[i] === null) out.tier[i] = 2;
    });
  }
  hits.forEach((h, i) => {
    if (out.tier[i] === null) return;
    const g = guardOf(h);
    if (g) {
      out.guard[i] = g;
      out.tier[i] = null;
    }
  });
  return out;
}

/** A listing that is this book, and how: acceptBookmeter's tier, or the same-book form. */
export interface BookListing {
  hit: BookmeterHit;
  via: 1 | 2 | SameHow;
}

/**
 * The listings that are this book (Bookmeter listings, second look): the hits judgeBookmeter
 * takes, and, once the book's own listing is known (one of those, or `anchor`: the saved id when
 * the answers show it and no guard set it aside), every other hit the same-book check finds
 * (bookmeter-same.ts). The same-book check never makes a first match. A saved audiobook listing
 * still anchors it: the checks took it as this very volume, only its form is another (measured
 * 2026-12-20: without it 鬼人幻燈抄 2, 3, 6, 9, 10 and one more stayed on their audiobook listings).
 */
export function bookListings(
  hits: BookmeterHit[],
  book: BookmeterBook,
  j: BookmeterJudged = judgeBookmeter(hits, book),
  anchor: string | null = null,
): BookListing[] {
  const out: BookListing[] = [];
  hits.forEach((h, i) => {
    const t = j.tier[i];
    if (t !== null) out.push({ hit: h, via: t });
  });
  const ai = anchor === null ? -1 : hits.findIndex((h) => h.id === anchor);
  if (!out.length && (ai < 0 || (j.guard[ai] !== null && j.guard[ai] !== 'audio'))) return out;
  const sb = {
    title: book.title,
    authors: book.authors,
    series: book.chosen?.series ?? null,
    fmt: book.chosen ? book.chosen.fmt : undefined,
    own: (book.own ?? [book.title]).filter((t): t is string => typeof t === 'string'),
    audio: book.listingAudio,
  };
  hits.forEach((h, i) => {
    if (j.tier[i] !== null || j.guard[i] !== null) return;
    const s = sameBook(h, sb);
    if (s.fails.length === 0 && s.how) out.push({ hit: h, via: s.how });
  });
  return out;
}

/**
 * Match acceptance for Bookmeter (plan section 6): the title, an author and the volume must all
 * agree with the book's decided values. Bookmeter's titles carry the label ("(GAノベル)"), so
 * both sides go through rules v3's clean(), which drops 【…】 notes. WP20e: a hit whose title
 * holds an edition note (editionNotes) the book itself doesn't have is another edition:
 * rejected. The book's own texts are its titles (file, Calibre), the title of the Amazon record
 * the rules identified, and the file's first and last pages (the colophon prints the edition:
 * 【大活字シリーズ】悪の説得術 is that edition's own e-book).
 *
 * More Bookmeter coverage, step 2 (user, 2026-11-23): the first tier runs on the list's own text
 * (`listTitle`, or `title` for results stored before step 2); with `chosen`, the second tier runs
 * the rules the user chose (bookmeter-rules.ts CHOSEN_RULES) on the whole titles.
 *
 * Bookmeter listings (user, 2026-11-25): Bookmeter keeps a listing per edition (paperback, Kindle
 * 版, sometimes two), and the link must go to the one readers log: of the hits either tier takes
 * (judgeBookmeter, with its guards), the one with the most registrations (mostRegistered; the
 * first in Bookmeter's order on a tie or when the counts are not known).
 */
export function acceptBookmeter(
  hits: BookmeterHit[],
  book: BookmeterBook,
): { hit: BookmeterHit; reason: string } | { hit: null; reason: string } {
  const j = judgeBookmeter(hits, book);
  if (j.noTitle) return { hit: null, reason: 'no title to compare' };
  const taken = bookListings(hits, book, j);
  const hit = mostRegistered(taken.map((l) => l.hit));
  if (hit) {
    const via = taken.find((l) => l.hit === hit)!.via;
    const why =
      via === 1
        ? 'title, author and volume agree'
        : via === 2
          ? WHOLE_TITLE_REASON
          : `another listing of the same book (${via})`;
    return {
      hit,
      reason:
        taken.length > 1 && typeof hit.registrations === 'number'
          ? `${why}; the most registered of ${taken.length} listings`
          : why,
    };
  }
  return {
    hit: null,
    reason: j.guard.includes('adaptation')
      ? 'only an adaptation (the book’s author named as 原作 beside another author)'
      : j.guard.includes('comic')
        ? 'only a comic edition (a comic label the book does not have)'
        : j.guard.includes('audio')
          ? 'only an audiobook’s listing (titled 「[N巻] …」)'
          : j.edition
            ? 'only another edition (a 【…】 edition note the book itself does not have)'
            : hits.length
              ? 'no result with the same title, author and volume'
              : 'no results',
  };
}

// ---------------------------------------------------------------- Natively

export const NATIVELY_SITEMAP = 'https://learnnatively.com/sitemap.xml';

/** The /book/ pages of the sitemap, with their Natively id (the slug). */
export function parseNativelySitemap(body: Buffer | string): { id: string; url: string }[] {
  const s = typeof body === 'string' ? body : body.toString('utf8');
  const out: { id: string; url: string }[] = [];
  for (const m of s.matchAll(/<loc>(https:\/\/learnnatively\.com\/book\/([0-9a-z]+)\/)<\/loc>/g)) {
    out.push({ id: m[2], url: m[1] });
  }
  return out;
}

export interface NativelyBook {
  title: string | null;
  isbn10: string | null;
  isbn13: string | null;
  /** Kindle JP ASINs from the page's store links. */
  kindleAsins: string[];
}

/** A Natively book page's own identifiers (from its Next.js data). */
export function parseNativelyBook(body: Buffer | string): NativelyBook | null {
  const h = typeof body === 'string' ? body : decodeIgnore(body);
  for (const m of h.matchAll(
    /<script>self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)<\/script>/g,
  )) {
    let s: string;
    try {
      s = JSON.parse(m[1]) as string;
    } catch {
      continue;
    }
    if (!s.includes('"item":{')) continue;
    let data: unknown;
    try {
      data = JSON.parse(s.slice(s.indexOf(':') + 1));
    } catch {
      continue;
    }
    const d = (Array.isArray(data) ? (data[3] as { data?: unknown })?.data : null) as
      | { item?: Record<string, unknown>; whereToFindUrls?: unknown }
      | null
      | undefined;
    const item = d?.item;
    if (!item) continue;
    const asins = new Set<string>();
    for (const w of Array.isArray(d.whereToFindUrls) ? d.whereToFindUrls : []) {
      const o = w as { url?: unknown; bookType?: unknown; bookProvider?: { slug?: unknown } };
      const slug = o.bookProvider?.slug;
      if (typeof o.url !== 'string') continue;
      if (
        slug !== 'amazon-kindle-jp' &&
        !(o.bookType === 'ebook' && o.url.includes('amazon.co.jp'))
      )
        continue;
      const a = /amazon\.co\.jp\/dp\/([A-Z0-9]{10})/.exec(o.url);
      if (a) asins.add(a[1]);
    }
    const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
    return {
      title: str(item.title),
      isbn10: str(item.isbn),
      isbn13: str(item.isbn13),
      kindleAsins: [...asins],
    };
  }
  return null;
}

/** ISBN-10 to ISBN-13 (978 prefix). */
export function isbn13From10(isbn10: string): string | null {
  const d = isbn10.replace(/-/g, '');
  if (!/^\d{9}[\dX]$/.test(d)) return null;
  const core = '978' + d.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += parseInt(core[i], 10) * (i % 2 ? 3 : 1);
  return core + String((10 - (sum % 10)) % 10);
}

// ---------------------------------------------------------------- NDL

export const NDL_SPARQL = 'https://id.ndl.go.jp/auth/ndla/sparql';

const lit = (s: string) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

/** ndl_sparql.py's query: exact foaf:name matches, the authority's label and katakana reading. */
export function ndlQuery(names: string[]): string {
  const values = names.map((n) => `${lit(n)} ${lit(n)}@ja`).join(' ');
  return `PREFIX xl: <http://www.w3.org/2008/05/skos-xl#>
PREFIX ndl: <http://ndl.go.jp/dcndl/terms/>
PREFIX foaf: <http://xmlns.com/foaf/0.1/>
SELECT ?name ?auth ?label ?yomi WHERE {
  VALUES ?name { ${values} }
  ?ent foaf:name ?name .
  { ?auth foaf:primaryTopic ?ent } UNION { ?ent foaf:primaryTopic ?auth }
  ?auth xl:prefLabel ?pl . ?pl xl:literalForm ?label ; ndl:transcription ?yomi .
  FILTER(lang(?yomi) = "ja-Kana")
} LIMIT 1000`;
}

export interface NdlRow {
  name: string;
  auth: string;
  label: string;
  yomi: string;
}

export function parseNdl(body: Buffer | string): NdlRow[] | null {
  let d: unknown;
  try {
    d = JSON.parse(typeof body === 'string' ? body : body.toString('utf8'));
  } catch {
    return null;
  }
  const b = (d as { results?: { bindings?: unknown } })?.results?.bindings;
  if (!Array.isArray(b)) return null;
  return b.map((x) => {
    const v = (k: string) =>
      String(((x as Record<string, { value?: unknown }>)[k] ?? {}).value ?? '');
    return { name: v('name'), auth: v('auth'), label: v('label'), yomi: v('yomi') };
  });
}

/** NDL's katakana reading in its own "Family, Given" form, life dates removed. */
export function ndlYomi(yomi: string): string {
  return pyStrip(yomi.replace(/,\s*[0-9?]{0,4}\s*-\s*[0-9?]{0,4}\s*$/u, ''));
}

/**
 * The reading of the name itself from one NDL row: NDL's label and reading have the same parts
 * ("青木, 邦子, 陶芸家" / "アオキ, クニコ, トウゲイカ"), and the parts after the name are notes
 * telling namesakes apart (a profession, "pub. 2013", "1886- 薬剤師"; the live Preview of
 * 2026-11-22 found them written into author_sort). The name's parts are the label's first parts
 * that spell the name; without such a label, the parts with a year and those after the second.
 */
export function ndlNameReading(row: NdlRow, name: string): string {
  // Notes in brackets at the end ("堤 (家)" / "ツツミ (ケ)", "角川書店 (2003年)"), unless the
  // name ends with one.
  const paren = /\s*[(（][^()（）]*[)）]\s*$/u;
  let label = row.label.trim();
  let yomi = row.yomi.trim();
  while (!paren.test(nfkc(name)) && paren.test(label) && paren.test(yomi)) {
    label = label.replace(paren, '');
    yomi = yomi.replace(paren, '');
  }
  // The reading's first k parts as NDL wrote them (its spacing kept).
  const commas = [...yomi.matchAll(/\s*,\s*/gu)];
  const cut = (k: number) => pyStrip(k > commas.length ? yomi : yomi.slice(0, commas[k - 1].index));
  const parts = label.split(/\s*,\s*/u);
  const squash = (t: string) => nfkc(t).replace(/[\s・･,、]/gu, '');
  const want = squash(name);
  if (parts.length === commas.length + 1)
    for (let k = 1; k <= parts.length; k++)
      if (squash(parts.slice(0, k).join('')) === want) return cut(k);
  const second = commas.length
    ? yomi.slice(commas[0].index! + commas[0][0].length).split(/\s*,\s*/u)[0]
    : '';
  return cut(second && !/[0-9]|pub\./u.test(second) ? 2 : 1);
}

/**
 * The reading for one name from NDL's rows (ndl:transcription @ja-Kana, "ナツメ, ソウセキ,
 * 1867-1916" -> "ナツメ, ソウセキ"; notes after the name are left out). Namesakes read
 * differently = ambiguous, a best guess (渡部正和: ワタナベ for one, ワタベ for another): the
 * reading of the authority with no note first (the name's main entry), else the most common one;
 * `prefer` (the reading chosen before) when it is one of them. `forms`: each reading as it was
 * stored before notes were left out (ndlYomi), with the name's own reading.
 */
export function ndlReading(
  rows: NdlRow[],
  name: string,
  prefer?: string | null,
): {
  reading: string;
  authority: string;
  ambiguous: boolean;
  forms: [string, string][];
} | null {
  const mine = rows.filter((r) => nfkc(r.name) === nfkc(name));
  if (!mine.length) return null;
  const key = (y: string) => y.replace(/[,\s、]/gu, '');
  const read = mine.map((r) => ({ r, reading: ndlNameReading(r, name) }));
  const counts = new Map<string, number>();
  for (const x of read) counts.set(key(x.reading), (counts.get(key(x.reading)) ?? 0) + 1);
  const plain = read.find((x) => key(x.r.label) !== '' && key(x.r.label) === key(nfkc(name)));
  const common = [...read].sort(
    (a, b) => (counts.get(key(b.reading)) ?? 0) - (counts.get(key(a.reading)) ?? 0),
  )[0];
  const kept = prefer ? read.find((x) => key(x.reading) === key(prefer)) : undefined;
  const pick = kept ?? plain ?? common;
  return {
    reading: pick.reading,
    authority: pick.r.auth,
    ambiguous: counts.size > 1,
    forms: read.map((x) => [ndlYomi(x.r.yomi), x.reading]),
  };
}
