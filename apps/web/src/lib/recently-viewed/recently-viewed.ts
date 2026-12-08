/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Recently viewed (2026-11-24, docs/design/recently-viewed.md): pure rules, no storage.
 *
 * One synced record per book whose details page you looked at (kind "recently-viewed",
 * id = the book id, data { viewedAt }). Viewing it again moves it to the front. The cards
 * come from the catalog, so no title is kept; a removed book is a deletion marker.
 *
 * Part 2 (2026-11-30): series, authors and tags you opened in the Library are kept in the
 * same list, one record each, id `g:<FNV-1a 64 of "<by>\0<library>\0<name>">`, data
 * { viewedAt, by, name, library } (a name can't be drawn from an id). One limit over all.
 */

import { termOfGroupName } from '$lib/library/tag-terms';
import { fnv1a64 } from '$lib/search-history/search-history';

export const RECENTLY_VIEWED_KIND = 'recently-viewed';

export type ViewedGroupBy = 'series' | 'author' | 'tag';
const GROUP_BYS: readonly ViewedGroupBy[] = ['series', 'author', 'tag'];
export const MAX_GROUP_NAME = 1000;

/** A series, author or tag page as it was opened ('' library: every library). */
export interface ViewedGroup {
  by: ViewedGroupBy;
  name: string;
  library: string;
}

export interface ViewedEntry {
  /** The record id: a book id, or `g:<hash>` for a series, author or tag. */
  id: string;
  viewedAt: number;
  /** null for a book. */
  group: ViewedGroup | null;
}

/** What the switches choose between. */
export type ViewedKind = 'book' | ViewedGroupBy;
export type ViewedKinds = Record<ViewedKind, boolean>;
export const ALL_KINDS: ViewedKinds = { book: true, series: true, author: true, tag: true };

export function kindOf(entry: ViewedEntry): ViewedKind {
  return entry.group?.by ?? 'book';
}

/** Only the kinds switched on (the list itself keeps the others). */
export function ofKinds(entries: readonly ViewedEntry[], kinds: ViewedKinds): ViewedEntry[] {
  return entries.filter((e) => kinds[kindOf(e)]);
}

export function isGroupEntryId(id: string): boolean {
  return id.startsWith('g:');
}

/** The record id of a series, author or tag: the same page is always one record. */
export function groupEntryId(group: ViewedGroup): string {
  return `g:${fnv1a64(`${group.by}\0${group.library}\0${group.name}`)}`;
}

/** The data stored for a series, author or tag. */
export function groupRecordData(group: ViewedGroup, viewedAt: number) {
  return { viewedAt, by: group.by, name: group.name, library: group.library };
}

/** A page's group as remembered, or null when it isn't one (No series, a bad name). */
export function viewedGroup(
  by: string,
  name: string | null | undefined,
  library: string | null | undefined
): ViewedGroup | null {
  if (!GROUP_BYS.includes(by as ViewedGroupBy)) return null;
  if (typeof name !== 'string' || name === '' || name.length > MAX_GROUP_NAME) return null;
  // One tag across languages (Q7): a stage-5 term is one record whichever name its page shows
  // ("Fantasy", 「ファンタジー」 or both), kept under its Japanese label.
  const term = by === 'tag' ? termOfGroupName(name) : undefined;
  return { by: by as ViewedGroupBy, name: term ? term.ja : name, library: library ?? '' };
}

/** What is kept: the last N items (books, series, authors and tags together), the last N days, or everything. */
export type KeepMode = 'books' | 'days' | 'all';

export interface Keep {
  mode: KeepMode;
  books: number;
  days: number;
}

export const KEEP_BOOKS_DEFAULT = 100;
export const KEEP_BOOKS_MIN = 1;
export const KEEP_BOOKS_MAX = 1000;
export const KEEP_DAYS_DEFAULT = 30;
export const KEEP_DAYS_MIN = 1;
export const KEEP_DAYS_MAX = 3650;
export const DWELL_DEFAULT = 3;
export const DWELL_MAX = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A stored number as a whole number within its bounds (a bad value reads as the default). */
export function clampSetting(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function keepMode(value: unknown): KeepMode {
  return value === 'days' || value === 'all' ? value : 'books';
}

/** A stored record as an entry, or null when it is deleted or not usable. */
export function entryOf(record: {
  id: string;
  deletedAt: number | null;
  data: Record<string, unknown>;
}): ViewedEntry | null {
  if (record.deletedAt !== null) return null;
  const viewedAt = record.data?.viewedAt;
  if (!record.id || typeof viewedAt !== 'number' || !Number.isFinite(viewedAt)) return null;
  if (!isGroupEntryId(record.id)) return { id: record.id, viewedAt, group: null };
  const { by, name, library } = record.data;
  if (typeof library !== 'string') return null;
  const group = viewedGroup(String(by), name as string, library);
  if (!group || groupEntryId(group) !== record.id) return null;
  return { id: record.id, viewedAt, group };
}

export function newestFirst(a: ViewedEntry, b: ViewedEntry): number {
  return b.viewedAt - a.viewedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The entries the limit keeps, newest first. */
export function kept(entries: readonly ViewedEntry[], keep: Keep, now: number): ViewedEntry[] {
  const sorted = [...entries].sort(newestFirst);
  if (keep.mode === 'all') return sorted;
  if (keep.mode === 'books') return sorted.slice(0, keep.books);
  const since = now - keep.days * DAY_MS;
  return sorted.filter((e) => e.viewedAt >= since);
}

/** The entries to remove (record ids): those the limit no longer keeps, of every kind. */
export function trimIds(entries: readonly ViewedEntry[], keep: Keep, now: number): string[] {
  const stay = new Set(kept(entries, keep, now).map((e) => e.id));
  return entries.filter((e) => !stay.has(e.id)).map((e) => e.id);
}

/** The local calendar day of a time, as a sortable key (yyyy-mm-dd). */
function dayKey(time: number): string {
  const d = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayLabel(time: number, now: number): string {
  const key = dayKey(time);
  if (key === dayKey(now)) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (key === dayKey(yesterday.getTime())) return 'Yesterday';
  const d = new Date(time);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' })
  });
}

export interface ViewedDay<T> {
  key: string;
  label: string;
  items: T[];
}

/** Items (newest first) under day headings: Today, Yesterday, then dates. */
export function groupByDay<T>(
  items: readonly T[],
  timeOf: (item: T) => number,
  now: number
): ViewedDay<T>[] {
  const out: ViewedDay<T>[] = [];
  for (const item of items) {
    const time = timeOf(item);
    const key = dayKey(time);
    const last = out[out.length - 1];
    if (last?.key === key) last.items.push(item);
    else out.push({ key, label: dayLabel(time, now), items: [item] });
  }
  return out;
}

/** The empty list's words: "Books, series and tags you open show up here." (the kinds on). */
export function viewedEmptyText(kinds: ViewedKinds): string {
  const on = [
    kinds.book ? 'books' : '',
    kinds.series ? 'series' : '',
    kinds.author ? 'authors' : '',
    kinds.tag ? 'tags' : ''
  ].filter(Boolean);
  if (!on.length) {
    return 'Nothing is remembered. Choose what to remember in Settings › Library › Recently viewed.';
  }
  if (on.length === 1 && on[0] === 'books') return 'Books whose details you open show up here.';
  const words = on.length === 1 ? on[0] : `${on.slice(0, -1).join(', ')} and ${on[on.length - 1]}`;
  return `${words[0].toUpperCase()}${words.slice(1)} you open show up here.`;
}
