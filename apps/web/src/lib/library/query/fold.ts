/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** The form search terms and names are compared in (the server's catalog/fold.ts). */
export function foldForSearch(text: string): string {
  return text.normalize('NFKC').toLowerCase();
}
