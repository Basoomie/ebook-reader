/**
 * Wrong values already in Calibre (2026-12-22, data-repair.ts): a reviewed list's ids and
 * publishers taken off or replaced through stage 2's batches, with Undo, never as the user's;
 * an older card proposal made on the wrong value is never written back over the repair.
 */
import Database from 'better-sqlite3';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Calibredb } from '../../cleanup-apply/src/calibredb';
import type { SidecarConfig } from '../../cleanup-apply/src/config';
import { Worker } from '../../cleanup-apply/src/worker';
import {
  dataRepairAnalysisId,
  REPAIR_NONE,
  openRepairAnalyses,
  parseRepairList,
  planRepairs,
  proposeRepairs,
  repairCounts,
  type RepairBook,
  writeNextRepair,
} from '../src/cleanup/data-repair';
import { ChangeAttribution } from '../src/cleanup/edits/attribution';
import { updateStage } from '../src/cleanup/stages';
import { TAKEN_OFF_REASON, putsBack, repairRemoved } from '../src/cleanup/taken-off';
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

const WRONG_ISBN = '9784865540550';
const HELD = { isbn: WRONG_ISBN, bookmeter: '111', amazon_jp: 'B0OK' };
const AID = dataRepairAnalysisId(1);
const list = (rows: string[][]) =>
  ['lib\tid\ttitle\tkey\tvalue\tnew\tproof', ...rows.map((r) => r.join('\t'))].join('\n');

