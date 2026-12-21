/**
 * Store ids on books that are not the same book (plan `shared-store-ids.md`, approved by the user
 * 2026-11-28: "two books carry the same id only when they are the same book, as with series
 * numbers"). Pure: no database, no network.
 *
 * A value on 2+ books of a library: the books are grouped into "same book" clusters (copies by
 * stage 3, or the same title once edition words and marks are set aside and the volume read the
 * same way, neither an omnibus of the other). One cluster: nothing to do. Several: the value
 * belongs to the cluster whose own evidence gives it (stage 4's accepted record or 読書メーター
 * listing, the book's own printed ISBN), else to the one a looked-up record of the value is;
 * the other clusters lose it. Anything no evidence settles is listed for review, never removed.
 */
import { nfkc } from '../title-rules';

/** Stage 3's answer for two books: one text, two texts, or never compared (null). */
/**
 * Stage 3's answer for two books: `same` one text, `part` both kept with the text shared one way
 * only (one holds the other and more), `different` two texts, null not compared.
 */
export type TextPair = (a: string, b: string) => 'same' | 'part' | 'different' | null;

/** The ids this pass looks at (every key Calibre holds in the library may be shared). */
export const SID_KEYS = [
  'isbn',
  'google',
  'amazon_jp',
  'amazon',
  'asin',
  'mobi-asin',
  'bookwalker',
  'ranobedb',
  'bookmeter',
  'honto',
  'rakuten',
  'ebookjapan',
  'unext',
  'natively',
  'jdcn',
] as const;
export type SidKey = (typeof SID_KEYS)[number];

/** Keys whose record is looked up when no book's own evidence gives the value. */
export const LOOKUP_SITE: Partial<Record<SidKey, 'ndlsearch' | 'googlebooks' | 'amazon-dp'>> = {
  isbn: 'ndlsearch',
  google: 'googlebooks',
  amazon_jp: 'amazon-dp',
  amazon: 'amazon-dp',
  asin: 'amazon-dp',
  'mobi-asin': 'amazon-dp',
};

/**
 * Keys whose record is read only to tell a single volume from a 合本 or a bonus short (the edition
 * pairs, 2026-12-04): 読書メーター's listing page and BOOK☆WALKER's book page give its title.
 */
export const KIND_LOOKUP_SITE: Partial<Record<SidKey, 'bookmeter' | 'bookwalker'>> = {
  bookmeter: 'bookmeter',
  bookwalker: 'bookwalker',
};

/** The site a key's record is read from, by either rule (null: never read). */
export type RecordSite = 'ndlsearch' | 'googlebooks' | 'amazon-dp' | 'bookmeter' | 'bookwalker';
export function recordSiteOf(key: string): RecordSite | null {
  return LOOKUP_SITE[key as SidKey] ?? KIND_LOOKUP_SITE[key as SidKey] ?? null;
}

/** One Calibre book holding a shared value, with what tells whose the value is. */
export interface SidBook {
  uuid: string;
  calibreId: number;
  /** Calibre's title (the first) and, for matching a looked-up record, the file's own. */
  titles: string[];
  /** Calibre's series and number (books of one series on two numbers are two books). */
  series: string | null;
  index: number | null;
  /** The values stage 4's own evidence gives this book (and the book it replaced), by key. */
  evidence: Partial<Record<string, string[]>>;
  /** ISBNs printed in the book itself (its colophon), digits only. */
  printedIsbns: string[];
  /** The reader's character count (null: not counted). */
  chars?: number | null;
}

/**
 * Two books whose texts differ this much in length are not one book, whatever their titles say,
 * unless stage 3 found one text (the series audit, 2026-12-01: 19 of 20 ids on books 1.4x apart
 * were wrong: 半分の月がのぼる空's 4-volume edition with the 8-volume edition's ids, 葬列 the
 * collection and the story, 化物語（上） 講談社BOX and the 3-part digital edition).
 */
export const LENGTH_APART = 1.4;

/** Under this many characters a book whose title is another's is that book's broken copy. */
export const BROKEN_CHARS = 1_000;

/** One of the two is a broken file of the other: a few characters, the same title. */
export function brokenCopy(a: SidBook, b: SidBook): boolean {
  const x = a.chars ?? null;
  const y = b.chars ?? null;
  if (!x || !y || Math.min(x, y) >= BROKEN_CHARS) return false;
  const ka = bookKey(a.titles[0] ?? '');
  return ka.length >= 2 && ka === bookKey(b.titles[0] ?? '');
}

