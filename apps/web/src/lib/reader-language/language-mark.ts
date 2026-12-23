/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { LibraryApi } from '$lib/library/api';
import { getLibraryStore } from '$lib/library/library-db';
import type { SyncEngine } from '$lib/sync/sync-engine';
import { tagLanguage } from './book-language';

/**
 * The language the user marked a book with (docs/design/reader-languages.md section 16): record
 * kind "book-language", id = the server's book id, data { language } or { language: null } for
 * none. It decides the book's language above everything else. The server saves it to Calibre.
 */
export const BOOK_LANGUAGE_KIND = 'book-language';

/** Undefined: never marked. Null: the user took its language away (in Calibre). */
export async function getLanguageMark(
  engine: SyncEngine,
  bookId: string
): Promise<string | null | undefined> {
  const record = await engine.get(BOOK_LANGUAGE_KIND, bookId);
  if (!record || record.deletedAt !== null) return undefined;
  const language = record.data?.language;
  return typeof language === 'string' ? tagLanguage(language) : null;
}

/** Throws when it could not be saved. */
export async function setLanguageMark(
  engine: SyncEngine,
  bookId: string,
  language: string | null
): Promise<void> {
  if (!(await engine.put(BOOK_LANGUAGE_KIND, bookId, { language }, { bookId }))) {
    throw new Error('Could not save the book’s language');
  }
}

/** Where a mark stands: in Calibre, on its way, or why not (the server's book-marks.ts). */
export interface MarkStanding {
  state: 'in_calibre' | 'waiting' | 'not_written' | 'reader_only' | 'no_answer';
  reason: string | null;
  /** not_written: the server tries again by itself. */
  again?: boolean;
}

const ANSWER_WITHIN_SECONDS = 5;

/** Never throws: without the server's answer the mark still waits on this device. */
export async function markStanding(bookId: string, language: string): Promise<MarkStanding> {
  try {
    const connection = await getLibraryStore().getConnection();
    if (!connection) return { state: 'no_answer', reason: null };
    const api = new LibraryApi(connection.serverUrl, connection.token, ANSWER_WITHIN_SECONDS);
    const { language: marked, ...standing } = await api.languageMark(bookId);
    // The server hasn't heard of this mark yet.
    return marked === language || standing.state === 'reader_only'
      ? standing
      : { state: 'waiting', reason: null };
  } catch {
    return { state: 'no_answer', reason: null };
  }
}

/** The standing in words. */
export function standingWords(standing: MarkStanding | null): string {
  if (!standing) return 'Checking Calibre…';
  const { state, reason, again } = standing;
  if (state === 'in_calibre') return 'Saved in Calibre.';
  if (state === 'reader_only') return 'This book isn’t in Calibre, so only the reader keeps it.';
  if (state === 'no_answer')
    return 'Kept on this device. It goes to Calibre once the server can be reached.';
  if (state === 'not_written')
    return `Not in Calibre${reason ? `: ${reason.replace(/\.$/, '')}` : ''}. The reader uses it all the same${again ? ', and it is tried again within the hour' : ''}.`;
  return reason ? `Not in Calibre yet: ${reason.replace(/\.$/, '')}.` : 'Being saved to Calibre…';
}
