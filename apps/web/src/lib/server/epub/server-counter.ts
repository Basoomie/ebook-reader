/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Entry point of the storage server's character counter
 * (`apps/storage-server/vendor/epub-count.cjs`, built by `pnpm build:server-counter`).
 * The server runs exactly this code, so its counts follow the reader's import and
 * counting rules. Image bytes are skipped: counts depend on image keys only.
 */

import type { Section } from '$lib/data/database/books-db/versions/v3/books-db-v3';
import type { EpubHtmlImportOptions } from '$lib/functions/file-loaders/epub/generate-epub-html';
import {
  bookScriptEpubBlob,
  bookTextEpubBlob,
  countEpubBlob,
  defaultEpubImportOptions,
  illustrationsEpubBlob,
  type ServerIllustrations
} from './count-epub-node';
import type { BookScript } from './book-script';
import type { BookText } from './book-text';

export { EPUB_COUNT_VERSION } from '$lib/functions/file-loaders/epub/count-epub';
export { WORD_COUNT_VERSION } from '$lib/functions/get-word-count';
export { BOOK_SCRIPT_VERSION } from './book-script';
export { ImportHTMLFixMode } from '$lib/data/import-html-fix-mode';
export { defaultEpubImportOptions };
export type { EpubHtmlImportOptions, BookScript, BookText };

/**
 * WP17: the chapters and sentences a generated audiobook reads (book-script.ts), from the
 * reader's own import. Same Blob stand-in as countEpubForServer.
 */
export async function bookScriptForServer(
  epub: Blob,
  options: EpubHtmlImportOptions = defaultEpubImportOptions,
  scriptOptions: { maxSentence?: number; language?: string } = {}
): Promise<BookScript> {
  return bookScriptEpubBlob(epub, options, scriptOptions);
}

/**
 * Season 2 §6: the book's illustrations for the book page, by the same rule a device
 * applies to its stored copy. Same Blob stand-in as countEpubForServer (image entries are
 * read: their sizes decide).
 */
export async function illustrationsForServer(
  epub: Blob,
  options: EpubHtmlImportOptions = defaultEpubImportOptions
): Promise<ServerIllustrations> {
  return illustrationsEpubBlob(epub, options);
}

export type { ServerIllustrations };

/**
 * Phase 6 stage 3 (content duplicates): the book's text as the reader counts it, plus the
 * import's own count (`importCharacters`; the two must be equal). Same Blob stand-in as
 * countEpubForServer (image bytes are never read).
 */
export async function bookTextForServer(
  epub: Blob,
  options: EpubHtmlImportOptions = defaultEpubImportOptions
): Promise<BookText & { importCharacters: number }> {
  return bookTextEpubBlob(epub, options);
}

export interface ServerCountResult {
  characters: number;
  sections: Section[];
  /** English library part G: the book's words (get-word-count.ts), only when asked for. */
  words?: number;
  /** What the text proves about its language ('' nothing), only when asked for. */
  textLanguage?: 'ja' | 'en' | '';
}

/**
 * `epub` may be a real Blob or a read-only stand-in with `size`, `slice(start, end)` and
 * `arrayBuffer()`: zip.js's BlobReader (2.4.26, pinned) uses nothing else. The server
 * passes such a stand-in so one open file serves the ~200 small reads per book.
 */
export async function countEpubForServer(
  epub: Blob,
  options: EpubHtmlImportOptions = defaultEpubImportOptions,
  countOptions: { words?: boolean; language?: boolean } = {}
): Promise<ServerCountResult> {
  const { characters, sections, words, textLanguage } = await countEpubBlob(
    epub,
    options,
    { imageData: false, missingFiles: 'skip-files' },
    countOptions
  );

  return {
    characters,
    sections,
    ...(words === undefined ? {} : { words }),
    ...(textLanguage === undefined ? {} : { textLanguage })
  };
}
