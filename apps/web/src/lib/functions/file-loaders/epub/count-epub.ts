/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { Section } from '../../../data/database/books-db/versions/v3/books-db-v3';
import extractEpub, { type ExtractEpubOptions } from './extract-epub';
import generateEpubHtml, { type EpubHtmlImportOptions } from './generate-epub-html';
import { getCharacterCount } from '$lib/functions/get-character-count';
import { getParagraphNodes } from '$lib/components/book-reader/get-paragraph-nodes';
import { countWords } from '$lib/functions/get-word-count';
import { textLanguage } from '$lib/reader-language/text-language';

/**
 * Version of the counting rules. The server stores it with every count and recounts
 * all books when it changes, so bump it whenever a change to the import or counting
 * code (extract-epub, generate-epub-html, get-character-count, get-paragraph-nodes,
 * node-dom) can change a book's character count.
 */
export const EPUB_COUNT_VERSION = 1;

export interface EpubCountResult {
  /** Same value the browser import stores as `characters`. */
  characters: number;
  /** Same value the browser import stores as `sections`. */
  sections: Section[];
  /** The imported HTML, as stored in `elementHtml`. */
  elementHtml: string;
  /** Words in the same HTML (get-word-count.ts), only when asked for (`{ words: true }`). */
  words?: number;
  /** What the text proves about its language ('' nothing), only when asked for. */
  textLanguage?: 'ja' | 'en' | '';
}

/**
 * Runs the import steps that determine character counts (extractEpub + generateEpubHtml),
 * exactly as `loadEpub` does, without the store, covers or styles.
 * Works in the browser and, with a DOM installed, in Node.
 */
export async function countEpub(
  epub: Blob,
  document: Document,
  options: EpubHtmlImportOptions,
  extractOptions: ExtractEpubOptions = {},
  countOptions: { words?: boolean; language?: boolean } = {}
): Promise<EpubCountResult> {
  const { contents, result: data, contentsDirectory } = await extractEpub(epub, extractOptions);
  const result = generateEpubHtml(data, contents, document, contentsDirectory, options);

  return {
    characters: result.characters,
    sections: result.sections,
    elementHtml: result.element.innerHTML,
    ...(countOptions.words ? { words: countWords(result.element) } : {}),
    ...(countOptions.language ? { textLanguage: textLanguage(result.element) ?? '' } : {})
  };
}

/**
 * The reader's in-book total for already imported HTML: the same formula as
 * CharacterStatsCalculator (sum of getCharacterCount over getParagraphNodes).
 * Display-only transforms applied before rendering (image URLs, wrapper classes) do
 * not change text and are not applied here.
 */
export function countHtml(elementHtml: string, document: Document) {
  const container = document.createElement('div');

  container.innerHTML = elementHtml;

  return getParagraphNodes(container).reduce((acc, node) => acc + getCharacterCount(node), 0);
}

/** Words of already imported HTML (`elementHtml`), by get-word-count.ts. */
export function countHtmlWords(elementHtml: string, document: Document) {
  const container = document.createElement('div');

  container.innerHTML = elementHtml;

  return countWords(container);
}
