/**
 * The stall alert of long-running jobs (run-stall-alert.md): the progress registry, every
 * source on a sample row, the alert (once per stall, a digest line when it moves again, a
 * recorded wait left alone, a restart's gap not counted), and the rule that a new arrivals step
 * line is only ever set with a count (step-line.ts).
 *
 * Run 34 of 2026-12-01 sat over an hour in compare's "Reading the library's picture books stage 3
 * has not read yet" with a count that never moved: reproduced below.
 */
import type Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { initDatabase } from '../src/db/database';
import { DEFAULT_NOTIFICATIONS_CONFIG } from '../src/notifications/config';
import { NotificationService } from '../src/notifications/service';
import { NotificationWatcher } from '../src/notifications/watcher';
import { genericCount, genericMarks } from '../src/progress/generic';
import {
  fingerprint,
  listProgress,
  progressSources,
  resolveNeeds,
  stalled,
  trackMoves,
} from '../src/progress/registry';
import { lineWait } from '../src/progress/sources/common';
import '../src/progress/sources';
import type { ProgressEntry, ProgressEnv } from '../src/progress/types';
import { fakeDiscord, type FakeDiscord } from './helpers/notify-fakes';
import { testConfig } from './helpers/test-app';

const MIN = 60_000;
const SRC = path.join(__dirname, '..', 'src');

function entry(over: Partial<ProgressEntry> = {}): ProgressEntry {
  return {
    key: 'k',
    title: 'Job',
    link: '/cleanup',
    step: 'read',
    part: null,
    done: 1,
    total: 10,
    wait: null,
    ...over,
  };
}

// ---- the registry ----