/**
 * A split edition of a volume: the same series and number, its title the volume's with only a
 * number added (「えっ、転移失敗!? ……成功？(1)」 beside 「えっ、転移失敗!? ……成功？」), and at most
 * half its length.
 */
export function splitEdition(part: SidBook, whole: SidBook): boolean {
  const x = part.chars ?? null;
  const y = whole.chars ?? null;
  if (!x || !y || x * 2 > y) return false;
  if (part.series === null || whole.series === null) return false;
  if (bookKey(part.series) !== bookKey(whole.series) || part.index !== whole.index) return false;
  const kp = bookKey(part.titles[0] ?? '');
  const kw = bookKey(whole.titles[0] ?? '');
  return kw.length >= 2 && kp.startsWith(kw) && /^\d+$/.test(kp.slice(kw.length));
}

/** Whether two books' lengths are too far apart for one book (both counted). */
export function lengthsApart(a: SidBook, b: SidBook): boolean {
  const x = a.chars ?? null;
  const y = b.chars ?? null;
  if (!x || !y) return false;
  return Math.max(x, y) / Math.min(x, y) >= LENGTH_APART;
}

const ROMAN: Record<string, number> = {
  Ⅰ: 1,
  Ⅱ: 2,
  Ⅲ: 3,
  Ⅳ: 4,
  Ⅴ: 5,
  Ⅵ: 6,
  Ⅶ: 7,
  Ⅷ: 8,
  Ⅸ: 9,
  Ⅹ: 10,
  Ⅺ: 11,
  Ⅻ: 12,
};
const ASCII_ROMAN: Record<string, number> = (() => {
  const units = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'];
  const r: Record<string, number> = {};
  for (let t = 0; t < 4; t++)
    for (let u = 0; u < 10; u++) if (t || u) r['X'.repeat(t) + units[u]] = t * 10 + u;
  return r;
})();

/** Words of an edition or a store's extra, not of the book (decision 1: editions are one book). */
const EDITION_WORDS =
  /特装版|限定版|新装版|電子特別版|電子版|特別版|通常版|完全版|愛蔵版|決定版|改訂版|文庫版|立ち読み版|試し読み版|立ち読み|試し読み|小冊子付き特装版|小冊子付き|BOOK☆WALKER限定書き下ろしショートストーリー付き|特典SS付き?|電子書籍限定特典付き?|電子限定特典付き?|イラスト付き?|カラーイラスト収録/gu;
const EDITION_BRACKET =
  /[【［[〔(（]([^】］\]〕)）]*(?:版|特典|限定|付き?|電子|SS|特装|特別|イラスト|カラー|BOOK☆WALKER|書き?下ろし|文庫|ノベルス|ノベル|ブックス|BOOKS|新書|コミックス|出版|書房|シリーズ)[^】］\]〕)）]*)[】］\]〕)）]/gu;
/** An omnibus or set of several volumes. */
const OMNIBUS =
  /合本|合冊|全\s*\d+\s*(?:巻|冊)|\d+\s*[-－~～〜]\s*\d+\s*(?:巻|セット|】)|セット版?/u;

/** Whether a title is an omnibus or a set. */
export function isOmnibus(title: string): boolean {
  return OMNIBUS.test(nfkc(title));
}

/** A part of a volume sold on its own: 「デッキひとつで異世界探訪1（分冊版）【第5話】」, 単話. */
const PART = /分冊|【第\s*\d+\s*話】|単話/u;

/** Whether a title is a part of a volume sold on its own. */
export function isPart(title: string): boolean {
  return PART.test(nfkc(title));
}

/**
 * A bonus short holding the volume's id: at most BONUS_MAX_CHARS characters and a twentieth of the
 * volume or less (悪徳領主 4-8's BOOK☆WALKER shorts of 1-2k characters held each volume's
 * 読書メーター listing of 380-480 pages; 2026-12-04).
 */
export const BONUS_MAX_CHARS = 5_000;
export const BONUS_SHARE = 20;
/** A record that is a bonus short itself (its id then belongs to the short). */
const BONUS_RECORD = /ショートストーリー|SS|特典|書き下ろし/u;

