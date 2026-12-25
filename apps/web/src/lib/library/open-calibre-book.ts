/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { LoadData, LoadedEpub } from '$lib/functions/file-loaders/types';
import { LibraryApiError, type LibraryApi } from '$lib/library/api';
import {
  decideAfterLoad,
  decideBeforeDownload,
  type LocalBookInfo
} from '$lib/library/decide-open';
import type { CalibreLink, LibraryStore } from '$lib/library/library-db';
import type { CatalogBook } from '$lib/library/types';
import type { PictureOpenAnswer } from '$lib/picture-reader/open-picture-book';

/**
 * Opens a Calibre book (WP6, interim option): download the EPUB, run it
 * through the existing import pipeline and keep it like a manual import.
 * Reading data keeps using today's title-based sync. The link to the catalog
 * entry is stored in the separate library database for the later migration.
 */

export interface ExistingBookQuestion {
  title: string;
  localCharacters: number;
  calibreCharacters: number;
}

/** The book's file lacks pages its reading order names. */
export interface MissingPagesQuestion {
  title: string;
  /** Their file names, in the file's order. */
  pages: string[];
}

export interface OpenDeps {
  api: Pick<LibraryApi, 'book' | 'downloadFile'> & Partial<Pick<LibraryApi, 'fileHashes'>>;
  store: Pick<LibraryStore, 'getLink' | 'getLinksForLocalId' | 'putLink' | 'deleteLink'>;
  getLocalBook(id: number): Promise<LocalBookInfo | undefined>;
  getLocalBookByTitle(title: string): Promise<LocalBookInfo | undefined>;
  /** The existing EPUB loader (load-epub.ts) with this device's import settings. */
  loadEpub(file: File): Promise<LoadedEpub>;
  /** Saves a new book exactly like a manual import; returns its local id. */
  saveNewBook(content: LoadData, signal: AbortSignal): Promise<number>;
  /** Calibre's own library UUID for a server library id. */
  calibreLibraryUuid(libraryId: string): Promise<string | null>;
  /** Asked when a book with the same title but a different character count exists. */
  confirmExisting(question: ExistingBookQuestion): Promise<boolean>;
  /** Asked before a book whose file lacks pages is stored here; without it such a book is refused. */
  confirmMissingPages?(question: MissingPagesQuestion): Promise<boolean>;
  /** WP7b: the book the migration linked a local title to (null = none). */
  migratedBookId?(title: string): Promise<string | null>;
  /** WP7b: fills a migrated placeholder with the library copy; returns its local id. */
  fillPlaceholder?(content: LoadData, signal: AbortSignal): Promise<number>;
  /** WP7b: asked before filling a migrated placeholder whose character count differs. */
  confirmPlaceholder?(question: ExistingBookQuestion): Promise<boolean>;
  /**
   * A copy was just stored here or linked to one here: brings the book's whispersync data
   * into this device's rows before the reader opens (whispersync-reader.ts). Never rejects.
   */
  prepareCopy?(copy: NewCopy, signal: AbortSignal): Promise<void>;
  /**
   * Picture reader: asked before anything else. Null for every book that has nothing to do
   * with the picture reader (then nothing here changes); an outcome when the book opens
   * there; `afterText` when a book read there goes back to this reader.
   */
  pictures?(
    book: OpenTarget,
    signal: AbortSignal,
    onStage: (stage: OpenStage) => void
  ): Promise<PictureOpenAnswer | null>;
  now?: () => number;
}

/** A library book's copy on this device, just stored or linked. */
export interface NewCopy {
  bookId: string;
  localId: number;
  title: string;
  /** The file it was imported from (null: linked to a copy made elsewhere, or unknown). */
  fileSha256: string | null;
}

export type OpenStage =
  | { stage: 'download'; loaded: number; total: number | null }
  | { stage: 'prepare' }
  | { stage: 'save' }
  | { stage: 'audiobook' };

export type OpenOutcome =
  | { status: 'opened'; localId: number; how: 'cached' | 'imported' | 'matched' }
  /** `storedLocalId`: cancelled after the copy was stored and linked here (it stays). */
  | { status: 'cancelled'; storedLocalId?: number }
  /** Nothing was changed; `message` tells the user why. */
  | { status: 'refused'; message: string };

function fileNameFor(title: string): string {
  // Only the fallback title when the EPUB has none; keep it a plain name.
  return `${title.replace(/[\\/:*?"<>|]/g, '_') || 'book'}.epub`;
}

