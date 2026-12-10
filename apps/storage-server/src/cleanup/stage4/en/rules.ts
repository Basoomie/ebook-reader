/**
 * English books part D: which records are the book, and one rule per field (english-library-
 * b-stop2.md 4.2c, the user's answers Q7, Q10, Q22, Q23).
 *
 * Part B chose the right book against the label; here it is chosen against the book's own facts
 * (its titles, its people, the number it prints), as production must. Each field's rule is part
 * B's measured one:
 *  - series: numbered store lists only, Amazon > Goodreads > Google > the file, with R1-R5;
 *  - ISBN: only the file's own (Q-D1 (a)): one a record asked with it confirmed first;
 *  - authors: a person stays when two sources credit them and one of them names roles;
 *  - title: the main title most sources share; a subtitle only when the book's pages print it;
 *  - publisher: the printed imprint (Q23); it is below its bar, so its values go to review;
 *  - the Kindle ASIN of the book's own edition, the Goodreads id of the right-book records.
 *
 * Pure functions. Nothing here is used for a Japanese library.
 */
import { normEn, nameKeyEn, titleKeyEn, tidySpaces } from '../../en/text';
import {
  looksLikeCompanyEn,
  notAPerson,
  personName,
  samePerson,
  splitPeople,
} from '../../en/names';
import { omnibusWords, readNumber, seriesInTitle } from '../../en/title-rules';
import type { EnRecord, EnSource } from './parse';

/** EN_STAGE4_RULES_VERSION: a change that can change a decision (the pass decides again). */
// 3 (part E): the records keep the people each credits with their roles and the store's
// categories (parse.ts), for the AI check's evidence; the rules never read them, so every decision
// comes out as before (decided again from the stored answers, nothing asked again).
// 4 (2026-12-10, two wrong Goodreads ids): a title's number right after its name ("Reality
// Transurfing 4: Ruling Reality") is read as its volume, and a record whose title names a rewrite
// the book's doesn't ("…: Updated For the Next Generation of Leaders") is not the book.
export const EN_STAGE4_RULES_VERSION = 4;

/** The fields the English stage 4 decides (its gate's fields). */
export const EN_STAGE4_FIELDS = [
  'title',
  'authors',
  'series',
  'isbn',
  'publisher',
  'asin',
  'goodreads',
] as const;
export type EnStage4Field = (typeof EN_STAGE4_FIELDS)[number];

/** What the book itself says, from its file (stage 2's reading) and Calibre. */
export interface EnBookFacts {
  /** Every title the book goes by: stage 2's decided title, Calibre's, the file's own. */
  titles: string[];
  /** Every person the book credits: stage 2's decided authors, Calibre's, the file's. */
  people: string[];
  /** The number the book's own title prints (null: none). */
  printed: number | null;
  /** Stage 2's decided title (the file's vote in the title rule), or null. */
  fileTitle: string | null;
  /** Stage 2's decided authors (the file's vote in the authors rule). */
  fileAuthors: string[];
  /** Every creator of the file has a role (the file names roles). */
  fileRoles: boolean;
  /** The file's ISBNs, OPF first, then the pages', then the source name's. */
  fileIsbns: { isbn: string; from: 'opf' | 'text' | 'name' }[];
  /** The file's Amazon id. */
  fileAsin: string | null;
  /** The file's own series field, or the series its title prints. */
  fileSeries: { name: string; number: number | null; from: 'opf' | 'title' } | null;
  /** The file's publishers (OPF). */
  filePublishers: string[];
  /** The text of the book's front and copyright pages. */
  pages: string[];
}

/** How a record was reached: by an id of the book's own (sure key) or a search. */
export type EnVia = 'isbn' | 'asin' | 'id' | 'search';

/** One answer kept for the decisions: the record and how it was reached. */
export interface EnHeard {
  record: EnRecord;
  via: EnVia;
  /** The id it was asked with (ISBN, ASIN, Goodreads id), when there was one. */
  key?: string;
}

// ----------------------------------------------------------------------------- comparisons

/** Part B's EDITION_WORDS: edition notes at the end of a title or inside it. */
const EDITION_WORDS = new RegExp(
  String.raw`[:;,]\s*(?:the\s+)?[\w'’ ]{0,30}?\bedition\b(?=\s*(?:[:;,]|$))` +
    String.raw`|\b(?:(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|revised|updated|expanded|new|deluxe|enhanced|illustrated|anniversary|complete|special|collector.?s|international|kindle|ebook)\s*)+(?:edition|ed\.)(?!\w)` +
    String.raw`|\s*\billustrated\b(?=\s*(?:[:;,()\]]|$))|\bwith study guide\b`,
  'gi',
);

/** Part B's sq(): the squashed key, "the"/"a"/"an" first off, "vol" as "volume". */
export function sq(s: string | null | undefined): string {
  return normEn(s)
    .replace(/\bvol\b/g, 'volume')
    .replace(/^(?:the|a|an) /, '')
    .replace(/ /g, '');
}

/** Part B's main_title(): the title before its subtitle, as a squashed key. */
export function mainTitleKey(s: string | null | undefined): string {
  let t = (s ?? '').replace(/\s*[([][^)\]]*[)\]]\s*$/, '');
  t = t.replace(/^(.*?), (The|A|An)(?=:|$)/, '$2 $1');
  t = t.split(/\s*[:：]\s+|\s+[-–—]\s+/)[0];
  return normEn(t)
    .replace(/^(?:the|a|an) /, '')
    .replace(/ /g, '');
}

