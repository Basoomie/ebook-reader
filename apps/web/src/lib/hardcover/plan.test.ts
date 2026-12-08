/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  bookStateFrom,
  readThroughRecordId,
  type BookState,
  type ReadThrough
} from '$lib/sync/book-state';
import type { LocalRecord } from '$lib/sync/sync-db';
import {
  entryFrom,
  listsByBook,
  mayApplyQuietly,
  planChanges,
  planImportedReads,
  readsToAdd,
  type AppliedRecord,
  type HardcoverEntry,
  type HardcoverRead,
  type StatusInfo
} from './plan';

const B = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function entry(p: Partial<HardcoverEntry> = {}): HardcoverEntry {
  return {
    id: '42',
    list: 'read',
    date: '2026-10-17',
    reads: [{ started: '2026-10-01', finished: '2026-10-17' }],
    title: 'T',
    authors: [],
    cover: null,
    url: null,
    rank: 1,
    books: [B],
    target: B,
    statuses: true,
    wish: true,
    ...p
  };
}

function rt(number: number, p: Partial<ReadThrough> = {}): ReadThrough {
  return {
    id: readThroughRecordId(B, number),
    number,
    origin: 'completion',
    startedOn: null,
    finished: true,
    finishedOn: null,
    manual: false,
    charCount: null,
    ...p
  };
}

