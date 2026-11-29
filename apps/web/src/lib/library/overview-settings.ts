/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableBooleanLocalStorageSubject } from '$lib/data/internal/writable-boolean-local-storage-subject';
import { writableNumberLocalStorageSubject } from '$lib/data/internal/writable-number-local-storage-subject';
import { writableArrayLocalStorageSubject } from '$lib/data/internal/writable-object-local-storage-subject';
import { writableStringLocalStorageSubject } from '$lib/data/internal/writable-string-local-storage-subject';

/**
 * The Library's Overview tab (docs/design/library-overview.md).
 *
 * Global (synced; the server reads `overviewLevelBooks`): the tab on collections, "Your level"
 * and the pace window. Per device, like Home's rows: which sections show and in what order, and
 * the two "Most books / Most you've read" switches.
 */

/** Each collection gets an Overview tab too, counted inside it. */
export const overviewOnCollections$ = writableBooleanLocalStorageSubject()(
  'overviewOnCollections',
  true
);

export const DEFAULT_OVERVIEW_LEVEL_BOOKS = 20;
export const DEFAULT_OVERVIEW_PACE_DAYS = 30;

/** "Your level" is the middle level of this many of your last finished books with one. */
export const overviewLevelBooks$ = writableNumberLocalStorageSubject()(
  'overviewLevelBooks',
  DEFAULT_OVERVIEW_LEVEL_BOOKS
);

/** "At your pace" uses your reading of this many days. */
export const overviewPaceDays$ = writableNumberLocalStorageSubject()(
  'overviewPaceDays',
  DEFAULT_OVERVIEW_PACE_DAYS
);

export type OverviewSectionId =
  | 'totals'
  | 'pace'
  | 'level'
  | 'length'
  | 'genres'
  | 'series'
  | 'arrivals'
  | 'authors';

export interface OverviewSection {
  id: OverviewSectionId;
  hidden: boolean;
}

export const OVERVIEW_SECTION_NAMES: Record<OverviewSectionId, string> = {
  totals: 'Totals',
  pace: 'At your pace',
  level: 'At your level',
  length: 'Length',
  genres: 'Genres',
  series: 'Series',
  arrivals: 'Arrivals',
  authors: 'Authors'
};

export const DEFAULT_OVERVIEW_SECTIONS: readonly OverviewSection[] = (
  Object.keys(OVERVIEW_SECTION_NAMES) as OverviewSectionId[]
).map((id) => ({ id, hidden: false }));

/** The sections and their order on this device (read through normalizeSections). */
export const libraryOverviewSections$ = writableArrayLocalStorageSubject<OverviewSection>()(
  'libraryOverviewSections',
  [...DEFAULT_OVERVIEW_SECTIONS]
);

export type OverviewSort = 'books' | 'read';

export const libraryOverviewGenreSort$ = writableStringLocalStorageSubject<OverviewSort>()(
  'libraryOverviewGenreSort',
  'books'
);

export const libraryOverviewAuthorSort$ = writableStringLocalStorageSubject<OverviewSort>()(
  'libraryOverviewAuthorSort',
  'books'
);

/**
 * A stored list as shown: unknown or repeated ids dropped, a section added later at the end,
 * shown (as Home's rows).
 */
export function normalizeSections(
  stored: readonly unknown[] | null | undefined
): OverviewSection[] {
  const out: OverviewSection[] = [];
  const seen = new Set<string>();
  for (const raw of stored ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const { id, hidden } = raw as { id?: unknown; hidden?: unknown };
    if (typeof id !== 'string' || !(id in OVERVIEW_SECTION_NAMES) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id: id as OverviewSectionId, hidden: hidden === true });
  }
  for (const s of DEFAULT_OVERVIEW_SECTIONS) if (!seen.has(s.id)) out.push({ ...s });
  return out;
}

export function moveSection(
  list: readonly OverviewSection[],
  index: number,
  by: number
): OverviewSection[] {
  const to = index + by;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return [...list];
  const out = [...list];
  const [item] = out.splice(index, 1);
  out.splice(to, 0, item);
  return out;
}

export function setSectionHidden(
  list: readonly OverviewSection[],
  index: number,
  hidden: boolean
): OverviewSection[] {
  return list.map((s, i) => (i === index ? { ...s, hidden } : s));
}

/** A whole number setting within bounds, else its default. */
export function settingNumber(value: unknown, fallback: number, max: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : fallback;
}
