/**
 * Audiobook and subtitle matching (WP15a, decisions: "Audio" and "Phase 5
 * decisions"). Pure: no database, no files. Title-based, because the Japanese
 * audiobooks have no author folders: both sides are normalized (full/half width,
 * brackets, spacing; `_ (出版社)`, `[N巻]`, `Vol N - `, ASINs stripped) and
 * compared with the Calibre title plus the series number.
 *
 * The result is only a ranked list of suggestions for the confirmation picker.
 * Nothing here ever links a book (decided: never auto-link).
 */
import { looseTitleKey, titleKey } from '../migration/fingerprint';

/**
 * Audio files the scanner indexes. `.mp4` since English part H1 (the user's "Yes, all libraries"):
 * an MP4 with a video track beside its audio (english-library's Tufti the Priestess) plays as audio
 * in the reader, and a merge keeps only its audio. No Japanese folder held one then (0 files).
 */
export const AUDIO_EXTENSIONS = ['.m4b', '.m4a', '.mp3', '.mp4'];
export const SUBTITLE_EXTENSIONS = ['.srt', '.vtt', '.ass'];
export const ARCHIVE_EXTENSIONS = ['.zip', '.rar', '.7z'];

/** Folders the scanner never enters (decided: `_Archives/` holds zip files). */
export function isSkippedFolder(name: string): boolean {
  return name.startsWith('.') || name === '_Archives' || name === '@eaDir' || name === '#recycle';
}

/** U+A789, used in place of ":" in file and folder names (":" isn't allowed there). */
const MODIFIER_COLON = String.fromCharCode(0xa789);

/**
 * A folder or file name without the decorations the audiobook tools add:
 * `Vol 1 - `, `Bonus 2 - `, `_ (出版社)`, `[B0XXXXXXXX]` ASINs, a leading `[01]`
 * track number, `[3巻]` volume tags and a leading `05 - ` chapter number.
 * `Special N - ` (short-story extras) loses its prefix like `Bonus`. The colon
 * substitute some tools put in folder names (U+A789 `꞉`) becomes a colon.
 *
 * WP21e-2, the new library's names (cleanup stage 6): the collision suffixes at the end,
 * ` {first narrator}` and the copy number ` (2)`, ` (3)` (in that order when both), are
 * dropped. The full-width forms stage 6 writes for `\ / : * ? " < > |` (`＼／：＊？＂＜＞｜`)
 * and a leading or trailing dot (`．`) need nothing here: NFKC folds them back to ASCII.
 */
export function stripAudioName(name: string): string {
  let s = name.split(MODIFIER_COLON).join(':').normalize('NFKC');
  s = s.replace(/\s\(\d{1,3}\)\s*$/, '');
  s = s.replace(/\s\{[^{}]*\}\s*$/, '');
  s = s.replace(
    /^\s*(?:vol(?:ume)?\.?\s*\d+(?:\.\d+)?|bonus(?:\s*\d+)?|special(?:\s*\d+)?)\s*-\s*/i,
    '',
  );
  s = s.replace(/_\s*\([^()]*\)\s*$/, '');
  s = s.replace(/_\s*$/, '');
  s = s.replace(/\[B0[A-Z0-9]{8}\]/gi, '');
  s = s.replace(/^\s*\[\d{1,3}\]\s*/, '');
  s = s.replace(/\[[^\]]*巻\]/g, '');
  s = s.replace(/^\s*\d{1,3}\s+-\s+/, '');
  return s.replace(/\s+/g, ' ').trim();
}

/** A file name without its extension. */
export function baseName(file: string): string {
  const dot = file.lastIndexOf('.');
  return dot > 0 ? file.slice(0, dot) : file;
}

/**
 * The volume number in a name, or null. Tried in order: `Vol N`, `[N巻]`,
 * `第N巻`, `N巻`, `[上巻]`/`[中巻]`, then the last 1-3 digit number of the
 * stripped name (e.g. `スパイ教室01 《花園》…`, `…生きる12_ (KADOKAWA)`).
 * `下` is not a number: it is volume 2 of two or 3 of three.
 */