/**
 * The words a book's title says once editions, store marks, punctuation and the way the volume is
 * written are set aside: 「スパイ教室04 特装版 《夢語》のティア」 and 「スパイ教室04 《夢語》のティア」,
 * 「ミニスカ宇宙海賊 08」 and 「ミニスカ宇宙海賊8」, 「中央諸国編1」 and 「中央諸国編Ⅰ」 read the same.
 */
export function bookKey(title: string, dropReadings = false): string {
  // Rules 2: a title stored as character codes (「&#12354;&#12398;…」, 8 manga-library books) is
  // the title it spells: its twin under the plain title is the same book.
  let t = nfkc(
    title.replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/giu, (m, h: string, d: string) => {
      const c = h ? parseInt(h, 16) : parseInt(d, 10);
      return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : m;
    }),
  );
  t = t.replace(EDITION_BRACKET, ' ').replace(EDITION_WORDS, ' ');
  // A reading in brackets (NDL's 「ワールドエンドの探索指南(あるきかた) 3」, Calibre's
  // 「人形剣士＜ドールブレイブ＞は…」): kana only. Set aside only for matching a record (one side
  // may print it, the other not); two books' titles are compared with it (「斬（ざん）」 alone
  // would be one character).
  if (dropReadings) t = t.replace(/[(（〈<＜《]\s*[ぁ-ゖァ-ヺー・\s]+\s*[)）〉>＞》]/gu, ' ');
  // How the volume is introduced: 「Lv.04」, 「Vol.3」, 「No.2」, 「第3巻」 read as the number.
  t = t.replace(/(?<![A-Za-z])(?:vol|lv|no)\.?\s*(?=\d)/giu, ' ');
  t = t.replace(/第\s*(\d+)\s*巻/gu, ' $1 ');
  t = t.replace(/[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]/gu, (c) => ` ${ROMAN[c]} `);
  t = t.replace(/(?<![A-Za-z])([IVX]{1,6})(?![A-Za-z])/gu, (m, r: string) =>
    r in ASCII_ROMAN ? ` ${ASCII_ROMAN[r]} ` : m,
  );
  t = t.replace(/\d+/gu, (d) => ` ${String(parseInt(d, 10))} `);
  return t
    .replace(
      /[\s~～〜\-‐―—–─・:：!！?？、。,.'"“”‘’「」『』()（）[\]［］【】<>＜＞〈〉《》*＊#＃/／&＆]/gu,
      '',
    )
    .toLowerCase();
}

/** Two books are the same book: one text (stage 3), or one title read as above, both or neither an omnibus. */
export function sameBook(a: SidBook, b: SidBook, textPair: TextPair): boolean {
  // Calibre's titles only: a file's own title can be the series' name alone.
  const ta = a.titles[0] ?? '';
  const tb = b.titles[0] ?? '';
  // An omnibus and a volume are two books, whatever text they share (ゴエティア・ショック 上・下
  // 合冊版 and its 上).
  if (isOmnibus(ta) !== isOmnibus(tb)) return false;
  // Lengths far apart: two books (another edition's split, a collection and a story), unless
  // stage 3 measured one text.
  // A text under BROKEN_CHARS whose title reads the same is a broken copy of the book, not another
  // book (ゼロの使い魔 11 at 105 characters beside the book's 88,233; its Preview, 2026-12-01).
  // Stage 3's `part` (kept both, one copy holding the other's text and more) is no one text here:
  // 化物語（上） in three parts inside the 講談社BOX edition's two (series audit R6, 2026-12-03).
  if (lengthsApart(a, b) && textPair(a.uuid, b.uuid) !== 'same' && !brokenCopy(a, b)) return false;
  // One series, one number: one book (the user, 2026-11-28: "the same series number means the same
  // book"), whatever their titles and texts say (生徒会の六花 and 生徒会の六花 碧陽学園生徒会議事録6).
  if (
    a.series !== null &&
    b.series !== null &&
    bookKey(a.series) === bookKey(b.series) &&
    a.index !== null &&
    b.index !== null &&
    a.index === b.index
  )
    return true;
  // Stage 3 compared their texts: its answer stands (探偵はもう、死んでいる。 1-4, titled alike).
  const measured = textPair(a.uuid, b.uuid);
  if (measured === 'same' || measured === 'part') return true;
  if (measured === 'different') return false;
  // One series, two numbers: two volumes, however alike their titles (探偵はもう、死んでいる。
  // 1-4 are titled alike in Calibre; 2026-11-28).
  if (
    a.series !== null &&
    b.series !== null &&
    bookKey(a.series) === bookKey(b.series) &&
    a.index !== null &&
    b.index !== null &&
    a.index !== b.index
  )
    return false;
  const ka = bookKey(ta);
  return ka.length >= 2 && ka === bookKey(tb);
}

