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
import { putBookWordsIn, type BookWordsInSubtitles } from '$lib/word-pairing/subtitle-text';
import { configure as zipConfigure } from '@zip.js/zip.js';
import { renewNodeDom } from './node-dom';

export interface ServerSubtitles {
  /** What the book's text proves; null: nothing. */
  language: string | null;
  /** Only when a subtitle file was given and the text proves `expected`. */
  subtitles: BookWordsInSubtitles | null;
}

export async function subtitlesForServer(
  epub: Blob,
  options: EpubHtmlImportOptions,
  given?: { srt: string; expected: string }
): Promise<ServerSubtitles> {
  const document = renewNodeDom();
  zipConfigure({ useWebWorkers: false });
  const {
    contents,
    result: data,
    contentsDirectory
  } = await extractEpub(epub, { imageData: false });
  const { element } = generateEpubHtml(data, contents, document, contentsDirectory, options);
  const { text } = bookTextOf(element);
  const language = provenLanguage(countLetters(text));
  return {
    language,
    subtitles: given && language === given.expected ? putBookWordsIn(given.srt, text) : null
  };
}
