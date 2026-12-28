/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * "Calibre metadata" (Settings > Data) and select mode's "Details": what the dialog offers
 * and says (the server: `metadata-export/`).
 */

export type MetadataFormat = 'xlsx' | 'csv' | 'calibre';

export interface MetadataLibrary {
  id: string;
  name: string;
  /** Every book in Calibre, also without an EPUB; null = not read from Calibre yet. */
  books: number | null;
  /** The size of its book files in every format; null = not read from Calibre yet. */
  bytes: number | null;
  /** When the server read the library from Calibre (ms). */
  copiedAt: number | null;
  /** Calibre has changed since. */
  behind: boolean;
}

export type MetadataRequest = {
  format: MetadataFormat;
  descriptions: boolean;
  /** Without anything about the user's own copy; never for Calibre's database. */
  share: boolean;
} & ({ libraries: string[] } | { ids: string[] });

export interface FormatChoice {
  id: MetadataFormat;
  label: string;
  hint: string;
}

const TABLES: FormatChoice[] = [
  { id: 'xlsx', label: 'Excel (.xlsx)', hint: 'A spreadsheet with one row per book.' },
  {
    id: 'csv',
    label: 'CSV',
    hint: 'The same table as plain text, for other programs. Excel can garble long ISBNs in it.'
  }
];
const DATABASE: FormatChoice = {
  id: 'calibre',
  label: 'Calibre’s database',
  hint: 'A ZIP with each library’s own metadata.db, exactly as Calibre keeps it. Calibre can open it.'
};

/** Calibre's database holds whole libraries, so selected books can't have it. */
export function formatChoices(selectedBooks: boolean): FormatChoice[] {
  return selectedBooks ? TABLES : [...TABLES, DATABASE];
}

const n = (value: number) => value.toLocaleString('en-US');
export const bookCount = (count: number) => (count === 1 ? '1 book' : `${n(count)} books`);

/** "55,885 books · read from Calibre 26 Dec 2026, 02:14". */
export function libraryLine(library: MetadataLibrary, time: (ms: number) => string): string {
  if (library.books === null) return 'Not read from Calibre yet';
  const read = library.copiedAt === null ? '' : ` · read from Calibre ${time(library.copiedAt)}`;
  return `${bookCount(library.books)}${read}${library.behind ? '. Calibre has newer changes.' : ''}`;
}

/** The progress line: books for a table, libraries for Calibre's database. */
export function progressText(format: MetadataFormat, done: number, total: number): string {
  if (!total) return 'Starting…';
  return `${n(done)} of ${n(total)} ${format === 'calibre' ? (total === 1 ? 'library' : 'libraries') : total === 1 ? 'book' : 'books'}`;
}
