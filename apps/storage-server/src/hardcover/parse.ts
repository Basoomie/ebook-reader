/**
 * Hardcover shelf sync (2026-12-08, design goodreads-hardcover.md part C): the queries and what
 * their rows become. Pure.
 *
 * Hardcover's statuses (user_book_statuses): 1 Want to Read, 2 Currently Reading, 3 Read,
 * 4 Paused, 5 Did Not Finish, 6 Ignored (never an entry).
 */

export const PAGE_SIZE = 100;

export type HardcoverList = 'read' | 'reading' | 'wish' | 'paused' | 'dnf';
export const HARDCOVER_LISTS: HardcoverList[] = ['read', 'reading', 'wish', 'paused', 'dnf'];
const STATUS: Record<number, HardcoverList> = {
  1: 'wish',
  2: 'reading',
  3: 'read',
  4: 'paused',
  5: 'dnf',
};

const USER_BOOK_FIELDS = `id status_id updated_at date_added
  edition { asin isbn_10 isbn_13 }
  book { id slug title cached_image contributions { author { name } }
         editions { asin isbn_10 isbn_13 } book_mappings { platform_id external_id } }
  user_book_reads { id started_at finished_at }`;

export const ME_QUERY = `query { me { id username } }`;

/** Every shelf, a page at a time (the full check). */
export const ALL_QUERY = `query($offset: Int!) { me { user_books(limit: ${PAGE_SIZE}, offset: $offset,
  order_by: {id: asc}) { ${USER_BOOK_FIELDS} } } }`;

/** What changed since the last check (the quick check), a page at a time. */
export const SINCE_QUERY = `query($since: timestamptz!, $offset: Int!) { me {
  user_books(limit: ${PAGE_SIZE}, offset: $offset, order_by: {id: asc},
    where: {updated_at: {_gt: $since}}) { ${USER_BOOK_FIELDS} } } }`;

export interface RawEditionIds {
  asin?: string | null;
  isbn_10?: string | null;
  isbn_13?: string | null;
}

export interface RawUserBook {
  id: number;
  status_id: number;
  updated_at?: string | null;
  date_added?: string | null;
  edition?: RawEditionIds | null;
  book: {
    id: number;
    slug?: string | null;
    title?: string | null;
    cached_image?: { url?: string | null } | null;
    contributions?: { author?: { name?: string | null } | null }[] | null;
    editions?: RawEditionIds[] | null;
    book_mappings?: { platform_id?: number | null; external_id?: string | null }[] | null;
  };
  user_book_reads?:
    | { id?: number; started_at?: string | null; finished_at?: string | null }[]
    | null;
}

export interface EntryIds {
  /** The edition on the user's shelf. */
  edition: { asin: string[]; isbn: string[] };
  /** Every other edition of the Hardcover book. */
  other: { asin: string[]; isbn: string[] };
  /** The book's Goodreads ids (Hardcover's mapping, platform 1). */
  goodreads: string[];
}

export interface HardcoverRead {
  started: string | null;
  finished: string | null;
}

export interface HardcoverEntry {
  hcBookId: number;
  userBookId: number;
  list: HardcoverList;
  /** read: the latest finish; reading: the latest start; wish: the day it was added. */
  date: string | null;
  reads: HardcoverRead[];
  title: string;
  authors: string[];
  ids: EntryIds;
  slug: string | null;
  cover: string | null;
  updatedAt: string | null;
}

const GOODREADS_PLATFORM = 1;
const day = (v: unknown): string | null =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;

const digits = (s: string) => s.replace(/[^0-9Xx]/g, '').toUpperCase();

/** An ISBN as 13 digits (an ISBN-10 converted); null when it is neither. */
export function isbn13(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = digits(v);
  if (d.length === 13 && /^\d{13}$/.test(d)) return d;
  if (d.length !== 10 || !/^\d{9}[\dX]$/.test(d)) return null;
  const b = '978' + d.slice(0, 9);
  let c = 0;
  for (let i = 0; i < 12; i++) c += Number(b[i]) * (i % 2 ? 3 : 1);
  return b + ((10 - (c % 10)) % 10);
}

export const asinKey = (v: string | null | undefined): string | null => {
  const s = (v ?? '').trim().toUpperCase();
  return /^[0-9A-Z]{10}$/.test(s) ? s : null;
};

function idsOf(eds: RawEditionIds[]): { asin: string[]; isbn: string[] } {
  const asin = new Set<string>();
  const isbn = new Set<string>();
  for (const e of eds) {
    const a = asinKey(e.asin);
    if (a) asin.add(a);
    for (const v of [e.isbn_13, e.isbn_10]) {
      const i = isbn13(v);
      if (i) isbn.add(i);
    }
  }
  return { asin: [...asin], isbn: [...isbn] };
}

/** A user_books row as an entry; null for Ignored or a row without a book. */
export function entryOf(u: RawUserBook): HardcoverEntry | null {
  const list = STATUS[u.status_id];
  if (!list || !u.book || typeof u.book.id !== 'number') return null;
  const reads = (u.user_book_reads ?? [])
    .map((r) => ({ started: day(r.started_at), finished: day(r.finished_at) }))
    .filter((r) => r.started || r.finished)
    .sort(
      (a, b) =>
        (a.finished ?? a.started ?? '').localeCompare(b.finished ?? b.started ?? '') ||
        (a.started ?? '').localeCompare(b.started ?? ''),
    );
  const latest = (k: keyof HardcoverRead) =>
    reads.reduce<string | null>((m, r) => (r[k] && (!m || r[k]! > m) ? r[k] : m), null);
  const date =
    list === 'read'
      ? latest('finished')
      : list === 'reading'
        ? latest('started')
        : list === 'wish'
          ? day(u.date_added)
          : null;
  const edition = idsOf(u.edition ? [u.edition] : []);
  const all = idsOf(u.book.editions ?? []);
  const other = {
    asin: all.asin.filter((a) => !edition.asin.includes(a)),
    isbn: all.isbn.filter((i) => !edition.isbn.includes(i)),
  };
  const goodreads = [
    ...new Set(
      (u.book.book_mappings ?? [])
        .filter((m) => m.platform_id === GOODREADS_PLATFORM && m.external_id)
        .map((m) => digits(String(m.external_id)))
        .filter((g) => /^\d{1,12}$/.test(g)),
    ),
  ];
  const authors = [
    ...new Set(
      (u.book.contributions ?? [])
        .map((c) => c.author?.name?.trim())
        .filter((n): n is string => !!n),
    ),
  ];
  return {
    hcBookId: u.book.id,
    userBookId: u.id,
    list,
    date,
    reads,
    title: (u.book.title ?? '').trim(),
    authors,
    ids: { edition, other, goodreads },
    slug: u.book.slug ?? null,
    cover: u.book.cached_image?.url ?? null,
    updatedAt: u.updated_at ?? null,
  };
}

export const bookUrl = (slug: string | null, hcBookId: number): string =>
  slug ? `https://hardcover.app/books/${slug}` : `https://hardcover.app/books/${hcBookId}`;
