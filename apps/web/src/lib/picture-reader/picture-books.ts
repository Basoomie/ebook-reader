/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { browser } from '$app/environment';
import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
import { logger } from '$lib/data/logger';
import { database, requestPersistentStorage$ } from '$lib/data/store';
import { canEstimateStorage, canPersistStorage } from '$lib/functions/secure-context';
import { LibraryApi } from '$lib/library/api';
import type { LocalBookInfo } from '$lib/library/decide-open';
import { getLibraryStore, type LibraryStore } from '$lib/library/library-db';
import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
import type { OpenTarget } from '$lib/library/open-calibre-book';
import { decideReader, type PictureOpenDeps } from './open-picture-book';
import { PageDownloads } from './page-download';
import { readLastPlace, writeLastPlace } from './last-place';
import { doorIds, noteDoor } from './picture-door';
import { getPictureStore, type PictureBook } from './picture-db';
import {
  bookHasNotes,
  getBookReader,
  hasPictureLabel,
  type AutomaticFacts,
  type BookReader,
  type ReaderDecision
} from './reader-choice';
import type { PagesPassStatus } from './rule-status';
import { isPageText, type StoredPageText } from './page-text';
import { pictureBooksAutomatic$ } from './settings';

/**
 * The app's picture books (docs/design/picture-reader.md 5.3): the download manager with the
 * browser's own fetch, storage and server connection, and what opening, removing and the
 * door read. Unlike downloaded audio this works at a plain http address too: text books are
 * saved there today, and picture books are saved the same way.
 */

function timeoutSeconds(): number {
  return Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0);
}

async function libraryApi(): Promise<LibraryApi> {
  const connection = await getLibraryStore().getConnection();
  if (!connection) throw new Error('This device is not connected to a library server.');
  return new LibraryApi(connection.serverUrl, connection.token, timeoutSeconds());
}

