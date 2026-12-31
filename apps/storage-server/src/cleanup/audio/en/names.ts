/**
 * Names and titles in the English library (WP22a, english-audiobooks.md rules T1-T9, N1-N5).
 * Pure. The Japanese library keeps its own (online-names.ts, dup-names.ts, meta-rules.ts).
 */

export interface NameIdsEn {
  /** B0… ASINs anywhere; 10-digit numeric ASINs (ISBN-10 form) only inside brackets. */
  asins: string[];
}

export function idsInNamesEn(names: string[]): NameIdsEn {
  const asins = new Set<string>();
  for (const raw of names) {
    const n = raw.normalize('NFKC');
    for (const m of n.matchAll(/(?<![0-9A-Z])(B0[0-9A-Z]{8})(?![0-9A-Z])/g)) asins.add(m[1]);
    for (const m of n.matchAll(/[[(]\s*([0-9]{9}[0-9X])\s*[\])]/g)) asins.add(m[1]);
  }
  return { asins: [...asins] };
}

/** What a file or folder name says besides its title (T1-T4). */
export interface NameFacts {
  title: string;
  /** "Mistborn 01 - …", "(Mistborn, Book 1)", "[Discworld 03]", "Book 1 - …". */
  series: { name: string | null; number: string } | null;
  /** A leading "Author - " (kept only when it looks like a person's name). */
  author: string | null;
  /** {Narrator} braces, "read by X", "narrated by X". */
  narrator: string | null;
  /** Years in brackets or after a dash (edition evidence, never in the title). */
  years: string[];
  abridged: boolean;
  unabridged: boolean;
  /** GraphicAudio, BBC Radio, "Dramatized", "Full Cast": a dramatization (rule D). */
  dramatized: boolean;
  /** The producer named (GraphicAudio, BBC Radio) or null. */
  producer: string | null;
}

/** T1: rip and format markers, anywhere in brackets or as words. */
const RIP_BRACKETED =
  /[([{]\s*(?:unabridged|abridged|v0|v2|vbr|cbr|mp3|m4b|m4a|aac|flac|ogg|opus|retail|rerip|re-rip|audible|audiobook|audio\s*book|\d{2,3}\s*k(?:bps)?|\d{2,3}\s*kbps|\d{2}\s*khz|mono|stereo|graphicaudio(?:[-\s]*\d{2,3})?|ga[-\s]*\d{2,3})\s*[)\]}]/gi;
const RIP_WORDS =
  /(?:^|[\s_\-.])(?:unabridged|rerip|re-rip|retail|audiobook|\d{2,3}\s*kbps|\d{2,3}k)(?=$|[\s_\-.])/gi;
/** A release-group tag at the end: "[TGx]", "-TERRY" style tags in brackets only. */
const TRAILING_TAG = /\s*\[[A-Za-z0-9]{2,12}\]\s*$/;
const YEAR = /[([]\s*((?:19|20)\d{2})\s*[)\]]|\s[-–]\s((?:19|20)\d{2})\s*$/g;
const BRACES = /\{([^{}]{2,80})\}/g;
const READ_BY = /[([]?\s*(?:read|narrated|performed)\s+by\s+([^)\]]{2,80})[)\]]?/i;
export const DRAMA_WORDS =
  /\b(?:graphic\s*audio|graphicaudio|bbc\s*radio(?:\s*\d)?|radio\s*drama|dramati[sz](?:ed|ation)|full[-\s]*cast|audio\s*drama)\b/i;
export const PRODUCERS: [RegExp, string][] = [
  [/\bgraphic\s*audio\b|\bgraphicaudio\b/i, 'GraphicAudio'],
  [/\bbbc\s*radio\b/i, 'BBC Radio'],
];