/** Two clusters hold books stage 3 found one inside the other (`part`), lengths far apart. */
function splitWork(cs: SidBook[][], textPair: TextPair): boolean {
  for (let i = 0; i < cs.length; i++)
    for (let j = i + 1; j < cs.length; j++)
      for (const a of cs[i])
        for (const b of cs[j]) if (textPair(a.uuid, b.uuid) === 'part') return true;
  return false;
}

/** The books in clusters of one book each (union of every same-book pair). */
export function clusters(books: SidBook[], textPair: TextPair): SidBook[][] {
  const parent = books.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < books.length; i++)
    for (let j = i + 1; j < books.length; j++)
      if (sameBook(books[i], books[j], textPair)) parent[find(i)] = find(j);
  const out = new Map<number, SidBook[]>();
  books.forEach((b, i) => out.set(find(i), [...(out.get(find(i)) ?? []), b]));
  return [...out.values()];
}

/** Digits of an ISBN (the 10- and 13-digit forms are the same book). */
export function isbnDigits(v: string): string {
  const d = nfkc(v)
    .replace(/[^\dXx]/gu, '')
    .toUpperCase();
  if (d.length === 10) {
    const core = `978${d.slice(0, 9)}`;
    let s = 0;
    for (let i = 0; i < 12; i++) s += Number(core[i]) * (i % 2 ? 3 : 1);
    return core + String((10 - (s % 10)) % 10);
  }
  return d;
}

/** ISBNs printed in a text (a colophon): 「ISBN978-4-04-xxxxxx-x」, digits only, 13 digits. */
export function printedIsbns(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = new Set<string>();
  for (const m of nfkc(text).matchAll(
    /ISBN\s*[:：]?\s*((?:97[89][-\s]?)?\d[-\s\d]{8,15}[\dXx])/giu,
  )) {
    const d = isbnDigits(m[1]);
    if (d.length === 13) out.add(d);
  }
  return [...out];
}

/** Whether the book's own evidence gives the value. */
export function owns(b: SidBook, key: string, value: string): boolean {
  if (key === 'isbn') {
    const v = isbnDigits(value);
    if (b.printedIsbns.includes(v)) return true;
    return (b.evidence.isbn ?? []).some((x) => isbnDigits(x) === v);
  }
  return (b.evidence[key] ?? []).includes(value);
}

export type SidHow = 'evidence' | 'record' | 'elsewhere';
export type SidDecision =
  | { kind: 'same' }
  | {
      kind: 'settled';
      keep: string[];
      lose: string[];
      how: SidHow;
      /** 'elsewhere': the library's book the record is, which does not hold the value. */
      elsewhere?: string[];
    }
  | { kind: 'lookup' }
  | { kind: 'review'; why: string };

const NUMBERED = /[\dⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ①-⑳]/u;

/**
 * The keys a book is matched with a looked-up record by: each of its titles, its series' name
 * with its (whole) number, and a title without any number read with that number (Calibre titles
 * 探偵はもう、死んでいる。 1-4 alike; the record of vol 3 is 「探偵はもう、死んでいる。3」).
 */
export function matchKeys(
  b: Pick<SidBook, 'titles' | 'index'> & { series?: string | null },
): string[] {
  const out = new Set<string>();
  const add = (t: string, min: number) => {
    for (const k of [bookKey(t), bookKey(t, true)]) if (k.length >= min) out.add(k);
  };
  for (const t of b.titles) add(t, 2);
  if (b.index !== null && Number.isInteger(b.index) && b.index > 0) {
    const t0 = b.titles[0] ?? '';
    if (!NUMBERED.test(nfkc(t0))) add(`${t0} ${b.index}`, 2);
    if (b.series) add(`${b.series} ${b.index}`, 3);
  }
  return [...out];
}

