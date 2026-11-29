/**
 * Stage 3's reclassify and copy choice in slices (2026-11-29): each was one synchronous call on
 * the main thread (21-25 s and 16-22 s on the NAS), so every rules or settings change of stage
 * 3 froze the reader's server twice. Now they read by key a page at a time and write one
 * transaction per slice, with exactly the same result:
 *   - in slices of every size (a turn at every chance, pages of 1-3 rows) as in one go;
 *   - after a restart at any point (the work stopped at a turn, a new instance goes on from
 *     what was saved): the same result, and never a finished analysis that could be applied
 *     before the result is there (needsReclassify holds, or the phase isn't done);
 *   - a decision made while the copies are chosen is in the result;
 *   - an analysis started meanwhile is never written over.
 */
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COUNTER_BUNDLE } from '../src/counts/counter-bundle';
import { InProcessReader, type Stage3Reader } from '../src/counts/book-text-worker';
import type { BookTextModule } from '../src/cleanup/stage3-work';
import { Stage3Analysis, type Stage3Progress } from '../src/cleanup/stage3';
import type { SliceOptions } from '../src/cleanup/slices';
import { getStage } from '../src/cleanup/stages';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { chaptersOf, fakeText, makeTextEpub } from './helpers/stage3-fixture';

const IMPORT = { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(COUNTER_BUNDLE) as BookTextModule;
const reader: Stage3Reader = new InProcessReader(bundle, IMPORT);

describe('stage 3: the reclassify and the copy choice in slices', () => {
  let env: CleanupEnv;
  let lib: string;
  let ids: Record<string, number>;
  /** The finished analysis as rules 4 left it (the state a deploy reclassifies). */
  let before: Buffer;
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    const made = await makeCleanupEnv({ service: { stage3Reader: reader, counterBuild: 'test' } });
    env = made.env;
    const add = (title: string, chapters: string[], tags: string[] = [], ruby = false) =>
      env.lib.addBook({
        title,
        authors: ['作者'],
        tags,
        epub: makeTextEpub({ title, chapters, ruby }),
      });
    const c = chaptersOf(3);
    const commentary = c.map(
      (ch, i) => ch.slice(0, 3000) + fakeText(77_000 + i, 1000) + ch.slice(3000),
    );
    const ss = fakeText(9_100, 3000);
    const full = chaptersOf(4);
    ids = {
      // Two copies and a third one under a bonus-story name (reopened by rules 5).
      A1: await add('A', chaptersOf(1)),
      A2: await add('A', chaptersOf(1), ['お気に入り']),
      A3: await add('A 購入特典 ショートストーリー', chaptersOf(1)),
      // One holds the other's text and a commentary.
      C1: await add('C', c),
      C2: await add('C 解説付き', commentary),
      // Three copies.
      E1: await add('E', chaptersOf(5)),
      E2: await add('E', chaptersOf(5)),
      E3: await add('E', chaptersOf(5)),
      // A real preview and a real bonus story.
      P1: await add('魔女 試し読み', [full[0]]),
      P2: await add('魔女', full),
      S1: await add('悪女 購入特典 ショートストーリー', [ss]),
      S2: await add('悪女 SS集', [...chaptersOf(6), ss]),
      // Decided on the page: both stay / a removal.
      G1: await add('G', chaptersOf(7)),
      G2: await add('G', chaptersOf(7)),
      H1: await add('H', chaptersOf(8)),
      H2: await add('H', chaptersOf(8)),
      // A removal decided on the copy with your tag: the tag would go to the copy that stays,
      // whose folder name would be too long (the step marks the pair instead).
      K1: await add('あ'.repeat(100), chaptersOf(9)),
      K2: await add('あ'.repeat(100), chaptersOf(9), ['TMW-collection-1']),
      // One file holding two books that share nothing: an omnibus found by its text.
      X1: await add('X', chaptersOf(10)),
      Y1: await add('Y', chaptersOf(11)),
      O1: await add('XとY', [...chaptersOf(10), ...chaptersOf(11)]),
      // Three copies, not decided: the one with furigana stays (its name too long for your tag
      // from the second; that pair is marked), the third goes. Without the mark the set has no
      // single keeper, so a restart must find the marked pair as it was.
      M1: await add('い'.repeat(100), chaptersOf(12), [], true),
      M2: await add('M', chaptersOf(12), ['TMW-collection-2']),
      M3: await add('M', chaptersOf(12)),
    };
    await made.setup();
    lib = env.libraryId();
    await request(env.app)
      .put('/api/v1/cleanup/stages/3')
      .set(auth(env.userToken()))
      .send({ mode: 'analyse' })
      .expect(200);
    for (let i = 0; i < 2000; i++) {
      await env.service.tick();
      const st = getStage(env.cleanupDb, lib, 3).state;
      if (st === 'ready' || st === 'failed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(getStage(env.cleanupDb, lib, 3).state).toBe('ready');
    await env.service.stop();
    const db = env.cleanupDb;
    const pairId = (x: string, y: string) =>
      (
        db
          .prepare('SELECT id FROM content_pairs WHERE a_id = ? AND b_id = ?')
          .get(Math.min(ids[x], ids[y]), Math.max(ids[x], ids[y])) as { id: number }
      ).id;
    const uuid = (k: string) =>
      (
        db.prepare('SELECT calibre_uuid FROM text_facts WHERE calibre_id = ?').get(ids[k]) as {
          calibre_uuid: string;
        }
      ).calibre_uuid;
    // Rules 4's state: the bonus-named copy's pairs decided from the title, never measured.
    for (const [x, y] of [
      ['A1', 'A3'],
      ['A2', 'A3'],
      ['S1', 'S2'],
    ] as const) {
      db.prepare(
        `UPDATE content_pairs SET class = 'never', rule = 'bonus', reason = 'old', a_in_b = NULL,
           b_in_a = NULL, spread_json = NULL WHERE id = ?`,
      ).run(pairId(x, y));
    }
    const decide = db.prepare(
      `INSERT INTO pair_decisions (library_id, a_uuid, b_uuid, decision, decided_at, decided_by, note)
       VALUES (?, ?, ?, ?, 1000, ?, ?)`,
    );
    decide.run(lib, uuid('G1'), uuid('G2'), 'keep_both', 'you', null);
    decide.run(lib, uuid('H1'), uuid('H2'), 'remove_a', 'claude', 'the older copy');
    decide.run(lib, uuid('K1'), uuid('K2'), 'remove_b', 'you', null);
    db.prepare("DELETE FROM proposed_changes WHERE stage = 3 AND state = 'proposed'").run();
    const st = getStage(db, lib, 3);
    db.prepare('UPDATE stages SET progress_json = ? WHERE library_id = ? AND stage = 3').run(
      JSON.stringify({ ...(st.progress as Record<string, unknown>), rulesKey: '4|old' }),
      lib,
    );
    before = db.serialize();
    // The file is in WAL mode; its in-memory copies are not (else SQLite looks for a WAL file).
    before[18] = 1;
    before[19] = 1;
  }, 300_000);

  afterAll(async () => {
    await env?.close();
  });

  function analysis(db: Database.Database, slicing?: SliceOptions) {
    return new Stage3Analysis({
      cleanup: db,
      libraryId: lib,
      main: env.db,
      calibreDir: env.root.dir,
      cacheDir: env.cacheDir,
      dbDir: env.dbDir,
      reader: () => reader,
      counterBuild: 'test',
      slicing,
    });
  }

  /** The deploy's path: the reclassify, then the steps (compare, quality, group) to the end. */
  async function finish(a: Stage3Analysis): Promise<void> {
    const p = a.progress()!;
    if (a.needsReclassify(p)) expect(await a.reclassify()).not.toBeNull();
    for (let i = 0; i < 200; i++) if (await a.step(() => false)) return;
    throw new Error('stage 3 did not finish');
  }

  /** Everything the two steps decide, without the times. */
  function dump(db: Database.Database) {
    const p = getStage(db, lib, 3).progress as unknown as Stage3Progress;
    const {
      startedAt: _s,
      finishedAt: _f,
      phaseStartedAt: _ps,
      phaseStartDone: _pd,
      times: _t,
      gate,
      ...rest
    } = p;
    return {
      progress: { ...rest, gate: gate ? { ...gate, checkedAt: 0 } : gate },
      state: getStage(db, lib, 3).state,
      pairs: db
        .prepare('SELECT * FROM content_pairs ORDER BY id')
        .all()
        .map((r) => ({ ...(r as Record<string, unknown>), measured_at: 0 })),
      facts: db
        .prepare(
          'SELECT calibre_id, kind, kind_marker, kind_by, sha256, quality_error FROM text_facts ORDER BY calibre_id',
        )
        .all(),
      proposals: db
        .prepare(
          `SELECT id, stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
             evidence_json, class, state, decided_by, analysis_id, review_reason
           FROM proposed_changes ORDER BY id`,
        )
        .all(),
    };
  }

  let reference: ReturnType<typeof dump>;
  let referenceTurns = 0;

  it('in slices of every size, the same result as in one go', async () => {
    const one = new Database(before);
    await finish(analysis(one, { sliceMs: 1e9, pageRows: 1e6 }));
    reference = dump(one);
    one.close();
    // What the deploy is expected to do: the bonus-named copy is measured and joins A's set,
    // the real bonus story stays "never", the user's decisions hold.
    const pair = (x: string, y: string) =>
      reference.pairs.find(
        (r) => r.a_id === Math.min(ids[x], ids[y]) && r.b_id === Math.max(ids[x], ids[y]),
      )!;
    expect([pair('A1', 'A3').class, pair('A1', 'A3').a_in_b]).toEqual(['duplicate', 1]);
    expect(pair('S1', 'S2').class).toBe('never');
    expect(pair('G1', 'G2').class).toBe('keep_both');
    expect([pair('K1', 'K2').class, pair('K1', 'K2').rule]).toEqual(['review', 'name_too_long']);
    const kindOf = (k: string) =>
      (reference.facts as { calibre_id: number; kind: string; kind_by: string }[]).find(
        (f) => f.calibre_id === ids[k],
      )!;
    expect([kindOf('O1').kind, kindOf('O1').kind_by]).toEqual(['omnibus', 'text']);
    expect([pair('M1', 'M2').class, pair('M1', 'M2').rule]).toEqual(['review', 'name_too_long']);
    expect(reference.progress.phase).toBe('done');
    expect(reference.progress.toRemove).toBeGreaterThanOrEqual(4);
    const removed = (reference.proposals as { calibre_id: number; state: string }[])
      .filter((r) => r.state === 'proposed')
      .map((r) => r.calibre_id);
    expect(removed).toContain(ids.H1);
    expect(removed).toContain(ids.M3);
    expect(removed).not.toContain(ids.M2);

    for (const pageRows of [1, 2, 3]) {
      let turns = 0;
      const db = new Database(before);
      await finish(analysis(db, { sliceMs: 0, pageRows, onTurn: () => void turns++ }));
      expect(dump(db)).toEqual(reference);
      db.close();
      if (pageRows === 1) referenceTurns = turns;
    }
    expect(referenceTurns).toBeGreaterThan(50);
  }, 120_000);

  it('after a restart at any turn: the same result, and nothing to apply before it', async () => {
    const points = new Set<number>([1, 2, 3, referenceTurns - 1, referenceTurns]);
    for (let k = 4; k < referenceTurns; k += Math.max(1, Math.floor(referenceTurns / 25)))
      points.add(k);
    for (const k of points) {
      const db = new Database(before);
      let turns = 0;
      let stopped!: () => void;
      const atStop = new Promise<void>((r) => (stopped = r));
      const first = analysis(db, {
        sliceMs: 0,
        pageRows: 1,
        onTurn: () => {
          // Nothing finished is ever saved before the result: a batch could be planned.
          const p = first.progress()!;
          expect(p.phase === 'done' && !first.needsReclassify(p)).toBe(false);
          if (++turns < k) return;
          stopped();
          return new Promise<void>(() => {}); // the server stops here
        },
      });
      void finish(first);
      await atStop;
      await finish(analysis(db, { sliceMs: 0, pageRows: 2 }));
      expect(dump(db), `restart at turn ${k}`).toEqual(reference);
      db.close();
    }
  }, 300_000);

  it('a decision made while the copies are chosen is in the result', async () => {
    const uuid = (k: string) =>
      (
        env.cleanupDb
          .prepare('SELECT calibre_uuid FROM text_facts WHERE calibre_id = ?')
          .get(ids[k]) as { calibre_uuid: string }
      ).calibre_uuid;
    const decideE = (db: Database.Database) =>
      db
        .prepare(
          `INSERT INTO pair_decisions (library_id, a_uuid, b_uuid, decision, decided_at, decided_by)
           VALUES (?, ?, ?, 'keep_both', 2000, 'you')`,
        )
        .run(lib, uuid('E1'), uuid('E2'));
    const known = new Database(before);
    decideE(known);
    await finish(analysis(known));
    const expected = dump(known);
    known.close();
    expect(expected).not.toEqual(reference);

    for (const at of [1, 5, 20, 40]) {
      const db = new Database(before);
      let inGroup = 0;
      const a = analysis(db, {
        sliceMs: 0,
        pageRows: 1,
        onTurn: () => {
          if (a.progress()!.phase === 'group' && ++inGroup === at) decideE(db);
        },
      });
      await finish(a);
      expect(inGroup).toBeGreaterThan(at);
      expect(dump(db), `decided at the group's turn ${at}`).toEqual(expected);
      db.close();
    }
  }, 120_000);

  it('an analysis started meanwhile is never written over', async () => {
    for (const phase of ['reclassify', 'group'] as const) {
      const db = new Database(before);
      let restarted: Stage3Progress | null = null;
      let turns = 0;
      const a = analysis(db, {
        sliceMs: 0,
        pageRows: 1,
        onTurn: () => {
          if (restarted) return;
          const saved = a.progress()!.phase;
          if ((phase === 'group') !== (saved === 'group')) return;
          if (++turns === 3) restarted = analysis(db).restart(lib);
        },
      });
      const p = a.progress()!;
      if (phase === 'reclassify') {
        expect(await a.reclassify()).toBeNull();
      } else {
        expect(await a.reclassify()).not.toBeNull();
        for (let i = 0; i < 50 && !restarted; i++) expect(await a.step(() => false)).toBe(false);
      }
      expect(restarted).not.toBeNull();
      const now = a.progress()!;
      expect(now.analysisId).toBe(restarted!.analysisId);
      expect(now.analysisId).not.toBe(p.analysisId);
      expect(now.phase).toBe('text');
      expect(getStage(db, lib, 3).state).toBe('analysing');
      db.close();
    }
  }, 120_000);
});
