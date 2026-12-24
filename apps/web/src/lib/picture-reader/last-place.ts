/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { clampPage, pageAtFraction, pageFraction } from './page-list';

/**
 * The page a book was at when it left the picture reader on this device (set back to the
 * text reader, from the reader's menu or the book page).
 *
 * Why: the text reader keeps a place by characters. A book of pictures has none, or has them
 * in a few pages only, so the place carried to the text copy and back again (by fraction)
 * comes back as page 1 or as another page. With this, a book that comes back to the picture
 * reader while the text reader's place is still where it was put opens at the same page.
 * When that place has moved (the book was read on in the text reader), it wins as before.
 *
 * Kept in localStorage beside the door's list (this device only; the synced place is the
 * `position` record).
 */
export const LAST_PLACES_KEY = 'pictureLastPlaces';

/** No more books than this are remembered; the oldest go first. */
const KEPT = 200;

/** How far the text reader's place may differ and still count as "where it was put". */
const SAME_PLACE = 0.005;

export interface LastPlace {
  page: number;
  pageCount: number;
  savedAt: number;
  /** The text copy's place right after the book was set back (0-1); null: it had none. */
  textFraction: number | null;
}

type PlaceStorage = Pick<Storage, 'getItem' | 'setItem'>;

const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

function readAll(storage: PlaceStorage | undefined): Record<string, LastPlace> {
  try {
    const raw = storage?.getItem(LAST_PLACES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, LastPlace> = {};
    for (const [bookId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const v = value as Partial<LastPlace> | null;
      if (!v || !whole(v.page) || !whole(v.pageCount) || v.pageCount < 1) continue;
      if (typeof v.savedAt !== 'number' || !Number.isFinite(v.savedAt)) continue;
      const text = v.textFraction;
      if (text !== null && !(typeof text === 'number' && Number.isFinite(text))) continue;
      out[bookId] = {
        page: v.page,
        pageCount: v.pageCount,
        savedAt: v.savedAt,
        textFraction: text
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function readLastPlace(storage: PlaceStorage | undefined, bookId: string): LastPlace | null {
  return readAll(storage)[bookId] ?? null;
}

/** Remembers a book's page, or forgets it (`null`). Storage that can't be written: nothing. */
export function writeLastPlace(
  storage: PlaceStorage | undefined,
  bookId: string,
  place: LastPlace | null
): void {
  try {
    const all = readAll(storage);
    if (!place && !(bookId in all)) return;
    if (place) all[bookId] = place;
    else delete all[bookId];
    const kept = Object.entries(all)
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, KEPT);
    storage?.setItem(LAST_PLACES_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // The book then comes back by the text reader's place, as before.
  }
}

/**
 * Where a book that comes back to the picture reader opens: the remembered page while the
 * text reader's place (`carried`) is still what it was when the book left; null when there
 * is nothing remembered or that place has moved (the caller then goes by `carried`).
 */
export function placeAfterReturn(
  last: LastPlace | null,
  carried: { fraction: number; savedAt: number } | null,
  pageCount: number
): { page: number; savedAt: number } | null {
  if (!last || pageCount < 1) return null;
  const same =
    last.textFraction === null
      ? !carried || carried.fraction === 0
      : !!carried && Math.abs(carried.fraction - last.textFraction) <= SAME_PLACE;
  if (!same) return null;
  const page =
    last.pageCount === pageCount
      ? clampPage(last.page, pageCount)
      : pageAtFraction(pageFraction(last.page, last.pageCount), pageCount);
  return { page, savedAt: last.savedAt };
}
