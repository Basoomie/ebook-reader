/**
 * English books part D: the English sources' answers read into records (one shape for every
 * source). Ported from part B's measured parsers (english-b/scripts/parse_sources.py, the
 * functions p_ol_isbn, p_ol_search, p_google_page, p_goodreads, p_amazon_dp, p_amazon_search),
 * with the same patterns, so the measured hit rates hold.
 *
 * Pure functions: an answer's text in, records out (best first). Nothing here fetches, and
 * nothing here is used for a Japanese library.
 */
import { XHTML_ENTITIES } from '../../en/entities';

export type EnSource =
  | 'openlibrary'
  | 'openlibrary-search'
  | 'google'
  | 'goodreads'
  | 'amazon-dp'
  | 'amazon-search'
  | 'jnovel'
  | 'ranobedb';

export interface EnRecord {
  source: EnSource;
  title: string;
  authors: string[];
  /** The record names no people (Open Library's edition without author names): never judged on people. */
  noPeople?: boolean;
  publisher: string;
  /** ISBN-13s (ISBN-10s turned into 13). */
  isbns: string[];
  /** The series as the record's own numbered list gives it ('' when none). */
  series: string;
  /** The record's place in that list ('' when none; a range "1-3" kept as written). */
  number: string;
  /** Amazon ids the record gives (space-separated when a work record lists several). */
  asin: string;
  /** Goodreads ids the record gives (space-separated when a work record lists several). */
  goodreads: string;
  /** The format the record names ("Kindle Edition", "Paperback", "ebook"…). */
  format: string;
  /** The record describes one edition (an edition page), not a work with every edition. */
  edition: boolean;
  /** Goodreads' work id (the same work's other editions share it). */
  work?: string;
  /** Open Library's author keys (/authors/OL…A), whose names come from their own records. */
  authorKeys?: string[];
  /** Open Library's work key. */
  workKey?: string;
  /**
   * Part E (the AI check's evidence): every person the record credits with the role it names
   * (Amazon's byline, Goodreads' contributors). The rules never read it.
   */
  credits?: { name: string; role: string }[];
  /** Part E: the store's own categories (Amazon's breadcrumbs, Goodreads' top genres). */
  categories?: string[];
}

// ------------------------------------------------------------------------------------ helpers

/** HTML entities to text (named, decimal and hex). */
export function unescapeHtml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    const cp = XHTML_ENTITIES[e] ?? XHTML_ENTITIES[e.toLowerCase()];
    return cp !== undefined ? String.fromCodePoint(cp) : m;
  });
}

/** Tags off, entities read, spaces collapsed (part B's clean()). */
export function cleanHtml(s: string | null | undefined): string {
  return unescapeHtml((s ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function isbn13Check(b12: string): string {
  let s = 0;
  for (let k = 0; k < 12; k++) s += (k % 2 === 0 ? 1 : 3) * Number(b12[k]);
  return String((10 - (s % 10)) % 10);
}

/** An ISBN in any form as ISBN-13, or '' (part B's to13: no check of the given digits). */
export function to13(x: string | null | undefined): string {
  const d = (x ?? '').replace(/[^0-9Xx]/g, '');
  if (d.length === 13) return d;
  if (d.length === 10) {
    const b = '978' + d.slice(0, 9);
    return b + isbn13Check(b);
  }
  return '';
}

/** The ISBN-10 of a 978 ISBN-13 (an Amazon print page's id), or ''. */
export function to10(isbn13: string): string {
  if (!/^978\d{10}$/.test(isbn13)) return '';
  const b = isbn13.slice(3, 12);
  let s = 0;
  for (let k = 0; k < 9; k++) s += (10 - k) * Number(b[k]);
  const c = (11 - (s % 11)) % 11;
  return b + (c === 10 ? 'X' : String(c));
}

/** A valid ISBN-13 or ISBN-10 (check digit right, not all zeros). */
export function isbnValid(d: string): boolean {
  if (/^0+$/.test(d)) return false;
  if (/^\d{13}$/.test(d)) {
    let s = 0;
    for (let k = 0; k < 13; k++) s += Number(d[k]) * (k % 2 === 0 ? 1 : 3);
    return s % 10 === 0;
  }
  if (/^\d{9}[\dX]$/.test(d)) {
    let s = 0;
    for (let k = 0; k < 10; k++) s += (10 - k) * (d[k] === 'X' ? 10 : Number(d[k]));
    return s % 11 === 0;
  }
  return false;
}

/** The valid ISBNs written in a text, as ISBN-13 (part B's isbns_in). */
export function isbnsIn(text: string | null | undefined): string[] {
  const out: string[] = [];
  const re = /(?<![\dX])(97[89][\d-]{10,16}|\d[\d-]{8,11}[\dX])(?![\dX])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text ?? ''))) {
    const d = m[1].replace(/-/g, '');
    if (isbnValid(d)) {
      const i = to13(d);
      if (!out.includes(i)) out.push(i);
    }
  }
  return out;
}