/** A title with brackets and edition words set aside (part B's title check). */
function setAside(t: string): string {
  return t
    .replace(/\bVol\.(?=\s)/g, 'Volume')
    .replace(/\s*[([][^)\]]*[)\]]/g, '')
    .replace(EDITION_WORDS, '')
    .replace(/[,:\s]+$/, '');
}

export type TitleMatch = 'same' | 'main' | 'more' | 'none';

/** How a record's title stands to one of the book's titles. */
export function titleMatch(got: string, book: string): TitleMatch {
  if (!got.trim() || !book.trim()) return 'none';
  if (titleKeyEn(got) === titleKeyEn(book) || sq(setAside(got)) === sq(setAside(book)))
    return 'same';
  const gm = mainTitleKey(setAside(got));
  const bm = mainTitleKey(setAside(book));
  if (gm !== '' && gm === bm) return 'main';
  const q = sq(setAside(got));
  if (bm.length >= 4 && q.includes(bm)) return 'more';
  return 'none';
}

/** Companion works of a book are other books (part B, 2026-12-04). */
const COMPANION =
  /\b(?:workbook|journal|study guide|summary|companion|\d+-CD|CD set|audio ?book|audio CD|box set)\b/i;
/** A summary or guide of the book (part B's classify). */
const SUMMARY =
  /^\s*(?:summary|analysis|key ideas|study guide|workbook|quick read)|\bsummary (?:of|:)|^\s*\W*summary\b/i;

/** A title mostly in another script (the work in its original language). */
export function otherScript(t: string): boolean {
  const letters = [...t].filter((c) => /\p{L}/u.test(c));
  if (letters.length === 0) return false;
  const latin = letters.filter((c) => /[A-Za-zÀ-ɏ]/.test(c)).length;
  return latin < letters.length / 2;
}

/**
 * A number a title prints ("Vol. 3", "Book 2", "#4"), part B's printed_number; else one or two
 * digits right after the name, before a subtitle or the end ("Reality Transurfing 4: Ruling
 * Reality"; rules 4), never a title's first word ("1984", "12 Rules for Life").
 */
