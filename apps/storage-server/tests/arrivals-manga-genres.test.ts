/**
 * A daily run looks its new manga up on the catalogs and gives them their genres itself
 * (2026-12-28). Before, only the library's next whole look did, which no daily run starts: a new
 * manga stayed without genres until a rules release (ホタルの嫁入り 1-4).
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { BookArrivals, lateRuns5 } from '../src/cleanup/arrivals/run';
import { ArrivalStage5, emptyStage5Pass } from '../src/cleanup/arrivals/stage5-pass';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { setStageMode } from '../src/cleanup/stages';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import type { FetchQueue } from '../src/cleanup/stage4/queue';
import { MangaCatalogs, unitKeyOf } from '../src/cleanup/stage5/catalogs/store';

const ML = 'manga-lib';
const AUTHORS = ['橘オレコ'];
const FOUND = {
  wiki: { title: 'ホタルの嫁入り', genre: '恋愛' },
  mal: null,
  ani: null,
};

function setup(
  o: { manga?: boolean; format?: string | null; shelves?: string[]; tags?: string[] } = {},
) {
  const db = new Database(':memory:');
  migrateCleanup(db);
  db.pragma('foreign_keys = OFF');
  if (o.manga !== false)
    db.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
         to_library_id, to_calibre_id, to_uuid, state, moved_at)
       VALUES (1, 'b', 'jp', 9, 'u9', ?, 1, 'v1', 'moved', 0)`,
    ).run(ML);
  const requests: string[] = [];
  // The fetch queue: every request stays out (no site has answered).
  const queue = {
    enqueue: (s: { site: string }) => ({ id: requests.push(s.site) }),
    requestState: () => 'queued',
  } as unknown as FetchQueue;
  const evidence = {
    title: 'ホタルの嫁入り 1',
    authors: AUTHORS,
    description: null,
    store_notes: [],
    store_categories: [],
    amazon_categories: o.shelves ?? [],
    ranobedb_tags: null,
    format: o.format === undefined ? 'manga' : o.format,
  };
  const said = {
    state: 'answered',
    answer: { genres: ['drama'], subjects: [], tags: [], anime: false, manga: false, dropped: 0 },
  };
  const env = {
    series: 'ホタルの嫁入り' as string | null,
    behind: false,
    /** The stronger pair's answers, where a test sets them apart from `said`. */
    pair: null as Record<string, unknown> | null,
    /** Both models' answers to the user's tags' own question (stage calibre5tags). */
    mine: null as Record<string, unknown> | null,
  };
  const pass = new ArrivalStage5({
    db,
    runner: {
      evidenceOf: () => ({ evidence, hash: 'h' }),
      answerOf: (spec: { stage: string }, role: string) =>
        spec.stage === 'calibre5tags' ? (env.mine?.[role] ?? null) : said,
      answerOfAnyList: (_: unknown, role: string) => env.pair?.[role] ?? said,
    } as unknown as ConstructorParameters<typeof ArrivalStage5>[0]['runner'],
    analysis: {
      aiInputs: () => ({ book: { calibreId: 1 } }),
      extrasOf: () => ({ series: env.series }),
      loadRef: () => null,
      loadSnapshot: () => ({
        books: new Map([
          [
            1,
            {
              calibreId: 1,
              uuid: 'u1',
              title: evidence.title,
              tags: ['マンガ', ...(o.tags ?? [])],
            },
          ],
        ]),
      }),
    } as unknown as ConstructorParameters<typeof ArrivalStage5>[0]['analysis'],
    catalogs: new MangaCatalogs(db, queue),
    seriesBehind: () => env.behind,
  });
  const view = { libraryId: ML, analysisId: 'arrivals:9' } as unknown as Parameters<
    ArrivalStage5['step']
  >[0];
  const prog = {
    ...emptyStage5Pass(),
    phase: 'catalogs' as ReturnType<typeof emptyStage5Pass>['phase'],
    keys: [`${ML}:u1`],
  };
  const answer = () =>
    db
      .prepare(
        `INSERT INTO manga_catalog_units (library_id, unit_key, name, authors_json, rules, state, st_json, result_json, priority, updated_at)
         VALUES (?, ?, 'x', '[]', 1, 'done', '{}', ?, 0, 0)
         ON CONFLICT (library_id, unit_key) DO UPDATE SET state = 'done', result_json = excluded.result_json`,
      )
      .run(ML, unitKeyOf('ホタルの嫁入り', AUTHORS), JSON.stringify(FOUND));
  const step = () => pass.step(view, prog, ['u1'], () => false);
  const finish = async () => {
    for (let i = 0; i < 6 && prog.phase !== 'done'; i++) await step();
    expect(prog.phase).toBe('done');
  };
  const added = () =>
    (
      db.prepare(`SELECT new_json FROM proposed_changes WHERE stage = 5`).all() as {
        new_json: string;
      }[]
    ).flatMap((r) => (JSON.parse(r.new_json) as { add: string[] }).add);
  return { db, env, pass, view, prog, requests, answer, step, finish, added };
}

