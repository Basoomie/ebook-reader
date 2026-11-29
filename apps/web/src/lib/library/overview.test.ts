/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { libraryOverview, lastMonths, type OverviewBook, type OverviewState } from './overview';
import { parseQuery } from './query/parse';
import { describeQuery } from './query/describe';

interface Fixture {
  now: string;
  levelBooks: number;
  books: (Omit<OverviewBook, 'added'> & { added: string })[];
  states: Record<string, OverviewState>;
  expect: { all: Record<string, unknown>; byLibrary: Record<string, Record<string, unknown>> };
}

const FIXTURE = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../../../storage-server/tests/fixtures/library-overview.json'),
    'utf8'
  )
) as Fixture;

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function run(books: OverviewBook[], states: Map<string, OverviewState>, levelBooks = 20) {
  return libraryOverview(books, states, {
    levelBooks,
    now: Date.parse(FIXTURE.now),
    dayKey: utcDay
  });
}

const fixtureBooks = FIXTURE.books.map((b) => ({
  ...b,
  added: Date.parse(`${b.added}T08:00:00Z`)
}));
const fixtureStates = new Map(Object.entries(FIXTURE.states));

describe('library overview: the shared fixture', () => {
  it('counts every library together', () => {
    expect(run(fixtureBooks, fixtureStates)).toMatchObject(FIXTURE.expect.all);
  });

  for (const [lib, expected] of Object.entries(FIXTURE.expect.byLibrary)) {
    it(`counts ${lib} alone`, () => {
      const got = run(
        fixtureBooks.filter((b) => b.library === lib),
        fixtureStates
      );
      expect(got).toMatchObject(expected);
    });
  }
});

describe('library overview: the finished books behind each bar', () => {
  it("lists each row's finished books, the most recently finished first", () => {
    const got = run(fixtureBooks, fixtureStates);
    expect(got.levels[3].finishedIds).toEqual(['b1']);
    expect(got.levels[4].finishedIds).toEqual(['b4']);
    expect(got.genres.find((g) => g.label === '恋愛')?.finishedIds).toEqual(['b4']);
    expect(got.authorsByBooks[0].finishedIds).toEqual(['b1']);
    expect(got.finishedDays).toEqual({ b1: '2026-11-10', b4: '' });
    // Two finished books in one row: the newer day first.
    const later = new Map(fixtureStates);
    later.set('b2', {
      status: 'completed',
      readThroughs: [{ finished: true, finishedOn: '2026-11-15', startedOn: null }]
    });
    expect(run(fixtureBooks, later).lengths[2].finishedIds).toEqual(['b2', 'b1']);
  });
});

describe('library overview: the books behind Arrivals and Series', () => {
  it('lists each month’s opened books, every started series and each started book’s state', () => {
    const got = run(fixtureBooks, fixtureStates);
    expect(got.months.find((m) => m.key === '2026-09')?.openedIds).toEqual(['b7']);
    expect(got.months.find((m) => m.key === '2026-11')?.openedIds).toEqual(['b1', 'b2']);
    expect(got.startedSeries.map((s) => [s.name, s.caughtUp, s.bookIds])).toEqual([
      ['U', false, ['b6', 'b7']],
      ['S', false, ['b1', 'b2', 'b3']],
      ['T', true, ['b4']]
    ]);
    expect(got.partway.map((p) => p.name)).toEqual(['U', 'S']);
    expect(got.bookStates).toEqual({
      b1: { state: 'finished', day: '2026-11-10' },
      b2: { state: 'reading', day: '' },
      b4: { state: 'finished', day: '' },
      b7: { state: 'reading', day: '2026-11-12' }
    });
  });
});

