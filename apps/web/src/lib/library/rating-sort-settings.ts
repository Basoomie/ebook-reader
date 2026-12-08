/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableStringLocalStorageSubject } from '$lib/data/internal/writable-string-local-storage-subject';

/**
 * How the Rating sort compares books of different languages (2026-12-08, English books'
 * Goodreads and Amazon US ratings): 'rank' (default) each book against its own language's books,
 * so an English 4.1 on Goodreads sits where a Japanese 4.3 does (the two sites' readers rate on
 * different scales); 'stars' by the score itself. Within one language both give the same order.
 */
export type RatingSortMode = 'rank' | 'stars';

/** Every device; the server reads it (catalog/sort.ts `RATING_SORT_KEY`). */
export const ratingSortAcrossLanguages$ = writableStringLocalStorageSubject<RatingSortMode>()(
  'ratingSortAcrossLanguages',
  'rank'
);

/** The stored value as a mode (anything but 'stars' is the default). */
export function ratingSortMode(raw: unknown): RatingSortMode {
  return raw === 'stars' ? 'stars' : 'rank';
}
