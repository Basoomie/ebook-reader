/**
 * Whom each light novel and manga is for: male readers, female readers, both or not known
 * (docs/design/readers-filter.md, rules v7, measured 2026-12-27). Pure code; the lists of imprints
 * it uses are in labels.ts, made by scripts/audience-labels.ts and frozen, so a new arrival never
 * moves the answer of other books' imprints.
 *
 * 1. A book's own clues: BOOK☆WALKER's shelf, Amazon's category, a manga's MyAnimeList, AniList
 *    and Wikipedia readers, its BL / TL genre. Its imprint only when none of them speaks.
 * 2. Outside a one-sided imprint BOOK☆WALKER's shelf follows the imprint, not the story: "male"
 *    needs a male lead and no female lead, villainess or otome game; "female" falls when the lead
 *    is male and none of those.
 * 3. Clues that disagree: not known. One source naming both: both.
 * 4. No clue of its own: the value every known volume of the series (or of the same title and
 *    author) has.
 * 5. Comic Gene and コミック百合姫 stay not known: their shelves are wrong for their readers.
 * 6. A light novel without any clue, in its series or of the same title neither (`noClue`), may
 *    have an extra answer (extra.ts). Sources that disagree and children's titles never do.
 */
import { authorNames, nameKey, unitKeyOf } from './works';
import { F, K, M } from './sides';
import type { BookwalkerFacts, OnlineFacts, Stage5Facts } from './clues';

/** Raise when a rule or a list changes: every book is worked out again. */
export const AUDIENCE_RULES_VERSION = 1;

export { F, K, M };

// After M / F / children: the four manga shelves.
const SHONEN = 8;
const SEINEN = 16;
const SHOJO = 32;
const JOSEI = 64;
const SEX = M | F;
const FINE = SHONEN | SEINEN | SHOJO | JOSEI;
/** Sources that disagree. */
const CONFLICT = -1;

/** The stored answers (book_audience.auto). */
export const MALE = 1;
export const FEMALE = 2;
export const BOTH = 3;
export const UNKNOWN = 4;
export type AudienceValue = 1 | 2 | 3 | 4;

const SHELF: Readonly<Record<string, number>> = {
  少年マンガ: SHONEN | M,
  青年マンガ: SEINEN | M,
  少女マンガ: SHOJO | F,
  女性マンガ: JOSEI | F,
};
const DEMOGRAPHIC: Readonly<Record<string, number>> = {
  Shounen: SHONEN | M,
  Seinen: SEINEN | M,
  Shoujo: SHOJO | F,
  Josei: JOSEI | F,
  Kids: K,
};
const WIKI: readonly (readonly [string, number])[] = [
  ['少年漫画', SHONEN | M],
  ['青年漫画', SEINEN | M],
  ['少女漫画', SHOJO | F],
  ['女性漫画', JOSEI | F],
];

const LOVE_TAGS = new Set(['ボーイズラブ', 'ティーンズラブ', "Boys' love", "Teens' love"]);
const FORMATS: Readonly<Record<string, BookFormat>> = {
  ライトノベル: 'LN',
  'Light novel': 'LN',
  小説: 'other',
  Novel: 'other',
  ノンフィクション: 'other',
  Nonfiction: 'other',
  マンガ: 'manga',
  Manga: 'manga',
  画像のみ: 'other',
  'Image-only': 'other',
};
export type BookFormat = 'LN' | 'manga' | 'other';

/** A catalog's answer for a manga work (stage 5's manga_catalog_units). */
export interface WorkFacts {
  /** AniList's demographic tags with their rank. */
  ani: Readonly<Record<string, number>> | null;
  /** MyAnimeList's demographics. */
  mal: readonly string[];
  /** Wikipedia's ジャンル. */
  wiki: string | null;
}

export interface AudienceBook {
  id: string;
  /** Its series (the same name in the same library), null without one. */
  series: string | null;
  seriesName: string | null;
  title: string;
  publisher: string | null;
  english: boolean;
  tags: readonly string[];
  authors: readonly string[];
  /** Its BOOK☆WALKER identifier. */
  bookwalker: string | null;
  online: OnlineFacts | null;
  stage5: Stage5Facts | null;
  /** Its BOOK☆WALKER page (online.url), when kept. */
  page: BookwalkerFacts | null;
}

/** An imprint's readers. `men` and `women`: known labels; the rest learned (labels.ts). */
export interface Imprints {
  novels: ReadonlyMap<string, number>;
  manga: ReadonlyMap<string, number>;
}

const nfkc = (s: string | null | undefined): string => (s ?? '').normalize('NFKC');
const squeeze = (s: string): string => nfkc(s).replace(/\s+/g, '').toLowerCase();

