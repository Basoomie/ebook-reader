/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { OverviewRow } from './overview';

/**
 * Words and numbers of the Overview tab (docs/design/library-overview.md): the tiles' figures,
 * each bar's width and the details shown over it.
 */

export const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');

/** A share as a percent: one decimal under 1 %, else whole ("0.7%", "34%"). */
export function share(n: number, of: number): string {
  if (!of || n <= 0) return '0%';
  const p = (n / of) * 100;
  return `${p < 1 ? p.toFixed(1) : Math.round(p)}%`;
}

/** Characters the Japanese way: 61億, 5,763万. */
export function charsJa(n: number): string {
  if (n >= 1e8) return `${n >= 1e9 ? Math.round(n / 1e8) : (n / 1e8).toFixed(1)}億`;
  if (n >= 1e4) return `${fmt(n / 1e4)}万`;
  return fmt(n);
}

/** Characters in English words: "5.8 billion characters". */
export function charsEn(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} billion characters`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} million characters`;
  return `${fmt(n)} characters`;
}

/** A bar's width: its share of the longest bar, at least a sliver when it isn't zero. */
export function barWidth(n: number, max: number): string {
  if (max <= 0 || n <= 0) return '0%';
  return `${Math.max(1.5, Math.round((n / max) * 1000) / 10)}%`;
}

export interface BarRow {
  label: string;
  query: string;
  books: number;
  finished: number;
  libWidth: string;
  finWidth: string;
  libText: string;
  finText: string;
  libTip: string;
  finTip: string;
  /** Share rows (genres): the reading share is above the library's. */
  more: boolean;
  /** The finished books counted in the row (the popup). */
  finishedIds: string[];
}

/**
 * Rows of two bars on their own scales: books in the library and books you have finished.
 * `what` names a row in the details ("Level 21–25", "Characters 10万–15万").
 */
export function countRows(
  rows: readonly OverviewRow[],
  ctx: {
    what: (label: string) => string;
    ofWhat: string;
    booksInSection: number;
    finishedAll: number;
  }
): BarRow[] {
  const libMax = Math.max(0, ...rows.map((r) => r.books));
  const finMax = Math.max(0, ...rows.map((r) => r.finished));
  return rows.map((r) => ({
    label: r.label,
    query: r.query,
    books: r.books,
    finished: r.finished,
    libWidth: barWidth(r.books, libMax),
    finWidth: barWidth(r.finished, finMax),
    libText: fmt(r.books),
    finText: fmt(r.finished),
    libTip: [
      `${ctx.what(r.label)}: ${fmt(r.books)} ${r.books === 1 ? 'book' : 'books'}`,
      `${share(r.books, ctx.booksInSection)} of ${ctx.ofWhat}`,
      `${fmt(r.books - r.finished)} not finished yet`
    ].join('\n'),
    finTip: [
      `${fmt(r.finished)} finished`,
      `${share(r.finished, r.books)} of these books`,
      `${share(r.finished, ctx.finishedAll)} of everything you've finished`
    ].join('\n'),
    more: false,
    finishedIds: r.finishedIds ?? []
  }));
}

/** Genre rows: each genre's share of the books against its share of your finished books. */
export function shareRows(rows: readonly OverviewRow[], books: number, finished: number): BarRow[] {
  const libShare = (r: OverviewRow) => (books ? (r.books / books) * 100 : 0);
  const finShare = (r: OverviewRow) => (finished ? (r.finished / finished) * 100 : 0);
  const max = Math.max(0, ...rows.flatMap((r) => [libShare(r), finShare(r)]));
  return rows.map((r) => ({
    label: r.label,
    query: r.query,
    books: r.books,
    finished: r.finished,
    libWidth: barWidth(libShare(r), max),
    finWidth: barWidth(finShare(r), max),
    libText: `${Math.round(libShare(r))}%`,
    finText: `${Math.round(finShare(r))}%`,
    libTip: [
      `${r.label}: ${fmt(r.books)} ${r.books === 1 ? 'book' : 'books'}`,
      `${share(r.books, books)} of the books`
    ].join('\n'),
    finTip: [
      `${fmt(r.finished)} finished`,
      `${share(r.finished, finished)} of everything you've finished`,
      `${share(r.finished, r.books)} of this genre's books`
    ].join('\n'),
    more: finished > 0 && finShare(r) > libShare(r) + 0.5,
    finishedIds: r.finishedIds ?? []
  }));
}

/** A month key (YYYY-MM) as its short Japanese label (11月). */
export function monthLabel(key: string): string {
  return `${Number(key.slice(5, 7))}月`;
}

/** A book's state in the popups ("Finished 2026-11-10", "Reading since …", "Not started"). */
export function stateLabel(st: { state: string; day: string } | undefined): string {
  if (!st) return 'Not started';
  switch (st.state) {
    case 'finished':
      return `Finished ${st.day || '(day unknown)'}`;
    case 'reading':
      return st.day ? `Reading since ${st.day}` : 'Reading';
    case 'dropped':
      return 'Dropped';
    default:
      return st.day ? `Started ${st.day}` : 'Started';
  }
}
