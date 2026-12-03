/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { BookArrivals } from '../src/cleanup/arrivals/run';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import {
  emptyStage4Progress,
  ERROR_READ_VERSION,
  oneTimePassesDone,
  REF_KIND,
  Stage4Analysis,
  type Stage4Progress,
} from '../src/cleanup/stage4/analysis';
import { makeTempDir } from './helpers/spawn-server';

// Stage 4's 'error' books (2026-12-03): new arrivals read their books where the reader's snapshot
// had them, right after the run's own stage-2 write had renamed the folder (723 books of runs
// 8-34, 'file_missing'), and container.xml with single quotes failed before rules 22 (16 books).
// Books stage 4 marks 'error' get no lookups and no proposals.

const LIB = 'lib';

describe("an arrivals run's stage 4 waits for the index to take in stage 2's writes", () => {
  const make = (awaiting: () => unknown) => {
    const reads: string[][] = [];
    const p = { libraryId: LIB, counts: {}, writes: {} } as Record<string, unknown>;
    const run = Object.create(BookArrivals.prototype) as Record<string, unknown>;
    Object.assign(run, {
      deps: {
        batches: {
          awaitingIngest: (stage: number, lib: string) =>
            stage === 2 && lib === LIB ? awaiting() : null,
        },
        cleanup: { prepare: () => ({ all: () => [] }) },
      },
      a4: () => ({
        progress: () => ({ phase: 'done', analysisId: 'a1' }),
        arrivalView: () => ({ analysisId: 'arrivals:7' }),
        arrivalRead: async (_v: unknown, uuids: string[]) => {
          reads.push(uuids);
          return uuids.length;
        },
        arrivalStep: async () => true,
        arrivalCounts: () => ({}),
      }),
      scopeUuids: () => ['u1', 'u2'],
      save: () => undefined,
      count: (pp: { counts: Record<string, unknown> }, k: string) =>
        (pp.counts[k] ??= { done: 0, total: 0 }),
      withDisk: async (_p: unknown, fn: () => Promise<number>) => fn(),
      passProgress: () => undefined,
      setPart: () => undefined,
      next: (_id: number, pp: Record<string, unknown>, phase: string) => {
        pp.phase = phase;
      },
    });
    const step = (run.stage4Step as (...a: unknown[]) => Promise<string>).bind(run);
    return { p, reads, step: () => step({ id: 7, p }, p, LIB, () => false) };
  };

  it('reads nothing while a stage-2 batch is not taken in, then reads', async () => {
    let batch: unknown = { id: 'b1' };
    const { p, reads, step } = make(() => batch);
    expect(await step()).toBe('wait');
    expect(reads).toEqual([]);
    expect(p.wait).toMatchObject({ reason: 'index' });
    expect(p.waiting).toMatch(/index/);
    batch = null;
    expect(await step()).toBe('more');
    expect(reads).toEqual([['u1', 'u2']]);
    expect(p.phase).toBe('ai');
  });

  it('a run whose read is done never waits again', async () => {
    const { p, reads, step } = make(() => ({ id: 'b2' }));
    p.stage4 = { analysisId: 'arrivals:7' };
    p.stage4Read = true;
    expect(await step()).toBe('more');
    expect(reads).toEqual([]);
  });
});