const IMPRINT_WORDS =
  /文庫|ノベル|新書|ブックス|BOOKS|NOVEL|コミック|COMIC|選書|叢書|レーベル|ぶんこ|KC|文芸|FICTIONS|ルナ|アイリス|ファンタジー|アリアンローズ|サーガフォレスト|メルティ|ジャンプ|マーガレット|サンデー|フラワー|ヤング|花とゆめ/i;

/** Women's romance labels, read from a title whatever their name looks like. */
export const WOMENS_LABELS: ReadonlySet<string> = new Set([
  '濃蜜ラブルージュ',
  '濃蜜ラブルージュf+',
  'ロイヤルキス',
  'らぶドロップス',
  'チュールキス',
  'フェアリーキス',
  'ルキア',
  '無敵恋愛s*girl',
  'ムーンドロップス',
  '夢中文庫クリスタル',
  '夢中文庫プランセ',
  '夢中文庫ペアーレ',
  '蜜夢文庫',
  'マリーローズ文庫',
  'tlボンボンショコラ文庫',
  'ヴァニラ文庫',
  'ジュエル文庫',
  'eロマンス文庫',
  'ソーニャ文庫',
  'ティアラ文庫',
  'トパーズノベルス',
]);

const CHILDRENS_LABELS: ReadonlySet<string> = new Set([
  '角川つばさ文庫',
  '講談社青い鳥文庫',
  '集英社みらい文庫',
  '野いちごジュニア文庫',
  '双葉社ジュニア文庫',
  '小学館ジュニア文庫',
  '岩波少年文庫',
  'ポプラキミノベル',
  'toジュニア文庫',
]);

/** 電撃文庫 あ-1-2 → 電撃文庫. */
const withoutShelfMark = (s: string): string =>
  squeeze(s.replace(/\s*[ぁ-んァ-ヶ]{1,2}[- ]?\d.*$/, ''));

/** The label in the brackets a store title ends with. */
function bracketLabel(title: string, open: RegExp): string | null {
  return open.exec(nfkc(title))?.[1] ?? null;
}
const PLAIN_END = /\(([^()]{2,30})\)\s*$/;
const ANY_END = /[(（]([^()（）]{2,30})[)）]\s*$/;

/** The book's imprint as the stores write it, or null. */
export function imprintOf(b: AudienceBook, format: BookFormat, novel: boolean): string | null {
  let label: string | null = null;
  const { online } = b;
  if (online?.keywords && online.url && b.bookwalker !== null) {
    const words = nfkc(online.keywords)
      .split(',')
      .map((w) => w.trim());
    if (words.length >= 4 && words[words.length - 1] === '電子書籍') {
      const l = words[words.length - 3];
      const people = new Set(b.authors.map(squeeze));
      if (l && !b.authors.includes(l) && !people.has(squeeze(l)) && IMPRINT_WORDS.test(l))
        label = l;
    }
  }
  const named = (title: string | undefined): string | null => {
    const l = title ? bracketLabel(title, PLAIN_END) : null;
    return l && IMPRINT_WORDS.test(l) ? l : null;
  };
  if (!label && b.stage5?.any) label = named(online?.amazon);
  if (!label) label = named(online?.bookmeter);
  let key = label ? withoutShelfMark(label) || null : null;
  if (!key) {
    // A store title is read when it is this book's, also without Amazon's categories.
    const start = Array.from(nameKey(b.title)).slice(0, 6).join('');
    const titles = [online?.amazon, online?.bookmeter].filter(
      (t): t is string => !!t && start !== '' && nameKey(t).includes(start),
    );
    for (const t of titles) {
      const l = bracketLabel(t, ANY_END);
      if (l && IMPRINT_WORDS.test(l)) key = withoutShelfMark(l) || null;
      if (key) break;
    }
    for (const t of key ? [] : titles) {
      const l = squeeze(bracketLabel(t, ANY_END) ?? '');
      if (WOMENS_LABELS.has(l)) {
        key = l;
        break;
      }
    }
    if (
      !key &&
      (format === 'LN' || novel) &&
      (b.publisher ?? '').includes('キルタイムコミュニケーション') &&
      !isLove(b)
    )
      key = 'キルタイム';
  }
  return key?.startsWith('デジタル版') ? key.slice('デジタル版'.length) : key;
}

const NOVEL_TAGS = new Set(['小説', 'Novel']);

export function formatOf(tags: readonly string[]): BookFormat {
  const tag = tags.find((t) => FORMATS[t] !== undefined);
  return tag === undefined ? 'other' : FORMATS[tag];
}

export const isLove = (b: { tags: readonly string[] }): boolean =>
  b.tags.some((t) => LOVE_TAGS.has(t));

