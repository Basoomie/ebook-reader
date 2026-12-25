/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * English library part G: the unit rules (count-unit.ts), the device's word-books record
 * (word-books.ts) and the offline length sort (the server's order: characters first, then words,
 * in both directions).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  chapterPlace,
  charsPerHourFromWpm,
  charsToWords,
  normalizeWordLanguages,
  primaryLanguage,
  unitOfLanguage,
  wordRatio,
  wordsPerMinute
} from './count-unit';
import { offlineUnitOf, type OfflineData } from './offline/offline-catalog';
import { bookComparator } from './offline/sort';
import type { CatalogBook } from './types';
import {
  needsWords,
  noteBookUnit,
  readerWordsOf,
  resetWordBooksForTest,
  sameUnitAs,
  wordRatioOf
} from './word-books';

describe('count units', () => {
  it('follows the primary language subtag', () => {
    expect(primaryLanguage('en-GB')).toBe('en');
    expect(primaryLanguage('')).toBe('');
    expect(unitOfLanguage('en-US', ['en'])).toBe('words');
    expect(unitOfLanguage('ja', ['en'])).toBe('chars');
    expect(unitOfLanguage(null, ['en'])).toBe('chars');
    expect(unitOfLanguage('en', [])).toBe('chars');
    expect(normalizeWordLanguages(['EN-gb', 'fr', 'en', 3])).toEqual(['en', 'fr']);
    expect(normalizeWordLanguages('en')).toEqual(['en']);
  });

  it('turns characters read into words by the book’s ratio', () => {
    expect(wordRatio(0, 100)).toBeNull();
    expect(wordRatio(20, 100)).toBe(0.2);
    expect(charsToWords(55, 0.2)).toBe(11);
    // 15,000 chars/h at 0.2 words a char = 3,000 words/h = 50 wpm, and back.
    expect(wordsPerMinute(15_000, 0.2)).toBe(50);
    expect(charsPerHourFromWpm(50, 0.2)).toBe(15_000);
    expect(charsPerHourFromWpm(50, 0)).toBe(0);
  });
});

describe('chapterPlace', () => {
  const chapter = { startCharacter: 1000, characters: 500 };

  it('is in characters without a ratio, as Japanese books always were', () => {
    expect(chapterPlace(1100, chapter)).toBe('100 / 500');
    expect(chapterPlace(900, chapter)).toBe('0 / 500');
    expect(chapterPlace(1700, chapter)).toBe('500 / 500');
  });

  it('is in words for a word book, and ends on the last word', () => {
    expect(chapterPlace(1100, chapter, 0.2)).toBe('20 / 100 words');
    expect(chapterPlace(1500, { startCharacter: 1000, characters: 500 }, 0.1779)).toBe(
      '89 / 89 words'
    );
  });
});

