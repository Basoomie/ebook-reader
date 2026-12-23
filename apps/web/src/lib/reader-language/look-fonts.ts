/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { LocalFont } from '$lib/data/fonts';

/** The fonts offered for a language, main and second, with the user's own ones after them. */
export function lookFonts(language: string, own: readonly string[]) {
  return language === 'ja'
    ? {
        one: [
          LocalFont.NOTOSERIFJP,
          LocalFont.KZUDMINCHO,
          LocalFont.GENEI,
          LocalFont.SHIPPORIMINCHO,
          LocalFont.KLEEONE,
          LocalFont.KLEEONESEMIBOLD,
          LocalFont.SERIF,
          ...own
        ] as string[],
        two: [LocalFont.NOTOSANSJP, LocalFont.KZUDGOTHIC, LocalFont.SANSSERIF, ...own] as string[]
      }
    : {
        one: [LocalFont.SOURCESERIF, LocalFont.SERIF, LocalFont.SANSSERIF, ...own] as string[],
        two: [LocalFont.SANSSERIF, LocalFont.SOURCESERIF, LocalFont.SERIF, ...own] as string[]
      };
}

/** The fonts to choose from, with the one in use even when it isn't among them. */
export const withCurrent = (fonts: string[], current: string) =>
  fonts.includes(current) ? fonts : [current, ...fonts];
