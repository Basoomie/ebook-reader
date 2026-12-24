/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Picture reader (docs/design/picture-reader.md section 7): a session read there has `pages`
 * and is counted in pages. Its time counts as reading time; its pages and page text never
 * reach the characters or the characters an hour of text books, and a text session is stored
 * and counted exactly as before.
 */
import { describe, expect, it } from 'vitest';
import { statEntriesFromRecords, totalsByDay, totalsOf, readingSpeed } from '$lib/stats/aggregate';
import { goalProgress, type StatGoal } from '$lib/stats/goals';
import { changeLine, formatMeasure, measureOf } from '$lib/stats/period-compare';
import { SessionRecorder, type SessionRecorderDeps } from '$lib/stats/session-recorder';
import { buildStatsView, type StatsViewInput } from '$lib/stats/stats-view';
import { speedEstimate } from '$lib/stats/time-left';
import type { LocalRecord } from '$lib/sync/sync-db';

const MANGA = '11111111-1111-4111-8111-111111111111';
const NOVEL = '44444444-4444-4444-8444-444444444444';
const DEVICE = '22222222-2222-4222-8222-222222222222';
const T = 1_790_000_000_000;
const DAY = '2026-12-24';
let n = 0;

function record(kind: string, id: string, bookId: string, data: Record<string, unknown>) {
  return { kind, id, bookId, deviceId: DEVICE, updatedAt: 1, deletedAt: null, rev: 1, data };
}

