/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** The warning before Save, on the book page and in the reader (the setting "Warn below %"). */
export const poorFitText = (percent: number) =>
  `This recording doesn't read this book's text. Only ${percent}% of its lines were found in the book: it is probably another translation, edition or book. Nothing was changed in your book.`;
