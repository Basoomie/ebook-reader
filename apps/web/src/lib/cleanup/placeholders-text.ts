/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Converted books' placeholders on /cleanup (the server's placeholders/pass.ts): books "Books
 * without an EPUB" converted from pictures or text had calibre's placeholder title "in",
 * language and cover written over their own by stage 2; this pass puts back what was there and
 * has stage 4 look them up again. The card's words and lines.
 */
import { n } from './cleanup-text';

export type PlaceholderMode = 'off' | 'analyse' | 'on';

export interface PlaceholderItem {
  calibreId: number;
  title: string | null;
  field: string;
  old: unknown;
  new: unknown;
  state: string;
  detail: string | null;
  firstPage: boolean;
}

export interface PlaceholderStatus {
  mode: PlaceholderMode;
  waiting: string | null;
  books: number;
  looked: number;
  counts: Record<string, number>;
  changes: Record<string, number>;
  open: number;
  relook: { total: number; done: number };
  list: PlaceholderItem[];
  listTotal: number;
  offset: number;
}

export const PLACEHOLDER_MODE_LABELS: Record<PlaceholderMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const PLACEHOLDER_HINTS: Record<PlaceholderMode, string> = {
  off: 'Off: the converted books are not looked at.',
  analyse:
    'Preview: what would be put back is listed. Nothing is written; books needing nothing back are looked up again by stage 4.',
  on: 'On: the listed values are written back to Calibre (Undo per batch in the batches list); each book is then looked up again by stage 4.'
};

export const PLACEHOLDER_FIELDS: Record<string, string> = {
  title: 'Title',
  authors: 'Authors',
  publisher: 'Publisher',
  identifiers: 'Store ids',
  languages: 'Languages',
  cover: 'Cover'
};

const STATES: Record<string, string> = {
  proposed: 'to write',
  queued: 'being written',
  applied: 'written',
  skipped: 'left as it is',
  kept: 'left as it is',
  undone: 'undone'
};

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '(none)';
  if (Array.isArray(v)) return v.length ? v.join(', ') : '(none)';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** One change: "Title: in → 今日もいい天気 2", a cover as where it comes from. */
export function placeholderItemLine(item: PlaceholderItem): string {
  const label = PLACEHOLDER_FIELDS[item.field] ?? item.field;
  if (item.field === 'cover')
    return item.firstPage
      ? `${label}: calibre's placeholder → the book's first page`
      : `${label}: calibre's placeholder → the earlier cover`;
  return `${label}: ${show(item.old)} → ${show(item.new)}`;
}

export function placeholderState(item: PlaceholderItem): string {
  const s = STATES[item.state] ?? item.state;
  return item.detail ? `${s} (${item.detail})` : s;
}

/** The card's lines: books looked at, changes per field, stage 4's look again. */
export function placeholderLines(st: PlaceholderStatus | null): string[] {
  if (!st) return [];
  const out = [`${n(st.looked)} of ${n(st.books)} converted books looked at`];
  const byField: Record<string, Record<string, number>> = {};
  for (const [k, v] of Object.entries(st.changes)) {
    const [field, state] = k.split(':');
    (byField[field] ??= {})[state] = v;
  }
  for (const [field, states] of Object.entries(byField)) {
    const parts = Object.entries(states).map(([s, v]) => `${n(v)} ${STATES[s] ?? s}`);
    out.push(`${PLACEHOLDER_FIELDS[field] ?? field}: ${parts.join(', ')}`);
  }
  if (st.relook.total)
    out.push(`Looked up again by stage 4: ${n(st.relook.done)} of ${n(st.relook.total)}`);
  return out;
}