describe("stage 4's failed reads read again (ERROR_READ_VERSION)", () => {
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const make = () => {
    dir = makeTempDir('stage4-error-');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    open = db;
    const analysis = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: null as never,
      calibreDir: '',
      cacheDir: dir,
      dbDir: null,
      queue: null as never,
    });
    const row = (
      uuid: string,
      id: number,
      analysisId: string,
      state: string,
      error: string | null,
    ) =>
      db
        .prepare(
          `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, error, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?, 1)`,
        )
        .run(LIB, uuid, id, analysisId, state, error);
    const ref = (uuid: string, file: unknown, error: string | null) =>
      (analysis as unknown as { saveEvidence: (...a: unknown[]) => void }).saveEvidence(
        LIB,
        uuid,
        REF_KIND,
        { v: 1, path: `old/${uuid}.epub`, size: 1, mtimeMs: 1, file, error, cover: null },
      );
    // u-moved: read at the folder before stage 2 renamed it; now at its new path, readable.
    row('u-moved', 1, 'arrivals:11', 'error', null);
    ref('u-moved', null, 'file_missing');
    // u-quote: container.xml in single quotes, read before rules 22; same path, readable now.
    row('u-quote', 2, 'lib-analysis', 'error', null);
    ref('u-quote', null, 'read: container.xml names no OPF');
    // u-gone: removed from Calibre since.
    row('u-gone', 3, 'arrivals:11', 'error', null);
    ref('u-gone', null, 'file_missing');
    // u-broken: not a ZIP; still unreadable.
    row('u-broken', 4, 'lib-analysis', 'error', null);
    ref('u-broken', null, 'read: Not a ZIP file');
    // u-missing: its read had a file; its proposals had no evidence (the picker's pass heals it).
    row('u-missing', 5, 'lib-analysis', 'error', 'evidence missing');
    ref('u-missing', { chars: 100 }, null);
    // u-ok: proposed, never touched.
    row('u-ok', 6, 'lib-analysis', 'proposed', null);
    ref('u-ok', null, 'file_missing');
    const books = new Map(
      ['u-moved', 'u-quote', 'u-broken', 'u-missing', 'u-ok'].map((u, i) => [
        u,
        { uuid: u, calibreId: i + 101, filePath: `new/${u}.epub` },
      ]),
    );
    const readAt: string[] = [];
    Object.assign(analysis, {
      byUuid: books,
      loadSnapshotAsync: async () => ({ books }),
      libraryDir: () => dir,
      readBook: async (
        _p: unknown,
        _d: string,
        _l: string,
        b: { uuid: string; filePath: string },
        force: boolean,
      ) => {
        expect(force).toBe(true);
        readAt.push(b.filePath);
        return b.uuid === 'u-broken'
          ? { ev: { file: null, error: 'read: Not a ZIP file' }, read: true }
          : { ev: { file: { chars: 1000 } }, read: true };
      },
      log: () => undefined,
    });
    const p = {
      ...emptyStage4Progress(LIB),
      analysisId: 'lib-analysis',
      phase: 'done',
      finishedAt: 9,
      errorRead: undefined,
    } as unknown as Stage4Progress;
    const step = (
      analysis as unknown as { errorReadStep: (p: Stage4Progress) => Promise<void> }
    ).errorReadStep.bind(analysis);
    const state = (u: string) =>
      db
        .prepare(
          'SELECT analysis_id, calibre_id, state, error FROM stage4_books WHERE calibre_uuid = ?',
        )
        .get(u);
    return { analysis, p, step, state, readAt };
  };

  it('reads each failed book where Calibre has it now and sends the readable ones to the lookups', async () => {
    const { analysis, p, step, state, readAt } = make();
    await step(p);
    expect(p.errorRead).toMatchObject({ phase: 'running', total: 5, done: 5 });
    expect(analysis.errorReadBar(p)).toMatchObject({
      kind: 'failed',
      done: 5,
      total: 5,
      changed: 2,
    });
    await step(p);
    expect(p.errorRead).toMatchObject({
      phase: 'done',
      version: ERROR_READ_VERSION,
      reopened: 2,
      gone: 1,
      unreadable: 1,
    });
    expect(analysis.errorReadBar(p)).toBeNull();
    expect(readAt.sort()).toEqual(['new/u-broken.epub', 'new/u-moved.epub', 'new/u-quote.epub']);
    // An arrivals view's book joins the library's analysis (its run is over) with its current id.
    expect(state('u-moved')).toEqual({
      analysis_id: 'lib-analysis',
      calibre_id: 101,
      state: 'read',
      error: null,
    });
    expect(state('u-quote')).toMatchObject({ analysis_id: 'lib-analysis', state: 'read' });
    expect(state('u-gone')).toMatchObject({ analysis_id: 'arrivals:11', state: 'error' });
    expect(state('u-broken')).toMatchObject({ state: 'error' });
    expect(state('u-missing')).toMatchObject({ state: 'error', error: 'evidence missing' });
    expect(state('u-ok')).toMatchObject({ state: 'proposed' });
    // The analysis goes back to its lookups for the books read now.
    expect(p.phase).toBe('lookups');
    expect(p.finishedAt).toBeNull();
    expect(oneTimePassesDone(p)).toBe(true);
  });

  it('nothing to read again: done, and the analysis stays done', async () => {
    const { p, step } = make();
    p.errorRead = {
      phase: 'running',
      version: ERROR_READ_VERSION,
      cursor: 'zzz',
      done: 0,
      total: 0,
      reopened: 0,
      gone: 0,
      unreadable: 0,
    };
    await step(p);
    expect(p.errorRead?.phase).toBe('done');
    expect(p.phase).toBe('done');
  });

  it('is part of the one-time passes; a new analysis and an arrivals view start with it done', () => {
    const fresh = emptyStage4Progress(LIB);
    expect(fresh.errorRead).toMatchObject({ phase: 'done', version: ERROR_READ_VERSION });
    expect(oneTimePassesDone(fresh)).toBe(true);
    expect(oneTimePassesDone({ ...fresh, errorRead: undefined })).toBe(false);
    expect(
      oneTimePassesDone({ ...fresh, errorRead: { ...fresh.errorRead!, phase: 'running' } }),
    ).toBe(false);
  });
});
