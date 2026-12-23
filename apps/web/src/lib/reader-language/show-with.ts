/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { SyncEngine } from '$lib/sync/sync-engine';
import { tagLanguage } from './book-language';

/**
 * "Show with another language's settings" (docs/design/reader-languages.md section 5): record
 * kind "book-show-with", id = the server's book id, data { language } or { language: null } for
 * the book's own. It changes only the look, and is never sent to Calibre.
 */
export const BOOK_SHOW_WITH_KIND = 'book-show-with';

export async function getShowWith(engine: SyncEngine, bookId: string): Promise<string | null> {
  const record = (await engine.getForBook(bookId)).find(
    (r) => r.kind === BOOK_SHOW_WITH_KIND && r.id === bookId && r.deletedAt === null
  );
  const language = record?.data?.language;
  return typeof language === 'string' ? tagLanguage(language) : null;
}

/** Throws when it could not be saved. */
export async function setShowWith(
  engine: SyncEngine,
  bookId: string,
  language: string | null
): Promise<void> {
  if (!(await engine.put(BOOK_SHOW_WITH_KIND, bookId, { language }, { bookId }))) {
    throw new Error('Could not save what this book is shown with');
  }
}