/** The book to open; with its authors (when the caller has them) the link keeps them current. */
export type OpenTarget = Pick<CatalogBook, 'id' | 'title'> & {
  authors?: readonly { name: string }[];
  /** The server's word on the book's pages (CatalogBook.pictureBook); only "Automatic" reads it. */
  pictureBook?: boolean;
  /** The book's tags (the cleanup's picture labels among them); only "Automatic" reads them. */
  tags?: readonly string[];
};

const authorNames = (authors: readonly { name: string }[] | undefined) =>
  authors?.map((a) => a.name).filter(Boolean);

/** The current file's hash, or null (an older server, a failure: the check compares text). */
async function fileHashOf(
  deps: OpenDeps,
  bookId: string,
  signal: AbortSignal
): Promise<string | null> {
  if (!deps.api.fileHashes) return null;
  try {
    const { books } = await deps.api.fileHashes([bookId], { signal });
    return books.find((b) => b.id === bookId)?.sha256 ?? null;
  } catch {
    return null;
  }
}

export async function openCalibreBook(
  book: OpenTarget,
  deps: OpenDeps,
  signal: AbortSignal,
  onStage: (stage: OpenStage) => void = () => {}
): Promise<OpenOutcome> {
  // Picture reader: the one branch before the download. A book set to the picture reader
  // opens there; every other book takes the path below, unchanged.
  const pictures = deps.pictures ? await deps.pictures(book, signal, onStage) : null;
  if (!pictures) return openInTextReader(book, deps, signal, onStage);
  if (pictures.outcome) return pictures.outcome;

  // A book set back from the picture reader. Its pages stay until today's reader has its
  // copy: when that copy can't be had now, the book opens from its pages as it did before.
  const textDeps =
    pictures.fillEntry === undefined ? deps : fillingEntry(deps, book.id, pictures.fillEntry);
  let outcome: OpenOutcome;
  try {
    outcome = await openInTextReader(book, textDeps, signal, onStage);
  } catch (error) {
    if (pictures.notOpened && !signal.aborted) return pictures.notOpened();
    throw error;
  }
  if (outcome.status === 'opened') {
    await pictures.afterText?.(outcome.localId).catch(() => {});
  } else {
    await pictures.notOpened?.().catch(() => {});
  }
  return outcome;
}

/**
 * For a book set back from the picture reader: its entry without text (`localId`) counts as
 * this book's own, so the download fills that entry, keeping its id, instead of refusing a
 * title that is taken. Every other title is answered as before.
 */
function fillingEntry(deps: OpenDeps, bookId: string, localId: number): OpenDeps {
  return {
    ...deps,
    migratedBookId: async (title) => {
      const entry = await deps.getLocalBookByTitle(title);
      if (entry?.id === localId) return bookId;
      return deps.migratedBookId ? deps.migratedBookId(title) : null;
    }
  };
}

