/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** Hardcover shelf sync's words and links on screen (2026-12-08). Pure. */

export const HARDCOVER_SHELF_NAMES = {
  read: 'Read',
  reading: 'Currently Reading',
  wish: 'Want to Read',
  paused: 'Paused',
  dnf: 'Did Not Finish'
} as const;

/** A Hardcover day (YYYY-MM-DD) as month/day/year, the user's choice (2026-12-08). */
export function hardcoverDate(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : day;
}

/** Hardcover's search for a book (its title and first author). */
export function hardcoverSearchUrl(title: string, author?: string | null): string {
  const q = [title.split(':')[0], author ?? ''].join(' ').trim();
  return `https://hardcover.app/search?q=${encodeURIComponent(q)}`;
}

/** An Amazon US search for a wanted book (Kindle store). */
export function amazonUsSearchUrl(title: string, authors: readonly string[]): string {
  const q = [title.split(':')[0], authors[0] ?? ''].join(' ').trim();
  return `https://www.amazon.com/s?k=${encodeURIComponent(q)}&i=digital-text`;
}
