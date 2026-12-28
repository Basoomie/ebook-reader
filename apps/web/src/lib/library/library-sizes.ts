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

/** The order shown last on this device, so the loading rows don't change places. */
const ORDER_KEY = 'ttu-library-sizes-order';

function lastOrder(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(ORDER_KEY) ?? '[]');
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

export function rememberOrder(rows: readonly LibrarySizeRow[]): void {
  try {
    localStorage.setItem(ORDER_KEY, JSON.stringify(rows.map((r) => r.id)));
  } catch {
    // The rows only change places once while loading.
  }
}

/** The rows before the sizes are known, so the row has its height at once. */
export function loadingSizeRows(
  libraries: readonly { id: string; name: string }[],
  order: readonly string[] = lastOrder()
): LibrarySizeRow[] {
  const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...libraries]
    .sort((a, b) => place(a.id) - place(b.id))
    .map(({ id, name }) => ({ id, name, size: '…', detail: '' }));
}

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
