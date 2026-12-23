/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The first readable language tag of an EPUB's `dc:language` (one or several, each plain text
 * or, with attributes, an object with `#text`); '' when there is none.
 */
export function epubLanguage(values: unknown): string {
  for (const value of Array.isArray(values) ? values : [values]) {
    const text = typeof value === 'object' && value ? value['#text'] : value;
    try {
      const [tag] = typeof text === 'string' ? Intl.getCanonicalLocales(text.trim()) : [];
      if (tag) return tag;
    } catch {
      // Not a language tag ("en_US"): the next one.
    }
  }
  return '';
}
