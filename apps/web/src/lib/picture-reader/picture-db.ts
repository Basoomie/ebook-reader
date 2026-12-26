/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  partKey,
  partsOf,
  type ContentsEntry,
  type PageDirection,
  type Part,
  type PartKind,
  type StoredPage,
  type TextBlock
} from './page-list';
import { isPageText, type StoredPageText } from './page-text';

/**
 * Picture books on this device (docs/design/picture-reader.md 5.3): each book's page list and
 * every page as a record of its own, so opening a book reads the list and the pages near the
 * place and nothing else (today's book store keeps a whole book in one record that is read
 * whole at every open: 1.5 GB of memory for a 739 MB volume, measured 2026-12-23).
 *
 * Its own IndexedDB database (as `ttsu-library`, `ttsu-audio-offline`), so an older build of
 * the app never meets a schema it doesn't know. IndexedDB because it is the only storage a
 * page has over plain http too.
 *
 * The book's entry in today's `books` store stays (title, cover, no text, no pictures), so
 * "On this device", "Remove from this device" and Continue reading work through the code
 * they use today; `localId` is that entry's key.
 */
export const PICTURE_DB_NAME = 'ttsu-picture-books';

/** Why a download stopped without finishing (shown on the book page and in the reader). */
export type PageCopyError =
  /** The connection was lost, or the server stopped answering (continues by itself). */
  | 'network'
  /** The book's file can't be found on the server any more. */
  | 'missing'
  /** The device has no room for the rest. */
  | 'space'
  /** Any other answer from the server. */
  | 'server';

export interface PictureBookPlace {
  /** The page being read, from 0. */
  page: number;
  savedAt: number;
}

/** One picture book on this device. Keyed by the library's book id. */
export interface PictureBook {
  bookId: string;
  /** Its entry in the `books` store (the id `/b?id=` opens). */
  localId: number;
  /** The library's title when it was opened. */
  title: string;
  /** The page list's version on the server. */
  version: string;
  /** The direction the file states, or null when it states none. */
  direction: PageDirection | null;
  pages: StoredPage[];
  contents: ContentsEntry[];
  /** The parts the list is made of, and their bytes. */
  parts: number;
  size: number;
  /** Of those, the parts stored here. */
  partsDone: number;
  bytesDone: number;
  complete: boolean;
  /** How the last run ended without finishing (null: running, finished or never stopped). */
  stoppedBy: 'user' | 'error' | null;
  error: PageCopyError | null;
  /** 'space': the bytes that were still missing. */
  bytesNeeded: number | null;
  place: PictureBookPlace | null;
  /**
   * The book's entry still holds a copy made by the text reader (its text and pictures). It
   * goes once every page has arrived.
   */
  textCopy?: boolean;
  /** The time of the newest place of another device the reader has already offered. */
  offeredAt?: number;
  startedAt: number;
  completedAt: number | null;
  /** When the list was last taken from the server. */
  listAt: number;
}

/** A stored part: a picture, or a text page's words. */
export type StoredPart = Blob | { blocks: TextBlock[] };

type PartRow = [bookId: string, kind: PartKind | typeof TEXT_ROW, crc32: number, bytes: number];

/**
 * The row of a book's text over its pages (page-text.ts): kept among the book's parts, so it
 * goes with them ("Remove from this device", a new page list), and is no part of the list.
 */
const TEXT_ROW = 'x';
const textRow = (bookId: string): PartRow => [bookId, TEXT_ROW, 0, 0];
const isPart = (row: PartRow): row is [string, PartKind, number, number] => row[1] !== TEXT_ROW;

interface PictureDbSchema extends DBSchema {
  books: { key: string; value: PictureBook; indexes: { localId: number } };
  parts: { key: PartRow; value: StoredPart | StoredPageText };
}

export function createPictureDb(name = PICTURE_DB_NAME) {
  return openDB<PictureDbSchema>(name, 1, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const books = db.createObjectStore('books', { keyPath: 'bookId' });
        books.createIndex('localId', 'localId');
        db.createObjectStore('parts');
      }
    }
  });
}

const rowOf = (bookId: string, part: Pick<Part, 'kind' | 'crc32' | 'bytes'>): PartRow => [
  bookId,
  part.kind,
  part.crc32,
  part.bytes
];

function partsRange(bookId: string): IDBKeyRange {
  return IDBKeyRange.bound([bookId], [bookId, []]);
}

/** What a book's list needs and what of it is stored, counted from the stored keys. */
export function countParts(
  pages: readonly StoredPage[],
  stored: ReadonlySet<string>
): Pick<PictureBook, 'parts' | 'size' | 'partsDone' | 'bytesDone'> {
  const parts = partsOf(pages);
  let size = 0;
  let partsDone = 0;
  let bytesDone = 0;
  for (const part of parts) {
    size += part.bytes;
    if (stored.has(partKey(part))) {
      partsDone += 1;
      bytesDone += part.bytes;
    }
  }
  return { parts: parts.length, size, partsDone, bytesDone };
}

export class PictureStore {
  private dbPromise: Promise<IDBPDatabase<PictureDbSchema>> | undefined;

  constructor(private readonly open: () => Promise<IDBPDatabase<PictureDbSchema>>) {}

  private get db() {
    this.dbPromise ??= this.open();
    return this.dbPromise;
  }

  async get(bookId: string): Promise<PictureBook | undefined> {
    return (await this.db).get('books', bookId);
  }

  async getByLocalId(localId: number): Promise<PictureBook | undefined> {
    if (!Number.isFinite(localId)) return undefined;
    return (await this.db).getFromIndex('books', 'localId', localId);
  }

  async getAll(): Promise<PictureBook[]> {
    return (await this.db).getAll('books');
  }

