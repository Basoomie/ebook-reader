/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { logger } from '$lib/data/logger';
import { unknownBookLanguage$ } from '$lib/data/store';
import { getLibraryStore } from '$lib/library/library-db';
import { getOfflineStore } from '$lib/library/offline/offline-db';
import { bookIdForLocalBook, getSyncEngine } from '$lib/sync/sync-service';
import { BookLanguageStore } from './book-language-db';
import { getLanguageMark, setLanguageMark } from './language-mark';
import { openedLanguage, type LanguageBook, type OpenedLanguage } from './opened-language';
import { getShowWith, setShowWith } from './show-with';

/** The browser's side of opened-language.ts. */
const notes = new BookLanguageStore();

/** Calibre's languages of a book here: the offline Library's copy, else as it was opened. */
async function calibreLanguages(localId: number): Promise<readonly string[] | undefined> {
  const [link, ...others] = await getLibraryStore().getLinksForLocalId(localId);
  // An upload's languages are its own file's, which the reader has already.
  if (!link || others.length || link.sourceKind === 'upload') return undefined;
  const copy = await getOfflineStore().get(link.bookId);
  return copy?.book.languages ?? link.languages;
}

/** Never rejects. */
export function openBookLanguage(book: LanguageBook): Promise<OpenedLanguage> {
  return openedLanguage(book, {
    notes,
    bookId: bookIdForLocalBook,
    calibreLanguages,
    mark: async (bookId) => getLanguageMark(await getSyncEngine(), bookId),
    saveMark: async (bookId, language) => setLanguageMark(await getSyncEngine(), bookId, language),
    showWith: async (bookId) => getShowWith(await getSyncEngine(), bookId),
    unknown: () => unknownBookLanguage$.getValue(),
    parse: (html) => {
      // A template's content loads no picture and runs nothing.
      const template = document.createElement('template');
      template.innerHTML = html;
      return template.content;
    },
    warn: (message) => logger.warn(message)
  });
}

/** Saves "Show with" for the book (null: its own language's settings). Throws when not saved. */
export async function saveShowWith(
  book: { localId: number; bookId: string | null },
  language: string | null
): Promise<void> {
  if (book.bookId) await setShowWith(await getSyncEngine(), book.bookId, language);
  else await notes.note(book.localId, { showWith: language });
}

/** Marks the book's language; the server saves it to Calibre. Throws when not saved. */
export async function saveLanguageMark(
  book: { localId: number; bookId: string | null },
  language: string
): Promise<void> {
  if (book.bookId) await setLanguageMark(await getSyncEngine(), book.bookId, language);
  else await notes.note(book.localId, { mark: language });
}