describe("a daily run's new manga", () => {
  it('gets the genres its work has on the catalogs, by its Calibre series', async () => {
    const t = setup();
    t.answer();
    await t.finish();
    expect(t.added()).toEqual(['恋愛']);
    expect(t.requests).toEqual([]);
  });

  it("gets the stronger pair's terms too, only once the library's gate of them has passed (rules 17)", async () => {
    const gate = (held: boolean, wrong: string[], hold: string[]) =>
      JSON.stringify({
        gate: {
          pair: {
            held: { genres: held, tags: held },
            genres: { wrong: wrong.map((id) => ({ gid: 'n1', id })) },
            tags: { wrong: [] },
            hold,
          },
        },
      });
    for (const [held, wrong, hold, want, mode = 'on'] of [
      [true, [], [], ['恋愛']],
      // Not while the library's step is on Preview: the run writes, and Preview is to show first.
      [false, [], [], ['恋愛'], 'analyse'],
      [false, [], [], ['ヒューマンドラマ', '恋愛']],
      // Never what its own labels call wrong, nor anything on a held book.
      [false, ['drama'], [], ['恋愛']],
      [false, [], ['n1'], ['恋愛']],
    ] as [boolean, string[], string[], string[], string?][]) {
      const t = setup();
      t.db
        .prepare(
          `INSERT INTO stages (stage, library_id, mode, state, progress_json, updated_at)
           VALUES (5, ?, ?, 'done', ?, 0)
           ON CONFLICT (stage, library_id) DO UPDATE SET mode = excluded.mode, progress_json = excluded.progress_json`,
        )
        .run(ML, mode, gate(held, wrong, hold));
      t.answer();
      await t.finish();
      expect(t.added().sort()).toEqual([...want].sort());
    }
  });

  it("gets the user's tags both models give, whatever the tag, in Preview too", async () => {
    const gave = (tags: string[]) => ({ state: 'answered', answer: { tags } });
    const list = (added: { label: string; en?: string }[]) => ({
      removed: [],
      added: added.map((x) => ({ group: 'tag' as const, ...x })),
    });
    const both = [{ label: 'ヤンデレ' }, { label: 'クーデレ', en: 'Kuudere' }];
    for (const [a, b, tags, added, want] of [
      [['ヤンデレ', 'クーデレ'], ['クーデレ'], [], both, ['クーデレ', '恋愛']],
      // One model alone gives nothing.
      [['ヤンデレ'], [], [], both, ['恋愛']],
      // No shelf is left out: the tag is the book's own, whatever its other tags.
      [['ヤンデレ'], ['ヤンデレ'], ['官能'], both, ['ヤンデレ', '恋愛']],
      // A tag taken off the list since it was asked is not written.
      [['ヤンデレ', 'クーデレ'], ['ヤンデレ', 'クーデレ'], [], [both[1]], ['クーデレ', '恋愛']],
      // A tag with an English name only is never a Japanese book's.
      [['Slow burn'], ['Slow burn'], [], [{ label: '', en: 'Slow burn' }], ['恋愛']],
    ] as [string[], string[], string[], { label: string; en?: string }[], string[]][]) {
      const t = setup({ tags });
      // Asked with both tags on the list; decided with the list as it is afterwards.
      updateSettings(t.db, { tagList: list(added) });
      // Preview: the library's own step writes nothing, the run writes the user's tags.
      t.db
        .prepare(
          `INSERT INTO stages (stage, library_id, mode, state, progress_json, updated_at)
           VALUES (5, ?, 'analyse', 'done', '{}', 0)
           ON CONFLICT (stage, library_id) DO UPDATE SET mode = excluded.mode`,
        )
        .run(ML);
      t.env.mine = { upgradePrimary: gave(a), upgradeSecondary: gave(b) };
      t.answer();
      await t.finish();
      expect(t.added().sort()).toEqual([...want].sort());
    }
  });

  it("waits for its series to be in the reader's copy, then for the sites", async () => {
    const t = setup();
    t.env.behind = true;
    expect(await t.step()).toBe('wait');
    expect(t.prog.waitFor).toBe('index');
    expect(t.requests).toEqual([]);
    t.env.behind = false;
    await t.step();
    expect(t.prog.waitFor).toBe('fetch');
    expect(t.requests).toEqual(['anilist', 'jawiki']);
    expect(await t.step()).toBe('wait');
    expect(t.prog.phase).toBe('catalogs');
    t.answer();
    await t.finish();
    expect(t.added()).toEqual(['恋愛']);
    expect(t.prog.wait).toBeNull();
  });

  it('goes on without them after the set time; a later run finishes the book', async () => {
    const t = setup();
    updateSettings(t.db, {
      arrivals: { ...getSettings(t.db).arrivals, catalogWaitMinutes: 0 },
    });
    await t.finish();
    expect(t.added()).toEqual([]);
    expect(t.prog.late).toEqual(['u1']);
    t.db
      .prepare(
        `INSERT INTO calibre_arrival_runs (id, library_id, mode, trigger, state, phase, started_at, progress_json)
         VALUES (9, ?, 'on', 'schedule', 'done', 'report', 0, ?)`,
      )
      .run(ML, JSON.stringify({ stage4: t.view, s5: t.prog }));
    const [run] = lateRuns5(t.db, ML, 10);
    // Still no answer: the book stays on the list.
    expect(t.pass.finishLate(run.view, run.s5)).toBe(0);
    expect(run.s5.late).toEqual(['u1']);
    t.answer();
    expect(t.pass.finishLate(run.view, run.s5)).toBe(1);
    run.save();
    expect(t.added()).toEqual(['恋愛']);
    expect(lateRuns5(t.db, ML, 10)).toEqual([]);
  });

  it('a novel is never looked up; a picture book that is no comic gets no genre', async () => {
    const novel = setup({ manga: false });
    await novel.finish();
    expect(novel.requests).toEqual([]);
    expect(novel.prog.works).toBeUndefined();
    const art = setup({ format: 'image-only' });
    art.answer();
    await art.finish();
    expect(art.added()).not.toContain('恋愛');
  });

  it("a converted book keeps what the run gave it and adds the work's own genres", async () => {
    const t = setup({ shelves: ['マンガ', 'ボーイズラブ'] });
    t.db.exec(
      `INSERT INTO calibre_arrival_files (id, pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, unit_id)
       VALUES (1, 'manga', 'x', 1, 0, 0, 0, 'epub', 7);
       INSERT INTO calibre_arrival_batch_items (batch_id, file_id, position, state, calibre_uuid, updated_at)
       VALUES (1, 1, 0, 'added', 'u1', 1)`,
    );
    t.answer();
    await t.finish();
    expect(t.added()).toContain('恋愛');
    expect(t.added()).toContain('ボーイズラブ');
  });

  it('in the run itself: its line and count while it waits, the late books written by the next run', async () => {
    const t = setup();
    setStageMode(t.db, ML, 5, 'on');
    const planned: string[] = [];
    const run = Object.assign(Object.create(BookArrivals.prototype) as object, {
      deps: {
        cleanup: t.db,
        calibreDir: 'calibre',
        main: { prepare: () => ({ get: () => ({ id: ML, folder: 'm' }) }) },
        libraryBusy: () => null,
        batches: { open: () => null },
        stage5Batches: {
          plan: async (_: string, o: { analysisId: string }) => {
            planned.push(o.analysisId);
            return { batch: null, reason: null };
          },
        },
        wantIngest: () => undefined,
      },
      loadSnapshotBooks: async () => undefined,
      s5Of: () => t.pass,
      stage4Uuids: () => ['u1'],
      checksOk: () => true,
      writeCount: () => undefined,
      save: () => undefined,
      next: (_: number, p: { phase: string }, phase: string) => {
        p.phase = phase;
      },
    }) as unknown as {
      phaseStep: (r: unknown, p: unknown, s: () => boolean) => Promise<string>;
    };
    const p = {
      phase: 'stage5',
      libraryId: ML,
      stage4: t.view,
      s5: t.prog,
      counts: {} as Record<string, { done: number; total: number }>,
      writes: {},
      wait: null as { reason: string } | null,
      waiting: null as string | null,
      scope: { import: [1], hand: [] },
      times: {},
    };
    const go = (id: number, x: unknown) =>
      run.phaseStep({ id, mode: 'on', library_id: ML, p: x }, x, () => false);
    await go(9, p);
    expect(p.wait?.reason).toBe('fetch');
    expect(p.waiting).toBe("Looking up the new manga's genres (0 of 1 works)");
    expect(p.counts.stage5).toEqual({ done: 0, total: 1 });
    // The wait's limit passes: the run goes on to its writes without the genres.
    t.prog.worksSince = 1;
    for (let i = 0; i < 5 && p.phase === 'stage5'; i++) await go(9, p);
    expect(p.phase).toBe('write5');
    expect(t.prog.late).toEqual(['u1']);
    t.db
      .prepare(
        `INSERT INTO calibre_arrival_runs (id, library_id, mode, trigger, state, phase, started_at, progress_json)
         VALUES (9, ?, 'on', 'schedule', 'done', 'report', 0, ?)`,
      )
      .run(ML, JSON.stringify(p));
    t.answer();
    await go(10, { ...p, phase: 'write5', stage4: null, s5: null, writes: {} });
    expect(planned).toEqual(['arrivals:10', 'arrivals:9']);
    expect(t.added()).toEqual(['恋愛']);
    expect(lateRuns5(t.db, ML, 11)).toEqual([]);
  });
});
