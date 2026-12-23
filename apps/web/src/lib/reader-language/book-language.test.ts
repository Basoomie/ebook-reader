/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { decideLanguage, pageLang, tagLanguage } from './book-language';

const decide = (facts: Partial<Parameters<typeof decideLanguage>[0]>) =>
  decideLanguage({ text: null, unknown: 'ja', ...facts });

describe('a book’s language', () => {
  it('is Calibre’s, the first real one, whatever the file says', () => {
    expect(decide({ calibre: ['eng', 'jpn'], file: 'ja' })).toEqual({
      language: 'en',
      from: 'calibre'
    });
    expect(decide({ calibre: ['und', 'deu'] })).toEqual({ language: 'de', from: 'calibre' });
  });

  it('is the text’s where it clearly contradicts the tag, both ways', () => {
    expect(decide({ calibre: ['jpn'], text: 'en' })).toEqual({
      language: 'en',
      from: 'text',
      overruled: { language: 'ja', from: 'calibre' }
    });
    expect(decide({ file: 'en-US', text: 'ja' })).toEqual({
      language: 'ja',
      from: 'text',
      overruled: { language: 'en', from: 'file' }
    });
  });

  it('is the file’s only when Calibre’s record isn’t known', () => {
    expect(decide({ file: 'en-GB' })).toEqual({ language: 'en', from: 'file' });
    // Calibre knows the book and has no language for it.
    expect(decide({ calibre: [], file: 'en', unknown: 'ja' })).toEqual({
      language: 'ja',
      from: 'setting'
    });
  });

  it('is the text’s alone without a tag, else the setting’s', () => {
    expect(decide({ text: 'en' })).toEqual({ language: 'en', from: 'text' });
    expect(decide({ file: 'english', text: 'en' })).toEqual({ language: 'en', from: 'text' });
    expect(decide({ unknown: 'en' })).toEqual({ language: 'en', from: 'setting' });
    expect(decide({ unknown: 'nonsense' })).toEqual({ language: 'ja', from: 'setting' });
  });
});

describe('tags', () => {
  it('names a language or none', () => {
    const tags = [
      'ja',
      'jpn',
      'JA-JP',
      'en_US',
      'fre',
      'grc',
      'und',
      'mul',
      'english',
      '',
      undefined
    ];
    expect(tags.map(tagLanguage)).toEqual([
      ...['ja', 'ja', 'ja', 'en', 'fr', 'grc'],
      ...[null, null, null, null, null]
    ]);
  });

  it('keeps the file’s own tag on the page while it says the same', () => {
    expect(pageLang('en', 'en-GB')).toBe('en-GB');
    expect(pageLang('ja', 'en')).toBe('ja');
    expect(pageLang('ja', undefined)).toBe('ja');
  });
});