describe('the device’s word books', () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, String(v)),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear()
    }
  });
  beforeEach(() => {
    localStorage.clear();
    resetWordBooksForTest();
  });

  it('notes word books with their ratio and forgets a book that counts in characters again', () => {
    noteBookUnit('a', 'words', 200, 1000);
    noteBookUnit('b', 'chars', null, 500);
    expect(wordRatioOf('a')).toBe(0.2);
    expect(wordRatioOf('b')).toBeNull();
    resetWordBooksForTest();
    expect(wordRatioOf('a')).toBe(0.2); // kept in localStorage
    expect(sameUnitAs('a')('b')).toBe(false);
    expect(sameUnitAs('b')('c')).toBe(true);
    noteBookUnit('a', 'chars', null, 1000);
    expect(wordRatioOf('a')).toBeNull();
  });

  it('a word book not counted yet keeps its earlier ratio', () => {
    noteBookUnit('a', 'words', 200, 1000);
    noteBookUnit('a', 'words', null, 1000);
    expect(wordRatioOf('a')).toBe(0.2);
  });

  it('the reader follows the language the book was opened with, not the book’s tag', () => {
    const book = { words: 50, characters: 250, language: 'ja' };
    expect(readerWordsOf(book, 'x', 'en', ['en'], 250)).toEqual({ ratio: 0.2, total: 50 });
    expect(wordRatioOf('x')).toBe(0.2);
    // Marked Japanese since: characters at once, and its reading leaves the word speed.
    expect(readerWordsOf(book, 'x', 'ja', ['en'], 250)).toBeNull();
    expect(wordRatioOf('x')).toBeNull();
    // Not decided yet: nothing shown in words, nothing noted.
    noteBookUnit('y', 'words', 50, 250);
    expect(readerWordsOf(book, 'y', undefined, ['en'], 250)).toBeNull();
    expect(wordRatioOf('y')).toBe(0.2);
  });

  it('a stored copy without words uses the catalog’s, else waits for its own count', () => {
    const book = { characters: 1200 };
    expect(readerWordsOf(book, 'lib', 'en', ['en'], 1200)).toBeNull();
    noteBookUnit('lib', 'words', 300, 1200);
    expect(readerWordsOf(book, 'lib', 'en', ['en'], 1200)).toEqual({ ratio: 0.25, total: 300 });
    expect(needsWords(book, 'en', ['en'])).toBe(true);
    expect(needsWords({ ...book, words: 300 }, 'en', ['en'])).toBe(false);
    expect(needsWords(book, 'ja', ['en'])).toBe(false);
    expect(needsWords({ characters: 0 }, 'en', ['en'])).toBe(false);
    expect(needsWords({ characters: 2 }, 'en', ['en'])).toBe(false);
    expect(readerWordsOf({ characters: 2, words: 1 }, 'p', 'en', ['en'], 2)).toBeNull();
  });
});

describe('the offline Library’s unit', () => {
  const unit = (book: Partial<CatalogBook>, data: Partial<OfflineData> = {}) =>
    offlineUnitOf({ libraries: [{ id: 'l', language: 'ja' }], ...data } as OfflineData)({
      libraryId: 'l',
      ...book
    } as CatalogBook);

  it('follows the book’s own language, whatever library it is in', () => {
    expect(unit({ language: 'en' })).toBe('words');
    expect(unit({ language: 'ja' })).toBe('chars');
    expect(unit({ language: 'en' }, { wordLanguages: [] })).toBe('chars');
    expect(unit({ language: null })).toBe('chars');
    expect(unit({ language: null }, { unknownLanguage: 'en' })).toBe('words');
    expect(unit({ language: 'en', charCountEstimated: true })).toBe('chars');
    // Next to no text: pictures. Not counted yet: by its language.
    expect(unit({ language: 'en', charCount: 2 })).toBe('chars');
    expect(unit({ language: 'en', charCount: 131 })).toBe('words');
    expect(unit({ language: 'en', charCount: null })).toBe('words');
  });

  it('keeps the stored unit of a copy from before languages were sent', () => {
    expect(unit({ countUnit: 'words' })).toBe('words');
    expect(unit({})).toBe('chars');
  });
});

describe('offline length sort', () => {
  const book = (id: string, charCount: number | null, wordCount?: number | null) =>
    ({ id, charCount, wordCount }) as unknown as CatalogBook;
  const books = [
    book('ja-long', 9000),
    book('en-short', 600, 100),
    book('ja-short', 1000),
    book('en-long', 6000, 1000),
    book('ja-none', null),
    book('en-uncounted', 700, null)
  ];
  const order = (dir: 'asc' | 'desc') =>
    [...books].sort(bookComparator({ key: 'chars', dir })).map((b) => b.id);

  it('puts character books first, then word books, in both directions', () => {
    expect(order('asc')).toEqual([
      'en-uncounted',
      'ja-short',
      'ja-long',
      'en-short',
      'en-long',
      'ja-none'
    ]);
    expect(order('desc').slice(0, 4)).toEqual(['ja-long', 'ja-short', 'en-uncounted', 'en-long']);
  });
});
