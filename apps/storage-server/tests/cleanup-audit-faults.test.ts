/**
 * The cleanup pages' audit (2026-12-25): the server-side faults it found, each with the case
 * that showed it.
 *  - Audiobooks, "To look at": a choice that settles an item ("Keep the library's copy",
 *    "Dismiss") takes it off the list and out of the count; before, the choice was stored and
 *    read by nothing, so the count could never reach 0.
 *  - The batches list: a library's own batches, a page at a time with the total; before, the
 *    newest 100 of every library together, so an older batch could not be opened or undone.
 */
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import express from 'express';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AI_SETTINGS } from '../src/ai/settings';
import { errorHandler } from '../src/api/errors';
import {
  AudioStage7,
  OPEN_REVIEW,
  SETTLED_REVIEW,
  SETTLING_CHOICES,
} from '../src/cleanup/audio/stage7-arrivals';
import { AudioCleanupService } from '../src/cleanup/audio/audio-cleanup-service';
import { getAudioStage, pauseAudioStage } from '../src/cleanup/audio/audio-stages';
import { JAPANESE_AUDIO } from '../src/cleanup/audio/library';
import { AudioStage6 } from '../src/cleanup/audio/stage6-build';
import { BookArrivals } from '../src/cleanup/arrivals/run';
import { BatchService } from '../src/cleanup/batches';
import { CleanupService as CleanupServiceClass } from '../src/cleanup/cleanup-service';
import { FORMATS_STAGE, MOVE_STAGE } from '../src/cleanup/field-stages';
import { FormatsPass } from '../src/cleanup/formats/pass';
import { LangMovePass } from '../src/cleanup/move/lang-pass';
import { MovePass } from '../src/cleanup/move/pass';
import { BookmeterMore } from '../src/cleanup/stage4/bookmeter-more';
import { getStage, pauseStage } from '../src/cleanup/stages';
import { TagLooks } from '../src/cleanup/stage5/tag-looks';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import type { CleanupService } from '../src/cleanup/cleanup-service';
import { DiskLock } from '../src/cleanup/disk-lock';
import { createCleanupRouter } from '../src/cleanup/routes';
import { makeTempDir } from './helpers/spawn-server';

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

function freshDb(): Database.Database {
  const s = initCleanupDatabase(makeTempDir('audit-faults'));
  if (!s.ok) throw new Error(s.error);
  closers.push(() => s.db.close());
  return s.db;
}

