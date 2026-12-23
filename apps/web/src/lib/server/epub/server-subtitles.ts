/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Entry point of the storage server's subtitle reader (`apps/storage-server/vendor/
 * epub-subtitles.cjs`, built by `pnpm build:server-subtitles`): what language a book's own text
 * proves, and a recognised subtitle file with the book's words put in. The text is the reader's
 * own import, so Match finds the same words again. A bundle of its own, like the word reader:
 * the other bundles' build ids key stored facts and never change with it.
 */
import type { EpubHtmlImportOptions } from '$lib/functions/file-loaders/epub/generate-epub-html';
import extractEpub from '$lib/functions/file-loaders/epub/extract-epub';
import generateEpubHtml from '$lib/functions/file-loaders/epub/generate-epub-html';
import { countLetters, provenLanguage } from '$lib/reader-language/text-language';
import { bookTextOf } from '$lib/word-pairing/book-text';
import { configure as zipConfigure } from '@zip.js/zip.js';
import { renewNodeDom } from './node-dom';

export { putBookWordsIn } from '$lib/word-pairing/subtitle-text';

export interface ServerBookText {
  /** What the book's text proves; null: nothing. */
  language: string | null;
  text: string;
}

export async function bookTextForServer(
  epub: Blob,
  options: EpubHtmlImportOptions
): Promise<ServerBookText> {
  const document = renewNodeDom();
  zipConfigure({ useWebWorkers: false });
  const {
    contents,
    result: data,
    contentsDirectory
  } = await extractEpub(epub, { imageData: false });
  const { element } = generateEpubHtml(data, contents, document, contentsDirectory, options);
  const { text } = bookTextOf(element);
  return { language: provenLanguage(countLetters(text)), text };
}