/**
 * Google prints a volume twice after some titles: 「ラーメン大好き小泉さん 10 10」 is volume 10 (the
 * page's ISBN is the volume's own). Read as 「…1010」 no holder was the record's book and every
 * holder lost the id, volume 10 too (manga-library's first look, 2026-12-21). Such a record is
 * read once as well as twice, so a book that matched it as written still does. Never a number
 * the title itself ends with (「No.6 6」): the pair stands apart, after a space.
 */
const DOUBLED_VOLUME = /(?<=\S)\s+(\d+)\s+\1\s*$/u;

/** A record's titles as keys. */
export function recordKeys(record: string[]): Set<string> {
  // 読書メーター's 「俺は星間国家の悪徳領主! 4巻」 is volume 4: a 巻 after the number is read as the
  // number alone too (2026-12-04).
  return new Set(
    record
      .flatMap((t) => {
        const once = nfkc(t).replace(DOUBLED_VOLUME, ' $1');
        return once === nfkc(t) ? [t] : [t, once];
      })
      .flatMap((t) => [bookKey(t), bookKey(t, true)])
      .flatMap((k) => (/\d巻$/u.test(k) ? [k, k.slice(0, -1)] : [k]))
      .filter((k) => k.length >= 2),
  );
}

/** A key ends with a volume (a number, or 上/中/下/前/後). */
const VOLUME_END = /(?:\d|[上中下前後])$/u;

/**
 * A book is the record's book: a key of the book equal to one of the record's, or, for a record
 * that ends with its volume, a key of the book that starts with it and goes on with no further
 * digit (「魔法使いで引きこもり? 7」 and 「魔法使いで引きこもり？7 ～モフモフと守る小さな命～」).
 */
export function sameAsRecord(bookKeys: string[], record: Set<string>): boolean {
  for (const hk of bookKeys) {
    if (record.has(hk)) return true;
    for (const rk of record)
      if (
        VOLUME_END.test(rk) &&
        rk.length >= 3 &&
        hk.startsWith(rk) &&
        !/^\d/.test(hk.slice(rk.length))
      )
        return true;
  }
  return false;
}

/**
 * A book is another volume than the record's: one of its keys and one of the record's share at
 * least 3 characters and then each goes on with a number, the two numbers different
 * (「落第騎士の英雄譚キャバルリィ4」 and the record's 「…キャバルリィ19 画集&タペストリー付き特装版」).
 */
export function otherVolume(bookKeys: string[], record: Set<string>): boolean {
  for (const hk of bookKeys)
    for (const rk of record) {
      let i = 0;
      while (i < hk.length && i < rk.length && hk[i] === rk[i]) i++;
      // Back to the start of a number both share the first digits of (1 and 19).
      while (i > 0 && /\d/.test(hk[i - 1])) i--;
      if (i < 3) continue;
      const a = /^\d+/.exec(hk.slice(i));
      const b = /^\d+/.exec(rk.slice(i));
      if (a && b && Number(a[0]) !== Number(b[0])) return true;
    }
  return false;
}

/**
 * A shared value, decided from the books' own evidence: one book (or copies of one) or the
 * cluster whose evidence gives it keeps it. `record`: the looked-up record's titles, when there
 * is one (null: not looked up yet; [] : looked up, nothing found).
 */
