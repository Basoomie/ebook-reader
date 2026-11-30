/**
 * Stage 3 rules 5 (2026-11-29): a preview or store-bonus copy is measured like any other pair.
 * Measured on japanese-library: of 112 pairs decided "never" from their titles alone, 23 were the
 * same text both ways (full books under a bonus or preview name, one bonus story under two
 * titles). The same text both ways (≥ superset) is decided as any two books; a real preview or
 * bonus stays "never". A finished analysis measures the pairs it had decided from their titles
 * (reclassify). Katakana ツキ marks an attached bonus (the TMW torrents' file names), and the new
 * arrivals store stage 3's own kind for a book they added, not the source name's.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { COUNTER_BUNDLE } from '../src/counts/counter-bundle';
import { InProcessReader, type Stage3Reader } from '../src/counts/book-text-worker';
import type { BookTextModule } from '../src/cleanup/stage3-work';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { saveLibraryText, type NewText } from '../src/cleanup/arrivals/compare';
import { calibreBookKind, editionKind } from '../src/cleanup/stage3-kinds';
import {
  classifyPair,
  DEFAULT_DUPLICATE_SETTINGS,
  type PairBook,
} from '../src/cleanup/stage3-rules';
import { getStage, pauseStage } from '../src/cleanup/stages';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { chaptersOf, fakeText, makeTextEpub } from './helpers/stage3-fixture';

const S = { ...DEFAULT_DUPLICATE_SETTINGS };
const book = (calibreId: number, kind: PairBook['kind'] = 'full', chars = 100_000): PairBook => ({
  calibreId,
  kind,
  chars,
});
const m = (aInB: number, bInA: number) => ({ aInB, bInA, extraA: null, extraB: null });

describe('rules 5: kinds', () => {
  it.each([
    // The TMW torrents' katakana file names (live, 2026-11-29).
    [
      'フツツカナアクジョデハゴザイマスガ002スウグウチョウソトリカエデントクテンショートストーリーツキ - 中村 颯希',
      'special',
    ],
    [
      'オトメゲームノハメツフラグシカナイアクヤクレイジョウニテンセイシテシマッタ…_ 15【トクテンショートストーリーツキ】 - 山口 悟',
      'special',
    ],
    // A name cut before ツキ still reads as a bonus story: the pair rule decides those.
    ['チョウナンカンダンジョン007デンシショセキゲンテイトクテンショートストーリーツ', 'bonus'],
    // Unchanged.
    ['『負けヒロインが多すぎる！8』購入特典 BOOK☆WALKER限定ショートストーリー', 'bonus'],
    ['ふつつかな悪女ではございますが: 2 雛宮蝶鼠とりかえ伝【特典SS付】', 'special'],
    ['人気配信者たちのマネージャーになったら【ショートストーリーツキ】', 'special'],
  ])('%s → %s', (title, kind) => {
    expect(editionKind([title]).kind).toBe(kind);
  });

  it("a Calibre book's kind reads its EPUB title, Calibre's title, its file name and the title before", () => {
    const b = {
      title: 'ふつつかな悪女ではございますが: 2',
      filePath: 'A/B (1)/ふつつか - 中村.epub',
    };
    expect(calibreBookKind(null, b).kind).toBe('full');
    expect(calibreBookKind('ふつつか【特典SS付】', b).kind).toBe('special');
    expect(calibreBookKind(null, b, 'ふつつか【試し読み】').kind).toBe('sample');
    expect(
      calibreBookKind(null, {
        title: 'x',
        filePath: 'A/x (2)/x 購入特典ショートストーリー - y.epub',
      }).kind,
    ).toBe('bonus');
  });
});

describe('rules 5: the pair rule', () => {
  it.each([
    // The live cases: the same text, 1.000 both ways.
    [
      'a full book under a bonus name',
      book(1, 'bonus', 141_725),
      book(2, 'special', 141_725),
      m(1, 1),
      'duplicate',
      'both_ways',
    ],
    [
      'a full book under a preview name',
      book(1, 'sample', 108_114),
      book(2),
      m(1, 1),
      'duplicate',
      'both_ways',
    ],
    [
      'one bonus story under two titles',
      book(1, 'bonus', 6001),
      book(2, 'full', 6001),
      m(1, 1),
      'duplicate',
      'both_ways',
    ],
    [
      'at the limit (superset both ways)',
      book(1, 'bonus'),
      book(2),
      m(0.95, 0.95),
      'duplicate',
      'both_ways',
    ],
    // Real previews and bonuses stay "never" (labeled: at most 12 % one way, 1.5 % the other).
    [
      'a store-bonus SS and its novel',
      book(1, 'bonus', 2000),
      book(2),
      m(0.12, 0.002),
      'never',
      'bonus',
    ],
    [
      'a bonus SS inside an SS collection',
      book(1, 'bonus', 3000),
      book(2),
      m(0.99, 0.05),
      'never',
      'bonus',
    ],
    ['a preview inside its book', book(1, 'sample', 13_000), book(2), m(1, 0.1), 'never', 'sample'],
    [
      'a long preview just under the limit',
      book(1, 'sample', 90_000),
      book(2),
      m(1, 0.94),
      'never',
      'sample',
    ],
    ['not measured', book(1, 'bonus'), book(2), m(0, 0), 'never', 'bonus'],
  ] as const)('%s', (_name, a, b, measure, cls, rule) => {
    const v = classifyPair(a, b, measure, S);
    expect([v.cls, v.rule]).toEqual([cls, rule]);
    // Either order.
    const w = classifyPair(b, a, { ...measure, aInB: measure.bInA, bInA: measure.aInB }, S);
    expect([w.cls, w.rule]).toEqual([cls, rule]);
  });
});

const IMPORT = { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(COUNTER_BUNDLE) as BookTextModule;

class CountingReader implements Stage3Reader {
  texts = 0;
  compared = 0;
  private readonly inner = new InProcessReader(bundle, IMPORT);
  text(file: string) {
    this.texts++;
    return this.inner.text(file);
  }
  compare(...args: Parameters<Stage3Reader['compare']>) {
    this.compared += args[1].length;
    return this.inner.compare(...args);
  }
  index(req: Parameters<Stage3Reader['index']>[0]) {
    return this.inner.index(req);
  }
  close() {}
}

describe('rules 5: stage 3 measures the pairs it decided from their titles', () => {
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
    const ss = fakeText(9_100, 3000);
    const full = chaptersOf(2);
    ids = {
      // A full book and its copy under a bonus-story name (the arrivals' TMW copies).
      B1: await add('悪女 2', chaptersOf(1)),
      B2: await add('悪女 2 ショートストーリー', chaptersOf(1)),
      // A real store-bonus story inside a collection of them, and its novel.
      S1: await add('悪女 購入特典 ショートストーリー', [ss]),
      S2: await add('悪女 SS集', [...chaptersOf(3), ss]),
      // A real preview: the first chapter of its book.
      P1: await add('魔女 試し読み', [full[0]]),
      P2: await add('魔女', full),
    };
    await made.setup();
    user = env.userToken();
  }, 120_000);

  afterAll(async () => {
    await env?.close();
  });

  async function settle() {
    for (let i = 0; i < 1200; i++) {
      await env.service.tick();
      const st = getStage(env.cleanupDb, env.libraryId(), 3).state;
      const p = env.service.analysis3?.progress();
      if ((st === 'ready' || st === 'failed') && p && !env.service.analysis3!.needsReclassify(p))
        return st;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('stage 3 analysis did not finish');
  }
  const pair = (x: string, y: string) =>
    env.cleanupDb
      .prepare('SELECT * FROM content_pairs WHERE a_id = ? AND b_id = ? ORDER BY id DESC LIMIT 1')
      .get(Math.min(ids[x], ids[y]), Math.max(ids[x], ids[y])) as {
      id: number;
      class: string;
      rule: string;
      a_in_b: number | null;
      b_in_a: number | null;
      error: string | null;
    };
  const removals = () =>
    (
      env.cleanupDb
        .prepare(
          "SELECT calibre_id FROM proposed_changes WHERE stage = 3 AND state = 'proposed' ORDER BY calibre_id",
        )
        .all() as { calibre_id: number }[]
    ).map((r) => r.calibre_id);

  it('Preview: the copy under a bonus name is the same book; a real bonus and preview stay', async () => {
    await request(env.app)
      .put('/api/v1/cleanup/stages/3')
      .set(auth(user))
      .send({ mode: 'analyse' })
      .expect(200);
    expect(await settle()).toBe('ready');
    const kind = (k: string) =>
      (
        env.cleanupDb.prepare('SELECT kind FROM text_facts WHERE calibre_id = ?').get(ids[k]) as {
          kind: string;
        }
      ).kind;
    expect([kind('B2'), kind('S1'), kind('P1')]).toEqual(['bonus', 'bonus', 'sample']);
    const b = pair('B1', 'B2');
    expect([b.class, b.rule, b.a_in_b, b.b_in_a]).toEqual(['duplicate', 'both_ways', 1, 1]);
    const s = pair('S1', 'S2');
    expect([s.class, s.rule]).toEqual(['never', 'bonus']);
    expect(s.a_in_b).not.toBeNull();
    const p = pair('P1', 'P2');
    expect([p.class, p.rule]).toEqual(['never', 'sample']);
    expect(p.a_in_b).not.toBeNull();
    // One of the two identical copies is proposed for removal (tied: the older record stays).
    expect(removals()).toEqual([ids.B2]);
  });

  it('a finished analysis made with rules 4 measures its title-decided pairs, no book read again; a pair with a copy gone stays', async () => {
    // The state rules 4 left: the pairs decided from their titles, never measured.
    const db = env.cleanupDb;
    db.prepare(
      `UPDATE content_pairs SET class = 'never', rule = 'bonus', reason = 'old', a_in_b = NULL,
         b_in_a = NULL, spread_json = NULL WHERE id IN (?, ?)`,
    ).run(pair('B1', 'B2').id, pair('S1', 'S2').id);
    // The preview's pair names a copy no longer in Calibre (another record under its id now).
    db.prepare(
      `UPDATE content_pairs SET class = 'never', rule = 'sample', reason = 'old', a_in_b = NULL,
         b_in_a = NULL, spread_json = NULL, b_uuid = 'gone' WHERE id = ?`,
    ).run(pair('P1', 'P2').id);
    db.prepare("DELETE FROM proposed_changes WHERE stage = 3 AND state = 'proposed'").run();
    const st = getStage(db, env.libraryId(), 3);
    const progress = { ...(st.progress as Record<string, unknown>), rulesKey: '4|old' };
    db.prepare('UPDATE stages SET progress_json = ? WHERE library_id = ? AND stage = 3').run(
      JSON.stringify(progress),
      env.libraryId(),
    );
    expect(env.service.analysis3!.needsReclassify(env.service.analysis3!.progress()!)).toBe(true);
    const texts = reader.texts;
    const compared = reader.compared;

    expect(await settle()).toBe('ready');
    expect(reader.texts).toBe(texts);
    expect(reader.compared - compared).toBe(2);
    const b = pair('B1', 'B2');
    expect([b.class, b.rule, b.a_in_b]).toEqual(['duplicate', 'both_ways', 1]);
    expect([pair('S1', 'S2').class, pair('S1', 'S2').rule]).toEqual(['never', 'bonus']);
    const gone = pair('P1', 'P2');
    expect([gone.class, gone.rule, gone.a_in_b, gone.error]).toEqual([
      'never',
      'sample',
      null,
      null,
    ]);
    expect(removals()).toEqual([ids.B2]);
    const p = env.service.analysis3!.progress()!;
    expect(p.error).toBeNull();
    expect(p.phase).toBe('done');
  });

  it('Resume after a failed batch proposes its skipped copies again (2026-11-29)', async () => {
    // The state the NAS's failed batch left: its proposals skipped, stage 3 paused.
    const db = env.cleanupDb;
    const lib = env.libraryId();
    const change = db
      .prepare(
        "SELECT id FROM proposed_changes WHERE stage = 3 AND state = 'proposed' AND calibre_id = ?",
      )
      .get(ids.B2) as { id: number };
    db.prepare(
      `INSERT INTO batches (id, stage, library_id, kind, state, item_count, created_at, updated_at)
       VALUES ('failed-batch', 3, ?, 'apply', 'failed', 1, 1, 1)`,
    ).run(lib);
    db.prepare(
      `INSERT INTO batch_items (batch_id, change_id, position, state, detail, updated_at)
       VALUES ('failed-batch', ?, 0, 'failed', 'calibredb list failed (exit 1): The username/password combination is incorrect', 1)`,
    ).run(change.id);
    db.prepare(
      "UPDATE proposed_changes SET state = 'skipped', batch_id = 'failed-batch' WHERE id = ?",
    ).run(change.id);
    pauseStage(db, lib, 3, 'batch_failed', '1 of 1 items failed in the last batch.');
    expect(removals()).toEqual([]);

    await request(env.app).post('/api/v1/cleanup/stages/3/resume').set(auth(user)).expect(200);
    expect(await settle()).toBe('ready');
    expect(getStage(db, lib, 3).pauseReason).toBeNull();
    expect(removals()).toEqual([ids.B2]);
    // The failed one stays in its batch's history.
    expect(
      (
        db.prepare('SELECT state FROM proposed_changes WHERE id = ?').get(change.id) as {
          state: string;
        }
      ).state,
    ).toBe('skipped');
  });

  it('Resume after another pause does not run the copy choice again', async () => {
    const db = env.cleanupDb;
    const lib = env.libraryId();
    pauseStage(db, lib, 3, 'library_changed', 'test');
    const before = env.service.analysis3!.progress()!;
    await request(env.app).post('/api/v1/cleanup/stages/3/resume').set(auth(user)).expect(200);
    const after = env.service.analysis3!.progress()!;
    expect(after.phase).toBe('done');
    expect(after.finishedAt).toBe(before.finishedAt);
    expect(getStage(db, lib, 3).pauseReason).toBeNull();
  });
});

describe('rules 5: the new arrivals store the kind stage 3 gives the added book', () => {
  it('not the kind of the source file name', () => {
    // Under the test run's temporary folder (removed with it: the arrivals keep their stage-3
    // cache open, so Windows can't delete it here).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-s3kind-'));
    {
      const cleanup = new Database(':memory:');
      migrateCleanup(cleanup);
      const t: NewText = {
        key: -5,
        file: '/sources/フツツカ002トクテンショートストーリーツ.epub',
        chars: 141_725,
        importChars: 141_725,
        kind: 'bonus',
        marker: 'ショートストーリー',
        imageOnly: false,
        ruby: 0,
        toc: 3,
        vertical: true,
        imageEntries: [],
        fileTitle: 'ふつつかな悪女ではございますが: 2 雛宮蝶鼠とりかえ伝【特典SS付】',
        samples: 0,
        error: null,
      };
      saveLibraryText(
        {
          cleanup,
          cacheDir: dir,
          libraryId: 'lib',
          libDir: dir,
          reader: {} as Stage3Reader,
          books: new Map(),
        },
        {
          calibreId: 71584,
          uuid: 'u-71584',
          title: 'ふつつかな悪女ではございますが: 2 雛宮蝶鼠とりかえ伝',
          filePath: '中村颯希/ふつつか (71584)/ふつつか - 中村颯希.epub',
          lastModified: null,
        },
        { size: 1000, mtimeMs: 1 },
        'test',
        t,
      );
      const row = cleanup
        .prepare('SELECT kind, kind_marker, kind_by FROM text_facts WHERE calibre_id = 71584')
        .get() as { kind: string; kind_marker: string; kind_by: string };
      expect(row).toEqual({ kind: 'special', kind_marker: 'SS付', kind_by: 'title' });
      cleanup.close();
    }
  });
});
