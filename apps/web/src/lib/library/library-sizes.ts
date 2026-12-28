/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Settings > Data > "Library sizes": each Calibre library's book files in every format, as
 * Calibre recorded them (the server reads the index's copy: `metadata-export/`).
 */

import { formatDownloadSize } from './book-download';
import { bookCount, type MetadataLibrary } from './metadata-download';

export interface LibrarySizeRow {
  id: string;
  name: string;
  /** "396 GB"; '…' while loading, '' when the server hasn't read the library yet. */
  size: string;
  /** "55,899 books", or why there is no size. */
  detail: string;
}

const GB = 1024 ** 3;

/** "501 GB" (no decimals from 100 GB), "2.1 GB", "340.0 MB". */
export function librarySize(bytes: number): string {
  if (bytes >= 99.95 * GB) return `${Math.round(bytes / GB)} GB`;
  return formatDownloadSize(bytes) || '0 KB';
}

/** The rows before the sizes are known, so the row has its height at once. */
export const loadingSizeRows = (libraries: readonly { id: string; name: string }[]) =>
  libraries.map(({ id, name }): LibrarySizeRow => ({ id, name, size: '…', detail: '' }));

/** Largest first; libraries the server hasn't read yet come last. */
export function librarySizeRows(libraries: readonly MetadataLibrary[]): LibrarySizeRow[] {
  return [...libraries]
    .sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
    .map(({ id, name, books, bytes, behind }) =>
      books === null || bytes === null
        ? { id, name, size: '', detail: 'Not read from Calibre yet' }
        : {
            id,
            name,
            size: librarySize(bytes),
            detail: `${bookCount(books)}${behind ? ' · Calibre has newer changes' : ''}`
          }
    );
}
