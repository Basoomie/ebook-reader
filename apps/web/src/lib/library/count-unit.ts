/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableArrayLocalStorageSubject } from '$lib/data/internal/writable-object-local-storage-subject';

/**
 * Which unit a book's length and reading are shown in (English library, part G;
 * english-library-plan.md section 5, the user's answers of 2026-12-03).
 *
 * - A book counts in words when its own language is one of `wordCountLanguages$` (a synced global
 *   setting, English by default); else in characters. The library it is in is never looked at
 *   (docs/design/reader-languages.md section 18): the server decides it for the Library
 *   (storage server counts/book-languages.ts), the reader by the same rule for the open book
 *   (lib/reader-language/book-language.ts).
 * - Places, progress records and stored stats stay in characters for every book. Words read are
 *   characters read × the book's words ÷ its characters (Q14b).
 *
 * The server reads the same setting (`global:wordCountLanguages`, storage server
 * counts/word-units.ts): it counts words for the books in those languages and answers `words:`.
 */

export type CountUnit = 'chars' | 'words';

/** Primary language subtags that count in words. Global (synced); the server reads it. */
export const wordCountLanguages$ = writableArrayLocalStorageSubject<string>()(
  'wordCountLanguages',
  ['en']
);

/** The primary subtag of a language tag, lower case ('en-GB' → 'en'); '' for none. */
export function primaryLanguage(tag: string | null | undefined): string {
  if (!tag) return '';
  return tag.trim().split(/[-_]/)[0].toLowerCase();
}

/** The unit of a book whose language is `language`. */
export function unitOfLanguage(
  language: string | null | undefined,
  wordLanguages: readonly string[]
): CountUnit {
  const lang = primaryLanguage(language);
  return lang !== '' && wordLanguages.some((l) => primaryLanguage(l) === lang) ? 'words' : 'chars';
}

/**
 * A book with fewer characters is pictures: nothing in it to count in words, so it stays in
 * characters (the storage server's counts/word-units.ts has the same number and the why).
 */
export const MIN_WORD_BOOK_CHARS = 20;

/** Whether a book's own count says it has next to no text; not while it isn't counted. */
export function isTextless(chars: number | null | undefined): boolean {
  return typeof chars === 'number' && chars < MIN_WORD_BOOK_CHARS;
}

/** The setting's value as primary subtags (an unreadable value is the default). */
export function normalizeWordLanguages(value: unknown): string[] {
  if (!Array.isArray(value)) return ['en'];
  return [
    ...new Set(
      value
        .filter((v): v is string => typeof v === 'string')
        .map(primaryLanguage)
        .filter(Boolean)
    )
  ];
}

/**
 * The book's words / characters (Q14b): words read = characters read × this. Null when either
 * count is missing or zero (then nothing is shown in words).
 */
export function wordRatio(words: number | null | undefined, chars: number | null | undefined) {
  if (!words || !chars || words <= 0 || chars <= 0) return null;
  return words / chars;
}

/** Characters read as words, by the book's ratio (rounded down). */
export function charsToWords(chars: number, ratio: number) {
  return Math.floor(chars * ratio);
}

/**
 * The place in a chapter: "1204 / 3310 words" with the book's ratio, "1204 / 3310" in characters
 * without one. The chapter's last character is its last word, whatever the rounding.
 */
export function chapterPlace(
  explored: number,
  chapter: { startCharacter?: number; characters?: number },
  ratio?: number
) {
  const end = chapter.characters ?? 0;
  const at = Math.min(Math.max(explored - (chapter.startCharacter ?? 0), 0), end);
  if (!ratio) return `${at} / ${end}`;
  const words = Math.round(end * ratio);
  return `${at === end ? words : Math.min(charsToWords(at, ratio), words)} / ${words} words`;
}

/** The unit's short and long names, for counts ("12,345 words"). */
export function unitLabel(unit: CountUnit, count = 2) {
  if (unit === 'words') return count === 1 ? 'word' : 'words';
  return count === 1 ? 'char' : 'chars';
}

/** A speed in characters per hour as words per minute, by the book's ratio (rounded). */
export function wordsPerMinute(charsPerHour: number, ratio: number) {
  return Math.round((Math.max(0, charsPerHour) * ratio) / 60);
}

/** Words per minute as characters per hour (the pacer's own unit), by the book's ratio. */
export function charsPerHourFromWpm(wpm: number, ratio: number) {
  return ratio > 0 ? Math.round((Math.max(0, wpm) * 60) / ratio) : 0;
}
