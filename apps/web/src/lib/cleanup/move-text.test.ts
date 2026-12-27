/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  MOVE_HOLD_CHIPS,
  checkText,
  holdLine,
  holdWhy,
  moveBar,
  moveBookLine,
  moveBookLines,
  moveChoice,
  moveLines,
  moveStops,
  spotLine,
  type MoveBook,
  type MoveStatus
} from './move-text';

function status(over: Partial<MoveStatus> = {}): MoveStatus {
  return {
    mode: 'analyse',
    pausedReason: null,
    pausedDetail: null,
    analysisId: 'move:1',
    progress: {
      run: 1,
      phase: 'spot',
      counts: {
        tagged: 1725,
        auto: 1700,
        held: { real_text: 20, no_epub: 5 },
        withData: 31,
        alreadyMoved: 0
      },
      write: { batches: [], waiting: null, startedAt: null },
      finishedAt: null,
      error: null
    },
    bar: null,
    proposals: { 'auto:proposed': 1700 },
    moved: 0,
    spot: { total: 30, right: 10, wrong: 0, open: 20 },
    spotPassed: false,
    target: { folder: 'manga-library', enabled: true, language: 'ja' },
    source: { id: 'j', folder: 'japanese-library' },
    ...over
  };
}

describe('the move card', () => {
  it('says what was found, the reading data, and the spot check', () => {
    expect(moveLines(status())).toEqual([
      '1,725 books tagged マンガ or 画像のみ: 1,700 to move, 25 held for you to look at.',
      '31 of them have your reading data; it stays with each book (the same book in the reader).',
      'Your check: 10 of 30 marked. Mark every book before On.'
    ]);
    expect(moveLines(status({ mode: 'off' }))).toEqual([]);
  });

  it('asks for the library to be switched on before On', () => {
    expect(
      moveLines(status({ target: { folder: 'manga-library', enabled: false, language: null } }))[0]
    ).toBe('Switch the library "manga-library" on in the reader (with its language) before On.');
  });

  it('the spot check: passed, wrong, open', () => {
    expect(
      spotLine(status({ spotPassed: true, spot: { total: 30, right: 30, wrong: 0, open: 0 } }))
    ).toBe('Your check passed: 30 of 30 marked right.');
    expect(spotLine(status({ spot: { total: 30, right: 29, wrong: 1, open: 0 } }))).toMatch(
      /1 marked wrong/
    );
  });

  it('the bar and a book line', () => {
    const b = moveBar(
      status({ bar: { label: 'books', done: 500, total: 1700, leftMs: 30 * 60000 } })
    );
    expect(b?.label).toBe('Moving the books: 500 of 1,700');
    expect(b?.eta).toBe('about 30 min left');
    expect(
      moveBar(status({ bar: { label: 'books', done: 5, total: 1700, leftMs: 130 * 60000 } }))?.eta
    ).toBe('about 2 h 10 min left');
    const book = {
      changeId: 1,
      calibreId: 2,
      uuid: 'u',
      title: '画集',
      authors: ['画家'],
      series: null,
      tags: [],
      matched: ['画像のみ'],
      formats: ['EPUB'],
      chars: 6200,
      hold: 'real_text' as const,
      holdText: 'Its character count shows real text',
      holdDetail: '6,200 characters',
      readerBookId: 'b1',
      readerHasData: false,
      state: 'proposed',
      klass: 'review',
      decidedBy: null
    };
    expect(moveBookLine(book)).toBe('画集 · 画家 · 6,200 characters · EPUB');
    expect(holdLine(book)).toBe('Its character count shows real text: 6,200 characters');
    expect(holdLine({ ...book, state: 'kept' })).toBe('Kept here (your choice)');
  });
});

describe('the move step’s panel and its question', () => {
  const book: MoveBook = {
    changeId: 1,
    calibreId: 2,
    uuid: 'u',
    title: '画集',
    authors: ['画家', '二人目', '三人目'],
    series: 'シリーズ',
    tags: ['マンガ'],
    matched: ['マンガ'],
    formats: ['EPUB'],
    chars: 212000,
    hold: 'real_text',
    holdText: 'Tagged マンガ, but the file holds text',
    holdDetail: '212,000 characters',
    readerBookId: null,
    readerHasData: false,
    state: 'proposed',
    klass: 'review',
    decidedBy: null
  };

  it('a held book’s lines, reason and choice', () => {
    expect(moveBookLines(book)).toEqual(['画家, 二人目 · シリーズ', 'EPUB · 212,000 characters']);
    expect(moveBookLines({ ...book, authors: [], series: null, chars: null, formats: [] })).toEqual(
      []
    );
    expect(holdWhy(book)).toBe('Tagged マンガ, but the file holds text: 212,000 characters.');
    expect(moveChoice(book)).toBeNull();
    expect(moveChoice({ ...book, state: 'kept' })).toBe('Keep it here');
    expect(moveChoice({ ...book, klass: 'auto', decidedBy: 'you' })).toBe('Move it');
  });

  it('the chips are every reason, All first', () => {
    expect(MOVE_HOLD_CHIPS[0].map((c) => c.label)).toEqual([
      'All',
      'Real text',
      'No EPUB',
      'Not counted',
      'File incomplete',
      'Name too long',
      'Not in the reader'
    ]);
  });

  it('what stops it is told apart from the numbers, and the check in words', () => {
    const s = status({ target: { folder: 'manga-library', missing: true } });
    expect(moveStops(s)).toEqual(['The reader has no library in the folder "manga-library" yet.']);
    expect(moveStops(status())).toEqual([]);
    expect(checkText({ total: 30, right: 30, wrong: 0, open: 0 })).toBe(
      'Your check: 30 of 30 marked right.'
    );
    expect(checkText({ total: 30, right: 10, wrong: 0, open: 20 })).toMatch(
      /10 of 30 marked so far/
    );
    expect(checkText({ total: 30, right: 29, wrong: 1, open: 0 })).toMatch(/1 of 30 marked wrong/);
  });
});
