/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// One pipeline P4: a picture book added to Calibre by hand is compared by its pages, as the
// import's picture books are (manga part D1). The page reader and the index run in reader
// processes: stood in for here; what is tested is what the run does with each verdict.

const calls = vi.hoisted(() => ({
  verdicts: new Map<number, Record<string, unknown>[]>(),
  news: [] as { key: number }[],
  removals: [] as [number, number][],
  withData: new Set<string>(),
}));

vi.mock('../src/cleanup/arrivals/pictures', async (orig) => ({
  ...(await orig<typeof import('../src/cleanup/arrivals/pictures')>()),
  readLibraryPictures: vi.fn(async () => [{ hash: 'p' }]),
  matchNewPictures: vi.fn(async (_db, _c, _r, _libs, news: { key: number }[]) => {
    calls.news = news;
    return calls.verdicts;
  }),
}));
vi.mock('../src/cleanup/arrivals/stage-passes', async (orig) => ({
  ...(await orig<typeof import('../src/cleanup/arrivals/stage-passes')>()),
  proposeStage3Removal: vi.fn(
    (_pd, removed: { calibreId: number }, kept: { calibreId: number }) => {
      calls.removals.push([removed.calibreId, kept.calibreId]);
    },
  ),
  hasReaderData: vi.fn((_pd, uuid: string) => calls.withData.has(uuid)),
}));

import { BookArrivals } from '../src/cleanup/arrivals/run';

const LIB = 'lib';
const KEY = (id: number) => -(1_000_000_000 + id);
const book = (id: number) => ({
  calibreId: id,
  uuid: `u${id}`,
  title: `本 ${id}`,
  filePath: `${id}.epub`,
});

describe('picture books added by hand are compared by their pages', () => {
  beforeEach(() => {
    calls.verdicts = new Map();
    calls.removals = [];
    calls.withData = new Set();
  });

  const run = async (hand: number[], decided: [string, string][] = [], gone: number[] = []) => {
    const books = new Map([1, 2, 3, 4, 5, 6, 7].map((id) => [id, book(id)]));
    const reviews: [string, string, number][] = [];
    const self = Object.create(BookArrivals.prototype) as Record<string, unknown>;
    Object.assign(self, {
      deps: { cleanup: {}, cacheDir: '', reader: () => ({}), main: null, calibreDir: null },
      addReview: (_run: number, key: string, kind: string, _f: unknown, id: number) =>
        reviews.push([kind, key, id]),
      log: () => undefined,
    });
    const ok = await (self.handPictures as (...a: unknown[]) => Promise<boolean>).call(
      self,
      9,
      LIB,
      '/lib',
      books,
      hand.map((id) => books.get(id)),
      new Set(gone),
      { otherLibraries: [] },
      {},
      async (b: { calibreId: number }) => ({ ...b, sha256: 'x', size: 1, mtimeMs: 1 }),
      { get: (_l: string, a: string, b: string) => decided.some(([x, y]) => x === a && y === b) },
      {},
    );
    return { ok, reviews };
  };
  const v = (
    other: number,
    keep: 'new' | 'other' | null,
    cls = 'duplicate',
    library: string | null = LIB,
  ) => ({
    otherKey: other,
    library,
    cls,
    keep,
    aInB: 1,
    bInA: 1,
    rule: 'pictures:same',
    reason: 'the same pages',
    best: null,
  });

  it('the copy the picture rules keep stays; reader data, a decided pair and no clear winner remove nothing', async () => {
    // 1: the library's copy 5 is as good: the hand-added copy goes.
    calls.verdicts.set(KEY(1), [v(1, 'other'), v(5, 'other')]);
    // 2: better than the library's 6: 6 goes. 3: better than 7, with reader data on both: review.
    calls.verdicts.set(KEY(2), [v(6, 'new')]);
    calls.verdicts.set(KEY(3), [v(7, 'new')]);
    calls.withData.add('u7');
    calls.withData.add('u3');
    // 4: the same volume with no clear winner, and a look-alike: both stay.
    calls.verdicts.set(KEY(4), [v(5, null), v(6, 'other', 'review')]);
    const { ok, reviews } = await run([1, 2, 3, 4]);
    expect(ok).toBe(true);
    expect(calls.news.map((n) => n.key)).toEqual([1, 2, 3, 4].map(KEY));
    expect(calls.removals).toEqual([
      [1, 5],
      [6, 2],
    ]);
    expect(reviews).toEqual([['better_copy', 'better:u3:u7', 7]]);
  });

  it('a pair already decided, and a copy stage 1 removes in this run, are left alone', async () => {
    calls.verdicts.set(KEY(1), [v(5, 'other'), v(6, 'other')]);
    const { reviews } = await run([1], [['u5', 'u1']], [6]);
    expect(calls.removals).toEqual([]);
    expect(reviews).toEqual([]);
  });

  it('two twins added by hand in one run: one stays', async () => {
    calls.verdicts.set(KEY(1), [v(2, 'other')]);
    calls.verdicts.set(KEY(2), [v(1, 'other')]);
    await run([1, 2]);
    expect(calls.removals).toEqual([[1, 2]]);
  });
});