async function openInTextReader(
  book: OpenTarget,
  deps: OpenDeps,
  signal: AbortSignal,
  onStage: (stage: OpenStage) => void
): Promise<OpenOutcome> {
  const now = deps.now ?? Date.now;
  try {
    // 1. Already on this device?
    const link = await deps.store.getLink(book.id);
    const linkedBook = link ? await deps.getLocalBook(link.localId) : undefined;
    const before = decideBeforeDownload(link, linkedBook);
    if (before.kind === 'open') {
      // WP19d: keep the remembered authors current (never in the way of opening).
      const names = authorNames(book.authors);
      if (link && names && JSON.stringify(names) !== JSON.stringify(link.authors ?? null)) {
        await deps.store.putLink({ ...link, authors: names }).catch(() => {});
      }
      return { status: 'opened', localId: before.localId, how: 'cached' };
    }
    if (before.staleLink) await deps.store.deleteLink(book.id);

    // 2. Download and run the import pipeline.
    const detail = await deps.api.book(book.id, { signal });
    // A Calibre file, or (WP7b) an uploaded one; a book has one source.
    const source = detail.sources.find(
      (s) => (s.kind === 'calibre' && s.calibreUuid) || s.kind === 'upload'
    );
    if (!source) {
      return { status: 'refused', message: 'This book has no file to open.' };
    }
    onStage({ stage: 'download', loaded: 0, total: source.fileSize });
    // Season 2: which file this copy comes from, asked just before the download (a file
    // replaced in between is noticed by the next check, which compares the text).
    const fileSha256 = await fileHashOf(deps, book.id, signal);
    const { blob, etag } = await deps.api.downloadFile(book.id, signal, (loaded, total) =>
      onStage({ stage: 'download', loaded, total })
    );
    onStage({ stage: 'prepare' });
    const file = new File([blob], fileNameFor(detail.title), { type: 'application/epub+zip' });
    const { missing, ...content } = await deps.loadEpub(file);
    if (signal.aborted) return { status: 'cancelled' };

    // 3. Decide against what is already stored under that title.
    const existing = await deps.getLocalBookByTitle(content.title);
    const existingLinks = existing ? await deps.store.getLinksForLocalId(existing.id) : [];
    const migrated =
      existing?.isPlaceholder && deps.migratedBookId
        ? await deps.migratedBookId(content.title)
        : null;
    const after = decideAfterLoad(book.id, content, existing, existingLinks, migrated);

    // A file without some of its pages: only stored when the user says so. A copy already
    // here opens as it is.
    const missingPages = (missing ?? []).filter((f) => f.kind === 'page').map((f) => f.href);
    const storesFile =
      after.kind === 'save-new' ||
      after.kind === 'ask-placeholder' ||
      after.kind === 'fill-placeholder';
    if (missingPages.length && storesFile) {
      if (!deps.confirmMissingPages) {
        return {
          status: 'refused',
          message: `This book's file is damaged: it lacks ${missingPages.join(', ')}.`
        };
      }
      const ok = await deps.confirmMissingPages({ title: content.title, pages: missingPages });
      if (!ok || signal.aborted) return { status: 'cancelled' };
    }

    let localId: number;
    let how: CalibreLink['how'];
    let characters = content.characters;
    switch (after.kind) {
      case 'save-new':
        onStage({ stage: 'save' });
        localId = await deps.saveNewBook(content, signal);
        how = 'imported';
        break;
      case 'link-existing':
        localId = after.localId;
        how = 'matched';
        break;
      case 'ask-existing': {
        const ok = await deps.confirmExisting({
          title: content.title,
          localCharacters: after.localCharacters,
          calibreCharacters: after.calibreCharacters
        });
        if (!ok) return { status: 'cancelled' };
        localId = after.localId;
        how = 'matched';
        characters = after.localCharacters;
        break;
      }
      case 'ask-placeholder':
      case 'fill-placeholder': {
        if (after.kind === 'ask-placeholder') {
          const ok = await deps.confirmPlaceholder?.({
            title: content.title,
            localCharacters: after.localCharacters,
            calibreCharacters: after.calibreCharacters
          });
          if (!ok) return { status: 'cancelled' };
        }
        if (!deps.fillPlaceholder) {
          return { status: 'refused', message: "This book can't be opened here." };
        }
        onStage({ stage: 'save' });
        localId = await deps.fillPlaceholder(content, signal);
        how = 'imported';
        break;
      }
      case 'placeholder':
        return {
          status: 'refused',
          message:
            `"${content.title}" is on this device only as a copy kept in the old sync` +
            (after.storageSource ? ` ("${after.storageSource}")` : '') +
            ", and the migration didn't link it to this library book, so it isn't replaced. " +
            'Open it from Settings > Data > Old sync manager.'
        };
      case 'title-taken':
        return {
          status: 'refused',
          message:
            `Another Calibre book ("${after.otherCalibreTitle}") is already on this device with ` +
            `the same EPUB title "${content.title}". Books are stored by title until the sync ` +
            'update, so both cannot be kept. Nothing was changed.'
        };
    }

    // 4. Remember the link for the migration.
    const copyFile = how === 'imported' ? fileSha256 : null;
    await deps.store.putLink({
      bookId: book.id,
      libraryId: detail.libraryId,
      calibreLibraryUuid: await deps.calibreLibraryUuid(detail.libraryId),
      calibreUuid: source.kind === 'calibre' ? source.calibreUuid : null,
      calibreId: source.calibreId,
      sourceKind: source.kind,
      localId,
      title: content.title,
      calibreTitle: detail.title,
      characters,
      fileEtag: etag,
      // Only a copy made from this file is updated when the file changes later.
      fileSha256: copyFile,
      linkedAt: now(),
      how,
      authors: authorNames(detail.authors) ?? [],
      ...(detail.languages ? { languages: detail.languages } : {})
    });

    // 5. Its audiobook data, so the first open shows the matched text without a reload.
    // Cancelled here, the copy stays (the reader's opening sync brings the data later).
    if (deps.prepareCopy) {
      onStage({ stage: 'audiobook' });
      await deps.prepareCopy(
        { bookId: book.id, localId, title: content.title, fileSha256: copyFile },
        signal
      );
      if (signal.aborted) return { status: 'cancelled', storedLocalId: localId };
    }
    return { status: 'opened', localId, how };
  } catch (error) {
    if (signal.aborted || (error instanceof LibraryApiError && error.kind === 'aborted')) {
      return { status: 'cancelled' };
    }
    throw error;
  }
}
