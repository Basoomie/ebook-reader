/**
 * Move books by language (move-by-language.md, the user's answers 2026-12-08): the language of a
 * book is decided by its own text as the reader imports it (stage 3's reader processes, the
 * words bundle: the whole book), never by Calibre's Languages field (evidence only: 118
 * Japanese-text books are marked `eng`, and English books are marked `jpn`).
 *
 * Pure: the letters of the text are counted here (countScript, run in the reader process), and
 * decideLanguage turns the counts, the book's Calibre facts and the settings into an outcome.
 *
 * Letters counted: kana (hiragana, katakana, half-width katakana), kanji (Han), Latin (any
 * Latin-script letter, accented too) and hangul. Digits, punctuation, symbols and marks are not
 * letters. A Latin text is English when at least `englishWordShare` of its Latin words are among
 * English's 100 commonest words; else it is another Latin-script language (listed, never moved:
 * there is no library for it).
 */
import type { LangMoveSettings } from '../settings';

/** The counts kept per book (lang_facts). */
export interface ScriptCounts {
  kana: number;
  kanji: number;
  latin: number;
  hangul: number;
  /** Words made only of Latin letters (and the joiners the words bundle keeps: ' ’ -). */
  latinWords: number;
  /** Of those, the ones among English's 100 commonest words (lower case). */
  commonWords: number;
}

/** What a read of the text returns: the counts and two short samples for the review list. */
export interface ScriptRead extends ScriptCounts {
  /** Up to SAMPLE_CHARS of Latin words from the middle of the book (empty when none). */
  sampleEn: string;
  /** Up to SAMPLE_CHARS of Japanese words from the middle of the book (empty when none). */
  sampleJa: string;
}

/** The longest sample kept (the review list shows it; no more of the text is kept). */
export const SAMPLE_CHARS = 300;

/**
 * English's commonest words (the Oxford English Corpus's top 100, lower case, with the forms of
 * "be", "have", "do" and "say" it counts under one word). The share they make of a book's Latin
 * words is measured in the rehearsal on the books to move and on the Latin-script books that are
 * not English (move-by-language.md, stop 1).
 */
export const COMMON_ENGLISH = new Set(
  (
    'the be to of and a in that have i it for not on with he as you do at this but his by from ' +
    'they we say her she or an will my one all would there their what so up out if about who ' +
    'get which go me when make can like time no just him know take people into year your good ' +
    'some could them see other than then now look only come its over think also back after use ' +
    'two how our work first well way even new want because any these give day most us is was ' +
    'are were been has had did said'
  ).split(' '),
);

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const KANJI = /\p{Script=Han}/gu;
const LATIN = /\p{Script=Latin}/gu;
const HANGUL = /\p{Script=Hangul}/gu;
const LATIN_WORD = /^[\p{Script=Latin}'’ʼ\-‐‑]+$/u;
const HAS_LATIN = /\p{Script=Latin}/u;
const HAS_JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

const count = (s: string, re: RegExp) => {
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(s) !== null) n++;
  return n;
};

/** A run of words around the middle of `words` that `keep` takes, joined, at most SAMPLE_CHARS. */
function sampleOf(words: string[], keep: (w: string) => boolean, joiner: string): string {
  if (words.length === 0) return '';
  const mid = Math.floor(words.length / 2);
  // The nearest word the test takes, looking outwards from the middle.
  let start = -1;
  for (let d = 0; d < words.length && start < 0; d++) {
    if (mid + d < words.length && keep(words[mid + d])) start = mid + d;
    else if (mid - d >= 0 && keep(words[mid - d])) start = mid - d;
  }
  if (start < 0) return '';
  let out = '';
  for (let i = start; i < words.length && out.length < SAMPLE_CHARS; i++) {
    if (!keep(words[i])) {
      if (out.length > SAMPLE_CHARS / 3) break;
      continue;
    }
    out += (out ? joiner : '') + words[i];
  }
  return out.slice(0, SAMPLE_CHARS);
}

/** Counts the letters and English words of a book's words (the words bundle's runs). */
export function countScript(words: readonly string[]): ScriptRead {
  const c: ScriptRead = {
    kana: 0,
    kanji: 0,
    latin: 0,
    hangul: 0,
    latinWords: 0,
    commonWords: 0,
    sampleEn: '',
    sampleJa: '',
  };
  for (const w of words) {
    c.kana += count(w, KANA);
    c.kanji += count(w, KANJI);
    const latin = count(w, LATIN);
    c.latin += latin;
    c.hangul += count(w, HANGUL);
    if (latin > 0 && LATIN_WORD.test(w)) {
      c.latinWords++;
      if (COMMON_ENGLISH.has(w.toLowerCase().replace(/[’ʼ]/g, "'"))) c.commonWords++;
    }
  }
  const list = words as string[];
  c.sampleEn = sampleOf(list, (w) => HAS_LATIN.test(w) && !HAS_JAPANESE.test(w), ' ');
  c.sampleJa = sampleOf(list, (w) => HAS_JAPANESE.test(w), '');
  return c;
}

