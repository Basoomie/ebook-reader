/**
 * Converted EPUBs follow Calibre (cleanup.db 64): the pure part. A converted book's EPUB (manga
 * part C's import, the formats pass's conversions without source metadata) carries calibre's
 * placeholders until `calibredb embed_metadata --only-formats EPUB` writes Calibre's values into
 * it, and falls behind again when Calibre's values change later. These rules say which of the
 * values the reader shows differ: the EPUB's own (its OPF, read once per book) against
 * Calibre's, and later Calibre's now against Calibre's at the last embed.
 *
 * Proved on calibre 9.18 (2026-12-04, `.tmp-e2e/embph/probe`): embed_metadata writes the title,
 * authors (role aut, with file-as), series and series_index as `calibre:series` metas, the
 * language as ISO 639-1 where there is one ("jpn" → "ja"; none → "und"), and Calibre's cover
 * over the OPF's raster cover (calibre's generated `cover_image.jpg`, used only by its own title
 * page) or as a new `cover.jpg` used by no page (part C's conversions have no cover image); no
 * page image and no text changes (the reader's count and sections are the same); last_modified
 * is not moved and Calibre's stored size follows the file.
 */

/** Calibre's values the reader shows from an EPUB (from the reader's snapshot and index). */
export interface CalibreValues {
  title: string;
  authors: string[];
  series: string | null;
  seriesIndex: number | null;
  /** Calibre's language codes (ISO 639-2, as metadata.db holds them), in order. */
  languages: string[];
  /** The cover's signature from the reader's index ('none' without a cover; null not known yet). */
  cover: string | null;
}

/** The same values as an EPUB's own OPF states them. */
export interface FileValues {
  title: string | null;
  authors: string[];
  series: string | null;
  seriesIndex: number | null;
  languages: string[];
}

export type FollowField = 'title' | 'authors' | 'series' | 'languages' | 'cover';

/**
 * calibre's ISO 639-2 → 639-1 for the languages of these libraries (calibre writes the two-letter
 * code where there is one; both bibliographic and terminological forms).
 */
const ISO1: Record<string, string> = {
  jpn: 'ja',
  eng: 'en',
  zho: 'zh',
  chi: 'zh',
  kor: 'ko',
  fra: 'fr',
  fre: 'fr',
  deu: 'de',
  ger: 'de',
  spa: 'es',
  ita: 'it',
  rus: 'ru',
  por: 'pt',
  nld: 'nl',
  dut: 'nl',
  pol: 'pl',
  swe: 'sv',
  vie: 'vi',
  tha: 'th',
  ind: 'id',
  ara: 'ar',
};

/** A language code as compared: lower case, two letters where calibre writes two; und is none. */
export function langKey(code: string): string | null {
  const c = code.trim().toLowerCase().split(/[-_]/)[0];
  if (!c || c === 'und' || c === 'mul' || c === 'zxx') return null;
  return ISO1[c] ?? c;
}

function langKeys(codes: readonly string[]): string[] {
  return codes.map(langKey).filter((c): c is string => c !== null);
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/** XML text as written: entities and character references read, outer spaces trimmed. */
export function xmlText(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, t: string) => t)
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const n =
          e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .trim();
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? xmlText(m[2] ?? m[3] ?? '') : null;
}

/** The values an OPF states (calibre's own forms; EPUB 3 refines are not used by calibre 9.18). */
export function parseOpf(xml: string): FileValues {
  const meta = /<(?:\w+:)?metadata\b[\s\S]*?<\/(?:\w+:)?metadata>/i.exec(xml)?.[0] ?? xml;
  const elements = (name: string) =>
    [...meta.matchAll(new RegExp(`<dc:${name}\\b([^>]*)>([\\s\\S]*?)</dc:${name}>`, 'gi'))].map(
      (m) => ({ attrs: m[1], text: xmlText(m[2].replace(/<[^>]+>/g, '')) }),
    );
  const title = elements('title')[0]?.text ?? null;
  const authors = elements('creator')
    .filter((c) => {
      const role = attr(c.attrs, 'opf:role') ?? attr(c.attrs, 'role');
      return role === null || role === 'aut';
    })
    .map((c) => c.text)
    .filter(Boolean);
  const metas = [...meta.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  const named = (n: string) => {
    const t = metas.find((m) => attr(m, 'name') === n);
    return t ? attr(t, 'content') : null;
  };
  const series = named('calibre:series') || null;
  const idx = named('calibre:series_index');
  const seriesIndex = series && idx !== null && idx !== '' ? Number(idx) : null;
  return {
    title,
    authors,
    series,
    seriesIndex: seriesIndex !== null && Number.isFinite(seriesIndex) ? seriesIndex : null,
    languages: elements('language').map((l) => l.text),
  };
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The fields whose EPUB value differs from Calibre's (the first look at a book). The cover is not
 * in an OPF: the caller compares Calibre's cover file with the EPUB's time (`coverNewer`).
 */
/** calibre's own name for a book without one: no person. */
const NO_PERSON = new Set(['unknown', '不明']);
const personKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s・·･]/g, '');

/**
 * The people the EPUB credits that Calibre's authors no longer name (calibre's "Unknown" is
 * nobody; spellings that differ only by width, case, spaces or ・ are one person). Embedding
 * Calibre's authors would take them out of the file.
 */
export function peopleDropped(
  fileAuthors: readonly string[],
  calibreAuthors: readonly string[],
): string[] {
  const cal = new Set(calibreAuthors.map(personKey));
  return fileAuthors.filter((a) => {
    const k = personKey(a);
    return k !== '' && !NO_PERSON.has(k) && !cal.has(k);
  });
}

export function fileDiffers(cal: CalibreValues, file: FileValues): FollowField[] {
  const out: FollowField[] = [];
  if ((file.title ?? '') !== cal.title) out.push('title');
  if (!sameList(file.authors, cal.authors)) out.push('authors');
  const calSeries = cal.series ?? null;
  if (
    (file.series ?? null) !== calSeries ||
    (calSeries !== null && (file.seriesIndex ?? null) !== (cal.seriesIndex ?? null))
  )
    out.push('series');
  if (!sameList(langKeys(file.languages), langKeys(cal.languages))) out.push('languages');
  return out;
}

/**
 * The fields Calibre changed since the values last written into the EPUB (or found in it). A
 * cover counts only when both signatures are known (the reader's index fills a signature it
 * never read later; that is no change).
 */
export function calibreChanged(before: CalibreValues, now: CalibreValues): FollowField[] {
  const out: FollowField[] = [];
  if (before.title !== now.title) out.push('title');
  if (!sameList(before.authors, now.authors)) out.push('authors');
  if (
    (before.series ?? null) !== (now.series ?? null) ||
    (before.seriesIndex ?? null) !== (now.seriesIndex ?? null)
  )
    out.push('series');
  if (!sameList(langKeys(before.languages), langKeys(now.languages))) out.push('languages');
  if (before.cover !== null && now.cover !== null && before.cover !== now.cover) out.push('cover');
  return out;
}
