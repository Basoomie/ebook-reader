/**
 * English books part D: which records are the book, and one rule per field (english-library-
 * b-stop2.md 4.2c, the user's answers Q7, Q10, Q22, Q23).
 *
 * Part B chose the right book against the label; here it is chosen against the book's own facts
 * (its titles, its people, the number it prints), as production must. Each field's rule is part
 * B's measured one:
 *  - series: numbered store lists only, Amazon > Goodreads > Google > the file, with R1-R5;
 *  - ISBN: Goodreads > the file > Google > Open Library (edition records only);
 *  - authors: a person stays when two sources credit them and one of them names roles;
 *  - title: the main title most sources share; a subtitle only when the book's pages print it;
 *  - publisher: the printed imprint (Q23); it is below its bar, so its values go to review;
 *  - the Kindle ASIN and the Goodreads id of the right-book records.
 *
 * Pure functions. Nothing here is used for a Japanese library.
 */
import { normEn, nameKeyEn, titleKeyEn, tidySpaces } from '../../en/text';
import { personName, splitPeople, samePerson } from '../../en/names';
import { omnibusWords, readNumber, seriesInTitle } from '../../en/title-rules';
import type { EnRecord, EnSource } from './parse';

/** EN_STAGE4_RULES_VERSION: a change that can change a decision (the pass decides again). */
export const EN_STAGE4_RULES_VERSION = 1;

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
    String.raw`|\billustrated\b|\bwith study guide\b`,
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

/** A number a title prints ("Vol. 3", "Book 2", "#4"), part B's printed_number. */
export function printedNumberOf(t: string | null | undefined): number | null {
  const m = /(?:\b(?:vol(?:ume)?|book|part|no)\.?\s*|#)(\d+(?:\.\d+)?)\b/i.exec(t ?? '');
  if (m) return Number(m[1]);
  const s = seriesInTitle(t ?? '');
  return s?.number ?? null;
}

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

function surnameKey(n: string): string {
  const t = normEn(n)
    .split(' ')
    .filter((w) => w !== '');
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
      why: 'title' | 'companion' | 'summary' | 'original language' | 'volume' | 'people';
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
  if (best !== 'same' && COMPANION.test(t) && !book.titles.some((bt) => COMPANION.test(bt)))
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
  type Cand = { from: string; name: string; number: string };
  const cands: Cand[] = [];
  const bySource = [...heard]
    .filter((h) =>
      ['amazon-dp', 'amazon-search', 'goodreads', 'google', 'jnovel'].includes(h.record.source),
    )
    .sort((a, b) => SOURCE_ORDER[a.record.source] - SOURCE_ORDER[b.record.source]);
  for (const h of bySource) {
    const r = h.record;
    if (!r.series.trim() || !r.number.trim()) continue; // numbered lists only
    cands.push({ from: r.source, name: r.series, number: r.number });
  }
  const fs = book.fileSeries;
  if (fs) {
    // The file's own series field counts only with a number other than calibre's default 1.0;
    // a series its title prints always (an omnibus' series has none).
    if (fs.from === 'title' || (fs.number !== null && fs.number !== 1))
      cands.push({
        from: 'file',
        name: fs.name,
        number: fs.number === null ? '' : String(fs.number),
      });
  }
  // Light novels' sites after the file (they fill only what nothing else gives).
  cands.sort((a, b) => SOURCE_ORDER[a.from] - SOURCE_ORDER[b.from]);
  let list = cands
    .map((c) => ({ ...c, name: cleanSeriesName(c.name) }))
    .filter((c) => c.name !== '');
  // R1: a range ("1-3") is the series' omnibus: the series with no number.
  list = list.map((c) => (/\d\s*[-–]\s*\d/.test(c.number) ? { ...c, number: '' } : c));
  // R4: never a series name in another script.
  list = list.filter((c) => !/[぀-鿿가-힯Ѐ-ӿ]/.test(c.name));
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
  const c = list[0];
  if (!c) return null;
  const n = c.number.trim() === '' ? null : Number(c.number);
  return { name: c.name, number: n !== null && Number.isFinite(n) ? n : null, from: c.from };
}

// ---------------------------------------------------------------------------------------- ISBN

/**
 * The ISBN: Goodreads > the file > Google > Open Library, from edition records that are the book.
 * The file's ISBN only when no record asked with it came back as another book (part B: the file's
 * wrong ISBNs were nearly every wrong record by ISBN).
 */
export function decideIsbn(
  heard: readonly EnHeard[],
  book: EnBookFacts,
  refuted: ReadonlySet<string>,
): { isbn: string; from: string } | null {
  const first = (src: EnSource) =>
    heard.find((h) => h.record.source === src && h.record.edition && h.record.isbns.length > 0);
  const gr = first('goodreads');
  if (gr) return { isbn: gr.record.isbns[0], from: 'goodreads' };
  const f = book.fileIsbns.find((x) => x.from !== 'name' && !refuted.has(x.isbn));
  if (f) return { isbn: f.isbn, from: 'file' };
  for (const src of ['google', 'openlibrary'] as const) {
    const h = first(src);
    if (h) return { isbn: h.record.isbns[0], from: src };
  }
  return null;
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
  const people = (vals: readonly string[]) => {
    const out: string[] = [];
    for (const v of vals)
      for (const p of splitPeople(v)) {
        const n = personName(p);
        if (n && !/\.(?:com|net|org)\b/i.test(p) && !out.some((x) => nameKeyEn(x) === nameKeyEn(n)))
          out.push(n);
      }
    return out;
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
  let keep = srcs.flatMap((s) => s.people).filter((p) => (count.get(personKey(p)) ?? 0) >= 2);
  const roled = new Set(srcs.filter((s) => s.roles).flatMap((s) => s.people.map(personKey)));
  if (roled.size) keep = keep.filter((p) => roled.has(personKey(p)));
  const out: string[] = [];
  for (const p of keep) if (!out.some((x) => personKey(x) === personKey(p))) out.push(p);
  if (out.length) return { authors: out, from: 'agreed' };
  return { authors: srcs[0].people, from: srcs[0].site };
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
  let s = t ?? '';
  for (let k = 0; k < 3; k++) s = s.replace(/\s*[([][^)\]]*[)\]]\s*$/, '');
  s = s.replace(/[,:]?\s+with an? (?:new )?(?:foreword|introduction|preface) by .*$/i, '');
  s = s.replace(EDITION_WORDS, '');
  s = s.replace(/\s+:/g, ':');
  return tidySpaces(s).replace(/^[\s,:;-]+|[\s,:;-]+$/g, '');
}