export function decideGroup(
  key: string,
  value: string,
  books: SidBook[],
  textPair: TextPair,
  record: string[] | null = null,
  /** The library's books a record's keys match (any book of the library, holders or not). */
  elsewhere: ((keys: Set<string>) => SidBook[]) | null = null,
  /**
   * Whether a record's title without a volume is the book printed without one. True for NDL
   * Search (the printed title); false for Google Books, whose pages drop the number of later
   * volumes (だから僕は、Hができない。 2 is 「だから僕は、Hができない。」 there).
   */
  bareTitleIsVolume = true,
): SidDecision {
  const cs = clusters(books, textPair);
  if (cs.length < 2) return { kind: 'same' };
  const byKind = decideByKind(key, cs, record, bareTitleIsVolume);
  if (byKind) return byKind;
  // Two of them hold one text, one inside the other, far apart in length (two editions that split
  // the work differently, a collection and a story it holds): which one a store id is can't be
  // told from the books' own evidence (stage 4 took it from one listing for both: 化物語（下）'s
  // print ISBN kept on the digital 3-part edition) or a title both share; page counts of the
  // records don't tell either (120 to 1,000+ characters a page; series audit R6, 2026-12-03).
  if (splitWork(cs, textPair))
    return {
      kind: 'review',
      why: 'Two editions of one work, or a collection and a work in it, hold it',
    };
  const byOwner = cs.filter((c) => c.some((b) => owns(b, key, value)));
  // Rules 2: a book under a keeper's own title, series and number, apart only by its length (a
  // shorter file of the volume: 狼と香辛料XXI Spring LogIV at 72,025 beside 113,705 characters) is
  // never told from it by one store id: listed.
  const twin = (keep: SidBook[]): boolean =>
    cs
      .filter((c) => c !== keep)
      .flat()
      .some((l) =>
        keep.some((k) => {
          const kk = bookKey(k.titles[0] ?? '');
          return (
            kk.length >= 2 &&
            kk === bookKey(l.titles[0] ?? '') &&
            k.series !== null &&
            l.series !== null &&
            bookKey(k.series) === bookKey(l.series) &&
            k.index !== null &&
            k.index === l.index
          );
        }),
      );
  const TWIN: SidDecision = {
    kind: 'review',
    why: 'Two copies under one title and number, far apart in length, hold it',
  };
  const settle = (keep: SidBook[], how: SidHow): SidDecision =>
    twin(keep)
      ? TWIN
      : {
          kind: 'settled',
          keep: keep.map((b) => b.uuid),
          lose: cs
            .filter((c) => c !== keep)
            .flat()
            .map((b) => b.uuid),
          how,
        };
  if (byOwner.length === 1) {
    // A split edition (「…成功？(1)」, a third of the volume) never keeps the whole volume's id on its
    // own evidence: listed (run 4's spot check, 2026-12-01: 転移失敗 1's Natively id).
    const losers = cs.filter((c) => c !== byOwner[0]).flat();
    if (byOwner[0].some((k) => losers.some((l) => splitEdition(k, l))))
      return { kind: 'review', why: 'A split edition of the volume holds its id' };
    return settle(byOwner[0], 'evidence');
  }
  if (byOwner.length > 1)
    return { kind: 'review', why: 'The records of two different books give it' };
  if (!LOOKUP_SITE[key as SidKey]) return { kind: 'review', why: 'No record shows whose it is' };
  if (record === null) return { kind: 'lookup' };
  if (!record.length) return { kind: 'review', why: 'Its record was not found' };
  const keys = recordKeys(record);
  // A volume: a number anywhere, or 上/中/下 closing the title (「ダンガンロンパ十神 下」); the
  // same characters inside a word are no volume (成り上がる, 天下, 中学生, 下剋上: Google's
  // 「魔王学園の反逆者: …成り上がる」 is vol 2's page, 2026-11-29).
  const numbered = [...keys].some((k) => /\d|[上中下]巻?$/u.test(k));
  const matched = cs.filter((c) => c.some((b) => sameAsRecord(matchKeys(b), keys)));
  if (matched.length === 1) {
    // A record without a volume that could be any volume of the holders' title (Google's
    // 「特級ギルドへようこそ!: 看板娘の愛されエルフは…」 and vol 2's 「特級ギルドへようこそ！2〜看板娘の
    // 愛されエルフは…〜」): not proof.
    const bare = (k: string) => k.replace(/\d+/gu, '');
    const ambiguous =
      !bareTitleIsVolume &&
      !numbered &&
      cs.some(
        (c) => c !== matched[0] && c.some((b) => matchKeys(b).some((k) => keys.has(bare(k)))),
      );
    if (!ambiguous) return settle(matched[0], 'record');
    return { kind: 'review', why: 'Its record names no volume' };
  }
  // The record is a volume none of the holders is, each of them provably another volume of the
  // same title (異世界はスマートフォンとともに。 26's google id on vols 3, 7 and 9): every holder
  // loses it. Never for a record of several volumes.
  if (
    !matched.length &&
    !record.some(isOmnibus) &&
    books.every((b) => otherVolume(matchKeys(b), keys))
  )
    return { kind: 'settled', keep: [], lose: books.map((b) => b.uuid), how: 'elsewhere' };
  // The record is none of the holders but one other book of the library (探偵はもう、死んでいる。
  // vol 3's google id on vols 1, 2 and 4): every holder loses it.
  if (!matched.length && elsewhere && (bareTitleIsVolume || numbered)) {
    const held = new Set(books.map((b) => b.uuid));
    const other = elsewhere(keys).filter((b) => !held.has(b.uuid));
    if (other.length && clusters(other, textPair).length === 1)
      return {
        kind: 'settled',
        keep: [],
        lose: books.map((b) => b.uuid),
        how: 'elsewhere',
        elsewhere: other.map((b) => b.uuid),
      };
  }
  return {
    kind: 'review',
    why: matched.length
      ? 'Its record matches two different books'
      : 'Its record matches none of the books',
  };
}

