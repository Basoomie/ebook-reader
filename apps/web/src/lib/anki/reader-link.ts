/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * WP14: the link field holds only the book-and-position part; the note type's card
 * template adds the address (decided with the user), e.g.
 * `<a href="http://192.168.1.5:3080{{text:ReaderLink}}">`. The path opens /open, which
 * finds or downloads the book on that device and jumps to the passage.
 */

export const OPEN_ROUTE = '/open';

/** `/open?book=<library id>&pos=<characters>` */
export function readerLinkPath(bookId: string, position: number): string {
  const pos = Math.max(0, Math.round(Number.isFinite(position) ? position : 0));

  return `${OPEN_ROUTE}?book=${encodeURIComponent(bookId)}&pos=${pos}`;
}

/**
 * Picture reader: `/open?book=<library id>&page=<page>` opens a book read there at a page.
 * The address counts pages from 1, as the reader shows them.
 */
export function pageLinkPath(bookId: string, page: number): string {
  const n = Math.max(0, Math.round(Number.isFinite(page) ? page : 0));

  return `${OPEN_ROUTE}?book=${encodeURIComponent(bookId)}&page=${n + 1}`;
}

/**
 * Picture reader (decision 16): `/open?book=<library id>&reader=pictures|text` sets the
 * reader the book opens in from now on and opens it there, at the place it was left. The
 * readers' own "Open in the picture reader" / "Open in the text reader" lead here.
 */
export function readerSwitchPath(bookId: string, reader: 'pictures' | 'text'): string {
  return `${OPEN_ROUTE}?book=${encodeURIComponent(bookId)}&reader=${reader}`;
}

export interface ReaderLinkTarget {
  bookId: string;
  position: number;
  /** Picture reader: the page to open, from 0. Only when the address names one. */
  page?: number;
  /** The reader to set for the book before it is opened. Only when the address names one. */
  reader?: 'pictures' | 'text';
}

/** The target of an /open address's query, or null when it names no book. */
export function parseReaderLink(search: string | URLSearchParams): ReaderLinkTarget | null {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const bookId = (params.get('book') ?? '').trim();

  if (!bookId) {
    return null;
  }

  const raw = Number(params.get('pos'));
  const pageRaw = Number(params.get('page'));
  const page = params.has('page') && Number.isInteger(pageRaw) && pageRaw >= 1;
  const reader = params.get('reader');

  return {
    bookId,
    position: Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0,
    ...(page ? { page: pageRaw - 1 } : {}),
    ...(reader === 'pictures' || reader === 'text' ? { reader } : {})
  };
}

/**
 * The book-title tag: the library title with whitespace runs turned into `_` (Anki
 * tags can't hold spaces) and `"` removed, after an optional prefix such as `book::`.
 */
export function titleTag(title: string, prefix = ''): string | null {
  const clean = (s: string) => s.normalize('NFC').replace(/"/g, '').replace(/\s+/gu, '_');
  const tag = clean(title.trim()).replace(/^_+|_+$/g, '');

  if (!tag) {
    return null;
  }

  return `${clean(prefix.trim())}${tag}`;
}