describe('the progress registry', () => {
  it('remembers when each entry last moved: a change of count, step, part or wait is a move', () => {
    const t0 = 1_000_000;
    let r = trackMoves(undefined, [entry()], t0, 2 * MIN);
    expect(r.tracked[0].movedAt).toBe(t0);
    // Same fingerprint 30 s later: not moved.
    r = trackMoves(r.marks, [entry()], t0 + 30_000, 2 * MIN);
    expect(r.tracked[0].movedAt).toBe(t0);
    // The count moved.
    r = trackMoves(r.marks, [entry({ done: 2 })], t0 + 60_000, 2 * MIN);
    expect(r.tracked[0].movedAt).toBe(t0 + 60_000);
    // A recorded wait begins: moved (the wait's start).
    r = trackMoves(
      r.marks,
      [entry({ done: 2, wait: { reason: 'batch', text: 'x' } })],
      t0 + 90_000,
      2 * MIN,
    );
    expect(r.tracked[0].movedAt).toBe(t0 + 90_000);
    // A gone entry is forgotten.
    r = trackMoves(r.marks, [], t0 + 120_000, 2 * MIN);
    expect(r.marks.items).toEqual({});
  });

  it('does not count a gap between rounds (the server down) as time without moving', () => {
    const t0 = 5_000_000;
    let r = trackMoves(undefined, [entry()], t0, 2 * MIN);
    r = trackMoves(r.marks, [entry()], t0 + 30_000, 2 * MIN);
    // 40 minutes with no round: the entry's time moves on with it.
    r = trackMoves(r.marks, [entry()], t0 + 30_000 + 40 * MIN, 2 * MIN);
    expect(r.tracked[0].movedAt).toBe(t0 + 40 * MIN);
    expect(stalled(r.tracked, t0 + 30_000 + 40 * MIN, 15 * MIN)).toEqual([]);
  });

  it('a recorded wait is never stalled; an entry with none is, after the set time', () => {
    const t0 = 0;
    const tracked = [
      { entry: entry({ key: 'a' }), movedAt: t0 },
      { entry: entry({ key: 'b', wait: { reason: 'disk_lock', text: 'x' } }), movedAt: t0 },
    ];
    expect(stalled(tracked, t0 + 14 * MIN, 15 * MIN)).toEqual([]);
    expect(stalled(tracked, t0 + 15 * MIN, 15 * MIN).map((t) => t.entry.key)).toEqual(['a']);
  });

  it('a step waits on what has its own entry (one alert per cause), and stalls when that is free', () => {
    const env: ProgressEnv = {
      cleanupDb: null,
      mainDb: null,
      now: 0,
      helpers: () => ({ applyOnline: false, fetchOnline: true }),
      diskBusy: () => 'a parity check is running (12 %)',
    };
    const pass = entry({ key: 'pass:x', needs: ['fetch'] });
    const fetch = entry({ key: 'fetch:bookmeter', done: 5, total: 25 });
    expect(resolveNeeds([pass, fetch], env)[0].wait).toEqual({
      reason: 'fetch',
      text: '20 online lookups queued',
    });
    // No lookups left: the pass's own step doesn't move.
    expect(resolveNeeds([pass], env)[0].wait).toBeNull();
    expect(resolveNeeds([entry({ needs: ['apply'] })], env)[0].wait?.reason).toBe('helper');
    expect(resolveNeeds([entry({ needs: ['disk'] })], env)[0].wait?.reason).toBe('disk');
    const batch = entry({ key: 'batch:b1', title: 'Calibre batch of stage 4' });
    expect(resolveNeeds([entry({ needs: ['batch'] }), batch], env)[0].wait).toEqual({
      reason: 'batch',
      text: 'Calibre batch of stage 4 is being written',
    });
    // The job's own wait comes first.
    const own = entry({ needs: ['fetch'], wait: { reason: 'user', text: 'spot check' } });
    expect(resolveNeeds([own, fetch], env)[0].wait?.reason).toBe('user');
  });

  it('reads any stage or pass progress: its step count, and counts and cursors only as moves', () => {
    expect(genericCount({ phase: 'text', textDone: 3, textTotal: 9 })).toEqual({
      done: 3,
      total: 9,
    });
    expect(genericCount({ phase: 'ask', ask: { asked: 5, answered: 4, total: 12 } })).toEqual({
      done: 4,
      total: 12,
    });
    expect(genericCount({ phase: 'lookup', counts: { lookup: { done: 1, total: 2 } } })).toEqual({
      done: 1,
      total: 2,
    });
    expect(genericCount({ phase: 'group' })).toBeNull();
    const marks = genericMarks({
      phase: 'text',
      textCursor: 40,
      textReadMs: 99,
      textErrors: 7,
      phaseStartedAt: 5,
      times: { text: 3 },
      repick: { phase: 'books', cursor: 'abc' },
    });
    expect(marks).toEqual([
      'phase=text',
      'repick.cursor=abc',
      'repick.phase=books',
      'textCursor=40',
    ]);
  });

  it('tells a card line that names a wait from a line of work', () => {
    expect(lineWait('Analysing')).toBeNull();
    expect(lineWait('Looking up')).toBeNull();
    expect(lineWait('Asking the models')).toBeNull();
    expect(lineWait("Waiting for stage 1's analysis to finish")?.reason).toBe('other_run');
    expect(lineWait('Waiting for the disk: audio3 is reading')?.reason).toBe('disk_lock');
    expect(lineWait('A batch is being applied')?.reason).toBe('batch');
    expect(lineWait('Preview: nothing is changed in Calibre')?.reason).toBe('user');
    // The labels-only write (2026-12-24): what Preview still writes, then the wait itself.
    const labels = 'Preview: only the label of 69 picture books checked page by page is written. ';
    expect(lineWait(`${labels}A batch is being applied`)?.reason).toBe('batch');
    expect(
      lineWait(`${labels}Waiting for the safety checks: Apply sidecar is running`)?.reason,
    ).toBe('helper');
    expect(lineWait(`${labels}No labeled books for the gate: nothing is written`)?.reason).toBe(
      'gate',
    );
    expect(lineWait("Waiting for the reader's index of the library")?.reason).toBe('index');
    expect(lineWait('Every field left to apply is paused')?.reason).toBe('gate');
    expect(lineWait('The fetch container is not running (or has no token yet)')?.reason).toBe(
      'helper',
    );
  });

  it('every cleanup.db table that saves progress has a source', () => {
    const cdb = initCleanupDatabase(testConfig().dbDir);
    if (!cdb.ok) throw new Error('no cleanup.db');
    try {
      const tables = (
        cdb.db
          .prepare(
            `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%progress_json%'`,
          )
          .all() as { name: string }[]
      ).map((t) => t.name);
      const covered = new Set(progressSources().flatMap((s) => s.tables ?? []));
      expect(tables.filter((t) => !covered.has(t))).toEqual([]);
    } finally {
      cdb.db.close();
    }
  });
});

