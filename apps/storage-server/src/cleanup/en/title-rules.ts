/**
 * English books part C: the title of an English EPUB in the decided form (Q6 (a)): the title
 * with its subtitle as printed, the series never in brackets in the title, a light novel's
 * volume in the title as printed.
 *
 * What part B measured on the labeled books' files (english-library-b-stop2.md section 2): the
 * OPF's title is the label on 63 %; on 12 % it carries a store's bracket or an edition note
 * ("(Penguin Classics)", "(Law of Attraction Book 5)", "Second Edition"); on 15 % it is the main
 * title without the subtitle, which the title page and the source file's name show; a title in
 * the source file's name (Anna's Archive) is cut short on a third of the books, so it is never
 * taken alone.
 *
 * Pure functions; nothing here knows any one book.
 */
import { normEn, tidySpaces, titleKeyEn } from './text';

// ------------------------------------------------------------------------------------ numbers

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
};

/** "3", "III", "three", "2.5" → the number; null for anything else. */
export function readNumber(raw: string): number | null {
  const s = raw.trim().toLowerCase().replace(/\.$/, '');
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  if (s in NUMBER_WORDS) return NUMBER_WORDS[s];
  if (/^[ivxlc]+$/.test(s)) {
    const v: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };
    let n = 0;
    for (let k = 0; k < s.length; k++) {
      const a = v[s[k]];
      const b = v[s[k + 1]] ?? 0;
      n += a < b ? -a : a;
    }
    // Only a well-formed numeral ("IV", never "IIII" or "VX").
    return n > 0 && n < 200 && roman(n) === s ? n : null;
  }
  return null;
}

function roman(n: number): string {
  const t: [number, string][] = [
    [100, 'c'],
    [90, 'xc'],
    [50, 'l'],
    [40, 'xl'],
    [10, 'x'],
    [9, 'ix'],
    [5, 'v'],
    [4, 'iv'],
    [1, 'i'],
  ];
  let out = '';
  for (const [v, s] of t) {
    while (n >= v) {
      out += s;
      n -= v;
    }
  }
  return out;
}

