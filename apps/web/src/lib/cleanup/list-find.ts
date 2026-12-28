/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The search box of the cleanup pages' lists (approved 2026-12-27): which lists have one, what
 * it searches by, and its words. The server searches the whole list (`?q=`).
 */
import { n } from './cleanup-text';

/** What a list is of, so what its box searches by. */
export type FindBy = 'books' | 'files' | 'series' | 'authors';

export const FIND_BY: Record<FindBy, string> = {
  books: 'title, author or series',
  files: 'file name',
  series: 'series or author',
  authors: 'author'
};

/** A list has the box when the whole list holds more rows than this (one page). */
export const FIND_OVER = 20;
/** How long the typing must pause before the list is searched. */
export const FIND_WAIT_MS = 350;

/** What the box says at its right end. */
export function findCount(searching: boolean, busy: boolean, total: number | null): string {
  if (busy || (searching && total === null)) return 'Searching…';
  if (!searching) return '';
  return total ? `${n(total)} found` : 'none found';
}

/** The sentence under "Nothing found": the search, and every filter that is not on its first chip. */
export function nothingFound(
  by: FindBy,
  text: string,
  chips: { id: string; label: string }[][] = [],
  picked: string[] = []
): string {
  const on = chips
    .map((row, i) => (row.length > 1 ? row.slice(1).find((c) => c.id === picked[i]) : undefined))
    .filter((c): c is { id: string; label: string } => !!c)
    .map((c) => `“${c.label}”`);
  return `No ${FIND_BY[by]} in this list matches “${text.trim()}”${
    on.length ? ` with the filter ${on.join(' and ')}` : ''
  }.`;
}

/**
 * A list's requests may overlap (a search is slower than a page), so only the newest one may
 * show its answer: `const fresh = newest(id)` before asking, `if (!fresh()) return` after.
 */
export function newestOnly(): (list?: string) => () => boolean {
  const asked: Record<string, number> = {};
  return (list = '') => {
    const mine = (asked[list] ?? 0) + 1;
    asked[list] = mine;
    return () => asked[list] === mine;
  };
}
