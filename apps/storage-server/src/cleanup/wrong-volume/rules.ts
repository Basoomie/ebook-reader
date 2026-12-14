/**
 * Ids of another volume: the rules (pure). Measured 2026-11-30 on both libraries (report
 * `.tmp-e2e/sdc/wi-report.md`, plan approved by the user "Approve the plan"): every ISBN against
 * openBD's record (the publisher's registration); 648 books carried another volume's ISBN, two
 * random samples checked by hand 39/40 and 40/40 wrong (the one miss was a set record, now
 * excluded below).
 *
 * An ISBN is another volume's when its record's title prints a number of the book's series
 * (stage 4's printedNumber) other than the number the book's own title prints, unless the record
 * is a set-level record (「… [1]」, NDL style: openBD's 9784048668859 is キノの旅 9) or the
 * record's title prints the book's own number anywhere (「カラダ探し 第3夜2」, 「第二の職業…3」).
 * An id that followed it (stage 4 looks Natively up by ISBN) is another volume's when its own
 * stored record prints that same wrong number and not the book's.
 */
import { printedNumber, squash } from '../stage4/series-order';
import { kindVerdict, labelKind, mixedLabel, type KindVerdict } from './kind';

export type WvVerdict = 'wrong' | 'right' | 'unknown';

/** openBD's record of an ISBN (summary): title, label (summary.series) and publisher. */
export interface OpenbdRecord {
  isbn: string;
  title: string;
  label: string | null;
  publisher: string | null;
  /** The people it credits (onix Contributor); null when stored before they were read. */
  credits: string[] | null;
  /**
   * The record's own texts (onix TextContent: its contents and blurbs, cut to 4,000 characters);
   * null when stored before they were read (cleanup.db 78).
   */
  notes?: string | null;
}

/** The number the book's own title prints in its series; a title that is the series name is 1. */
export function bookNumber(title: string, series: string | null): number | null {
  if (!series) return null;
  const n = printedNumber(title, series);
  if (n !== null) return Number.isInteger(n) ? n : null;
  return squash(title) === squash(series) ? 1 : null;
}

/** A set-level record (the NDL style 「… [1]」 for a whole multi-volume set). */
export const SET_RECORD = /\[\d+\]\s*$/;

/**
 * The number a record's title prints in the series: openBD's 「狼と香辛料. 19」 read as
 * 「狼と香辛料 19」, a parallel title after 「 = 」 left out.
 */
export function recordNumber(recordTitle: string, series: string | null): number | null {
  if (!series || !recordTitle) return null;
  const t = recordTitle.replace(/[.．]\s*(?=\S)/g, ' ').replace(/\s*=\s*[^(（]*$/, '');
  const n = printedNumber(t, series);
  return n !== null && Number.isInteger(n) ? n : null;
}

/** Every number written in a title (half-width digits after NFKC). */
export function numbersIn(title: string): number[] {
  return (title.normalize('NFKC').match(/\d+/g) ?? []).map(Number);
}

export interface WvJudgement {
  verdict: WvVerdict;
  bookNumber: number | null;
  recordNumber: number | null;
  why: string;
}

// ------------------------------------------------- the series audit (2026-12-01, rules D)
//
// Measured on japanese-library (`.tmp-e2e/sdc/audit/report.md`, labeled samples): ISBNs of another
// book (わが闘争 上/下 ← 「ヒトラーはなぜユダヤ人を憎悪したか」, アリアンロッド ← 「ヴィジョンコネクト」,
// 化物語（上） ← 「アニメ化物語副音声副読本 上」), records numbered by part (本好き 第五部 IV ←
// 「第4部[8]」, the junior 「兵士の娘1」 ← 「第5部[2]」) and NDL's running count with the volume's own
// subtitle ((仮)花嫁 7.5 ← 「[10] (離婚しちゃうと絶体絶命!?)」).

const KANJI_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};
const WIDE_ROMAN: Record<string, number> = {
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
const ASCII_ROMAN: Record<string, number> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
  XI: 11,
  XII: 12,
};
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