export function printedNumberOf(t: string | null | undefined): number | null {
  const m = /(?:\b(?:vol(?:ume)?|book|part|no)\.?\s*|#)(\d+(?:\.\d+)?)\b/i.exec(t ?? '');
  if (m) return Number(m[1]);
  const s = seriesInTitle(t ?? '');
  if (s) return s.number;
  const n = NAME_NUMBER.exec(t ?? '');
  return n ? Number(n[2]) : null;
}

// Only in the main title: nothing before the number but its name (no digit, colon or bracket),
// a colon or the end after it ("…: A 52 Week Guide", "3 Books in 1:", "(…with over 80" are not).
const NAME_NUMBER = /^([^\d:([]*?[A-Za-z])\s+(\d{1,2})(?=\s*(?::|$))/;

/**
 * A rewritten or shortened edition, named in a record's title (rules 4): another text unless the
 * book's own titles name it too or the record is the book's own edition (it gives one of the
 * file's ISBNs or its Kindle id: "Change Your Life In Seven Days … now fully revised" is the file).
 */
/** A printed format a record's title names (Goodreads keeps some as works of their own: "Designing
 * the Mind … - Gold Edition Hardcover", 5 ratings). Never "edition" alone: an anniversary or
 * numbered edition is the same text ("Start with Why 15th Anniversary Edition"). */
const EDITION = /\b(?:hardcover|paperback|large print|\d+\s*pk)\b/i;
const REWRITE =
  /\b(?:updated|revised|abridged|adapted|condensed|young readers?|for kids|for teens)\b/i;

/** Two lists of people share someone (surname and initial, or the same long word start). */
export function peopleMeet(a: readonly string[], b: readonly string[]): boolean {
  const pa = a.flatMap((x) => splitPeople(x).map((p) => personName(p)));
  const pb = b.flatMap((x) => splitPeople(x).map((p) => personName(p)));
  for (const x of pa) for (const y of pb) if (samePerson(x, y) || sameSurname(x, y)) return true;
  // Part B's looser check: a long word of a name starting the same way (Paramahamsa/Paramahansa).
  const words = (ps: string[]) =>
    ps.flatMap((p) => normEn(p).split(' ')).filter((w) => w.length >= 4);
  const wa = words(pa);
  const wb = words(pb);
  return wa.some((x) => wb.some((y) => x.slice(0, 5) === y.slice(0, 5)));
}

/** A name's words with a suffix after it ("Jr.") and a title before it ("Lord", "Don") aside. */
export function nameWords(n: string): string[] {
  const t = normEn(n)
    .split(' ')
    .filter((w) => w !== '');
  if (t.length > 2 && t[t.length - 2] === 'the' && /^(?:younger|elder)$/.test(t[t.length - 1]))
    t.splice(-2);
  while (t.length > 1 && /^(?:jr|sr|ii|iii|iv|phd|md)$/.test(t[t.length - 1])) t.pop();
  while (t.length > 2 && /^(?:lord|lady|sir|dame|dr|prof|professor|rev|reverend|don)$/.test(t[0]))
    t.shift();
  return t;
}

function surnameKey(n: string): string {
  const t = nameWords(n);
  return t.length ? `${t[t.length - 1]}|${t[0][0]}` : '';
}

function sameSurname(a: string, b: string): boolean {
  const x = surnameKey(a);
  return x !== '' && x === surnameKey(b);
}

export type RecordVerdict =
  | { ok: true; how: 'title and people' | 'title only' }
  | {
      ok: false;
      why:
        | 'title'
        | 'companion'
        | 'summary'
        | 'original language'
        | 'rewrite'
        | 'edition'
        | 'volume'
        | 'people';
    };

/**
 * Whether a record is this book. A search's record needs the same main title and, where both
 * name people, someone in common; a record reached by the book's own id may carry more words
 * (a store's subtitle). Never a summary, a companion work, the original-language edition or
 * another volume.
 */
export function judgeRecord(r: EnRecord, book: EnBookFacts, via: EnVia): RecordVerdict {
  const t = r.title ?? '';
  if (SUMMARY.test(t)) return { ok: false, why: 'summary' };
  if (otherScript(t)) return { ok: false, why: 'original language' };
  const forms = [t, t.replace(/\s*\([^)]*\)\s*$/, '')];
  let best: TitleMatch = 'none';
  for (const f of forms) {
    for (const bt of book.titles) {
      const m = titleMatch(f, bt);
      if (m === 'same') best = 'same';
      else if (m === 'main' && best !== 'same') best = 'main';
      else if (m === 'more' && best === 'none') best = 'more';
    }
  }
  if (best === 'none' || (best === 'more' && via === 'search')) return { ok: false, why: 'title' };
  const brackets = [...t.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  if (
    (best !== 'same' ? COMPANION.test(t) : brackets.some((b) => COMPANION.test(b))) &&
    !book.titles.some((bt) => COMPANION.test(bt))
  )
    return { ok: false, why: 'companion' };
  if (book.printed !== null) {
    const n = r.number && !/[-–]/.test(r.number) ? Number(r.number) : printedNumberOf(t);
    if (n !== null && Number.isFinite(n) && n !== book.printed) return { ok: false, why: 'volume' };
  }
  if (r.noPeople || r.authors.length === 0 || book.people.length === 0) {
    // A search's record with no people to check is never enough on its title alone.
    if (via === 'search' && book.people.length > 0) return { ok: false, why: 'people' };
    return { ok: true, how: 'title only' };
  }
  if (!peopleMeet(r.authors, book.people)) return { ok: false, why: 'people' };
  return { ok: true, how: 'title and people' };
}

/**
 * judgeRecord, and a record otherwise the book that names a rewrite the book doesn't is not it
 * (How to Win Friends: the 2022 "Updated For the Next Generation of Leaders" is its own Goodreads
 * work).
 */
export function judgeEdition(r: EnRecord, book: EnBookFacts, via: EnVia): RecordVerdict {
  const v = judgeRecord(r, book, via);
  if (!v.ok) return v;
  const t = r.title ?? '';
  const rewrite = REWRITE.test(t) && !book.titles.some((bt) => REWRITE.test(bt));
  const edition = EDITION.test(t) && !book.titles.some((bt) => EDITION.test(bt));
  if (!rewrite && !edition) return v;
  const mine = book.fileIsbns.filter((x) => x.from !== 'name').map((x) => x.isbn);
  if (r.isbns.some((i) => mine.includes(i))) return v;
  if (book.fileAsin && r.asin === book.fileAsin) return v;
  return { ok: false, why: rewrite ? 'rewrite' : 'edition' };
}

// ------------------------------------------------------------------------------------ series

export interface SeriesValue {
  name: string;
  /** null: in the series with no number (an omnibus of its volumes, Q7). */
  number: number | null;
  from: string;
}

/** R5: store additions off a series name (a closing bracket, "Book One", "Light Novel"). */
export function cleanSeriesName(n: string): string {
  let s = n.replace(/\s*[([][^)\]]*[)\]]\s*$/, '');
  s = s.replace(
    /[\s:,]+(?:Book|Vol\.?|Volume|Part)\s+(?:\d+|One|Two|Three|Four|Five|I{1,3}|IV|V)\b.*$/i,
    '',
  );
  s = s.replace(/\s+(?:Light Novels?|Manga|Novels?|Series)$/i, '');
  return tidySpaces(s.replace(/^[\s:,-]+|[\s:,-]+$/g, ''));
}

/** The publisher keys R3 compares series names with (part B's pubs()). */
function publisherKeys(names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const p of names) {
    const k = normEn(p).split(' publish')[0].split(' press')[0].split(' books')[0].trim();
    if (k.length >= 4) out.add(k);
  }
  return [...out];
}

/** A publisher's first word ("hay" for "Hay House, Inc."), '' when it names none. */
function houseKey(p: string): string {
  const w = normEn(p)
    .split(' ')
    .filter((x) => x !== '' && x !== 'the');
  return w[0] ?? '';
}

/** The book's publishers and a record's name the same house (by their first word). */
function publishersMeet(a: readonly string[], b: readonly string[]): boolean {
  const ka = a.map(houseKey).filter((k) => k !== '');
  return b.map(houseKey).some((k) => k !== '' && ka.includes(k));
}

/** A record of the book's own edition: reached by its own ISBN or ASIN, or giving one of its ISBNs. */
export function ownEdition(h: EnHeard, book: EnBookFacts): boolean {
  const mine = book.fileIsbns.filter((x) => x.from !== 'name').map((x) => x.isbn);
  if (h.via === 'isbn' && h.key && mine.includes(h.key)) return true;
  if (h.via === 'asin' && h.key && h.key === book.fileAsin) return true;
  return h.record.isbns.some((i) => mine.includes(i));
}

const SOURCE_ORDER: Record<string, number> = {
  'amazon-dp': 0,
  'amazon-search': 1,
  goodreads: 2,
  google: 3,
  file: 4,
  jnovel: 5,
  ranobedb: 6,
};

/**
 * The series (Q22: a book in a series gets its series and only that series): numbered store
 * lists only, Amazon > Goodreads > Google > the file, then the light novels' own sites; R1 a
 * range is an omnibus (the series, no number), R2 Google only beside another source naming the
 * same series, R3 never a publisher's line, R4 never a name in another script, R5 store
 * additions off the name.
 */