/** "Mistborn 01 - Title", "Discworld #3 - Title", "Book 1 - Title". */
const SERIES_PREFIX =
  /^(?:(.+?)\s+)?(?:book\s+|#|vol\.?\s*|volume\s+)?0*(\d{1,3}(?:\.\d)?)\s*[-–:]\s+(.+)$/i;
/** "Title (Mistborn, Book 1)", "Title (Mistborn #1)", "Title [Discworld 03]". */
const SERIES_SUFFIX =
  /^(.+?)\s*[([]\s*([^()[\]]+?)(?:,?\s*(?:book|#|vol\.?|volume)\s*|\s+)0*(\d{1,3}(?:\.\d)?)\s*[)\]]\s*$/i;

/** Words that say a folder is a collection or a format, never a person's name. */
const NOT_NAME_WORDS =
  /\b(?:audio|graphic|graphicaudio|collection|series|books?|audiobooks?|unabridged|abridged|complete|set|box|volume|vol|part|edition|saga|trilogy|stories|novels?|the|of|and|&)\b/i;

/** Looks like a person's name: 2-5 words, letters and dots, no digits, no collection words. */
export function looksLikePerson(s: string): boolean {
  const t = s.trim();
  if (!t || /\d/.test(t) || NOT_NAME_WORDS.test(t)) return false;
  const words = t.split(/\s+/);
  return (
    words.length >= 2 &&
    words.length <= 5 &&
    words.every((w) => /^[\p{L}][\p{L}.'’-]*$/u.test(w)) &&
    !/^(?:the|a|an)$/i.test(words[0])
  );
}

function tidy(s: string): string {
  return s
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–:.,]+|[\s\-–:,]+$/g, '')
    .trim();
}

/**
 * T5: a shelf mark in front of a title: a year ("1975 - 'Salem's Lot") or capitals with a number
 * ("DT2 - The Drawing of the Three"). A store search for the whole finds nothing. The title without
 * it; null where there is none. A title may really start so ("2001 - A Space Odyssey"), so the
 * whole name stays one of the recording's titles.
 */
export function withoutShelfMark(title: string): string | null {
  const m = /^(?:(?:19|20)\d{2}|[A-Z]{2,5}\d{1,2})\s+[-–]\s+(.*\p{L}.*)$/u.exec(title);
  return m ? m[1].trim() : null;
}

/** T1-T4 on one name (a file name without its extension, or a folder name). */
export function nameFacts(raw: string): NameFacts {
  let s = raw.normalize('NFKC');
  const facts: NameFacts = {
    title: '',
    series: null,
    author: null,
    narrator: null,
    years: [],
    abridged: /\babridged\b/i.test(s) && !/\bunabridged\b/i.test(s),
    unabridged: /\bunabridged\b/i.test(s),
    dramatized: DRAMA_WORDS.test(s),
    producer: PRODUCERS.find(([re]) => re.test(s))?.[1] ?? null,
  };
  // Ids and narrator braces out (evidence).
  s = s.replace(/(?<![0-9A-Z])B0[0-9A-Z]{8}(?![0-9A-Z])/g, ' ');
  s = s.replace(/[[(]\s*[0-9]{9}[0-9X]\s*[\])]/g, ' ');
  for (const m of s.matchAll(BRACES)) facts.narrator ??= tidy(m[1]);
  s = s.replace(BRACES, ' ');
  const rb = READ_BY.exec(s);
  if (rb) {
    facts.narrator ??= tidy(rb[1]);
    s = s.slice(0, rb.index) + ' ' + s.slice(rb.index + rb[0].length);
  }
  for (const m of s.matchAll(YEAR)) facts.years.push(m[1] ?? m[2]);
  s = s.replace(YEAR, ' ');
  s = s.replace(RIP_BRACKETED, ' ').replace(RIP_WORDS, ' ').replace(TRAILING_TAG, '');
  // Dramatization marks in brackets out of the title (the series and tag carry them).
  s = s.replace(
    /[([]\s*[^()[\]]*\b(?:dramati[sz]|full[-\s]*cast|bbc\s*radio|radio\s*drama)[^()[\]]*[)\]]/gi,
    ' ',
  );
  s = s.replace(/\bgraphic\s*audio\b|\bgraphicaudio\b/gi, ' ');
  // The same marks outside brackets ("… BBC Radio 4 Full-Cast Dramatisation").
  s = s.replace(
    /\b(?:bbc\s*radio(?:\s*\d)?|radio\s*drama|full[-\s]*cast|dramati[sz](?:ed|ation)(?:\s+adaptation)?)\b/gi,
    ' ',
  );
  s = tidy(s);
  // "Author - Title": a leading person's name.
  const dash = /^(.+?)\s+[-–]\s+(.+)$/.exec(s);
  if (dash && looksLikePerson(dash[1]) && !/\d/.test(dash[1])) {
    facts.author = tidy(dash[1]);
    s = tidy(dash[2]);
  }
  const suf = SERIES_SUFFIX.exec(s);
  if (suf && suf[2] && !/^(?:part|pt|disc|cd)$/i.test(suf[2].trim())) {
    facts.series = { name: tidy(suf[2]), number: String(Number(suf[3])) };
    s = tidy(suf[1]);
  } else {
    const pre = SERIES_PREFIX.exec(s);
    if (pre && pre[3]) {
      facts.series = {
        name: pre[1] ? tidy(pre[1]) : null,
        number: String(Number(pre[2])),
      };
      s = tidy(pre[3]);
    }
  }
  facts.title = s;
  return facts;
}

/** A subtitle that only names the series or its number, or a bare genre line (T5). */
export function subtitleIsSeriesOrGenre(subtitle: string, seriesNames: string[] = []): boolean {
  const t = subtitle.normalize('NFKC').trim();
  if (!t) return true;
  if (
    /^(?:an?\s+)?(?:\w+\s+)?(?:novel|thriller|memoir|novella|mystery|romance|story|novel of suspense)s?$/i.test(
      t,
    )
  )
    return true;
  if (/\b(?:book|volume|vol\.?|#)\s*\d+(?:\.\d)?\b/i.test(t) && t.length < 80) return true;
  if (/^an?\s+.+\s+(?:novel|story|novella|book|mystery|adventure|tale)$/i.test(t)) return true;
  const key = restKeyEn(t);
  return seriesNames.some((n) => key.includes(restKeyEn(n)) && restKeyEn(n).length >= 3);
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50 };
const romanNumber = (s: string): number =>
  [...s.toUpperCase()].reduce(
    (n, c, i, a) => n + (ROMAN[c] < (ROMAN[a[i + 1]] ?? 0) ? -ROMAN[c] : ROMAN[c]),
    0,
  );

/**
 * T7: a store title that repeats the record's own series and number in front ("The Dark Tower
 * III: The Waste Lands", number 3 of "The Dark Tower"): the title is what follows. Only when both
 * the name and the number are the record's own; the series field says them already.
 */
export function withoutSeriesInFront(
  title: string,
  series: { name: string; sequence: string | null }[],
): string {
  const m =
    /^(.+?)[\s,:]+(?:(?:book|volume|vol\.?)\s+|#)?(\d{1,3}|[IVXL]{1,7})\s*(?::|\s[-–])\s+(.*\p{L}.*)$/iu.exec(
      title,
    );
  if (!m) return title;
  const key = (s: string) => restKeyEn(s.replace(/^\s*(?:the|a|an)\s+/i, ''));
  const number = /^\d/.test(m[2]) ? Number(m[2]) : romanNumber(m[2]);
  return series.some((s) => key(s.name) === key(m[1]) && Number(s.sequence ?? NaN) === number)
    ? m[3].trim()
    : title;
}

/** T5/T6 on a store title: markers out, the abridged and dramatized flags. */
/**
 * A store series' name without its edition marks (S1, S2): "Harry Potter (Narrated by Stephen
 * Fry)" is the series "Harry Potter" (the user, stop 2: the books carry the series as the US
 * record names it, not the UK record's umbrella "Wizarding World").
 */
export function seriesNameEn(name: string): string {
  return name
    .replace(/\s*\((?:narrated|read|performed) by [^)]*\)\s*$/i, '')
    .replace(/\s*\((?:abridged|unabridged)\)\s*$/i, '')
    .trim();
}

/** "(Narrated by Stephen Fry)", "[Read by …]": the narrator a store prints in a title. */
const NARRATED_MARK = /[([]\s*(?:narrated|read|performed) by [^()[\]]*[)\]]/gi;

/** A store title without the narrator it prints in brackets (T6). */
export function withoutNarratorMark(title: string): string {
  return title.replace(NARRATED_MARK, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The key two store records of one production share (WP22a, the user: one production on both
 * stores is the US record): the title without the store's marks (T6), a trailing book number
 * ("…, Book 3") or a genre line, and a leading article.
 */
export function productionTitleKey(title: string): string {
  return restKeyEn(
    storeTitleFacts(title)
      .title.replace(/\s*[,:\-–]\s*(?:book|volume|vol\.?)\s+\d+(?:\.\d+)?\s*$/i, '')
      .replace(
        /\s*:\s*an?\s+(?:[\w'-]+\s+){0,2}(?:novel|novella|thriller|memoir|mystery|romance|story|novel of suspense)\s*$/i,
        '',
      )
      .replace(/^\s*(?:the|a|an)\s+/i, ''),
  );
}

export function storeTitleFacts(title: string): {
  title: string;
  abridged: boolean;
  dramatized: boolean;
} {
  let s = title.normalize('NFKC');
  const abridged = /[([]\s*abridged\s*[)\]]/i.test(s);
  const dramatized = /[([][^()[\]]*\b(?:dramati[sz]|full[-\s]*cast|radio\s*drama)/i.test(s);
  s = s.replace(/[([]\s*(?:unabridged|abridged)\s*(?:edition)?\s*[)\]]/gi, ' ');
  // The narrator in brackets (Audible US: "… (Narrated by Stephen Fry)") is a store mark (T6).
  s = s.replace(NARRATED_MARK, ' ');
  s = s.replace(
    /[([]\s*[^()[\]]*\b(?:dramati[sz](?:ed|ation)|full[-\s]*cast|radio\s*drama)[^()[\]]*[)\]]/gi,
    ' ',
  );
  return { title: s.replace(/\s+/g, ' ').trim(), abridged, dramatized };
}

/** The comparison form of a title (stage 3's title key, stage 4's title check). */
export function restKeyEn(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

/** The title key of a name (T1-T4 applied, a leading "the"/"a" dropped). */
export function titleKeyEn(name: string): string {
  const t = nameFacts(name).title.replace(/^(?:the|a|an)\s+/i, '');
  return restKeyEn(t);
}

/** The person key: case, dots, spaces, hyphens and accents folded (N4). */
export function personKeyEn(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** N2: a name with a role that is not an author's, or a name that is no person. */
const ROLE =
  /\s*[-–(,]\s*(translator|translated by|editor|edited by|foreword|introduction|intro|afterword|contributor|adapter|adaptation|adapted by|illustrator|narrator|reader|preface|commentary|annotator|compiler|dramatist|director|producer)\b.*$/i;
const NOT_PEOPLE =
  /^(?:full\s*cast|a\s+full\s+cast|full-cast|the\s+full\s+cast|various|various\s+(?:authors|narrators|artists)|graphic\s*audio|graphicaudio|bbc(?:\s+radio(?:\s*\d)?)?|bbc\s+audio(?:books)?|bbc\s+worldwide|unknown|uncredited|anonymous\s+narrator|audible\s+studios|cast)$/i;

export function authorRole(name: string): string | null {
  const m = ROLE.exec(name);
  return m ? m[1].toLowerCase() : null;
}

export function isPerson(name: string): boolean {
  const t = name.replace(ROLE, '').trim();
  return t !== '' && !NOT_PEOPLE.test(t);
}

/** An author as printed, or null when the name is not an author (N2). */
export function authorOf(name: string): string | null {
  const role = authorRole(name);
  if (role && !/^(?:author|writer)$/.test(role)) return null;
  const t = name.replace(ROLE, '').replace(/\s+/g, ' ').trim();
  return t && isPerson(t) ? t : null;
}

/** A narrator as printed, or null when the name is not a person (N3). */
export function narratorOf(name: string): string | null {
  const t = name
    .replace(/\s*[-–(,]\s*(?:narrator|reader)\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t && isPerson(t) ? t : null;
}

/** A full-cast production named in a narrator list (counts for "Multiple narrators"). */
export function namesFullCast(names: string[]): boolean {
  return names.some((n) => /^(?:a\s+)?full[-\s]*cast$|^(?:the\s+)?cast$/i.test(n.trim()));
}
