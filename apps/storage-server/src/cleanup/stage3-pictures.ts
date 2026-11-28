/**
 * Manga part D1: picture books (image-only, stage 3's `imageOnlyMaxChars`) compared by their pages.
 * Pure functions, no I/O.
 *
 * Every page's 64-bit perceptual hash (stage3-images.ts) is split into four 16-bit bands. Two
 * pages within 3 bits of each other always share a band; pages further apart usually do. A band
 * value found in more than `commonBooks` books is dropped (blank pages, publisher ads, credits,
 * the same chapter-title template across a series), like the text index's common samples. Book
 * pairs sharing at least `minShared` pages through the kept bands are the candidates; each is then
 * measured exactly with stage 3's `matchImages` on the pages that count (≥ minSide, not blank,
 * not common), both ways.
 */
import { MIN_ILLUSTRATION_SIDE, matchImages, type ImageFact } from './stage3-rules';

export interface PictureBook {
  id: number;
  pictures: ImageFact[];
}

export const BLANK_PHASH = '0000000000000000';

export interface PictureIndexOptions {
  /** A band value found in more books than this is dropped (50). */
  commonBooks: number;
  /** Pictures shorter than this on their longest side are not pages (200 px). */
  minSide?: number;
}

/** One page that counts: its book, its place among the book's pictures, its hash halves. */
interface Page {
  book: number;
  at: number;
  hi: number;
  lo: number;
}

export interface PictureIndex {
  /** Pages that count, over every book. */
  pages: number;
  /** Pages every band of which is common (left out of the measure). */
  commonPages: number;
  /** Per book: the places (among its pictures) of the pages that count and aren't common. */
  counted: Map<number, number[]>;
  /** For the candidate step. */
  readonly pageList: Page[];
  readonly postings: Map<number, number[]>[];
  readonly common: Set<number>[];
}

const bandOf = (p: { hi: number; lo: number }, j: number): number =>
  j === 0 ? p.hi >>> 16 : j === 1 ? p.hi & 0xffff : j === 2 ? p.lo >>> 16 : p.lo & 0xffff;

function halves(phash: string): { hi: number; lo: number } {
  return { hi: parseInt(phash.slice(0, 8), 16) >>> 0, lo: parseInt(phash.slice(8, 16), 16) >>> 0 };
}

export function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

const distance = (a: { hi: number; lo: number }, b: { hi: number; lo: number }) =>
  popcount32((a.hi ^ b.hi) >>> 0) + popcount32((a.lo ^ b.lo) >>> 0);

/** Whether a picture is a page that can count (size, not blank, a hash at all). */
export function isPage(p: ImageFact, minSide = MIN_ILLUSTRATION_SIDE): boolean {
  return p.side >= minSide && /^[0-9a-f]{16}$/.test(p.phash) && p.phash !== BLANK_PHASH;
}

export function buildPictureIndex(books: PictureBook[], o: PictureIndexOptions): PictureIndex {
  const minSide = o.minSide ?? MIN_ILLUSTRATION_SIDE;
  const pageList: Page[] = [];
  for (const b of books) {
    b.pictures.forEach((p, at) => {
      if (isPage(p, minSide)) pageList.push({ book: b.id, at, ...halves(p.phash) });
    });
  }
  const postings: Map<number, number[]>[] = [new Map(), new Map(), new Map(), new Map()];
  const booksOf: Map<number, Set<number>>[] = [new Map(), new Map(), new Map(), new Map()];
  pageList.forEach((p, i) => {
    for (let j = 0; j < 4; j++) {
      const v = bandOf(p, j);
      let list = postings[j].get(v);
      if (!list) postings[j].set(v, (list = []));
      list.push(i);
      let set = booksOf[j].get(v);
      if (!set) booksOf[j].set(v, (set = new Set()));
      if (set.size <= o.commonBooks) set.add(p.book);
    }
  });
  const common: Set<number>[] = booksOf.map((m) => {
    const s = new Set<number>();
    for (const [v, set] of m) if (set.size > o.commonBooks) s.add(v);
    return s;
  });
  for (let j = 0; j < 4; j++) for (const v of common[j]) postings[j].delete(v);
  const counted = new Map<number, number[]>();
  for (const b of books) counted.set(b.id, []);
  let commonPages = 0;
  for (const p of pageList) {
    let all = true;
    for (let j = 0; j < 4 && all; j++) if (!common[j].has(bandOf(p, j))) all = false;
    if (all) commonPages++;
    else counted.get(p.book)!.push(p.at);
  }
  return { pages: pageList.length, commonPages, counted, pageList, postings, common };
}

