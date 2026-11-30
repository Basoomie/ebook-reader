/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  idUrl,
  wvBookLine,
  wvBar,
  wvLines,
  wvRecordLine,
  wvSpotLine,
  type WvRemoval,
  type WvStatus
} from './wrong-volume-text';

const status = (over: Partial<WvStatus['progress']> = {}): WvStatus => ({
  mode: 'analyse',
  progress: {
    run: 1,
    phase: 'spot',
    phaseStartedAt: 0,
    select: { books: 100, total: 100, judgeable: 40, yours: 1 },
    ask: { requests: 1, answered: 40, total: 40 },
    decide: { done: 40, total: 40 },
    verdicts: { right: 30, wrong: 4, unknown: 6 },
    removals: { isbn: 4, natively: 1 },
    propose: {
      done: 4,
      total: 4,
      proposed: 3,
      held: 1,
      nothing: 0,
      yours: 0,
      undone: 0,
      changed: 0
    },
    write: { waiting: null, finishedAt: null },
    ...over
  },
  bar: null,
  proposals: { proposed: 3 },
  spot: { size: 4, right: 4, wrong: 0, open: 0, passed: true },
  spotSize: 50
});

describe('ids of another volume: the card', () => {
  it('says what the run found', () => {
    expect(wvLines(status())).toEqual([
      'Books whose ISBN can be checked (a series and a number their title prints): 40 of 100.',
      'ISBNs: 30 the book’s own, 4 another volume’s or the other kind of edition’s, 6 can’t be told (openBD has no record, or a record without a number or kind).',
      'To take off: ISBN 4, Natively 1.',
      'Books: 3 to write, 0 written.',
      'Left alone: 1 wait: another change of their store links is open.'
    ]);
    expect(wvLines({ ...status(), mode: 'off' })).toEqual([]);
    expect(wvSpotLine(status())).toBe(
      'Spot check: 4 of 4 marked, 0 wrong. Passed: On can be switched on.'
    );
  });

  it('shows the bar and each id’s own page', () => {
    const s = {
      ...status({ phase: 'ask', phaseStartedAt: 1 }),
      bar: { phase: 'ask' as const, done: 10, total: 40, leftMs: null }
    };
    expect(wvBar(s, 60_001)).toMatchObject({
      label: 'Step 2 of 4: Reading openBD’s records (10 of 40)',
      fraction: 0.25,
      eta: 'about 3 min left'
    });
    expect(idUrl('natively', 'abc')).toBe('https://learnnatively.com/book/abc/');
    expect(idUrl('isbn', '9784048668859')).toContain('ndlsearch.ndl.go.jp');
    const b = {
      recordTitle: 'X物語. 3',
      recordNumber: 3,
      why: 'the record is volume 3'
    } as WvRemoval;
    expect(wvRecordLine(b)).toBe('openBD: X物語. 3 (volume 3)');
  });
});

describe('ids of another volume: a book line', () => {
  it('leaves out the series and number a book judged by its kind has none of', () => {
    const b = { title: 'K物語', series: '', bookNumber: 0, calibreId: 6 } as WvRemoval;
    expect(wvBookLine(b)).toBe('K物語 · Calibre 6');
    expect(wvBookLine({ ...b, series: 'X物語', bookNumber: 3 })).toBe(
      'K物語 · X物語 3 · Calibre 6'
    );
  });
});