/**
 * The edition pairs' rules (2026-12-04), decided before the books' own evidence (stage 4 took one
 * listing for both): (2) a bonus short never keeps the volume's id, unless the id's record is the
 * short itself; (1) a 合本 or a part sold on its own never keeps a single volume's id: the id's own
 * record tells which it is (a 合本's own Amazon page, 「チート薬師のスローライフ…【合本版】」, stays
 * with the 合本). Null: neither rule decides.
 */
export function decideByKind(
  key: string,
  cs: SidBook[][],
  record: string[] | null,
  bareTitleIsVolume = true,
): SidDecision | null {
  const title = (b: SidBook) => b.titles[0] ?? '';
  // A record decides only for the book it is: one of another volume (Google's 引きこもり令嬢 4 on
  // volume 1 and the 合本 1-2), or Google's title without a volume, is left to the rules below.
  const recordIs = (keep: SidBook[]): boolean => {
    const keys = recordKeys(record ?? []);
    const numbered = [...keys].some((k) => /\d|[上中下]巻?$/u.test(k));
    if (!bareTitleIsVolume && !numbered) return false;
    return keep.some((b) => sameAsRecord(matchKeys(b), keys));
  };
  const whole = (c: SidBook[]) => c.every((b) => !isOmnibus(title(b)) && !isPart(title(b)));
  const site = recordSiteOf(key);
  const keepOnly = (keep: SidBook[], how: SidHow): SidDecision => ({
    kind: 'settled',
    keep: keep.map((b) => b.uuid),
    lose: cs
      .filter((c) => c !== keep)
      .flat()
      .map((b) => b.uuid),
    how,
  });
  // (2) A bonus short beside the volume.
  const all = cs.flat();
  if (all.every((b) => (b.chars ?? 0) > 0)) {
    const longest = Math.max(...all.map((b) => b.chars as number));
    const big = cs.filter((c) => c.some((b) => b.chars === longest));
    const rest = cs.filter((c) => !big.includes(c));
    if (
      big.length === 1 &&
      whole(big[0]) &&
      rest.length &&
      rest.every((c) =>
        c.every(
          (b) =>
            (b.chars as number) < BONUS_MAX_CHARS && (b.chars as number) * BONUS_SHARE <= longest,
        ),
      )
    ) {
      if (!site) return keepOnly(big[0], 'evidence');
      if (record === null) return { kind: 'lookup' };
      if (!record.length || record.some((t) => BONUS_RECORD.test(nfkc(t)))) return null;
      if (!recordIs(big[0])) return null;
      return keepOnly(big[0], 'record');
    }
  }
  // (1) 合本s and parts beside one single volume.
  const plain = cs.filter(whole);
  const other = cs.filter((c) => !whole(c));
  if (plain.length !== 1 || !other.length) return null;
  if (!other.every((c) => c.every((b) => isOmnibus(title(b)) || isPart(title(b))))) return null;
  if (!site) return null;
  if (record === null) return { kind: 'lookup' };
  if (!record.length) return null;
  if (record.some((t) => isOmnibus(t) || isPart(t))) {
    if (other.length !== 1) return null;
    // The record names the kind; a 合本 record kept by the 合本, a part's by the part.
    const omniRecord = record.some(isOmnibus);
    if (!other[0].every((b) => (omniRecord ? isOmnibus(title(b)) : isPart(title(b))))) return null;
    if (!recordIs(other[0])) return null;
    return keepOnly(other[0], 'record');
  }
  if (!recordIs(plain[0])) return null;
  return keepOnly(plain[0], 'record');
}
