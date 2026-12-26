/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { slBar, slLines, slLinks, slSpotLine, type SlStatus } from './series-links-text';

const base = (
  over: Partial<SlStatus['progress']> = {},
  rest: Partial<SlStatus> = {}
): SlStatus => ({
  mode: 'analyse',
  progress: {
    run: 1,
    phase: 'ask',
    phaseStartedAt: 1000,
    select: { series: 10, totalSeries: 10, isbn: 120, amazon: 30 },
    ask: { asked: 150, answered: 50, total: 150 },
    outcomes: {},
    propose: { done: 0, proposed: 0, held: 0, nothing: 0, yours: 0, undone: 0 },
    spot: { drawnAt: null, size: 0 },
    write: { batches: [], waiting: null, finishedAt: null },
    finishedAt: null,
    ...over
  },
  proposals: {},
  spot: { size: 0, right: 0, wrong: 0, open: 0, passed: false },
  bar: { phase: 'ask', done: 50, total: 150 },
  ...rest
});

describe('store links in a series: the card', () => {
  it('shows the step, how far and the time left from its pace', () => {
    // 50 of 150 in 10 minutes: 20 minutes left.
    expect(slBar(base(), 1000 + 10 * 60_000)).toEqual({
      label:
        'Step 2 of 4: Reading 読書メーター’s store lists, Amazon’s searches and Natively’s series pages (50 of 150)',
      fraction: 1 / 3,
      eta: 'about 20 min left'
    });
    expect(slBar(base({}, { bar: null }))).toBeNull();
  });

  it('says what was found and what waits', () => {
    const s = base(
      {
        phase: 'spot',
        outcomes: { 'isbn:found': 80, 'isbn:none': 40, 'amazon:found': 20, 'amazon:none': 10 },
        propose: { done: 95, proposed: 90, held: 3, nothing: 0, yours: 2, undone: 0 }
      },
      {
        proposals: { proposed: 90 },
        spot: { size: 50, right: 10, wrong: 0, open: 40, passed: false }
      }
    );
    expect(slLines(s)).toEqual([
      'Books missing a link their series has: 120 with a 読書メーター listing to read, 30 without the Amazon id (Amazon never asked).',
      'Found: from 読書メーター store lists 80 books (40 none), Amazon 20 (10 not found).',
      'Books: 90 to write, 0 written.',
      'Left alone: 3 wait: another change of their store links is open, 2 with store links you edited.'
    ]);
    expect(slSpotLine(s)).toBe(
      'Your check: 10 of 50 marked, 0 wrong. On needs every one marked and none wrong.'
    );
  });
});

describe('store links in a series: the links shown', () => {
  it('shows every store the store list part adds, each with its page', () => {
    expect(
      slLinks('isbn', JSON.stringify({ isbn: '9784000000024', honto: '222', unext: 'BSD1/BID2' }))
    ).toEqual([
      {
        kind: 'isbn',
        label: 'ISBN',
        id: '9784000000024',
        url: 'https://ndlsearch.ndl.go.jp/search?cs=bib&f-isbn=9784000000024'
      },
      { kind: 'honto', label: 'honto', id: '222', url: 'https://honto.jp/ebook/pd_222.html' },
      {
        kind: 'unext',
        label: 'U-NEXT',
        id: 'BSD1/BID2',
        url: 'https://video.unext.jp/book/title/BSD1/BID2'
      }
    ]);
  });
  it('reads a run before (the ISBN alone) and Amazon', () => {
    expect(slLinks('isbn', '9784000000024').map((k) => k.label)).toEqual(['ISBN']);
    expect(slLinks('amazon', 'B000000001')[0].url).toBe('https://www.amazon.co.jp/dp/B000000001');
    expect(slLinks('isbn', null)).toEqual([]);
  });
});

describe('store links in a series: Natively', () => {
  it('shows the Natively part with its page and its counts', () => {
    expect(slLinks('natively', 'aaaa000003')).toEqual([
      {
        kind: 'natively',
        label: 'Natively',
        id: 'aaaa000003',
        url: 'https://learnnatively.com/book/aaaa000003/'
      }
    ]);
    const s = base({
      select: { series: 9, totalSeries: 9, isbn: 120, amazon: 30, natively: 40 },
      outcomes: { 'natively:found': 35, 'natively:none': 5, 'isbn:found': 80, 'isbn:none': 40 }
    });
    const lines = slLines(s);
    expect(lines[0]).toContain('40 without the Natively id');
    expect(lines[1]).toContain('Natively 35 (5 not found).');
  });
});

describe('store links in a series: the wait and your check', () => {
  it('says it waits for the stores’ step, and nothing on a server that does not tell', () => {
    expect(slLines(base({}, { stage4Done: false }))[0]).toBe(
      'Waits for “Details from the stores” to finish (its lookups and the AI models’ check).'
    );
    expect(slLines(base({}, { stage4Done: true })).join(' ')).not.toMatch(/Waits for/);
    expect(slLines(base()).join(' ')).not.toMatch(/Waits for/);
  });

  it('a wrong mark says so, and a passed check does not offer On when already On', () => {
    const spot = { size: 50, right: 49, wrong: 1, open: 0, passed: false };
    expect(slSpotLine(base({}, { spot }))).toBe(
      'Your check: 50 of 50 marked, 1 wrong. A wrong one was found: On stays off (the rules are looked at again).'
    );
    const passed = { size: 50, right: 50, wrong: 0, open: 0, passed: true };
    expect(slSpotLine(base({}, { spot: passed, mode: 'on' }))).toBe(
      'Your check: 50 of 50 marked, 0 wrong. Passed.'
    );
    expect(slSpotLine(base({}, { spot: passed }))).toMatch(/Passed: On can be switched on\.$/);
  });
});