export function extractVolume(name: string): number | null {
  const s = name.normalize('NFKC');
  const patterns = [
    /^\s*vol(?:ume)?\.?\s*(\d+(?:\.\d+)?)/i,
    /\[(?:[^\]\d]*?)(\d+(?:\.\d+)?)巻\]/,
    /第\s*(\d+(?:\.\d+)?)\s*巻/,
    /(\d+(?:\.\d+)?)\s*巻/,
  ];
  for (const re of patterns) {
    const m = re.exec(s);
    if (m) return Number(m[1]);
  }
  if (/\[上巻\]|\s上巻?(?:\s|$)/.test(s)) return 1;
  if (/\[中巻\]|\s中巻?(?:\s|$)/.test(s)) return 2;
  const stripped = stripAudioName(s);
  const numbers = [...stripped.matchAll(/(?:^|[^\d.])(\d{1,3})(?=$|[^\d])/g)];
  if (numbers.length > 0) return Number(numbers[numbers.length - 1][1]);
  return null;
}

/**
 * ABS metadata.json `series`: `["Name #2"]` or `[{ name, sequence }]`. With several
 * series, the first one with a number (the one a new-library folder is named after, WP21e-2;
 * ABS may reorder the list when it rewrites the file), else the first.
 */
export function parseAbsSeries(value: unknown): { name: string; sequence: string | null } | null {
  if (Array.isArray(value) && value.length > 1) {
    const all = value.map((v) => parseAbsSeries([v]));
    return (
      all.find((p) => p !== null && p.sequence !== null) ?? all.find((p) => p !== null) ?? null
    );
  }
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first === 'string') {
    const m = /^(.*?)\s*#\s*([\d.]+)\s*$/.exec(first.trim());
    return m ? { name: m[1].trim(), sequence: m[2] } : { name: first.trim(), sequence: null };
  }
  if (first && typeof first === 'object') {
    const o = first as { name?: unknown; sequence?: unknown };
    if (typeof o.name === 'string') {
      return {
        name: o.name.trim(),
        sequence: o.sequence === undefined || o.sequence === null ? null : String(o.sequence),
      };
    }
  }
  return null;
}

/** What the scanner stores for one audiobook folder or subtitle file. */
export interface NamedEntry {
  name: string;
  parentName: string | null;
  titleKey: string;
  looseKey: string;
  volume: number | null;
  metaTitle?: string | null;
  metaSeries?: string | null;
  metaSequence?: string | null;
  /** English part H1: metadata.json's authors, tags and abridged flag (only the English rules read them). */
  metaAuthors?: string[] | null;
  metaTags?: string[] | null;
  metaAbridged?: boolean | null;
  /** Relative to the audiobooks root (the English rules read the author folder from it). */
  relPath?: string;
}

/**
 * English part H1: the facts of an Audiobookshelf metadata.json the English rules use (authors,
 * tags, abridged). Anything missing or malformed is null.
 */
export function absMatchFacts(json: unknown): {
  metaAuthors: string[] | null;
  metaTags: string[] | null;
  metaAbridged: boolean | null;
} {
  const o = json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
  const strings = (v: unknown): string[] | null => {
    if (!Array.isArray(v)) return null;
    const out = v
      .map((x) => (typeof x === 'string' ? x : (x as { name?: unknown } | null)?.name))
      .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
      .map((x) => x.trim());
    return out.length ? out : null;
  };
  return {
    metaAuthors: strings(o.authors),
    metaTags: strings(o.tags),
    metaAbridged: typeof o.abridged === 'boolean' ? o.abridged : null,
  };
}

/** The keys of a folder or file name (the scanner and the tests use this). */
export function entryKeys(name: string): { titleKey: string; looseKey: string } {
  const stripped = stripAudioName(name);
  return { titleKey: titleKey(stripped), looseKey: looseTitleKey(stripped) };
}

export interface BookForMatch {
  title: string;
  seriesName: string | null;
  seriesIndex: number | null;
}

