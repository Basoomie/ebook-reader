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

export type WvVerdict = 'wrong' | 'right' | 'unknown';

/** openBD's record of an ISBN (summary): title, label (summary.series) and publisher. */
export interface OpenbdRecord {
  isbn: string;
  title: string;
  label: string | null;
  publisher: string | null;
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
    out.set(s.isbn.replace(/[^0-9X]/gi, ''), {
      isbn: s.isbn.replace(/[^0-9X]/gi, ''),
      title: str(s.title) ?? '',
      label: str(s.series),
      publisher: str(s.publisher),
    });
  }
  return out;
}

/** openBD's batch request: one POST naming up to OPENBD_BATCH ISBNs. */
export const OPENBD_BATCH = 1000;
export const OPENBD_URL = 'https://api.openbd.jp/v1/get';