export function decideSeries(heard: readonly EnHeard[], book: EnBookFacts): SeriesValue | null {
  type Cand = { from: string; name: string; number: string; lone?: 'edition' | 'tag' };
  const cands: Cand[] = [];
  const bySource = [...heard]
    .filter((h) =>
      ['amazon-dp', 'amazon-search', 'goodreads', 'google', 'jnovel'].includes(h.record.source),
    )
    .sort((a, b) => SOURCE_ORDER[a.record.source] - SOURCE_ORDER[b.record.source]);
  // The book's own edition's records (asked with its printed ISBN or Kindle id): their publisher
  // is the book's when the file names none, and their Kindle id is the edition's own.
  const own = heard.filter((h) => !h.record.source.startsWith('amazon') && ownEdition(h, book));
  const ownPubs = [
    ...book.filePublishers,
    ...(book.filePublishers.length ? [] : own.map((h) => h.record.publisher)),
  ].filter((p) => houseKey(p) !== '' && !/^unknown$/i.test(p));
  // (Not the file's own Kindle id: a publisher re-lists its Kindle book under a new id with the
  // same list, Stoic Six Pack.)
  const ownAsins = new Set(own.map((h) => h.record.asin).filter((a) => /^B0/.test(a)));
  for (const h of bySource) {
    const r = h.record;
    if (!r.series.trim() || !r.number.trim()) continue; // numbered lists only
    // R6: Amazon's page of another publisher's edition (a public-domain text's reseller): its
    // list is that seller's own books, so it counts only beside another source naming it. (A
    // search's hit is judged by its page; Goodreads' series belong to the work, not an edition.)
    const dp =
      r.source === 'amazon-search'
        ? (heard.find((x) => x.record.source === 'amazon-dp' && x.record.asin === r.asin) ?? h)
        : h;
    const amazon = dp.record.source === 'amazon-dp' || dp.record.source === 'amazon-search';
    const otherEdition =
      amazon &&
      !ownEdition(dp, book) &&
      ((ownPubs.length > 0 &&
        houseKey(dp.record.publisher) !== '' &&
        !publishersMeet(ownPubs, [dp.record.publisher])) ||
        // another Kindle book than the one the book's own edition names
        (ownAsins.size > 0 && dp.record.asin !== '' && !ownAsins.has(dp.record.asin)));
    cands.push({
      from: r.source,
      name: r.series,
      number: r.number,
      lone: otherEdition ? 'edition' : undefined,
    });
  }
  const fs = book.fileSeries;
  if (fs) {
    // The file's own series field counts only with a number other than calibre's default 1.0;
    // a series its title prints always (an omnibus' series has none). R7: a series only a store
    // tag after the title names ("… (Law of Attraction Book 4)") is the listing when the file was
    // made (stores rename their lists): it counts beside another source naming it, or when the
    // book's main title is the series' name.
    const tagOnly =
      fs.from === 'title' &&
      !book.titles.some((t) => mainTitleKey(t).includes(sq(cleanSeriesName(fs.name))));
    if (fs.from === 'title' || (fs.number !== null && fs.number !== 1))
      cands.push({
        from: 'file',
        name: fs.name,
        number: fs.number === null ? '' : String(fs.number),
        lone: tagOnly ? 'tag' : undefined,
      });
  }
  // Light novels' sites after the file (they fill only what nothing else gives).
  cands.sort((a, b) => SOURCE_ORDER[a.from] - SOURCE_ORDER[b.from]);
  let list = cands
    .map((c) => ({ ...c, name: cleanSeriesName(c.name) }))
    .filter((c) => c.name !== '');
  // R1: a range ("1-3") is the series' omnibus: the series with no number.
  list = list.map((c) => (/\d\s*[-–]\s*\d/.test(c.number) ? { ...c, number: '' } : c));
  // R4: never a series name in another script or another language's letters (a translation's
  // publisher series, "Hùng Biện Kiểu TED").
  list = list.filter((c) => !/[぀-鿿가-힯Ѐ-ӿẠ-ỹđĐơƠưƯ]/.test(c.name));
  // R3: a series naming the book's publisher is the publisher's line.
  const pubs = publisherKeys([
    ...book.filePublishers,
    ...heard.map((h) => h.record.publisher).filter((p) => p && !p.includes(';')),
  ]);
  list = list.filter((c) => !pubs.some((p) => normEn(c.name).includes(p)));
  // R2: Google's series only beside another source naming the same series.
  const named = new Map<string, number>();
  for (const c of list)
    if (c.from !== 'google') named.set(sq(c.name), (named.get(sq(c.name)) ?? 0) + 1);
  list = list.filter((c) => c.from !== 'google' || (named.get(sq(c.name)) ?? 0) > 0);
  // R6, R7: a list only another edition's page or the file's store tag names needs another
  // source naming the same series.
  const sources = new Map<string, Set<string>>();
  for (const c of list) {
    const k = sq(c.name);
    if (!sources.has(k)) sources.set(k, new Set());
    sources.get(k)!.add(c.from === 'amazon-search' ? 'amazon-dp' : c.from);
  }
  list = list.filter((c) => !c.lone || (sources.get(sq(c.name))?.size ?? 0) > 1);
  const c = list[0];
  if (!c) return null;
  const n = c.number.trim() === '' ? null : Number(c.number);
  return { name: c.name, number: n !== null && Number.isFinite(n) ? n : null, from: c.from };
}

// ---------------------------------------------------------------------------------------- ISBN

