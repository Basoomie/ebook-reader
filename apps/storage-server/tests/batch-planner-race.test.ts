// One batch per set of changes, however many planners run at once (2026-12-04, manga-library:
// stage 4's round runs on every fetch answer, each planner checked for an open batch, then read
// the snapshot for seconds, then planned: 94 batches of the same 248 changes). And the start's
// repair of what that left: the never-claimed copies removed, every change pointing at the batch
// that holds it.
import Database from 'better-sqlite3';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { updateStage } from '../src/cleanup/stages';
import { type CleanupEnv, makeCleanupEnv } from './helpers/cleanup-env';
import { addStage2Tables, makeMetaEpub } from './helpers/stage2-fixture';

describe('batch planners racing each other', () => {
  let env: CleanupEnv;
  let books: number[];

  beforeEach(async () => {
    const made = await makeCleanupEnv({ leaseSeconds: 3600 });
    env = made.env;
    addStage2Tables(env.lib);
    books = [];
    for (let i = 0; i < 6; i++)
      books.push(
        await env.lib.addBook({
          title: `本 ${i}`,
          authors: ['作者'],
          cover: 'none',
          comments: `古いあらすじ ${i}`,
          epub: makeMetaEpub({ title: `本 ${i}`, creators: [{ name: '作者', role: 'aut' }] }),
        }),
      );
    await made.setup();
    updateStage(env.cleanupDb, env.libraryId(), 4, {
      progress: { analysisId: 'a4', phase: 'done', libraryId: env.libraryId() } as Record<
        string,
        unknown
      >,
    });
    const meta = new Database(path.join(env.lib.dir, 'metadata.db'), { readonly: true });
    const uuid = (id: number) =>
      (meta.prepare('SELECT uuid FROM books WHERE id = ?').get(id) as { uuid: string }).uuid;
    const put = env.cleanupDb.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
         evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, 'description', ?, ?, 'amazon-asin', '{}', 'auto', NULL, 'proposed', 'a4', 1, 1)`,
    );
    books.forEach((id, i) =>
      put.run(
        env.libraryId(),
        id,
        uuid(id),
        JSON.stringify(`古いあらすじ ${i}`),
        JSON.stringify(`新しいあらすじ ${i}`),
      ),
    );
    meta.close();
  });

  afterEach(async () => {
    await env.close();
  });

  const batchRows = () =>
    env.cleanupDb
      .prepare(`SELECT id, state FROM batches WHERE kind = 'apply' ORDER BY created_at, rowid`)
      .all() as { id: string; state: string }[];

  it('plans one batch when many planners run at once', async () => {
    const plans = await Promise.all(
      Array.from({ length: 8 }, () => env.service.batches.stage4.plan(env.libraryId())),
    );
    const made = plans.filter((p) => p.batch);
    expect(made).toHaveLength(1);
    expect(batchRows()).toHaveLength(1);
    const items = env.cleanupDb
      .prepare('SELECT change_id, COUNT(*) AS n FROM batch_items GROUP BY change_id')
      .all() as { change_id: number; n: number }[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((r) => r.n === 1)).toBe(true);
    const queued = env.cleanupDb
      .prepare(`SELECT DISTINCT batch_id FROM proposed_changes WHERE state = 'queued'`)
      .all() as { batch_id: string }[];
    expect(queued).toEqual([{ batch_id: made[0].batch!.id }]);
    // Planned again while it is open: nothing.
    expect((await env.service.batches.stage4.plan(env.libraryId())).batch).toBeNull();
  });

  it('never queues a change that is no longer a proposal', () => {
    const ids = (
      env.cleanupDb.prepare('SELECT id FROM proposed_changes ORDER BY id').all() as {
        id: number;
      }[]
    ).map((r) => r.id);
    env.cleanupDb.prepare(`UPDATE proposed_changes SET state = 'kept' WHERE id = ?`).run(ids[0]);
    const made = env.service.batches.createApplyBatch(4, env.libraryId(), ids);
    expect(made.batch?.itemCount).toBe(ids.length - 1);
    // The backstop: another apply batch beside an open one is refused, and so is a change
    // already queued.
    expect(() => env.service.batches.createBatch(4, env.libraryId(), 'apply', null, ids)).toThrow(
      /Another batch is open/,
    );
    expect(env.service.batches.createApplyBatch(4, env.libraryId(), ids).batch).toBeNull();
    expect(batchRows()).toHaveLength(1);
  });

  it('removes the never-claimed copies the race left and re-points their changes', () => {
    const ids = (
      env.cleanupDb.prepare('SELECT id FROM proposed_changes ORDER BY id').all() as {
        id: number;
      }[]
    ).map((r) => r.id);
    // What the race left: the first batch claimed and part written, then copies of it planned
    // (each copy pointed the changes at itself), plus a copy holding one change nobody else has.
    const lib = env.libraryId();
    const mk = env.cleanupDb.prepare(
      `INSERT INTO batches (id, stage, library_id, kind, state, item_count, created_at, claimed_at, updated_at)
       VALUES (?, 4, ?, 'apply', ?, ?, ?, ?, ?)`,
    );
    const item = env.cleanupDb.prepare(
      `INSERT INTO batch_items (batch_id, change_id, position, state, updated_at) VALUES (?, ?, ?, ?, 1)`,
    );
    const first = ids.slice(0, 5);
    mk.run('first', lib, 'claimed', first.length, 10, 11, 11);
    first.forEach((cid, i) => item.run('first', cid, i, i < 2 ? 'written' : 'pending'));
    for (const [n, id] of ['dup1', 'dup2', 'dup3'].entries()) {
      mk.run(id, lib, 'planned', first.length, 20 + n, null, 20 + n);
      first.forEach((cid, i) => item.run(id, cid, i, 'pending'));
    }
    mk.run('dupmore', lib, 'planned', ids.length, 30, null, 30);
    ids.forEach((cid, i) => item.run('dupmore', cid, i, 'pending'));
    const set = env.cleanupDb.prepare(
      'UPDATE proposed_changes SET state = ?, batch_id = ? WHERE id = ?',
    );
    ids.forEach((cid, i) => set.run(i < 2 ? 'applied' : 'queued', 'dupmore', cid));

    const r = env.service.batches.repairDuplicateBatches();
    expect(r.removed.sort()).toEqual(['dup1', 'dup2', 'dup3', 'dupmore']);
    expect(batchRows()).toEqual([{ id: 'first', state: 'claimed' }]);
    expect(
      env.cleanupDb
        .prepare(`SELECT COUNT(*) AS n FROM batch_items WHERE batch_id <> 'first'`)
        .get(),
    ).toEqual({ n: 0 });
    const pc = env.cleanupDb
      .prepare('SELECT id, state, batch_id FROM proposed_changes ORDER BY id')
      .all() as { id: number; state: string; batch_id: string | null }[];
    expect(pc.slice(0, 2).map((p) => [p.state, p.batch_id])).toEqual([
      ['applied', 'first'],
      ['applied', 'first'],
    ]);
    expect(pc.slice(2, 5).every((p) => p.state === 'queued' && p.batch_id === 'first')).toBe(true);
    // The change only the removed copy held is a proposal again.
    expect(pc[5]).toMatchObject({ state: 'proposed', batch_id: null });
    const counts = env.cleanupDb
      .prepare(
        'SELECT state, n FROM batch_item_counts WHERE batch_id = ? AND n <> 0 ORDER BY state',
      )
      .all('first');
    expect(counts).toEqual([
      { state: 'pending', n: 3 },
      { state: 'written', n: 2 },
    ]);
    // Nothing left to repair; a batch someone claimed is never removed.
    expect(env.service.batches.repairDuplicateBatches().removed).toEqual([]);
  });
});