function kanjiNumber(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  const m = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(s);
  if (m) return (m[1] ? KANJI_NUM[m[1]] : 1) * 10 + (m[2] ? KANJI_NUM[m[2]] : 0);
  return s.length === 1 && KANJI_NUM[s] ? KANJI_NUM[s] : null;
}

/** The first volume number written in a text: digits, Ⅰ-Ⅻ, ①-⑳, or I-XII as a word. */
export function firstVolume(text: string): number | null {
  const raw = text;
  for (const ch of raw) {
    if (WIDE_ROMAN[ch]) return WIDE_ROMAN[ch];
    const ci = CIRCLED.indexOf(ch);
    if (ci >= 0) return ci + 1;
    if (/\d/.test(ch.normalize('NFKC'))) break;
  }
  const t = raw.normalize('NFKC');
  const d = /\d+/.exec(t);
  const r = /(?<![A-Za-z])(XII|XI|X|IX|VIII|VII|VI|V|IV|III|II|I)(?![A-Za-z])/.exec(t);
  if (d && (!r || d.index <= r.index)) return Number(d[0]);
  return r ? ASCII_ROMAN[r[1]] : null;
}

/**
 * A title's part and its volume in the part: 「第五部「女神の化身IV」」 is part 5, volume 4;
 * 「第一部 兵士の娘1」 part 1, volume 1. Null without a part or a volume after it.
 */
export function partVolume(title: string): { part: number; volume: number } | null {
  // Read on the title as written (Ⅰ-Ⅻ and ①-⑳ change length under NFKC).
  const m = /第\s*([一二三四五六七八九十]+|[0-9０-９]+)\s*部/u.exec(title);
  if (!m) return null;
  const part = kanjiNumber(m[1].normalize('NFKC'));
  if (part === null) return null;
  const volume = firstVolume(title.slice(m.index + m[0].length));
  return volume === null ? null : { part, volume };
}

/** A record's part and volume: 「… 第5部[2]」 (NDL's part with its running count). */
export function recordPartVolume(recordTitle: string): { part: number; volume: number } | null {
  const m = /第\s*(\d+)\s*部\s*\[(\d+)\]/.exec(recordTitle.normalize('NFKC'));
  return m ? { part: Number(m[1]), volume: Number(m[2]) } : null;
}

/** A title as compared for shared words: NFKC, kana readings in brackets and punctuation aside. */
function plain(t: string): string {
  return (
    t
      .normalize('NFKC')
      // Both sides of a parallel title stay (「Made in Abyss = メイドインアビス. 12」).
      // Edition words in brackets (「雪〔新訳版〕（下）」).
      .replace(/[〔【［[][^〕】］\]]*(?:版|訳|特典|付)[^〕】］\]]*[〕】］\]]/gu, '')
      .replace(/[(（〈<《]\s*[ぁ-ゖァ-ヺー・\s]+\s*[)）〉>》]/gu, '')
      .replace(/[\s・、,。.!?:：\-‐－―—~〜～「」『』()（）[\]【】<>〈〉《》"'“”]/gu, '')
      .toLowerCase()
  );
}
const CJK = /[぀-ヿ㐀-鿿]/u;
const COMPANION =
  /副読本|副音声|ガイドブック|公式ガイド|ファンブック|ふぁんぶっく|画集|設定資料|ビジュアルブック|アートワークス|Art ?Works/iu;

/**
 * The record is another book: a companion book the title doesn't name (副読本, ガイドブック, 画集…),
 * or no two characters in common with a title of four or more Japanese characters (readings and
 * punctuation aside). Null: not shown.
 */