/**
 * The ISBN (Q-D1 (a), 2026-12-06): only an ISBN of the book's own edition, which is the one its
 * file prints. A record found another way (Goodreads reached through Amazon, a search) is often
 * another edition (the UK paperback, a later printing), so its ISBN never counts; a book that
 * prints none gets none. Of the file's ISBNs (its OPF's and its pages', never the source file's
 * name), one a record asked with it confirmed as the book first, then the OPF's, then the pages';
 * never one a record asked with it showed to be another book.
 */
export function decideIsbn(
  heard: readonly EnHeard[],
  book: EnBookFacts,
  refuted: ReadonlySet<string>,
): { isbn: string; from: string } | null {
  const own = book.fileIsbns.filter((x) => x.from !== 'name' && !refuted.has(x.isbn));
  const confirmed = own.find((x) => heard.some((h) => h.via === 'isbn' && h.key === x.isbn));
  if (confirmed) return { isbn: confirmed.isbn, from: 'file (confirmed)' };
  const f = own.find((x) => x.from === 'opf') ?? own[0];
  return f ? { isbn: f.isbn, from: 'file' } : null;
}

// ------------------------------------------------------------------------------------- authors

const AUTHOR_ORDER = ['goodreads', 'file', 'amazon', 'google', 'openlibrary'];
const siteOf = (s: EnSource | 'file') =>
  s === 'amazon-dp' || s === 'amazon-search'
    ? 'amazon'
    : s === 'openlibrary-search'
      ? 'openlibrary'
      : s;

/** One person's key for counting (part B's surname_key: last word and first initial). */
const personKey = (n: string) => surnameKey(personName(n));

/**
 * The authors: a person stays when two sources (the file counts as one) credit them as author,
 * and one source that names roles (Goodreads, Amazon's page, a file whose creators have roles)
 * credits them; with no person two sources share, the first source in the order Goodreads > the
 * file > Amazon > Google > Open Library. Names that are no person (a web domain) never count.
 */
export function decideAuthors(
  heard: readonly EnHeard[],
  book: EnBookFacts,
): { authors: string[]; from: string } | null {
  const srcs: { site: string; people: string[]; roles: boolean }[] = [];
  // A publisher or brand credited as an author ("Designing the Mind") is no person.
  const pubKeys = new Set(
    [...book.filePublishers, ...heard.map((h) => h.record.publisher)]
      .map((p) => normEn(p))
      .filter((k) => k !== ''),
  );
  const people = (vals: readonly string[]) => {
    const all: string[] = [];
    for (const v of vals)
      for (const p of splitPeople(v)) {
        const n = personName(p);
        if (
          n &&
          !/\.(?:com|net|org)\b/i.test(p) &&
          !notAPerson(n) &&
          !all.some((x) => nameKeyEn(x) === nameKeyEn(n))
        )
          all.push(n);
      }
    // Beside a person, a company or the publisher is no author; alone it is the credit (The
    // Arbinger Institute, an author who publishes their own books).
    const persons = all.filter((n) => !looksLikeCompanyEn(n) && !pubKeys.has(normEn(n)));
    return persons.length ? persons : all;
  };
  if (book.fileAuthors.length)
    srcs.push({ site: 'file', people: people(book.fileAuthors), roles: book.fileRoles });
  const seen = new Set<string>();
  for (const h of heard) {
    const site = siteOf(h.record.source);
    if (h.record.noPeople || h.record.authors.length === 0 || seen.has(site)) continue;
    if (site === 'jnovel' || site === 'ranobedb') continue;
    seen.add(site);
    srcs.push({
      site,
      people: people(h.record.authors),
      roles: site === 'goodreads' || h.record.source === 'amazon-dp',
    });
  }
  if (!srcs.length) return null;
  srcs.sort((a, b) => AUTHOR_ORDER.indexOf(a.site) - AUTHOR_ORDER.indexOf(b.site));
  const count = new Map<string, number>();
  for (const s of srcs)
    for (const k of new Set(s.people.map(personKey))) count.set(k, (count.get(k) ?? 0) + 1);
  const credits = (s: { people: readonly string[] }, p: string) =>
    s.people.some((q) => personKey(q) === personKey(p) || samePerson(q, p));
  const fileSrc = srcs.find((s) => s.site === 'file' && s.people.length > 0);
  const naming = srcs.filter((s) => s.site !== 'file' && s.people.length > 0);
  const roled = naming.filter((s) => s.roles);
  const stays = (p: string) => {
    // The book's own credit stays unless two other sites name people and none of them credits it.
    if (fileSrc && credits(fileSrc, p))
      return !(naming.length >= 2 && !naming.some((s) => credits(s, p)));
    // Someone the book doesn't credit: two sources and every source that names roles (Goodreads,
    // Amazon's page) credit them: one that leaves them out sees an editor or the book's subject.
    if ((count.get(personKey(p)) ?? 0) < 2) return false;
    return roled.every((s) => credits(s, p));
  };
  const keep = srcs.flatMap((s) => s.people).filter(stays);
  const out: string[] = [];
  for (const p of keep) if (!out.some((x) => oneCredit(x, p, srcs))) out.push(p);
  if (out.length) return { authors: out, from: 'agreed' };
  return { authors: srcs[0].people, from: srcs[0].site };
}