export type MatchTier = 'exact' | 'loose' | 'contains' | 'series' | 'other-volume';

export interface Scored<T> {
  entry: T;
  score: number;
  tier: MatchTier;
}

const contains = (a: string, b: string) =>
  a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a));

/**
 * Ranks `entries` for one book. Tiers (score): exact key 100, loose key 90,
 * contains with an agreeing or unknown volume 80/75, same series and volume
 * 70 (unknown volume 50), contains with a different volume 40 (shown last).
 * Ties: an agreeing volume first, then an unknown one, then a different one (WP21e-2: a
 * series whose volumes share one title, `教場/Vol 1 - 教場` and `Vol 3 - 教場`), then
 * single-file folders (they can play), then by name.
 */
export function rankEntries<T extends NamedEntry & { fileCount?: number }>(
  book: BookForMatch,
  entries: T[],
  limit = 10,
): Scored<T>[] {
  const bookKey = titleKey(book.title);
  const bookLoose = looseTitleKey(book.title);
  const bookVolume = book.seriesIndex ?? extractVolume(book.title);
  const seriesKey = book.seriesName ? titleKey(book.seriesName) : null;
  const out: Scored<T>[] = [];
  /** 0 the volume agrees, 1 unknown, 2 different (the tie-break). */
  const volumeRank = new Map<Scored<T>, number>();

  for (const entry of entries) {
    const keys = [entry.titleKey];
    const looseKeys = [entry.looseKey];
    const metaSeriesKey = entry.metaSeries ? titleKey(entry.metaSeries) : null;
    if (entry.metaTitle) {
      const k = titleKey(entry.metaTitle);
      // ABS often stores the series name as the title: that says nothing about the volume.
      if (k && k !== metaSeriesKey) {
        keys.push(k);
        looseKeys.push(looseTitleKey(entry.metaTitle));
      }
    }
    const volumeAgrees =
      entry.volume === null || bookVolume === null
        ? null
        : Math.abs(entry.volume - bookVolume) < 1e-6;

    let scored: Scored<T> | null = null;
    if (bookKey && keys.includes(bookKey)) scored = { entry, score: 100, tier: 'exact' };
    else if (bookLoose.length >= 2 && looseKeys.includes(bookLoose)) {
      scored = { entry, score: 90, tier: 'loose' };
    } else if (
      keys.some((k) => contains(k, bookKey)) ||
      looseKeys.some((k) => contains(k, bookLoose))
    ) {
      scored =
        volumeAgrees === false
          ? { entry, score: 40, tier: 'other-volume' }
          : { entry, score: volumeAgrees ? 80 : 75, tier: 'contains' };
    } else if (seriesKey && seriesKey.length >= 2) {
      const parentKey = entry.parentName ? entryKeys(entry.parentName).titleKey : null;
      const sameSeries =
        metaSeriesKey === seriesKey ||
        parentKey === seriesKey ||
        (metaSeriesKey !== null && contains(metaSeriesKey, seriesKey)) ||
        (parentKey !== null && contains(parentKey, seriesKey));
      if (sameSeries && volumeAgrees !== false) {
        scored = { entry, score: volumeAgrees ? 70 : 50, tier: 'series' };
      }
    }
    if (scored) {
      out.push(scored);
      volumeRank.set(scored, volumeAgrees === null ? 1 : volumeAgrees ? 0 : 2);
    }
  }

  out.sort(
    (a, b) =>
      b.score - a.score ||
      volumeRank.get(a)! - volumeRank.get(b)! ||
      Number((a.entry.fileCount ?? 1) !== 1) - Number((b.entry.fileCount ?? 1) !== 1) ||
      a.entry.name.localeCompare(b.entry.name),
  );
  return out.slice(0, limit);
}

/**
 * English part H1: the suggestions for a book of a library in `language`. Only English (`en`) has
 * rules of its own; every other language gets rankEntries, unchanged (the Japanese results stay
 * identical). Nothing here links a book.
 */
