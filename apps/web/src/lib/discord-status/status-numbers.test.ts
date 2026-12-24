/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { STATUS_NUMBERS, allowedRange, whyNotSaved } from './status-numbers';

const now = {
  speedAfterMinutes: 5,
  hideAfterPauseMinutes: 5,
  updateSeconds: 60,
  expireSeconds: 180
};
const n = (id: string) => STATUS_NUMBERS.find((x) => x.id === id)!;

describe('the Discord status numbers', () => {
  it('says what a silent device’s time is bound to, and how to get the typed number', () => {
    expect(whyNotSaved(n('expire'), '60', now)).toBe(
      'Not saved yet: use at least 120, twice “Update every” (60). To keep 60, set “Update every” to 30 or less.'
    );
    expect(whyNotSaved(n('expire'), '60', { ...now, updateSeconds: 30 })).toBe('');
    expect(whyNotSaved(n('expire'), '120', now)).toBe('');
  });

  it('says the same from the other side', () => {
    expect(whyNotSaved(n('update'), '100', now)).toBe(
      'Not saved yet: use at most 90, half of “Forget a silent device after” (180). To keep 100, set that one to 200 or more.'
    );
    expect(whyNotSaved(n('update'), '90', now)).toBe('');
    expect(allowedRange(n('update'), { ...now, expireSeconds: 3600 })).toEqual({
      min: 15,
      max: 600
    });
  });

  it('names the range that can be saved now for anything else', () => {
    for (const typed of ['', ' ', '5', '3601', '90.5', 'abc'])
      expect(whyNotSaved(n('expire'), typed, now)).toBe(
        'Not saved: use a whole number from 120 to 3600.'
      );
    expect(whyNotSaved(n('speed-after'), '0', now)).toBe('');
    expect(whyNotSaved(n('pause'), '0', now)).toBe('Not saved: use a whole number from 1 to 60.');
  });
});
