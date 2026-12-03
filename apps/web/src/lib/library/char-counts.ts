/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { CatalogBook, CatalogLibrary } from './types';

/**
 * The count shown on a library row: "84,786 chars", "≈12,040 chars" when it was read off the
 * pages of a picture book (an estimate), "Counting…" while the server has not counted the
 * current EPUB, '' when it could not be counted. Plain text only, so e-ink screens never
 * animate.
 */
export function formatBookCharCount(
  book: Pick<CatalogBook, 'charCount' | 'charCountStatus' | 'charCountEstimated'> &
    Partial<Pick<CatalogBook, 'wordCount' | 'countUnit'>>
): string {
  const status = book.charCountStatus ?? (book.charCount === null ? 'pending' : 'counted');

  if (status === 'error') return '';
  // English library part G: a book counted in words shows its words ("Counting…" until then).
  if (book.countUnit === 'words') {
    if (book.wordCount === null || book.wordCount === undefined) return 'Counting…';
    return `${book.wordCount.toLocaleString()} ${book.wordCount === 1 ? 'word' : 'words'}`;
  }
  if (status === 'pending' || book.charCount === null) return 'Counting…';

  return `${book.charCountEstimated ? '≈' : ''}${book.charCount.toLocaleString()} chars`;
}

/** "Character counts: 41,200 of 65,464 (12 failed)" over the given libraries, or ''. */
export function summarizeCharCounts(libraries: CatalogLibrary[]): string {
  let counted = 0;
  let errors = 0;
  let total = 0;
  let any = false;

  for (const { counts } of libraries) {
    if (!counts) continue;
    any = true;
    counted += counts.counted;
    errors += counts.errors;
    total += counts.counted + counts.pending + counts.errors;
  }

  if (!any) return '';

  return (
    `Character counts: ${counted.toLocaleString()} of ${total.toLocaleString()}` +
    (errors ? ` (${errors.toLocaleString()} failed)` : '')
  );
}
