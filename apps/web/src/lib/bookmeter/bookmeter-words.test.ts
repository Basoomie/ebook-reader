/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { canLogOnBookmeter } from './bookmeter-words';

describe('canLogOnBookmeter', () => {
  it('is for Japanese books and books of no known language only', () => {
    expect(['ja', null, undefined].map(canLogOnBookmeter)).toEqual([true, true, true]);
    expect(['en', 'es', 'zh'].map(canLogOnBookmeter)).toEqual([false, false, false]);
  });
});