function rec(k: Partial<EnRecord> & { source: EnSource }): EnRecord {
  const base: EnRecord = {
    source: k.source,
    title: '',
    authors: [],
    publisher: '',
    isbns: [],
    series: '',
    number: '',
    asin: '',
    goodreads: '',
    format: '',
    edition: true,
  };
  for (const [key, v] of Object.entries(k)) {
    if (v !== undefined && v !== null) (base as unknown as Record<string, unknown>)[key] = v;
  }
  base.isbns = [...new Set(base.isbns.map((x) => to13(x)).filter((x) => x !== ''))];
  return base;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}

const obj = (x: unknown): Record<string, unknown> | null =>
  x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
const str = (x: unknown): string =>
  typeof x === 'string' ? x : typeof x === 'number' ? String(x) : '';
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.map(str).filter((s) => s !== '') : []);

// ------------------------------------------------------------------------------- Open Library

/** An Open Library edition by ISBN (openlibrary.org/isbn/<n>.json). Author names come later. */
export function parseOpenLibraryIsbn(
  body: string,
  authorNames: ReadonlyMap<string, string>,
): EnRecord[] {
  const d = obj(parseJson(body));
  if (!d || !str(d.title)) return [];
  const title = str(d.title) + (str(d.subtitle) ? `: ${str(d.subtitle)}` : '');
  const keys = (Array.isArray(d.authors) ? d.authors : [])
    .map((a) => str(obj(a)?.key))
    .filter((k) => k !== '');
  let authors = keys.map((k) => authorNames.get(k) ?? '').filter((n) => n !== '');
  if (authors.length === 0 && str(d.by_statement)) authors = [str(d.by_statement)];
  const ids = obj(d.identifiers) ?? {};
  const ser = strs(d.series)[0] ?? '';
  const m = /^(.+?)[;,]?\s*(?:#|no\.?|vol\.?|book)\s*(\d+)/i.exec(ser);
  const work = (Array.isArray(d.works) ? d.works : []).map((w) => str(obj(w)?.key))[0] ?? '';
  return [
    rec({
      source: 'openlibrary',
      title,
      authors,
      noPeople: authors.length === 0,
      publisher: strs(d.publishers)[0] ?? '',
      isbns: [...strs(d.isbn_13), ...strs(d.isbn_10)],
      series: m ? m[1] : ser,
      number: m ? m[2] : '',
      goodreads: strs(ids.goodreads)[0] ?? '',
      asin: strs(ids.amazon)[0] ?? '',
      format: str(d.physical_format),
      authorKeys: keys,
      workKey: work || undefined,
    }),
  ];
}

/** The author keys of an Open Library edition (to ask their names). */
export function openLibraryAuthorKeys(body: string): string[] {
  const d = obj(parseJson(body));
  if (!d) return [];
  return (Array.isArray(d.authors) ? d.authors : [])
    .map((a) => str(obj(a)?.key))
    .filter((k) => /^\/authors\/OL\d+A$/.test(k));
}

/** The Goodreads ids an Open Library edition names. */
export function openLibraryGoodreads(body: string): string[] {
  const d = obj(parseJson(body));
  return strs(obj(d?.identifiers)?.goodreads)
    .map((g) => g.replace(/\D/g, ''))
    .filter((g) => g);
}

/** An Open Library author record's name. */
export function parseOpenLibraryAuthor(body: string): { key: string; name: string } | null {
  const d = obj(parseJson(body));
  if (!d || !str(d.key) || !str(d.name)) return null;
  return { key: str(d.key), name: str(d.name) };
}

/** Open Library's search (search.json): works, every edition's ISBNs and publishers together. */
export function parseOpenLibrarySearch(body: string): EnRecord[] {
  const d = obj(parseJson(body));
  const docs = Array.isArray(d?.docs) ? (d!.docs as unknown[]) : [];
  return docs.slice(0, 5).map((x) => {
    const o = obj(x) ?? {};
    return rec({
      source: 'openlibrary-search',
      title: str(o.title) + (str(o.subtitle) ? `: ${str(o.subtitle)}` : ''),
      authors: strs(o.author_name),
      publisher: strs(o.publisher).slice(0, 40).join('; '),
      isbns: strs(o.isbn),
      goodreads: strs(o.id_goodreads).join(' '),
      asin: strs(o.id_amazon).join(' '),
      edition: false,
      workKey: str(o.key) || undefined,
    });
  });
}

// ------------------------------------------------------------------------------- Google Books

/** "Volume 3 of Sports for the soul": Google's own series line after a title. */
const GOOGLE_VOLUME = /\s*\bVolume (\d+(?:\.\d+)?) of (.+?)\s*$/;

/** A title's own series and number ("Title (Series Book 2)", "Series, Vol. 3"), part B's title_series. */
export function titleSeries(t: string): { series: string; number: string } | null {
  const m =
    /\(([^()]+?),?\s*(?:Book|#|Vol\.?|Volume|Part)\s*(\d+(?:\.\d+)?)[^()]*\)/i.exec(t) ??
    /^(.+?)(?:,|:)?\s*(?:Vol\.?|Volume|Book)\s*(\d+(?:\.\d+)?)\b/i.exec(t);
  if (m) return { series: m[1].replace(/^[\s:-]+|[\s:-]+$/g, ''), number: m[2] };
  const w = /^(.+?)\s+(?:Omnibus|Trilogy|Box(?:ed)? Set|Complete Series)\b/i.exec(t);
  if (w) return { series: w[1].replace(/^[\s:-]+|[\s:-]+$/g, ''), number: '' };
  return null;
}

/** A Google Books page (books.google.com/books?vid=ISBN…): its "Bibliographic information" table. */
export function parseGooglePage(body: string): EnRecord[] {
  const i = body.indexOf('>Bibliographic information<');
  if (i < 0) return [];
  const seg = cleanHtml(
    body
      .slice(i, i + 8000)
      .replace(/<\/td>/g, ' |td| ')
      .replace(/<\/tr>/g, ' |tr| '),
  );
  const f: Record<string, string> = {};
  const after = seg.split('Bibliographic information').slice(1).join('Bibliographic information');
  const re = /\|tr\|\s*([A-Za-z ]+?)\s*\|td\|\s*(.*?)\s*\|td\|/g;
  let m: RegExpExecArray | null;
  const text = '|tr| ' + after;
  while ((m = re.exec(text))) f[m[1].trim()] = m[2].trim();
  if (!('Title' in f)) {
    const p = /Title (.*?) Authors? (.*?)(?: Edition (.*?))? Publisher (.*?) ISBN ([0-9X, ]+)/.exec(
      seg,
    );
    if (!p) return [];
    f.Title = p[1];
    f.Author = p[2];
    f.Publisher = p[4];
    f.ISBN = p[5];
  }
  const au = f.Author ?? f.Authors ?? '';
  const pub = (f.Publisher ?? '').replace(/,\s*\d{4}\s*$/, '');
  let t = f.Title ?? '';
  let series = '';
  let number = '';
  const gv = GOOGLE_VOLUME.exec(t);
  if (gv) {
    t = t.slice(0, gv.index).trim();
    series = gv[2];
    number = gv[1];
  } else {
    const ts = titleSeries(t);
    if (ts) ({ series, number } = ts);
  }
  const last = au.split(',').pop() ?? '';
  const authors =
    au.includes(',') && last.trim().split(/\s+/).length > 1
      ? au
          .split(',')
          .map((a) => a.trim())
          .filter((a) => a !== '')
      : [au];
  return [
    rec({
      source: 'google',
      title: t,
      authors: authors.filter((a) => a !== ''),
      publisher: pub,
      isbns: (f.ISBN ?? '').match(/[0-9X]{10,13}/g) ?? [],
      series,
      number,
    }),
  ];
}

// --------------------------------------------------------------------------------- Goodreads

/** A Goodreads book page: its __NEXT_DATA__ (apolloState) Book record. */
export function parseGoodreads(body: string): EnRecord[] {
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(body);
  if (!m) return [];
  let ap: Record<string, unknown>;
  try {
    const nd = obj(JSON.parse(m[1]));
    ap = obj(obj(obj(nd?.props)?.pageProps)?.apolloState) ?? {};
  } catch {
    return [];
  }
  const ref = (x: unknown): Record<string, unknown> | null => {
    const r = str(obj(x)?.__ref);
    return r ? obj(ap[r]) : null;
  };
  for (const [k, v0] of Object.entries(ap)) {
    const v = obj(v0);
    if (!k.startsWith('Book:') || !v || !obj(v.details) || !str(v.title)) continue;
    const name = (edge: unknown) => str(ref(obj(edge)?.node)?.name);
    const authors = [name(v.primaryContributorEdge)];
    const credits: { name: string; role: string }[] = [];
    if (name(v.primaryContributorEdge))
      credits.push({
        name: name(v.primaryContributorEdge),
        role: str(obj(v.primaryContributorEdge)?.role) || 'Author',
      });
    for (const e of Array.isArray(v.secondaryContributorEdges) ? v.secondaryContributorEdges : []) {
      if (str(obj(e)?.role).toLowerCase() === 'author') authors.push(name(e));
      if (name(e)) credits.push({ name: name(e), role: str(obj(e)?.role) });
    }
    const categories = (Array.isArray(v.bookGenres) ? v.bookGenres : [])
      .map((g) => str(obj(obj(g)?.genre)?.name))
      .filter((g) => g !== '')
      .slice(0, 8);
    let series = '';
    let number = '';
    for (const s of Array.isArray(v.bookSeries) ? v.bookSeries : []) {
      series = str(ref(obj(s)?.series)?.title);
      number = str(obj(s)?.userPosition);
      break;
    }
    const d = obj(v.details)!;
    const work = str(ref(v.work)?.legacyId);
    return [
      rec({
        source: 'goodreads',
        title: str(v.titleComplete) || str(v.title),
        authors: authors.filter((a) => a !== ''),
        publisher: str(d.publisher),
        isbns: [str(d.isbn13), str(d.isbn)],
        series,
        number,
        asin: str(d.asin),
        goodreads: str(v.legacyId),
        format: str(d.format),
        work: work || undefined,
        credits: credits.length ? credits : undefined,
        categories: categories.length ? categories : undefined,
      }),
    ];
  }
  return [];
}

/** The Goodreads book id a /book/show/ URL names (a redirect's final address). */
export function goodreadsIdFromUrl(url: string): string {
  return /\/book\/show\/(\d+)/.exec(url)?.[1] ?? '';
}

// ------------------------------------------------------------------------------------- Amazon

function amazonBullets(body: string): Record<string, string> {
  const f: Record<string, string> = {};
  const re =
    /<span class="a-text-bold">\s*([^<]*?)\s*(?:&rlm;)?\s*:?\s*(?:&lrm;)?\s*<\/span>\s*<span[^>]*>([^<]*)<\/span>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const k = unescapeHtml(m[1])
      .replace(/[^A-Za-z0-9 ]/g, '')
      .trim();
    if (!(k in f)) f[k] = cleanHtml(m[2]);
  }
  return f;
}

/** An Amazon US product page (www.amazon.com/dp/<asin>). */
export function parseAmazonDp(body: string): EnRecord[] {
  const t = /id="productTitle"[^>]*>([\s\S]*?)<\/span>/.exec(body);
  if (!t) return [];
  const title = cleanHtml(t[1]);
  const b = /id="bylineInfo"[\s\S]*?<\/div>/.exec(body);
  const by = b ? b[0] : '';
  const authors: string[] = [];
  const credits: { name: string; role: string }[] = [];
  const re = /<a[^>]*>([^<]+)<\/a>\s*(?:<[^>]+>\s*)*\(?\s*<span[^>]*>\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(by))) {
    if (m[2].toLowerCase().includes('author')) authors.push(cleanHtml(m[1]));
    credits.push({ name: cleanHtml(m[1]), role: cleanHtml(m[2]) });
  }
  if (authors.length === 0) {
    const re2 = /<a[^>]*class="a-link-normal"[^>]*>([^<]+)<\/a>/g;
    while ((m = re2.exec(by)) && authors.length < 3) authors.push(cleanHtml(m[1]));
  }
  const fmt = /Format:\s*(?:<[^>]+>\s*)*([^<]+)/.exec(by);
  const f = amazonBullets(body);
  const s =
    /book_details-series"[\s\S]*?Book (\d+(?:\.\d+)?) of \d+[\s\S]*?<span[^>]*>\s*([^<]{2,200}?)\s*<\/span>\s*<\/a>/.exec(
      body,
    ) ??
    /book_details-series"[\s\S]*?Book (\d+(?:\.\d+)?) of \d+(?:\s*<[^>]+>\s*)+([^<]{2,200})</.exec(
      body,
    );
  const po = s ? null : /Part of:?\s*(?:<[^>]+>\s*)*([^<(]{2,200}?)\s*\(\d+ books?\)/.exec(body);
  const asin = f.ASIN || /name="ASIN" value="([A-Z0-9]{10})"/.exec(body)?.[1] || '';
  const crumbs = /id="wayfinding-breadcrumbs_feature_div"[\s\S]*?<\/ul>/.exec(body);
  const categories = crumbs
    ? [...crumbs[0].matchAll(/<a[^>]*>([\s\S]*?)<\/a>/g)]
        .map((x) => cleanHtml(x[1]))
        .filter((x) => x)
    : [];
  const pub = (f.Publisher ?? '').replace(/;.*$/, '').replace(/\s*\([^)]*\)\s*$/, '');
  return [
    rec({
      source: 'amazon-dp',
      title,
      authors,
      publisher: pub,
      isbns: [f.ISBN13 ?? '', f.ISBN10 ?? ''],
      // An unnumbered "Part of" list is kept apart (number ''): the series rule reads numbered lists only.
      series: s ? cleanHtml(s[2]) : po ? cleanHtml(po[1]) : '',
      number: s ? s[1] : '',
      asin,
      format: fmt ? cleanHtml(fmt[1]) : '',
      credits: credits.length ? credits : undefined,
      categories: categories.length ? categories : undefined,
    }),
  ];
}