/** First names and their short forms ("Tony" for "Anthony"). */
export const SHORT_FORMS: [string, string][] = [
  ['anthony', 'tony'],
  ['william', 'bill'],
  ['robert', 'bob'],
  ['james', 'jim'],
  ['michael', 'mike'],
  ['richard', 'dick'],
  ['thomas', 'tom'],
  ['daniel', 'dan'],
  ['david', 'dave'],
  ['joseph', 'joe'],
  ['christopher', 'chris'],
  ['edward', 'ed'],
  ['kenneth', 'ken'],
  ['stephen', 'steve'],
  ['steven', 'steve'],
  ['benjamin', 'ben'],
  ['samuel', 'sam'],
  ['alexander', 'alex'],
  ['nicholas', 'nick'],
  ['jonathan', 'jon'],
  ['timothy', 'tim'],
  ['matthew', 'matt'],
  ['andrew', 'andy'],
  ['charles', 'chuck'],
  ['elizabeth', 'liz'],
  ['katherine', 'kate'],
  ['margaret', 'maggie'],
];

/**
 * Two names the sources give for one person: the same name key, the same surname with a first
 * name and its short form ("Anthony"/"Tony Robbins", even listed together: a store's alias); or,
 * when no single source credits both, the same surname and initial ("Robert H. Waterman" /
 * "… Jr.", "Lord William Rees-Mogg"), the same surname ("Don Miguel Ruiz"), one is the other's
 * first name alone ("Neville" / "Neville Goddard"), or the same first name with a surname one or
 * two letters apart (a store's misspelling, "Woolfolk"/"Woolfold").
 */
export function oneCredit(
  a: string,
  b: string,
  srcs: readonly { people: readonly string[] }[],
): boolean {
  if (nameKeyEn(a) === nameKeyEn(b)) return true;
  const x = nameWords(a);
  const y = nameWords(b);
  if (x.length === 0 || y.length === 0) return false;
  // The same name but for a suffix or a title ("Thomas M. Campbell" / "… II"), even listed twice.
  if (x.length > 1 && x.join(' ') === y.join(' ')) return true;
  if (
    x.length > 1 &&
    y.length > 1 &&
    x[x.length - 1] === y[y.length - 1] &&
    SHORT_FORMS.some(([l, s]) => (x[0] === l && y[0] === s) || (x[0] === s && y[0] === l))
  )
    return true;
  // Listed together: two different entries of one source, one for each.
  const at = (ps: readonly string[], n: string) => {
    const w = new Set(nameWords(n));
    let best = -1;
    let most = 0;
    ps.forEach((p, i) => {
      if (nameKeyEn(p) !== nameKeyEn(n) && !samePerson(p, n) && personKey(p) !== personKey(n))
        return;
      const shared =
        nameKeyEn(p) === nameKeyEn(n) ? 99 : nameWords(p).filter((x) => w.has(x)).length;
      if (shared > most) {
        most = shared;
        best = i;
      }
    });
    return best;
  };
  if (
    srcs.some((s) => {
      const i = at(s.people, a);
      const j = at(s.people, b);
      return i >= 0 && j >= 0 && i !== j;
    })
  )
    return false;
  if (personKey(a) === personKey(b) || samePerson(a, b)) return true;
  // The same names in the other order ("Zhuge Liang" / "Liang Zhuge").
  if (x.length > 1 && [...x].sort().join(' ') === [...y].sort().join(' ')) return true;
  if (x.length === 1 || y.length === 1) {
    const [one, full] = x.length === 1 ? [x, y] : [y, x];
    return full.length > 1 && full[0] === one[0];
  }
  const xs = x[x.length - 1];
  const ys = y[y.length - 1];
  if (xs === ys) return true;
  return x[0] === y[0] && xs.length >= 5 && ys.length >= 5 && editDistance(xs, ys) <= 2;
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return d[b.length];
}

// --------------------------------------------------------------------------------------- title

const TITLE_RANK: (EnSource | 'file')[] = [
  'file',
  'amazon-dp',
  'google',
  'openlibrary',
  'goodreads',
  'amazon-search',
  'openlibrary-search',
];

/** A store title cleaned of brackets, edition notes and "with a Foreword by …" (part B's _clean). */
export function cleanStoreTitle(t: string): string {
  let s = (t ?? '').replace(/[®™©]/g, '');
  // A store's format note inside the title ("… Hero's (Light Novel) Vol. 1").
  s = s.replace(/\s*[([](?:light novels?|manga|novel)[)\]]/gi, '');
  for (let k = 0; k < 3; k++) s = s.replace(/\s*[([][^)\]]*[)\]]\s*$/, '');
  s = s.replace(/\s*\(\s*\)|\s*\[\s*\]/g, '');
  // An imprint's line in the subtitle's place ("Ishmael: A Bantam/Turner Book").
  s = s.replace(/:\s+An?\s+[A-Z][\w'’&.]*(?:\/[A-Z][\w'’&.]*)+\s+Book$/, '');
  s = s.replace(/[,:]?\s+with an? (?:new )?(?:foreword|introduction|preface) by .*$/i, '');
  s = s.replace(EDITION_WORDS, '');
  // A revision note in a subtitle's place ("…: Fully Revised and Updated for 2018").
  s = s.replace(
    /[:;,]\s*(?:fully\s+)?(?:revised|updated|expanded)(?:,?\s+(?:and\s+)?(?:revised|updated|expanded))*(?:\s+for\s+\d{4})?$/i,
    '',
  );
  // The volume's place in its series in a subtitle's place ("The City of Ember: Book 1").
  s = s.replace(/:\s+(?:Book|Volume|Vol\.?)\s+\d+$/i, '');
  // A genre word in a subtitle's place ("So Much for That: A Novel"; stop 1: never a subtitle).
  s = s.replace(/:\s+An?\s+Novel(?:la)?$/i, '');
  s = s.replace(/\s+:/g, ':');
  return tidySpaces(s).replace(/^[\s,:;-]+|[\s,:;-]+$/g, '');
}