  /** The `books` store ids of every picture book here (the door's list). */
  async localIds(): Promise<number[]> {
    return (await this.getAll()).map((book) => book.localId);
  }

  async put(book: PictureBook): Promise<void> {
    await (await this.db).put('books', book);
  }

  /**
   * Changes the stored record by what it holds now, in one transaction (two writers, the
   * reader saving its place and the download counting a part, never undo each other).
   * Resolves to the new record, or undefined when the book is not here.
   */
  async update(
    bookId: string,
    change: (book: PictureBook) => PictureBook
  ): Promise<PictureBook | undefined> {
    const tx = (await this.db).transaction('books', 'readwrite');
    const old = await tx.store.get(bookId);
    if (!old) {
      await tx.done;
      return undefined;
    }
    const next = change(old);
    await tx.store.put(next);
    await tx.done;
    return next;
  }

  async getPart(bookId: string, part: Pick<Part, 'kind' | 'crc32' | 'bytes'>) {
    return (await this.db).get('parts', rowOf(bookId, part)) as Promise<StoredPart | undefined>;
  }

  /** The book's text over its pages as last taken from the server, if it is here. */
  async getText(bookId: string): Promise<StoredPageText | undefined> {
    const value = await (await this.db).get('parts', textRow(bookId));
    return isPageText(value) ? (value as StoredPageText) : undefined;
  }

  /** Keeps the book's text over its pages; not kept when the book is not here. */
  async putText(bookId: string, text: StoredPageText): Promise<void> {
    const tx = (await this.db).transaction(['books', 'parts'], 'readwrite');
    if (await tx.objectStore('books').getKey(bookId)) {
      await tx.objectStore('parts').put(text, textRow(bookId));
    }
    await tx.done;
  }

  /** The keys (`partKey`) of the book's stored parts. */
  async storedKeys(bookId: string): Promise<Set<string>> {
    const rows = await (await this.db).getAllKeys('parts', partsRange(bookId));
    return new Set(
      rows.filter(isPart).map(([, kind, crc32, bytes]) => partKey({ kind, crc32, bytes }))
    );
  }

  /**
   * Stores a part and counts it on the book's record, in one transaction: a stop loses at
   * most the part being fetched. Resolves to the record as stored, or undefined when the
   * book was removed meanwhile (the part is then not kept).
   */
  async putPart(bookId: string, part: Part, value: StoredPart): Promise<PictureBook | undefined> {
    const tx = (await this.db).transaction(['books', 'parts'], 'readwrite');
    const books = tx.objectStore('books');
    const parts = tx.objectStore('parts');
    const book = await books.get(bookId);
    if (!book) {
      await tx.done;
      return undefined;
    }
    const row = rowOf(bookId, part);
    const had = (await parts.getKey(row)) !== undefined;
    // Only a part of the list as it is now is counted (the list may have changed meanwhile).
    const listed = partsOf(book.pages).some((p) => partKey(p) === partKey(part));
    if (!listed) {
      await tx.done;
      return book;
    }
    try {
      await parts.put(value, row);
      const next: PictureBook = had
        ? book
        : { ...book, partsDone: book.partsDone + 1, bytesDone: book.bytesDone + part.bytes };
      if (!had) await books.put(next);
      await tx.done;
      return next;
    } catch (error) {
      // Why the transaction stopped (a full device) is its own error; a request of it only
      // says "aborted". Nobody else waits for the transaction's end.
      tx.done.catch(() => undefined);
      throw tx.error ?? error;
    }
  }

  /**
   * Puts a new list in the book's record: parts the new list still names stay, the others
   * are deleted, and the counts are taken again from what is stored.
   */
  async replaceList(
    bookId: string,
    list: Pick<PictureBook, 'version' | 'direction' | 'pages' | 'contents' | 'listAt'>,
    /** The place for the new list, from the record as it is now (never from an older read). */
    placeOf: (book: PictureBook) => PictureBookPlace | null
  ): Promise<PictureBook | undefined> {
    const tx = (await this.db).transaction(['books', 'parts'], 'readwrite');
    const books = tx.objectStore('books');
    const parts = tx.objectStore('parts');
    const book = await books.get(bookId);
    if (!book) {
      await tx.done;
      return undefined;
    }
    const wanted = new Set(partsOf(list.pages).map(partKey));
    const stored = new Set<string>();
    for (const row of await parts.getAllKeys(partsRange(bookId))) {
      // The text over the pages belongs to the old list's page numbers: it goes with it.
      const key = isPart(row) ? partKey({ kind: row[1], crc32: row[2], bytes: row[3] }) : '';
      if (key && wanted.has(key)) stored.add(key);
      else await parts.delete(row);
    }
    const counts = countParts(list.pages, stored);
    const next: PictureBook = {
      ...book,
      ...list,
      ...counts,
      place: placeOf(book),
      complete: counts.partsDone === counts.parts,
      completedAt: counts.partsDone === counts.parts ? (book.completedAt ?? list.listAt) : null
    };
    await books.put(next);
    await tx.done;
    return next;
  }

  /** The record and every part of the book. */
  async delete(bookId: string): Promise<void> {
    const tx = (await this.db).transaction(['books', 'parts'], 'readwrite');
    await Promise.all([
      tx.objectStore('parts').delete(partsRange(bookId)),
      tx.objectStore('books').delete(bookId),
      tx.done
    ]);
  }

  /** Stored parts of the book (test aid). */
  async partCount(bookId: string): Promise<number> {
    const rows = await (await this.db).getAllKeys('parts', partsRange(bookId));
    return rows.filter(isPart).length;
  }
}

let shared: PictureStore | undefined;

/** The app's store of picture books (browser only). */
export function getPictureStore(): PictureStore {
  shared ??= new PictureStore(() => createPictureDb());
  return shared;
}