/** An Amazon US search (www.amazon.com/s?k=…): its first five results. */
export function parseAmazonSearch(body: string): EnRecord[] {
  const out: EnRecord[] = [];
  const parts = body.split('data-component-type="s-search-result"').slice(1, 6);
  for (const seg of parts) {
    const asin = /\/dp\/([A-Z0-9]{10})/.exec(seg)?.[1] ?? '';
    const t = /<h2[^>]*aria-label="([^"]*)"/.exec(seg) ?? /<h2[^>]*>([\s\S]*?)<\/h2>/.exec(seg);
    const by =
      /<span class="a-size-base">by\s*<\/span>([\s\S]*?)(?:<span class="a-letter-space">|<\/div>)/.exec(
        seg,
      );
    let authors: string[] = [];
    if (by) {
      const re = />([^<>|]{2,80})</g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(by[1]))) authors.push(cleanHtml(m[1]));
      authors = authors.filter(
        (a) => a !== '' && ![',', 'and', '|', 'et al.'].includes(a) && !/^(and|,|\d)/.test(a),
      );
    }
    let series = '';
    let number = '';
    const ser = /Book (\d+(?:\.\d+)?) of \d+\s*:\s*(?:<[^>]+>\s*)*([^<]+)</.exec(seg);
    if (ser) {
      series = cleanHtml(ser[2]);
      number = ser[1];
    } else {
      const po = /Part of:?\s*(?:<[^>]+>\s*)*([^<(]{2,200}?)\s*\(\d+ books?\)/.exec(seg);
      if (po) series = cleanHtml(po[1]);
    }
    out.push(
      rec({
        source: 'amazon-search',
        title: t ? cleanHtml(t[1]) : '',
        authors: authors.slice(0, 4),
        asin,
        series,
        number,
        edition: false,
      }),
    );
  }
  return out;
}

