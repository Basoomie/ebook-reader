/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Picture reader (docs/design/picture-reader.md): a picture book's page list as the server
 * gives it (`GET /books/:id/pages`) and as this device keeps it, and the rules that need no
 * browser: which parts a list is made of, what a changed list keeps, and the place as a page.
 *
 * A **part** is one thing fetched and stored for a book: a picture page's picture, a text
 * page's words, or a picture a text page shows. A part is known by its kind, checksum and
 * size, which the book's file itself records, so a part already here stays valid when the
 * file's metadata is rewritten or its pages are put in another order.
 */

export type PageSpread = 'left' | 'right' | 'center';
export type PageDirection = 'rtl' | 'ltr';

/** A stretch of a text page's words: plain, or a word with its reading above it. */
export type TextRun = string | { rb: string; rt: string };

/** What a text page shows, in order (`k` counts the page's `shows`). */
export type TextBlock =
  | { kind: 'text'; level?: number; runs: TextRun[] }
  | { kind: 'picture'; k: number };

interface ListedPart {
  /** Relative, signed address (works without the token). */
  url: string;
  crc32: number;
  bytes: number;
}

export interface ListedPicturePage extends ListedPart {
  n: number;
  kind: 'picture';
  spread?: PageSpread;
}

export interface ListedTextPage extends ListedPart {
  n: number;
  kind: 'text';
  chars: number;
  pictures?: number;
  shows?: ListedPart[];
  spread?: PageSpread;
}

export type ListedPage = ListedPicturePage | ListedTextPage;

export interface ContentsEntry {
  label: string;
  /** The page (from 0) the entry opens. */
  page: number;
}

/** `GET /books/:id/pages`. */
export interface ServerPageList {
  version: string;
  direction: PageDirection | null;
  /** The rule's answer with the user's two numbers. */
  pictureBook: boolean;
  pages: ListedPage[];
  contents: ContentsEntry[];
}

export type PartKind = 'p' | 't';

/** One part: what to fetch and the key it is stored under. */
export interface Part {
  kind: PartKind;
  crc32: number;
  bytes: number;
  url: string;
}

/** A page as this device keeps it. */
export type StoredPage =
  | { kind: 'picture'; part: Part; spread?: PageSpread }
  | { kind: 'text'; part: Part; chars: number; shows: Part[]; spread?: PageSpread };

export const partKey = (part: Pick<Part, 'kind' | 'crc32' | 'bytes'>): string =>
  `${part.kind}:${part.crc32}:${part.bytes}`;

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

function partOf(kind: PartKind, raw: Partial<ListedPart> | undefined): Part {
  if (!raw || typeof raw.url !== 'string' || !whole(raw.crc32) || !whole(raw.bytes)) {
    throw new Error('The server sent a page list this app cannot read');
  }
  return { kind, crc32: raw.crc32, bytes: raw.bytes, url: raw.url };
}

/** The server's list as stored pages. Throws on a list this app cannot read. */
export function storedPages(list: Pick<ServerPageList, 'pages'>): StoredPage[] {
  if (!Array.isArray(list.pages)) throw new Error('The server sent no page list');
  return list.pages.map((page): StoredPage => {
    const spread = page.spread ? { spread: page.spread } : {};
    if (page.kind === 'picture') return { kind: 'picture', part: partOf('p', page), ...spread };
    if (page.kind === 'text') {
      return {
        kind: 'text',
        part: partOf('t', page),
        chars: whole(page.chars) ? page.chars : 0,
        shows: (page.shows ?? []).map((shown) => partOf('p', shown)),
        ...spread
      };
    }
    throw new Error('The server sent a kind of page this app does not know');
  });
}

/** Every part of the pages, each once (a picture two pages show is stored once). */
export function partsOf(pages: readonly StoredPage[]): Part[] {
  const seen = new Set<string>();
  const out: Part[] = [];
  const add = (part: Part) => {
    const key = partKey(part);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(part);
  };
  for (const page of pages) {
    add(page.part);
    if (page.kind === 'text') page.shows.forEach(add);
  }
  return out;
}

/** The parts page `n` needs to be shown. */
export function partsOfPage(page: StoredPage | undefined): Part[] {
  if (!page) return [];
  return page.kind === 'text' ? [page.part, ...page.shows] : [page.part];
}

/**
 * The order the parts are fetched in: the page being read first, then on to the end, then
 * the pages before it from the nearest back to the first.
 */
export function fetchOrder(pages: readonly StoredPage[], from: number): Part[] {
  const start = Math.min(Math.max(0, Math.trunc(from) || 0), Math.max(0, pages.length - 1));
  const order = [...pages.slice(start), ...pages.slice(0, start).reverse()];
  return partsOf(order);
}

/** A page count's last page. */
export const lastPage = (pageCount: number): number => Math.max(0, pageCount - 1);

export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page)) return 0;
  return Math.min(lastPage(pageCount), Math.max(0, Math.round(page)));
}

/**
 * How far into the book a page is, as the library shows it: 0 on the first page, 1 on the
 * last (a one-page book is read once it is open).
 */
export function pageFraction(page: number, pageCount: number): number {
  if (pageCount <= 1) return pageCount === 1 ? 1 : 0;
  return clampPage(page, pageCount) / (pageCount - 1);
}

/** The page a fraction of the book falls on. */
export function pageAtFraction(fraction: number, pageCount: number): number {
  if (!Number.isFinite(fraction) || pageCount <= 1) return 0;
  return clampPage(Math.min(1, Math.max(0, fraction)) * (pageCount - 1), pageCount);
}

/**
 * The place in a changed list (design 5.3): the same page number when the page count is the
 * same, else the same fraction of the book.
 */
export function carriedPage(page: number, oldCount: number, newCount: number): number {
  if (oldCount === newCount) return clampPage(page, newCount);
  return pageAtFraction(pageFraction(page, oldCount), newCount);
}

/** The contents entry a page belongs to (the last one at or before it). */
export function chapterAt(contents: readonly ContentsEntry[], page: number): ContentsEntry | null {
  let found: ContentsEntry | null = null;
  for (const entry of contents) {
    if (entry.page <= page && (!found || entry.page >= found.page)) found = entry;
  }
  return found;
}

/** The first page of the next or previous contents entry, or null at the book's edge. */
export function chapterStep(
  contents: readonly ContentsEntry[],
  page: number,
  forward: boolean
): number | null {
  const starts = [...new Set(contents.map((c) => c.page))].sort((a, b) => a - b);
  if (forward) return starts.find((p) => p > page) ?? null;
  // Back: to this chapter's start when past it, else to the chapter before.
  const before = starts.filter((p) => p < page);
  return before.length ? before[before.length - 1] : null;
}