/** A subtitle in a catalogue's lower case ("…: restoring the character ethic"), not as printed. */
export function lowerCaseSubtitle(t: string): boolean {
  const m = /^.+?(?:\s*[:：]\s+|\s+[-–—]\s+)(.+)$/.exec(t);
  if (!m) return false;
  const words = m[1].split(/\s+/).filter((w) => /^[A-Za-z]{4,}/.test(w));
  return words.length >= 2 && words.filter((w) => /^[a-z]/.test(w)).length > words.length / 2;
}

/** A subtitle that only names the author ("Success Through a Positive Mental Attitude: Napoleon Hill"). */
export function noPersonSubtitle(t: string, people: readonly string[]): string {
  const m = /^(.+?):\s+(.+)$/.exec(t);
  if (!m) return t;
  const sub = m[2].trim();
  if (sub.split(/\s+/).length > 4) return t;
  const ps = people.flatMap((x) => splitPeople(x).map((p) => personName(p)));
  return ps.some((p) => samePerson(p, sub) || nameKeyEn(p) === nameKeyEn(sub)) ? m[1].trim() : t;
}

/** A file title that reads like a file name ("1954 Ray Bradbury - …", "(2019)", "…"). */
export function fileNameLike(t: string): boolean {
  return /^\d{4}\s|\(\d{4}\)|;|\.\.\./.test(t);
}

/**
 * Whether the book's own pages print a subtitle (the first 40 letters of it) right after its main
 * title, as a title page or a CIP record does: the same words elsewhere in the text are a sentence
 * of the book ("Get out of your way." closing a chapter), not its subtitle.
 */
export function subtitlePrinted(title: string, pages: readonly string[]): boolean {
  const parts = title.split(/\s*[:：]\s+|\s+[-–—]\s+/);
  if (parts.length < 2) return false;
  const squash = (x: string) => normEn(x).replace(/ /g, '');
  const main = squash(parts[0]);
  const want = squash(parts.slice(1).join(' ')).slice(0, 40);
  if (main === '' || want === '') return false;
  const text = squash(pages.join(' '));
  for (let i = text.indexOf(main); i >= 0; i = text.indexOf(main, i + 1)) {
    const at = text.indexOf(want, i + main.length);
    if (at >= 0 && at - (i + main.length) <= SUBTITLE_GAP) return true;
  }
  return false;
}

/** The letters a title page may print between a main title and its subtitle ("a novel"). */
const SUBTITLE_GAP = 30;

/**
 * The title: of the main titles the sources give, the one most sources share; of its forms, a
 * subtitle only when the book's front pages print it (the file's own form always counts), the
 * form most sources agree on, then the order the file > Amazon's page > Google > Open Library >
 * Goodreads > a search.
 */
