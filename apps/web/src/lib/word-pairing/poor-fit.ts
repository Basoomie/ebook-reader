/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** The warning before Save, on the book page and in the reader (match-by-words.ts FITS_FROM). */
export const poorFitText = (percent: number) =>
  `Only ${percent}% of the lines were found in this book. The recording is probably of another translation, edition or book, so text would light up in the wrong places.`;
