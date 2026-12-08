/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { hardcoverDate } from './hardcover-words';

describe('Hardcover dates', () => {
  it('shows a day as month/day/year', () => {
    expect(hardcoverDate('2026-12-02')).toBe('12/02/2026');
    expect(hardcoverDate('2021-11-30')).toBe('11/30/2021');
  });

  it('leaves anything else as it is', () => {
    expect(hardcoverDate('2023')).toBe('2023');
  });
});
