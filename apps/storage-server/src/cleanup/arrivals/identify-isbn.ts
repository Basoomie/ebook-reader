/**
 * Manga part E, 12b (measured 2026-12-02 on the 94 held picture folders: 45 printed an ISBN whose
 * openBD record is the folder's own title and volume, none another book's): a picture book the
 * import could not identify has its first and last pages read (the text-page method); an ISBN
 * printed there identifies it when openBD's record of that ISBN is its own work and volume.
 *
 * Pure: the page text, the openBD answer and the book's names in; a decision out.
 *   - ISBNs: 13 digits starting 978/979 with a valid check digit (a misread fails it);
 *   - an ISBN NDL Search already listed as this volume's print record (identify-ndl) counts;
 *   - else its openBD record must name the same work (one name's key holds the other's) and
 *     print the book's volume (none for a book without one);
 *   - exactly one ISBN must count; several different ones, or one of another work or volume,
 *     keep the book waiting, its reason naming what the pages printed.
 */
import type { MokuroDoc } from '../../ocr/ocr-text';
import { mokuroText } from '../../ocr/ocr-text';
import type { NdlPrint } from './identify-ndl';

export interface OpenbdSummary {
  isbn: string;
  title: string;
  volume: string;
  series: string;
  author: string;
}

/** Whether 13 digits are an ISBN-13 (978/979 and a valid check digit). */
export function isbnValid(s: string): boolean {
  if (!/^97[89]\d{10}$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(s[12]);
}

/** The valid ISBN-13s printed on the pages read (in the order first seen). */
export function pageIsbns(doc: MokuroDoc): string[] {
  const text = mokuroText(doc).normalize('NFKC').replace(/\s+/g, ' ');
  const out: string[] = [];
  for (const m of text.matchAll(/97[89](?:[-‐‑–—ー－ ]?\d){10}/g)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length === 13 && isbnValid(d) && !out.includes(d)) out.push(d);
  }
  return out;
}

/** openBD's answer (an array of records or nulls) by ISBN. */
export function parseOpenbdSummaries(body: string): Map<string, OpenbdSummary> {
  const out = new Map<string, OpenbdSummary>();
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
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const isbn = s.isbn.replace(/[^0-9X]/gi, '');
    out.set(isbn, {
      isbn,
      title: str(s.title),
      volume: str(s.volume),
      series: str(s.series),
      author: str(s.author),
    });
  }
  return out;
}

/**
 * The number a record's title prints after the work's own name (「To loveる. v.10 (お風呂場戦争)」
 * → 10, 「美少女戦士セーラームーン 14」 → 14). Never openBD's volume field: it holds the label's own
 * number (「826巻」, 「C102-14」), measured 2026-12-02.
 */
export function recordVolumes(
  r: OpenbdSummary,
  workKeyLen: number,
  key: (s: string) => string,
): number[] {
  const t = r.title.normalize('NFKC');
  let cut = 0;
  for (let i = 1; i <= t.length; i++) {
    if (key(t.slice(0, i)).length >= workKeyLen) {
      cut = i;
      break;
    }
  }
  const rest = [...t.slice(cut).matchAll(/\d+/g)].map((m) => Number(m[0]));
  return rest.length ? [rest[0]] : [];
}

/** Whether two works are the same by name (one's key holds the other's, at least 2 letters). */
export function sameWork(a: string, b: string, key: (s: string) => string): boolean {
  const x = key(a);
  const y = key(b);
  if (x.length < 2 || y.length < 2) return false;
  return x.includes(y) || y.includes(x);
}

export interface IsbnJudgement {
  /** The ISBN that identifies the book, or null. */
  isbn: string | null;
  /** The record that showed it (openBD's, or NDL's print record). */
  record: { title: string; via: 'openbd' | 'ndl' } | null;
  /** Why the book still waits (null: identified). */
  why: string | null;
  /** The record's people (openBD's author field, 「著」 marks and dates removed). */
  authors: string[];
}

/** The book's ISBN from its pages, or why it still waits. */
export function judgePageIsbns(input: {
  isbns: string[];
  /** The work's names the book is filed under (its own name; AniList's Japanese title). */
  works: string[];
  volume: number | null;
  records: Map<string, OpenbdSummary>;
  ndlPrints: NdlPrint[];
  key: (s: string) => string;
}): IsbnJudgement {
  const { isbns, volume, records, ndlPrints, key } = input;
  // A name with a reading after it in dashes or brackets (「To LOVEる -とらぶる-」) is also tried
  // without it: openBD writes 「To loveる. v.10」.
  const works = [
    ...new Set(
      input.works.flatMap((w) => [
        w,
        w.replace(/\s*[-‐―~〜～(（][^-‐―~〜～)）]+[-‐―~〜～)）]\s*$/u, '').trim(),
      ]),
    ),
  ].filter(Boolean);
  if (!isbns.length)
    return { isbn: null, record: null, why: 'its pages print no ISBN', authors: [] };
  const ok: { isbn: string; record: IsbnJudgement['record']; authors: string[] }[] = [];
  const other: string[] = [];
  for (const isbn of isbns) {
    const p = ndlPrints.find((x) => x.isbn === isbn);
    if (p) {
      ok.push({
        isbn,
        record: { title: p.vol ? `${p.title} ${p.vol}` : p.title, via: 'ndl' },
        authors: [],
      });
      continue;
    }
    const r = records.get(isbn);
    if (!r) {
      other.push(`${isbn} (no record)`);
      continue;
    }
    const named = `${r.title}${r.volume ? ` ${r.volume}` : ''}`;
    const work = works.find(
      (w) => sameWork(w, r.title, key) || (r.series && sameWork(w, r.series, key)),
    );
    if (!work) {
      other.push(`${isbn} (${named})`);
      continue;
    }
    const vols = recordVolumes(r, key(work).length, key);
    const volOk = volume === null ? vols.length === 0 : vols.includes(volume);
    if (!volOk) {
      other.push(`${isbn} (${named})`);
      continue;
    }
    ok.push({ isbn, record: { title: named, via: 'openbd' }, authors: openbdAuthors(r.author) });
  }
  const distinct = [...new Set(ok.map((o) => o.isbn))];
  if (distinct.length === 1) {
    const o = ok[0];
    return { isbn: o.isbn, record: o.record, why: null, authors: o.authors };
  }
  if (distinct.length > 1)
    return {
      isbn: null,
      record: null,
      why: `its pages print several ISBNs of this volume (${distinct.join(', ')})`,
      authors: [],
    };
  return {
    isbn: null,
    record: null,
    why: `its pages print ${other.join(', ')}, not this volume`,
    authors: [],
  };
}

/**
 * openBD's author field as names: people are separated by spaces, each written 「姓,名,dates」
 * (「竹宮,ゆゆこ,1978- 絶叫」 → 竹宮ゆゆこ, 絶叫); a publisher in the field (an anthology's) stays.
 */
export function openbdAuthors(author: string): string[] {
  return author
    .normalize('NFKC')
    .split(/\s+/)
    .map((p) =>
      p
        .split(',')
        .filter((x) => x && !/^\d/.test(x))
        .join(''),
    )
    .filter(Boolean);
}