const neverLabeled = (imprint: string): boolean =>
  imprint.includes('ジーンシリーズ') || imprint.startsWith('百合姫');

/** A title without its volume number, with its first author: the same work without a series. */
function workKey(b: AudienceBook): string | null {
  const title = b.title
    .normalize('NFKC')
    .replace(/[【[].*?[】\]]/g, '')
    .trim()
    .replace(/(第?\s*[(]?\d+[)]?\s*[巻話]?|[(]?[上中下][)]?)\s*$/, '');
  const key = nameKey(title);
  const authors = authorNames(b.authors);
  if (Array.from(key).length < 4 || authors.length === 0) return null;
  return `${key}\n${nameKey(authors[0])}`;
}

interface Item {
  book: AudienceBook;
  format: BookFormat;
  /** Its own name for grouping: an English book never shares with a Japanese one. */
  kind: string;
  imprint: string | null;
  /** The books it takes an answer from: its series, else every book of the same title and author. */
  group: string | null;
  /** The groups it is in: also a book of a series answers for one of the same title without one. */
  groups: string[];
}

/** source → the readers it names. */
type Clues = Map<'bw' | 'amazon' | 'love' | 'mal' | 'ani' | 'wiki' | 'imprint', number>;

/** The book's own clues, its imprint left out. */
export function ownClues(b: AudienceBook, format: BookFormat, work: WorkFacts | undefined): Clues {
  const out: Clues = new Map();
  const put = (k: 'bw' | 'amazon' | 'love' | 'mal' | 'ani' | 'wiki', v: number) => {
    if (v) out.set(k, v);
  };
  const id = b.bookwalker
    ?.replace(/^\/+|\/+$/g, '')
    .split('/')
    .pop()
    ?.replace(/^de/, '');
  if (b.page && id && b.online?.url?.includes(id)) {
    const has = (t: string) => b.page!.tags.includes(t);
    let v = 0;
    if (has('男性向け')) v |= M;
    if (has('女性向け') || has('KADOKAWA(女性向け)')) v |= F;
    if (format === 'manga') for (const [t, bits] of Object.entries(SHELF)) if (has(t)) v |= bits;
    if (has('こども') || has('児童文学・童話・絵本')) v |= K;
    put('bw', v);
  }
  let v = 0;
  for (const c of b.stage5?.categories ?? []) {
    v |= SHELF[c] ?? 0;
    // Amazon's children's shelf is wrong for novels: it counts for manga only.
    if (c.startsWith('絵本・児童書') && format === 'manga') v |= K;
    if (/^(?:ボーイズラブ|ティーンズラブ)/.test(c)) v |= F;
  }
  put('amazon', v);
  if (isLove(b)) put('love', F);
  if (format === 'manga' && work) {
    put(
      'mal',
      work.mal.reduce((n, d) => n | (DEMOGRAPHIC[d] ?? 0), 0),
    );
    const ranks = Object.entries(work.ani ?? {}).filter(([t]) => DEMOGRAPHIC[t]);
    const top = Math.max(0, ...ranks.map(([, r]) => r));
    put('ani', ranks.reduce((n, [t, r]) => (r >= top * 0.75 ? n | DEMOGRAPHIC[t] : n), 0) & ~K);
    put(
      'wiki',
      WIKI.reduce((n, [w, bits]) => (work.wiki?.includes(w) ? n | bits : n), 0),
    );
  }
  return out;
}

const femaleStory = (tags: ReadonlySet<string>): boolean =>
  tags.has('女性主人公') || tags.has('悪役令嬢') || tags.has('乙女ゲーム');

/** One book's own answer: bits, null (no clue) or CONFLICT. */
function ownAnswer(
  item: Item,
  work: WorkFacts | undefined,
  imprints: Imprints,
  storyTags: () => ReadonlySet<string>,
): number | null {
  const { book, format, imprint, kind } = item;
  if (imprint && CHILDRENS_LABELS.has(imprint)) return K;
  if (imprint && neverLabeled(imprint)) {
    if (format === 'manga' || imprint.startsWith('百合姫')) return null;
  }
  const clues = ownClues(book, format, work);
  const list = format === 'manga' ? imprints.manga : imprints.novels;
  const side = imprint ? list.get(imprint) : undefined;
  if (side) clues.set('imprint', side);
  const drop = (bit: number) => {
    const left = (clues.get('bw') as number) & ~bit;
    if (left) clues.set('bw', left);
    else clues.delete('bw');
  };
  const story = kind === 'LN';
  const oneSided = imprint !== null && imprints.novels.has(imprint);
  if (story && (clues.get('bw') ?? 0) & M && (book.page?.big || !oneSided)) {
    const tags = storyTags();
    if (!tags.has('男性主人公') || femaleStory(tags)) drop(M);
  }
  if (clues.size > 1) clues.delete('imprint');
  if (story && (clues.get('bw') ?? 0) & F && !oneSided && !clues.has('love')) {
    const tags = storyTags();
    if (tags.has('男性主人公') && !femaleStory(tags)) drop(F);
  }
  if (clues.size === 0) return null;
  const values = [...clues.values()];
  if (new Set(values.map((v) => v & SEX).filter(Boolean)).size > 1) return CONFLICT;
  const all = values.reduce((n, v) => n | v, 0);
  // The four manga shelves disagree far more often than their readers: then only M / F stay.
  return new Set(values.map((v) => v & FINE).filter(Boolean)).size > 1 ? all & ~FINE : all;
}

