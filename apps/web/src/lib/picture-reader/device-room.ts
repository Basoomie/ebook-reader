/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { PictureBook } from './picture-db';

/**
 * "Room on this device" (docs/design/picture-reader.md 1.12, 5.3; decided by the user: "Ask
 * me"): when a picture book does not fit, the app says how much it needs and lists what is
 * saved here with a Remove button each. It never removes a book itself.
 */

export interface RoomBook {
  bookId: string;
  title: string;
  localId: number;
}

export interface RoomRow extends RoomBook {
  /** The book's pages stored here (picture reader), in bytes; 0 when it has none. */
  pages: number;
  /** Its downloaded audio stored here; 0 when it has none. */
  audio: number;
  /**
   * Its copy for the text reader: about the size of the library's file. 0 for a picture book
   * without such a copy; null while the size is not known (the server was not asked yet, or
   * can't be reached).
   */
  text: number | null;
  /** What is known of the three, added up (the list is sorted by it). */
  known: number;
}

/** One row per library book saved on this device, the largest first. */
export function roomRows(
  books: readonly RoomBook[],
  pictures: readonly PictureBook[],
  audio: readonly { bookId: string; bytesDone: number }[],
  fileSizes: ReadonlyMap<string, number | null>
): RoomRow[] {
  const pictureOf = new Map(pictures.map((p) => [p.bookId, p]));
  const audioOf = new Map(audio.map((a) => [a.bookId, a.bytesDone]));
  const seen = new Set<string>();
  const rows: RoomRow[] = [];
  for (const book of books) {
    if (seen.has(book.bookId)) continue;
    seen.add(book.bookId);
    const picture = pictureOf.get(book.bookId);
    const hasTextCopy = !picture || picture.textCopy === true;
    const text = hasTextCopy ? (fileSizes.get(book.bookId) ?? null) : 0;
    const pages = picture?.bytesDone ?? 0;
    const sound = audioOf.get(book.bookId) ?? 0;
    rows.push({ ...book, pages, audio: sound, text, known: pages + sound + (text ?? 0) });
  }
  return rows.sort((a, b) => b.known - a.known || a.title.localeCompare(b.title));
}

/** The book ids whose file size the list still has to ask the server for. */
export function sizesToAsk(
  books: readonly RoomBook[],
  pictures: readonly PictureBook[],
  fileSizes: ReadonlyMap<string, number | null>
): string[] {
  const pictureOf = new Map(pictures.map((p) => [p.bookId, p]));
  return [...new Set(books.map((b) => b.bookId))].filter((id) => {
    if (fileSizes.has(id)) return false;
    const picture = pictureOf.get(id);
    return !picture || picture.textCopy === true;
  });
}
