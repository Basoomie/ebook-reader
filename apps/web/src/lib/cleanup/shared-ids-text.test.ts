/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  recordUrl,
  removalsByKey,
  sidBar,
  sidLines,
  sidSpotLine,
  type SidStatus
} from './shared-ids-text';

function status(
  over: Partial<SidStatus['progress']> = {},
  top: Partial<SidStatus> = {}
): SidStatus {
  return {
    mode: 'analyse',
    pausedReason: null,
    pausedDetail: null,
    stage4Done: true,
    progress: {
      run: 1,
      phase: 'spot',
      groups: { rows: 12_000, totalRows: 12_000, values: 6_149 },
      decide: { done: 6_149, total: 6_149 },
      lookup: { asked: 2_556, answered: 2_556, total: 2_556 },
      outcomes: { same: 3_100, 'settled:evidence': 380, 'settled:record': 1_200, review: 1_469 },
      propose: {
        total: 2_000,
        done: 2_000,
        proposed: 1_950,
        held: 30,
        nothing: 0,
        yours: 20,
        undone: 0
      },
      spot: { drawnAt: 1, size: 50 },
      write: { rebuilt: false, batches: [], waiting: null },
      finishedAt: null,
      ...over
    },
    bar: { phase: 'spot', done: 0, total: null, leftMs: null },
    removals: {
      'isbn:record:proposed': 900,
      'google:elsewhere:proposed': 300,
      'isbn:evidence:held': 30
    },
    proposals: { proposed: 1_950 },
    spot: { size: 50, right: 20, wrong: 0, open: 30 },
    spotPassed: false,
    spotSize: 50,
    ...top
  };
}

describe('Ids on several books: the card', () => {
  it('says what was found and how it was decided', () => {
    const lines = sidLines(status());
    expect(lines[0]).toBe('6,149 ids are held by two or more books.');
    expect(lines[1]).toContain('3,100 are on copies or editions of one book (left alone)');
    expect(lines[1]).toContain('1,580 belong to one of the books');
    expect(lines[1]).toContain('1,469 could not be settled');
    expect(lines.some((l) => l.startsWith('To take off: ISBN 930, Google Books 300.'))).toBe(true);
    expect(lines.some((l) => l.includes('20 with store links you edited'))).toBe(true);
  });

  it('shows the step with its count, and no bar at the spot check', () => {
    const s = status(
      { phase: 'lookup' },
      { bar: { phase: 'lookup', done: 500, total: 2_556, leftMs: 3_600_000 } }
    );
    expect(sidBar(s)).toEqual({
      label: 'Step 3 of 4: Looking up the ids’ own records (500 of 2,556)',
      fraction: 500 / 2_556,
      eta: 'about 1 h left'
    });
    expect(sidBar(status())).toBeNull();
  });

  it('the spot check line and the record pages', () => {
    expect(sidSpotLine(status())).toBe(
      'Spot check: 20 of 50 marked, 0 wrong. On needs every one marked and none wrong.'
    );
    expect(recordUrl('google', 'SPqXzQEACAAJ')).toBe(
      'https://books.google.co.jp/books?id=SPqXzQEACAAJ'
    );
    expect(recordUrl('honto', 'x')).toBeNull();
    expect(removalsByKey(status())[0]).toEqual({ key: 'isbn', n: 930 });
  });
});