// ---- every source on sample rows ----

describe('the progress sources', () => {
  const dbs: Database.Database[] = [];
  afterEach(() => {
    while (dbs.length) dbs.pop()!.close();
  });
  function cleanupDb(): Database.Database {
    const c = initCleanupDatabase(testConfig().dbDir);
    if (!c.ok) throw new Error('no cleanup.db');
    dbs.push(c.db);
    return c.db;
  }
  const env = (db: Database.Database, over: Partial<ProgressEnv> = {}): ProgressEnv => ({
    cleanupDb: db,
    mainDb: null,
    now: Date.UTC(2026, 11, 1, 12),
    ...over,
  });

  it('a Calibre stage under way, its stage-4 AI check, and its card line', () => {
    const db = cleanupDb();
    const set = db.prepare(
      `INSERT INTO stages (stage, library_id, mode, state, progress_json, updated_at)
       VALUES (?, 'lib', 'analyse', 'idle', ?, 0)
       ON CONFLICT(stage, library_id) DO UPDATE SET mode = excluded.mode, progress_json = excluded.progress_json`,
    );
    set.run(
      3,
      JSON.stringify({ phase: 'compare', compareDone: 40, compareTotal: 90, finishedAt: null }),
    );
    set.run(
      4,
      JSON.stringify({
        analysisId: 'a4',
        phase: 'done',
        finishedAt: 5,
        ai: {
          analysisId: 'a4',
          phase: 'models',
          finishedAt: null,
          ai: { queued: 0, sent: 80, answered: 20 },
        },
      }),
    );
    set.run(5, JSON.stringify({ phase: 'done', finishedAt: 9 }));
    const lines: Record<number, string> = { 3: 'Analysing' };
    const got = listProgress(env(db, { stageLine: (_k, _l, s) => lines[s] ?? null })).filter((e) =>
      e.key.startsWith('calibre-stage:'),
    );
    expect(got.map((e) => [e.key, e.step, e.done, e.total, e.wait?.reason ?? null])).toEqual([
      ['calibre-stage:lib:3', 'compare', 40, 90, null],
      // Every question out at a provider's batch: a wait.
      ['calibre-stage:lib:4', 'AI check: models', null, null, 'ai'],
    ]);
    lines[3] = "Waiting for stage 1's or stage 2's analysis to finish";
    const again = listProgress(env(db, { stageLine: (_k, _l, s) => lines[s] ?? null }));
    expect(again.find((e) => e.key === 'calibre-stage:lib:3')?.wait?.reason).toBe('other_run');
  });

  it('a pass: its step, the spot check and a Preview write are the user’s, lookups wait on the queue', () => {
    const db = cleanupDb();
    const put = (phase: string, mode = 'analyse') =>
      db
        .prepare(
          `INSERT INTO series_links_state (library_id, mode, progress_json, updated_at) VALUES ('lib', ?, ?, 0)
           ON CONFLICT(library_id) DO UPDATE SET mode = excluded.mode, progress_json = excluded.progress_json`,
        )
        .run(
          mode,
          JSON.stringify({
            run: 1,
            phase,
            startedAt: 1,
            finishedAt: null,
            ask: { asked: 9, answered: 3, total: 9 },
          }),
        );
    put('ask');
    const sl = () => listProgress(env(db)).find((e) => e.key === 'pass:series_links_state:lib')!;
    expect([sl().step, sl().done, sl().total, sl().wait]).toEqual(['ask', 3, 9, null]);
    // A lookup queued at its site: the pass waits on the queue (whose own entry watches it).
    db.prepare(
      `INSERT INTO fetch_request_counts (site, state, n) VALUES ('bookmeter', 'queued', 6)`,
    ).run();
    expect(sl().wait?.reason).toBe('fetch');
    put('spot');
    expect(sl().wait?.reason).toBe('user');
    put('write', 'analyse');
    expect(sl().wait?.reason).toBe('user');
    put('done');
    expect(listProgress(env(db)).some((e) => e.key.startsWith('pass:'))).toBe(false);
  });

  it('the fetch queue per site: answered of all, a back-off or a later due time is a wait', () => {
    const db = cleanupDb();
    const now = Date.UTC(2026, 11, 1, 12);
    const add = db.prepare(
      `INSERT INTO fetch_requests (site, key, url, state, next_at, created_at, updated_at)
       VALUES ('amazon-dp', ?, 'u', 'queued', ?, 0, 0)`,
    );
    for (let i = 0; i < 4; i++) add.run(`k${i}`, now - 1000);
    // The queued count comes from the requests' triggers; the answered ones as counted.
    db.prepare(
      `INSERT OR REPLACE INTO fetch_request_counts (site, state, n) VALUES ('amazon-dp', 'done', 10)`,
    ).run();
    const f = () => listProgress(env(db)).find((e) => e.key === 'fetch:amazon-dp')!;
    expect([f().done, f().total, f().wait]).toEqual([10, 14, null]);
    db.prepare(
      `INSERT INTO fetch_sites (site, backoff_until, backoff_reason, updated_at) VALUES ('amazon', ?, '503', 0)`,
    ).run(now + MIN);
    expect(f().wait).toEqual({ reason: 'fetch', text: 'amazon backs off (503)' });
    db.prepare(`DELETE FROM fetch_sites`).run();
    db.prepare(`UPDATE fetch_requests SET next_at = ?`).run(now + 30 * MIN);
    expect(f().wait?.reason).toBe('fetch');
  });

  it('an open Calibre batch: items written of all, waiting on the apply helper', () => {
    const db = cleanupDb();
    db.prepare(
      `INSERT INTO batches (id, stage, library_id, kind, state, item_count, created_at, updated_at)
       VALUES ('b1', 4, 'lib', 'apply', 'claimed', 10, 0, 0)`,
    ).run();
    db.prepare(`DELETE FROM batch_item_counts`).run();
    db.prepare(
      `INSERT INTO batch_item_counts (batch_id, state, n) VALUES ('b1', 'pending', 7), ('b1', 'removed', 3)`,
    ).run();
    const b = listProgress(
      env(db, { helpers: () => ({ applyOnline: false, fetchOnline: null }) }),
    ).find((e) => e.key === 'batch:b1')!;
    expect([b.step, b.done, b.total, b.wait?.reason]).toEqual(['writing', 3, 10, 'helper']);
  });

  it('audiobook stages, a daily run (waiting on stages 1-5 run again), the switch', () => {
    const db = cleanupDb();
    db.prepare(`UPDATE audio_stages SET mode = 'analyse', progress_json = ? WHERE stage = 3`).run(
      JSON.stringify({ phase: 'verify', verifyDone: 2, verifyTotal: 8, finishedAt: null }),
    );
    db.prepare(
      `INSERT INTO audio_arrival_runs (trigger, mode, state, phase, started_at, progress_json)
       VALUES ('schedule', 'on', 'running', 'stages', 0, ?)`,
    ).run(JSON.stringify({ phase: 'stages', waiting: null }));
    db.prepare(`UPDATE audio_switch SET state = 'running', progress_json = ? WHERE id = 1`).run(
      JSON.stringify({ phase: 'renames', done: 1, total: 3 }),
    );
    const all = listProgress(env(db, { stageLine: () => 'Analysing' }));
    const s3 = all.find((e) => e.key === 'audio-stage:japanese:3')!;
    expect([s3.step, s3.done, s3.total, s3.wait]).toEqual(['verify', 2, 8, null]);
    expect(all.find((e) => e.key.startsWith('audio-run:'))?.wait?.reason).toBe('other_run');
    const sw = all.find((e) => e.key === 'audio_switch:japanese')!;
    expect([sw.done, sw.total]).toEqual([1, 3]);
  });

  it('a new arrivals run: its phase, compare part, count and recorded wait', () => {
    const db = cleanupDb();
    const id = db
      .prepare(
        `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, started_at, progress_json, library_id)
         VALUES ('schedule', 'on', 'running', 'compare', 0, ?, 'lib')`,
      )
      .run(
        JSON.stringify({
          phase: 'compare',
          counts: { compare: { done: 120, total: 3400 } },
          cmp: { stage: 'pictures', cursor: 0 },
          waiting: 'Reading',
          wait: null,
        }),
      ).lastInsertRowid;
    const r = () => listProgress(env(db)).find((e) => e.key === `arrivals:lib:${id}`)!;
    expect([r().step, r().part, r().done, r().total, r().wait]).toEqual([
      'compare: Reading',
      'pictures',
      120,
      3400,
      null,
    ]);
    db.prepare(
      `UPDATE calibre_arrival_runs SET progress_json = json_set(progress_json, '$.wait', json('{"reason":"batch","since":1}'), '$.waiting', 'A batch is being applied')`,
    ).run();
    expect(r().wait).toEqual({ reason: 'batch', text: 'A batch is being applied' });
  });
});