export type LangOutcome = 'move' | 'review' | 'stays' | 'other';

export type LangReason =
  /** move */
  | 'english'
  /** review */
  | 'bilingual'
  | 'little_text'
  | 'same_title'
  /** stays */
  | 'japanese'
  | 'pictures'
  | 'no_text'
  | 'no_library'
  | 'yours'
  /** other: a language with no library, listed only */
  | 'other_latin'
  | 'hangul'
  | 'unreadable';

export const LANG_REASON_TEXT: Record<LangReason, string> = {
  english: 'English text',
  bilingual: 'English and Japanese text (bilingual, or Japanese front matter)',
  little_text: 'Too little text to be sure',
  same_title: 'The other library has a book with this title',
  japanese: 'Japanese text',
  pictures: 'A picture book (never moved by language)',
  no_text: 'No text read',
  no_library: 'No cleanup library for this language',
  yours: 'You marked it with another language',
  other_latin: 'Another Latin-script language (not English)',
  hangul: 'Korean text',
  unreadable: "The reader couldn't read the book",
};

export interface LangInput {
  counts: ScriptCounts;
  /** Calibre's Languages field (ISO 639-2 codes as Calibre keeps them). */
  marked: string[];
  /** Tagged as the manga move's books (マンガ / 画像のみ) or otherwise a picture book. */
  pictureBook: boolean;
  /** A cleanup library of the decided language other than the book's own exists. */
  hasTarget: boolean;
  /** The target holds a book with the same title (normalized). */
  sameTitleInTarget: boolean;
  /** The language the user marked it with, as Calibre stores it; none when they didn't. */
  yours?: string | null;
}

export interface LangDecision {
  outcome: LangOutcome;
  reason: LangReason;
  /** Japanese letters over all letters counted (0 with no letters). */
  jaShare: number;
  letters: number;
  /** Common English words over Latin words (0 with none). */
  englishShare: number;
}

/** The target library's language as Calibre marks it (`eng` for English). */
export const ENGLISH_MARK = 'eng';

export function shares(c: ScriptCounts): {
  letters: number;
  jaShare: number;
  englishShare: number;
} {
  const letters = c.kana + c.kanji + c.latin + c.hangul;
  return {
    letters,
    jaShare: letters > 0 ? (c.kana + c.kanji) / letters : 0,
    englishShare: c.latinWords > 0 ? c.commonWords / c.latinWords : 0,
  };
}

/**
 * The language rule (Q3 (a), Q4 (a), Q9 (a), Q11 (a)):
 * - a book the user marked with another language than English stays (2026-12-23);
 * - a picture book stays (never moved by language);
 * - Japanese above `reviewBelowJa` (above `reviewMarkedBelowJa` for a book Calibre marks `eng`)
 *   stays; hangul as most of the letters is Korean (listed);
 * - a Latin text that isn't English by its words is listed;
 * - with no library for English, the book stays;
 * - more Japanese than `moveBelowJa`: review (bilingual: learner editions, English-original
 *   editions for Japanese readers, front matter);
 * - fewer than `minLetters` letters or `minWords` Latin words: review (little text);
 * - the target has a book of the same title: review;
 * - else it moves.
 */
export function decideLanguage(input: LangInput, s: LangMoveSettings): LangDecision {
  const sh = shares(input.counts);
  const out = (outcome: LangOutcome, reason: LangReason): LangDecision => ({
    outcome,
    reason,
    ...sh,
  });
  if (input.yours && input.yours !== ENGLISH_MARK) return out('stays', 'yours');
  if (input.pictureBook) return out('stays', 'pictures');
  if (sh.letters === 0) return out('stays', 'no_text');
  if (input.counts.hangul >= sh.letters / 2) return out('other', 'hangul');
  const marked = input.marked.includes(ENGLISH_MARK);
  if (sh.jaShare > (marked ? s.reviewMarkedBelowJa : s.reviewBelowJa))
    return out('stays', 'japanese');
  if (sh.englishShare < s.englishWordShare) return out('other', 'other_latin');
  if (!input.hasTarget) return out('stays', 'no_library');
  if (sh.jaShare > s.moveBelowJa) return out('review', 'bilingual');
  if (sh.letters < s.minLetters || input.counts.latinWords < s.minWords)
    return out('review', 'little_text');
  if (input.sameTitleInTarget) return out('review', 'same_title');
  return out('move', 'english');
}

/** A title as compared with the target's titles: NFKC, lower case, letters and digits only. */
export function titleKey(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
