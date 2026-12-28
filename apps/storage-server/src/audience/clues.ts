/**
 * What the cleanup's saved answers say about whom a book is for (docs/design/readers-filter.md):
 * only the few facts the rules (rules.ts) read, so a page or a record is read once and its facts
 * kept in ttsu.db `audience_facts`. Pure code.
 */

/** A BOOK☆WALKER book page: its own genre tags that name readers, and whether it is 新文芸. */
export interface BookwalkerFacts {
  tags: string[];
  /** BOOK☆WALKER's category 新文芸: large-format web novels, whose shelf needs the story check. */
  big?: 1;
}

/** Stage 4's record of a book: the titles that carry its imprint, and its BOOK☆WALKER page. */
export interface OnlineFacts {
  /** The matched Amazon record's title. */
  amazon?: string;
  /** The accepted 読書メーター listing's title. */
  bookmeter?: string;
  /** BOOK☆WALKER's own keywords and page. */
  keywords?: string;
  url?: string;
}

/** Stage 5's evidence of a book. */
export interface Stage5Facts {
  /** The matched Amazon record's categories that name readers. */
  categories: string[];
  /** The record has categories at all (its title's imprint is then trusted). */
  any?: 1;
  /** The authors a manga's catalog lookup was made with. */
  authors: string[];
}

/** The BOOK☆WALKER tags that name readers. */
const READER_TAGS = new Set([
  '男性向け',
  '女性向け',
  'KADOKAWA(女性向け)',
  '少年マンガ',
  '青年マンガ',
  '少女マンガ',
  '女性マンガ',
  'こども',
  '児童文学・童話・絵本',
  // Kept for learning the imprints only (scripts/audience-labels.ts).
  'BL',
  'TL',
  'ボーイズラブ',
  'ティーンズラブ',
]);
const MANGA_SHELVES = new Set(['少年マンガ', '青年マンガ', '少女マンガ', '女性マンガ']);

const clean = (s: string): string =>
  s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .trim()
    .replace(/\s+/g, ' ');

/**
 * The readers a BOOK☆WALKER page names, from the book's own genre list (its ジャンル section):
 * the other tag links of a page belong to its menus and to other books.
 */
export function bookwalkerFacts(html: string): BookwalkerFacts {
  const section =
    /<section class="t-c-detail-about-genre">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? '';
  const tags = new Set<string>();
  for (const m of section.matchAll(
    /<a\s+href="https:\/\/bookwalker\.jp\/tag\/\d+\/"[^>]*>([\s\S]*?)<\/a>/g,
  )) {
    const tag = clean(m[1]);
    if (READER_TAGS.has(tag)) tags.add(tag);
  }
  const categories = [...html.matchAll(/t-c-detail-categories__link"[^>]*>([\s\S]*?)<\/a>/g)]
    .slice(0, 14)
    .map((m) => clean(m[1]));
  const title = clean(/<title>([^<]*)/.exec(html)?.[1] ?? '');
  const big = categories.includes('新文芸') || title.includes('- 新文芸');
  return { tags: [...tags], ...(big ? { big: 1 as const } : {}) };
}

/** A MyAnimeList manga page's demographics ("Shounen", "Josei"). */
export function malFacts(html: string): string[] {
  const part =
    /<span class="dark_text">Demographics?:<\/span>([\s\S]*?)(?:<\/div>|<br>)/.exec(html)?.[1] ??
    '';
  return [...part.matchAll(/title="([^"]+)"/g)].map((m) => m[1]);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export interface OnlineRecord {
  amazon?: { product?: { title?: unknown } | null } | null;
  bookwalker?: { detail?: { keywords?: unknown; url?: unknown } | null } | null;
  bookmeter?: {
    hits?: { id?: unknown; title?: unknown }[] | null;
    accepted?: { id?: unknown } | null;
  } | null;
}

export function onlineFacts(record: OnlineRecord): OnlineFacts {
  const accepted = record.bookmeter?.accepted?.id;
  const hit =
    accepted === undefined
      ? undefined
      : (record.bookmeter?.hits ?? []).find((h) => h.id === accepted);
  const out: OnlineFacts = {
    amazon: str(record.amazon?.product?.title),
    bookmeter: str(hit?.title),
    keywords: str(record.bookwalker?.detail?.keywords),
    url: str(record.bookwalker?.detail?.url),
  };
  return JSON.parse(JSON.stringify(out)) as OnlineFacts;
}

export function stage5Facts(evidence: {
  amazon_categories?: string[] | null;
  authors?: string[] | null;
}): Stage5Facts {
  const all = evidence.amazon_categories ?? [];
  return {
    categories: [
      ...new Set(
        all.filter(
          (c) => MANGA_SHELVES.has(c) || /^(?:絵本・児童書|ボーイズラブ|ティーンズラブ)/.test(c),
        ),
      ),
    ],
    ...(all.length > 0 ? { any: 1 as const } : {}),
    authors: evidence.authors ?? [],
  };
}
