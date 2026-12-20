/**
 * Writes on a stale base (2026-12-04): a change's check before the write takes a value the
 * cleanup wrote since the analysis as "not a user's edit" only when the same stage wrote it.
 * Before, any stage's write counted, so a proposal made before another stage wrote the field
 * was written whole over the newer value (jl's stage-2 batch 4b15bab7 took off 2 books' store
 * links stage 4 had written an hour before). And the repair of what that left
 * (`cli cleanup stale-writes --apply`): the lost ids put back through stage 4's own batches,
 * the stale write's own removal kept; never where the stale write was the newer decision.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Calibredb } from '../../cleanup-apply/src/calibredb';
import type { SidecarConfig } from '../../cleanup-apply/src/config';
import { Worker } from '../../cleanup-apply/src/worker';
import { updateStage } from '../src/cleanup/stages';
import {
  findStaleWrites,
  lostIds,
  proposeStaleRepairs,
  STALE_REPAIR_ANALYSIS,
  STALE_REPAIR_REASON,
} from '../src/cleanup/stale-writes';
import { type CleanupEnv, makeCleanupEnv } from './helpers/cleanup-env';
import { makeTempDir } from './helpers/spawn-server';
import { addStage2Tables, calibreRecord, makeMetaEpub } from './helpers/stage2-fixture';

const FAKE = path.resolve(__dirname, 'fixtures', 'wp20a', 'fake-calibredb.cjs');
const PASSWORD = 'calibre-test-password';
const quiet = { info: () => {}, error: () => {} };
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const listen = (s: http.Server) =>
  new Promise<number>((resolve) =>
    s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)),
  );

describe('writes on a stale base', () => {
  let env: CleanupEnv;
  let server: http.Server;
  let calibreServer: http.Server;
  let quarantine: string;
  let log: string;
  let id: number;
  let uuid: string;
  let url: string;

  beforeEach(async () => {
    const made = await makeCleanupEnv({ leaseSeconds: 3600 });
    env = made.env;
    addStage2Tables(env.lib);
    id = await env.lib.addBook({
      title: '古い題名',
      authors: ['作者'],
      cover: 'none',
      epub: makeMetaEpub({ title: '古い題名', creators: [{ name: '作者', role: 'aut' }] }),
    });
    for (let i = 0; i < 20; i++)
      await env.lib.addBook({
        title: `棚の本 ${i}`,
        authors: ['棚の作者'],
        cover: 'none',
        epub: makeMetaEpub({ title: `棚の本 ${i}`, creators: [{ name: '棚の作者', role: 'aut' }] }),
      });
    await made.setup();
    server = http.createServer(env.app);
    calibreServer = http.createServer((_req, res) => {
      res.setHeader('Server', 'calibre 9.18.0');
      res.end('<html></html>');
    });
    const port = await listen(server);
    const cport = await listen(calibreServer);
    url = `http://127.0.0.1:${port}`;
    quarantine = makeTempDir('quarantine');
    log = path.join(makeTempDir('log'), 'calls.log');
    const user = env.userToken();
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({
        contentServerUrl: `http://127.0.0.1:${cport}`,
        calibreUsername: 'u',
        pacing: {
          itemDelaySeconds: 0,
          batchSize: 500,
          maxBatchPercent: 10,
          readMbPerSecond: 0,
          lookupChunk: 2,
        },
      })
      .expect(200);
    await request(env.app)
      .put('/api/v1/cleanup/secrets/calibrePassword')
      .set(auth(user))
      .send({ value: PASSWORD })
      .expect(200);
    for (const [stage, aid] of [
      [2, 'a2'],
      [4, 'a4'],
    ] as const)
      updateStage(env.cleanupDb, env.libraryId(), stage, {
        progress: { analysisId: aid, phase: 'done', libraryId: env.libraryId() } as Record<
          string,
          unknown
        >,
      });
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'), { readonly: true });
    uuid = (meta.prepare('SELECT uuid FROM books WHERE id = ?').get(id) as { uuid: string }).uuid;
    meta.close();
  });

  afterEach(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => calibreServer.close(r));
    await env.close();
  });

  const propose = (
    stage: number,
    field: string,
    oldV: unknown,
    newV: unknown,
    createdAt: number,
  ): number =>
    Number(
      env.cleanupDb
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
             evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 'auto', NULL, 'proposed', ?, ?, ?)`,
        )
        .run(
          stage,
          env.libraryId(),
          id,
          uuid,
          field,
          JSON.stringify(oldV),
          JSON.stringify(newV),
          stage === 4 ? 'amazon-asin' : 'file',
          stage === 4 ? 'a4' : 'a2',
          createdAt,
          createdAt,
        ).lastInsertRowid,
    );

  function worker() {
    const config: SidecarConfig = {
      serverUrl: url,
      token: env.applyToken(),
      quarantineDir: quarantine,
      calibredb: process.execPath,
      minFreeMb: 1,
      calibredbTimeoutSeconds: 3600,
      checkSeconds: 3600,
      requestTimeoutSeconds: 3600,
      trashRestoreWaitSeconds: 3600,
      removeWaitSeconds: 3600,
      waitPollSeconds: 0.1,
      writeWaitSeconds: 3600,
      coverTmpDir: makeTempDir('covers'),
    };
    const calibredb = new Calibredb({
      program: process.execPath,
      prefixArgs: [FAKE],
      timeoutMs: 3_600_000,
      env: {
        FAKE_CALIBRE_LIBRARY: env.lib.dir,
        FAKE_PASSWORD: PASSWORD,
        FAKE_VERSION: '9.18.0',
        FAKE_ILLUSTRATOR: '1',
        FAKE_LOG: log,
        FAKE_TIMES: `${log}.times`,
      },
      helper: null,
    });
    return new Worker({ config, calibredb, log: quiet, retryMinMs: 20, retryMaxMs: 100 });
  }

  async function runBatch(w: Worker) {
    for (let i = 0; i < 20; i++) {
      const r = await w.cycle();
      if (r === 'idle' && !env.service.batches.open()) return;
    }
  }

  async function runBatch(w: Worker) {
    for (let i = 0; i < 20; i++) {
      const r = await w.cycle();
      if (r === 'idle' && !env.service.batches.open()) return;
    }
  }

  async function write(stage: 2 | 4, index = true) {
    const b = stage === 2 ? env.service.batches.stage2 : env.service.batches.stage4;
    const plan = await b.plan(env.libraryId());
    expect(plan.batch).not.toBeNull();
    await runBatch(worker());
    // The planner reads the reader's snapshot: the next plan sees this write.
    if (index) await env.index();
    return plan.batch!.id;
  }

  const stateOf = (cid: number) =>
    env.cleanupDb
      .prepare('SELECT state, review_reason FROM proposed_changes WHERE id = ?')
      .get(cid);

  const stageFour = { amazon_jp: 'B0X', natively: 'n1', isbn: '9786260000001' };

  it('skips a proposal made before another stage wrote the field', async () => {
    // Stage 2 decided first (from the file, when Calibre had no ids); stage 4 wrote since.
    const s2 = propose(2, 'identifiers', {}, { isbn: '9784000000000' }, 50);
    propose(4, 'identifiers', {}, stageFour, 100);
    // Not indexed yet: the plan still sees Calibre as stage 2's analysis did, so the check
    // before the write is the one that counts (as at 4b15bab7).
    await write(4, false);
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual(stageFour);
    await write(2);
    expect(stateOf(s2)).toMatchObject({ state: 'skipped' });
    // Stage 4's ids stay as written.
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual(stageFour);
    expect(findStaleWrites(env.cleanupDb).filter((s) => !s.skip)).toEqual([]);
  });

  it("still writes over the same stage's own earlier write", async () => {
    propose(2, 'title', '古い題名', '題名A', 50);
    await write(2);
    // A later decision of stage 2 (a review choice) made from the value before its first write.
    const again = propose(2, 'title', '古い題名', '題名B', 60);
    env.cleanupDb
      .prepare(`UPDATE proposed_changes SET decided_by = 'you', decided_at = 1 WHERE id = ?`)
      .run(again);
    await write(2);
    expect(stateOf(again)).toMatchObject({ state: 'applied' });
    expect(calibreRecord(env.lib, id)!.title).toBe('題名B');
  });

  it('repairs what a stale write took away: the lost ids back, its own removal kept', async () => {
    propose(4, 'identifiers', {}, stageFour, 100);
    await write(4);
    // What the old check let through: stage 2's proposal (made after stage 4 proposed its ids,
    // before they were written, when Calibre had only the Taiwanese ISBN; it takes that off)
    // written whole over stage 4's ids, as 4b15bab7 did.
    const s2 = propose(2, 'identifiers', stageFour, {}, 150);
    const staleBatch = await write(2);
    env.cleanupDb
      .prepare('UPDATE proposed_changes SET old_json = ? WHERE id = ?')
      .run(JSON.stringify({ isbn: '9786260000001' }), s2);
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual({});

    const found = findStaleWrites(env.cleanupDb);
    const due = found.filter((s) => !s.skip);
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({
      batchId: staleBatch,
      field: 'identifiers',
      overwrittenStage: 4,
      repair: { amazon_jp: 'B0X', natively: 'n1' },
    });
    expect(proposeStaleRepairs(env.cleanupDb, found)).toBe(1);
    // Once only.
    expect(proposeStaleRepairs(env.cleanupDb, findStaleWrites(env.cleanupDb))).toBe(0);
    expect(
      env.cleanupDb
        .prepare(`SELECT stage, source, decided_by FROM proposed_changes WHERE analysis_id = ?`)
        .all(STALE_REPAIR_ANALYSIS),
    ).toEqual([{ stage: 4, source: 'amazon-asin', decided_by: 'repair' }]);
    // Stage 4's own planner writes it.
    await write(4);
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual({ amazon_jp: 'B0X', natively: 'n1' });
    expect(findStaleWrites(env.cleanupDb).filter((s) => !s.skip)).toEqual([]);
    expect(fs.existsSync(log)).toBe(true);
  });

  it('puts a whole value back only as a review item, and not where the stage proposes again', async () => {
    propose(4, 'title', '古い題名', '題名C', 100);
    await write(4);
    // Stage 2's older decision written over it (made from the title before stage 4's write).
    const s2 = propose(2, 'title', '題名C', '題名A', 50);
    await write(2);
    env.cleanupDb
      .prepare('UPDATE proposed_changes SET old_json = ? WHERE id = ?')
      .run(JSON.stringify('古い題名'), s2);
    const found = findStaleWrites(env.cleanupDb);
    expect(found.filter((s) => !s.skip).map((s) => s.repair)).toEqual(['題名C']);
    expect(proposeStaleRepairs(env.cleanupDb, found)).toBe(1);
    expect(
      env.cleanupDb
        .prepare(
          `SELECT stage, class, review_reason, decided_by, old_json, new_json FROM proposed_changes
           WHERE analysis_id = ?`,
        )
        .all(STALE_REPAIR_ANALYSIS),
    ).toEqual([
      {
        stage: 4,
        class: 'review',
        review_reason: STALE_REPAIR_REASON,
        decided_by: null,
        old_json: JSON.stringify('題名A'),
        new_json: JSON.stringify('題名C'),
      },
    ]);
    // Never written by itself.
    expect((await env.service.batches.stage4.plan(env.libraryId())).batch).toBeNull();
    expect(calibreRecord(env.lib, id)!.title).toBe('題名A');
    // Where stage 4 has its own open proposal of the field, it proposes again by itself.
    env.cleanupDb
      .prepare('DELETE FROM proposed_changes WHERE analysis_id = ?')
      .run(STALE_REPAIR_ANALYSIS);
    propose(4, 'title', '題名A', '題名D', 200);
    expect(findStaleWrites(env.cleanupDb).map((s) => s.skip)).toEqual([
      'the stage proposes it again by itself',
    ]);
  });

  it('leaves a stale write that was the newer decision', async () => {
    propose(2, 'title', '古い題名', '題名A', 50);
    await write(2);
    // Stage 4 decided later, from the title as the file had it (old code: written over).
    const s4 = propose(4, 'title', '題名A', '題名C', 100);
    await write(4);
    env.cleanupDb
      .prepare('UPDATE proposed_changes SET old_json = ? WHERE id = ?')
      .run(JSON.stringify('古い題名'), s4);
    const found = findStaleWrites(env.cleanupDb);
    expect(found.map((s) => s.skip)).toEqual(['the write is the newer decision']);
    expect(proposeStaleRepairs(env.cleanupDb, found)).toBe(0);
  });
});

describe('lostIds', () => {
  it('only the ids the newer value held that the proposal never meant to change', () => {
    expect(
      lostIds(
        { amazon_jp: 'B0X', natively: 'n1', isbn: '9786260000001', honto: 'h' },
        { isbn: '9786260000001', honto: 'h-old' },
        { honto: 'h2' },
      ),
    ).toEqual({ amazon_jp: 'B0X', natively: 'n1', honto: 'h' });
    expect(lostIds({ a: '1' }, {}, { a: '1' })).toEqual({});
  });
});
