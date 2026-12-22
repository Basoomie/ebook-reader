/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { hyphenLang } from './text-lang';

describe('hyphenLang', () => {
  it('marks English names and leaves Japanese ones to the page', () => {
    expect(hyphenLang('Want to Read (Hardcover)')).toBe('en');
    expect(hyphenLang('読みたい本 (読書メーター)')).toBeUndefined();
    expect(hyphenLang('ハンドレッド')).toBeUndefined();
    expect(hyphenLang('Ｒｅ：ゼロ')).toBeUndefined();
  });
});