/** A file title that reads like a file name ("1954 Ray Bradbury - …", "(2019)", "…"). */
function fileNameLike(t: string): boolean {
  return /^\d{4}\s|\(\d{4}\)|;|\.\.\./.test(t);
}

/** Whether the book's own pages print a subtitle (the first 40 letters of it). */
export function subtitlePrinted(title: string, pages: readonly string[]): boolean {
  const parts = title.split(/\s*[:：]\s+|\s+[-–—]\s+/);
  if (parts.length < 2) return false;
  const sub = parts.slice(1).join(' ');
  const text = normEn(pages.join(' ')).replace(/ /g, '');
  const want = normEn(sub).replace(/ /g, '').slice(0, 40);
  return want !== '' && text.includes(want);
}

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
      cands.push({ src: h.record.source, t: cleanStoreTitle(h.record.title) });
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
  const pool = list.filter((c) => mainTitleKey(c.t) === best);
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
 * The Kindle ASIN: Amazon's page that is the book and a Kindle edition, else the file's own
 * Kindle id, else the Kindle search's result that is the book, else Goodreads' (a Kindle
 * edition's page names it).
 */
export function decideAsin(
  heard: readonly EnHeard[],
  book: EnBookFacts,
): { asin: string; from: string } | null {
  const dp = heard.find((h) => h.record.source === 'amazon-dp' && KINDLE.test(h.record.asin));
  if (dp) return { asin: dp.record.asin, from: 'amazon-dp' };
  if (book.fileAsin && KINDLE.test(book.fileAsin)) return { asin: book.fileAsin, from: 'file' };
  const s = heard.find((h) => h.record.source === 'amazon-search' && KINDLE.test(h.record.asin));
  if (s) return { asin: s.record.asin, from: 'amazon-search' };
  const gr = heard.find((h) => h.record.source === 'goodreads' && KINDLE.test(h.record.asin));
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
  const refuted = new Set<string>();
  for (const a of answers) {
    const pick = a.records.slice(0, 5).find((r) => judgeRecord(r, book, a.via).ok);
    if (pick) heard.push({ record: pick, via: a.via, key: a.key });
    else if (a.via === 'isbn' && a.key && a.records.length > 0) refuted.add(a.key);
  }
  return { heard, refuted };
}

/** A number read from a series index ("3", "2.5"), else null. */
export function seriesNumber(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  return readNumber(raw);
}