export function anotherBook(
  title: string,
  recordTitle: string,
  /** The book's character count: a text-length book is never a companion book itself. */
  chars: number | null = null,
): string | null {
  // A title registered before publication (「タイトル未定」, 「幼女転生（仮）」, 「“複雑なタイトルを
  // ここに”」) says nothing about the book.
  if (PLACEHOLDER.test(recordTitle.normalize('NFKC'))) return null;
  const a = plain(title);
  const b = plain(recordTitle);
  const comp = COMPANION.exec(recordTitle.normalize('NFKC'));
  // A companion book (artbook, guidebook, 副読本) the title doesn't name: another book, when the
  // book is text-length or its title is not inside the record's (a visual book's own title may
  // leave out 「公式ビジュアルブック」).
  if (comp && !COMPANION.test(title.normalize('NFKC')))
    if ((chars !== null && chars >= TEXT_MIN_CHARS) || !b.includes(a))
      return `the record is another book (${comp[0]})`;
  if (!b || [...a].filter((c) => CJK.test(c)).length < 4) return null;
  for (let i = 0; i + 2 <= a.length; i++) if (b.includes(a.slice(i, i + 2))) return null;
  // A short record most of whose characters the title has (「空蟬」 for 「“空蝉”ヒカルが…」).
  if (b.length <= 4 && [...b].filter((c) => a.includes(c)).length * 2 >= b.length) return null;
  return 'the record is another book (no words in common)';
}
const PLACEHOLDER = /未定|[(（]\s*仮\s*[)）]|仮題|タイトルをここに|タイトル未/u;

/**
 * A record numbered with its volume's own subtitle (「… [10] (離婚しちゃうと絶体絶命!?)」) whose
 * subtitle shares no three characters with the book's title, the book's title giving a subtitle of
 * its own (four or more characters beyond the series' name).
 */
export function otherSubtitle(
  title: string,
  series: string | null,
  recordTitle: string,
): string | null {
  const m = /\[(\d+)\]\s*[(（]([^)）]+)[)）]\s*$/.exec(recordTitle.normalize('NFKC'));
  if (!m) return null;
  const sub = plain(m[2]);
  const own = plain(title);
  const extra = own.length - (series ? plain(series).length : 0);
  if (sub.length < 4 || !series || extra < 4) return null;
  for (let i = 0; i + 3 <= sub.length; i++) if (own.includes(sub.slice(i, i + 3))) return null;
  return `the record is volume ${m[1]} (${m[2]})`;
}

/**
 * Rules 2 of the card (pass.ts judgeBook; stage 4's guard is as before): a book titled by its
 * volume's subtitle alone (「ちょっと困った訪問者」 for 「新米錬金術師の店舗経営. 04」, 2026-12-13)
 * shares no word with its record's title, but the record's own text names it: never another book.
 * The record's own text carries the book's whole title (four characters or more).
 */
export function namedInRecord(title: string, notes: string | null): boolean {
  const own = plain(title);
  return !!notes && [...own].length >= 4 && plain(notes).includes(own);
}

/**
 * Rules 2: the publisher registered several ISBNs of one series under the same title
 * (ドラえもん 10-26 all 「ドラえもん 1」, 2026-12-13): a record whose exact title another book of
 * the series holds under another ISBN, that book printing another number than the record's, tells
 * no volumes apart. `mates`: the series' other books with their ISBN's record title.
 */
export function recordSharedByMates(
  record: { isbn: string; title: string },
  recordNumber: number,
  mates: { isbn: string; number: number | null; recordTitle: string }[],
): boolean {
  const t = record.title.normalize('NFKC').trim();
  return mates.some(
    (m) =>
      m.isbn !== record.isbn &&
      m.number !== null &&
      m.number !== recordNumber &&
      m.recordTitle.normalize('NFKC').trim() === t,
  );
}

