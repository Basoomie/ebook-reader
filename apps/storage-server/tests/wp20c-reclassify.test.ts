/**
 * WP20c (2026-11-17): a finished stage-3 analysis is classified again when the limits change,
 * without reading any book again; the review's decisions (cli cleanup decide 3) become
 * removals marked as Claude's, with their reason and the file facts the batch check needs, and
 * never replace a decision you made on the page.
 */
import fs from 'fs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runSteps, runStepsSliced } from '../src/cleanup/slices';
import { snapshotFile } from '../src/calibre/indexer';
import { COUNTER_BUNDLE } from '../src/counts/counter-bundle';
import { InProcessReader, type Stage3Reader } from '../src/counts/book-text-worker';
import type { BookTextModule } from '../src/cleanup/stage3-work';
import { STAGE3_WAITING_SQL, recordReviewDecisions, stage3RulesKey } from '../src/cleanup/stage3';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { chaptersOf, fakeText, makeTextEpub } from './helpers/stage3-fixture';
import { until } from './helpers/wait';

const IMPORT = { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(COUNTER_BUNDLE) as BookTextModule;

class CountingReader implements Stage3Reader {
  texts = 0;
  private readonly inner = new InProcessReader(bundle, IMPORT);
  text(file: string) {
    this.texts++;
    return this.inner.text(file);
  }
  compare(...args: Parameters<Stage3Reader['compare']>) {
    return this.inner.compare(...args);
  }
  index(req: Parameters<Stage3Reader['index']>[0]) {
    return this.inner.index(req);
  }
  close() {}
}

describe('stage 3: classified again, and the review decisions', () => {
  let env: CleanupEnv;
  let user: string;
  let ids: Record<string, number>;
  const reader = new CountingReader();
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    const made = await makeCleanupEnv({ service: { stage3Reader: reader, counterBuild: 'test' } });
    env = made.env;
    const add = (title: string, chapters: string[]) =>
      env.lib.addBook({ title, authors: ['作者'], epub: makeTextEpub({ title, chapters }) });
    const c = chaptersOf(3);
    // 1,000 extra characters inside each of the 6 chapters: about 2.7 % of the copy.
    const commentary = c.map(
      (ch, i) => ch.slice(0, 3000) + fakeText(77_000 + i, 1000) + ch.slice(3000),
    );
    ids = {
      A1: await add('A', chaptersOf(1)),
      A2: await add('A', chaptersOf(1)),
      C1: await add('C', c),
      C2: await add('C 解説付き', commentary),
      E1: await add('E', chaptersOf(5)),
      E2: await add('E', chaptersOf(5)),
      E3: await add('E', chaptersOf(5)),
    };
    await made.setup();
    user = env.userToken();
  });

  afterAll(async () => {
    await env?.close();
  });

  async function settle() {
    return until("stage 3's analysis ready or failed, nothing left to reclassify", async () => {
      await env.service.tick();
      const st = getStage(env.cleanupDb, env.libraryId(), 3).state;
      const p = env.service.analysis3?.progress();
      return (st === 'ready' || st === 'failed') && p && !env.service.analysis3!.needsReclassify(p)
        ? st
        : null;
    });
  }
  const pair = (x: string, y: string) =>
    env.cleanupDb
      .prepare('SELECT * FROM content_pairs WHERE a_id = ? AND b_id = ? ORDER BY id DESC LIMIT 1')
      .get(Math.min(ids[x], ids[y]), Math.max(ids[x], ids[y])) as {
      id: number;
      a_uuid: string;
      b_uuid: string;
      class: string;
      rule: string;
      reason: string;
    };
  const removals = () =>
    (
      env.cleanupDb
        .prepare(
          "SELECT calibre_id, decided_by, evidence_json FROM proposed_changes WHERE stage = 3 AND state = 'proposed' ORDER BY calibre_id",
        )
        .all() as { calibre_id: number; decided_by: string | null; evidence_json: string }[]
    ).map((r) => ({ id: r.calibre_id, by: r.decided_by, ev: JSON.parse(r.evidence_json) }));

  it('the limits change: the pairs are classified again, no book read again', async () => {
    await request(env.app)
      .put('/api/v1/cleanup/stages/3')
      .set(auth(user))
      .send({ mode: 'analyse' })
      .expect(200);
    expect(await settle()).toBe('ready');
    expect(pair('C1', 'C2').rule).toBe('spread_unset');
    const reads = reader.texts;
    const qualityAt = () =>
      env.cleanupDb
        .prepare(
          'SELECT calibre_id, quality_at FROM text_facts WHERE sha256 IS NOT NULL ORDER BY calibre_id',
        )
        .all();
    const pictureFacts = qualityAt();
    expect(pictureFacts.length).toBeGreaterThan(0);
    const p0 = env.service.analysis3!.progress()!;
    expect(p0.rulesKey).toBe(stage3RulesKey(getSettings(env.cleanupDb).duplicates));

    const settings = getSettings(env.cleanupDb);
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({ duplicates: { ...settings.duplicates, spreadIgnore: 0.01, spreadKeepBoth: 0.02 } })
      .expect(200);
    expect(await settle()).toBe('ready');
    const c = pair('C1', 'C2');
    expect([c.class, c.rule]).toEqual(['keep_both', 'spread_keep_both']);
    expect(reader.texts).toBe(reads);
    // Books that had picture facts were not read again (only books without them are).
    const after = new Map(qualityAt().map((r: any) => [r.calibre_id, r.quality_at]));
    for (const r of pictureFacts as { calibre_id: number; quality_at: number }[])
      expect(after.get(r.calibre_id)).toBe(r.quality_at);
    const p1 = env.service.analysis3!.progress()!;
    expect(p1.analysisId).toBe(p0.analysisId);
    expect(p1.error).toBeNull();
    // Same text pairs still give their removals.
    // Tied copies: the older record stays.
    expect(removals().map((r) => r.id)).toEqual([ids.A2, ids.E2, ids.E3].sort((x, y) => x - y));

    // Back to "review" for the next test.
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({ duplicates: { ...settings.duplicates, spreadIgnore: null, spreadKeepBoth: null } })
      .expect(200);
    expect(await settle()).toBe('ready');
    expect(pair('C1', 'C2').rule).toBe('spread_unset');
  });

  it("the review's decisions: removals marked as Claude's, with the reason and the file facts; yours stay", async () => {
    // You keep both copies of E on the page.
    const e = pair('E1', 'E2');
    await request(env.app)
      .post(`/api/v1/cleanup/stage3/pairs/${e.id}`)
      .set(auth(user))
      .send({ decision: 'keep_both' })
      .expect(200);
    expect(await settle()).toBe('ready');

    const c = pair('C1', 'C2');
    const waitingIds = () =>
      env.service.stage3Pairs(null, 'review', { limit: 1000 }).items.map((x) => x.id as number);
    expect(waitingIds()).toContain(c.id);
    // A pair whose copy the cleanup removed (in favour of a third copy) leaves nothing to decide;
    // an Undo brings it back (2026-11-17: 365 such pairs were still counted). Each lookup is an
    // index search, not a scan per pair.
    const removal = env.cleanupDb
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, source,
           class, state, analysis_id, created_at, updated_at)
         SELECT 3, library_id, a_id, a_uuid, 'book', 'test', 'auto', 'applied', 'other', 0, 0
         FROM content_pairs WHERE id = ?`,
      )
      .run(c.id).lastInsertRowid;
    expect(waitingIds()).not.toContain(c.id);
    env.cleanupDb.prepare("UPDATE proposed_changes SET state = 'undone' WHERE id = ?").run(removal);
    expect(waitingIds()).toContain(c.id);
    env.cleanupDb.prepare('DELETE FROM proposed_changes WHERE id = ?').run(removal);
    const plan = (
      env.cleanupDb
        .prepare(
          `EXPLAIN QUERY PLAN SELECT p.id FROM content_pairs p WHERE p.analysis_id = ? AND ${STAGE3_WAITING_SQL}`,
        )
        .all('x') as { detail: string }[]
    ).map((r) => r.detail);
    expect(plan.filter((d) => /^SCAN/.test(d))).toEqual([]);
    expect(plan.filter((d) => /pair_decisions/.test(d))).toHaveLength(2);
    // Never through every change of a book, and the pairs from their own index alone: 83,000
    // pages a look at the live size otherwise (2026-12-29).
    expect(plan.filter((d) => /proposed_changes_book_removed/.test(d))).toHaveLength(2);
    expect(plan.filter((d) => /COVERING INDEX content_pairs_waiting/.test(d))).toHaveLength(1);
    const note = 'Same book; the copy with commentary has everything the other has';
    const out = recordReviewDecisions(env.cleanupDb, env.libraryId(), {
      decisions: [
        { aUuid: c.a_uuid, bUuid: c.b_uuid, decision: 'remove_a', note },
        { aUuid: e.a_uuid, bUuid: e.b_uuid, decision: 'remove_a', note: 'should not apply' },
      ],
    });
    expect(out).toMatchObject({ ok: true, recorded: 1, keptYours: 1 });
    expect(await settle()).toBe('ready');

    const r = removals();
    const cRemoved = r.find((x) => x.id === ids.C1)!;
    expect(cRemoved).toBeTruthy();
    expect(cRemoved.by).toBe('claude');
    expect(cRemoved.ev.stage3.decidedBy).toBe('claude');
    expect(cRemoved.ev.stage3.decisionNote).toBe(note);
    expect(cRemoved.ev.stage3.byUser).toBe(false);
    // The batch check compares both files with these hashes.
    expect(cRemoved.ev.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(cRemoved.ev.kept.sha256).toMatch(/^[0-9a-f]{64}$/);
    // Your keep-both on E stays.
    expect(r.some((x) => x.id === ids.E1 || x.id === ids.E2)).toBe(false);
    expect(pair('E1', 'E2').class).toBe('keep_both');
    // A decided removal keeps its class "review" but no longer waits: the page's count and its
    // review list leave it out, and agree (2026-11-17: the count included decided pairs).
    expect(pair('C1', 'C2').class).toBe('review');
    expect(waitingIds()).not.toContain(c.id);
    expect(env.service.analysis3!.progress()!.review).toBe(
      env.service.stage3Pairs(null, 'review').total,
    );

    // No single winner in E's set (you keep E1 and E2 both), but E3 loses to both: it goes, in
    // favour of E1 (2026-11-17: 78 such sets kept every copy).
    const e3 = r.find((x) => x.id === ids.E3)!;
    expect(e3).toBeTruthy();
    expect(e3.ev.kept.calibreId).toBe(ids.E1);
    expect(e3.ev.stage3.pairId).toBe(pair('E1', 'E3').id);
    const withoutKeeper = env.service.analysis3!.progress()!.setsWithoutKeeper;
    expect(withoutKeeper).toBeGreaterThan(0);

    // E1 leaves Calibre by hand: its pairs stay out of the sets (as a pair that can't be compared
    // it made the set look undecided), so E3 now goes in favour of E2.
    env.lib.removeBook(ids.E1);
    await env.index();
    const p = env.service.analysis3!.progress()!;
    env.cleanupDb
      .prepare('UPDATE stages SET progress_json = ? WHERE stage = 3')
      .run(JSON.stringify({ ...p, rulesKey: null }));
    expect(await settle()).toBe('ready');
    const again = removals();
    expect(again.find((x) => x.id === ids.E3)?.ev.kept.calibreId).toBe(ids.E2);
    expect(again.some((x) => x.id === ids.E2 || x.id === ids.E1)).toBe(false);
    expect(env.service.analysis3!.progress()!.setsWithoutKeeper).toBeLessThan(withoutKeeper);
  });

  it('settings changed while the copy choice was pending: the classes follow the new settings (2026-11-17)', async () => {
    // As on the NAS: classes made with the old settings, the copy choice still to run, then
    // the new limits saved.
    const settings = getSettings(env.cleanupDb);
    expect(pair('C1', 'C2').rule).toBe('spread_unset');
    const p = env.service.analysis3!.progress()!;
    env.cleanupDb
      .prepare("UPDATE stages SET state = 'analysing', progress_json = ? WHERE stage = 3")
      .run(JSON.stringify({ ...p, phase: 'group', finishedAt: null }));
    env.cleanupDb
      .prepare("UPDATE settings SET value_json = ? WHERE key = 'duplicates'")
      .run(JSON.stringify({ ...settings.duplicates, spreadIgnore: 0.01, spreadKeepBoth: 0.02 }));
    expect(await settle()).toBe('ready');
    expect(pair('C1', 'C2').rule).toBe('spread_keep_both');
    // Back to the earlier settings for the tests after this one.
    await request(env.app)
      .put('/api/v1/cleanup/settings')
      .set(auth(user))
      .send({ duplicates: { ...settings.duplicates } })
      .expect(200);
    expect(await settle()).toBe('ready');
  });

  it("the page's lists have a new copy of the library read in slices before they answer", async () => {
    const lib = env.libraryId();
    const stage3 = env.service.analysis3!;
    const stage4 = env.service.analysis4!;
    const file = snapshotFile(env.cacheDir, lib);
    const get = async (path: string) =>
      (await request(env.app).get(`/api/v1/cleanup/${path}`).set(auth(user)).expect(200)).body;
    const lists = ['stage3/pairs?view=duplicate', 'stage3/books?view=omnibus'];
    const before = await Promise.all(lists.map(get));
    expect(before[0].total).toBeGreaterThan(0);

    // The indexer wrote the copy again: every held list of books is out of date.
    const at = new Date(Date.now() + 5000);
    fs.utimesSync(file, at, at);
    const sliced = [vi.spyOn(stage3, 'loadBooksAsync'), vi.spyOn(stage4, 'loadSnapshotAsync')];
    // What a list's own (whole, synchronous) read would find held when it asks.
    const held: boolean[] = [];
    const books = stage3.loadBooks.bind(stage3);
    const snapshot = stage4.loadSnapshot.bind(stage4);
    const mtime = fs.statSync(file).mtimeMs;
    const inside = stage3 as unknown as { booksFor: string };
    const inside4 = stage4 as unknown as { snapshotMtime: number };
    const spies = [
      vi.spyOn(stage3, 'loadBooks').mockImplementation((id) => {
        held.push(inside.booksFor.includes(`|${mtime}|`));
        return books(id);
      }),
      vi.spyOn(stage4, 'loadSnapshot').mockImplementation((id) => {
        held.push(inside4.snapshotMtime === mtime);
        return snapshot(id);
      }),
    ];
    try {
      // Asked together, as the page does: one read for both of stage 3's lists.
      const [pairs, omnibus, editions] = await Promise.all(
        [...lists, 'shared-ids/editions?limit=1'].map(get),
      );
      expect([pairs, omnibus]).toEqual(before);
      expect(editions).toEqual({ total: 0, items: [] });
      expect(sliced.map((s) => s.mock.calls.length)).toEqual([1, 1]);
      expect(held.length).toBeGreaterThanOrEqual(3);
      expect(held).not.toContain(false);
    } finally {
      for (const s of [...sliced, ...spies]) s.mockRestore();
    }
  });

  it('the status answers only after the written books are counted in slices', async () => {
    const order: string[] = [];
    const ready = env.service.writtenBooksReady.bind(env.service);
    const status = env.service.stage4Status.bind(env.service);
    const spies = [
      vi.spyOn(env.service, 'writtenBooksReady').mockImplementation(async (l) => {
        await ready(l);
        order.push('counted');
      }),
      vi.spyOn(env.service, 'stage4Status').mockImplementation((...a) => {
        order.push('answered');
        return status(...a);
      }),
    ];
    try {
      const r = await request(env.app).get('/api/v1/cleanup/status').set(auth(user)).expect(200);
      expect(r.body.available).toBe(true);
      expect(order).toEqual(['counted', 'answered']);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it('steps give the same answer at once and in turns, with a turn between them', async () => {
    const seen: string[] = [];
    function* steps() {
      for (const s of ['a', 'b', 'c']) {
        seen.push(s);
        yield;
      }
      return seen.join('');
    }
    expect(runSteps(steps())).toBe('abc');
    seen.length = 0;
    const sliced = runStepsSliced(steps(), { sliceMs: 0, onTurn: () => void seen.push('.') });
    expect(await sliced).toBe('a.b.c.');
    // The page's status and the one read at once say the same.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
      const lib = env.libraryId();
      expect(await env.service.statusSliced(lib)).toEqual(env.service.status(lib));
    } finally {
      now.mockRestore();
    }
  });

  it('a decisions file with a missing note or an unknown pair records nothing', () => {
    const c = pair('C1', 'C2');
    expect(
      recordReviewDecisions(env.cleanupDb, env.libraryId(), {
        decisions: [{ aUuid: c.a_uuid, bUuid: c.b_uuid, decision: 'keep_both', note: '' }],
      }).ok,
    ).toBe(false);
    expect(
      recordReviewDecisions(env.cleanupDb, env.libraryId(), {
        decisions: [{ aUuid: 'x', bUuid: 'y', decision: 'keep_both', note: 'n' }],
      }).ok,
    ).toBe(false);
    // The same pair twice, here once in each order: refused, nothing recorded.
    const before = env.cleanupDb.prepare('SELECT COUNT(*) AS n FROM pair_decisions').get();
    const twice = recordReviewDecisions(env.cleanupDb, env.libraryId(), {
      decisions: [
        { aUuid: c.a_uuid, bUuid: c.b_uuid, decision: 'keep_both', note: 'one' },
        { aUuid: c.b_uuid, bUuid: c.a_uuid, decision: 'remove_a', note: 'two' },
      ],
    });
    expect(twice).toMatchObject({ ok: false });
    expect(twice.message).toMatch(/repeat a pair.*decisions 0 and 1.*Nothing was recorded/);
    expect(env.cleanupDb.prepare('SELECT COUNT(*) AS n FROM pair_decisions').get()).toEqual(before);
  });
});
