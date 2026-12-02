/**
 * Book reviews (2026-12-02, docs/design/book-reviews.md): the parsers, one per site, tested on
 * pages cut from the measurement's real answers (tests/fixtures/book-reviews/).
 *
 * - Amazon: the 8 reviews on the book's own `/dp/<ASIN>` page (the page the store ratings read),
 *   Amazon's AI summary ("お客様のご意見") and its aspect lines. Only reviews written in Japan
 *   ("…に日本でレビュー済み"; the user, 2026-12-02); a block naming another product is left out.
 * - 読書メーター: one page of `/books/<id>/reviews.json` (40, newest first; the site ignores
 *   every sort or size parameter: measured).
 * - Natively: the written learners' reviews on `/book/<id>/` (the page the level reads), with
 *   the parts the writer marked as spoilers.
 *
 * Each parser fails closed: what it can't read is `unreadable`, and the caller keeps the last
 * good reviews.
 */

export type SpoilerKind = 'none' | 'flag' | 'self' | 'parts';

export interface TextPart {
  text: string;
  spoiler: boolean;
}

export interface ParsedReview {
  id: string;
  author: string | null;
  date: string | null;
  stars: number | null;
  nice: number | null;
  favorites: number | null;
  spoiler: SpoilerKind;
  title: string | null;
  text: string;
  /** Natively: the text in parts, the marked ones spoilers. */
  parts: TextPart[] | null;
  verified: boolean;
}

