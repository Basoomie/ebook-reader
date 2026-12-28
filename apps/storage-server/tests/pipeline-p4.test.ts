/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArrivalStage4Ai } from '../src/cleanup/arrivals/stage4-ai';
import { ArrivalStage5 } from '../src/cleanup/arrivals/stage5-pass';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import {
  emptyStage4Progress,
  oneTimePassesDone,
  REF_KIND,
  Stage4Analysis,
  type Stage4Progress,
} from '../src/cleanup/stage4/analysis';
import { heldNumberCollisions, type CollideBook } from '../src/cleanup/stage4/series-collisions';
import { makeTempDir } from './helpers/spawn-server';

// One pipeline P4 (2026-12-16): what stage 4 does for the library and did not do for a book the
// daily run adds. Measured on the copies of that day: 623 books a finished run had added sat
// 'ready' since a one-time pass reopened them (never decided again), and On runs had written new
// books onto a number another book of the series keeps and under a second spelling of a series.

const LIB = 'lib';

describe('a finished run’s books left before their proposals are taken into the library’s analysis', () => {
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const make = () => {
    dir = makeTempDir('pipeline-p4-');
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
    Object.assign(analysis, { log: () => undefined });
    const run = (id: number, finished: boolean, library = LIB) =>
      db
        .prepare(
          `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, finished_at, library_id)
           VALUES (?, 'schedule', 'on', ?, ?, 1, ?, ?)`,
        )
        .run(
          id,
          finished ? 'done' : 'running',
          finished ? 'done' : 'stage4',
          finished ? 2 : null,
          library,
        );
    const row = (uuid: string, analysisId: string, state: string, library = LIB) =>
      db
        .prepare(
          `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, 1)`,
        )
        .run(library, uuid, uuid.length, analysisId, state);
    const state = (u: string, library = LIB) =>
      db
        .prepare(
          'SELECT analysis_id a, state s FROM stage4_books WHERE library_id = ? AND calibre_uuid = ?',
        )
        .get(library, u);
    const p = {
      ...emptyStage4Progress(LIB),
      analysisId: 'lib-analysis',
      phase: 'done',
      finishedAt: 9,
    } as unknown as Stage4Progress;
    const adopt = (q: Stage4Progress) =>
      (analysis as unknown as { adoptRunBooks: (p: Stage4Progress) => boolean }).adoptRunBooks(q);
    return { db, analysis, run, row, state, p, adopt };
  };

  it('takes the reopened books of finished runs, and only those', () => {
    const { analysis, run, row, state, p, adopt } = make();
    run(7, true);
    run(9, false);
    run(11, true, 'other');
    row('u-ready', 'arrivals:7', 'ready'); // reopened by a one-time pass, answered
    row('u-waiting', 'arrivals:7', 'waiting'); // reopened, its answer not in yet
    row('u-read', 'arrivals:7', 'read'); // the run was cut after its read
    row('u-proposed', 'arrivals:7', 'proposed');
    row('u-error', 'arrivals:7', 'error');
    row('u-going', 'arrivals:9', 'ready'); // its run is still going: the run's own step has it
    row('u-other', 'arrivals:11', 'ready', 'other');
    row('u-lib', 'lib-analysis', 'ready');
    expect(analysis.runBooksPending(LIB)).toBe(true);
    expect(adopt(p)).toBe(true);
    for (const u of ['u-ready', 'u-waiting', 'u-read'])
      expect(state(u)).toMatchObject({ a: 'lib-analysis' });
    expect(state('u-ready')).toMatchObject({ s: 'ready' });
    expect(state('u-waiting')).toMatchObject({ s: 'waiting' });
    expect(state('u-read')).toMatchObject({ s: 'read' });
    expect(state('u-proposed')).toEqual({ a: 'arrivals:7', s: 'proposed' });
    expect(state('u-error')).toEqual({ a: 'arrivals:7', s: 'error' });
    expect(state('u-going')).toEqual({ a: 'arrivals:9', s: 'ready' });
    expect(state('u-other', 'other')).toEqual({ a: 'arrivals:11', s: 'ready' });
    // The analysis goes back to its lookups, which plan, answer and propose its own books.
    expect(p.phase).toBe('lookups');
    expect(p.finishedAt).toBeNull();
    expect(analysis.runBooksPending(LIB)).toBe(false);
    expect(analysis.runBooksPending('other')).toBe(true);
  });

  it('nothing to take: the analysis stays done', () => {
    const { analysis, run, row, p, adopt } = make();
    run(7, true);
    run(9, false);
    row('u-proposed', 'arrivals:7', 'proposed');
    row('u-going', 'arrivals:9', 'waiting');
    expect(analysis.runBooksPending(LIB)).toBe(false);
    expect(adopt(p)).toBe(false);
    expect(p.phase).toBe('done');
    expect(p.finishedAt).toBe(9);
  });

  it('a run whose record is gone counts as finished, and a run’s own view takes nothing', () => {
    const { run, row, state, p, adopt } = make();
    run(7, true);
    row('u-ready', 'arrivals:7', 'ready');
    row('u-lost', 'arrivals:3', 'ready');
    const view = { ...p, analysisId: 'arrivals:12' } as Stage4Progress;
    expect(adopt(view)).toBe(false);
    expect(state('u-ready')).toEqual({ a: 'arrivals:7', s: 'ready' });
    expect(adopt(p)).toBe(true);
    expect(state('u-lost')).toEqual({ a: 'lib-analysis', s: 'ready' });
  });

  // 2026-12-24: 371 manga-library books carried japanese-library's analysis id after their move.
  it('books moved here under another library’s analysis are taken in once and decided again', async () => {
    const { analysis, row, state, p } = make();
    row('u-moved', 'other-analysis', 'proposed');
    row('u-run', 'arrivals:7', 'proposed');
    row('u-lib', 'lib-analysis', 'proposed');
    row('u-there', 'other-analysis', 'proposed', 'other');
    const q = Object.assign(p, { movedBooks: undefined, ai: { rulesKey: 'k' } }) as Stage4Progress;
    Object.assign(analysis, { progress: () => q, save: () => undefined });
    expect(oneTimePassesDone(q)).toBe(false);
    await analysis.step(() => false);
    expect(oneTimePassesDone(q)).toBe(true);
    expect(q.movedBooks?.taken).toBe(1);
    expect(state('u-moved')).toEqual({ a: 'lib-analysis', s: 'proposed' });
    expect(state('u-run')).toEqual({ a: 'arrivals:7', s: 'proposed' });
    expect(state('u-there', 'other')).toEqual({ a: 'other-analysis', s: 'proposed' });
    expect((q as unknown as { ai: { rulesKey: string | null } }).ai.rulesKey).toBeNull();
  });
});

