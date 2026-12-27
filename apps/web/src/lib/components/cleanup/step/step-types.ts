/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { AudioCoverKey } from './book-cover-loader';

/** The audiobook a cover is of (book-cover.svelte's `audio`). */
export type AudioCoverRef = AudioCoverKey;

/** One book as a row draws it (step-book.svelte): its cover, title and small lines. */
export interface BookRef {
  title: string;
  /** The small grey lines under the title (author · publisher, then format · size …). */
  lines?: string[];
  /** Small links at the end of a line (a book's store pages), by the line's place in `lines`. */
  lineLinks?: { label: string; url: string }[][];
  /** A Calibre book's cover: the reader's library id and the book's Calibre id. */
  library?: string | null;
  calibreId?: number | null;
  /** An audiobook's cover. */
  audio?: AudioCoverRef | null;
  /** Where "Open in the library" goes; no link without it. */
  href?: string | null;
  /** The link's words ("Open in Audiobookshelf" on the audiobook pages). */
  linkLabel?: string;
}

/** One side of a two-book card (step-pair.svelte). */
export interface BookSide extends BookRef {
  /** The small heading over the book: "New file", "The book you have", "Left"… */
  side?: string;
}

/** One choice of a question (step-question.svelte). */
export interface Choice {
  id: string;
  label: string;
}
