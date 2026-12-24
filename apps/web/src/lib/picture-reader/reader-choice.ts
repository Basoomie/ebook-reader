/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { SyncEngine } from '$lib/sync/sync-engine';

/**
 * "This book opens in" (docs/design/picture-reader.md section 4): record kind "book-reader",
 * id = the server's book id, data { reader }. Synced like the book's other switches; a book
 * without a record is Automatic.
 *
 * Package 1 stop 2: the rule that reads a book's own pages is not asked yet, so Automatic
 * opens every book in today's reader, exactly as before. Only a book whose own switch says
 * Picture reader opens there.
 */
export const BOOK_READER_KIND = 'book-reader';

export const BOOK_READERS = ['auto', 'pictures', 'text'] as const;
export type BookReader = (typeof BOOK_READERS)[number];

export const BOOK_READER_LABELS: Record<BookReader, string> = {
  auto: 'Automatic',
  pictures: 'Picture reader',
  text: 'Text reader'
};

/** What each choice does, in the choice dialog. */
export const BOOK_READER_HINTS: Record<BookReader, string> = {
  auto: 'Automatic opens it in the text reader.',
  pictures: 'One page at a time, for manga and picture books. Its pages are saved on this device.',
  text: 'The text reader, as every book opened before.'
};

export function bookReaderOf(value: unknown): BookReader {
  return BOOK_READERS.includes(value as BookReader) ? (value as BookReader) : 'auto';
}

/** The book's own choice ('auto' when it has none). */
export async function getBookReader(engine: SyncEngine, bookId: string): Promise<BookReader> {
  const record = (await engine.getForBook(bookId)).find(
    (r) => r.kind === BOOK_READER_KIND && r.id === bookId && r.deletedAt === null
  );
  return bookReaderOf(record?.data?.reader);
}

/** Throws when it could not be saved. */
export async function setBookReader(
  engine: SyncEngine,
  bookId: string,
  reader: BookReader
): Promise<void> {
  if (!(await engine.put(BOOK_READER_KIND, bookId, { reader }, { bookId }))) {
    throw new Error('Could not save which reader this book opens in');
  }
}

/** Whether a book with this choice opens in the picture reader. */
export function opensInPictureReader(choice: BookReader): boolean {
  return choice === 'pictures';
}