const book = (
  uuid: string,
  title: string,
  now: [string | null, number | null],
  proposal?: [number, boolean, string | null, number | null],
): CollideBook => ({
  uuid,
  title,
  now: { name: now[0], index: now[1] },
  proposal: proposal
    ? { id: proposal[0], auto: proposal[1], name: proposal[2], index: proposal[3] }
    : null,
});

describe('the number hold with two copies of one volume let through', () => {
  const same = (a: CollideBook, b: CollideBook) =>
    a.title.replace(/\s/g, '') === b.title.replace(/\s/g, '');

  it('a second copy joins its twin’s number; another book on it is held', () => {
    const h = heldNumberCollisions(
      [
        book('a', 'ゼロの使い魔 11 追憶の二重奏', ['ゼロの使い魔', 11]),
        book('b', 'ゼロの使い魔 11 追憶の二重奏', [null, null], [1, true, 'ゼロの使い魔', 11]),
        book('c', '純喫茶トルンカ しあわせの香り', ['純喫茶トルンカ', 1]),
        book('d', '純喫茶トルンカ 〈新装版〉', [null, null], [2, true, '純喫茶トルンカ', 1]),
      ],
      same,
    );
    expect([...h.keys()]).toEqual([2]);
    expect(h.get(2)).toContain('しあわせの香り');
  });

  it('without the caller’s test every shared number is held, as the library’s step holds it', () => {
    const h = heldNumberCollisions([
      book('a', 'ゼロの使い魔 11 追憶の二重奏', ['ゼロの使い魔', 11]),
      book('b', 'ゼロの使い魔 11 追憶の二重奏', [null, null], [1, true, 'ゼロの使い魔', 11]),
    ]);
    expect([...h.keys()]).toEqual([1]);
  });
});