const NUM = String.raw`(\d+(?:\.\d+)?|[IVXLC]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;
const UNIT = String.raw`(?:Books?|Bk\.?|Vol\.?|Volume|Part|Pt\.?|No\.?|Number|Episode|#)`;

// ------------------------------------------------------------------------------------ brackets

export interface SeriesNote {
  name: string;
  number: number | null;
  /** Where it was read: a bracket after the title, the title itself, the OPF's own field, the source file's name. */
  from: 'bracket' | 'title' | 'opf' | 'name';
}

export type BracketKind = 'series' | 'edition' | 'line' | 'other';
export interface BracketNote {
  text: string;
  kind: BracketKind;
  series?: SeriesNote;
}

/** Words of an edition or format note ("Enhanced Edition", "2020 Edition", "Paperback"). */
const EDITION_NOTE =
  /\b(?:edition|ed\.|illustrated|annotated|unabridged|abridged|revised|updated|expanded|anniversary|paperback|hardcover|hardback|kindle|e-?book|epub|retail|sample|preview|excerpt|included|workbook|study guide|large print|movie tie-in|tie-in|translated|translation|complete and unabridged)\b|\b(?:1[5-9]|20)\d\d\b/i;
/** A publisher's line of books (never a series: english-library-plan.md, your answer Q22). */
const PUBLISHER_LINE =
  /\b(?:classics?|library|editions|thrift|great ideas|modern library|masterworks|essentials|trading|finance|business|press|books|paperbacks?|originals|collection of|world's classics|everyman|vintage|signet|bantam|penguin|oxford|dover|wiley|harper|norton|routledge|collins|pocket|mariner|anchor|picador|virago|canongate|macmillan|scribner)\b/i;

function classifyBracket(text: string): BracketNote {
  const t = tidySpaces(text);
  const m =
    new RegExp(String.raw`^(.+?)[,:;]?\s+(?:Series\s+)?${UNIT}\s*${NUM}\b`, 'i').exec(t) ??
    new RegExp(String.raw`^(.+?)[,:;]?\s*#\s*${NUM}\b`, 'i').exec(t) ??
    new RegExp(String.raw`^${UNIT}\s*${NUM}\s+(?:of|in)\s+(?:the\s+)?(.+)$`, 'i').exec(t);
  if (m) {
    const [name, num] =
      /^\d|^[IVXLC]+$|^(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)$/i.test(
        m[1],
      )
        ? [m[2], m[1]]
        : [m[1], m[2]];
    const number = readNumber(num);
    const clean = tidySpaces(name.replace(/[,:;\s]+$/, ''));
    if (number !== null && clean !== '' && !EDITION_NOTE.test(clean))
      return { text: t, kind: 'series', series: { name: clean, number, from: 'bracket' } };
  }
  if (EDITION_NOTE.test(t)) return { text: t, kind: 'edition' };
  if (PUBLISHER_LINE.test(t)) return { text: t, kind: 'line' };
  return { text: t, kind: 'other' };
}

/** The brackets at the end of a title, taken off (innermost pairs first, so nesting works). */
export function takeEndBrackets(title: string): { title: string; brackets: BracketNote[] } {
  let t = tidySpaces(title);
  const brackets: BracketNote[] = [];
  for (let guard = 0; guard < 6; guard++) {
    const s = t.replace(/[\s.,;:]+$/, '');
    const close = s[s.length - 1];
    if (close !== ')' && close !== ']') break;
    let depth = 0;
    let at = -1;
    for (let i = s.length - 1; i >= 0; i--) {
      const ch = s[i];
      if (ch === ')' || ch === ']') depth++;
      else if (ch === '(' || ch === '[') {
        depth--;
        if (depth === 0) {
          at = i;
          break;
        }
      }
    }
    if (at <= 0) break;
    const head = tidySpaces(s.slice(0, at));
    if (head === '') break;
    const inner = s.slice(at + 1, -1);
    // Brackets inside the bracket are notes of their own ("(Feynman Lectures on Physics (Paperback))").
    const nested = [...inner.matchAll(/[([]([^()[\]]*)[)\]]/g)]
      .map((m) => tidySpaces(m[1]))
      .filter((x) => x !== '');
    const outer = tidySpaces(inner.replace(/[([][^()[\]]*[)\]]/g, ' '));
    brackets.unshift(
      ...(outer !== '' ? [classifyBracket(outer)] : []),
      ...nested.map((x) => classifyBracket(x)),
    );
    t = head;
  }
  // A bracket never closed (a name cut short: "Being Aware of Being Aware (The Essence of").
  const open = /^(.+?)\s*[([][^()[\]]*$/.exec(t);
  if (open && tidySpaces(open[1]) !== '') {
    brackets.push({ text: tidySpaces(t.slice(open[1].length)), kind: 'other' });
    t = tidySpaces(open[1]);
  }
  return { title: t, brackets };
}

// ------------------------------------------------------------------------------- edition notes

const ORDINAL = String.raw`(?:\d+(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|revised|updated|expanded|new|deluxe|enhanced|illustrated|annotated|anniversary|complete|special|collector['’]?s|international|kindle|e-?book|digital|signed|centenary|millennium|definitive|classic|unabridged|abridged|original|\d+(?:st|nd|rd|th)[- ]anniversary|(?:1[5-9]|20)\d\d)`;
/** ": Centenary Edition", ", Third Edition", ": The New Millennium Edition" (to the next colon or the end). */
const EDITION_PART = new RegExp(
  String.raw`\s*[:;,]\s*(?:the\s+)?(?:${ORDINAL}[\s,&]*(?:and\s+)?)+edition\b(?=\s*(?:[:;,]|$))`,
  'gi',
);
/** "… Second Edition" with no punctuation before it. */
const EDITION_TAIL = new RegExp(
  String.raw`\s+(?:${ORDINAL}\s+)+(?:edition|ed\.)(?=\s*(?:[:;,]|$))`,
  'gi',
);
/** ": Fully Revised and Updated for 2018" at the end. */
const REVISED_TAIL =
  /\s*[:;,]\s*(?:fully\s+|completely\s+|newly\s+)?(?:revised|updated|expanded)(?:\s*(?:,|and|&)\s*(?:revised|updated|expanded))*(?:\s+(?:for|in)\s+(?:the\s+)?[\w-]+(?:\s+[\w-]+)?)?\s*$/i;
const STUDY_GUIDE = /\s*[:;,-]?\s*\bwith\s+(?:a\s+)?study\s+guide\b.*$/i;
/** "… With a Foreword by James Nestor" at the end: a credit, not the title. */
const CREDIT_TAIL =
  /\s*[:;,-]?\s*\b(?:with|including)\s+(?:an?\s+|the\s+)?(?:new\s+)?(?:foreword|introduction|preface|afterword)\s+by\s+\S.*$/i;
/** " - PDFDrive.com", "(z-lib.org)" left by the site the file came from. */
const SITE_TAIL =
  /\s*(?:[-–—|]\s*|[([]\s*)(?:www\.)?[a-z0-9-]+\.(?:com|org|net|info|io|cc|me|ru|is)\s*[)\]]?\s*$/i;

export function takeEditionNotes(title: string): { title: string; notes: string[] } {
  const notes: string[] = [];
  let t = title;
  for (const re of [EDITION_PART, EDITION_TAIL, REVISED_TAIL, STUDY_GUIDE, CREDIT_TAIL]) {
    t = t.replace(re, (m) => {
      notes.push(tidySpaces(m.replace(/^[\s:;,-]+/, '')));
      return '';
    });
  }
  return { title: tidySpaces(t.replace(/[\s:;,]+$/, '')), notes };
}

// ---------------------------------------------------------------------------------- title case

const SMALL_WORDS = new Set(
  'a an and as at but by en for from if in into nor of on or per the to via vs with'.split(' '),
);

/** Title case for text written all in capitals or all in lower case; mixed case is the file's own. */
export function titleCaseEn(s: string): string {
  let first = true;
  const shouted = mostlyCapitals(s);
  return s.replace(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu, (w, at: number) => {
    const low = w.toLowerCase();
    const start = first || /[:.!?–—]\s*$/.test(s.slice(0, at));
    first = false;
    if (
      /^(?:[ivxlc]+)$/i.test(w) &&
      readNumber(w) !== null &&
      w.length > 1 &&
      w === w.toUpperCase()
    )
      return w;
    // A word with capitals of its own ("FBI", "deGrasse") in text that isn't shouted stays.
    if (!shouted && /\p{Lu}/u.test(w.slice(1))) return w;
    if (!start && SMALL_WORDS.has(low)) return low;
    return low.charAt(0).toUpperCase() + low.slice(1);
  });
}

/** Most of the words are written in capitals ("THE Five LOVE LANGUAGES"). */
function mostlyCapitals(s: string): boolean {
  const words = s.split(/\s+/).filter((w) => /\p{L}{2}/u.test(w));
  if (words.length < 2) return false;
  const caps = words.filter((w) => w === w.toUpperCase()).length;
  return caps * 2 > words.length;
}

/** Text shouted in capitals, or all in lower case (catalog style): no case of its own. */
function caseless(s: string): boolean {
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (letters.length < 4) return false;
  if (mostlyCapitals(s)) return true;
  // Lower case but for its first letter.
  const rest = s.replace(/^[^\p{L}]*\p{L}/u, '');
  return rest === rest.toLowerCase() && s.split(/\s+/).length >= 3;
}

/** Each part of "Main: Subtitle" gets title case when it has no case of its own. */
export function fixCase(title: string): string {
  return title
    .split(/(:\s+)/)
    .map((part) => (/^:\s+$/.test(part) || !caseless(part) ? part : titleCaseEn(part)))
    .join('');
}

// ------------------------------------------------------------------------------------ the title

export interface CleanedTitle {
  title: string;
  brackets: BracketNote[];
  editions: string[];
  /** A series and number read from the title's own words ("…, Vol. 3", "Series: Book 8: …"). */
  series: SeriesNote | null;
}

/** "Mythical Man-Month, The: Essays…" → "The Mythical Man-Month: Essays…". */
function articleFirst(t: string): string {
  return t.replace(/^([^:,]+), (The|A|An)(?=\s*:|\s*$)/i, (_m, rest: string, art: string) => {
    return `${art.charAt(0).toUpperCase()}${art.slice(1).toLowerCase()} ${rest}`;
  });
}

/** A volume said twice ("…, Vol. II: Mainly Electromagnetism and Matter: Volume 2"): the second goes. */
function dropRepeatedVolume(t: string): string {
  const re = new RegExp(String.raw`\b${UNIT}\s*${NUM}\b`, 'gi');
  const seen: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const n = readNumber(m[1]);
    if (n === null) continue;
    if (seen.includes(n)) {
      const tail = t.slice(m.index + m[0].length);
      const head = t.slice(0, m.index);
      if (/^\s*$/.test(tail) && /[:;,]\s*$/.test(head))
        return tidySpaces(head.replace(/[:;,\s]+$/, ''));
    }
    seen.push(n);
  }
  return t;
}

/** The series and number a title's own words give. */
export function seriesInTitle(title: string): SeriesNote | null {
  const t = tidySpaces(title);
  // A bare "#" needs a separator before it: "Rule #1" is a title.
  const WORD_UNIT = UNIT.replace('|#', '');
  const m =
    // "The Water Magician: Arc 1 Volume 3"
    new RegExp(
      String.raw`^(.+?)\s*[,:]\s*(?:Arc|Season|Part)\s*\d+\s+${UNIT}\s*${NUM}\s*$`,
      'i',
    ).exec(t) ??
    new RegExp(String.raw`^(.+?)\s*[,:]\s*${UNIT}\s*${NUM}(?=\s*(?:[:,]|$))`, 'i').exec(t) ??
    new RegExp(String.raw`^(.+?)\s+${WORD_UNIT}\s*${NUM}\s*$`, 'i').exec(t);
  if (m) {
    const number = readNumber(m[2]);
    if (number !== null) return { name: tidySpaces(m[1]), number, from: 'title' };
  }
  const zero = /^(.+?)\s+0*(\d{1,3})$/.exec(t);
  // "The Beginning After The End 08": a number with a leading zero after the name.
  if (zero && /\s0\d+$/.test(t))
    return { name: tidySpaces(zero[1]), number: Number(zero[2]), from: 'title' };
  return null;
}

/** "A Novel", "A Memoir": what kind of book it is, printed under the title; never its subtitle. */
export function isGenreNote(text: string): boolean {
  return /^(?:a|an)\s+(?:novel|novella|memoir|thriller|romance|mystery|fable|play|fairy tale|love story|graphic novel|short story|biography|autobiography)$/i.test(
    tidySpaces(text),
  );
}

/** A whole series in one book ("The Books of Ember Omnibus", "… Trilogy", "3 Books in 1"). */
/** A publisher's line of books ("Barnes & Noble Classics", "The Essential Wisdom Library"): never a series. */
export function isPublisherLine(name: string): boolean {
  return PUBLISHER_LINE.test(name);
}

export function omnibusWords(title: string): string | null {
  const m =
    /\b(omnibus|box(?:ed)?[\s-]?set|complete (?:series|collection|works|trilogy|saga)|collected works|\d+\s*(?:-|\s)?books?\s*(?:in|-in-)\s*(?:1|one)|\d+\s*books?\s*(?:bundle|collection|set)|bundle|six pack|trilogy|duology|tetralogy|quartet|anthology)\b/i.exec(
      title,
    );
  return m ? m[1] : null;
}

/** The title as the file writes it, cleaned of everything that isn't the printed title. */
export function cleanTitleEn(
  raw: string | null | undefined,
  authors: readonly string[] = [],
): CleanedTitle {
  let t = tidySpaces(raw).replace(SITE_TAIL, '');
  const a = takeEndBrackets(t);
  t = a.title;
  // "Title by Author, Publisher" (a seller's listing).
  const by = /^(.+?)\s+by\s+(.+)$/i.exec(t);
  if (by) {
    const rest = normEn(by[2]);
    if (authors.some((n) => normEn(n) !== '' && rest.startsWith(normEn(n)))) t = tidySpaces(by[1]);
  }
  const e = takeEditionNotes(t);
  t = e.title;
  t = articleFirst(t);
  t = dropRepeatedVolume(t);
  // "Main : Subtitle", "Main:Subtitle" (never inside a time or a ratio).
  t = t.replace(/\s+:\s*/g, ': ').replace(/(\p{L}):(\p{L})/gu, '$1: $2');
  t = tidySpaces(t.replace(/[\s:;,\-–—]+$/, ''));
  t = fixCase(t);
  const bracketSeries = a.brackets.find((b) => b.kind === 'series')?.series ?? null;
  return {
    title: t,
    brackets: a.brackets,
    editions: [...e.notes, ...a.brackets.filter((b) => b.kind === 'edition').map((b) => b.text)],
    series: bracketSeries ?? seriesInTitle(t),
  };
}

/** The main title and the subtitle of "Main: Subtitle" (or "Main - Subtitle"). */
export function splitSubtitle(title: string): { main: string; sub: string | null } {
  const m = /^(.+?)(?::\s+|\s+[-–—]\s+)(.+)$/.exec(title);
  return m
    ? { main: tidySpaces(m[1]), sub: tidySpaces(m[2]) }
    : { main: tidySpaces(title), sub: null };
}

/** The key of a main title ("The 7 Habits…" = "7 Habits…"). */
export function mainKey(title: string): string {
  return titleKeyEn(title).replace(/^(?:the|a|an) /, '');
}

// ------------------------------------------------------------------------- the source file's name

export interface AnnaName {
  title: string;
  authors: string;
  publisher: string | null;
  isbn13: string[];
  /** The title may be cut short: Anna's Archive cuts a title at a word, at most 60 characters. */
  maybeCut: boolean;
}

/** Anna's cap on a title, and the longest word that could have been cut after it. */
export const ANNA_TITLE_MAX = 60;
const ANNA_WORD_ROOM = 20;

/**
 * An Anna's Archive file name: "Title -- Authors -- Edition, place, year -- Publisher -- isbn13 …
 * -- md5 -- Anna’s Archive.epub", with "_" where the title had a colon or another character a
 * file name can't hold. Null for any other name.
 */
export function annaName(fileName: string | null | undefined): AnnaName | null {
  if (!fileName) return null;
  let stem = fileName.replace(/^.*[\\/]/, '').replace(/\.epub$/i, '');
  stem = tidySpaces(stem).replace(/\s*--\s*Anna.s Archive\s*$/i, '');
  const parts = stem
    .split(' -- ')
    .map((p) => tidySpaces(p.replace(/^[\s-]+|[\s-]+$/g, '')))
    .filter((p) => p !== '');
  if (parts.length < 3) return null;
  const md5 = /^[0-9a-f]{20,32}$/i.test(parts[parts.length - 1]);
  if (!md5 && !parts.some((p) => /^isbn13 /i.test(p))) return null;
  const body = md5 ? parts.slice(0, -1) : parts;
  const rawTitle = body[0];
  const title = tidySpaces(
    rawTitle
      .replace(/_s\b/g, "'s")
      .replace(/\s*_\s+/g, ': ')
      .replace(/_/g, ' ')
      .replace(/: \[(?=\S)/g, ': '),
  );
  const isbn13: string[] = [];
  const rest: string[] = [];
  for (const p of body.slice(2)) {
    if (/^isbn13 /i.test(p)) isbn13.push(...(p.match(/\b97[89]\d{10}\b/g) ?? []));
    else rest.push(p);
  }
  const publisher =
    rest.length >= 2 || (rest.length === 1 && !/(?:^|\D)(?:1[5-9]|20)\d\d(?:\D|$)/.test(rest[0]))
      ? rest[rest.length - 1].replace(/_/g, '.')
      : null;
  return {
    title,
    authors: (body[1] ?? '').replace(/(?<=\b\p{Lu})_/gu, '.').replace(/_/g, ' '),
    publisher,
    isbn13: [...new Set(isbn13)],
    maybeCut: rawTitle.length > ANNA_TITLE_MAX - ANNA_WORD_ROOM,
  };
}

// --------------------------------------------------------------------------------- the title page

/** A line that ends a title on a title page: a credit, a publisher's line, small print. */
function endsTitle(line: string, authorKeys: readonly string[]): boolean {
  const k = normEn(line);
  if (k === '') return true;
  if (authorKeys.some((a) => a !== '' && (k === a || k.includes(a)))) return true;
  if (
    /^(?:by|written by|edited by|translated by|illustrated by|with|foreword|introduction|preface|copyright|published|first published|originally published|a novel|a memoir|a novella|book \w+ of|volume \w+ of|the \w+ book)\b/.test(
      k,
    )
  )
    return true;
  if (
    /\b(?:copyright|all rights reserved|isbn|edition|press|publishing|publishers|published|books|new york|london|inc|llc|ltd|www|http|translated|contents)\b/.test(
      k,
    )
  )
    return true;
  if (/^(?:1[5-9]|20)\d\d$/.test(k)) return true;
  // A contents page's lines: a page number, a chapter's heading.
  if (/^\d+$/.test(k) || /^(?:chapter|prologue|epilogue)\b/.test(k)) return true;
  // "Written and Illustrated by" with the name on the next line.
  if (/ by$/.test(k) && k.split(' ').length <= 6) return true;
  return false;
}

/**
 * The subtitle a title page prints under the main title: the lines between the title and the
 * author's name (or the publisher's line). Null when the pages show no such title page: the
 * main title must stand as whole lines of its own, and the author or a credit must follow within
 * a few lines, so running text that merely says the title is never read as a title page.
 */
export function titlePageSubtitle(
  pages: readonly string[],
  mainTitle: string,
  authors: readonly string[],
  /** Take a subtitle that ends in "!" (only where another source gives its start). */
  exclaimed = false,
): string | null {
  const want = mainKey(mainTitle);
  if (want === '') return null;
  const authorKeys = authors.map((a) => normEn(a)).filter((a) => a !== '');
  const surnames = authorKeys.map((a) => a.split(' ').pop()!).filter((a) => a.length >= 3);
  // The author's name set over several lines ("ALDOUS" / "HUXLEY"): a line of their names' words.
  const nameWords = new Set(authorKeys.flatMap((a) => a.split(' ')));
  const ofNames = (lk: string) => lk !== '' && lk.split(' ').every((w) => nameWords.has(w));
  for (const page of pages.slice(0, 8)) {
    const lines = page
      .split('\n')
      .map((l) => tidySpaces(l))
      .filter((l) => l !== '');
    // A contents page lists the works inside the book: its lines are no title page.
    if (lines.slice(0, 3).some((l) => /^(?:table of )?contents$/i.test(l))) continue;
    // A page of praise quotes the reviewers under the title: no title page either.
    if (/^praise for\b/i.test(lines[0] ?? '')) continue;
    for (let i = 0; i < Math.min(lines.length, 12); i++) {
      // The title may be set on several lines.
      let joined = '';
      for (let j = i; j < Math.min(lines.length, i + 4); j++) {
        joined = tidySpaces(`${joined} ${lines[j]}`);
        const key = mainKey(joined);
        if (key.length > want.length) break;
        if (key !== want) continue;
        const sub: string[] = [];
        let k = j + 1;
        let closed = false;
        for (; k < lines.length && k <= j + 6; k++) {
          const l = lines[k];
          const lk = normEn(l);
          if (
            endsTitle(l, authorKeys) ||
            ofNames(lk) ||
            surnames.some((s) => lk.split(' ').includes(s))
          ) {
            closed = true;
            break;
          }
          if (l.length > 140) break;
          sub.push(l);
        }
        // A page that is the title and its subtitle alone closes it too.
        const pageEnds = !closed && i === 0 && k >= lines.length && sub.length <= 3;
        if ((!closed && !pageEnds) || sub.length === 0 || sub.length > 4) continue;
        // A motto and the name under it ("—Alanus de Insulis") are no part of the subtitle.
        const said = sub.findIndex((l) => /^[—–―-]\s*\p{Lu}/u.test(l));
        if (said >= 0) sub.splice(Math.max(0, said - 1));
        if (sub.length === 0) continue;
        let text = tidyLine(sub.join(' '));
        // A subtitle set in brackets ("(The Art of Realizing Your Desires)").
        const wrapped = /^\(([^()]+)\)$/.exec(text);
        if (wrapped) text = tidySpaces(wrapped[1]);
        if (text.length < 4 || text.length > 220) continue;
        // A quotation (a reviewer's words) is no subtitle.
        if (/^["“‘'«]/.test(text)) continue;
        // A sentence (a blurb, "First published in 1917.") is no subtitle.
        if (/\.$/.test(text) || (!exclaimed && /!$/.test(text))) continue;
        if (pageEnds && text.split(' ').length < 4) continue;
        // The title said again below it (a dedication page, a half title) is no subtitle.
        if (` ${titleKeyEn(text)} `.includes(` ${want} `)) continue;
        return fixCase(text);
      }
    }
  }
  return null;
}

/** A printed line without its ornaments ("THE ESSENTIAL GUIDE TO * * * POWERFUL SONGWRITING"). */
function tidyLine(s: string): string {
  return tidySpaces(
    s
      .replace(/(?:^|\s)[*•·~_=|◆❖]+(?=\s|$)/g, ' ')
      .replace(/^[:\s–—-]+/, '')
      .replace(/[\s:;,–—-]+$/, ''),
  );
}

const DANGLING = /\b(?:a|an|the|of|to|and|for|in|on|with|your|its|by|from|or)$/i;

export interface CompletedSubtitle {
  text: string;
  /** Printed on one line (a subtitle set over several lines may be joined short or long). */
  oneLine: boolean;
}

/**
 * The subtitle the pages print that starts with these words: the source file's name shows a
 * subtitle's start (cut short on a third of the books), and the page that prints it gives the
 * rest, to the end of its line. A line is joined to the next only where it breaks inside a
 * phrase ("The Essential Guide to" / "Powerful Songwriting"): a line that is whole stands for
 * itself (a list of the works in the book is no subtitle). One line that holds it all is taken
 * before lines joined together. Null when nothing starts with the words, or the line runs on
 * as a sentence.
 */
export function subtitleStartingWith(
  pages: readonly string[],
  start: string,
): CompletedSubtitle | null {
  const want = titleKeyEn(start)
    .split(' ')
    .filter((w) => w !== '');
  if (want.length < 3) return null;
  let best: CompletedSubtitle | null = null;
  for (const page of pages) {
    const lines = page
      .split('\n')
      .map((l) => tidySpaces(l))
      .filter((l) => l !== '');
    for (let i = 0; i < lines.length; i++) {
      let joined = '';
      for (let j = i; j < Math.min(lines.length, i + 4); j++) {
        if (j > i && !DANGLING.test(tidyLine(joined))) break;
        joined = tidySpaces(`${joined} ${lines[j]}`);
        const key = titleKeyEn(joined)
          .split(' ')
          .filter((w) => w !== '');
        const n = Math.min(key.length, want.length);
        if (!want.slice(0, n).every((w, k) => key[k] === w)) break;
        if (key.length < want.length) continue;
        let text = joined;
        let last = j;
        for (
          let k = j + 1;
          DANGLING.test(tidyLine(text)) && k < Math.min(lines.length, j + 3);
          k++
        ) {
          text = tidySpaces(`${text} ${lines[k]}`);
          last = k;
        }
        text = tidyLine(text);
        const words = titleKeyEn(text).split(' ').length;
        if (words > want.length + 10 || text.length > 220 || /\.$/.test(text)) break;
        const found = { text: fixCase(text), oneLine: last === i };
        if (
          !best ||
          (found.oneLine && !best.oneLine) ||
          (found.oneLine === best.oneLine &&
            titleKeyEn(found.text).length > titleKeyEn(best.text).length)
        )
          best = found;
        break;
      }
    }
  }
  return best;
}

/** "seven" as "7", the leading article aside: the same title however its number is written. */
export function looseKey(title: string): string {
  return mainKey(title)
    .split(' ')
    .map((w) => (w in NUMBER_WORDS && !/(?:st|nd|rd|th)$/.test(w) ? String(NUMBER_WORDS[w]) : w))
    .join(' ');
}

/**
 * The main title as the pages print it, where the file's differs only by its article or by a
 * number written as a word ("Seven Habits…" in the file, "The 7 Habits…" in the book). Null
 * when the pages print it as the file has it, or not on lines of its own.
 */
export function printedMain(pages: readonly string[], main: string): string | null {
  const want = looseKey(main);
  const exact = titleKeyEn(main);
  if (want === '') return null;
  let found: string | null = null;
  for (const page of pages) {
    const lines = page
      .split('\n')
      .map((l) => tidySpaces(l))
      .filter((l) => l !== '');
    for (let i = 0; i < lines.length; i++) {
      let joined = '';
      for (let j = i; j < Math.min(lines.length, i + 6); j++) {
        joined = tidySpaces(`${joined} ${lines[j]}`);
        if (titleKeyEn(joined) === exact) return null;
        const lk = looseKey(joined);
        if (lk.length > want.length + 4) break;
        if (lk === want && !found) found = fixCase(tidyLine(joined));
      }
    }
  }
  if (!found) return null;
  // Never drops the article the file's title has (the pages may set it on a line of its own).
  const article = /^(the|a|an)\s/i.exec(tidySpaces(main));
  if (article && !/^(?:the|a|an)\s/i.test(found)) found = `${article[1]} ${found}`;
  return found;
}

/** Whether the pages print this text as a line (or lines) of its own. */
export function pagesPrint(pages: readonly string[], text: string): boolean {
  const want = titleKeyEn(text);
  if (want === '') return false;
  for (const page of pages.slice(0, 8)) {
    const lines = page.split('\n').map((l) => titleKeyEn(l));
    for (let i = 0; i < lines.length; i++) {
      let joined = '';
      for (let j = i; j < Math.min(lines.length, i + 5); j++) {
        joined = `${joined} ${lines[j]}`.trim();
        if (joined === want) return true;
        if (joined.length > want.length) break;
      }
    }
  }
  return false;
}