function toValue(bits: number | null): AudienceValue {
  if (bits === null || bits === CONFLICT) return UNKNOWN;
  const sex = bits & SEX;
  return sex === M ? MALE : sex === F ? FEMALE : sex === SEX ? BOTH : UNKNOWN;
}

export function itemsOf(books: readonly AudienceBook[]): Item[] {
  return books.map((book) => {
    const format = formatOf(book.tags);
    const kind = book.english ? 'EN' : format;
    const work = workKey(book);
    const groups = [book.series === null ? null : `s:${book.series}`, work]
      .filter((g): g is string => g !== null)
      .map((g) => `${kind}\n${g}`);
    return {
      book,
      format: book.english ? 'other' : format,
      kind,
      imprint: imprintOf(
        book,
        book.english ? 'other' : format,
        !book.english && book.tags.some((t) => NOVEL_TAGS.has(t)),
      ),
      group: groups[0] ?? null,
      groups,
    };
  });
}

/** The key of a manga work's catalog answers (stage 5's). */
export const workFactsKey = (b: AudienceBook): string =>
  unitKeyOf(b.seriesName ?? b.title, b.stage5?.authors.length ? b.stage5.authors : b.authors);

/** A light novel or manga. */
export const isText = (b: { tags: readonly string[] }): boolean =>
  b.tags.some((t) => FORMATS[t] === 'LN' || FORMATS[t] === 'manga');

/** Whether the book has an audience at all: light novels, manga, and every BL and TL book. */
export const hasAudience = (b: AudienceBook): boolean => isText(b) || isLove(b);

/**
 * Every book's audience (books without one are left out). `noClue` gets the light novels that are
 * not known because nothing speaks about them.
 */
export function audiences(
  books: readonly AudienceBook[],
  works: ReadonlyMap<string, WorkFacts>,
  imprints: Imprints,
  noClue?: Set<string>,
): Map<string, AudienceValue> {
  const items = itemsOf(books);
  const groups = new Map<string, Item[]>();
  for (const it of items)
    for (const key of it.groups) {
      const g = groups.get(key);
      if (g) g.push(it);
      else groups.set(key, [it]);
    }
  const stories = new Map<string, ReadonlySet<string>>();
  const storyOf = (it: Item): ReadonlySet<string> => {
    if (it.group === null) return new Set(it.book.tags);
    let tags = stories.get(it.group);
    if (!tags) {
      tags = new Set(groups.get(it.group)!.flatMap((x) => x.book.tags));
      stories.set(it.group, tags);
    }
    return tags;
  };
  const own = new Map<Item, number | null>();
  for (const it of items) {
    const work = it.format === 'manga' ? works.get(workFactsKey(it.book)) : undefined;
    own.set(
      it,
      ownAnswer(it, work, imprints, () => storyOf(it)),
    );
  }
  const out = new Map<string, AudienceValue>();
  for (const it of items) {
    if (!hasAudience(it.book)) continue;
    let bits = own.get(it) as number | null;
    if (
      noClue &&
      it.format === 'LN' &&
      bits === null &&
      !(it.imprint && neverLabeled(it.imprint)) &&
      (it.group === null || groups.get(it.group)!.every((x) => own.get(x) === null))
    )
      noClue.add(it.book.id);
    if (bits === null && it.group !== null && !(it.imprint && neverLabeled(it.imprint))) {
      const known = groups
        .get(it.group)!
        .filter((x) => x !== it)
        .map((x) => own.get(x) as number | null)
        .filter((v): v is number => v !== null && (v === CONFLICT || !(v & K)));
      if (known.length > 0 && known[0] !== CONFLICT && known.every((v) => v === known[0]))
        bits = known[0];
    }
    // A BL or TL novel, picture book or nonfiction title: written for women.
    out.set(it.book.id, isText(it.book) ? toValue(bits) : FEMALE);
  }
  return out;
}