// ---- the alert ----

describe('the stall alert', () => {
  interface Env {
    db: Database.Database;
    cdb: Database.Database;
    clock: { t: number };
    svc: NotificationService;
    discord: FakeDiscord;
    round(): Promise<void>;
  }
  const envs: Env[] = [];
  afterEach(async () => {
    while (envs.length) {
      const e = envs.pop()!;
      await e.svc.stop();
      await e.discord.close();
      e.cdb.close();
      e.db.close();
    }
  });

  async function makeEnv(dir = testConfig().dbDir, clock = { t: Date.UTC(2026, 11, 1, 20, 0) }) {
    const database = initDatabase(dir, testConfig().dataRoot);
    if (!database.ok) throw new Error('no database');
    const cleanup = initCleanupDatabase(dir);
    if (!cleanup.ok) throw new Error('no cleanup.db');
    const discord = await fakeDiscord();
    const svc = new NotificationService({
      db: database.db,
      dbDir: dir,
      config: { ...DEFAULT_NOTIFICATIONS_CONFIG, allowAnyWebhook: true, retryMinutes: [0, 0] },
      now: () => clock.t,
      log: () => undefined,
      logError: () => undefined,
    });
    svc.attachWatcher(
      new NotificationWatcher(svc, {
        db: database.db,
        cleanupDb: cleanup.db,
        procDir: path.join(dir, 'no-proc'),
        now: () => clock.t,
        logError: (m, err) => {
          throw new Error(`${m} ${String(err)}`);
        },
      }),
    );
    svc.updateSettings({ digest: { time: '08:00', timeZone: 'UTC' } });
    database.db
      .prepare(
        `INSERT OR IGNORE INTO libraries (id, folder, name, discovered_at, updated_at)
         VALUES ('jl', 'japanese-library', 'japanese-library', 0, 0)`,
      )
      .run();
    const e: Env = {
      db: database.db,
      cdb: cleanup.db,
      clock,
      svc,
      discord,
      round: async () => {
        await svc.tick();
        await svc.sendDue();
      },
    };
    svc.putSecret('discordWebhookUrl', discord.url);
    envs.push(e);
    return e;
  }

  /** The clock moved on by `minutes`, with a round each minute (the watcher runs every 30 s). */
  async function advance(e: Env, minutes: number): Promise<void> {
    for (let i = 0; i < minutes; i++) {
      e.clock.t += MIN;
      await e.round();
    }
  }

  /** Run 34 as it was: compare's library-pictures read, a count that never moves. */
  function run34(e: Env, done = 120, extra: Record<string, unknown> = {}): number {
    const p = {
      phase: 'compare',
      counts: { compare: { done, total: 3400 } },
      cmp: { stage: 'pictures', cursor: 0, startedAt: 0, startDone: 0, picLibTotal: 3400 },
      waiting: `Reading the library's picture books stage 3 has not read yet (${done} of 3,400)`,
      wait: null,
      ...extra,
    };
    const row = e.cdb.prepare('SELECT id FROM calibre_arrival_runs WHERE id = 34').get();
    if (row)
      e.cdb
        .prepare('UPDATE calibre_arrival_runs SET progress_json = ? WHERE id = 34')
        .run(JSON.stringify(p));
    else
      e.cdb
        .prepare(
          `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library_id)
           VALUES (34, 'schedule', 'on', 'running', 'compare', ?, ?, 'jl')`,
        )
        .run(e.clock.t, JSON.stringify(p));
    return 34;
  }

  it('run 34: alerts once after the set minutes, never again while stuck, and says when it moves again', async () => {
    const e = await makeEnv();
    run34(e);
    await e.round();
    await advance(e, 14);
    expect(e.discord.messages).toEqual([]);
    await advance(e, 1);
    expect(e.discord.messages).toEqual([
      '**New arrivals run 34 (japanese-library) has not moved for 15 min**\n' +
        "At: compare: Reading the library's picture books stage 3 has not read yet (120 of 3,400) › pictures, 120 of 3,400 (last moved 20:00)\n" +
        '-# [Open](http://192.168.1.5:3080/cleanup?library=jl)',
    ]);
    // Still stuck for another hour: no second message.
    for (let i = 0; i < 6; i++) {
      await advance(e, 10);
    }
    expect(e.discord.messages).toHaveLength(1);
    expect(e.svc.diagnostics().openProblems.map((p) => p.event)).toEqual(['run_stalled']);
    // It moves: no message now, one line in the digest.
    run34(e, 121);
    await e.round();
    expect(e.discord.messages).toHaveLength(1);
    expect(e.svc.diagnostics().openProblems).toEqual([]);
    e.svc.sendDigest();
    await e.svc.sendDue();
    expect(e.discord.messages[1]).toBe(
      '### ッツ Reader: daily summary\n' +
        '- New arrivals run 34 (japanese-library) moved again after 1 h without moving · [Open](http://192.168.1.5:3080/cleanup?library=jl)',
    );
  });

  it('a second stall of the same run alerts again; a stall that moved before the set time never did', async () => {
    const e = await makeEnv();
    run34(e, 1);
    await e.round();
    await advance(e, 10);
    run34(e, 2);
    await e.round();
    await advance(e, 10);
    expect(e.discord.messages).toEqual([]);
    await advance(e, 6);
    expect(e.discord.messages).toHaveLength(1);
    run34(e, 3);
    await e.round();
    await advance(e, 16);
    expect(e.discord.messages).toHaveLength(2);
  });

  it('a wait the run records is never a stall; a waiting line with no reason is', async () => {
    const e = await makeEnv();
    run34(e, 5, {
      waiting: 'Waiting for japanese-library stage 3 (applying a batch)',
      wait: { reason: 'library_busy', since: e.clock.t },
    });
    await e.round();
    await advance(e, 3 * 60);
    expect(e.discord.messages).toEqual([]);
    // The same line without its recorded reason.
    run34(e, 5, { waiting: 'Waiting for something', wait: null });
    await e.round();
    await advance(e, 15);
    expect(e.discord.messages).toHaveLength(1);
  });

  it('the set minutes are the user’s; the event’s switch and its section are respected', async () => {
    const e = await makeEnv();
    e.svc.updateSettings({ waits: { runStalledMinutes: 30 } });
    run34(e);
    await e.round();
    await advance(e, 20);
    expect(e.discord.messages).toEqual([]);
    await advance(e, 10);
    expect(e.discord.messages).toHaveLength(1);

    const off = await makeEnv();
    off.svc.updateSettings({ events: { run_stalled: { discord: false, email: false } } });
    run34(off);
    await off.round();
    await advance(off, 60);
    expect(off.discord.messages).toEqual([]);
  });

  it('a restart keeps the time it last moved, and does not count the time the server was down', async () => {
    const dir = testConfig().dbDir;
    const clock = { t: Date.UTC(2026, 11, 1, 20, 0) };
    const a = await makeEnv(dir, clock);
    run34(a);
    await a.round();
    await advance(a, 10);
    await a.svc.stop();
    // Down for an hour, back: 10 min of the stall counted so far, 5 more make 15.
    clock.t += 60 * MIN;
    const b = await makeEnv(dir, clock);
    envs.splice(envs.indexOf(a), 1);
    await a.discord.close();
    a.cdb.close();
    a.db.close();
    await b.round();
    expect(b.discord.messages).toEqual([]);
    await advance(b, 5);
    expect(b.discord.messages).toHaveLength(1);
    expect(b.discord.messages[0]).toMatch(/has not moved for 15 min/);
  });
});

