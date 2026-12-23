/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/**
 * What this device worked out or was told about its books' languages
 * (docs/design/reader-languages.md section 14), kept apart from the books themselves, so no
 * book's own record is rewritten for it.
 */
export interface BookLanguageNote {
  /** Key of the book in the local `books.data` store. */
  localId: number;
  /** The length of the text that was read: another copy under the same id is read again. */
  size?: number;
  /** What that text proves; missing until it was read. */
  text?: 'ja' | 'en' | null;
  /** "Show with", only for a book the server doesn't know (else it is a synced record). */
  showWith?: string | null;
  /** The language the user marked it with, until the server knows the book. */
  mark?: string;
}

interface Schema extends DBSchema {
  books: { key: number; value: BookLanguageNote };
}

export class BookLanguageStore {
  private opened: Promise<IDBPDatabase<Schema>> | undefined;

  constructor(private readonly name = 'ttsu-book-languages') {}

  private get db() {
    this.opened ??= openDB<Schema>(this.name, 1, {
      upgrade(db) {
        db.createObjectStore('books', { keyPath: 'localId' });
      }
    });
    return this.opened;
  }

  async get(localId: number): Promise<BookLanguageNote | undefined> {
    return (await this.db).get('books', localId);
  }

  /** Changes these fields of the book's note; the others stay. */
  async note(localId: number, change: Omit<BookLanguageNote, 'localId'>): Promise<void> {
    const tx = (await this.db).transaction('books', 'readwrite');
    const old = await tx.store.get(localId);
    await tx.store.put({ ...old, ...change, localId });
    await tx.done;
  }
}
