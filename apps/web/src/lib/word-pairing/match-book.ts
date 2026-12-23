/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The Match the book page and the reader run: by words when the book's own text proves a
 * language that is matched that way, else whispersync's matcher exactly as before (Japanese,
 * and any text that proves nothing). A new language is added here once it is measured
 * (docs/design/audiobook-languages.md).
 */
import { countLetters, provenLanguage } from '$lib/reader-language/text-language';
import { matchSubtitles, type MatchInput, type MatchResult } from '$lib/whispersync/lib/match';
import { parseHTML } from '$lib/whispersync/lib/util';
import { bookTextOf } from './book-text';
import { matchByWords } from './match-by-words';

const BY_WORDS: ReadonlySet<string> = new Set(['en']);

export function matchedByWords(elementHtml: string): boolean {
  const { text } = bookTextOf(parseHTML(new DOMParser(), elementHtml));
  return BY_WORDS.has(provenLanguage(countLetters(text)) ?? '');
}

export function matchBook(input: MatchInput): Promise<MatchResult> {
  return matchedByWords(input.elementHtml) ? matchByWords(input) : matchSubtitles(input);
}
