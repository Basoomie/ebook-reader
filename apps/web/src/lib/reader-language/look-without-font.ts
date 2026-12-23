/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { StoredLanguageLook } from '$lib/data/store';

type Looks = Record<string, StoredLanguageLook>;
const FONTS = ['fontFamilyGroupOne', 'fontFamilyGroupTwo'] as const;

/**
 * The languages' settings with each font `gone` names replaced by the same language's font in
 * `instead`, else by the starting one. Null when nothing changed.
 */
export function looksWithoutFonts(
  looks: Looks,
  gone: (font: string) => boolean,
  instead: Looks = {}
): Looks | null {
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(looks).map(([language, look]) => {
      const own: Record<string, unknown> = { ...look?.own };
      for (const key of FONTS) {
        const font = own[key];
        if (typeof font !== 'string' || !gone(font)) continue;
        changed = true;
        delete own[key];
        const kept = (instead[language]?.own as Record<string, unknown> | undefined)?.[key];
        if (typeof kept === 'string' && !gone(kept)) own[key] = kept;
      }
      return [language, look?.own ? { ...look, own } : look];
    })
  ) as Looks;
  return changed ? next : null;
}
