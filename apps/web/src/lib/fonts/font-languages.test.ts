/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { GoogleFontFamily } from '$lib/library/api';
import { fontsFor, sampleOf } from './font-languages';
import { cssFontName } from './font-names';

const font = (family: string, popularity: number | null, subsets?: string[]): GoogleFontFamily => ({
  family,
  category: 'Serif',
  weights: [400],
  status: 'available',
  popularity,
  subsets
});
const families = [
  font('Latin', 9, ['latin']),
  font('Wide', 5, ['latin', 'latin-ext', 'cyrillic']),
  font('Kazakh', 7, ['latin', 'cyrillic', 'cyrillic-ext']),
  font('Mincho', 3, ['japanese', 'latin']),
  font('Hangul', 4, ['korean']),
  font('Ethiopic', null, ['ethiopic'])
];
const names = (language: string) => fontsFor(language, families).map((f) => f.family);

describe('Google fonts for a language', () => {
  it('are those with its letters, the most used first', () => {
    expect(names('ja')).toEqual(['Mincho']);
    expect(names('es')).toEqual(['Mincho', 'Wide', 'Kazakh', 'Latin']);
    expect(names('pl')).toEqual(['Wide']);
    expect(names('ru')).toEqual(['Wide', 'Kazakh']);
    expect(names('kk')).toEqual(['Kazakh']);
    expect(names('ko')).toEqual(['Hangul']);
    expect(names('am')).toEqual(['Ethiopic']);
    expect(names('vi')).toEqual([]);
  });

  it('from an older server are Japanese ones', () => {
    const old = [{ ...families[3], subsets: undefined }];
    expect(fontsFor('ja', old)).toHaveLength(1);
    expect(fontsFor('es', old)).toHaveLength(0);
  });

  it('have a sample in the language', () => {
    expect(sampleOf('es')).toBe('español: miércoles, 14 de octubre de 2026');
    expect(sampleOf('ru')).toMatch(/октября/);
    expect(sampleOf('xx')).not.toBe('');
  });
});

it('a name with a word starting with a digit is quoted for a style, any other left', () => {
  expect(cssFontName('M PLUS 1p')).toBe("'M PLUS 1p'");
  expect(cssFontName('Klee One')).toBe('Klee One');
  expect(cssFontName('"Mine 2", serif')).toBe('"Mine 2", serif');
});
