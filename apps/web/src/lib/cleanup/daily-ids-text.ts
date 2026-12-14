/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

export interface DailyIds {
  /** The last new-arrivals run that went through the card (null: none yet). */
  run: number | null;
  phase: string;
  books: number;
  listed: number;
  written: number;
  /** Ids on several books: values no record settles (the card's "To decide by hand"). */
  review?: number;
  waiting: string | null;
}

export interface IdRules {
  version: number;
  /** The version whose whole-library spot check passed (null: none yet). */
  approved: number | null;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The card's lines about new books; none for a server from before the daily check. */
export function dailyIdsLines(
  mode: 'off' | 'analyse' | 'on',
  rules: IdRules | undefined,
  daily: DailyIds | null | undefined
): string[] {
  if (!rules) return [];
  const out: string[] = [];
  if (mode === 'off') {
    out.push('New books: not checked while this card is Off.');
    return out;
  }
  const approved = rules.approved === rules.version;
  if (mode === 'on' && approved)
    out.push('New books: each daily run checks its books here and writes what it finds.');
  else if (mode === 'on')
    out.push(
      'New books: each daily run checks its books here and only lists what it finds. It writes once a whole-library check passes with today’s rules: “Look again from the start”, mark the spot check, then On.'
    );
  else
    out.push(
      'New books: each daily run checks its books here and only lists what it finds (Preview).'
    );
  if (daily && daily.run !== null) {
    const parts = [n(daily.books, 'book', 'books') + ' looked at'];
    if (daily.listed) parts.push(n(daily.listed, 'change', 'changes') + ' listed, not written');
    if (daily.written) parts.push(n(daily.written, 'change', 'changes') + ' written so far');
    if (daily.review) parts.push(n(daily.review, 'id', 'ids') + ' no record settles');
    const state =
      daily.phase === 'done' ? '' : daily.waiting ? ` (${daily.waiting})` : ' (still working)';
    out.push(`Run ${daily.run}: ${parts.join(', ')}${state}.`);
  }
  return out;
}
