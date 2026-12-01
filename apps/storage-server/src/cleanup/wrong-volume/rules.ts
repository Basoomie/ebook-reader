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

/** The book's ISBN against its openBD record (null: openBD has none). */
export function judgeIsbn(
  book: { title: string; series: string | null },
  record: { title: string } | null,
): WvJudgement {
  const nb = bookNumber(book.title, book.series);
  if (!record)
    return { verdict: 'unknown', bookNumber: nb, recordNumber: null, why: 'not in openBD' };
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
    out.set(s.isbn.replace(/[^0-9X]/gi, ''), {
      isbn: s.isbn.replace(/[^0-9X]/gi, ''),
      title: str(s.title) ?? '',
      label: str(s.series),
      publisher: str(s.publisher),
      credits,
    });
  }
  return out;
}

/** openBD's batch request: one POST naming up to OPENBD_BATCH ISBNs. */
export const OPENBD_BATCH = 1000;
export const OPENBD_URL = 'https://api.openbd.jp/v1/get';