// ------------------------------------------------------------------------ the light novels' sites

export interface JnovelSeries {
  slug: string;
  title: string;
}

/** A page of J-Novel Club's catalog (labs.j-novel.club/app/v2/series?format=json&limit=500&skip=N). */
export function parseJnovelCatalog(body: string): { series: JnovelSeries[]; full: boolean } {
  const d = obj(parseJson(body));
  const list = Array.isArray(d?.series) ? (d!.series as unknown[]) : [];
  const series = list
    .map((s) => ({ slug: str(obj(s)?.slug), title: str(obj(s)?.title) }))
    .filter((s) => s.slug !== '' && s.title !== '');
  return { series, full: list.length >= 500 };
}

/** A J-Novel Club series' volumes (…/series/<slug>/volumes?format=json): one record per volume. */
export function parseJnovelVolumes(body: string, seriesTitle: string): EnRecord[] {
  const d = obj(parseJson(body));
  const list = Array.isArray(d?.volumes) ? (d!.volumes as unknown[]) : [];
  return list.map((v) => {
    const o = obj(v) ?? {};
    const creators = Array.isArray(o.creators) ? o.creators : [];
    const authors = creators
      .filter((c) => str(obj(c)?.role).toUpperCase() === 'AUTHOR')
      .map((c) => str(obj(c)?.name))
      .filter((n) => n !== '');
    return rec({
      source: 'jnovel',
      title: str(o.title),
      authors,
      noPeople: authors.length === 0,
      publisher: 'J-Novel Club',
      series: seriesTitle,
      number: str(o.number),
    });
  });
}

/** RanobeDB's book search (ranobedb.org/api/v0/books?q=…): English titles only. */
export function parseRanobedbBooks(body: string): EnRecord[] {
  const d = obj(parseJson(body));
  const list = Array.isArray(d?.books) ? (d!.books as unknown[]) : [];
  return list.slice(0, 5).flatMap((x) => {
    const o = obj(x) ?? {};
    if (str(o.lang) !== 'en' || !str(o.title)) return [];
    return [rec({ source: 'ranobedb', title: str(o.title), noPeople: true, edition: false })];
  });
}