describe('a run’s automatic series changes are held like the library’s', () => {
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // The library as Calibre holds it (titles and series from the copies of 2026-12-16).
  const LIBRARY: [string, string, string | null, number | null][] = [
    ['l-trunk', '純喫茶トルンカ しあわせの香り', '純喫茶トルンカ', 1],
    ['l-mini', '超ミニスカ宇宙海賊2 モーレツ電子艦隊戦', 'ミニスカ宇宙海賊', 2],
    ['l-zero', 'ゼロの使い魔 11 追憶の二重奏', 'ゼロの使い魔', 11],
    [
      'l-onii',
      'お兄ちゃんだけど愛さえあれば関係ないよねっ7',
      'お兄ちゃんだけど愛さえあれば関係ないよねっ',
      7,
    ],
    [
      'l-neto',
      'ネトゲの嫁が人気アイドルだった 3 ～クール系の彼女は現実でも嫁のつもりでいる～',
      'ネトゲの嫁が人気アイドルだった',
      3,
    ],
    ['l-kemono1', '獣の奏者 1 闘蛇編', '獣の奏者', 1],
    ['l-kemono2', '獣の奏者 2 王獣編', '獣の奏者', 2],
    [
      'l-dan',
      'ダンジョンに出会いを求めるのは間違っているだろうか17',
      'ダンジョンに出会いを求めるのは間違っているだろうか',
      17,
    ],
  ];
  // The run's books and the series change stage 4 proposes for each.
  const NEW: [string, string, string, number, 'auto' | 'review'][] = [
    ['n-trunk', '純喫茶トルンカ 〈新装版〉', '純喫茶トルンカ', 1, 'auto'], // another book on 1
    ['n-mini', 'ミニスカ宇宙海賊2 黄金の幽霊船', 'ミニスカ宇宙海賊', 2, 'auto'], // another book on 2
    ['n-zero', 'ゼロの使い魔 11 追憶の二重奏', 'ゼロの使い魔', 11, 'auto'], // a second copy
    [
      'n-onii',
      'お兄ちゃんだけど愛さえあれば関係ないよねっ 7',
      'お兄ちゃんだけど愛さえあれば関係ないよねっ',
      7,
      'auto',
    ], // a second copy
    ['n-neto', 'ネトゲの嫁が人気アイドルだった 3', 'ネトゲの嫁が人気アイドルだった', 3, 'auto'], // a second copy
    ['n-kemono', '獣の奏者 3 探求編', '「獣の奏者」', 3, 'auto'], // a second spelling
    [
      'n-dan',
      'ダンジョンに出会いを求めるのは間違っているだろうか18',
      'ダンジョンに出会いを求めるのは間違っているだろうか',
      18,
      'auto',
    ], // a free number
    ['n-new1', '新しいシリーズ 1', '新しいシリーズ', 1, 'auto'], // a series the library lacks
    ['n-new2', '新しいシリーズ 2', '新しいシリーズ', 1, 'auto'], // the run's own two on 1
    ['n-rev', '純喫茶トルンカ 別の本', '純喫茶トルンカ', 1, 'review'], // in review already
  ];

  const make = () => {
    dir = makeTempDir('pipeline-p4-holds-');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    open = db;
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, 'series', 'null', ?, 'test', ?, 'proposed', ?, 1, 1)`,
    );
    NEW.forEach(([u, , name, index, cls], i) =>
      ins.run(LIB, 100 + i, u, JSON.stringify({ name, index }), cls, 'arrivals:7'),
    );
    // Another run's and the library's own proposals are not this run's to hold.
    ins.run(
      LIB,
      300,
      'x-other',
      JSON.stringify({ name: 'ゼロの使い魔', index: 11 }),
      'auto',
      'arrivals:6',
    );
    ins.run(
      LIB,
      301,
      'x-lib',
      JSON.stringify({ name: 'ゼロの使い魔', index: 11 }),
      'auto',
      'lib-analysis',
    );
    const series = new Map<string, { title: string; name: string | null; index: number | null }>();
    for (const [u, title, name, index] of LIBRARY) series.set(u, { title, name, index });
    for (const [u, title] of NEW) series.set(u, { title, name: null, index: null });
    series.set('x-other', { title: 'ゼロの使い魔 外の本', name: null, index: null });
    series.set('x-lib', { title: 'ゼロの使い魔 外の本2', name: null, index: null });
    const logs: string[] = [];
    const ai = new ArrivalStage4Ai({
      db,
      runner: null as never,
      analysis: { calibreSeriesAll: () => series } as never,
      log: (m) => logs.push(m),
    });
    const view = { libraryId: LIB, analysisId: 'arrivals:7' } as Stage4Progress;
    const cls = (u: string) =>
      db
        .prepare('SELECT class c, review_reason r FROM proposed_changes WHERE calibre_uuid = ?')
        .get(u) as { c: string; r: string | null };
    return { ai, view, cls, logs, db, series };
  };

  it('holds a number another book keeps and a second spelling; copies and free numbers go through', () => {
    const { ai, view, cls, logs } = make();
    expect(ai.holdSeries(view)).toBe(5);
    expect(cls('n-trunk')).toMatchObject({ c: 'review' });
    expect(cls('n-trunk').r).toContain('number 1');
    expect(cls('n-trunk').r).toContain('しあわせの香り');
    expect(cls('n-mini')).toMatchObject({ c: 'review' });
    expect(cls('n-mini').r).toContain('超ミニスカ宇宙海賊2');
    expect(cls('n-kemono')).toMatchObject({ c: 'review' });
    expect(cls('n-kemono').r).toBe(
      'The library holds this series as 「獣の奏者」 (2 books): one spelling per series',
    );
    // The run's own two books on one number are both held.
    expect(cls('n-new1')).toMatchObject({ c: 'review' });
    expect(cls('n-new2')).toMatchObject({ c: 'review' });
    for (const u of ['n-zero', 'n-onii', 'n-neto', 'n-dan'])
      expect(cls(u)).toEqual({ c: 'auto', r: null });
    expect(cls('n-rev')).toEqual({ c: 'review', r: null });
    // Not this run's.
    expect(cls('x-other')).toEqual({ c: 'auto', r: null });
    expect(cls('x-lib')).toEqual({ c: 'auto', r: null });
    expect(logs.join('\n')).toContain('5 series changes held');
    // Again: nothing more.
    expect(ai.holdSeries(view)).toBe(0);
  });

  it('what only the four models agree on goes through when the title prints it (rules 41)', () => {
    const { ai, view, cls, db, series } = make();
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, evidence_json, created_at, updated_at)
       VALUES (4, ?, ?, ?, 'series', 'null', ?, 'test', 'auto', 'proposed', 'arrivals:7', '{"strongFill":true}', 1, 1)`,
    );
    const add = (id: number, title: string, name: string, index: number) => {
      ins.run(LIB, id, `s-${id}`, JSON.stringify({ name, index }));
      series.set(`s-${id}`, { title, name: null, index: null });
    };
    for (const n of [1, 2, 3, 4]) add(400 + n, `ホタルの嫁入り ${n}`, 'ホタルの嫁入り', n);
    add(410, '一日目', 'Sword Art Online', 2);
    ai.holdSeries(view);
    for (const n of [1, 2, 3, 4]) expect(cls(`s-${400 + n}`)).toEqual({ c: 'auto', r: null });
    expect(cls('s-410').c).toBe('review');
    expect(cls('s-410').r).toContain('does not print');
  });
});