function state(p: Partial<BookState> = {}): BookState {
  return {
    bookId: B,
    status: 'unread',
    statusAuto: false,
    favorite: false,
    blur: 'inherit',
    readThroughs: [],
    ...p
  };
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const at = (day: string) => Date.parse(`${day}T12:00:00Z`);

function plan(
  entries: HardcoverEntry[],
  s: BookState = state(),
  info: StatusInfo | null = null,
  applied: AppliedRecord | null = null
) {
  return planChanges({
    entries,
    states: new Map([[B, s]]),
    statusInfo: new Map(info ? [[B, info]] : []),
    applied: new Map(applied ? [[B, applied]] : []),
    dayOf
  });
}

/** The read-throughs a book has after the writes (applied to its records). */
function after(s: BookState, reads: HardcoverRead[]): BookState {
  const records: LocalRecord[] = [];
  const put = (kind: string, id: string, data: Record<string, unknown>) =>
    records.push({ kind, id, bookId: B, data, updatedAt: 1, deletedAt: null } as LocalRecord);
  put('book-status', B, { status: s.status, auto: s.statusAuto });
  for (const r of s.readThroughs) put('read-through', r.id, { ...r });
  for (const w of planImportedReads(s, reads)) {
    if ('deleted' in w) continue;
    const i = records.findIndex((r) => r.kind === w.kind && r.id === w.id);
    if (i >= 0) records.splice(i, 1);
    put(w.kind, w.id, w.data as Record<string, unknown>);
  }
  return bookStateFrom(B, records);
}

describe('Hardcover entries', () => {
  it('reads the server record and drops a bad one', () => {
    const r = {
      kind: 'hardcover-entry',
      id: '42',
      data: {
        list: 'read',
        date: '2026-10-17',
        reads: [{ started: '2026-10-01', finished: '2026-10-17' }, { started: 'x' }],
        books: [B],
        target: B,
        title: 'T'
      },
      updatedAt: 1,
      deletedAt: null
    } as unknown as LocalRecord;
    const e = entryFrom(r)!;
    expect(e.reads).toEqual([{ started: '2026-10-01', finished: '2026-10-17' }]);
    expect(entryFrom({ ...r, id: 'abc' } as LocalRecord)).toBeNull();
    expect(entryFrom({ ...r, data: { list: 'ignored' } } as unknown as LocalRecord)).toBeNull();
    expect(listsByBook([e]).get(B)).toEqual(new Set(['read']));
  });
});

describe('reads to add', () => {
  it('gives a book with no read-throughs every dated read, oldest first', () => {
    const reads = [
      { started: '2024-02-01', finished: '2024-03-01' },
      { started: '2022-01-01', finished: '2022-02-01' }
    ];
    const add = readsToAdd(state(), reads);
    expect(add.map((r) => r.finished)).toEqual(['2022-02-01', '2024-03-01']);
    const s = after(state(), add);
    expect(s.status).toBe('completed');
    expect(s.readThroughs.map((r) => [r.number, r.startedOn, r.finishedOn, r.finished])).toEqual([
      [1, null, '2022-02-01', true],
      [2, '2024-02-01', '2024-03-01', true]
    ]);
    expect(s.readThroughs.every((r) => !r.manual && r.charCount === null)).toBe(true);
  });

  it('adds only reads newer than every finish the book has, a day apart being the same read', () => {
    const s = state({
      status: 'completed',
      readThroughs: [rt(1, { finishedOn: '2025-05-10' })]
    });
    const reads = [
      { started: null, finished: '2024-01-01' },
      { started: null, finished: '2025-05-11' },
      { started: '2026-01-01', finished: '2026-02-01' }
    ];
    expect(readsToAdd(s, reads).map((r) => r.finished)).toEqual(['2026-02-01']);
    expect(after(s, readsToAdd(s, reads)).readThroughs.map((r) => r.finishedOn)).toEqual([
      '2025-05-10',
      '2026-02-01'
    ]);
  });

  it('finishes an open read-through with the first new read', () => {
    const s = state({
      status: 'reading',
      statusAuto: true,
      readThroughs: [
        rt(1, { finishedOn: '2025-01-01' }),
        rt(2, { origin: 'start-over', startedOn: '2026-01-01', finished: false })
      ]
    });
    const add = readsToAdd(s, [{ started: '2026-01-02', finished: '2026-03-01' }]);
    const out = after(s, add);
    expect(out.status).toBe('completed');
    expect(out.readThroughs.map((r) => [r.number, r.origin, r.startedOn, r.finishedOn])).toEqual([
      [1, 'completion', null, '2025-01-01'],
      [2, 'start-over', '2026-01-01', '2026-03-01']
    ]);
  });

  it('completes with no date when Hardcover dates no read, but never a Completed book', () => {
    expect(readsToAdd(state(), [])).toEqual([{ started: null, finished: null }]);
    expect(readsToAdd(state({ status: 'completed', readThroughs: [rt(1)] }), [])).toEqual([]);
  });

  it('takes an undated finish as the first read', () => {
    const s = state({ status: 'completed', readThroughs: [rt(1)] });
    const reads = [
      { started: null, finished: '2023-01-01' },
      { started: null, finished: '2025-01-01' }
    ];
    expect(readsToAdd(s, reads).map((r) => r.finished)).toEqual(['2025-01-01']);
  });

  it('never starts a reread before the read before it finished', () => {
    const s = state();
    const out = after(s, [
      { started: null, finished: '2025-01-10' },
      { started: '2025-01-01', finished: '2025-02-01' }
    ]);
    expect(out.readThroughs[1].startedOn).toBe('2025-01-10');
  });
});

describe('planned changes', () => {
  it('plans Read, Currently Reading and Did Not Finish; nothing for Want to Read or Paused', () => {
    expect(plan([entry()])[0]).toMatchObject({ kind: 'complete', from: 'unread' });
    expect(plan([entry({ list: 'reading', reads: [] })])[0]).toMatchObject({ kind: 'reading' });
    expect(plan([entry({ list: 'dnf', reads: [] })])[0]).toMatchObject({ kind: 'dropped' });
    expect(plan([entry({ list: 'wish', reads: [] })])).toEqual([]);
    expect(plan([entry({ list: 'paused', reads: [] })])).toEqual([]);
    expect(plan([entry({ statuses: false })])).toEqual([]);
    expect(plan([entry({ target: null, books: [] })])).toEqual([]);
  });

  it('lets the user’s own status win', () => {
    const own = { updatedAt: at('2026-10-20'), auto: false };
    expect(plan([entry()], state({ status: 'dropped' }), own)).toEqual([]);
    expect(
      plan(
        [entry({ date: '2026-11-01', reads: [{ started: null, finished: '2026-11-01' }] })],
        state(),
        own
      )
    ).toHaveLength(1);
    expect(plan([entry({ list: 'reading', reads: [] })], state(), own)).toEqual([]);
    expect(plan([entry({ list: 'dnf', reads: [] })], state(), own)).toEqual([]);
    // Set automatically (first page turn): not the user's own.
    const auto = { updatedAt: at('2026-12-01'), auto: true };
    expect(
      plan(
        [entry({ list: 'dnf', reads: [] })],
        state({ status: 'reading', statusAuto: true }),
        auto
      )
    ).toHaveLength(1);
    expect(plan([entry({ list: 'dnf', reads: [] })], state({ status: 'completed' }))).toEqual([]);
    expect(plan([entry({ list: 'reading', reads: [] })], state({ status: 'reading' }))).toEqual([]);
  });

  it('adds an older reread to a book Completed since (live, 2026-12-08)', () => {
    // Review applied Completed today; a reread finished in September is added on Hardcover later.
    const own = { updatedAt: at('2026-12-08'), auto: false };
    const s = state({ status: 'completed', readThroughs: [rt(1, { finishedOn: '2023-01-01' })] });
    const e = entry({
      reads: [
        { started: null, finished: '2023-01-01' },
        { started: '2026-09-12', finished: '2026-09-15' }
      ]
    });
    const c = plan([e], s, own);
    expect(c.map((x) => [x.kind, x.reads])).toEqual([
      ['complete', [{ started: '2026-09-12', finished: '2026-09-15' }]]
    ]);
    const out = after(s, c[0].reads);
    expect(out.status).toBe('completed');
    expect(out.readThroughs.map((r) => [r.number, r.startedOn, r.finishedOn])).toEqual([
      [1, null, '2023-01-01'],
      [2, '2026-09-12', '2026-09-15']
    ]);
    // Undated reads still add nothing to it, and the same read is never added twice.
    expect(plan([entry({ reads: [{ started: null, finished: null }] })], s, own)).toEqual([]);
    expect(plan([entry({ reads: [{ started: null, finished: '2023-01-01' }] })], s, own)).toEqual(
      []
    );
  });

  it('plans a reread once and a later read again', () => {
    const s = state({ status: 'completed', readThroughs: [rt(1, { finishedOn: '2025-01-01' })] });
    const e = entry({
      reads: [
        { started: null, finished: '2025-01-01' },
        { started: null, finished: '2026-06-01' }
      ]
    });
    const c = plan([e], s);
    expect(c[0].reads.map((r) => r.finished)).toEqual(['2026-06-01']);
    const done: AppliedRecord = {
      bookId: B,
      hcBook: '42',
      list: 'read',
      dates: ['2026-06-01'],
      outcome: 'skipped',
      at: 1
    };
    expect(plan([e], s, null, done)).toEqual([]);
    expect(plan([e], s, null, { ...done, outcome: 'held' })[0].held).toBe(true);
    const later = { ...e, reads: [...e.reads, { started: null, finished: '2026-11-01' }] };
    expect(plan([later], s, null, done)[0].reads.map((r) => r.finished)).toEqual([
      '2026-06-01',
      '2026-11-01'
    ]);
  });

  it('asks first until reviewed, above askAbove, or with a held change', () => {
    const c = plan([entry()]);
    expect(mayApplyQuietly(c, false, 10)).toBe(false);
    expect(mayApplyQuietly(c, true, 10)).toBe(true);
    expect(mayApplyQuietly(c, true, 0)).toBe(false);
    expect(mayApplyQuietly([{ ...c[0], held: true }], true, 10)).toBe(false);
  });
});
