/**
 * Store ratings (2026-11-25, docs/design/store-ratings.md): the rating on a book's store page.
 * Each parser reads only the book's own figures (a store page also shows other products' stars).
 * Checked on the cleanup's cached pages (2,000 random books, 2026-11-24) and live pages.
 *
 * - Amazon (`/dp/<ASIN>`): `#acrPopover title="5つ星のうち4.7"` and `#acrCustomerReviewText
 *   aria-label="217 レビュー"` (the other "5つ星のうち" on the page belong to other products). A
 *   product page without them has no ratings yet.
 * - BOOK☆WALKER (`/de<id>/`): the JSON-LD `Product` whose `url` is the book's own page, with
 *   `aggregateRating {ratingValue, reviewCount}` when it has reviews. A Japan-only title seen from
 *   abroad is an error page (`t-p-detail--error`, "日本国内のみでの販売"): `blocked`.
 * - 読書メーター (`/books/<id>`): no stars; 登録数 (`.bm-details-side__pickup` after "登録数") and
 *   the 感想・レビュー count (`.content__count`).
 * - Goodreads (`/book/show/<id>`, English books, migration 43): `__NEXT_DATA__`'s Apollo state:
 *   `ROOT_QUERY.getBookByLegacyId` → the Book (its `legacyId` must be the saved id) → its Work's
 *   `stats` (averageRating, ratingsCount, ratingsCountDist, textReviewsCount: every edition
 *   together, the figure Goodreads shows) and `getSocialSignals` (currently reading, want to read).
 * - Amazon US (`amazon.com/dp/<ASIN>`, English books): `#acrPopover title="4.5 out of 5 stars"` and
 *   `#acrCustomerReviewText aria-label="40,233 Reviews"`; a product page without them has no
 *   ratings yet (stop 1, 2026-12-08: 410 rated and 2 unrated of the cleanup's 429 saved pages).
 */

/** Figures shown on the tap only (Goodreads: ratings per star 1-5, currently reading, want to read). */
export interface RatingExtra {
  stars?: number[];
  currentlyReading?: number;
  wantToRead?: number;
}

export type ParsedRating =
  /** The page's figures. `avg` is null on 読書メーター (no stars). */
  | {
      kind: 'rating';
      avg: number | null;
      count: number;
      reviews: number | null;
      extra?: RatingExtra;
    }
  /** The book's page, with no ratings yet. */
  | { kind: 'none'; extra?: RatingExtra }
  /** Not a page we can read (an error page, a changed format). */
  | { kind: 'unreadable' }
  /**
   * The store hides the book from the fetcher's country: BOOK☆WALKER's error page "この作品は、
   * 日本国内のみでの販売となります。" (Japan-only titles; the VPN exits in the United States).
   */
  | { kind: 'blocked' };

const num = (s: string): number => Number(s.replace(/[,，]/g, ''));

export function parseAmazonRating(html: string): ParsedRating {
  const avg = /id="acrPopover"[^>]*?title="5つ星のうち\s*([0-9]+(?:\.[0-9]+)?)"/.exec(html);
  const count =
    /id="acrCustomerReviewText"[^>]*?aria-label="([\d,]+)\s*(?:レビュー|個の評価|件の評価|件のレビュー)"/.exec(
      html,
    ) ??
    /id="acrCustomerReviewText"[^>]*>\s*\(?([\d,]+)\)?\s*(?:個の評価|件の評価)?\s*</.exec(html);
  if (avg && count) {
    const a = Number(avg[1]);
    const n = num(count[1]);
    if (a >= 1 && a <= 5 && Number.isSafeInteger(n) && n > 0) {
      return { kind: 'rating', avg: a, count: n, reviews: null };
    }
    return { kind: 'unreadable' };
  }
  // A product page (its title block) without the rating block: nobody rated it yet.
  if (/id="productTitle"/.test(html) || /id="ebooksProductTitle"/.test(html))
    return { kind: 'none' };
  return { kind: 'unreadable' };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `id` is the saved BOOK☆WALKER id (the uuid after /de). */
export function parseBookwalkerRating(html: string, id: string): ParsedRating {
  const want = id.toLowerCase();
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]);
    } catch {
      continue;
    }
    for (const o of Array.isArray(data) ? data : [data]) {
      if (!isObj(o) || o['@type'] !== 'Product') continue;
      if (typeof o.url === 'string' && !o.url.toLowerCase().includes(want)) continue;
      const r = o.aggregateRating;
      if (!isObj(r)) return { kind: 'none' };
      const avg = Number(r.ratingValue);
      const count = Number(r.reviewCount ?? r.ratingCount);
      if (avg >= 1 && avg <= 5 && Number.isSafeInteger(count) && count > 0) {
        return { kind: 'rating', avg, count, reviews: null };
      }
      return { kind: 'none' };
    }
  }
  if (/t-p-detail--error/.test(html) && /日本国内のみでの販売/.test(html))
    return { kind: 'blocked' };
  return { kind: 'unreadable' };
}

