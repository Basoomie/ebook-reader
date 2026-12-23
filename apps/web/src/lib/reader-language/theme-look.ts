/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { CustomTheme, ThemeTypography } from '$lib/data/theme-option';

/**
 * A theme's font, second font and size for each language (docs/design/reader-languages.md
 * section 13). They are laid over the language's own settings while the theme is on
 * (book-look.ts), never written into them.
 */

/** The languages with look settings of their own; the theme editor shows a set for each. */
export const LOOK_LANGUAGES: { id: string; label: string }[] = [{ id: 'ja', label: 'Japanese' }];

export const THEME_LOOK_KEYS = ['fontFamilyGroupOne', 'fontFamilyGroupTwo', 'fontSize'] as const;
export type ThemeLookKey = (typeof THEME_LOOK_KEYS)[number];

export function isThemeLookKey(key: string): key is ThemeLookKey {
  return (THEME_LOOK_KEYS as readonly string[]).includes(key);
}

/** What a theme sets for a language: only usable values, so a missing one is not set. */
export function themeLook(theme: CustomTheme | undefined, language: string): ThemeTypography {
  // Japanese's values are the theme's own fields, where themes kept them before languages.
  const from = language === 'ja' ? theme : theme?.languages?.[language];
  const look: ThemeTypography = {};
  if (from?.fontFamilyGroupOne) look.fontFamilyGroupOne = from.fontFamilyGroupOne;
  if (from?.fontFamilyGroupTwo) look.fontFamilyGroupTwo = from.fontFamilyGroupTwo;
  if (typeof from?.fontSize === 'number' && from.fontSize > 0) look.fontSize = from.fontSize;
  return look;
}

/** The theme with these values for a language; what it sets for other languages is kept. */
export function withThemeLook(
  theme: CustomTheme,
  language: string,
  look: ThemeTypography
): CustomTheme {
  if (language === 'ja') {
    const next = { ...theme };
    for (const key of THEME_LOOK_KEYS) delete next[key];
    return { ...next, ...look };
  }
  const languages = { ...theme.languages };
  delete languages[language];
  if (Object.keys(look).length) languages[language] = look;
  const next = { ...theme };
  delete next.languages;
  return Object.keys(languages).length ? { ...next, languages } : next;
}

/** The themes without a deleted font, or null when none names it. */
export function withoutFont(
  themes: Record<string, CustomTheme>,
  font: string
): Record<string, CustomTheme> | null {
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(themes).map(([name, theme]) => {
      let result = theme;
      for (const language of ['ja', ...Object.keys(theme.languages ?? {})]) {
        const look = themeLook(result, language);
        if (look.fontFamilyGroupOne !== font && look.fontFamilyGroupTwo !== font) continue;
        if (look.fontFamilyGroupOne === font) delete look.fontFamilyGroupOne;
        if (look.fontFamilyGroupTwo === font) delete look.fontFamilyGroupTwo;
        result = withThemeLook(result, language, look);
        changed = true;
      }
      return [name, result];
    })
  );
  return changed ? next : null;
}