/** The book's ISBN against its openBD record (null: openBD has none). */
export function judgeIsbn(
  book: { title: string; series: string | null; chars?: number | null },
  record: { title: string } | null,
): WvJudgement {
  const nb = bookNumber(book.title, book.series);
  if (!record)
    return { verdict: 'unknown', bookNumber: nb, recordNumber: null, why: 'not in openBD' };
  const other = anotherBook(book.title, record.title, book.chars ?? null);
  if (other) return { verdict: 'wrong', bookNumber: nb, recordNumber: null, why: other };
  const rp = recordPartVolume(record.title);
  const bp = rp ? partVolume(book.title) : null;
  if (rp && bp) {
    if (rp.part === bp.part && rp.volume === bp.volume)
      return {
        verdict: 'right',
        bookNumber: nb,
        recordNumber: null,
        why: 'the same part and volume',
      };
    return {
      verdict: 'wrong',
      bookNumber: nb,
      recordNumber: null,
      why: `the record is part ${rp.part} volume ${rp.volume}`,
    };
  }
  const sub = otherSubtitle(book.title, book.series, record.title);
  if (sub) return { verdict: 'wrong', bookNumber: nb, recordNumber: null, why: sub };
  if (nb === null)
    return {
      verdict: 'unknown',
      bookNumber: null,
      recordNumber: null,
      why: 'the book prints no number',
    };
  if (SET_RECORD.test(record.title))
    return { verdict: 'unknown', bookNumber: nb, recordNumber: null, why: 'a set record' };
  const nr = recordNumber(record.title, book.series);
  if (nr === null)
    return {
      verdict: 'unknown',
      bookNumber: nb,
      recordNumber: null,
      why: 'the record prints no number of the series',
    };
  if (nr === nb)
    return { verdict: 'right', bookNumber: nb, recordNumber: nr, why: 'the same volume' };
  if (numbersIn(record.title).includes(nb))
    return {
      verdict: 'unknown',
      bookNumber: nb,
      recordNumber: nr,
      why: "the record prints the book's number too",
    };
  return { verdict: 'wrong', bookNumber: nb, recordNumber: nr, why: `the record is volume ${nr}` };
}

/** The RanobeDB entry a book's own title matches (rule A) with the ISBNs RanobeDB lists for it. */
export interface OwnEntry {
  /** Its place in its RanobeDB list (1-based). */
  place: number;
  isbns: string[];
}

/**
 * D3 (the series audit, 2026-12-02): a book whose title prints no number holds an ISBN whose
 * record numbers another volume. Which side is wrong is settled by the book's own RanobeDB entry
 * (matched by its own title): when that entry sits at the book's series number, lists ISBNs, and
 * the held one is not among them, the ISBN is another volume's (measured: 101 books, RanobeDB's
 * own ISBN confirmed by openBD for 99 of 99). The entry's one Japanese ISBN goes in its place.
 * Null when that evidence isn't there (下町ロケット ヤタガラス: no source; left alone).
 */
export function ownEntryIsbn(
  book: { title: string; series: string | null; index: number | null },
  held: string,
  record: { title: string } | null,
  entry: OwnEntry | null,
): { why: string; recordNumber: number; add: string | null } | null {
  if (!record || !entry || !held || entry.isbns.length === 0 || !book.series) return null;
  // The title prints no number (a title that is the series' name prints none either).
  if (printedNumber(book.title, book.series) !== null) return null;
  // 「[1]」 is a set record (rule D); 「. 3」 or 「[3]」 at the record's end is its volume, also
  // after a parallel title (「魔女と猟犬 = Witch and Hound. 3」).
  if (/\[1\]\s*$/.test(record.title)) return null;
  // 「. 3」, 「[3]」 or a plain 「 2」 at the end (「軋む楽園(エデン)の葬花少女(グリムリーパー) 2」).
  const tail = /(?:[.．]\s*|\[|\s)([0-9０-９]+)\]?\s*(?:[(（][^)）]*[)）])?\s*$/.exec(
    record.title.normalize('NFKC'),
  );
  // A record numbered as a part of something else is no volume of the series: a season or an
  // episode (オーフェン 「約束の地で : Season 4:The Pre…」), a part (「トリックスターズC. pt.1」), a
  // number (ニンジャスレイヤー 「KYOTO:HELL ON EARTH #1」) or a 部 (rule D's part and volume).
  if (
    /season|episode|\bpt\b|\bpart\b|#\s*\d|第\s*\S{1,3}\s*部/i.test(record.title.normalize('NFKC'))
  )
    return null;
  const nr = recordNumber(record.title, book.series) ?? (tail ? Number(tail[1]) : null);
  // The number must be printed in the record, and not only as a digit of the series' own name
  // (「D9-聖櫃の悪魔操者-」 read as volume 3).
  if (nr !== null) {
    const own = numbersIn(book.series);
    const printed = numbersIn(record.title);
    if (!printed.includes(nr) || (own.includes(nr) && printed.filter((x) => x === nr).length < 2))
      return null;
  }
  if (
    nr === null ||
    nr > 999 ||
    book.index === null ||
    entry.place !== book.index ||
    nr === entry.place
  )
    return null;
  const listed = new Set(entry.isbns.map((x) => x.replace(/[^0-9X]/gi, '')));
  if (listed.has(held)) return null;
  const jp = [...listed].filter((x) => x.startsWith('9784'));
  return {
    why: `the record is volume ${nr}; RanobeDB lists this book (number ${entry.place}) with another ISBN`,
    recordNumber: nr,
    add: jp.length === 1 ? jp[0] : null,
  };
}

