/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { BookLanguage } from './book-language';
import { languageLabel } from './language-looks';

/** How a book's language was decided, in a few words (beside it in the Appearance panel). */
export function languageFrom({ from }: BookLanguage): string {
  return {
    mark: 'set by you',
    calibre: 'from Calibre',
    file: 'from the book’s file',
    text: 'from the text',
    setting: 'no known language'
  }[from];
}

/** The same as a sentence (the book's language window). */
export function languageReason({ language, from, overruled }: BookLanguage): string {
  const name = languageLabel(language);
  if (from === 'mark') return 'Set by you.';
  if (from === 'calibre') return 'Calibre says so.';
  if (from === 'file') return 'The book’s own file says so.';
  if (from === 'setting') {
    return `The book has no language tag and its text doesn’t show one, so it is taken for ${name}, your choice for books with no known language.`;
  }
  if (!overruled) return `The book has no language tag, but its text is clearly ${name}.`;
  const whose = overruled.from === 'calibre' ? 'Calibre' : 'The book’s file';
  return `${whose} says ${languageLabel(overruled.language)}, but the text is clearly ${name}.`;
}
