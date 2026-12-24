/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The Match the book page and the reader run: by words when the book is in a language that is
 * matched that way, else whispersync's matcher exactly as before. The language is the reader's
 * own answer (reader-language/open-book-language.ts: the user's mark, the tag and the text), so
 * a marked book is matched as marked. A new language is added here once it is measured
 * (docs/design/adding-an-audiobook-language.md).
 */
import { matchSubtitles, type MatchInput, type MatchResult } from '$lib/whispersync/lib/match';
import { matchByWords } from './match-by-words';

const BY_WORDS: ReadonlySet<string> = new Set(['en']);

export const matchedByWords = (language: string): boolean => BY_WORDS.has(language);

export function matchBook(input: MatchInput, language: string): Promise<MatchResult> {
  return matchedByWords(language) ? matchByWords(input) : matchSubtitles(input);
}