export function rankForLanguage<T extends NamedEntry & { fileCount?: number }>(
  language: string | null | undefined,
  book: BookForMatch & { authors?: string[] },
  entries: T[],
  limit = 10,
): Scored<T>[] {
  if (isEnglish(language)) return rankEnglish(book, entries, limit);
  return rankEntries(book, entries, limit);
}

export function isEnglish(language: string | null | undefined): boolean {
  return (language ?? '').toLowerCase().split(/[-_]/)[0] === 'en';
}

/** Tags of a recording whose text isn't the book's (Q15b: never suggested as the same text). */
const NOT_THE_TEXT_TAGS = ['dramatized', 'dramatised'];

/** True when a recording is dramatized or abridged (its metadata.json says so). */
export function notTheSameText(entry: Pick<NamedEntry, 'metaTags' | 'metaAbridged'>): boolean {
  if (entry.metaAbridged === true) return true;
  return (entry.metaTags ?? []).some((t) => NOT_THE_TEXT_TAGS.includes(t.trim().toLowerCase()));
}

/** Words of an English title or name: NFKC, lower case, `&` as "and", punctuation as spaces. */
export function englishWords(s: string): string[] {
  return s
    .split(MODIFIER_COLON)
    .join(':')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** The title before its subtitle (the first `:`), as words. */
export function mainWords(title: string): string[] {
  const s = title.split(MODIFIER_COLON).join(':').normalize('NFKC');
  const colon = s.indexOf(':');
  return englishWords(colon > 0 ? s.slice(0, colon) : s);
}

/** Small words left out when one title's words are looked for in another's. */
const ENGLISH_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'in',
  'on',
  'to',
  'for',
  'with',
  'by',
  'at',
  'from',
  'or',
  'as',
  'is',
  'your',
  'you',
  'how',
  'why',
  'what',
]);

const sameWords = (a: string[], b: string[]) =>
  a.length > 0 && a.length === b.length && a.every((w, i) => w === b[i]);

/**
 * Every content word of `part` is a word of `whole` (whole words, any order), and `part` has at
 * least two of them: `78 Days Practical Transurfing` in `Transurfing in 78 Days: A Practical
 * Course…`. Never letters inside a word (`Eric` is not in `America`).
 */
export function wordsWithin(part: string[], whole: string[]): boolean {
  const content = part.filter((w) => !ENGLISH_STOPWORDS.has(w));
  if (content.length < 2) return false;
  const set = new Set(whole);
  return content.every((w) => set.has(w));
}

/** Letters after a name that aren't part of it (Ph.D., MD, Dr., Jr.). */
const NAME_EXTRAS = new Set(['phd', 'md', 'dr', 'jr', 'sr', 'mr', 'mrs', 'ms', 'prof']);

/** A person's name as words, without degrees and titles (`Andrew D. Huberman Ph.D.`). */
export function nameWords(name: string): string[] {
  const s = name
    .normalize('NFKC')
    .replace(/\bph\.?\s*d\b\.?/gi, ' phd ')
    .replace(/\bm\.\s*d\b\.?/gi, ' md ');
  return englishWords(s).filter((w) => !NAME_EXTRAS.has(w));
}

/** `_Unknown`, `Unknown`, `Various`: no author to compare. */
function unknownName(name: string): boolean {
  const w = nameWords(name).join(' ');
  return (
    w === '' || w === 'unknown' || w === 'various' || w === 'various authors' || w === 'anonymous'
  );
}

/**
 * Two names of one person: the same last name and first name (an initial agrees with its name;
 * a missing middle name is no difference), or the same words in another order (Liu Cixin).
 */
export function sameAuthor(a: string, b: string): boolean {
  const x = nameWords(a);
  const y = nameWords(b);
  if (x.length === 0 || y.length === 0) return false;
  if ([...x].sort().join(' ') === [...y].sort().join(' ')) return true;
  if (x[x.length - 1] !== y[y.length - 1]) return false;
  if (x.length === 1 || y.length === 1) return x.length === y.length;
  const f = x[0];
  const g = y[0];
  return f === g || (f.length === 1 && g.startsWith(f)) || (g.length === 1 && f.startsWith(g));
}