function session(bookId: string, seconds: number, chars: number, extra = {}): LocalRecord {
  const id = `${bookId}:${DEVICE}:00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  return record('stat-session', id, bookId, {
    day: DAY,
    startedAt: T,
    endedAt: T + seconds * 1000,
    seconds,
    chars,
    lookups: 0,
    readThroughId: null,
    source: 'tracker',
    closed: true,
    ...extra
  });
}

function view(records: LocalRecord[], over: Partial<StatsViewInput> = {}) {
  return buildStatsView({
    entries: statEntriesFromRecords(records),
    readThroughs: new Map(),
    books: new Map(),
    filter: { device: null, library: null, book: null },
    period: { kind: 'all', from: null, to: null },
    ...over
  });
}

function recorderSetup() {
  const puts: { kind: string; id: string; data: Record<string, unknown> }[] = [];
  let ids = 0;
  const deps: SessionRecorderDeps = {
    resolveTarget: async () => ({ bookId: MANGA, deviceId: DEVICE }),
    readThroughId: async () => null,
    put: async (kind, id, data) => {
      puts.push({ kind, id, data: structuredClone(data) });
      return true;
    },
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    warn: () => undefined
  };
  return { recorder: new SessionRecorder(deps), puts };
}

describe('recording a picture reader session', () => {
  it('writes pages only when the reader counts pages', async () => {
    const paged = recorderSetup();
    paged.recorder.add(DAY, 5, 0, T + 5000, 0);
    paged.recorder.add(DAY, 0, 0, T + 5000, 1);
    paged.recorder.add(DAY, 7, 120, T + 12_000, 1);
    await paged.recorder.flush();
    expect(paged.puts.at(-1)?.data).toMatchObject({ seconds: 12, chars: 120, pages: 2 });

    // The text reader never passes pages: its record has no such field, as before.
    const text = recorderSetup();
    text.recorder.add(DAY, 5, 300, T + 5000);
    await text.recorder.flush();
    expect(text.puts.at(-1)?.data).toEqual({
      day: DAY,
      startedAt: T,
      endedAt: T + 5000,
      seconds: 5,
      chars: 300,
      lookups: 0,
      readThroughId: null,
      source: 'tracker',
      closed: false
    });
  });

  it('counts net pages: going back is paid off before pages count again', async () => {
    const { recorder, puts } = recorderSetup();
    recorder.add(DAY, 3, 0, T + 3000, 2);
    recorder.add(DAY, 0, 0, T + 3000, -3);
    recorder.add(DAY, 2, 0, T + 5000, 1);
    await recorder.flush();
    // 2 forward, 3 back (one below the session's start), 1 forward: back where it started.
    expect(puts.at(-1)?.data.pages).toBe(0);
    recorder.add(DAY, 2, 0, T + 7000, 2);
    await recorder.flush();
    expect(puts.at(-1)?.data).toMatchObject({ seconds: 7, pages: 2 });
  });

  it('"Complete book" adds the pages left as a sealed session without time', async () => {
    const { recorder, puts } = recorderSetup();
    expect(await recorder.addCompletion(DAY, 40, T, 25)).toBe(true);
    expect(puts.at(-1)?.data).toMatchObject({
      source: 'completion',
      seconds: 0,
      chars: 40,
      pages: 25,
      closed: true
    });
    // Nothing left: nothing written.
    const before = puts.length;
    await recorder.addCompletion(DAY, 0, T, 0);
    expect(puts).toHaveLength(before);
  });
});

describe('counting a picture reader session', () => {
  const records = () => [
    session(NOVEL, 3600, 20_000),
    session(MANGA, 1800, 150, { pages: 90 }),
    session(MANGA, 0, 0, { pages: 10, source: 'completion' })
  ];

  it('adds its time, and nothing to the characters or the characters an hour', () => {
    const entries = statEntriesFromRecords(records());
    const totals = totalsOf(entries);
    expect(totals).toMatchObject({
      seconds: 5400,
      chars: 20_000,
      speedSeconds: 3600,
      speedChars: 20_000,
      entries: 3
    });
    expect(readingSpeed(totals)).toBe(20_000);
    expect(totalsByDay(entries).get(DAY)?.chars).toBe(20_000);
    // A text book's time left never uses the picture reader's sessions.
    expect(speedEstimate(NOVEL, entries, 3600, 60)?.speed).toBe(20_000);
    expect(speedEstimate(MANGA, entries, 3600, 60)).toMatchObject({ source: 'overall' });
  });

  it('shows pages and pages an hour apart, only when there are any', () => {
    const { summary, books, days, heatmapPages, heatmapDays } = view(records());
    expect(summary).toMatchObject({
      seconds: 5400,
      chars: 20_000,
      speed: 20_000,
      pages: 100,
      pageSpeed: 180,
      pageSeconds: 1800,
      pageChars: 150,
      daysRead: 1
    });
    const manga = books.find((b) => b.bookId === MANGA);
    expect(manga).toMatchObject({
      seconds: 1800,
      chars: 0,
      speed: 0,
      pages: 100,
      pageSpeed: 180,
      pageChars: 150
    });
    expect(books.find((b) => b.bookId === NOVEL)?.pages).toBeUndefined();
    expect(days[0].pages?.pages).toBe(100);
    expect(heatmapPages.get(DAY)?.pages).toBe(100);
    expect(heatmapDays.get(DAY)?.chars).toBe(20_000);

    // Text reading alone: the summary has no page figure at all (the shared fixture and the
    // server's messages stay exactly as they were).
    const text = view([session(NOVEL, 3600, 20_000)]);
    expect(Object.keys(text.summary)).toEqual([
      'seconds',
      'chars',
      'speed',
      'lookups',
      'booksCompleted',
      'daysRead',
      'manualChars'
    ]);
    expect(text.heatmapPages.size).toBe(0);
    expect(text.days[0].pages).toBeUndefined();
  });

  it('counts a day with only pages as a day read, and a book with only pages as read', () => {
    const only = view([session(MANGA, 600, 0, { pages: 30 })]);
    expect(only.summary).toMatchObject({ daysRead: 1, pages: 30, chars: 0, speed: 0 });
    expect(only.books.map((b) => b.bookId)).toEqual([MANGA]);
  });

  it('leaves an excluded session out and applies a correction of its pages', () => {
    const paged = session(MANGA, 1800, 0, { pages: 90 });
    const fix = (data: Record<string, unknown>) =>
      record('stat-session-fix', paged.id, MANGA, data);
    expect(view([paged, fix({ excluded: true })]).summary.pages).toBeUndefined();
    const corrected = statEntriesFromRecords([paged, fix({ seconds: 900, chars: 0, pages: 60 })]);
    expect(corrected[0]).toMatchObject({
      seconds: 900,
      pages: 60,
      recorded: { seconds: 1800, chars: 0, pages: 90 }
    });
    // A correction never turns a text session into a page session.
    const text = session(NOVEL, 600, 5000);
    const odd = statEntriesFromRecords([
      text,
      record('stat-session-fix', text.id, NOVEL, { pages: 9 })
    ]);
    expect(odd[0].pages).toBeUndefined();
    expect(odd[0].recorded).toBeNull();
  });

  it('charts and compares pages; a speed goal waits for text reading time only', () => {
    const now = view(records()).summary;
    const then = view([session(MANGA, 3600, 0, { pages: 120 })]).summary;
    expect(changeLine('pages', now, then, 'last week')).toBe('−20 (−17%) vs last week');
    expect(changeLine('pageSpeed', now, then, 'last week')).toBe(
      '+60 pages / h (+50%) vs last week'
    );
    expect(changeLine('pageSpeed', view([session(NOVEL, 60, 10)]).summary, then, 'x')).toBeNull();

    const totals = totalsOf(statEntriesFromRecords(records()));
    const pages = { pages: 100, chars: 150, speedSeconds: 1800, speedPages: 90 };
    expect(measureOf(totals, 'pages', null, pages)).toBe(100);
    expect(measureOf(totals, 'pageSpeed', null, pages)).toBe(180);
    expect(measureOf(totals, 'pageSpeed', null, null)).toBeNull();
    expect(measureOf(totals, 'pages')).toBe(0);
    expect(formatMeasure('pageSpeed', 180)).toBe('180 pages / h');

    const goal: StatGoal = {
      id: 'g',
      metric: 'speed',
      period: 'day',
      target: 15_000,
      startedOn: DAY,
      endedOn: null,
      createdAt: 1
    };
    const input = {
      entries: statEntriesFromRecords(records()),
      readThroughs: new Map(),
      books: new Map(),
      speedMinSeconds: 4000
    };
    const period = { kind: 'day' as const, from: DAY, to: DAY };
    // 3,600 s of text reading: under the 4,000 s a speed goal needs, whatever the manga's time.
    expect(goalProgress(goal, period, input)).toMatchObject({ counted: false, seconds: 3600 });
    expect(goalProgress({ ...goal, metric: 'time', target: 5000 }, period, input)).toMatchObject({
      value: 5400,
      met: true
    });
  });
});