export type ParsedSet =
  | {
      kind: 'ok';
      total: number | null;
      reviews: ParsedReview[];
      summary?: string | null;
      aspects?: string[];
    }
  | { kind: 'unreadable'; why: string };

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** HTML entities to text. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** An HTML fragment to plain text: paragraphs and line breaks kept as new lines. */
export function htmlText(s: string): string {
  return decodeEntities(
    s
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
      .replace(/<\/(?:h[1-6]|li|div|blockquote)>/gi, '\n')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The writer's own spoiler warning (the user's choice 6, 2026-12-02): the text or title says
 * ネタバレ, other than to say there is none (ネタバレなし/無し/ない/しない/ありません).
 */
export function saysSpoiler(text: string): boolean {
  const t = text.replace(
    /ネタバレ\s*(?:なし|無し|ナシ|ない|しない|しません|ありません|は(?:ない|ありません))/g,
    '',
  );
  return /ネタバレ|ﾈﾀﾊﾞﾚ|ねたばれ/.test(t);
}

// ------------------------------------------------------------------ Amazon

const AMAZON_ASIN_RE = /^[A-Z0-9]{10}$/;

/** The reviews on an Amazon `/dp/<ASIN>` page. */
export function parseAmazonReviews(asin: string, html: string): ParsedSet {
  if (!AMAZON_ASIN_RE.test(asin)) return { kind: 'unreadable', why: 'not an ASIN' };
  // The page must be a product page: the review medley or its count (a page with no reviews
  // still has the count's place); a challenge or another page is unreadable.
  const total = amazonTotal(html);
  const hasWidget =
    html.includes('reviews-medley-widget') || html.includes('acrCustomerReviewText');
  if (!hasWidget && total === null) return { kind: 'unreadable', why: 'no review section' };
  const reviews: ParsedReview[] = [];
  const blocks = html.split(/data-hook="review" class="/).slice(1);
  for (const block of blocks) {
    const seg = block.slice(0, 80_000);
    const id = (seg.match(/customer_review-(R[A-Z0-9]+)_/) || [])[1];
    if (!id) continue;
    // A block about another product (a widget's) is not this book's.
    const owner = (seg.match(/data-asin="([A-Z0-9]{10})"/) || [])[1];
    if (owner && owner !== asin) continue;
    const date = htmlText((seg.match(/data-hook="review-date"[^>]*>([^<]*)/) || [])[1] ?? '');
    if (!/日本で/.test(date)) continue;
    const body = seg.match(/data-hook="reviewRichContentContainer"[^>]*>([\s\S]*?)<\/div>/);
    const text = body ? htmlText(body[1]) : '';
    if (!text) continue;
    const title = htmlText(
      (seg.match(/data-hook="reviewTitle"[^>]*>([\s\S]*?)<\/h5>/) || [])[1] ?? '',
    );
    const stars = Number((seg.match(/a-star-(\d)/) || [])[1] ?? NaN);
    const name = htmlText((seg.match(/class="a-profile-name">([^<]*)/) || [])[1] ?? '');
    reviews.push({
      id,
      author: name || null,
      date: date.replace(/に日本でレビュー済み.*$/, '').trim() || null,
      stars: stars >= 1 && stars <= 5 ? stars : null,
      nice: null,
      favorites: null,
      spoiler: saysSpoiler(`${title}\n${text}`) ? 'self' : 'none',
      title: title || null,
      text,
      parts: null,
      verified: /avp-badge/.test(seg),
    });
  }
  return {
    kind: 'ok',
    total,
    reviews,
    summary: amazonSummary(html),
    aspects: [...new Set(html.match(/[0-9,]+人のお客様が「[^」<]+」に言及しています/g) ?? [])],
  };
}

function amazonTotal(html: string): number | null {
  const m = html.match(/id="acrCustomerReviewText"[^>]*aria-label="([\d,]+)/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/** Amazon's AI summary: base64 JSON (k-data.fragments) in a comment after お客様のご意見. */
function amazonSummary(html: string): string | null {
  const i = html.indexOf('お客様のご意見');
  if (i < 0) return null;
  for (const m of html.slice(i, i + 80_000).matchAll(/k-injected k\+b64 ([A-Za-z0-9+/=]+)/g)) {
    try {
      const k = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')) as {
        'k-data'?: { fragments?: { inertText?: string; text?: string }[] };
      };
      const fr = k['k-data']?.fragments;
      if (Array.isArray(fr)) {
        const text = fr
          .map((f) => f.inertText ?? f.text ?? '')
          .join('')
          .trim();
        return text || null;
      }
    } catch {
      // Not this one.
    }
  }
  return null;
}

// ------------------------------------------------------------------ 読書メーター

export const BOOKMETER_PAGE_SIZE = 40;

export function bookmeterReviewsUrl(id: string, page: number): string {
  return `https://bookmeter.com/books/${encodeURIComponent(id)}/reviews.json?offset=${page * BOOKMETER_PAGE_SIZE}&limit=${BOOKMETER_PAGE_SIZE}`;
}

/** One page of 読書メーター's review list. */
export function parseBookmeterReviews(body: string): ParsedSet {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return { kind: 'unreadable', why: 'not JSON' };
  }
  const o = j as {
    metadata?: { count?: unknown };
    resources?: unknown;
  };
  if (!o || typeof o !== 'object' || !Array.isArray(o.resources))
    return { kind: 'unreadable', why: 'no review list' };
  const count = Number(o.metadata?.count);
  const reviews: ParsedReview[] = [];
  for (const raw of o.resources as Record<string, unknown>[]) {
    if (!raw || typeof raw !== 'object') continue;
    const id = raw.id;
    const text = typeof raw.content === 'string' ? raw.content.trim() : '';
    if ((typeof id !== 'number' && typeof id !== 'string') || !text) continue;
    const nice = (raw.nice as { count?: unknown } | undefined)?.count;
    const flagged = (raw.netabare as { netabare?: unknown } | undefined)?.netabare === true;
    const user = (raw.user as { name?: unknown } | undefined)?.name;
    const date = typeof raw.created_at === 'string' ? raw.created_at : null;
    reviews.push({
      id: String(id),
      author: typeof user === 'string' ? user : null,
      date: date && date !== '日付不明' ? date : null,
      stars: null,
      nice: typeof nice === 'number' ? nice : 0,
      favorites: null,
      spoiler: flagged ? 'flag' : saysSpoiler(text) ? 'self' : 'none',
      title: null,
      text,
      parts: null,
      verified: false,
    });
  }
  return { kind: 'ok', total: Number.isFinite(count) ? count : null, reviews };
}

// ------------------------------------------------------------------ Natively

/** The written learners' reviews on a Natively book page. */
export function parseNativelyWrittenReviews(html: string): ParsedSet {
  if (!html.includes('id="reviews"') && !html.includes('reviews-section-summary'))
    return { kind: 'unreadable', why: 'no review section' };
  const totalM = html.match(/number-of-ratings">(\d[\d,]*)<!-- --> review/);
  const reviews: ParsedReview[] = [];
  const blocks = html.split('general-review-display written-review').slice(1);
  blocks.forEach((b, i) => {
    const md = b.match(/class="markdown[^"]*">([\s\S]*?)<\/div>/);
    if (!md) return;
    const parts = nativelyParts(md[1]);
    const text = parts.map((p) => p.text).join('');
    if (!text.trim()) return;
    const user = htmlText((b.match(/class="username"[^>]*>([^<]*)/) || [])[1] ?? '');
    const date = htmlText((b.match(/class="large-display">([^<]*)/) || [])[1] ?? '');
    const fav = Number((b.match(/class="favorite-count">(\d+)/) || [])[1] ?? 0);
    const marked = parts.some((p) => p.spoiler);
    reviews.push({
      id: `${user || 'r'}:${date || i}`,
      author: user || null,
      date: date || null,
      stars: null,
      nice: null,
      favorites: fav,
      spoiler: marked ? 'parts' : saysSpoiler(text) ? 'self' : 'none',
      title: null,
      text,
      parts: marked ? parts : null,
      verified: false,
    });
  });
  return {
    kind: 'ok',
    total: totalM ? Number(totalM[1].replace(/,/g, '')) : reviews.length,
    reviews,
  };
}

/** Markers for the spoiler parts while the HTML becomes text (private-use characters). */
const OPEN = String.fromCharCode(0xe000);
const CLOSE = String.fromCharCode(0xe001);

/** A review's markdown in parts; `<span class="spoiler…">…</span>` marks a spoiler part. */
export function nativelyParts(html: string): TextPart[] {
  // The spoiler spans become markers, the whole is turned to text once, then split on them.
  const marked = html.replace(
    /<span class="spoiler[^"]*">([\s\S]*?)<\/span><\/span>/g,
    (_m, inner: string) => `${OPEN}${inner}${CLOSE}`,
  );
  const text = htmlText(marked);
  const parts: TextPart[] = [];
  for (const piece of text.split(new RegExp(`(${OPEN}[^${CLOSE}]*${CLOSE})`))) {
    if (!piece) continue;
    const spoiler = piece.startsWith(OPEN);
    const t = spoiler ? piece.slice(1, -1) : piece;
    if (t) parts.push({ text: t, spoiler });
  }
  return parts;
}