/**
 * The recording's authors: its metadata.json's, else the author folder of the English layout
 * (`<audio folder>/<Author>/…`, also under `-generated/` and `-merged/`). Unknown names are left out.
 */
function entryAuthors(entry: NamedEntry): string[] {
  const fromMeta = (entry.metaAuthors ?? []).filter((n) => !unknownName(n));
  if (fromMeta.length) return fromMeta;
  if (entry.metaAuthors && entry.metaAuthors.length) return [];
  const parts = (entry.relPath ?? '').split('/');
  return parts.length >= 3 && !unknownName(parts[1]) ? [parts[1]] : [];
}

/**
 * The English rules (English part H1, measured on english-library's books against the English
 * audiobooks, every book against every folder). English audiobooks are filed by author, so the
 * author decides with the title:
 * - a dramatized or abridged recording is never suggested (Q15b);
 * - titles are compared as whole words: the same title 100, the same main title (before the
 *   subtitle) 90, one title's content words all in the other's 80 (75 with an unknown volume),
 *   the same series and volume 70; a different printed volume is never suggested;
 * - when both sides name an author, one of them must agree; with no author on one side only the
 *   same title (100) is suggested.
 * Ties as rankEntries: then single-file folders, then by name.
 */
export function rankEnglish<T extends NamedEntry & { fileCount?: number }>(
  book: BookForMatch & { authors?: string[] },
  entries: T[],
  limit = 10,
): Scored<T>[] {
  const bookWords = englishWords(book.title);
  const bookMain = mainWords(book.title);
  const bookVolume = book.seriesIndex ?? extractEnglishVolume(book.title);
  const bookAuthors = (book.authors ?? []).filter((n) => !unknownName(n));
  const seriesWords = book.seriesName ? englishWords(book.seriesName) : [];
  const out: Scored<T>[] = [];
  const volumeRank = new Map<Scored<T>, number>();

  for (const entry of entries) {
    if (notTheSameText(entry)) continue;
    const titles = [stripAudioName(entry.name)];
    if (entry.metaTitle && entry.metaTitle.trim()) titles.push(entry.metaTitle.trim());
    const authors = entryAuthors(entry);
    const authorsKnown = bookAuthors.length > 0 && authors.length > 0;
    const authorAgrees =
      authorsKnown && bookAuthors.some((a) => authors.some((b) => sameAuthor(a, b)));
    if (authorsKnown && !authorAgrees) continue;
    const volume = comparableVolume(englishEntryVolumes(entry), seriesWords);
    const volumeAgrees =
      volume === null || bookVolume === null ? null : Math.abs(volume - bookVolume) < 1e-6;
    if (volumeAgrees === false) continue;

    let score = 0;
    let tier: MatchTier = 'exact';
    for (const t of titles) {
      const words = englishWords(t);
      const main = mainWords(t);
      if (sameWords(words, bookWords)) {
        score = 100;
        tier = 'exact';
        break;
      }
      if (!authorAgrees) continue;
      if (
        score < 90 &&
        (sameWords(main, bookMain) || sameWords(main, bookWords) || sameWords(words, bookMain))
      ) {
        score = 90;
        tier = 'loose';
      } else if (score < 80 && (wordsWithin(words, bookWords) || wordsWithin(bookWords, words))) {
        score = volumeAgrees ? 80 : 75;
        tier = 'contains';
      }
    }
    // The same series and volume: with a book series, volumeAgrees above came only from a
    // position in that same series.
    if (score === 0 && authorAgrees && seriesWords.length > 0 && volumeAgrees) {
      score = 70;
      tier = 'series';
    }
    if (score === 0) continue;
    const scored: Scored<T> = { entry, score, tier };
    out.push(scored);
    volumeRank.set(scored, volumeAgrees === null ? 1 : 0);
  }

  out.sort(
    (a, b) =>
      b.score - a.score ||
      volumeRank.get(a)! - volumeRank.get(b)! ||
      Number((a.entry.fileCount ?? 1) !== 1) - Number((b.entry.fileCount ?? 1) !== 1) ||
      a.entry.name.localeCompare(b.entry.name),
  );
  return out.slice(0, limit);
}