describe('wrong values repaired', () => {
  let env: CleanupEnv;
  let server: http.Server;
  let calibreServer: http.Server;
  let url: string;
  let log: string;
  let id: number;
  let uuid: string;

  beforeEach(async () => {
    const made = await makeCleanupEnv({ leaseSeconds: 3600 });
    env = made.env;
    addStage2Tables(env.lib);
    id = await env.lib.addBook({
      title: '漫画の本 1',
      authors: ['作者'],
      publisher: 'スクウェア・エニックス',
      cover: 'none',
      epub: makeMetaEpub({ title: '漫画の本 1', creators: [{ name: '作者', role: 'aut' }] }),
    });
    for (let i = 0; i < 20; i++)
      await env.lib.addBook({
        title: `棚の本 ${i}`,
        authors: ['棚の作者'],
        cover: 'none',
        epub: makeMetaEpub({ title: `棚の本 ${i}`, creators: [{ name: '棚の作者', role: 'aut' }] }),
      });
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    const ident = meta.prepare('INSERT INTO identifiers (book, type, val) VALUES (?, ?, ?)');
    for (const [k, v] of Object.entries(HELD)) ident.run(id, k, v);
    uuid = (meta.prepare('SELECT uuid FROM books WHERE id = ?').get(id) as { uuid: string }).uuid;
    meta.close();
    await made.setup();
    server = http.createServer(env.app);
    calibreServer = http.createServer((_req, res) => {
      res.setHeader('Server', 'calibre 9.18.0');
      res.end('<html></html>');
    });
    const port = await listen(server);
    const cport = await listen(calibreServer);
    url = `http://127.0.0.1:${port}`;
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
  });

  afterEach(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => calibreServer.close(r));
    await env.close();
  });

  function worker() {
    const config: SidecarConfig = {
      serverUrl: url,
      token: env.applyToken(),
      quarantineDir: makeTempDir('quarantine'),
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

  async function runBatch() {
    const w = worker();
    for (let i = 0; i < 20; i++) {
      const r = await w.cycle();
      if (r === 'idle' && !env.service.batches.open()) return;
    }
  }

  const seriesOf = (calibreId: number) => {
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'), { readonly: true });
    try {
      return (
        (meta
          .prepare(
            `SELECT s.name, b.series_index AS "index" FROM books b
             JOIN books_series_link l ON l.book = b.id JOIN series s ON s.id = l.series WHERE b.id = ?`,
          )
          .get(calibreId) as { name: string; index: number } | undefined) ?? null
      );
    } finally {
      meta.close();
    }
  };
  const bookOf = (calibreId: number): RepairBook | null => {
    const r = calibreRecord(env.lib, calibreId);
    if (!r) return null;
    return {
      uuid: calibreId === id ? uuid : 'other',
      calibreId,
      identifiers: r.identifiers,
      publisher: r.publisher,
      series: seriesOf(calibreId),
      epub: true,
    };
  };
  const deps = () => ({
    db: env.cleanupDb,
    batches: { stage2: env.service.batches.stage2 },
    writeWait: () => null,
  });
  const items = () =>
    parseRepairList(
      list([
        ['jl', String(id), '漫画の本 1', 'isbn', WRONG_ISBN, '', "the novel's ISBN"],
        [
          'jl',
          String(id),
          '漫画の本 1',
          'publisher',
          'スクウェア・エニックス',
          'SBクリエイティブ',
          'BW',
        ],
        ['ml', '999', 'other library', 'isbn', '1', '', 'not this library'],
      ]),
      'jl',
    );
  const propose = () =>
    proposeRepairs(
      env.cleanupDb,
      env.libraryId(),
      planRepairs(env.cleanupDb, env.libraryId(), items(), bookOf, AID),
      AID,
    );

  it('takes the wrong id off and replaces the publisher through stage 2, with Undo', async () => {
    const plans = planRepairs(env.cleanupDb, env.libraryId(), items(), bookOf, AID);
    expect(plans.map((p) => [p.field, p.outcome])).toEqual([
      ['identifiers', 'proposed'],
      ['publisher', 'proposed'],
    ]);
    expect(proposeRepairs(env.cleanupDb, env.libraryId(), plans, AID)).toBe(2);
    expect(openRepairAnalyses(env.cleanupDb, env.libraryId())).toEqual([AID]);

    const first = await writeNextRepair(deps(), env.libraryId());
    expect(first.batch).not.toBeNull();
    await runBatch();
    const after = calibreRecord(env.lib, id)!;
    expect(after.identifiers).toEqual({ bookmeter: '111', amazon_jp: 'B0OK' });
    expect(after.publisher).toBe('SBクリエイティブ');
    expect(repairCounts(env.cleanupDb, env.libraryId(), AID)).toEqual({ applied: 2 });
    // Never the user's: the cleanup may change these fields again.
    expect(
      env.cleanupDb
        .prepare('SELECT COUNT(*) AS n FROM user_fields WHERE calibre_uuid = ?')
        .get(uuid),
    ).toEqual({ n: 0 });
    // Nothing left; proposing the same list again proposes nothing new.
    await env.index();
    expect(openRepairAnalyses(env.cleanupDb, env.libraryId())).toEqual([]);
    expect(await writeNextRepair(deps(), env.libraryId())).toEqual({ batch: null, reason: null });
    expect(
      planRepairs(env.cleanupDb, env.libraryId(), items(), bookOf, AID).map((p) => p.outcome),
    ).toEqual(['changed', 'changed']);

    await env.service.batches.undo(first.batch!);
    await runBatch();
    const back = calibreRecord(env.lib, id)!;
    expect(back.identifiers).toEqual(HELD);
    expect(back.publisher).toBe('スクウェア・エニックス');
  });

  it('adds an id the book holds none of, through stage 2, with Undo, never over one', async () => {
    // 2026-12-22: a proven own 読書メーター listing that was never set (80626, 18082, 22194).
    const add = () =>
      parseRepairList(
        list([['jl', String(id), '漫画の本 1', 'natively', REPAIR_NONE, 'abc123', 'its own page']]),
        'jl',
      );
    expect(() =>
      parseRepairList(list([['jl', '1', 't', 'natively', REPAIR_NONE, '', 'p']]), 'jl'),
    ).toThrow(/added/);
    expect(() =>
      parseRepairList(list([['jl', '1', 't', 'publisher', REPAIR_NONE, 'A', 'p']]), 'jl'),
    ).toThrow(/added/);
    // A book that holds a value of that type already is never given another.
    const holds = planRepairs(
      env.cleanupDb,
      env.libraryId(),
      add(),
      () => ({
        uuid,
        calibreId: id,
        identifiers: { ...HELD, natively: 'zzz' },
        publisher: null,
        epub: true,
      }),
      AID,
    );
    expect(holds[0].outcome).toBe('changed');
    const plans = planRepairs(env.cleanupDb, env.libraryId(), add(), bookOf, AID);
    expect(plans.map((p) => [p.outcome, p.next])).toEqual([
      ['proposed', { ...HELD, natively: 'abc123' }],
    ]);
    expect(proposeRepairs(env.cleanupDb, env.libraryId(), plans, AID)).toBe(1);
    const first = await writeNextRepair(deps(), env.libraryId());
    expect(first.batch).not.toBeNull();
    await runBatch();
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual({ ...HELD, natively: 'abc123' });
    await env.index();
    // Written once: the same list again finds it held, and an earlier run's add is never repeated.
    expect(planRepairs(env.cleanupDb, env.libraryId(), add(), bookOf, AID)[0].outcome).toBe(
      'changed',
    );
    expect(
      planRepairs(
        env.cleanupDb,
        env.libraryId(),
        add(),
        () => ({ uuid, calibreId: id, identifiers: HELD, publisher: null, epub: true }),
        dataRepairAnalysisId(9),
      )[0].outcome,
    ).toBe('done');
    await env.service.batches.undo(first.batch!);
    await runBatch();
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual(HELD);
  });

  it('a card proposal made on the wrong value is not written back over the repair', async () => {
    expect(propose()).toBe(2);
    // A stage-4 card proposed after the list was proposed, from Calibre's values then.
    const card = Number(
      env.cleanupDb
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
             evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
           VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'amazon_jp', '{}', 'auto', NULL, 'proposed', 'link-discovery:1', 1, 1)`,
        )
        .run(
          env.libraryId(),
          id,
          uuid,
          JSON.stringify(HELD),
          JSON.stringify({ ...HELD, natively: 'n1' }),
        ).lastInsertRowid,
    );
    expect((await writeNextRepair(deps(), env.libraryId())).batch).not.toBeNull();
    await runBatch();
    const plan = await env.service.batches.stage4.plan(env.libraryId(), {
      analysisId: 'link-discovery:1',
    });
    expect(plan.batch).not.toBeNull();
    await runBatch();
    expect(
      env.cleanupDb.prepare('SELECT state FROM proposed_changes WHERE id = ?').get(card),
    ).toEqual({ state: 'skipped' });
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual({
      bookmeter: '111',
      amazon_jp: 'B0OK',
    });
  });

  it('no later pass writes a removed value back (taken-off.ts)', async () => {
    expect(propose()).toBe(2);
    expect((await writeNextRepair(deps(), env.libraryId())).batch).not.toBeNull();
    await runBatch();
    await env.index();
    const now = { bookmeter: '111', amazon_jp: 'B0OK' };
    const card = (n: Record<string, string>, evidence = '{}', aid = 'link-discovery:2') =>
      Number(
        env.cleanupDb
          .prepare(
            `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
               evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
             VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'x', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
          )
          .run(
            env.libraryId(),
            id,
            uuid,
            JSON.stringify(now),
            JSON.stringify(n),
            evidence,
            aid,
            Date.now(),
            Date.now(),
          ).lastInsertRowid,
      );
    // Made from Calibre's values after the repair, adding the removed ISBN back: set aside.
    const back = card({ ...now, isbn: WRONG_ISBN, natively: 'n1' });
    // Even as a put-back other passes may make (a proven restore), never a repair's removal.
    const restored = card({ ...now, isbn: WRONG_ISBN }, '{"restored":1}', 'wrong-volume:3');
    const plan = await env.service.batches.stage4.plan(env.libraryId(), {
      analysisId: 'link-discovery:2',
    });
    expect(plan.batch).toBeNull();
    const state = (cid: number) =>
      env.cleanupDb
        .prepare('SELECT state, review_reason FROM proposed_changes WHERE id = ?')
        .get(cid);
    expect(state(back)).toEqual({ state: 'skipped', review_reason: TAKEN_OFF_REASON });
    // A new id alone is written as before.
    const fresh = card({ ...now, natively: 'n1' });
    expect(
      (await env.service.batches.stage4.plan(env.libraryId(), { analysisId: 'link-discovery:2' }))
        .batch,
    ).not.toBeNull();
    await runBatch();
    expect(state(fresh)).toMatchObject({ state: 'applied' });
    expect(calibreRecord(env.lib, id)!.identifiers).toEqual({ ...now, natively: 'n1' });
    // The restore row is another analysis: planned on its own, and set aside too.
    await env.index();
    expect(
      (await env.service.batches.stage4.plan(env.libraryId(), { analysisId: 'wrong-volume:3' }))
        .batch,
    ).toBeNull();
    expect(state(restored)).toMatchObject({ state: 'skipped' });
    // Every card's "never again" check refuses it too.
    expect(repairRemoved(env.cleanupDb, env.libraryId(), uuid)('isbn', WRONG_ISBN)).toBe(true);
    expect(repairRemoved(env.cleanupDb, env.libraryId(), uuid)('natively', 'n1')).toBe(false);
  });

  it('a pass may put back what it took off itself, or a proven restore of another pass', () => {
    const db = env.cleanupDb;
    const lib = env.libraryId();
    const row = (
      o: object,
      n: object,
      aid: string,
      state: string,
      ev = '{}',
      by: string | null = null,
    ) =>
      db
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
             evidence_json, class, review_reason, state, analysis_id, decided_by, created_at, updated_at)
           VALUES (4, ?, 7, 'u7', 'identifiers', ?, ?, 'x', ?, 'auto', NULL, ?, ?, ?, 1, 1)`,
        )
        .run(lib, JSON.stringify(o), JSON.stringify(n), ev, state, aid, by);
    row({ bookmeter: 'A' }, { bookmeter: 'B' }, 'bookmeter-listing:4', 'applied');
    row({ isbn: 'I' }, {}, 'wrong-volume:2', 'applied');
    const change = (n: object, aid: string, ev = '{}', by: string | null = null) => ({
      library_id: lib,
      calibre_uuid: 'u7',
      old_json: JSON.stringify({ bookmeter: 'B' }),
      new_json: JSON.stringify(n),
      evidence_json: ev,
      analysis_id: aid,
      decided_by: by,
    });
    expect(putsBack(db, change({ bookmeter: 'A' }, 'bookmeter-listing:new:9'))).toBe(false);
    expect(putsBack(db, change({ bookmeter: 'A' }, 'bookmeter-more:new:3'))).toBe(true);
    expect(putsBack(db, change({ bookmeter: 'B', isbn: 'I' }, 'series-links:5'))).toBe(true);
    expect(
      putsBack(db, change({ bookmeter: 'B', isbn: 'I' }, 'wrong-volume:3', '{"restored":1}')),
    ).toBe(false);
    expect(putsBack(db, change({ bookmeter: 'B', isbn: 'I' }, 'x', '{}', 'you'))).toBe(false);
    expect(putsBack(db, change({ bookmeter: 'B', isbn: 'J' }, 'series-links:5'))).toBe(false);
    // An undone removal no longer counts.
    db.prepare(
      `UPDATE proposed_changes SET state = 'undone' WHERE analysis_id = 'wrong-volume:2'`,
    ).run();
    expect(putsBack(db, change({ bookmeter: 'B', isbn: 'I' }, 'series-links:5'))).toBe(false);
  });

  it("leaves a value no longer held, a book without an EPUB, the user's field, an open change and an earlier run's", () => {
    const one = (values: Record<string, string>, epub = true) =>
      planRepairs(
        env.cleanupDb,
        env.libraryId(),
        [{ calibreId: id, key: 'isbn', value: WRONG_ISBN, next: '', proof: 'p' }],
        () => ({ uuid, calibreId: id, identifiers: values, publisher: null, epub }),
        AID,
      )[0].outcome;
    expect(one({ isbn: '9784000000000' })).toBe('changed');
    expect(one(HELD)).toBe('proposed');
    // A book without an EPUB waits for one: the write path writes no such book.
    expect(one(HELD, false)).toBe('noepub');
    const open = env.cleanupDb
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', '{}', '{}', 'x', '{}', 'auto', NULL, 'proposed', 'link-discovery:1', 1, 1)`,
      )
      .run(env.libraryId(), id, uuid).lastInsertRowid;
    expect(one(HELD)).toBe('held');
    env.cleanupDb.prepare('DELETE FROM proposed_changes WHERE id = ?').run(open);
    const earlier = (old: Record<string, string>, next: Record<string, string>) =>
      env.cleanupDb
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
             evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
           VALUES (2, ?, ?, ?, 'identifiers', ?, ?, 'data-repair', '{}', 'auto', NULL, 'undone', ?, 1, 1)`,
        )
        .run(
          env.libraryId(),
          id,
          uuid,
          JSON.stringify(old),
          JSON.stringify(next),
          dataRepairAnalysisId(7),
        );
    // An earlier repair of another value of the field does not hold this one.
    earlier({ ...HELD, natively: 'abc' }, HELD);
    expect(one(HELD)).toBe('proposed');
    // One that took this very value off (then undone): never taken again.
    earlier(HELD, {});
    expect(one(HELD)).toBe('done');
    env.cleanupDb
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since, change_id)
         VALUES (?, ?, 'identifiers', '{}', 'edit', 1, NULL)`,
      )
      .run(env.libraryId(), uuid);
    expect(one(HELD)).toBe('yours');
  });

  // 2026-12-23: the title sort and author sort readings a stage-2/4 write replaced (D5).
  const libSql = (sql: string, ...args: unknown[]) => {
    const db = new Database(path.join(env.lib.dir, 'metadata.db'));
    try {
      return db.prepare(sql).run(...args);
    } finally {
      db.close();
    }
  };
  const sorts = (calibreId: number) => {
    const db = new Database(path.join(env.lib.dir, 'metadata.db'), { readonly: true });
    try {
      return db.prepare('SELECT sort, author_sort FROM books WHERE id = ?').get(calibreId);
    } finally {
      db.close();
    }
  };
  const sortBook = (calibreId: number): RepairBook | null => {
    const r = calibreRecord(env.lib, calibreId);
    if (!r) return null;
    const s = sorts(calibreId) as { sort: string; author_sort: string };
    return {
      uuid: calibreId === id ? uuid : 'other',
      calibreId,
      identifiers: r.identifiers,
      publisher: r.publisher,
      epub: true,
      title: r.title,
      titleSort: s.sort,
      authors: r.authors,
      authorSort: s.author_sort,
    };
  };

  it('puts a lost title sort and author sort reading back through stage 2, with Undo', async () => {
    // As stage 2 left it: the defaults in place of the publisher's readings.
    libSql('UPDATE books SET sort = ?, author_sort = ? WHERE id = ?', '漫画の本 1', '作者', id);
    await env.index();
    const rows = () =>
      parseRepairList(
        list([
          ['jl', String(id), '漫画の本 1', 'sort', '漫画の本 1', 'マンガノホン001', 'record'],
          ['jl', String(id), '作者', 'author_sort', '作者', 'サクシャ', 'record'],
        ]),
        'jl',
      );
    const plans = planRepairs(env.cleanupDb, env.libraryId(), rows(), sortBook, AID);
    expect(plans.map((p) => [p.field, p.outcome, p.old, p.next])).toEqual([
      ['sort', 'proposed', '漫画の本 1', 'マンガノホン001'],
      ['author_sort', 'proposed', '作者', 'サクシャ'],
    ]);
    expect(proposeRepairs(env.cleanupDb, env.libraryId(), plans, AID)).toBe(2);
    const first = await writeNextRepair(deps(), env.libraryId());
    expect(first.batch).not.toBeNull();
    await runBatch();
    expect(sorts(id)).toEqual({ sort: 'マンガノホン001', author_sort: 'サクシャ' });
    expect(calibreRecord(env.lib, id)).toMatchObject({ title: '漫画の本 1', authors: ['作者'] });
    expect(repairCounts(env.cleanupDb, env.libraryId(), AID)).toEqual({ applied: 2 });
    await env.index();
    expect(
      planRepairs(env.cleanupDb, env.libraryId(), rows(), sortBook, AID).map((p) => p.outcome),
    ).toEqual(['changed', 'changed']);
    await env.service.batches.undo(first.batch!);
    await runBatch();
    expect(sorts(id)).toEqual({ sort: '漫画の本 1', author_sort: '作者' });
  });

  it('puts a reading back only for the title or authors it reads, over the default it replaced', async () => {
    libSql('UPDATE books SET sort = ?, author_sort = ? WHERE id = ?', '漫画の本 1', '作者', id);
    const one = (row: string[], book = sortBook) =>
      planRepairs(env.cleanupDb, env.libraryId(), parseRepairList(list([row]), 'jl'), book, AID)[0]
        .outcome;
    const r = (holds: string, key: string, value: string, next: string) => [
      'jl',
      String(id),
      holds,
      key,
      value,
      next,
      'p',
    ];
    expect(one(r('漫画の本 1', 'sort', '漫画の本 1', 'マンガノホン001'))).toBe('proposed');
    // The title changed since (another book's reading now), or the sort is no longer the default.
    expect(one(r('漫画の本 2', 'sort', '漫画の本 1', 'マンガノホン001'))).toBe('changed');
    expect(one(r('漫画の本 1', 'sort', '別の値', 'マンガノホン001'))).toBe('changed');
    // Not a reading, or one that doesn't read the title's kana.
    expect(one(r('漫画の本 1', 'sort', '漫画の本 1', '漫画の本 (文庫)'))).toBe('changed');
    libSql('UPDATE books SET title = ?, sort = ? WHERE id = ?', 'まんがの本 1', 'まんがの本 1', id);
    expect(one(r('まんがの本 1', 'sort', 'まんがの本 1', 'ベツノホン001'))).toBe('changed');
    expect(one(r('まんがの本 1', 'sort', 'まんがの本 1', 'マンガノホン001'))).toBe('proposed');
    // Authors: one reading part per author, the same people.
    expect(one(r('作者', 'author_sort', '作者', 'サクシャ & ベツジン'))).toBe('changed');
    expect(one(r('別人', 'author_sort', '作者', 'サクシャ'))).toBe('changed');
    // An open title change would rewrite the sort: held until it is decided.
    env.cleanupDb
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'title', '"まんがの本 1"', '"まんがの本 第1巻"', 'x', '{}', 'auto', NULL, 'proposed', 'a4', 1, 1)`,
      )
      .run(env.libraryId(), id, uuid);
    expect(one(r('まんがの本 1', 'sort', 'まんがの本 1', 'マンガノホン001'))).toBe('held');
    // The user's title is theirs, its sort with it.
    env.cleanupDb
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since, change_id)
         VALUES (?, ?, 'title', '"まんがの本 1"', 'edit', 1, NULL)`,
      )
      .run(env.libraryId(), uuid);
    expect(one(r('まんがの本 1', 'sort', 'まんがの本 1', 'マンガノホン001'))).toBe('yours');
    expect(() => parseRepairList(list([['jl', '1', '', 'sort', 'a', 'アイ', 'p']]), 'jl')).toThrow(
      /names the title/,
    );
    expect(() =>
      parseRepairList(list([['jl', '1', 't', 'author_sort', 'a', '', 'p']]), 'jl'),
    ).toThrow(/replaced/);
  });

  it("a stage's cosmetic title or authors write keeps the reading; a real change follows the default", async () => {
    const W = String.fromCharCode(0x3000);
    // A: ２ -> 2 and 作(full-width space)者 -> 作者 (the same work and person); B: a new title and new people.
    const b = id + 1;
    libSql(
      'UPDATE books SET title = ?, sort = ?, author_sort = ? WHERE id = ?',
      `漫画の本${W}１`,
      'マンガノホン001',
      'サクシャ',
      id,
    );
    libSql(
      'UPDATE books SET title = ?, sort = ?, author_sort = ? WHERE id = ?',
      '棚の本 0',
      'タナノホン000',
      'タナノサクシャ',
      b,
    );
    libSql("UPDATE authors SET name = ? WHERE name = '作者'", `作${W}者`);
    await env.index();
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'), { readonly: true });
    const bUuid = (meta.prepare('SELECT uuid FROM books WHERE id = ?').get(b) as { uuid: string })
      .uuid;
    meta.close();
    const ins = env.cleanupDb.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
         evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (2, ?, ?, ?, ?, ?, ?, 'file', ?, 'auto', NULL, 'proposed', 'a2', 1, 1)`,
    );
    const title = (cid: number, u: string, from: string, to: string, sort: string) =>
      ins.run(
        env.libraryId(),
        cid,
        u,
        'title',
        JSON.stringify(from),
        JSON.stringify(to),
        JSON.stringify({ extra: { sort: { old: sort, new: to } } }),
      );
    const authors = (cid: number, u: string, from: string[], to: string[], sort: string) =>
      ins.run(
        env.libraryId(),
        cid,
        u,
        'authors',
        JSON.stringify(from),
        JSON.stringify(to),
        JSON.stringify({ extra: { author_sort: { old: sort, new: '' } } }),
      );
    title(id, uuid, `漫画の本${W}１`, '漫画の本 1', 'マンガノホン001');
    authors(id, uuid, [`作${W}者`], ['作者'], 'サクシャ');
    title(b, bUuid, '棚の本 0', '別の題名', 'タナノホン000');
    authors(b, bUuid, ['棚の作者'], ['別の作者'], 'タナノサクシャ');
    const plan = await env.service.batches.stage2.plan(env.libraryId());
    expect(plan.batch).not.toBeNull();
    await runBatch();
    expect(calibreRecord(env.lib, id)).toMatchObject({ title: '漫画の本 1', authors: ['作者'] });
    // Before: sort 漫画の本 1 and author sort 作者 (the readings lost).
    expect(sorts(id)).toEqual({ sort: 'マンガノホン001', author_sort: 'サクシャ' });
    expect(calibreRecord(env.lib, b)).toMatchObject({ title: '別の題名', authors: ['別の作者'] });
    expect(sorts(b)).toEqual({ sort: '別の題名', author_sort: '別の作者' });
    // Undo puts back what Calibre had, the reading with the old title.
    await env.service.batches.undo(plan.batch!.id);
    await runBatch();
    expect(calibreRecord(env.lib, id)).toMatchObject({ title: `漫画の本${W}１` });
    expect(sorts(id)).toEqual({ sort: 'マンガノホン001', author_sort: 'サクシャ' });
    expect(sorts(b)).toEqual({ sort: 'タナノホン000', author_sort: 'タナノサクシャ' });
  });

  it('puts a book on its own number of its series through stage 2, with Undo', async () => {
    const row = (value: string, next: string) =>
      parseRepairList(list([['jl', String(id), '漫画の本 1', 'series', value, next, 'BW']]), 'jl');
    expect(() => row('本 6', '本 #16')).toThrow('a series row reads');
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'));
    meta.prepare("INSERT INTO series (id, name, sort) VALUES (900, '漫画の本', '漫画の本')").run();
    meta.prepare('INSERT INTO books_series_link (book, series) VALUES (?, 900)').run(id);
    meta.prepare('UPDATE books SET series_index = 6 WHERE id = ?').run(id);
    meta.close();
    await env.index();
    // The series put in by hand here is an edit made in Calibre: yours. The library's is not.
    new ChangeAttribution({ cleanup: env.cleanupDb, main: env.db }).drain();
    env.cleanupDb.prepare('DELETE FROM user_fields').run();
    const plan = (value: string, next: string) =>
      planRepairs(env.cleanupDb, env.libraryId(), row(value, next), bookOf, AID);
    expect(plan('漫画の本 #5', '漫画の本 #16')[0].outcome).toBe('changed');
    proposeRepairs(env.cleanupDb, env.libraryId(), plan('漫画の本 #6', '漫画の本 #16'), AID);
    const first = await writeNextRepair(deps(), env.libraryId());
    expect(first.batch).not.toBeNull();
    await runBatch();
    expect(seriesOf(id)).toEqual({ name: '漫画の本', index: 16 });
    await env.index();
    await env.service.batches.undo(first.batch!);
    await runBatch();
    expect(seriesOf(id)).toEqual({ name: '漫画の本', index: 6 });
    // A later run never does an undone repair again.
    const again = dataRepairAnalysisId(2);
    expect(
      planRepairs(
        env.cleanupDb,
        env.libraryId(),
        row('漫画の本 #6', '漫画の本 #16'),
        bookOf,
        again,
      )[0].outcome,
    ).toBe('done');
  });

  it('reads only a list with its header and whole rows', () => {
    expect(() => parseRepairList('id\tkey\n1\tisbn', 'jl')).toThrow(/first row/);
    expect(() => parseRepairList(list([['jl', 'x', 't', 'isbn', '1', '', 'p']]), 'jl')).toThrow(
      /no book id/,
    );
    expect(() =>
      parseRepairList(list([['jl', '1', 't', 'publisher', 'A', '', 'p']]), 'jl'),
    ).toThrow(/replaced/);
    expect(items()).toHaveLength(2);
  });
});
