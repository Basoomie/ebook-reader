/**
 * The user's answers of 2026-12-25 to the cleanup audit's questions, the server's side:
 *  - "one shared schedule": the books' and the audiobooks' daily run share one set of times.
 *  - "ask first and say how many would be lost": what starting a card over deletes, counted.
 *  - "keep that one book and name it in the report": a daily run never pauses over a copy that
 *    changed after the run looked at it.
 */
import fs from 'fs';
import type Database from 'better-sqlite3';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nextScheduledRun } from '../src/cleanup/audio/arrivals-schedule';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { joinSchedules, type DailySchedule } from '../src/cleanup/daily-schedule';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import { START_OVER_CARDS } from '../src/cleanup/start-over';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeTempDir } from './helpers/spawn-server';
import { until } from './helpers/wait';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const bytes = (c: string, size = 4000) => Buffer.alloc(size, c);

// ---------------------------------------------------------------------------------------------
describe('one daily schedule for books and audiobooks', () => {
  const closers: (() => void)[] = [];
  afterAll(() => closers.forEach((c) => c()));
  function freshDb(stored: Record<string, unknown> = {}): Database.Database {
    const s = initCleanupDatabase(makeTempDir('one-schedule'));
    if (!s.ok) throw new Error(s.error);
    closers.push(() => s.db.close());
    for (const [k, v] of Object.entries(stored))
      s.db
        .prepare(
          `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, 1)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
        )
        .run(k, JSON.stringify(v));
    return s.db;
  }
  const books = (db: Database.Database): DailySchedule => {
    const a = getSettings(db).arrivals;
    return { time: a.time, quietStart: a.quietStart, quietEnd: a.quietEnd, timeZone: a.timeZone };
  };
  const audio = (db: Database.Database): DailySchedule => {
    const a = getSettings(db).audiobooks;
    return {
      time: a.arrivalsTime,
      quietStart: a.arrivalsQuietStart,
      quietEnd: a.arrivalsQuietEnd,
      timeZone: a.arrivalsTimeZone,
    };
  };
  const stored = (db: Database.Database, key: string) =>
    JSON.parse(
      (
        db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as {
          value_json: string;
        }
      ).value_json,
    ) as Record<string, unknown>;
  const PHX = 'America/Phoenix';
  const LA = 'America/Los_Angeles';

  it("the live values: the books' time for both, and no run in either's no-run hours", () => {
    const one = joinSchedules(
      { time: '05:00', quietStart: '23:30', quietEnd: '00:30', timeZone: PHX },
      { time: '05:00', quietStart: '23:30', quietEnd: '00:30', timeZone: LA },
    );
    expect(one).toEqual({ time: '05:00', quietStart: '23:30', quietEnd: '01:30', timeZone: PHX });
    // The same instant for both, in winter and in summer: 05:00 in Arizona.
    for (const [now, ranOn, due] of [
      ['2026-12-26T00:00:00Z', '2026-12-25', '2026-12-26T12:00:00Z'],
      ['2027-07-01T00:00:00Z', '2027-06-30', '2027-07-01T12:00:00Z'],
    ])
      expect(
        nextScheduledRun(
          Date.parse(now),
          {
            arrivalsTime: one.time,
            arrivalsQuietStart: one.quietStart,
            arrivalsQuietEnd: one.quietEnd,
          },
          ranOn,
          one.timeZone,
        ),
      ).toBe(Date.parse(due));
  });

  it('two far-apart no-run windows become one that holds both; none stays none', () => {
    const at = (quietStart: string, quietEnd: string): DailySchedule => ({
      time: '05:00',
      quietStart,
      quietEnd,
      timeZone: 'UTC',
    });
    expect(joinSchedules(at('01:00', '02:00'), at('03:00', '04:00'))).toEqual(at('01:00', '04:00'));
    expect(joinSchedules(at('02:00', '02:00'), at('03:00', '03:00'))).toEqual(at('02:00', '02:00'));
    expect(joinSchedules(at('23:00', '01:00'), at('00:30', '02:00'))).toEqual(at('23:00', '02:00'));
  });

  it('stored separately (before): read as one; the next save stores one', () => {
    const db = freshDb({
      arrivals: { time: '05:00', quietStart: '23:30', quietEnd: '00:30', timeZone: PHX },
      audiobooks: {
        arrivalsTime: '05:00',
        arrivalsQuietStart: '23:30',
        arrivalsQuietEnd: '00:30',
        arrivalsTimeZone: LA,
        arrivalsSettleMinutes: 45,
      },
    });
    const one = { time: '05:00', quietStart: '23:30', quietEnd: '01:30', timeZone: PHX };
    expect(books(db)).toEqual(one);
    expect(audio(db)).toEqual(one);
    // A save of something else leaves both rows as they are, and the answer the same.
    updateSettings(db, { pacing: { batchSize: 400 } });
    expect(books(db)).toEqual(one);
    // The narrower window chosen by hand stays: the old audiobook values are gone from the store.
    updateSettings(db, { arrivals: { quietEnd: '01:00' } });
    expect(books(db)).toEqual({ ...one, quietEnd: '01:00' });
    expect(audio(db)).toEqual({ ...one, quietEnd: '01:00' });
    expect(
      Object.keys(stored(db, 'audiobooks')).filter((k) => /arrivals(Time|Quiet)/.test(k)),
    ).toEqual([]);
    expect(getSettings(db).audiobooks.arrivalsSettleMinutes).toBe(45);
  });

  it("only the audiobooks' stored: they are the schedule; nothing stored: the defaults", () => {
    const own = freshDb({ audiobooks: { arrivalsTime: '03:15', arrivalsTimeZone: LA } });
    expect(books(own)).toMatchObject({ time: '03:15', timeZone: LA });
    expect(books(freshDb())).toEqual({
      time: '05:00',
      quietStart: '23:30',
      quietEnd: '00:30',
      timeZone: '',
    });
  });

  it("today's page sends both groups whole: a change in either place changes the one schedule", () => {
    const db = freshDb();
    const send = (change: (s: ReturnType<typeof getSettings>) => void) => {
      const s = getSettings(db);
      change(s);
      updateSettings(db, { audiobooks: s.audiobooks, arrivals: s.arrivals });
    };
    send((s) => (s.audiobooks.arrivalsTime = '06:00'));
    expect([books(db).time, audio(db).time]).toEqual(['06:00', '06:00']);
    send((s) => (s.arrivals.time = '04:00'));
    expect([books(db).time, audio(db).time]).toEqual(['04:00', '04:00']);
    send((s) => {
      s.arrivals.time = '02:30';
      s.audiobooks.arrivalsQuietEnd = '01:00';
    });
    expect(audio(db)).toMatchObject({ time: '02:30', quietEnd: '01:00' });
    expect(books(db)).toEqual(audio(db));
  });
});

// ---------------------------------------------------------------------------------------------
describe('starting over and changed copies', () => {
  let env: CleanupEnv;
  const ids: Record<string, number> = {};
  const user = () => env.userToken();

  beforeAll(async () => {
    const made = await makeCleanupEnv();
    env = made.env;
    // Six pairs of identical files.
    for (const k of ['a', 'b', 'c', 'd', 'e', 'f'])
      for (const n of [1, 2])
        ids[`${k}${n}`] = await env.lib.addBook({ title: k, authors: ['x'], epub: bytes(k) });
    await made.setup();
    await env.index();
    // What the audit found on the live server: a run removes far fewer than a full batch.
    updateSettings(env.cleanupDb, { pacing: { maxBatchPercent: 10 } });
  });
  afterAll(() => env.close());

  it('every card: the counts are what its start-over deletes', async () => {
    const db = env.cleanupDb;
    const lib = env.libraryId();
    const insertInto = (table: string, given: Record<string, unknown>) => {
      const cols = db.prepare(`SELECT * FROM pragma_table_info('${table}')`).all() as {
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
      }[];
      const row = Object.fromEntries(
        cols
          .filter((c) => c.name in given || (c.notnull && c.dflt_value === null))
          .map((c) => [
            c.name,
            c.name in given ? given[c.name] : /INT|REAL/.test(c.type) ? 1 : '1',
          ]),
      );
      const keys = Object.keys(row);
      db.prepare(
        `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      ).run(...Object.values(row));
    };
    const propose = (stage: number, field: string, analysis: string, more = {}) =>
      insertInto('proposed_changes', {
        stage,
        library_id: lib,
        calibre_id: 1,
        calibre_uuid: 'u',
        field,
        old_json: 'null',
        new_json: 'null',
        source: analysis.split(':')[0],
        evidence_json: '{}',
        class: 'auto',
        state: 'proposed',
        analysis_id: analysis,
        ...more,
      });
    // Seeded rows only: each spot table has its own allowed words.
    db.pragma('ignore_check_constraints = ON');
    const mv = env.service.move.state().progress;
    for (const [name, card] of Object.entries(START_OVER_CARDS)) {
      if (name === 'move' && !mv.libraryId) continue; // Its card has looked at no library yet.
      const parts = env.service.lp(lib);
      const run =
        name === 'series-pairs'
          ? parts.seriesPairs!.state().progress.run
          : name === 'lang-move'
            ? env.service.langMove.state().progress.run
            : mv.run;
      const analysis = card.run ? card.run(run) : `${card.prefix ?? 'formats:'}7`;
      const field = card.field ?? (name === 'series-pairs' ? 'series' : 'book');
      if (card.spot)
        for (const [i, verdict] of ['right', 'right', 'wrong', null].entries())
          insertInto(card.spot, {
            library_id: lib,
            calibre_uuid: `s${i}`,
            position: i,
            verdict,
            source: 'rules',
            part: 'stores',
            site: 'amazon',
          });
      propose(card.stage, field, analysis);
      propose(card.stage, field, analysis, { decided_by: 'you' });
      // Never counted and never deleted: written already, and another pass's.
      propose(card.stage, field, analysis, { state: 'applied' });
      if (card.prefix || card.run) propose(card.stage, field, 'other:1');
      const count = () =>
        (
          db.prepare("SELECT COUNT(*) AS n FROM proposed_changes WHERE state <> 'x'").get() as {
            n: number;
          }
        ).n;
      const ask = await request(env.app)
        .get(`/api/v1/cleanup/start-over/${name}`)
        .set(auth(user()));
      const before = count();
      const post = await request(env.app)
        .post(`/api/v1/cleanup/${name}/again`)
        .set(auth(user()))
        .send({});
      expect([name, ask.status, post.status]).toEqual([name, 200, 200]);
      const pairs = name === 'series-pairs';
      const expected = pairs ? { marks: 0, right: 0, wrong: 0 } : { marks: 3, right: 2, wrong: 1 };
      // The pairs' run belongs to no library before its first look: nothing would go.
      const looked = !pairs || !!parts.seriesPairs!.state().progress.libraryId;
      expect([name, ask.body]).toEqual([
        name,
        { ...expected, open: looked ? 2 : 0, choices: looked ? 1 : 0 },
      ]);
      expect([name, before - count()]).toEqual([name, ask.body.open]);
      if (card.spot)
        expect(db.prepare(`SELECT COUNT(*) AS n FROM ${card.spot}`).get()).toEqual({ n: 0 });
      db.prepare('DELETE FROM proposed_changes').run();
    }
    await request(env.app)
      .get('/api/v1/cleanup/start-over/constructor')
      .set(auth(user()))
      .expect(404);
  });

  /** Stage 1's analysis, its removals given to new-arrivals run `run`. */
  async function removalsOf(run: number): Promise<{ id: number; calibre_id: number }[]> {
    const db = env.cleanupDb;
    db.prepare('DELETE FROM proposed_changes').run();
    await request(env.app)
      .put('/api/v1/cleanup/stages/1')
      .set(auth(user()))
      .send({ mode: 'analyse' })
      .expect(200);
    await request(env.app).post('/api/v1/cleanup/stages/1/analyse').set(auth(user())).expect(200);
    await until("stage 1's analysis ready", async () => {
      await env.service.tick();
      return getStage(db, env.libraryId(), 1).state === 'ready';
    });
    db.prepare('UPDATE proposed_changes SET analysis_id = ?').run(`arrivals:${run}`);
    return db.prepare('SELECT id, calibre_id FROM proposed_changes ORDER BY id').all() as never;
  }

  it('a daily run keeps the changed copy, removes the rest and names it; no pause', async () => {
    const db = env.cleanupDb;
    const lib = env.libraryId();
    const all = await removalsOf(5);
    expect(all).toHaveLength(6);
    // The first copy's file is another one now; its batch holds one book, so all of it is set
    // aside: the run must look at the next one, not go on as if nothing were left.
    const changed = all[0];
    const name = Object.keys(ids).find((k) => ids[k] === changed.calibre_id)!;
    fs.writeFileSync(env.lib.epubFile(changed.calibre_id), bytes('z'));
    const r = await env.service.batches.planStage1(lib, () => false, 'arrivals:5');
    expect(r.reason).toBeNull();
    expect(r.batch).not.toBeNull();
    const state = (id: number) =>
      (db.prepare('SELECT state FROM proposed_changes WHERE id = ?').get(id) as { state: string })
        .state;
    expect(state(changed.id)).toBe('skipped');
    expect(state(all[1].id)).toBe('queued');
    expect(getStage(db, lib, 1).pauseReason).toBeNull();

    db.prepare(
      `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library_id)
       VALUES (5, 'now', 'on', 'running', 'removals', 1, '{}', ?)`,
    ).run(lib);
    // One the run found gone from Calibre is no kept book.
    db.prepare(
      `UPDATE proposed_changes SET state = 'skipped', review_reason = 'The copy is no longer in Calibre' WHERE id = ?`,
    ).run(all[5].id);
    expect(
      env.service.arrivals.report(
        5,
        { writes: {}, scope: { import: [], hand: [] }, cost: 0, check: null } as never,
        'on',
      ).keptChanged,
    ).toEqual({
      total: 1,
      books: [
        {
          calibreId: changed.calibre_id,
          title: name[0],
          why: 'The files are no longer identical',
        },
      ],
    });
    db.prepare('DELETE FROM batch_items').run();
    db.prepare('DELETE FROM batches').run();
    fs.writeFileSync(env.lib.epubFile(changed.calibre_id), bytes(name[0]));
  });

  it("files that can't be read: the run waits and sets nothing aside; readable again, it goes on", async () => {
    const db = env.cleanupDb;
    const lib = env.libraryId();
    const all = await removalsOf(6);
    const files = all.map((c) => env.lib.epubFile(c.calibre_id));
    for (const f of files) fs.renameSync(f, `${f}.away`);
    const r = await env.service.batches.planStage1(lib, () => false, 'arrivals:6');
    expect(r.batch).toBeNull();
    expect(r.reason).toMatch(/could not be read/);
    expect(db.prepare('SELECT DISTINCT state FROM proposed_changes').all()).toEqual([
      { state: 'proposed' },
    ]);
    expect(getStage(db, lib, 1).pauseReason).toBeNull();
    for (const f of files) fs.renameSync(`${f}.away`, f);
    expect(
      (await env.service.batches.planStage1(lib, () => false, 'arrivals:6')).batch,
    ).not.toBeNull();
  });
});