interface SeriesVolume {
  /** The series' words, or null for the title's own number. */
  series: string[] | null;
  volume: number;
}

/**
 * The volumes an English recording carries, each with its series: the layout's `Vol N - ` prefix
 * (a position in the parent folder's series), metadata.json's series position, and the title's
 * own number (extractEnglishVolume). Not the scanner's `volume`, which takes any number in a name
 * (`11-22-63` would be 63). A recording may sit in two series (Discworld #3 and Witches #1).
 */
function englishEntryVolumes(entry: NamedEntry): SeriesVolume[] {
  const out: SeriesVolume[] = [];
  const prefix = /^\s*vol(?:ume)?\.?\s*(\d+(?:\.\d+)?)\s*-/i.exec(entry.name.normalize('NFKC'));
  if (prefix && entry.parentName) {
    out.push({ series: englishWords(stripAudioName(entry.parentName)), volume: Number(prefix[1]) });
  }
  const seq = entry.metaSequence?.trim();
  if (entry.metaSeries && seq && /^\d+(\.\d+)?$/.test(seq)) {
    out.push({ series: englishWords(entry.metaSeries), volume: Number(seq) });
  }
  const own = extractEnglishVolume(stripAudioName(entry.name));
  if (own !== null) out.push({ series: null, volume: own });
  return out;
}

/**
 * The recording's volume to compare with the book's: with a book series, the position in that
 * same series (none there: unknown); without one, the first the recording carries (the book's
 * number then comes from its title).
 */
function comparableVolume(volumes: SeriesVolume[], bookSeries: string[]): number | null {
  if (bookSeries.length > 0) {
    return (
      volumes.find((v) => v.series !== null && sameWords(v.series, bookSeries))?.volume ?? null
    );
  }
  return volumes[0]?.volume ?? null;
}

/**
 * The printed volume of an English title: `Vol 2`, `Book 2`, `Volume 2`, `#2`, or a number right
 * after the main title (`Reality Transurfing 1: …`, `… 2`). Not any number in it (`Transurfing
 * in 78 Days`, `40 Covert Techniques` are not volumes).
 */
export function extractEnglishVolume(title: string): number | null {
  const s = title.split(MODIFIER_COLON).join(':').normalize('NFKC');
  const marked =
    /\b(?:vol(?:ume)?|book|part|no)\.?\s*(\d{1,3}(?:\.\d+)?)\b|#\s*(\d{1,3}(?:\.\d+)?)\b/i.exec(s);
  if (marked) return Number(marked[1] ?? marked[2]);
  const colon = s.indexOf(':');
  const main = (colon > 0 ? s.slice(0, colon) : s).trim();
  const last = /\s(\d{1,3}(?:\.\d+)?)$/.exec(main);
  return last ? Number(last[1]) : null;
}

/** A search box query against names and paths (normalized like the titles). */
export function searchMatches(query: string, name: string, relPath: string): boolean {
  const q = titleKey(query);
  if (!q) return false;
  return titleKey(name).includes(q) || titleKey(relPath).includes(q);
}

/**
 * WP15f: true when a folder's files look like copies of one audiobook rather than its
 * parts: at least two files, each at least `minMinutes` long, whose lengths differ by at
 * most `percent` % of the longest. Only a hint in the picker; nothing acts on it.
 */
export function looksLikeCopies(
  durations: (number | null)[],
  { minMinutes, percent }: { minMinutes: number; percent: number },
): boolean {
  if (durations.length < 2) return false;
  if (durations.some((d) => d === null || !Number.isFinite(d))) return false;
  const known = durations as number[];
  if (known.some((d) => d < minMinutes * 60)) return false;
  const longest = Math.max(...known);
  const shortest = Math.min(...known);
  return longest > 0 && ((longest - shortest) / longest) * 100 <= percent;
}