/**
 * An id that followed a wrong ISBN: its own stored record (Natively, BOOK☆WALKER, Amazon) prints
 * the same wrong number of the series and not the book's.
 */
export function followedWrong(
  idRecordTitle: string | null,
  series: string | null,
  wrongNumber: number,
  ownNumber: number,
): boolean {
  if (!idRecordTitle || SET_RECORD.test(idRecordTitle)) return false;
  const n = recordNumber(idRecordTitle, series);
  return n === wrongNumber && n !== ownNumber && !numbersIn(idRecordTitle).includes(ownNumber);
}

// ---------------------------------------------------------------- the kind of edition

/**
 * The other kind of edition (measured 2026-11-30, `.tmp-e2e/sdc/ci-report.md`): 615 novels of
 * japanese-library held their manga adaptation's ISBN (samples 30/30 and 30/30), 43 manga of
 * manga-library the novel's (40 wrong; 3 manga-bunko editions right). The edition's kind is read
 * from openBD's label (summary.series) and, for a comic, the title's 「@comic」/「THE COMIC」 only
 * (マンガ / 漫画 in a title are the story's words: エロマンガ先生, 春日坂高校漫画研究部). Since the
 * second measurement (`.tmp-e2e/sdc/nk-report.md`) the label is read by kind.ts (NFKC; MFC,
 * KCDX, KCx, ガンガン; a 小説 title is never a comic) and the credits must differ too.
 */
export const TEXT_FORMATS: readonly string[] = ['ライトノベル', '小説', 'ノンフィクション'];
export const MANGA_FORMAT = 'マンガ';
/** A text book has at least this many characters (the reader's count). */
export const TEXT_MIN_CHARS = 20_000;
/** A manga has at most this many characters. */
export const MANGA_MAX_CHARS = 2_000;

/** The kind of edition an ISBN's record is: a comic, a text edition, or not known. */
export function recordKind(r: { title: string; label: string | null }): 'comic' | 'text' | null {
  return labelKind(r.title, r.label);
}

/**
 * The kind of book, from two signals that must agree: its format tag (stage 5) and the reader's
 * character count. 画像のみ (scans of any book) is never judged.
 */
export function bookKind(tags: readonly string[], chars: number | null): 'text' | 'manga' | null {
  if (chars === null) return null;
  if (tags.some((t) => TEXT_FORMATS.includes(t)) && chars >= TEXT_MIN_CHARS) return 'text';
  if (tags.includes(MANGA_FORMAT) && chars <= MANGA_MAX_CHARS) return 'manga';
  return null;
}

/** The book could be judged by its kind (a format tag that bookKind reads). */
export function hasKindTag(tags: readonly string[]): boolean {
  return tags.some((t) => TEXT_FORMATS.includes(t) || t === MANGA_FORMAT);
}

/** The book as the kind rule reads it: its tags, the reader's count, its authors and illustrators. */
export interface KindBook {
  tags: readonly string[];
  chars: number | null;
  /** Its authors and illustrators (Calibre's); empty when not known. */
  authors?: readonly string[];
  illustrators?: readonly string[];
}

