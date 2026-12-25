/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableBooleanLocalStorageSubject } from '$lib/data/internal/writable-boolean-local-storage-subject';
import { writableNumberLocalStorageSubject } from '$lib/data/internal/writable-number-local-storage-subject';
import { writableStringLocalStorageSubject } from '$lib/data/internal/writable-string-local-storage-subject';
import type { PageDirection } from './page-list';
import { PAGE_TEXT_MIN_SIZE_DEFAULT, type PageTextMode } from './page-text';
import type { PictureViewChoice } from './views';

/**
 * The picture reader's settings (docs/design/picture-reader.md 5.1; Settings › Reader ›
 * Picture books). The look is per device, like the text reader's: copied by "Copy settings
 * from another device". The rule (its switch and two numbers, below) is the same on every
 * device.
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

/**
 * The view (package 3): Automatic shows two pages on a screen wider than tall, one page on a
 * tall one, and a long-strip book as one strip. A book can keep its own (views.ts `BookView`).
 */
export const pictureReaderView$ = writableStringLocalStorageSubject<PictureViewChoice>()(
  'pictureReaderView',
  'auto'
);

/** A zoom stays when the page is turned; off: every page starts whole again. */
export const pictureReaderKeepZoom$ = writableBooleanLocalStorageSubject()(
  'pictureReaderKeepZoom',
  false
);

/** The look of the pictures: inverted, in greys, and darker by so many percent (0-80). */
export const pictureReaderInvert$ = writableBooleanLocalStorageSubject()(
  'pictureReaderInvert',
  false
);
export const pictureReaderGreyscale$ = writableBooleanLocalStorageSubject()(
  'pictureReaderGreyscale',
  false
);
export const pictureReaderDim$ = writableNumberLocalStorageSubject()('pictureReaderDim', 0);

/**
 * Text over the pages (package 2; page-text.ts): shown when the pointer is over a bubble or it
 * is tapped, always, or not at all; and the smallest size its letters are shown at, in screen
 * pixels (0: exactly as large as the print).
 */
export const pictureReaderPageText$ = writableStringLocalStorageSubject<PageTextMode>()(
  'pictureReaderPageText',
  'hover'
);
export const pictureReaderPageTextMinSize$ = writableNumberLocalStorageSubject()(
  'pictureReaderPageTextMinSize',
  PAGE_TEXT_MIN_SIZE_DEFAULT
);

export const PAGES_AHEAD_DEFAULT = 3;
export const PAGES_AHEAD_MAX = 20;

/** How many pages after the one shown are made ready before they are turned to. */
export const pictureReaderPagesAhead$ = writableNumberLocalStorageSubject()(
  'pictureReaderPagesAhead',
  PAGES_AHEAD_DEFAULT
);

/**
 * The rule (docs/design/picture-reader.md section 4; the same on every device, synced).
 *
 * On: a book left on "Automatic" opens in the picture reader when the server's reading of its
 * own pages calls it a picture book. Off (as it starts): Automatic opens every book in the
 * text reader, as before the picture reader existed.
 */
export const pictureBooksAutomatic$ = writableBooleanLocalStorageSubject()(
  'pictureBooksAutomatic',
  false
);

/** The rule's two numbers; the server reads them (pages/picture-rule.ts, the same ranges). */
export const PICTURE_RULE_DEFAULTS = { minSharePercent: 90, maxChars: 2000 } as const;
export const PICTURE_RULE_LIMITS = {
  minSharePercent: { min: 50, max: 100 },
  maxChars: { min: 0, max: 20000 }
} as const;

/** A picture book has at least this share of pages that are one picture and nothing else. */
export const pictureBookMinSharePercent$ = writableNumberLocalStorageSubject()(
  'pictureBookMinSharePercent',
  PICTURE_RULE_DEFAULTS.minSharePercent
);

/** …and at most this many characters of text on its other pages. */
export const pictureBookMaxChars$ = writableNumberLocalStorageSubject()(
  'pictureBookMaxChars',
  PICTURE_RULE_DEFAULTS.maxChars
);

/** A typed number within the rule's range, else the default (what the server would use). */
export function ruleNumberOf(key: keyof typeof PICTURE_RULE_LIMITS, value: unknown): number {
  const n = Math.round(Number(value));
  const { min, max } = PICTURE_RULE_LIMITS[key];
  return value !== '' && value !== null && Number.isFinite(n) && n >= min && n <= max
    ? n
    : PICTURE_RULE_DEFAULTS[key];
}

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