export function parseBookmeterCounts(html: string): ParsedRating {
  const reg =
    /登録数<\/dt>\s*<dd[^>]*>\s*<span[^>]*bm-details-side__pickup[^>]*>\s*([\d,]+)\s*</.exec(html);
  if (!reg) return { kind: 'unreadable' };
  const reviews = /感想・レビュー\s*<div class="content__count">\s*([\d,]+)\s*</.exec(html);
  return {
    kind: 'rating',
    avg: null,
    count: num(reg[1]),
    reviews: reviews ? num(reviews[1]) : null,
  };
}

/**
 * `savedId` is the saved Goodreads id. A page whose book is another edition (a redirect) is
 * unreadable: its id is not the one the book carries. `merged`: the caller found that Goodreads
 * merged the saved id into the page's book (`goodreadsMergedTitle`, its title the book's).
 */
export function parseGoodreadsRating(html: string, savedId: string, merged = false): ParsedRating {
  const data = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!data) return { kind: 'unreadable' };
  let state: unknown;
  try {
    state = (JSON.parse(data[1]) as { props?: { pageProps?: { apolloState?: unknown } } }).props
      ?.pageProps?.apolloState;
  } catch {
    return { kind: 'unreadable' };
  }
  if (!isObj(state) || !isObj(state.ROOT_QUERY)) return { kind: 'unreadable' };
  const root = state.ROOT_QUERY;
  const key = Object.keys(root).find((k) => k.startsWith('getBookByLegacyId'));
  const ref = key && isObj(root[key]) ? (root[key] as Obj).__ref : undefined;
  const book = typeof ref === 'string' ? state[ref] : undefined;
  if (!isObj(book) || (!merged && String(book.legacyId) !== savedId)) return { kind: 'unreadable' };
  const workRef = isObj(book.work) ? book.work.__ref : undefined;
  const work = typeof workRef === 'string' ? state[workRef] : undefined;
  const stats = isObj(work) ? work.stats : undefined;
  if (!isObj(stats)) return { kind: 'unreadable' };
  const count = Number(stats.ratingsCount);
  const avg = Number(stats.averageRating);
  const reviews = Number(stats.textReviewsCount);
  if (!Number.isSafeInteger(count) || count < 0) return { kind: 'unreadable' };
  const extra: RatingExtra = {};
  const dist = stats.ratingsCountDist;
  if (Array.isArray(dist) && dist.length === 5 && dist.every((n) => Number.isSafeInteger(n)))
    extra.stars = dist as number[];
  for (const k of Object.keys(root)) {
    if (!k.startsWith('getSocialSignals') || !Array.isArray(root[k])) continue;
    for (const sig of root[k] as unknown[]) {
      if (!isObj(sig) || !Number.isSafeInteger(sig.count)) continue;
      if (sig.name === 'CURRENTLY_READING') extra.currentlyReading = sig.count as number;
      if (sig.name === 'TO_READ') extra.wantToRead = sig.count as number;
    }
  }
  if (count === 0) return { kind: 'none', extra };
  if (!(avg >= 1 && avg <= 5)) return { kind: 'unreadable' };
  return {
    kind: 'rating',
    avg,
    count,
    reviews: Number.isSafeInteger(reviews) && reviews >= 0 ? reviews : null,
    extra,
  };
}

export function parseAmazonUsRating(html: string): ParsedRating {
  const avg = /id="acrPopover"[^>]*?title="([0-9]+(?:\.[0-9]+)?) out of 5 stars"/.exec(html);
  const count =
    /id="acrCustomerReviewText"[^>]*?aria-label="([\d,]+)\s*(?:Reviews?|ratings?|global ratings?)"/.exec(
      html,
    ) ??
    /id="acrCustomerReviewText"[^>]*>\s*\(?([\d,]+)\)?\s*(?:global )?(?:ratings?|reviews?)?\s*</.exec(
      html,
    );
  if (avg && count) {
    const a = Number(avg[1]);
    const n = num(count[1]);
    if (a >= 1 && a <= 5 && Number.isSafeInteger(n) && n > 0) {
      return { kind: 'rating', avg: a, count: n, reviews: null };
    }
    return { kind: 'unreadable' };
  }
  if (/id="productTitle"/.test(html) || /id="ebooksProductTitle"/.test(html))
    return { kind: 'none' };
  return { kind: 'unreadable' };
}
