/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { isTextless, unitOfLanguage, wordRatio, type CountUnit } from './count-unit';

/**
 * English library part G: the books this device knows count in words, by book id, with their
 * words ÷ characters (Q14b: words read = characters read × this). Noted where the catalog or the
 * stored book says so (the book page, Stats, the reader), read where a figure is shown in words
 * and where a speed estimate must leave the other unit's books out. Per device, in localStorage;
 * a book never noted counts in characters. Never throws.
 */

const KEY = 'wordBooks';
let cache: Record<string, number> | null = null;

function read(): Record<string, number> {
  if (cache) return cache;
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY);
    const value = raw ? (JSON.parse(raw) as unknown) : {};
    cache =
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>).filter(
              (e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0
            )
          )
        : {};
  } catch {
    cache = {};
  }
  return cache;
}

function write(next: Record<string, number>) {
  cache = next;
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Full or blocked storage: the figures fall back to characters.
  }
}

/**
 * Notes a book's unit: a word book with both counts keeps its ratio; a character book (or a
 * word book not counted yet, which keeps an earlier ratio) changes nothing else.
 */
export function noteBookUnit(
  bookId: string | null | undefined,
  unit: CountUnit,
  words: number | null | undefined,
  chars: number | null | undefined
): void {
  if (!bookId) return;
  const map = read();
  if (unit === 'chars') {
    if (bookId in map) {
      const next = { ...map };
      delete next[bookId];
      write(next);
    }
    return;
  }
  const ratio = wordRatio(words, chars);
  if (ratio === null || map[bookId] === ratio) return;
  write({ ...map, [bookId]: ratio });
}

/** The book's words ÷ characters when this device knows it counts in words, else null. */
export function wordRatioOf(bookId: string | null | undefined): number | null {
  if (!bookId) return null;
  return read()[bookId] ?? null;
}

/** For tests. */
export function resetWordBooksForTest() {
  cache = null;
}

/** Books counted in the same unit as `bookId` on this device (for speed estimates). */
export function sameUnitAs(bookId: string | null | undefined): (other: string) => boolean {
  const words = wordRatioOf(bookId) !== null;
  return (other) => (wordRatioOf(other) !== null) === words;
}

/**
 * The reader's figures in words for the open book, or null to show characters. The unit is that
 * of `language`, the language the reader opened the book with, and is noted, so the book's
 * reading joins the right speed. The ratio is the stored book's own words ÷ characters when it
 * has them (the same import), else the catalog's as this device last saw it; without either the
 * book shows characters until its words are counted (needsWords).
 */
export function readerWordsOf(
  book: { words?: number; characters?: number } | null | undefined,
  bookId: string | null | undefined,
  language: string | undefined,
  languages: readonly string[],
  chars: number
): { ratio: number; total: number } | null {
  if (!language) return null;
  if (isTextless(book?.characters) || unitOfLanguage(language, languages) === 'chars') {
    noteBookUnit(bookId, 'chars', null, null);
    return null;
  }
  const own = book ? wordRatio(book.words, book.characters) : null;
  if (own !== null) noteBookUnit(bookId, 'words', book?.words, book?.characters);
  const ratio = own ?? wordRatioOf(bookId);
  if (ratio === null) return null;
  const total = book?.words ?? Math.round(Math.max(0, chars) * ratio);
  return { ratio, total };
}

/** Whether the open book counts in words but the copy on this device has no word count yet. */
export function needsWords(
  book: { words?: number; characters?: number } | null | undefined,
  language: string | undefined,
  languages: readonly string[]
): boolean {
  return (
    !!book?.characters &&
    !isTextless(book.characters) &&
    typeof book.words !== 'number' &&
    !!language &&
    unitOfLanguage(language, languages) === 'words'
  );
}
