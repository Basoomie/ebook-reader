/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { BlurMode } from '$lib/data/blur-mode';
import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
import formatBookDataHtml from './format-book-data-html';
import formatStyleSheet from './format-style-sheet';
import { ownParagraphRules } from '$lib/reader-language/own-paragraphs';
import { map } from 'rxjs/operators';

export default function loadBookData(
  bookData: BooksDbBookData,
  parentSelector: string,
  document: Document,
  isPaginated: boolean,
  blurMode: BlurMode
) {
  return formatBookDataHtml(bookData, document, isPaginated, blurMode).pipe(
    map((htmlContent) => ({
      htmlContent,
      // The second part applies only to a book shown with another language's settings.
      styleSheet: `${formatStyleSheet(bookData, parentSelector)}\n${ownParagraphRules(bookData.styleSheet, parentSelector)}`
    }))
  );
}
