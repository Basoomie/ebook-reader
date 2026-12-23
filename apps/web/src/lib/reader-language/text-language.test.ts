/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { countLetters, provenLanguage } from './text-language';

const JA = '吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。';
const EN = 'It is a truth universally acknowledged, that a man must be in want of a wife. ';
const DE = 'Es war einmal ein kleines Mädchen, das hatte jeder lieb, der sie nur ansah. ';
const ZH = '道可道非常道名可名非常名無名天地之始有名萬物之母';
const proves = (text: string) => provenLanguage(countLetters(text));

describe('what a text proves', () => {
  it('proves Japanese and English from enough text', () => {
    expect(proves(JA.repeat(300))).toBe('ja');
    expect(proves(EN.repeat(150))).toBe('en');
  });

  it('keeps a Japanese book with English words in it Japanese', () => {
    expect(proves(JA.repeat(300) + EN.repeat(20))).toBe('ja');
  });

  it('proves nothing from little text, mixed text, another language or Chinese', () => {
    expect(proves('')).toBeNull();
    expect(proves(JA.repeat(50))).toBeNull();
    expect(proves(EN.repeat(150) + JA.repeat(60))).toBeNull();
    expect(proves(DE.repeat(150))).toBeNull();
    expect(proves(ZH.repeat(300))).toBeNull();
    expect(proves(ZH.repeat(300) + 'の'.repeat(20))).toBeNull();
  });
});
