/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Entry point of the storage server's word reader (`apps/storage-server/vendor/epub-words.cjs`,
 * built by `pnpm build:server-words`): a book's words from the reader's own import, for the
 * cleanup's same-text check of books that count in words (English books part C).
 *
 * A bundle of its own, apart from the character counter (`server-counter.ts`): the cleanup
 * keys every stored text fact by the bundle that read it, so the counter's file stays byte for
 * byte what it was and nothing read with it is read again.
 */

import type { EpubHtmlImportOptions } from '$lib/functions/file-loaders/epub/generate-epub-html';
import { ImportHTMLFixMode } from '$lib/data/import-html-fix-mode';
import { configure as zipConfigure } from '@zip.js/zip.js';
import extractEpub from '$lib/functions/file-loaders/epub/extract-epub';
import generateEpubHtml from '$lib/functions/file-loaders/epub/generate-epub-html';
import { renewNodeDom } from './node-dom';
import { bookWordsFromElement, type BookWords } from './book-words';

export { WORD_COUNT_VERSION } from '$lib/functions/get-word-count';
export type { BookWords };

/** Same defaults as `importHTMLFixMode$` / `restrictImportFixToAnchor$` in the store. */
const defaultOptions: Readonly<EpubHtmlImportOptions> = {
  importHTMLFixMode: ImportHTMLFixMode.OFF,
  restrictImportFixToAnchor: true
};

/**
 * `epub` may be a real Blob or the server's read-only stand-in (as for countEpubForServer).
 * Image bytes are never read. `importCharacters` is the import's own character count.
 */
export async function bookWordsForServer(
  epub: Blob,
  options: EpubHtmlImportOptions = defaultOptions
): Promise<BookWords & { importCharacters: number }> {
  // A fresh window per book, as the counter does (node-dom.ts).
  const document = renewNodeDom();

  zipConfigure({ useWebWorkers: false });

  const {
    contents,
    result: data,
    contentsDirectory
  } = await extractEpub(epub, { imageData: false });
  const { element, sections, characters } = generateEpubHtml(
    data,
    contents,
    document,
    contentsDirectory,
    options
  );

  return { ...bookWordsFromElement(element, sections), importCharacters: characters };
}