// ---- every step has a count ----

describe('new arrivals: every step line has a count', () => {
  it('no code of the arrivals writes the step line except through step-line.ts', () => {
    const dir = path.join(SRC, 'cleanup', 'arrivals');
    const offenders: string[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.ts') || f === 'step-line.ts') continue;
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      text.split(/\r?\n/).forEach((line, i) => {
        if (/\.waiting\s*=(?!=)/.test(line) && !/^\s*(\/\/|\*)/.test(line))
          offenders.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('showStep with no count on the bar is reported; waitFor keeps its reason and start', async () => {
    const { onStepWithoutCount, showStep, waitFor } = await import(
      '../src/cleanup/arrivals/step-line'
    );
    const seen: string[] = [];
    onStepWithoutCount((phase, text) => seen.push(`${phase}: ${text}`));
    try {
      const p = { phase: 'compare', counts: {}, waiting: null as string | null, wait: null };
      showStep(p, 'Finding the library books with the same text');
      expect(seen).toEqual(['compare: Finding the library books with the same text']);
      (p.counts as Record<string, { done: number; total: number }>).compare = { done: 0, total: 5 };
      showStep(p, 'Finding the library books with the same text');
      expect(seen).toHaveLength(1);
      waitFor(p, 'batch', 'A batch is being applied');
      const since = p.wait!.since;
      waitFor(p, 'batch', 'A batch is being applied');
      expect(p.wait).toEqual({ reason: 'batch', since });
      showStep(p, 'x');
      expect(p.wait).toBeNull();
    } finally {
      onStepWithoutCount(null);
    }
  });

  it('the fingerprint holds every value the alert compares', () => {
    expect(fingerprint(entry())).not.toBe(fingerprint(entry({ part: 'pictures' })));
    expect(fingerprint(entry())).not.toBe(fingerprint(entry({ marks: [1] })));
    expect(fingerprint(entry())).not.toBe(fingerprint(entry({ bytes: 5 })));
  });
});
