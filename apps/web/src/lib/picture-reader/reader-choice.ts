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
 * "Automatic" (stop 3) follows the rule once it is switched on (Settings › Reader › Picture
 * books, `pictureBooksAutomatic`): a book whose own pages the server calls a picture book
 * opens in the picture reader, unless it has notes or highlights (the picture reader cannot
 * show them yet). With the rule off, as it starts, Automatic opens every book in the text
 * reader, exactly as before. `readerFor` is the whole decision.
 */
export const BOOK_READER_KIND = 'book-reader';

export const BOOK_READERS = ['auto', 'pictures', 'text'] as const;
export type BookReader = (typeof BOOK_READERS)[number];

export const BOOK_READER_LABELS: Record<BookReader, string> = {
  auto: 'Automatic',
  pictures: 'Picture reader',
  text: 'Text reader'
};

/** What each choice does, in the choice dialog ("Automatic": `automaticHint`). */
export const BOOK_READER_HINTS: Record<Exclude<BookReader, 'auto'>, string> = {
  pictures: 'One page at a time, for manga and picture books. Its pages are saved on this device.',
  text: 'The text reader, as every book opened before.'
};

/** What "Automatic" needs to know of a book, each as far as it is known. */
export interface AutomaticFacts {
  /** The rule's switch on this device (null: it could not be read). */
  ruleOn: boolean | null;
  /** The server's word on the book's own pages (undefined: nothing is known yet). */
  pictureBook: boolean | undefined;
  /** Whether the book has notes or highlights (null: they could not be read). */
  hasNotes: boolean | null;
}

/**
 * Where a book opens. 'unknown': Automatic cannot tell now; the book then opens where it last
 * did on this device (its pages are never removed, and no text copy fetched, on a guess).
 */
export type ReaderDecision = 'pictures' | 'text' | 'unknown';

export function readerFor(choice: BookReader, facts: AutomaticFacts): ReaderDecision {
  if (choice !== 'auto') return choice;
  if (facts.ruleOn === false) return 'text';
  if (facts.ruleOn === null) return 'unknown';
  if (facts.pictureBook === false) return 'text';
  if (facts.hasNotes === true) return 'text';
  if (facts.pictureBook === undefined || facts.hasNotes === null) return 'unknown';
  return 'pictures';
}

/** The line under "Automatic" in the choice dialog: what it does for this book, and why. */
export function automaticHint(facts: AutomaticFacts): string {
  if (facts.ruleOn !== true) {
    return 'The text reader, for every book, until “Open picture books in the picture reader” is switched on in Settings › Reader › Picture books.';
  }
  const rule = 'Picture books open in the picture reader, every other book in the text reader.';
  if (facts.pictureBook === false) return `${rule} This book: the text reader.`;
  if (facts.pictureBook === undefined) {
    return `${rule} This book: the text reader for now (the server has not looked at its pages yet).`;
  }
  if (facts.hasNotes === true) {
    return `${rule} This book: the text reader, because it has notes or highlights, which the picture reader cannot show yet.`;
  }
  return `${rule} This book: the picture reader.`;
}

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

/** Whether the book has a note or a highlight (they are made in the text reader). */
export async function bookHasNotes(engine: SyncEngine, bookId: string): Promise<boolean> {
  return (await engine.getForBook(bookId)).some(
    (r) => (r.kind === 'highlight' || r.kind === 'note') && r.deletedAt === null
  );
}
