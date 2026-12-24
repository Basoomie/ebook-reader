/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
import { decideLanguage, pageLang, type BookLanguage } from './book-language';
import type { BookLanguageStore } from './book-language-db';
import { textLanguage } from './text-language';

/**
 * The open book's language, worked out as it opens (docs/design/reader-languages.md section
 * 14). It never waits for the server and never fails: without an answer a book opens by the
 * tag stored with it, as before.
 */
export interface OpenedLanguage extends BookLanguage {
  /** For `<html lang>`. */
  lang: string;
  /** "Show with": another language whose settings this book is shown with. */
  showWith: string | null;
  /** The server's id of the book, null when it doesn't know it. */
  bookId: string | null;
}

export type LanguageBook = Pick<
  BooksDbBookData,
  'id' | 'title' | 'elementHtml' | 'language' | 'languageMissing'
>;

export interface OpenedLanguageDeps {
  notes: Pick<BookLanguageStore, 'get' | 'note'>;
  bookId(localId: number, title: string): Promise<string | null>;
  /** Calibre's languages of the book as this device last heard them; undefined when it hasn't. */
  calibreLanguages(localId: number): Promise<readonly string[] | undefined>;
  /** The user's mark from the synced records; undefined when the book was never marked. */
  mark(bookId: string): Promise<string | null | undefined>;
  /** Makes a mark kept on this device a synced one. */
  saveMark(bookId: string, language: string): Promise<void>;
  /** "Show with" from the synced records. */
  showWith(bookId: string): Promise<string | null>;
  /** The setting "Books with no known language". */
  unknown(): string;
  /** The book's text as a page nothing is loaded for. */
  parse(html: string): Node;
  warn(message: string): void;
}

export async function openedLanguage(
  book: LanguageBook,
  deps: OpenedLanguageDeps
): Promise<OpenedLanguage> {
  const or = async <T>(what: string, answer: () => Promise<T>, otherwise: T): Promise<T> => {
    try {
      return await answer();
    } catch (error) {
      deps.warn(`Book language: ${what}: ${(error as Error)?.message ?? error}`);
      return otherwise;
    }
  };

  const [bookId, calibre, note] = await Promise.all([
    or('the book’s id', () => deps.bookId(book.id, book.title), null),
    or('Calibre’s tag', () => deps.calibreLanguages(book.id), undefined),
    or('this device’s notes', () => deps.notes.get(book.id), undefined)
  ]);

  const text = await or(
    'the text',
    async () => {
      const size = book.elementHtml.length;
      if (note?.text !== undefined && note.size === size) return note.text;
      const proven = textLanguage(deps.parse(book.elementHtml));
      await or('saving', () => deps.notes.note(book.id, { size, text: proven }), undefined);
      return proven;
    },
    null
  );
  const showWith = bookId
    ? await or('show with', () => deps.showWith(bookId), null)
    : (note?.showWith ?? null);

  let mark = bookId ? await or('the mark', () => deps.mark(bookId), undefined) : note?.mark;
  if (bookId && mark === undefined && note?.mark) {
    // Marked before the server knew the book.
    const { mark: kept } = note;
    mark = kept;
    await or('saving the mark', () => deps.saveMark(bookId, kept), undefined);
  }

  const file = book.languageMissing ? undefined : book.language;
  const decided = decideLanguage({ mark, calibre, file, text, unknown: deps.unknown() });
  return { ...decided, lang: pageLang(decided.language, file), showWith, bookId };
}