export function decideTitle(
  heard: readonly EnHeard[],
  book: EnBookFacts,
): { title: string; from: string } | null {
  const cands: { src: EnSource | 'file'; t: string }[] = [];
  if (book.fileTitle && !fileNameLike(book.fileTitle))
    cands.push({ src: 'file', t: cleanStoreTitle(book.fileTitle) });
  for (const h of heard) {
    if (h.record.title && h.record.source !== 'jnovel' && h.record.source !== 'ranobedb')
      cands.push({
        src: h.record.source,
        t: noPersonSubtitle(cleanStoreTitle(h.record.title), [...book.people, ...h.record.authors]),
      });
  }
  const list = cands.filter((c) => c.t !== '' && !omnibusMismatch(c.t, book));
  if (!list.length) return null;
  const rank = (s: EnSource | 'file') => {
    const i = TITLE_RANK.indexOf(s);
    return i < 0 ? TITLE_RANK.length : i;
  };
  const site = (s: EnSource | 'file') => (s === 'file' ? 'file' : siteOf(s));
  const mains = new Map<string, Set<string>>();
  for (const c of list) {
    const k = mainTitleKey(c.t);
    if (!mains.has(k)) mains.set(k, new Set());
    mains.get(k)!.add(site(c.src));
  }
  const minRank = (k: string) =>
    Math.min(...list.filter((c) => mainTitleKey(c.t) === k).map((c) => rank(c.src)));
  const best = [...mains.keys()].sort(
    (a, b) => mains.get(b)!.size - mains.get(a)!.size || minRank(a) - minRank(b),
  )[0];
  // A record's subtitle in a catalogue's lower case votes for the main title, never as a form.
  const inMain = list.filter((c) => mainTitleKey(c.t) === best);
  const printedCase = inMain.filter((c) => c.src === 'file' || !lowerCaseSubtitle(c.t));
  const pool = printedCase.length ? printedCase : inMain;
  const subs = pool.filter(
    (c) => sq(c.t) !== best && (c.src === 'file' || subtitlePrinted(c.t, book.pages)),
  );
  const use = subs.length
    ? subs
    : pool.filter((c) => sq(c.t) === best).length
      ? pool.filter((c) => sq(c.t) === best)
      : pool;
  const groups = new Map<string, typeof use>();
  for (const c of use) {
    const k = sq(c.t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(c);
  }
  const g = [...groups.values()].sort((a, b) => {
    const sa = new Set(a.map((c) => site(c.src))).size;
    const sb = new Set(b.map((c) => site(c.src))).size;
    return (
      sb - sa || Math.min(...a.map((c) => rank(c.src))) - Math.min(...b.map((c) => rank(c.src)))
    );
  })[0];
  const pick = [...g].sort((a, b) => rank(a.src) - rank(b.src))[0];
  return { title: pick.t, from: pick.src };
}

/** A record's title that names a whole set when the book doesn't (or the other way): not a form of its title. */
function omnibusMismatch(t: string, book: EnBookFacts): boolean {
  const a = omnibusWords(t) !== null;
  const b = book.titles.some((x) => omnibusWords(x) !== null);
  return a !== b;
}

// ----------------------------------------------------------------------------------- publisher

/**
 * The publisher printed in the book (Q23 (a): the imprint, never its group): the file's when its
 * pages print it, else Goodreads, the file's, Open Library's edition, Google, Amazon's page.
 */
export function decidePublisher(
  heard: readonly EnHeard[],
  book: EnBookFacts,
): { publisher: string; from: string } | null {
  const text = normEn(book.pages.join(' '));
  const printed = (p: string) => {
    const k = normEn(p);
    return k.length >= 3 && text.includes(k);
  };
  const filePrinted = book.filePublishers.find(printed);
  if (filePrinted) return { publisher: tidySpaces(filePrinted), from: 'file (printed)' };
  const edition = (src: EnSource) =>
    heard.find((h) => h.record.source === src && h.record.edition && h.record.publisher.trim());
  const gr = edition('goodreads');
  if (gr) return { publisher: tidySpaces(gr.record.publisher), from: 'goodreads' };
  if (book.filePublishers[0])
    return { publisher: tidySpaces(book.filePublishers[0]), from: 'file' };
  for (const src of ['openlibrary', 'google', 'amazon-dp'] as const) {
    const h = edition(src);
    if (h) return { publisher: tidySpaces(h.record.publisher), from: src };
  }
  return null;
}

// ------------------------------------------------------------------------------------ store ids

const KINDLE = /^B0[0-9A-Z]{8}$/;

/**
 * The Kindle ASIN of the book's own edition (stop 1: the first Kindle book matching title and
 * author was often another publisher's edition). The file's own Kindle id first; else a Kindle id
 * a record of this very edition names: Amazon's Kindle page that gives one of the file's ISBNs,
 * or Goodreads' page that gives one of them and names a Kindle id. Nothing else: a Kindle book
 * found by the title (a search, a page of another edition) is never proof of the edition.
 */
export function decideAsin(
  heard: readonly EnHeard[],
  book: EnBookFacts,
): { asin: string; from: string } | null {
  if (book.fileAsin && KINDLE.test(book.fileAsin)) return { asin: book.fileAsin, from: 'file' };
  const mine = new Set(book.fileIsbns.filter((x) => x.from !== 'name').map((x) => x.isbn));
  const ofEdition = (h: EnHeard) => h.record.isbns.some((i) => mine.has(i));
  const dp = heard.find(
    (h) => h.record.source === 'amazon-dp' && KINDLE.test(h.record.asin) && ofEdition(h),
  );
  if (dp) return { asin: dp.record.asin, from: 'amazon-dp' };
  const gr = heard.find(
    (h) => h.record.source === 'goodreads' && KINDLE.test(h.record.asin) && ofEdition(h),
  );
  if (gr) return { asin: gr.record.asin, from: 'goodreads' };
  return null;
}

/** The Goodreads id: the book page that is the book (its edition's id). */
export function decideGoodreads(
  heard: readonly EnHeard[],
): { id: string; work: string | null } | null {
  const gr = heard.find((h) => h.record.source === 'goodreads' && /^\d+$/.test(h.record.goodreads));
  return gr ? { id: gr.record.goodreads, work: gr.record.work ?? null } : null;
}

// ------------------------------------------------------------------------------- the decisions

export interface EnDecisions {
  title: { title: string; from: string } | null;
  authors: { authors: string[]; from: string } | null;
  series: SeriesValue | null;
  isbn: { isbn: string; from: string } | null;
  publisher: { publisher: string; from: string } | null;
  asin: { asin: string; from: string } | null;
  goodreads: { id: string; work: string | null } | null;
}

/** Every field from the records that are the book. */
export function decideAll(
  heard: readonly EnHeard[],
  book: EnBookFacts,
  refuted: ReadonlySet<string>,
): EnDecisions {
  return {
    title: decideTitle(heard, book),
    authors: decideAuthors(heard, book),
    series: decideSeries(heard, book),
    isbn: decideIsbn(heard, book, refuted),
    publisher: decidePublisher(heard, book),
    asin: decideAsin(heard, book),
    goodreads: decideGoodreads(heard),
  };
}

/** Keeps the records that are the book (each source's first such record of each answer). */
export function rightRecords(
  answers: readonly { records: EnRecord[]; via: EnVia; key?: string }[],
  book: EnBookFacts,
): { heard: EnHeard[]; refuted: Set<string> } {
  const heard: EnHeard[] = [];
  // An ISBN is shown to be another book only when sources answered it and none of them was the
  // book: one catalogue's odd record (Open Library's Frieren) never outweighs the others'.
  const answered = new Set<string>();
  const confirmed = new Set<string>();
  for (const a of answers) {
    // A rewrite in the answer's place takes the answer away; never the next hit in its stead
    // (rules 4 only take records away: no new record, no new request).
    const first = a.records.slice(0, 5).find((r) => {
      const v = judgeEdition(r, book, a.via);
      return v.ok || v.why === 'rewrite' || v.why === 'edition';
    });
    const pick = first && judgeEdition(first, book, a.via).ok ? first : undefined;
    if (pick) heard.push({ record: pick, via: a.via, key: a.key });
    if (a.via === 'isbn' && a.key && a.records.length > 0) {
      answered.add(a.key);
      if (pick) confirmed.add(a.key);
    }
  }
  const refuted = new Set([...answered].filter((k) => !confirmed.has(k)));
  return { heard, refuted };
}

/** A number read from a series index ("3", "2.5"), else null. */
export function seriesNumber(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  return readNumber(raw);
}
