/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { doneShare, timeLeftText } from './ocr-text';

describe('ocr text', () => {
  it('says the time left plainly', () => {
    expect(timeLeftText(0)).toBe('');
    expect(timeLeftText(90)).toBe('about 2 minutes');
    expect(timeLeftText(5 * 3600)).toBe('about 5 hours');
    expect(timeLeftText(76 * 3600)).toBe('about 3 days 4 hours');
  });
  it('counts the share read', () => {
    expect(doneShare({ counts: { toRead: 3, manga: 2, other: 1, done: 1, failed: 0 } })).toBe(0.25);
    expect(doneShare({ counts: { toRead: 0, manga: 0, other: 0, done: 0, failed: 0 } })).toBeNull();
  });
});
