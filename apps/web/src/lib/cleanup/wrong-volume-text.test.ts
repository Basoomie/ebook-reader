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
  wvListLine,
  wvRecordLine,
  wvSpotLine,
  wvSpotRecordLine,
  wvSpotValue,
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
      'Books whose ids can be checked (an ISBN with a series and a number their title prints, or a format tag): 40 of 100.',
      'Books: 30 with their own ids, 4 holding another volume’s, the other kind of edition’s or another author’s book’s, 6 can’t be told (no record, or a record without a number or kind).',
      'To take off: ISBN 4, Natively 1.',
      'Books: 3 to write, 0 written.',
      'Left alone: 1 wait: another change of their store links is open.'
    ]);
    expect(wvLines({ ...status(), mode: 'off' })).toEqual([]);
    expect(wvSpotLine(status())).toBe(
      'Your check: 4 of 4 marked, 0 wrong. Passed: On can be switched on.'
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

describe('ids of another volume: Amazon and Natively ids of the other kind', () => {
  const b = {
    title: '八男って、それはないでしょう！ 1',
    series: '',
    bookNumber: 0,
    calibreId: 17421,
    isbn: '',
    recordTitle: null,
    recordNumber: null,
    why: 'Amazon: a comic edition (MFC)',
    removals: { amazon_jp: 'B015DS7NL2', natively: 'n1' },
    ids: {
      amazon_jp: {
        title: '八男って、それはないでしょう！ １ (MFC)',
        verdict: 'wrong',
        why: 'Amazon: a comic edition (MFC)'
      },
      natively: {
        title: 'Manga; 楠本 弘樹',
        verdict: 'wrong',
        why: 'Natively: a comic edition (Manga)'
      }
    },
    outcome: null
  } as unknown as WvRemoval;

  it('checks each removal against its own record', () => {
    expect(wvSpotRecordLine(b, 'amazon_jp')).toBe(
      'Amazon: 八男って、それはないでしょう！ １ (MFC)'
    );
    expect(wvSpotRecordLine(b, 'natively')).toBe('Natively: Manga; 楠本 弘樹');
    expect(
      wvSpotRecordLine({ ...b, recordTitle: 'X. 3', recordNumber: 3, isbn: '9784' }, 'isbn')
    ).toBe('openBD: X. 3 (volume 3)');
  });

  it('lists a book without an ISBN by its ids’ records', () => {
    expect(wvListLine(b)).toBe(
      'Amazon: 八男って、それはないでしょう！ １ (MFC) · Natively: Manga; 楠本 弘樹 · takes off Amazon B015DS7NL2, Natively n1'
    );
  });

  it('names the page and its authors of a BOOK☆WALKER id of another author’s book', () => {
    const w = {
      title: '視線',
      series: '',
      bookNumber: 0,
      calibreId: 80105,
      isbn: '',
      recordTitle: null,
      recordNumber: null,
      why: "its BOOK☆WALKER page is another author's book (永嶋恵美)",
      removals: { bookwalker: 'c740f4f0' },
      ids: {
        bookwalker: {
          title: '視線 (永嶋恵美; this book is by 石沢英太郎)',
          verdict: 'wrong',
          why: "its BOOK☆WALKER page is another author's book (永嶋恵美)"
        }
      },
      outcome: null
    } as unknown as WvRemoval;
    expect(wvSpotRecordLine(w, 'bookwalker')).toBe(
      'BOOK☆WALKER: 視線 (永嶋恵美; this book is by 石沢英太郎)'
    );
    expect(wvListLine(w)).toBe(
      'BOOK☆WALKER: 視線 (永嶋恵美; this book is by 石沢英太郎) · takes off BOOK☆WALKER c740f4f0'
    );
  });
});

describe('ids of another volume: a 読書メーター listing of the other form', () => {
  const b = {
    title: '他校の氷姫を助けたら、お友達から始める事になりました 2',
    series: '',
    bookNumber: 0,
    calibreId: 2145,
    isbn: '',
    recordTitle: null,
    recordNumber: null,
    why: "its 読書メーター listing is the novel's (電撃文庫)",
    removals: { bookmeter: '22266537', honto: '33910035' },
    adds: { bookmeter: '22689455' },
    ids: {
      bookmeter: {
        title: '他校の氷姫を助けたら、お友達から始める事になりました [電撃文庫]',
        verdict: 'wrong',
        why: "its 読書メーター listing is the novel's (電撃文庫)"
      }
    },
    outcome: null
  } as unknown as WvRemoval;

  it('names the listing’s record, what came with it and the listing put in', () => {
    expect(wvSpotRecordLine(b, 'bookmeter')).toBe(
      '読書メーター: 他校の氷姫を助けたら、お友達から始める事になりました [電撃文庫] · puts in 読書メーター 22689455'
    );
    expect(wvSpotRecordLine(b, 'honto')).toBe(
      '読書メーター: 他校の氷姫を助けたら、お友達から始める事になりました [電撃文庫] (its store list gave this id)'
    );
    expect(wvListLine(b)).toBe(
      '読書メーター: 他校の氷姫を助けたら、お友達から始める事になりました [電撃文庫] · takes off 読書メーター 22266537, honto 33910035 · puts in 読書メーター 22689455 (the book’s own listing)'
    );
  });
});

describe('ids of another volume: an ISBN put back', () => {
  it('names the ISBN and its record', () => {
    const b = {
      title: '小説 機動戦士ガンダム 水星の魔女（1）',
      series: '',
      bookNumber: 0,
      calibreId: 8615,
      isbn: '9784041131466',
      recordTitle: '小説機動戦士ガンダム水星の魔女 1',
      recordNumber: null,
      why: 'put back: the same kind of edition',
      removals: {},
      outcome: 'restore'
    } as WvRemoval;
    expect(wvSpotValue(b, 'restore')).toBe('9784041131466');
    expect(idUrl('restore', '9784041131466')).toContain('ndlsearch.ndl.go.jp');
    expect(wvSpotRecordLine(b, 'restore')).toBe('openBD: 小説機動戦士ガンダム水星の魔女 1');
  });
});

describe('ids of another volume: your check', () => {
  it('a wrong mark says so, and a passed check does not offer On when already On', () => {
    const wrong = { size: 4, right: 3, wrong: 1, open: 0, passed: false };
    expect(wvSpotLine({ ...status(), spot: wrong })).toBe(
      'Your check: 4 of 4 marked, 1 wrong. A wrong one was found: On stays off (the rules are looked at again).'
    );
    const passed = { size: 4, right: 4, wrong: 0, open: 0, passed: true };
    expect(wvSpotLine({ ...status(), spot: passed, mode: 'on' })).toBe(
      'Your check: 4 of 4 marked, 0 wrong. Passed.'
    );
  });
});