/** The ISBN against the book's kind: the kind rule's verdict and why (kind.ts). */
export function isbnKind(
  book: KindBook,
  record: { title: string; label: string | null; credits?: string[] | null } | null,
): { verdict: KindVerdict; why: string } | null {
  if (!record) return null;
  const b = bookKind(book.tags, book.chars);
  const r = recordKind(record);
  const v = kindVerdict(
    { kind: b, authors: book.authors ?? [], illustrators: book.illustrators ?? [] },
    {
      source: 'openbd',
      kind: r,
      credits: record.credits ?? null,
      mixed: mixedLabel(record.label),
    },
  );
  if (!b || !r || !v) return null;
  const why =
    b === 'text'
      ? `a comic edition's ISBN (${record.label ?? 'comic'})`
      : `a text edition's ISBN (${record.label ?? 'text'})`;
  return { verdict: v, why };
}

/** The ISBN is the other kind of edition than the book, proven by its credits: why, else null. */
export function kindClash(
  book: KindBook,
  record: { title: string; label: string | null; credits?: string[] | null } | null,
): string | null {
  const k = isbnKind(book, record);
  return k?.verdict === 'wrong' ? k.why : null;
}

/**
 * The ISBN fits the book: neither another volume of its series nor the other kind of edition.
 * `unproven`: its record's label says the other kind but its credits don't prove it (not read
 * yet, or they are the book's own authors): never taken off, and a pass never adds such an ISBN.
 */
export function isbnMisfit(
  book: { title: string; series: string | null } & KindBook,
  record: { title: string; label: string | null; credits?: string[] | null } | null,
): {
  verdict: WvVerdict;
  recordNumber: number | null;
  why: string;
  kind: boolean;
  unproven: boolean;
} {
  const v = judgeIsbn(book, record);
  if (v.verdict === 'wrong') return { ...v, kind: false, unproven: false };
  const k = isbnKind(book, record);
  if (k?.verdict === 'wrong')
    return { verdict: 'wrong', recordNumber: null, why: k.why, kind: true, unproven: false };
  // Judged by its kind: right when both kinds are known and agree.
  if (v.verdict === 'unknown' && k?.verdict === 'fits')
    return {
      verdict: 'right',
      recordNumber: null,
      why: 'the same kind of edition',
      kind: true,
      unproven: false,
    };
  // The label says the other kind, its credits don't prove it (not read yet, or the book's own
  // authors): never taken off, never added by a pass either.
  return { ...v, kind: false, unproven: k?.verdict === 'unproven' || k?.verdict === 'kept' };
}

/** openBD's answer (a JSON array, one item or null per ISBN asked) as records by ISBN-13. */
export function parseOpenbd(body: string): Map<string, OpenbdRecord> {
  const out = new Map<string, OpenbdRecord>();
  let a: unknown;
  try {
    a = JSON.parse(body);
  } catch {
    return out;
  }
  if (!Array.isArray(a)) return out;
  for (const x of a) {
    const s = (x as { summary?: Record<string, unknown> } | null)?.summary;
    if (!s || typeof s.isbn !== 'string') continue;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const contributors = (x as { onix?: { DescriptiveDetail?: { Contributor?: unknown } } } | null)
      ?.onix?.DescriptiveDetail?.Contributor;
    const credits = (Array.isArray(contributors) ? contributors : [])
      .map((c) => str((c as { PersonName?: { content?: unknown } })?.PersonName?.content))
      .filter((n): n is string => n !== null);
    const texts = (x as { onix?: { CollateralDetail?: { TextContent?: unknown } } } | null)?.onix
      ?.CollateralDetail?.TextContent;
    const notes = (Array.isArray(texts) ? texts : [])
      .map((t) => str((t as { Text?: unknown })?.Text))
      .filter((n): n is string => n !== null)
      .join('\n')
      .slice(0, 4000);
    out.set(s.isbn.replace(/[^0-9X]/gi, ''), {
      isbn: s.isbn.replace(/[^0-9X]/gi, ''),
      title: str(s.title) ?? '',
      label: str(s.series),
      publisher: str(s.publisher),
      credits,
      notes,
    });
  }
  return out;
}

/** openBD's batch request: one POST naming up to OPENBD_BATCH ISBNs. */
export const OPENBD_BATCH = 1000;
export const OPENBD_URL = 'https://api.openbd.jp/v1/get';
