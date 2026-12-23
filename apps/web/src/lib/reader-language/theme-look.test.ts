/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { CustomTheme } from '$lib/data/theme-option';
import { themeLook, withoutFont, withThemeLook } from './theme-look';

const colors = { fontColor: 'rgba(1,2,3,1)', backgroundColor: 'rgba(4,5,6,1)' } as CustomTheme;
const english = { fontFamilyGroupOne: 'Source Serif', fontSize: 19 };

describe('what a theme sets for a language', () => {
  it('an older theme is Japanese’s and says nothing about English', () => {
    const old = { ...colors, fontFamilyGroupOne: 'Klee One', fontSize: 24 };
    expect(themeLook(old, 'ja')).toEqual({ fontFamilyGroupOne: 'Klee One', fontSize: 24 });
    expect(themeLook(old, 'en')).toEqual({});
  });

  it('unusable values and missing themes set nothing', () => {
    expect(themeLook(undefined, 'ja')).toEqual({});
    expect(themeLook({ ...colors, fontFamilyGroupOne: '', fontSize: 0 }, 'ja')).toEqual({});
  });

  it('changing one language keeps the other and the colours', () => {
    const both = withThemeLook({ ...colors, fontSize: 24 }, 'en', english);
    expect(both).toEqual({ ...colors, fontSize: 24, languages: { en: english } });
    expect(withThemeLook(both, 'ja', {})).toEqual({ ...colors, languages: { en: english } });
    expect(withThemeLook(both, 'en', {})).toEqual({ ...colors, fontSize: 24 });
  });

  it('a deleted font leaves every theme and language that names it', () => {
    const themes = {
      a: { ...colors, fontFamilyGroupOne: 'Gone', fontFamilyGroupTwo: 'Kept', fontSize: 24 },
      b: { ...colors, languages: { en: { ...english, fontFamilyGroupTwo: 'Gone' } } },
      c: colors
    };
    expect(withoutFont(themes, 'Gone')).toEqual({
      a: { ...colors, fontFamilyGroupTwo: 'Kept', fontSize: 24 },
      b: { ...colors, languages: { en: english } },
      c: colors
    });
    expect(withoutFont(themes, 'Other')).toBeNull();
  });
});
