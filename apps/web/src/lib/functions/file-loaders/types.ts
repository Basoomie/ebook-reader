/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { BooksDbBookData } from '$lib/data/database/books-db/versions/books-db';
import type { MissingEpubFile } from './epub/missing-files';

export interface LoadData extends Omit<BooksDbBookData, 'id'> {
  coverImage: Blob | undefined;
}

/** What the EPUB loader gives: the book, and the files its EPUB lacks (never stored). */
export interface LoadedEpub extends LoadData {
  missing?: MissingEpubFile[];
}