export interface PictureCandidate {
  a: number;
  b: number;
  /** Page pairs within `maxDistance` found through the kept bands. */
  shared: number;
}

/**
 * Book pairs sharing at least `minShared` pages (a < b). `only` limits the pairs to those with at
 * least one book in it (a run's new books).
 */
export function pictureCandidates(
  index: PictureIndex,
  o: { minShared: number; maxDistance?: number; only?: Set<number> },
): PictureCandidate[] {
  const maxDistance = o.maxDistance ?? 10;
  const counts = new Map<string, number>();
  const { pageList, postings } = index;
  for (let i = 0; i < pageList.length; i++) {
    const p = pageList[i];
    const seen = new Set<number>();
    for (let j = 0; j < 4; j++) {
      const list = postings[j].get(bandOf(p, j));
      if (!list) continue;
      for (const k of list) {
        if (k <= i || seen.has(k)) continue;
        seen.add(k);
        const q = pageList[k];
        if (q.book === p.book) continue;
        if (o.only && !o.only.has(p.book) && !o.only.has(q.book)) continue;
        if (distance(p, q) > maxDistance) continue;
        const a = Math.min(p.book, q.book);
        const b = Math.max(p.book, q.book);
        const key = `${a}:${b}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  const out: PictureCandidate[] = [];
  for (const [key, shared] of counts) {
    if (shared < o.minShared) continue;
    const [a, b] = key.split(':').map(Number);
    out.push({ a, b, shared });
  }
  return out.sort((x, y) => x.a - y.a || x.b - y.b);
}

export interface PictureMeasure {
  /** Pages that count in each copy. */
  pagesA: number;
  pagesB: number;
  /** Pages matched one to one. */
  matched: number;
  /** Share of a's pages found in b, and of b's in a. */
  aInB: number;
  bInA: number;
  /** a's pages not in b, by place among a's pictures (and b's). */
  unmatchedA: number[];
  unmatchedB: number[];
  /** Where the unmatched pages sit: 'ends' = all within the first or last 10 % of the book. */
  extraAt: { a: 'none' | 'ends' | 'inside'; b: 'none' | 'ends' | 'inside' };
  /** Per matched page: which copy is larger (≥ 2 %) or less compressed (≥ 1). */
  sharper: { a: number; b: number; tradeoff: number };
  /** Matched pages by their distance in bits (0..maxDistance). */
  byDistance: number[];
  /** Median longest side of the counted pages. */
  sideA: number;
  sideB: number;
}

function where(unmatched: number[], total: number): 'none' | 'ends' | 'inside' {
  if (unmatched.length === 0) return 'none';
  const edge = Math.max(2, Math.ceil(total * 0.1));
  return unmatched.every((at) => at < edge || at >= total - edge) ? 'ends' : 'inside';
}

const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

/** Measures two books' counted pages against each other, both ways. */
export function measurePictures(
  a: PictureBook,
  b: PictureBook,
  index: Pick<PictureIndex, 'counted'>,
  o: { maxDistance: number },
): PictureMeasure {
  const ca = index.counted.get(a.id) ?? [];
  const cb = index.counted.get(b.id) ?? [];
  const pa = ca.map((at) => ({ ...a.pictures[at], at }));
  const pb = cb.map((at) => ({ ...b.pictures[at], at }));
  const pairs = matchImages(pa, pb, o.maxDistance) as unknown as {
    a: ImageFact & { at: number };
    b: ImageFact & { at: number };
    distance: number;
  }[];
  const usedA = new Set(pairs.map((x) => x.a.at));
  const usedB = new Set(pairs.map((x) => x.b.at));
  const unmatchedA = ca.filter((at) => !usedA.has(at));
  const unmatchedB = cb.filter((at) => !usedB.has(at));
  const sharper = { a: 0, b: 0, tradeoff: 0 };
  for (const m of pairs) {
    const size = m.a.side > m.b.side * 1.02 ? 'a' : m.b.side > m.a.side * 1.02 ? 'b' : null;
    const q =
      m.a.quant === null || m.b.quant === null
        ? null
        : m.a.quant < m.b.quant - 1
          ? 'a'
          : m.b.quant < m.a.quant - 1
            ? 'b'
            : null;
    if (size && q && size !== q) sharper.tradeoff++;
    else if (size ?? q) sharper[(size ?? q) as 'a' | 'b']++;
  }
  return {
    pagesA: ca.length,
    pagesB: cb.length,
    matched: pairs.length,
    aInB: ca.length ? pairs.length / ca.length : 0,
    bInA: cb.length ? pairs.length / cb.length : 0,
    unmatchedA,
    unmatchedB,
    extraAt: { a: where(unmatchedA, a.pictures.length), b: where(unmatchedB, b.pictures.length) },
    sharper,
    byDistance: Array.from(
      { length: o.maxDistance + 1 },
      (_, d) => pairs.filter((x) => x.distance === d).length,
    ),
    sideA: median(pa.map((p) => p.side)),
    sideB: median(pb.map((p) => p.side)),
  };
}

// ---- The pair rules (stop 0's answers, 2026-11-28) ----

/**
 * Words that name an edition or a part of a book. Two copies whose titles carry different sets of
 * them are different editions or parts: both stay (answer 1: each edition stays; answer 2: a
 * 合本/総集編/分冊版/単話/連載版 is never a duplicate of a volume). Matched after NFKC.
 */
const EDITION_WORDS = [
  '新装版',
  '完全版',
  '愛蔵版',
  '豪華版',
  '特装版',
  '限定版',
  '特別版',
  '増量版',
  '改訂',
  '新版',
  '同人版',
  '単行本版',
  '連載版',
  '分冊',
  '単話',
  '話売',
  '合本',
  '総集編',
  'セット',
  '小冊子',
  '描き下ろし',
  '描きおろし',
  '特典',
  'フルカラー',
  'パートカラー',
  'カラー',
  '試し読み',
  '無料',
  '体験版',
  'ショートストーリー',
  '短編',
  '小説付',
];
const PART_MARK =
  /(?:^|[\s(（【[〈《「『])(上|中|下|前編|中編|後編)(?:巻)?(?=$|[\s)）】\]〉》」』])/g;

/** The edition words a title carries, sorted. */
export function editionWords(title: string): string[] {
  const t = title.normalize('NFKC');
  const found = EDITION_WORDS.filter((w) => t.includes(w));
  // カラー inside フルカラー / パートカラー, and 新版 inside 新装版 (no: 新装版 has no 新版), count once.
  return found
    .filter(
      (w) => !(w === 'カラー' && (found.includes('フルカラー') || found.includes('パートカラー'))),
    )
    .sort();
}

/** The numbers and part marks a title prints (a volume, an issue, an episode), in order. */
export function titleNumbers(title: string): string[] {
  const t = title.normalize('NFKC');
  const nums = (t.match(/\d+/g) ?? []).map((n) => String(Number(n)));
  const parts = [...t.matchAll(PART_MARK)].map((m) => m[1].replace(/編$/, ''));
  return [...nums, ...parts];
}

export interface PictureRuleSettings {
  /** Pages matched both ways at `samePageBits` for the same book (0.8, as stage 3's text rule). */
  bothWays: number;
  /** One way at or above this, the other below `bothWays`: one copy holds the other (0.95). */
  holds: number;
  /** Below this both ways: different books (0.5; measured: no pair between 0.5 and 0.8). */
  reviewFloor: number;
  /** A page is the same page within this many bits of 64 (4; measured). */
  samePageBits: number;
  /** A page is present in the other copy within this many bits, for "has every page" (10). */
  presentBits: number;
  /** At least this many pages matched before two copies count as the same book (10). */
  minPages: number;
  /** A page is in colour from this chroma (5; measured: black-and-white pages 0-0.3). */
  colourChroma: number;
  /** Shares of coloured pages this far apart: a colour and a black-and-white edition (0.2). */
  colourApart: number;
}

export const DEFAULT_PICTURE_RULES: PictureRuleSettings = {
  bothWays: 0.8,
  holds: 0.95,
  reviewFloor: 0.5,
  samePageBits: 4,
  presentBits: 10,
  minPages: 10,
  colourChroma: 5,
  colourApart: 0.2,
};

export type PictureClass = 'duplicate' | 'review' | 'never' | 'different';

export interface PictureVerdict {
  cls: PictureClass;
  rule: string;
  reason: string;
  /**
   * duplicate: the copy that has every page of the other and is at least as sharp on each
   * ('tie' = the same pages at the same quality: stage 1's tie rule picks).
   */
  keep?: 'a' | 'b' | 'tie';
  /**
   * duplicate: whether both copies' colour was known. A removal waits for it (the quality step
   * reads it for the books of such pairs): unknown after that = review.
   */
  colourKnown?: boolean;
}

const pct = (x: number) => `${Math.round(x * 100)} %`;

/**
 * The verdict for two picture books. `same` is the measure at `samePageBits` (identity),
 * `present` at `presentBits` (every page present, and which copy is sharper).
 */
export function classifyPictures(
  titlesA: string[],
  titlesB: string[],
  same: PictureMeasure,
  present: PictureMeasure,
  s: PictureRuleSettings = DEFAULT_PICTURE_RULES,
  /** Each copy's share of coloured pages (colourShare), null when not known. */
  colour: { a: number | null; b: number | null } = { a: null, b: null },
): PictureVerdict {
  const shares = `${pct(same.aInB)} / ${pct(same.bInA)} of the pages in common`;
  const hi = Math.max(same.aInB, same.bInA);
  const lo = Math.min(same.aInB, same.bInA);
  if (hi < s.reviewFloor || same.matched < s.minPages) {
    return { cls: 'different', rule: 'different', reason: `Different books (${shares})` };
  }
  const wa = new Set(titlesA.flatMap(editionWords));
  const wb = new Set(titlesB.flatMap(editionWords));
  const differ = [...[...wa].filter((w) => !wb.has(w)), ...[...wb].filter((w) => !wa.has(w))];
  if (differ.length) {
    return {
      cls: 'never',
      rule: 'edition',
      reason: `Different editions or parts (${differ.join(', ')}): both stay`,
    };
  }
  if (lo < s.bothWays) {
    if (hi >= s.holds) {
      return {
        cls: 'review',
        rule: 'holds_other',
        reason: `One copy holds the other's pages and many more (${shares}): not removed automatically`,
      };
    }
    return { cls: 'review', rule: 'partial', reason: `Part of the pages in common (${shares})` };
  }
  const na = titlesA.map((t) => titleNumbers(t).join(' ')).find((x) => x !== '') ?? '';
  const nb = titlesB.map((t) => titleNumbers(t).join(' ')).find((x) => x !== '') ?? '';
  if (na !== '' && nb !== '' && na !== nb) {
    return {
      cls: 'review',
      rule: 'numbers',
      reason: `The same pages (${shares}), but the titles print other numbers (${na} / ${nb})`,
    };
  }
  const describe = `${shares}; ${same.pagesA} / ${same.pagesB} pages`;
  if (colour.a !== null && colour.b !== null && Math.abs(colour.a - colour.b) >= s.colourApart) {
    return {
      cls: 'never',
      rule: 'colour',
      reason: `The same pages, but ${pct(colour.a)} / ${pct(colour.b)} of them in colour: a colour and a black-and-white edition, both stay`,
    };
  }
  const { a: sharpA, b: sharpB, tradeoff } = present.sharper;
  if (tradeoff > 0 || (sharpA > 0 && sharpB > 0)) {
    return {
      cls: 'review',
      rule: 'tradeoff',
      reason: `The same book (${describe}), but each copy is better on some pages (larger or less compressed)`,
    };
  }
  const better: 'a' | 'b' | 'tie' = sharpA > 0 ? 'a' : sharpB > 0 ? 'b' : 'tie';
  // A copy can stay in place of the other only when the other has no page it lacks.
  const canA = present.unmatchedB.length === 0 && better !== 'b';
  const canB = present.unmatchedA.length === 0 && better !== 'a';
  const keep: 'a' | 'b' | 'tie' | null = canA && canB ? 'tie' : canA ? 'a' : canB ? 'b' : null;
  if (keep === null) {
    return {
      cls: 'review',
      rule: 'pages_split',
      reason: `The same book (${describe}), but no copy has every page of the other and is at least as sharp`,
    };
  }
  // The kept copy's own extra pages: at the start or end only (answer 2); inside = review.
  if (keep !== 'tie' && present.extraAt[keep] === 'inside') {
    return {
      cls: 'review',
      rule: 'extra_inside',
      reason: `The same book (${describe}), but the fuller copy's extra pages sit inside the book`,
    };
  }
  return {
    cls: 'duplicate',
    colourKnown: colour.a !== null && colour.b !== null,
    rule: keep === 'tie' ? 'same_pages' : 'better_copy',
    reason:
      keep === 'tie'
        ? `The same pages (${describe})`
        : `The same book (${describe}); the kept copy has every page of the other and is at least as sharp`,
    keep,
  };
}

/**
 * A book's share of coloured pages among its counted pages whose colour is known: every page
 * when its facts were read with the colour, else the 16 sampled pages (sampleChroma); null when
 * fewer than 12 (or 80 % of a shorter book's pages) are known.
 */
export function colourShare(
  book: PictureBook,
  counted: number[],
  s: Pick<PictureRuleSettings, 'colourChroma'> = DEFAULT_PICTURE_RULES,
): number | null {
  const known = counted
    .map((at) => book.pictures[at]?.chroma)
    .filter((c): c is number => typeof c === 'number');
  if (counted.length === 0 || known.length < Math.min(12, Math.ceil(0.8 * counted.length)))
    return null;
  return known.filter((c) => c >= s.colourChroma).length / known.length;
}