describe('library overview: rules', () => {
  it('a series is one per folded name, and caught up only when every volume is finished', () => {
    const vol = (id: string, series: string, index: number): OverviewBook => ({
      id,
      library: 'L',
      series,
      index,
      chars: 1,
      level: null,
      added: Date.parse('2026-01-01T00:00:00Z'),
      tags: [],
      authors: []
    });
    const fin = (day: string): OverviewState => ({
      status: 'completed',
      readThroughs: [{ finished: true, finishedOn: day, startedOn: null }]
    });
    const books = [
      // "?" on volume 1, "？" on 2 and 3 (as Calibre had 辺境モブ貴族…).
      vol('a1', '良い嫁なんだが?', 1),
      vol('a2', '良い嫁なんだが？', 2),
      vol('a3', '良い嫁なんだが？', 3),
      // Every book numbered 1 (近代麻雀戦術シリーズ).
      vol('b1', '戦術', 1),
      vol('b2', '戦術', 1),
      vol('b3', '戦術', 1),
      // The last volume finished first.
      vol('c1', '順番', 1),
      vol('c2', '順番', 2)
    ];
    const states = new Map<string, OverviewState>([
      ['a1', fin('2026-11-01')],
      ['b1', fin('2026-11-02')],
      ['c2', fin('2026-11-03')]
    ]);
    const got = run(books, states);
    expect(got.series).toBe(3);
    expect(got.seriesCaughtUp).toBe(0);
    expect(got.startedSeries.map((x) => [x.name, x.finished, x.total, x.caughtUp])).toEqual([
      ['順番', 1, 2, false],
      ['戦術', 1, 3, false],
      ['良い嫁なんだが？', 1, 3, false]
    ]);
    states.set('b2', fin('2026-11-04'));
    states.set('b3', fin('2026-11-05'));
    expect(run(books, states).seriesCaughtUp).toBe(1);
  });

  it("an Unread book with only Start over's empty read-through is not started", () => {
    const books: OverviewBook[] = [
      {
        id: 'u',
        library: 'L',
        series: 'S',
        index: 1,
        chars: 1,
        level: null,
        added: Date.parse('2026-11-05T08:00:00Z'),
        tags: [],
        authors: []
      }
    ];
    const states = new Map<string, OverviewState>([
      [
        'u',
        {
          status: 'unread',
          readThroughs: [{ finished: false, finishedOn: null, startedOn: '2026-11-25' }]
        }
      ]
    ]);
    const got = run(books, states);
    expect(got.bookStates).toEqual({});
    expect(got.seriesStarted).toBe(0);
    expect(got.months.find((m) => m.key === '2026-11')?.opened).toBe(0);
  });

  const book = (
    id: string,
    level: number | null,
    chars: number | null = 100_000
  ): OverviewBook => ({
    id,
    library: 'L',
    series: null,
    index: null,
    chars,
    level,
    added: Date.parse('2026-01-01T00:00:00Z'),
    tags: [],
    authors: []
  });
  const done = (day: string): OverviewState => ({
    status: 'completed',
    readThroughs: [{ finished: true, finishedOn: day, startedOn: null }]
  });

  it('your level is the median of the last N finished books with a level', () => {
    const books = [10, 30, 31, 32, 33, 34].map((lv, i) => book(`b${i}`, lv));
    // b0 (level 10) was finished first: with N = 5 it is left out.
    const states = new Map(books.map((b, i) => [b.id, done(`2026-0${i + 1}-01`)]));
    expect(run(books, states, 5).yourLevel).toBe(32);
    expect(run(books, states, 6).yourLevel).toBe(32); // (31 + 32) / 2 rounded
    expect(run(books, states, 5).yourBand).toBe(5); // 31–35
    // Fewer than 5 finished books with a level: none.
    expect(run(books.slice(0, 4), states).yourLevel).toBeNull();
  });

  it('counts the unread characters at your level', () => {
    const books = [30, 31, 32, 33, 34].map((lv, i) => book(`f${i}`, lv));
    const states = new Map(books.map((b) => [b.id, done('2026-02-01')]));
    const unread = [book('u1', 33, 50_000), book('u2', 20, 70_000), book('u3', null, 1_000)];
    const got = run([...books, ...unread], states);
    expect(got.unreadChars).toBe(121_000);
    expect(got.unreadCharsAtLevel).toBe(50_000);
  });

  it('a reread stays finished; a bonus or omnibus volume does not decide "caught up"', () => {
    const s = (id: string, index: number): OverviewBook => ({
      ...book(id, null),
      series: 'S',
      index
    });
    const books = [s('v1', 1), s('v2', 2), s('bonus', 2.1)];
    const states = new Map<string, OverviewState>([
      ['v1', done('2026-01-01')],
      [
        'v2',
        {
          status: 'reading',
          readThroughs: [
            { finished: true, finishedOn: '2026-02-01', startedOn: null },
            { finished: false, finishedOn: null, startedOn: '2026-03-01' }
          ]
        }
      ]
    ]);
    const got = run(books, states);
    expect(got.finished).toBe(2);
    expect(got.seriesCaughtUp).toBe(1);
    expect(got.partway).toEqual([]);
  });

  it('the last 12 months end with the current one', () => {
    const months = lastMonths(Date.parse('2026-01-15T00:00:00Z'), utcDay);
    expect(months[0]).toBe('2025-02');
    expect(months[11]).toBe('2026-01');
  });
});

describe('added: search term', () => {
  const term = (q: string) => {
    const r = parseQuery(q);
    if (!r.ok) throw new Error(r.error.message);
    return r.query.terms[0];
  };

  it('reads a month, a year, a day, a range and comparisons', () => {
    expect(term('added:2026-11')).toMatchObject({
      type: 'added',
      min: '2026-11-01',
      max: '2026-11-30'
    });
    expect(term('added:2024-02')).toMatchObject({ min: '2024-02-01', max: '2024-02-29' });
    expect(term('added:2026')).toMatchObject({ min: '2026-01-01', max: '2026-12-31' });
    expect(term('added:2026-11-05')).toMatchObject({ min: '2026-11-05', max: '2026-11-05' });
    expect(term('added:2026-09..2026-11')).toMatchObject({ min: '2026-09-01', max: '2026-11-30' });
    expect(term('added:>=2026-09')).toMatchObject({ min: '2026-09-01', max: null });
    expect(term('added:<2026-09')).toMatchObject({ min: null, max: '2026-08-31' });
    expect(term('added:>2026-09')).toMatchObject({ min: '2026-10-01', max: null });
    expect(term('added:<=2026')).toMatchObject({ min: null, max: '2026-12-31' });
  });

  it('refuses what is not a date', () => {
    for (const q of ['added:', 'added:2026-13', 'added:yesterday', 'added:2026-11..2026-01']) {
      expect(parseQuery(q).ok, q).toBe(false);
    }
  });

  it('reads as plain words', () => {
    const words = (q: string) => {
      const r = describeQuery(q);
      return 'parts' in r ? JSON.stringify(r) : JSON.stringify(r);
    };
    expect(words('added:2026-11')).toContain('added in November 2026');
    expect(words('added:2026')).toContain('added in 2026');
  });
});