// ---------------------------------------------------------------------------------------------
describe('audiobooks, "To look at": a settling choice takes the item off the list', () => {
  function setup() {
    const db = freshDb();
    const dir = makeTempDir('audit-faults-disk');
    const stage7 = new AudioStage7({
      db,
      aiSettings: () => structuredClone(DEFAULT_AI_SETTINGS),
      roots: { torrents: dir, library: dir, media: dir },
      lock: new DiskLock(5),
      reanalyse: () => undefined,
      abs: () => null,
      timeZone: 'UTC',
    });
    // The four items open on the live page on 2026-12-25 (two archives since run 1, two better
    // copies since run 58), and one item of each other kind.
    const put = db.prepare(
      `INSERT INTO audio_arrival_reviews (library, review_key, kind, title, detail_json, first_run_id, last_run_id)
       VALUES ('japanese', ?, ?, ?, '{}', ?, ?)`,
    );
    const ids: Record<string, number> = {};
    for (const [key, kind, first, last] of [
      ['archive:1', 'archive', 1, 18],
      ['archive:2', 'archive', 1, 18],
      ['better:a', 'better_copy', 58, 62],
      ['better:b', 'better_copy', 58, 62],
      ['held:h', 'held', 60, 62],
      ['abs:f', 'abs_missing', 61, 62],
    ] as const)
      ids[key] = Number(put.run(key, kind, key, first, last).lastInsertRowid);
    const open = () => stage7.status().openReviews as Record<string, number>;
    const listed = (which: string) =>
      (stage7.list(which).items as unknown as { id: number }[]).map((r) => r.id).sort();
    return { db, stage7, ids, open, listed };
  }

  it('"Keep the library\'s copy" and "Dismiss" settle an item; the count can reach 0', () => {
    const t = setup();
    expect(t.open()).toEqual({ archive: 2, better_copy: 2, held: 1, abs_missing: 1 });
    expect(t.stage7.list('review').total).toBe(6);

    t.stage7.decide(t.ids['archive:1'], 'dismiss');
    t.stage7.decide(t.ids['archive:2'], 'dismiss');
    t.stage7.decide(t.ids['better:a'], 'keep_current');
    t.stage7.decide(t.ids['better:b'], 'keep_current');
    t.stage7.decide(t.ids['abs:f'], 'dismiss');
    expect(t.open()).toEqual({ held: 1 });
    expect(t.listed('review')).toEqual([t.ids['held:h']]);
    expect(t.stage7.list('review:archive').total).toBe(0);
    expect(t.stage7.status().settledReviews).toBe(5);

    // The settled items are still there to look up, and "clear" opens one again.
    expect(t.listed('reviewed')).toEqual(
      [
        t.ids['archive:1'],
        t.ids['archive:2'],
        t.ids['better:a'],
        t.ids['better:b'],
        t.ids['abs:f'],
      ].sort(),
    );
    expect(t.stage7.list('reviewed:archive').total).toBe(2);
    t.stage7.decide(t.ids['archive:2'], 'clear');
    expect(t.open()).toEqual({ archive: 1, held: 1 });
    expect(t.listed('reviewed')).not.toContain(t.ids['archive:2']);
  });

  it('a choice that waits for a run keeps its item open: "Add it anyway", "Use the new copy"', () => {
    const t = setup();
    t.stage7.decide(t.ids['held:h'], 'add_anyway');
    t.stage7.decide(t.ids['better:a'], 'use_new');
    expect(t.open()).toEqual({ archive: 2, better_copy: 2, held: 1, abs_missing: 1 });
    expect(t.stage7.status().settledReviews).toBe(0);
    expect(SETTLING_CHOICES).toEqual(['keep_current', 'dismiss']);
  });

  it('a later run that lists a dismissed archive again does not open it again', () => {
    const t = setup();
    t.stage7.decide(t.ids['archive:1'], 'dismiss');
    // The run's own statement for an archive it finds again (stage7-arrivals.ts, review()).
    t.db
      .prepare(
        `INSERT INTO audio_arrival_reviews (library, review_key, kind, unit_key, title, detail_json, first_run_id, last_run_id)
         VALUES ('japanese', 'archive:1', 'archive', NULL, 't', '{}', 63, 63)
         ON CONFLICT(review_key) DO UPDATE SET title = excluded.title, detail_json = excluded.detail_json,
           last_run_id = excluded.last_run_id, unit_key = excluded.unit_key, resolved_at = NULL`,
      )
      .run();
    expect(t.open().archive).toBe(1);
    expect(t.listed('reviewed')).toEqual([t.ids['archive:1']]);
  });

  it('the other library is not counted, and the polled count uses an index', () => {
    const t = setup();
    t.db
      .prepare(
        `INSERT INTO audio_arrival_reviews (library, review_key, kind, title, detail_json, first_run_id, last_run_id)
         VALUES ('english', 'archive:en', 'archive', 't', '{}', 1, 1)`,
      )
      .run();
    expect(t.open().archive).toBe(2);
    for (const where of [OPEN_REVIEW, SETTLED_REVIEW]) {
      const plan = (
        t.db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT kind, COUNT(*) AS n FROM audio_arrival_reviews WHERE library = ? AND ${where} GROUP BY kind`,
          )
          .all('japanese') as { detail: string }[]
      )
        .map((r) => r.detail)
        .join(' | ');
      expect(plan, where).not.toMatch(/SCAN audio_arrival/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe("the batches list: a library's own batches, a page at a time", () => {
  function setup() {
    const db = freshDb();
    const put = db.prepare(
      `INSERT INTO batches (id, stage, library_id, kind, state, item_count, created_at, updated_at, target_library_id, move_kind)
       VALUES (?, ?, ?, 'apply', 'applied', 0, ?, 0, ?, ?)`,
    );
    // 250 batches of library A (older ones first), 30 of library B, and one move from B into A.
    for (let i = 0; i < 250; i++) put.run(`a${i}`, 2, 'libA', 1000 + i, null, null);
    for (let i = 0; i < 30; i++) put.run(`b${i}`, 5, 'libB', 5000 + i, null, null);
    put.run('move1', 11, 'libB', 9000, 'libA', 'manga');
    // Only reads: the service's own methods on this database (as tests/poll-stalls9.test.ts).
    const self = { db } as unknown as BatchService;
    const batches = {
      list: (limit?: number, opts?: { libraryId?: string | null; offset?: number }) =>
        BatchService.prototype.list.call(self, limit, opts),
      count: (lib?: string | null) => BatchService.prototype.count.call(self, lib),
      itemCounts: (id: string) => BatchService.prototype.itemCounts.call(self, id),
    };
    const service = {
      batches,
      tagLooks: {
        ofBatch: (b: Parameters<TagLooks['ofBatch']>[0]) =>
          TagLooks.prototype.ofBatch.call(self as unknown as TagLooks, b),
      },
      libraryOr: (id: unknown) => {
        if (id !== 'libA' && id !== 'libB')
          throw new Error('The cleanup does not work on that library');
        return id;
      },
    } as unknown as CleanupService;
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createCleanupRouter({ service }));
    app.use(errorHandler);
    const server: Server = app.listen(0);
    closers.push(() => server.close());
    const port = (server.address() as AddressInfo).port;
    const get = async (q: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/cleanup/batches${q}`);
      return {
        status: r.status,
        body: (await r.json()) as {
          total: number;
          offset: number;
          batches: { id: string; libraryId: string; moveKind: string | null; counts: object }[];
        },
      };
    };
    return { get, batches };
  }

  it('lists only the named library (and the moves into it), newest first, with the total', async () => {
    const t = setup();
    const a = (await t.get('?library=libA')).body;
    expect(a.total).toBe(251);
    expect(a.batches).toHaveLength(100);
    expect(a.batches[0]).toMatchObject({ id: 'move1', libraryId: 'libB', moveKind: 'manga' });
    expect(a.batches[1].id).toBe('a249');
    expect(a.batches.slice(1).every((b) => b.libraryId === 'libA')).toBe(true);

    const b = (await t.get('?library=libB')).body;
    expect(b.total).toBe(31);
    expect(b.batches.map((x) => x.id)).toEqual([
      'move1',
      ...Array.from({ length: 30 }, (_, i) => `b${29 - i}`),
    ]);
    expect(b.batches[1]).toMatchObject({ moveKind: null, counts: {} });
  });

  it('every batch is reachable: the pages together are the whole list, none twice', async () => {
    const t = setup();
    const seen: string[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = (await t.get(`?library=libA&offset=${offset}`)).body;
      expect(page.offset).toBe(offset);
      seen.push(...page.batches.map((b) => b.id));
      if (page.batches.length < 100) break;
    }
    expect(seen).toHaveLength(251);
    expect(new Set(seen).size).toBe(251);
    // The oldest batch, which the old list (the newest 100 of every library) never reached.
    expect(seen[seen.length - 1]).toBe('a0');
    expect((await t.get('?library=libA&offset=200&limit=500')).body.batches).toHaveLength(51);
    expect((await t.get('?library=libA&limit=7')).body.batches).toHaveLength(7);
  });

  it('without a library: every library, as before; an unknown library is refused', async () => {
    const t = setup();
    const all = (await t.get('')).body;
    expect(all.total).toBe(281);
    expect(all.batches).toHaveLength(100);
    expect(all.batches[0].id).toBe('move1');
    expect((await t.get('?library=nope')).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
/** An object with a class's methods and only the given fields (no constructor run). */
function bare<T>(cls: { prototype: T }, fields: Record<string, unknown>): T {
  const o = Object.create(cls.prototype as object) as Record<string, unknown>;
  for (const [k, v] of Object.entries(fields))
    Object.defineProperty(o, k, { value: v, writable: true, configurable: true });
  return o as T;
}

describe("the Review list's buttons go through each card's own checks", () => {
  function setup() {
    const db = freshDb();
    const put = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, new_json,
         source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (?, 'libA', ?, ?, ?, '"x"', ?, ?, 'review', 'held', 'proposed', ?, 0, 0)`,
    );
    let n = 0;
    const add = (stage: number, field: string, source: string, analysis: string, ev: object) =>
      Number(
        put.run(stage, ++n, `u${n}`, field, source, JSON.stringify(ev), analysis).lastInsertRowid,
      );
    const book = {
      title: 't',
      authors: [],
      series: null,
      formats: ['EPUB'],
      tags: [],
      matched: [],
    };
    const ids = {
      stage2: add(2, 'title', 'file', 'a2', {}),
      move: add(MOVE_STAGE, 'book', 'move', 'move:3', { ...book, epubPath: 'a/b.epub' }),
      moveNoEpub: add(MOVE_STAGE, 'book', 'move', 'move:arrivals:9', { ...book, epubPath: null }),
      lang: add(MOVE_STAGE, 'book', 'language', 'lang-move:2', { ...book, epubPath: 'a/c.epub' }),
      langTooLong: add(MOVE_STAGE, 'book', 'language', 'lang-move:arrivals:9', {
        ...book,
        epubPath: 'a/d.epub',
        hold: 'too_long',
      }),
      langNotInReader: add(MOVE_STAGE, 'book', 'language', 'lang-move:2', {
        ...book,
        epubPath: 'a/e.epub',
        hold: 'not_in_reader',
      }),
      formats: add(FORMATS_STAGE, 'fold', 'formats', 'formats:1', { kind: 'fold', title: 't' }),
    };
    const told: string[] = [];
    const service = {
      db,
      libraryOr: () => 'libA',
      tick: async () => undefined,
      move: bare(MovePass, { db }),
      langMove: bare(LangMovePass, { db }),
      formatsOf: (lib: string) => (lib === 'libA' ? bare(FormatsPass, { db, lib: 'libA' }) : null),
      moveChanged: () => told.push('move'),
      langMoveChanged: () => told.push('lang'),
      formatsChanged: () => told.push('formats'),
    } as unknown as CleanupService;
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createCleanupRouter({ service }));
    app.use(errorHandler);
    const server: Server = app.listen(0);
    closers.push(() => server.close());
    const port = (server.address() as AddressInfo).port;
    const decide = async (id: number, decision: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/cleanup/review/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      return { status: r.status, body: (await r.json()) as { error?: { message?: string } } };
    };
    const row = (id: number) =>
      db
        .prepare(
          'SELECT class, state, decided_by, field, evidence_json FROM proposed_changes WHERE id = ?',
        )
        .get(id) as {
        class: string;
        state: string;
        decided_by: string | null;
        field: string;
        evidence_json: string;
      };
    return { ids, decide, row, told };
  }

  it('a move the card refuses is refused here too, and the row stays as it was', async () => {
    const t = setup();
    for (const id of [t.ids.moveNoEpub, t.ids.langTooLong, t.ids.langNotInReader]) {
      const r = await t.decide(id, 'apply');
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(t.row(id)).toMatchObject({ class: 'review', state: 'proposed', decided_by: null });
    }
    expect(JSON.stringify((await t.decide(t.ids.langTooLong, 'apply')).body)).toMatch(
      /name the disk refuses/,
    );
    expect(t.told).toEqual([]);
  });

  it("a move the card allows is decided by the card's code (its choice recorded, the card told)", async () => {
    const t = setup();
    expect((await t.decide(t.ids.move, 'apply')).status).toBe(200);
    expect(t.row(t.ids.move)).toMatchObject({
      class: 'auto',
      state: 'proposed',
      decided_by: 'you',
    });
    expect(JSON.parse(t.row(t.ids.move).evidence_json)).toMatchObject({ choice: 'move' });
    expect((await t.decide(t.ids.lang, 'keep')).status).toBe(200);
    expect(t.row(t.ids.lang)).toMatchObject({ class: 'review', state: 'kept', decided_by: 'you' });
    // "Keep" is never refused: a book the move would refuse stays here.
    expect((await t.decide(t.ids.moveNoEpub, 'keep')).status).toBe(200);
    expect(t.row(t.ids.moveNoEpub)).toMatchObject({ state: 'kept' });
    expect((await t.decide(t.ids.formats, 'apply')).status).toBe(200);
    expect(t.row(t.ids.formats)).toMatchObject({ class: 'auto', state: 'proposed', field: 'fold' });
    expect(JSON.parse(t.row(t.ids.formats).evidence_json)).toMatchObject({ choice: 'fold' });
    expect(t.told).toEqual(['move', 'lang', 'move', 'formats']);
  });

  it('a stage 1-5 row is decided as before; an unknown or decided row is not found', async () => {
    const t = setup();
    expect((await t.decide(t.ids.stage2, 'apply')).status).toBe(200);
    expect(t.row(t.ids.stage2)).toMatchObject({
      class: 'auto',
      state: 'proposed',
      decided_by: 'user',
    });
    expect((await t.decide(t.ids.stage2, 'keep')).status).toBe(404);
    expect((await t.decide(99999, 'apply')).status).toBe(404);
    expect((await t.decide(t.ids.move, 'maybe')).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------
describe('"Stop the run" stops the run of the library it names only', () => {
  function setup() {
    const finished: unknown[][] = [];
    const run = { id: 7, p: {} };
    const arrivals = bare(BookArrivals, {
      currentRun: () => run,
      runLibrary: () => 'libA',
      finish: (...a: unknown[]) => finished.push(a),
      // What follows the stop (the day's scheduled run counted as done) is not this test's.
      deps: { cleanup: null },
    });
    return { arrivals, finished };
  }

  it("another library's card does not stop it", () => {
    const t = setup();
    t.arrivals.stopRun('libB');
    expect(t.finished).toEqual([]);
  });

  it('its own card does', () => {
    const t = setup();
    // The stop itself is finish(); the schedule bookkeeping after it needs the settings table.
    try {
      t.arrivals.stopRun('libA');
    } catch {
      // no database in this stand-in
    }
    expect(t.finished).toEqual([[7, {}, 'stopped', 'Stopped on the page']]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('English "Decide again" lifts the pause that asks for it', () => {
  function setup() {
    const db = freshDb();
    const restarted: string[] = [];
    const service = bare(CleanupServiceClass, {
      opts: { cleanup: db },
      libraryOr: () => 'libE',
      arrivals: { currentRun: () => null },
      noRulesFor: () => null,
      tick: async () => undefined,
      lp: () => ({
        en4: { restart: () => restarted.push('en4'), progress: () => ({ phase: 'read' }) },
        en5: { restart: () => restarted.push('en5'), progress: () => ({ phase: 'marks' }) },
      }),
    });
    return { db, service, restarted };
  }

  it.each([4, 5])('stage %i: "Calibre changed" is lifted; a failed batch still waits', (stage) => {
    const t = setup();
    pauseStage(t.db, 'libE', stage, 'library_changed', 'Run the analysis again');
    t.service.reanalyse('libE', stage);
    expect(t.restarted).toEqual([`en${stage}`]);
    expect(getStage(t.db, 'libE', stage).pauseReason).toBeNull();

    pauseStage(t.db, 'libE', stage, 'batch_failed', 'Check the batch, then resume.');
    t.service.reanalyse('libE', stage);
    expect(getStage(t.db, 'libE', stage).pauseReason).toBe('batch_failed');
  });
});

// ---------------------------------------------------------------------------------------------
describe('More Bookmeter matches: a spot-check mark changes its own library only', () => {
  it('the same book id in two libraries: only the named one is marked', () => {
    const db = freshDb();
    const put = db.prepare(
      `INSERT INTO bookmeter_more_spot (library_id, calibre_uuid, position, source) VALUES (?, 'u1', 0, 'rules')`,
    );
    put.run('libA');
    put.run('libB');
    const pass = bare(BookmeterMore, {
      db,
      scoped: false,
      deps: { targetLibrary: () => 'libA' },
      state: () => ({ mode: 'analyse', progress: { phase: 'done' } }),
    });
    pass.setVerdict('u1', 'wrong');
    expect(
      db.prepare('SELECT library_id, verdict FROM bookmeter_more_spot ORDER BY library_id').all(),
    ).toEqual([
      { library_id: 'libA', verdict: 'wrong' },
      { library_id: 'libB', verdict: null },
    ]);
    expect(() => pass.setVerdict('nope', 'right')).toThrow(/Not one of the spot check/);
  });
});

// ---------------------------------------------------------------------------------------------
describe('audiobook stage 6 after the switch', () => {
  function setup(switched: boolean) {
    const db = freshDb();
    if (switched) db.prepare(`UPDATE audio_switch SET state = 'deleted' WHERE id = 1`).run();
    const phases: string[] = [];
    const stage6 = bare(AudioStage6, {
      db,
      lib: JAPANESE_AUDIO,
      row: 6,
      progress: () => ({ phase: 'done' }),
      setPhase: (_p: unknown, phase: string) => phases.push(phase),
    });
    return { db, stage6, phases };
  }

  it('"Check again" is refused: no step runs after the switch, so the phase would stay stuck', () => {
    const t = setup(true);
    expect(() => t.stage6.checkAgain()).toThrow(/The library is switched/);
    expect(t.phases).toEqual([]);
    // Before the switch it starts the walk, as before.
    const u = setup(false);
    u.stage6.checkAgain();
    expect(u.phases).toEqual(['walk_after']);
  });

  it('a pause left from before the switch is lifted; before the switch it stays', () => {
    const t = setup(true);
    pauseAudioStage(t.db, 6, 'inputs_changed', 'Stages 1-5 changed after the build started');
    expect(t.stage6.settleAfterSwitch()).toBe(true);
    expect(getAudioStage(t.db, 6).pauseReason).toBeNull();
    expect(t.stage6.settleAfterSwitch()).toBe(false);

    const u = setup(false);
    pauseAudioStage(u.db, 6, 'build_failed', 'x');
    expect(u.stage6.settleAfterSwitch()).toBe(false);
    expect(getAudioStage(u.db, 6).pauseReason).toBe('build_failed');
  });
});

// ---------------------------------------------------------------------------------------------
describe("audiobook stage 7's Resume repeats its current run's failed operations only", () => {
  it("a finished run's and the other library's failures stay recorded as failed", () => {
    const db = freshDb();
    const dir = makeTempDir('audit-faults-s7');
    const stage7 = new AudioStage7({
      db,
      aiSettings: () => structuredClone(DEFAULT_AI_SETTINGS),
      roots: { torrents: dir, library: dir, media: dir },
      lock: new DiskLock(5),
      reanalyse: () => undefined,
      abs: () => null,
      timeZone: 'UTC',
    });
    const run = db.prepare(
      `INSERT INTO audio_arrival_runs (id, library, trigger, mode, state, phase, started_at, progress_json)
       VALUES (?, ?, 'now', 'on', ?, 'build', 0, ?)`,
    );
    run.run(1, 'japanese', 'failed', '{}');
    run.run(2, 'english', 'running', '{}');
    run.run(
      3,
      'japanese',
      'running',
      JSON.stringify({ runId: 3, phase: 'build', build: { firstFailure: 'x' } }),
    );
    const op = db.prepare(
      `INSERT INTO audio_arrival_ops (id, run_id, kind, dst, state, batch_id) VALUES (?, ?, 'link', 'd', 'failed', 5)`,
    );
    op.run(10, 1);
    op.run(20, 2);
    op.run(30, 3);
    db.prepare(`UPDATE audio_stages SET progress_json = ? WHERE stage = 7`).run(
      JSON.stringify({ runNow: false, currentRun: 3, lastRun: 1 }),
    );
    pauseAudioStage(db, 7, 'build_failed', 'x');
    stage7.resume();
    expect(
      db.prepare('SELECT id, state, batch_id FROM audio_arrival_ops ORDER BY id').all(),
    ).toEqual([
      { id: 10, state: 'failed', batch_id: 5 },
      { id: 20, state: 'failed', batch_id: 5 },
      { id: 30, state: 'planned', batch_id: null },
    ]);
    expect(getAudioStage(db, 7).pauseReason).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
describe('audiobook stage 8\'s "Run now"', () => {
  function setup(refuse: string | null) {
    const db = freshDb();
    const calls: string[] = [];
    const service = bare(AudioCleanupService, {
      opts: { db },
      library: JAPANESE_AUDIO,
      log: () => undefined,
      tick: async () => undefined,
      stage7: {
        requestRun: () => {
          if (refuse) throw new Error(refuse);
          calls.push('run');
        },
      },
      stage8: { begin: () => calls.push('begin') },
    });
    return { db, service, calls };
  }

  it("a refused run leaves stage 8's pass as it was", () => {
    const t = setup('A run is going on; wait for it to finish');
    expect(() => t.service.reanalyse(8)).toThrow(/A run is going on/);
    expect(t.calls).toEqual([]);
  });

  it('a Preview pass that paused as failed runs again (before: every later run passed it by)', () => {
    const t = setup(null);
    pauseAudioStage(t.db, 8, 'failed', 'The gate did not pass');
    t.service.reanalyse(8);
    expect(t.calls).toEqual(['run', 'begin']);
    expect(getAudioStage(t.db, 8).pauseReason).toBeNull();
  });
});