describe('what the one-time passes do for the library, for a run’s books and later', () => {
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const make = () => {
    dir = makeTempDir('pipeline-p4-run-');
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
    const row = (uuid: string, analysisId: string, state: string) =>
      db
        .prepare(
          `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, updated_at)
           VALUES (?, ?, 1, ?, 0, ?, 1)`,
        )
        .run(LIB, uuid, analysisId, state);
    const ref = (uuid: string, at: string, file: unknown) =>
      (analysis as unknown as { saveEvidence: (...a: unknown[]) => void }).saveEvidence(
        LIB,
        uuid,
        REF_KIND,
        {
          v: 1,
          path: at,
          size: 1,
          mtimeMs: 1,
          file,
          error: file ? null : 'file_missing',
          cover: null,
        },
      );
    const books = new Map<string, { uuid: string; calibreId: number; filePath: string | null }>();
    const book = (uuid: string, filePath: string | null) =>
      books.set(uuid, { uuid, calibreId: books.size + 101, filePath });
    const readAt: string[] = [];
    const pages: string[] = [];
    const lookups: (() => void)[] = [];
    Object.assign(analysis, {
      byUuid: books,
      loadSnapshot: () => ({ books }),
      loadSnapshotAsync: async () => ({ books }),
      libraryDir: () => dir,
      readBook: async (
        _p: unknown,
        _d: string,
        _l: string,
        b: { uuid: string; filePath: string },
      ) => {
        readAt.push(b.filePath);
        const file = b.uuid.includes('broken') ? null : { chars: 1000 };
        ref(b.uuid, b.filePath, file);
        return { ev: { file }, read: true };
      },
      lookupStep: async (p: Stage4Progress) => {
        lookups.shift()?.();
        p.phase = 'done';
      },
      finalStep: async () => undefined,
      textPagesBook: async (_p: unknown, uuid: string) => void pages.push(uuid),
      log: () => undefined,
    });
    const state = (u: string) =>
      db.prepare('SELECT analysis_id a, state s FROM stage4_books WHERE calibre_uuid = ?').get(u);
    const lib = {
      ...emptyStage4Progress(LIB),
      analysisId: 'lib-analysis',
      phase: 'done',
      finishedAt: 9,
    } as unknown as Stage4Progress;
    return { db, analysis, row, ref, book, readAt, pages, lookups, state, lib };
  };

  it('a run reads its failed reads again, then passes its proposed books through the text pages’ pass, once', async () => {
    const { db, analysis, row, ref, book, readAt, pages, lookups, state, lib } = make();
    const view = { ...lib, analysisId: 'arrivals:7' } as Stage4Progress;
    row('u-failed', 'arrivals:7', 'error');
    ref('u-failed', 'a/u-failed.epub', null);
    book('u-failed', 'a/u-failed.epub');
    row('u-broken', 'arrivals:7', 'error');
    ref('u-broken', 'a/u-broken.epub', null);
    book('u-broken', 'a/u-broken.epub');
    row('u-ok', 'arrivals:7', 'proposed');
    book('u-ok', 'a/u-ok.epub');
    row('u-lib', 'lib-analysis', 'error');
    ref('u-lib', 'a/u-lib.epub', null);
    book('u-lib', 'a/u-lib.epub');
    // The read book goes back to the run's lookups; nothing is passed through the pages' pass yet.
    expect(await analysis.arrivalStep(view)).toBe(false);
    expect(readAt.sort()).toEqual(['a/u-broken.epub', 'a/u-failed.epub']);
    expect(state('u-failed')).toEqual({ a: 'arrivals:7', s: 'read' });
    expect(state('u-broken')).toEqual({ a: 'arrivals:7', s: 'error' });
    expect(state('u-lib')).toEqual({ a: 'lib-analysis', s: 'error' });
    expect(view.phase).toBe('lookups');
    expect(pages).toEqual([]);
    lookups.push(() =>
      db
        .prepare(`UPDATE stage4_books SET state = 'proposed' WHERE calibre_uuid = 'u-failed'`)
        .run(),
    );
    expect(await analysis.arrivalStep(view)).toBe(true);
    expect(pages).toEqual(['u-failed', 'u-ok']);
    // Once each: a later step of the same run reads and passes nothing again.
    expect(await analysis.arrivalStep(view)).toBe(true);
    expect(readAt).toHaveLength(2);
    expect(pages).toHaveLength(2);
  });

  it('the library reads a failed book again only when Calibre holds it at another path', () => {
    const { analysis, row, ref, book, lib } = make();
    row('u-same', 'lib-analysis', 'error');
    ref('u-same', 'a/u-same.epub', null);
    book('u-same', 'a/u-same.epub');
    row('u-gone', 'lib-analysis', 'error');
    ref('u-gone', 'a/u-gone.epub', null);
    row('u-evidence', 'lib-analysis', 'error');
    ref('u-evidence', 'old/u-evidence.epub', { chars: 5 });
    book('u-evidence', 'new/u-evidence.epub');
    expect(analysis.failedReadsMoved(lib)).toBe(false);
    row('u-moved', 'arrivals:3', 'error');
    ref('u-moved', 'old/u-moved.epub', null);
    book('u-moved', 'new/u-moved.epub');
    expect(analysis.failedReadsMoved(lib)).toBe(true);
    expect(analysis.failedReadsMoved({ ...lib, analysisId: 'arrivals:7' } as Stage4Progress)).toBe(
      false,
    );
  });

  it('the books of a finished On run that stage 4 never read are read into the library’s analysis', async () => {
    const { db, analysis, row, book, readAt, state, lib } = make();
    const run = (id: number, mode: string, finished: boolean) =>
      db
        .prepare(
          `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, finished_at, library_id)
           VALUES (?, 'schedule', ?, ?, 'x', 1, ?, ?)`,
        )
        .run(id, mode, finished ? 'failed' : 'running', finished ? 2 : null, LIB);
    const scope = (runId: number, uuid: string, id: number) =>
      db
        .prepare(
          `INSERT INTO calibre_arrival_books (run_id, library_id, calibre_id, calibre_uuid, origin) VALUES (?, ?, ?, ?, 'import')`,
        )
        .run(runId, LIB, id, uuid);
    run(5, 'on', true);
    run(6, 'analyse', true);
    run(7, 'on', false);
    scope(5, 'u-cut', 1); // never read
    book('u-cut', 'a/u-cut.epub');
    scope(5, 'u-read', 2); // read by its run
    book('u-read', 'a/u-read.epub');
    row('u-read', 'arrivals:5', 'proposed');
    scope(5, 'u-noepub', 3); // no EPUB in Calibre
    book('u-noepub', null);
    scope(5, 'u-left', 4); // no longer in Calibre
    scope(5, 'u-again', 5); // in a run that is going on
    scope(7, 'u-again', 5);
    book('u-again', 'a/u-again.epub');
    scope(6, 'u-preview', 6); // a Preview run's
    book('u-preview', 'a/u-preview.epub');
    const read = (p: Stage4Progress) =>
      (
        analysis as unknown as { readCutRunBooks: (p: Stage4Progress) => Promise<boolean> }
      ).readCutRunBooks(p);
    expect(analysis.cutRunBooksPending(lib)).toBe(true);
    expect(await read(lib)).toBe(true);
    expect(readAt).toEqual(['a/u-cut.epub']);
    expect(state('u-cut')).toEqual({ a: 'lib-analysis', s: 'read' });
    expect(state('u-read')).toEqual({ a: 'arrivals:5', s: 'proposed' });
    for (const u of ['u-noepub', 'u-left', 'u-again', 'u-preview'])
      expect(state(u)).toBeUndefined();
    expect(lib.phase).toBe('lookups');
    expect(lib.finishedAt).toBeNull();
    // Looked for once per finished run.
    expect(lib.cutRunsThrough).toBe(5);
    expect(analysis.cutRunBooksPending(lib)).toBe(false);
    expect(await read(lib)).toBe(false);
    expect(readAt).toHaveLength(1);
  });

  it('a run’s stage 5 records its books’ workflow marks before it proposes their tags', () => {
    const { db } = make();
    const books = new Map([
      [1, { uuid: 'u-new', calibreId: 1, tags: ['metadata-processed', 'マンガ'] }],
      [2, { uuid: 'u-other', calibreId: 2, tags: ['metadata-processed'] }],
    ]);
    const s5 = new ArrivalStage5({
      db,
      runner: null as never,
      analysis: { loadSnapshot: () => ({ books }) } as never,
    });
    s5.repropose({ libraryId: LIB, analysisId: 'arrivals:7' } as Stage4Progress, ['u-new']);
    expect(db.prepare('SELECT calibre_uuid u, tag FROM calibre_marks').all()).toEqual([
      { u: 'u-new', tag: 'metadata-processed' },
    ]);
  });
});
