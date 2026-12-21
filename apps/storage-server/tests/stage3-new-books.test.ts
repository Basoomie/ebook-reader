/**
 * The one pipeline's gap:stage3-rules (2026-12-21, the user's "A, and a as recommended"): books
 * that came after stage 3's finished analysis (a daily run's, a move's) are taken in by stage 3
 * itself with its own steps, so a possible duplicate among them reaches the Review list and a
 * rules change judges its pair again:
 *   - a new copy of a library book becomes a stage-3 pair, measured and classified;
 *   - every pair the analysis had stays exactly as it was (no old pair found again);
 *   - the old books' files are not read again;
 *   - a book new arrivals haven't finished with (not recorded, or its run still going) waits;
 *   - once taken in, nothing is taken in again until another book comes.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COUNTER_BUNDLE } from '../src/counts/counter-bundle';
import { InProcessReader, type Stage3Reader } from '../src/counts/book-text-worker';
import type { BookTextModule } from '../src/cleanup/stage3-work';
import type { Stage3Progress } from '../src/cleanup/stage3';
import { getStage } from '../src/cleanup/stages';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { chaptersOf, makeTextEpub } from './helpers/stage3-fixture';
import { until } from './helpers/wait';

const IMPORT = { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(COUNTER_BUNDLE) as BookTextModule;
const reader: Stage3Reader = new InProcessReader(bundle, IMPORT);

type Row = Record<string, unknown>;

describe('stage 3 takes in the books that came after its analysis', () => {
  let env: CleanupEnv;
  let lib: string;
  const ids: Record<string, number> = {};
  let pairsBefore: Row[];
  let readBefore: Map<number, number>;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const progress = () => getStage(env.cleanupDb, lib, 3).progress as Stage3Progress;
  const analysis = () =>
    (
      env.service as unknown as {
        lp: (l: string) => { analysis3: import('../src/cleanup/stage3').Stage3Analysis };
      }
    ).lp(lib).analysis3;
  const add = (title: string, chapters: string[]) =>
    env.lib.addBook({
      title,
      authors: ['作者'],
      tags: [],
      epub: makeTextEpub({ title, chapters }),
    });
  /** Records a book as a run's (its run finished or still going), as new arrivals do. */
  const known = (id: number, runFinished: boolean) => {
    const db = env.cleanupDb;
    const run = Number(
      db
        .prepare(
          `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, started_at, finished_at,
             library_id) VALUES ('schedule', 'on', ?, 'report', 1, ?, ?)`,
        )
        .run(runFinished ? 'done' : 'running', runFinished ? 2 : null, lib).lastInsertRowid,
    );
    db.prepare(
      `INSERT OR REPLACE INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin,
         added_at, run_id) VALUES (?, ?, ?, 'import', 1, ?)`,
    ).run(lib, id, `uuid-${id}`, run);
  };

  beforeAll(async () => {
    const made = await makeCleanupEnv({ service: { stage3Reader: reader, counterBuild: 'test' } });
    env = made.env;
    ids.A1 = await add('A', chaptersOf(1));
    ids.B1 = await add('B', chaptersOf(2));
    ids.D1 = await add('D', chaptersOf(3));
    ids.D2 = await add('D', chaptersOf(3));
    await made.setup();
    lib = env.libraryId();
    await request(env.app)
      .put('/api/v1/cleanup/stages/3')
      .set(auth(env.userToken()))
      .send({ mode: 'analyse' })
      .expect(200);
    await until("stage 3's analysis ready", async () => {
      await env.service.tick();
      const st = getStage(env.cleanupDb, lib, 3).state;
      return st === 'ready' || st === 'failed';
    });
    expect(getStage(env.cleanupDb, lib, 3).state).toBe('ready');
    pairsBefore = env.cleanupDb
      .prepare('SELECT * FROM content_pairs ORDER BY a_id, b_id')
      .all() as Row[];
    readBefore = new Map(
      (
        env.cleanupDb.prepare('SELECT calibre_id, read_at FROM text_facts').all() as {
          calibre_id: number;
          read_at: number;
        }[]
      ).map((r) => [r.calibre_id, r.read_at]),
    );
    // The books a daily run adds later: a copy of A and a book of its own.
    ids.A2 = await add('A', chaptersOf(1));
    ids.N1 = await add('N', chaptersOf(4));
    await env.index();
  });

  afterAll(async () => {
    await env?.close();
  });

  it('the finished analysis took in the whole library', () => {
    const p = progress();
    expect(p.phase).toBe('done');
    expect(p.lookedThrough).toBe(ids.D2);
    expect(pairsBefore.map((x) => `${x.a_id}:${x.b_id}:${x.class}`)).toEqual([
      `${ids.D1}:${ids.D2}:duplicate`,
    ]);
  });

  it('waits while new arrivals have not finished with a new book', () => {
    const a = analysis();
    // Not recorded yet (a book added by hand still settling).
    expect(a.newBooks(progress())).toEqual({ ids: [ids.A2, ids.N1], unsettled: 2 });
    expect(a.needsNewBooks(progress())).toBe(false);
    // Recorded by a run still going.
    known(ids.A2, false);
    known(ids.N1, true);
    expect(a.newBooks(progress()).unsettled).toBe(1);
    expect(a.needsNewBooks(progress())).toBe(false);
    expect(a.takeInNewBooks()).toBeNull();
    expect(progress().phase).toBe('done');
  });

  it('takes them in once their run has finished: the new pair, every old pair as it was', async () => {
    env.cleanupDb.prepare(`UPDATE calibre_arrival_runs SET state = 'done', finished_at = 3`).run();
    expect(progress().newBooksTaken).toBeUndefined();
    expect(analysis().needsNewBooks(progress())).toBe(true);
    await env.service.tick();
    await until('the new books taken in', async () => {
      await env.service.tick();
      const p = progress();
      return p.phase === 'done' && (p.newBooksTaken ?? 0) > 0;
    });
    const p = progress();
    expect(p.error).toBeNull();
    expect(p.newBooksTaken).toBe(2);
    expect(p.lookedThrough).toBe(ids.N1);
    expect(p.newFrom).toBeNull();
    const db = env.cleanupDb;
    const after = db.prepare('SELECT * FROM content_pairs ORDER BY a_id, b_id').all() as Row[];
    // The copy of A is a measured duplicate pair now; N shares nothing.
    const fresh = after.filter((x) => (x.b_id as number) > ids.D2);
    expect(fresh.map((x) => `${x.a_id}:${x.b_id}:${x.class}:${x.source}`)).toEqual([
      `${ids.A1}:${ids.A2}:duplicate:index`,
    ]);
    expect(fresh[0].a_in_b).toBeGreaterThan(0.95);
    // The old pair: the same row, measures and class (the copy choice wrote it again alike).
    const old = after.filter((x) => (x.b_id as number) <= ids.D2);
    expect(old).toEqual(pairsBefore);
    // The old books were not read again; the new ones were.
    const read = new Map(
      (
        db.prepare('SELECT calibre_id, read_at FROM text_facts').all() as {
          calibre_id: number;
          read_at: number;
        }[]
      ).map((r) => [r.calibre_id, r.read_at]),
    );
    for (const id of [ids.A1, ids.B1, ids.D1, ids.D2])
      expect(read.get(id)).toBe(readBefore.get(id));
    expect(read.has(ids.A2) && read.has(ids.N1)).toBe(true);
    // The copy choice now has the new pair's set (Preview: listed, nothing written).
    const proposed = db
      .prepare(
        `SELECT calibre_id FROM proposed_changes WHERE stage = 3 AND library_id = ? AND state = 'proposed'
         ORDER BY calibre_id`,
      )
      .all(lib) as { calibre_id: number }[];
    expect(proposed.length).toBe(2);
    expect(proposed.some((r) => r.calibre_id === ids.A1 || r.calibre_id === ids.A2)).toBe(true);
  });

  it('takes nothing in again until another book comes', async () => {
    const a = analysis();
    expect(a.needsNewBooks(progress())).toBe(false);
    const before = progress().newBooksTaken;
    await env.service.tick();
    expect(progress().newBooksTaken).toBe(before);
    expect(progress().phase).toBe('done');
  });
});
