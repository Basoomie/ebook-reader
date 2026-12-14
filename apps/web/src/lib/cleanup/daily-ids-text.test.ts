/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { dailyIdsLines } from './daily-ids-text';

const daily = { run: 61, phase: 'done', books: 12, listed: 0, written: 0, waiting: null };

describe('an id card’s lines about new books', () => {
  it('says nothing for a server from before the daily check', () => {
    expect(dailyIdsLines('on', undefined, null)).toEqual([]);
  });

  it('Off: new books are not checked', () => {
    expect(dailyIdsLines('off', { version: 1, approved: 1 }, daily)).toEqual([
      'New books: not checked while this card is Off.'
    ]);
  });

  it('On under rules without a passed whole-library check: listed only, and how to change that', () => {
    const lines = dailyIdsLines(
      'on',
      { version: 2, approved: 1 },
      { ...daily, listed: 3, review: 1 }
    );
    expect(lines[0]).toMatch(/only lists what it finds/);
    expect(lines[0]).toMatch(/Look again from the start/);
    expect(lines[1]).toBe(
      'Run 61: 12 books looked at, 3 changes listed, not written, 1 id no record settles.'
    );
  });

  it('On under approved rules: written', () => {
    expect(
      dailyIdsLines('on', { version: 1, approved: 1 }, { ...daily, books: 1, written: 1 })
    ).toEqual([
      'New books: each daily run checks its books here and writes what it finds.',
      'Run 61: 1 book looked at, 1 change written so far.'
    ]);
  });

  it('Preview lists; a run still working says so', () => {
    expect(
      dailyIdsLines('analyse', { version: 1, approved: null }, { ...daily, phase: 'ask' })
    ).toEqual([
      'New books: each daily run checks its books here and only lists what it finds (Preview).',
      'Run 61: 12 books looked at (still working).'
    ]);
    expect(dailyIdsLines('analyse', { version: 1, approved: null }, null).length).toBe(1);
  });
});