function doorStorage(): Storage | undefined {
  try {
    return browser ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `books` store ids of the picture books here: at once when the door's list is kept,
 * else read from the picture store (picture-door.ts).
 */
export function pictureBookLocalIds(): Set<number> | Promise<Set<number>> {
  return doorIds(doorStorage(), () => getPictureStore().localIds());
}

/**
 * Every page of a book has arrived: a copy today's reader kept of it gives up its text and
 * pictures (the entry, its title and its cover stay), so the book is not stored twice.
 */
async function dropTextCopy(book: PictureBook): Promise<void> {
  const db = await database.db;
  const tx = db.transaction('data', 'readwrite');
  const entry = await tx.store.get(book.localId);
  if (entry?.elementHtml) {
    const next: BooksDbBookData = {
      ...entry,
      elementHtml: '',
      styleSheet: '',
      blobs: {},
      sections: [],
      characters: 0
    };
    delete next.htmlBackup;
    delete next.words;
    await tx.store.put(next);
  }
  await tx.done;
  if (book.textCopy) {
    await getPictureStore().update(book.bookId, (b) => ({ ...b, textCopy: false }));
  }
}

let downloads: PageDownloads | undefined;

/** The app's page downloads (browser only); continues stopped downloads when online. */
export function getPageDownloads(): PageDownloads {
  if (downloads) return downloads;
  const manager = new PageDownloads({
    store: getPictureStore(),
    list: async (bookId, signal) => (await libraryApi()).pages(bookId, { signal }),
    absolute: async (url) => (await libraryApi()).absolute(url),
    fetch: (input, init) => fetch(input, init),
    stallSeconds: timeoutSeconds,
    // "Never give up on a request" (0) still ends the tries after a removal.
    roomWaitSeconds: () => timeoutSeconds() || 30,
    estimate: async () => {
      if (!canEstimateStorage()) return null;
      const { quota, usage } = await navigator.storage.estimate();
      return typeof quota === 'number' && typeof usage === 'number' ? { quota, usage } : null;
    },
    persist: async () => {
      if (!requestPersistentStorage$.getValue() || !canPersistStorage()) return;
      try {
        await navigator.storage.persist();
      } catch {
        // no-op, as when a book is opened
      }
    },
    finished: async (book) => {
      try {
        await dropTextCopy(book);
      } catch (error) {
        logger.warn(`Picture books: the old copy stays: ${(error as Error)?.message ?? error}`);
      }
    },
    now: () => Date.now(),
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    log: (message) => logger.warn(message)
  });
  if (browser) window.addEventListener('online', () => manager.onOnline());
  downloads = manager;
  return manager;
}

/** How much of the book is stored here, by size, in whole percent (100 only when complete). */
export function savedPercent(book: Pick<PictureBook, 'size' | 'bytesDone' | 'complete'>): number {
  if (book.complete) return 100;
  if (!(book.size > 0)) return 0;
  return Math.min(99, Math.floor((book.bytesDone / book.size) * 100));
}

/** The book's pages on this device, or null (never throws). */
export async function storedPictureBook(bookId: string): Promise<PictureBook | null> {
  try {
    return (await getPictureStore().get(bookId)) ?? null;
  } catch (error) {
    logger.warn(`Picture books: ${(error as Error)?.message ?? error}`);
    return null;
  }
}

/** Removes the book's pages from this device (stops a running download first). Never throws. */
export async function removePictureBook(bookId: string): Promise<void> {
  // "Remove from this device" forgets the page the book left the picture reader at too.
  writeLastPlace(doorStorage(), bookId, null);
  try {
    const here = await getPictureStore().get(bookId);
    if (!here) return;
    await getPageDownloads().remove(bookId);
    noteDoor(doorStorage(), here.localId, false);
  } catch (error) {
    logger.warn(`Picture books: not removed: ${(error as Error)?.message ?? error}`);
  }
}

/** The book's own "This book opens in" ('auto' when it has none or it can't be read). */
export async function bookReaderOf(bookId: string): Promise<BookReader> {
  try {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    return await getBookReader(await getSyncEngine(), bookId);
  } catch {
    return 'auto';
  }
}

/** The book's text over its pages as this device keeps it (page-text.ts). */
export async function storedPageText(bookId: string): Promise<StoredPageText | undefined> {
  try {
    return await getPictureStore().getText(bookId);
  } catch {
    return undefined;
  }
}

/**
 * Asks the server for the book's text over its pages and keeps it with the book's pages.
 * Undefined when it can't be asked (offline): what the device keeps stays as it is.
 */
export async function refreshPageText(
  bookId: string,
  signal?: AbortSignal
): Promise<StoredPageText | undefined> {
  try {
    const answer = await (await libraryApi()).pageText(bookId, { signal });
    if (!isPageText(answer)) return undefined;
    const kept: StoredPageText = { ...answer, fetchedAt: Date.now() };
    await getPictureStore().putText(bookId, kept);
    return kept;
  } catch {
    return undefined;
  }
}

/** How far the server is with looking at the library's books; null when it can't be asked. */
export async function pagesPassStatus(): Promise<PagesPassStatus | null> {
  try {
    return await (await libraryApi()).pagesStatus();
  } catch {
    return null;
  }
}

/** The three things the decision reads (also used alone, by what shows the decision). */
const decisionDeps: Pick<PictureOpenDeps, 'reader' | 'ruleOn' | 'hasNotes'> = {
  // Rejects when the choice can't be read (the decision is then 'unknown').
  reader: async (bookId) => {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    return getBookReader(await getSyncEngine(), bookId);
  },
  ruleOn: () => !!pictureBooksAutomatic$.getValue(),
  hasNotes: async (bookId) => {
    const { getSyncEngine } = await import('$lib/sync/sync-service');
    return bookHasNotes(await getSyncEngine(), bookId);
  }
};

/** Where this book opens now (open-picture-book.ts `decideReader`). Never rejects. */
export function readerDecision(book: OpenTarget): Promise<ReaderDecision> {
  return decideReader(book, decisionDeps);
}

/** What "Automatic" knows of a book now, for the words that explain it. Never rejects. */
export async function automaticFacts(
  book: Pick<OpenTarget, 'id' | 'pictureBook' | 'tags'>
): Promise<AutomaticFacts> {
  const ruleOn = decisionDeps.ruleOn();
  const labelled = hasPictureLabel(book.tags);
  let hasNotes: boolean | null = false;
  if (ruleOn && (book.pictureBook === true || (book.pictureBook === undefined && labelled))) {
    hasNotes = await decisionDeps.hasNotes(book.id).catch(() => null);
  }
  return { ruleOn, pictureBook: book.pictureBook, labelled, hasNotes };
}

function toInfo(book: BooksDbBookData | undefined): LocalBookInfo | undefined {
  if (!book) return undefined;
  return {
    id: book.id,
    title: book.title,
    characters: book.characters || 0,
    isPlaceholder: !book.elementHtml,
    storageSource: book.storageSource
  };
}

async function keepCover(api: LibraryApi, bookId: string, localId: number): Promise<void> {
  const cover = await api.coverImage(bookId, new AbortController().signal);
  const db = await database.db;
  const tx = db.transaction('data', 'readwrite');
  const entry = await tx.store.get(localId);
  if (entry && !entry.coverImage) await tx.store.put({ ...entry, coverImage: cover });
  await tx.done;
}

/** What open-picture-book.ts needs, from the browser. */
export function browserPictureDeps(
  api: LibraryApi,
  store: LibraryStore,
  calibreLibraryUuid: (libraryId: string) => Promise<string | null>
): PictureOpenDeps {
  return {
    ...decisionDeps,
    pictures: getPictureStore(),
    removePages: (bookId) => getPageDownloads().remove(bookId),
    startDownload: (bookId) => void getPageDownloads().start(bookId),
    links: store,
    api,
    getLocalBook: async (id) => toInfo(await database.getData(id)),
    getLocalBookByTitle: async (title) => toInfo(await database.getDataByTitle(title)),
    addEntry: async ({ title, language }) => {
      const now = Date.now();
      const entry: Omit<BooksDbBookData, 'id'> = {
        title,
        ...(language ? { language } : {}),
        styleSheet: '',
        elementHtml: '',
        blobs: {},
        hasThumb: false,
        characters: 0,
        sections: [],
        lastBookModified: now,
        lastBookOpen: 0
      };
      const db = await database.db;
      // The key is made by the store (as upsertData does for a new book).
      return db.add('data', entry as BooksDbBookData);
    },
    keepCover: (bookId, localId) =>
      void keepCover(api, bookId, localId).catch((error) =>
        logger.warn(`Picture books: no cover kept: ${(error as Error)?.message ?? error}`)
      ),
    removeEntry: async (localId) => {
      await database.removeBookFromDevice(localId);
    },
    textPlace: async (localId) => {
      const bookmark = await database.getBookmark(localId);
      const fraction =
        typeof bookmark?.progress === 'string'
          ? Number.parseFloat(bookmark.progress)
          : bookmark?.progress;
      if (!bookmark || typeof fraction !== 'number' || !Number.isFinite(fraction)) return null;
      return {
        fraction: Math.min(1, Math.max(0, fraction)),
        savedAt: bookmark.lastBookmarkModified || 0
      };
    },
    setTextPlace: async (localId, fraction) => {
      const entry = await database.getData(localId);
      if (!entry?.elementHtml || !entry.characters) return;
      await database.putBookmark({
        dataId: localId,
        exploredCharCount: Math.round(fraction * entry.characters),
        progress: fraction,
        lastBookmarkModified: Date.now()
      });
    },
    calibreLibraryUuid,
    noteDoor: (localId, here) => noteDoor(doorStorage(), localId, here),
    lastPlace: {
      get: (bookId) => readLastPlace(doorStorage(), bookId),
      set: (bookId, place) => writeLastPlace(doorStorage(), bookId, place)
    },
    now: () => Date.now()
  };
}
