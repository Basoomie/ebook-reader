/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writableBooleanLocalStorageSubject } from '$lib/data/internal/writable-boolean-local-storage-subject';
import { writableArrayLocalStorageSubject } from '$lib/data/internal/writable-object-local-storage-subject';
import { writableStringLocalStorageSubject } from '$lib/data/internal/writable-string-local-storage-subject';
import type { ReviewSite } from '$lib/library/api';

/**
 * Book reviews on the book page (2026-12-02, docs/design/book-reviews.md), Settings › Library ›
 * Reviews.
 */

export const REVIEW_SITES: readonly ReviewSite[] = ['bookmeter', 'amazon_jp', 'natively'];

/** Per device: the sources shown as tabs, in this order (a source left out is hidden). */
export const reviewSources$ = writableArrayLocalStorageSubject<ReviewSite>()('reviewSources', [
  ...REVIEW_SITES
]);

/**
 * English books' sources (2026-12-08): Goodreads' reviews as a tab. Amazon US has only its
 * summary, shown beside "What readers say" (the Amazon summary setting), never a tab. Its own
 * list, so a device's saved Japanese list never hides it.
 */
export const ENGLISH_REVIEW_SITES: readonly ReviewSite[] = ['goodreads'];
export const reviewSourcesEnglish$ = writableArrayLocalStorageSubject<ReviewSite>()(
  'reviewSourcesEnglish',
  [...ENGLISH_REVIEW_SITES]
);

/** The tabs' order on this device: the Japanese books' sources, then the English books'. */
export function reviewOrder(
  japanese: readonly ReviewSite[],
  english: readonly ReviewSite[]
): ReviewSite[] {
  return [
    ...japanese.filter((s) => REVIEW_SITES.includes(s)),
    ...english.filter((s) => ENGLISH_REVIEW_SITES.includes(s))
  ];
}

/** Per device: Amazon's AI summary above Amazon's reviews (the user's choice 4: on). */
export const reviewAmazonSummary$ = writableBooleanLocalStorageSubject()(
  'reviewAmazonSummary',
  true
);

/**
 * Per device: the review strip under the description (the user's choice 5): off by default,
 * fed by the first source's best reviews or by every source in turn.
 */
export type ReviewStripMode = 'off' | 'first' | 'every';
export const reviewStrip$ = writableStringLocalStorageSubject<ReviewStripMode>()(
  'reviewStrip',
  'off'
);

/**
 * Spoilers, the same on every device (as the summaries' blur): blurred until the book is
 * Completed (default), hidden until then, or always shown.
 */
export type ReviewSpoilers = 'blur' | 'hide' | 'show';
export const reviewSpoilers$ = writableStringLocalStorageSubject<ReviewSpoilers>()(
  'reviewSpoilers',
  'blur'
);

/**
 * Per device: "What readers say" (2026-12-06), the AI card of the reviews: at the top of the
 * reviews panel (on) and one line after the description on the book page (off).
 */
export const readersSayPanel$ = writableBooleanLocalStorageSubject()('readersSayPanel', true);
export const readersSayBookPage$ = writableBooleanLocalStorageSubject()(
  'readersSayBookPage',
  false
);
