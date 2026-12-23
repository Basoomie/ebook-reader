/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { LocalFont } from '$lib/data/fonts';
import { languageLooks$ } from '$lib/data/store';
import { JAPANESE_LOOK, lookOf } from './book-look';
import {
  addableLanguages,
  changeLanguage,
  listedLanguages,
  lookLanguage,
  startingLook
} from './language-looks';

afterEach(() => languageLooks$.next({}));

describe('a language’s own settings', () => {
  it('start with English’s look, smaller and to the edges on a phone', () => {
    const english = lookOf('en').settings;
    expect(english.fontFamilyGroupOne.getValue()).toBe(LocalFont.SOURCESERIF);
    expect(english.writingMode.getValue()).toBe('horizontal-tb');
    expect(startingLook(false)).toMatchObject({ fontSize: 20, secondDimensionMaxValue: 640 });
    expect(startingLook(true)).toMatchObject({ fontSize: 18, secondDimensionMaxValue: 0 });
  });

  it('keep only what was changed, apart from every other language', () => {
    const seen: number[] = [];
    const sub = lookOf('en').settings.fontSize.subscribe((v) => seen.push(v));
    const japanese = JAPANESE_LOOK.settings.fontSize.getValue();
    const start = startingLook().fontSize;

    lookOf('en').settings.fontSize.next(start);
    expect(languageLooks$.getValue()).toEqual({});
    lookOf('en').settings.fontSize.next(31);
    lookOf('de').settings.lineHeight.next(1.9);

    expect(languageLooks$.getValue()).toEqual({
      en: { own: { fontSize: 31 } },
      de: { own: { lineHeight: 1.9 } }
    });
    expect(seen).toEqual([start, 31]);
    expect(lookOf('en').stored('fontSize')).toBe('31');
    expect(JAPANESE_LOOK.settings.fontSize.getValue()).toBe(japanese);
    sub.unsubscribe();
  });

  it('are the starting ones where the stored value can’t be used', () => {
    languageLooks$.next({ en: { own: { fontSize: 'big', writingMode: 3 } } });
    expect(lookOf('en').settings.fontSize.getValue()).toBe(startingLook().fontSize);
    expect(lookOf('en').settings.writingMode.getValue()).toBe('horizontal-tb');
  });
});

describe('the list of languages', () => {
  it('has Japanese and English, then the added ones; one can use another’s', () => {
    expect(listedLanguages().map((l) => l.id)).toEqual(['ja', 'en']);
    expect(lookLanguage('de')).toBeNull();
    changeLanguage('de', { same: 'ja' });
    expect(listedLanguages()[2]).toEqual({ id: 'de', label: 'German', same: 'ja' });
    expect(lookLanguage('de')).toBe('ja');
    changeLanguage('de', { own: {} });
    expect(lookLanguage('de')).toBe('de');
    changeLanguage('de', null);
    expect(lookLanguage('de')).toBeNull();
  });

  it('offers what isn’t listed and is read from left to right', () => {
    const offered = addableLanguages({ de: { same: 'en' } }).map((l) => l.id);
    expect(offered).toEqual(expect.arrayContaining(['fr', 'ko', 'zh']));
    for (const id of ['ja', 'en', 'de', 'ar', 'he']) expect(offered).not.toContain(id);
  });
});
