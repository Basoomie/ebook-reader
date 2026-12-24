/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableNumberLocalStorageSubject } from '$lib/data/internal/writable-number-local-storage-subject';
import { writableStringLocalStorageSubject } from '$lib/data/internal/writable-string-local-storage-subject';
import type { PageDirection } from './page-list';

/**
 * The picture reader's settings (docs/design/picture-reader.md 5.1; Settings › Reader ›
 * Picture books). Per device, like the text reader's look: copied by "Copy settings from
 * another device".
 */

/** The way pages turn in a book whose file states no direction. */
export const pictureReaderDirection$ = writableStringLocalStorageSubject<PageDirection>()(
  'pictureReaderDirection',
  'rtl'
);

export const PICTURE_FITS = ['page', 'width', 'height', 'original'] as const;
export type PictureFit = (typeof PICTURE_FITS)[number];

export const PICTURE_FIT_LABELS: Record<PictureFit, string> = {
  page: 'Whole page',
  width: 'Width',
  height: 'Height',
  original: 'Original size'
};

/** How a page is fitted to the screen. */
export const pictureReaderFit$ = writableStringLocalStorageSubject<PictureFit>()(
  'pictureReaderFit',
  'page'
);

export const PAGES_AHEAD_DEFAULT = 3;
export const PAGES_AHEAD_MAX = 20;

/** How many pages after the one shown are made ready before they are turned to. */
export const pictureReaderPagesAhead$ = writableNumberLocalStorageSubject()(
  'pictureReaderPagesAhead',
  PAGES_AHEAD_DEFAULT
);

export function fitOf(value: unknown): PictureFit {
  return PICTURE_FITS.includes(value as PictureFit) ? (value as PictureFit) : 'page';
}

export function directionOf(value: unknown): PageDirection {
  return value === 'ltr' ? 'ltr' : 'rtl';
}

export function pagesAheadOf(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return PAGES_AHEAD_DEFAULT;
  return Math.min(PAGES_AHEAD_MAX, Math.max(0, n));
}
