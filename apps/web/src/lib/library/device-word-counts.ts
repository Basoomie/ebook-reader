/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { database } from '$lib/data/store';
import { countHtmlWords } from '$lib/functions/file-loaders/epub/count-epub';
import { logger } from '$lib/data/logger';
import { unitOfLanguage, wordCountLanguages$ } from './count-unit';

/**
 * English library part G (the user's answer of 2026-12-03): books stored on this device whose
 * own language tag counts in words get their word count once, from the stored text, in the
 * background. Never while a book is open in the reader (the pass waits), one book per idle
 * moment, and a failure only leaves that book without words (it shows "Counting…").
 */

let running = false;

function inReader(): boolean {
  return typeof location !== 'undefined' && /^\/b(\/|$)/.test(location.pathname);
}

function idle(): Promise<void> {
  return new Promise((resolve) => {
    const w = globalThis as typeof globalThis & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof w.requestIdleCallback === 'function') {
      w.requestIdleCallback(() => resolve(), { timeout: 5000 });
    } else {
      setTimeout(resolve, 200);
    }
  });
}

/** Waits until no book is open in the reader (checked every few seconds). */
async function outsideReader(): Promise<void> {
  while (inReader()) await new Promise((r) => setTimeout(r, 5000));
}

/**
 * Whether a stored book still needs its word count. A book without text (a picture book's
 * entry, read in the picture reader; a placeholder) has no words to count and gets none.
 */
export function needsWordCount(
  book: { words?: number; language?: string; elementHtml?: string },
  languages: readonly string[]
): boolean {
  return (
    typeof book.words !== 'number' &&
    !!book.elementHtml &&
    unitOfLanguage(book.language ?? 'ja', languages) === 'words'
  );
}

/**
 * One stored book's words, counted in an idle moment and kept with it; undefined when they can't
 * be counted. The reader asks for the open book when its language counts in words and its copy
 * has no word count (its own tag says another language, or it was marked). Never rejects.
 */
export async function countWordsOf(id: number): Promise<number | undefined> {
  await idle();
  try {
    const db = await database.db;
    const book = await db.get('data', id);
    if (!book || typeof book.words === 'number') return book?.words;
    // A book without text (a picture book's entry) has no words to count.
    if (!book.elementHtml) return undefined;
    const words = countHtmlWords(book.elementHtml, document);
    // Read again inside the write so a change made meanwhile is kept.
    const tx = db.transaction('data', 'readwrite');
    const current = await tx.store.get(id);
    if (current && typeof current.words !== 'number') {
      await tx.store.put({ ...current, words });
    }
    await tx.done;
    return words;
  } catch (error) {
    logger.warn(`Word counts: book ${id} not counted: ${(error as Error)?.message ?? error}`);
    return undefined;
  }
}

/** Counts the words of the stored books that need them. Safe to call more than once. */
export async function fillDeviceWordCounts(): Promise<void> {
  if (running || typeof document === 'undefined') return;
  running = true;
  try {
    const db = await database.db;
    const languages = wordCountLanguages$.getValue();
    // Only the keys and languages first, so no book's text is held longer than its count.
    const todo: number[] = [];
    let cursor = await db.transaction('data').store.openCursor();
    while (cursor) {
      const book = cursor.value;
      if (needsWordCount(book, languages)) {
        todo.push(book.id);
      }
      cursor = await cursor.continue();
    }
    for (const id of todo) {
      await outsideReader();
      await countWordsOf(id);
    }
  } catch (error) {
    logger.warn(`Word counts: not started: ${(error as Error)?.message ?? error}`);
  } finally {
    running = false;
  }
}

/** Starts the pass, and again whenever the languages that count in words change. */
export function startDeviceWordCounts(): void {
  let last = '';
  wordCountLanguages$.subscribe((languages) => {
    const key = JSON.stringify(languages);
    if (key === last) return;
    last = key;
    void fillDeviceWordCounts();
  });
}
