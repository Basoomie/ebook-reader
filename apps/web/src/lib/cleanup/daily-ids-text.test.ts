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
      'New books: not checked while this step is Off.'
    ]);
  });

  it('On under rules without a passed whole-library check: listed only, and how to change that', () => {
    const lines = dailyIdsLines(
      'on',
      { version: 2, approved: 1 },
      { ...daily, listed: 3, review: 1 }
    );
    expect(lines[0]).toMatch(/only lists what it finds/);
    expect(lines[0]).toMatch(/Run again over every book/);
    expect(lines[1]).toBe(
      'Run 61: 12 books looked at, 3 changes listed, not written, 1 id no record settles.'
    );
  });

  it('On under approved rules: written', () => {
    expect(
      dailyIdsLines('on', { version: 1, approved: 1 }, { ...daily, books: 1, written: 1 })
    ).toEqual([
      'New books: each daily run checks its new books here and writes what it finds, by the rules you approved.',
      'Run 61: 1 book looked at, 1 change written so far.'
    ]);
  });

  it('Preview lists; a run still working says so', () => {
    expect(
      dailyIdsLines('analyse', { version: 1, approved: null }, { ...daily, phase: 'ask' })
    ).toEqual([
      'New books: each daily run checks its new books here and only lists what it finds (Preview).',
      'Run 61: 12 books looked at (still working).'
    ]);
    expect(dailyIdsLines('analyse', { version: 1, approved: null }, null).length).toBe(1);
  });
});

describe('the P3 cards’ lines about new books', () => {
  it('Series from RanobeDB: changes held with their series and books left for the next run', () => {
    const lines = dailyIdsLines(
      'on',
      { version: 1, approved: 1 },
      { ...daily, listed: 1, written: 2, mates: 3, left: 4 }
    );
    expect(lines[1]).toBe(
      'Run 61: 12 books looked at, 1 change listed, not written, 2 changes written so far, 3 changes left for “Run again over every book” (other books of the series change with it), 4 books left for the next run (a series list is open).'
    );
  });

  it('Bookmeter links: its own passes, the authors still read and the books waiting', () => {
    const lines = dailyIdsLines(
      'analyse',
      { version: 1, approved: null },
      { ...daily, run: 2, phase: 'search', pass: true, authorsOpen: 5, queued: 1 }
    );
    expect(lines.slice(1)).toEqual([
      'Pass 2: 12 books looked at, 5 authors still being read on Bookmeter (still working).',
      '1 new book waits for the next pass.'
    ]);
  });
});
