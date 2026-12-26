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
import { STEP } from './run-steps';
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
  /** Converted EPUBs follow Calibre (the server's epub-follow/follow.ts): its own mode. */
  epub: EpubFollowStatus | null;
}

export interface EpubFollowItem {
  calibreId: number;
  kind: 'placeholder' | 'import';
  state: 'due' | 'claimed' | 'failed' | 'unreadable' | 'held';
  reason: 'first' | 'changed' | null;
  fields: string[];
  /** The title inside the EPUB when it was first looked at. */
  fileTitle: string | null;
  /** Calibre's title to be written. */
  title: string | null;
  detail: string | null;
  tries: number;
}

export interface EpubFollowStatus {
  mode: PlaceholderMode;
  books: number;
  counts: Record<string, number>;
  kinds: Record<string, number>;
  quietMinutes: number;
  list: EpubFollowItem[];
  listTotal: number;
  offset: number;
}

export const EPUB_FOLLOW_HINTS: Record<PlaceholderMode, string> = {
  off: 'Off: the converted EPUBs are not looked at.',
  analyse:
    'Preview: the EPUBs whose title, authors, series, language or cover differ from Calibre are listed. Nothing is written.',
  on: "On: Calibre's values are written into each listed EPUB, and again whenever they change in Calibre."
};

const EPUB_FIELDS: Record<string, string> = {
  title: 'title',
  authors: 'authors',
  series: 'series',
  languages: 'language',
  cover: 'cover'
};

const EPUB_STATES: Record<string, string> = {
  due: 'to write',
  claimed: 'being written',
  failed: 'failed',
  unreadable: 'could not be read',
  held: 'held'
};

/** One EPUB: "in → 今日もいい天気 2 · title, language · to write". */
export function epubFollowLine(item: EpubFollowItem): string {
  const fields = item.fields.map((f) => EPUB_FIELDS[f] ?? f).join(', ');
  const what =
    item.reason === 'changed'
      ? `changed in Calibre: ${fields}`
      : item.fileTitle !== null && item.title !== null && item.fileTitle !== item.title
        ? `${item.fileTitle} → ${item.title}${fields ? ` · ${fields}` : ''}`
        : fields;
  const state = EPUB_STATES[item.state] ?? item.state;
  return [what, item.detail ? `${state} (${item.detail})` : state].filter(Boolean).join(' · ');
}

/** The EPUB section's lines: books, written, to write, listed. */
export function epubFollowLines(st: EpubFollowStatus | null): string[] {
  if (!st) return [];
  const c = (k: string) => st.counts[k] ?? 0;
  const looked = Object.values(st.counts).reduce((a, b) => a + b, 0);
  const out = [`${n(looked)} of ${n(st.books)} converted EPUBs looked at`];
  if (c('same') || c('embedded'))
    out.push(
      `Hold Calibre's values: ${n(c('same') + c('embedded'))} (${n(c('embedded'))} written)`
    );
  if (c('due') || c('claimed'))
    out.push(
      `To write: ${n(c('due') + c('claimed'))} (a book changed in Calibre waits ${n(st.quietMinutes)} minutes for its last change)`
    );
  if (c('failed')) out.push(`Failed: ${n(c('failed'))}`);
  if (c('held'))
    out.push(
      `Held: ${n(c('held'))} (Calibre's authors leave out someone the EPUB credits; written once Calibre names them)`
    );
  if (c('unreadable')) out.push(`Could not be read: ${n(c('unreadable'))}`);
  if (c('gone')) out.push(`No longer in Calibre: ${n(c('gone'))}`);
  return out;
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
    out.push(`Looked up again by “${STEP.s4.n}”: ${n(st.relook.done)} of ${n(st.relook.total)}`);
  return out;
}
