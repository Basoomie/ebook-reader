/**
 * Manga books without a format tag (2026-12-06): stage 5's gate pauses term SETS (genres, story
 * tags), and the planner read the set `tags` as the Calibre field: every manga book's change was
 * held whole, its format tag with it; the new arrivals' stage 5 left the manga group's paused terms
 * in (the planner's whole-change hold was all that kept them out). Each case failed before the fix.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { heldRuns5 } from '../src/cleanup/arrivals/run';
import { ArrivalStage5, emptyStage5Pass } from '../src/cleanup/arrivals/stage5-pass';
import { initCleanupDatabase, migrateCleanup } from '../src/cleanup/cleanup-db';
import { setMangaPause } from '../src/cleanup/format-gate';
import { listFieldPauses, pauseField } from '../src/cleanup/stage2-gate';
import { getStage } from '../src/cleanup/stages';
import { addsPausedTerm, stage5Holds, stage5LabelKinds } from '../src/cleanup/stage5/hold';
import { DEFAULT_TAG_LIST } from '../src/cleanup/stage5/tag-list';

const JP = 'jp-lib';
const ML = 'manga-lib';
const db = () => {
  const d = new Database(':memory:');
  migrateCleanup(d);
  d.pragma('foreign_keys = OFF');
  // manga-lib is the move's target: every book of it is judged manga.
  d.prepare(
    `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
       to_library_id, to_calibre_id, to_uuid, state, moved_at)
     VALUES (1, 'b', ?, 9, 'u9', ?, 1, 'v1', 'moved', 0)`,
  ).run(JP, ML);
  return d;
};
const change = (add: string[], remove: string[] = []) => JSON.stringify({ add, remove });
const ev = (title: string) => JSON.stringify({ title });
const BOOK = ev('FAIRY TAIL（36）');

describe('stage 5: the planner holds a change only for the paused terms it adds', () => {
  it('a manga book gets its format tag and removals while its genres and tags are paused', () => {
    const d = db();
    setMangaPause(d, 5, 'genres', 'Manga and image-only books: below');
    setMangaPause(d, 5, 'tags', 'Manga and image-only books: below');
    const held = stage5Holds(d, ML, listFieldPauses(d, ML, 5), DEFAULT_TAG_LIST);
    // Before the fix every one of these was held (the pause `manga:tags` read as the field).
    expect(held('a', change(['マンガ']), BOOK)).toBe(false);
    expect(held('a', change(['マンガ'], ['needs-metadata']), BOOK)).toBe(false);
    expect(held('a', change([], ['needs-metadata']), BOOK)).toBe(false);
    // Only what was checked for manga: マンガ and the approved removals. A format swap, 画像のみ, a
    // text format or コミカライズ is held (2026-12-06: できるかなV3 マンガ → 画像のみ, とらドラ！(8));
    // the anime adaptation, decided from the sources only (mangaOwn), is not a paused set.
    expect(held('a', change(['画像のみ'], ['マンガ']), BOOK)).toBe(true);
    expect(held('a', change(['マンガ'], ['画像のみ']), BOOK)).toBe(true);
    expect(held('a', change(['画像のみ']), BOOK)).toBe(true);
    expect(held('a', change(['ライトノベル']), BOOK)).toBe(true);
    expect(held('a', change(['コミカライズ']), BOOK)).toBe(true);
    expect(held('a', change(['アニメ化']), BOOK)).toBe(false);
    expect(held('a', change(['アニメ化', 'マンガ'], ['needs-metadata']), BOOK)).toBe(false);
    // A paused term is never written, also in a change proposed before the pause.
    expect(held('a', change(['マンガ', 'ファンタジー']), BOOK)).toBe(true);
    expect(held('a', change(['マンガ', '科学・技術']), BOOK)).toBe(true);
    expect(held('a', change(['マンガ', '幼なじみ']), BOOK)).toBe(true);
    // A label stage 5 doesn't know is held, to be safe.
    expect(held('a', change(['マンガ', 'なにか']), BOOK)).toBe(true);
    expect(held('a', 'not json', BOOK)).toBe(true);
    // マンガ needs the title (from the evidence), and never on a book named as another kind.
    expect(held('a', change(['マンガ']))).toBe(true);
    expect(held('a', change(['マンガ']), ev('夏目友人帳公式ファンブック―夏目と友人たち'))).toBe(
      true,
    );
    expect(
      held('a', change(['マンガ']), ev('ブルーアーカイブ オフィシャルアートワークス: 4')),
    ).toBe(true);
    expect(held('a', change([], ['needs-metadata']), ev('いとうのいぢ画集 ハルヒ主義'))).toBe(
      false,
    );
  });

  it('a manga book with one set paused: the other set is written', () => {
    const d = db();
    setMangaPause(d, 5, 'genres', 'below');
    const held = stage5Holds(d, ML, listFieldPauses(d, ML, 5), DEFAULT_TAG_LIST);
    expect(held('a', change(['マンガ'], ['needs-metadata']), BOOK)).toBe(false);
    expect(held('a', change(['マンガ', '幼なじみ']), BOOK)).toBe(false);
    expect(held('a', change(['マンガ', 'ファンタジー']), BOOK)).toBe(true);
  });

  it('a manga book with nothing paused (2026-12-06, the sources-only terms): genres and tags, never a format swap', () => {
    const d = db();
    const held = stage5Holds(d, ML, listFieldPauses(d, ML, 5), DEFAULT_TAG_LIST);
    expect(held('a', change(['マンガ', 'ファンタジー', '幼なじみ', 'アニメ化']), BOOK)).toBe(false);
    expect(held('a', change(['ファンタジー']), BOOK)).toBe(false);
    // The format guard holds with no pause at all.
    expect(held('a', change(['画像のみ'], ['マンガ']), BOOK)).toBe(true);
    expect(held('a', change(['マンガ'], ['画像のみ']), BOOK)).toBe(true);
    expect(held('a', change(['ライトノベル', 'ファンタジー']), BOOK)).toBe(true);
    expect(held('a', change(['ファンタジー', 'コミカライズ']), BOOK)).toBe(true);
    expect(held('a', change(['マンガ', 'なにか']), BOOK)).toBe(true);
    // No story term on a book named as another kind, nor without its title.
    expect(held('a', change(['異世界']), ev('公女殿下の家庭教師 cura画集'))).toBe(true);
    expect(held('a', change(['ファンタジー']))).toBe(true);
    expect(held('a', change([], ['needs-metadata']), ev('公女殿下の家庭教師 cura画集'))).toBe(
      false,
    );
  });

  it('each group by its own pauses in a library of both (japanese-library)', () => {
    const d = db();
    const fmt = d.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, 'format', 'null', ?, 'rules', '{}', 'auto', 'proposed', 'a', 0, 0)`,
    );
    fmt.run(JP, 1, 'u-manga', '"manga"');
    fmt.run(JP, 2, 'u-novel', '"light novel"');
    setMangaPause(d, 5, 'genres', 'below');
    setMangaPause(d, 5, 'tags', 'below');
    let held = stage5Holds(d, JP, listFieldPauses(d, JP, 5), DEFAULT_TAG_LIST);
    // Outside the manga library a book is manga by stage 4's format alone (a novel's scan was
    // called manga): only the approved removals.
    expect(held('u-manga', change(['マンガ']), ev('STEINS;GATE 第01巻 閉時曲線のエピグラフ'))).toBe(
      true,
    );
    expect(held('u-manga', change([], ['needs-metadata']), ev('x'))).toBe(false);
    expect(held('u-manga', change(['マンガ', '恋愛']), ev('x'))).toBe(true);
    expect(held('u-novel', change(['ライトノベル', '恋愛', '幼なじみ']))).toBe(false);
    // A text book keeps its own rules: its format swap and adaptations are written as before.
    expect(held('u-novel', change(['ライトノベル', 'アニメ化'], ['小説']))).toBe(false);
    // The text group's own pause holds the text book's genres only.
    setMangaPause(d, 5, 'genres', null);
    setMangaPause(d, 5, 'tags', null);
    pauseField(d, JP, 5, 'genres', 'gate', 'below');
    held = stage5Holds(d, JP, listFieldPauses(d, JP, 5), DEFAULT_TAG_LIST);
    expect(held('u-novel', change(['ライトノベル', '恋愛']))).toBe(true);
    expect(held('u-novel', change(['ライトノベル', '幼なじみ']))).toBe(false);
    // Outside the manga library a manga book gets the removals only, paused or not.
    expect(held('u-manga', change(['マンガ', '恋愛']), ev('x'))).toBe(true);
    expect(held('u-manga', change(['恋愛']), ev('x'))).toBe(true);
    expect(held('u-manga', change([], ['needs-metadata']), ev('x'))).toBe(false);
  });

  it('a pause of the field itself (failures) still holds every change', () => {
    const d = db();
    pauseField(d, ML, 5, 'tags', 'failures', 'too many failed');
    const held = stage5Holds(d, ML, listFieldPauses(d, ML, 5), DEFAULT_TAG_LIST);
    expect(held('a', change(['マンガ']), BOOK)).toBe(true);
    expect(held('a', change([], ['needs-metadata']), BOOK)).toBe(true);
  });

  it('no pause holds nothing; labels of "Tags you can pick" are known', () => {
    const d = db();
    expect(stage5Holds(d, ML, [], DEFAULT_TAG_LIST)('a', change(['マンガ', '恋愛']), BOOK)).toBe(
      false,
    );
    expect(stage5Holds(d, JP, [], DEFAULT_TAG_LIST)('t', change(['ライトノベル', '恋愛']))).toBe(
      false,
    );
    const kinds = stage5LabelKinds({ removed: [], added: [{ group: 'tag', label: '料理' }] });
    expect(kinds.get('料理')).toBe('tag');
    expect(addsPausedTerm(['料理'], new Set(['tags']), kinds)).toBe(true);
    expect(addsPausedTerm(['料理'], new Set(['genres']), kinds)).toBe(false);
  });
});

describe('new arrivals: stage 5 leaves out the paused terms by the book’s group', () => {
  const run = async (
    library: string,
    format: string,
    formatClass = 'auto',
    /** Whose format proposal: the run's, the library's own stage 4 (rules 29), or both. */
    under: { run?: string | null; library?: string | null } = {},
  ) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-s5hold-'));
    const state = initCleanupDatabase(dir);
    if (!state.ok) throw new Error(state.error);
    const d = state.db;
    d.pragma('foreign_keys = OFF');
    d.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
         to_library_id, to_calibre_id, to_uuid, state, moved_at)
       VALUES (1, 'b', ?, 9, 'u9', ?, 1, 'v1', 'moved', 0)`,
    ).run(JP, ML);
    // The library's last stage-5 gate: the text group passes, the manga group is held.
    getStage(d, library, 5);
    d.prepare(`UPDATE stages SET progress_json = ? WHERE stage = 5 AND library_id = ?`).run(
      JSON.stringify({
        gate: {
          held: { genres: false, tags: false },
          manga: { held: { genres: true, tags: true } },
        },
      }),
      library,
    );
    const fmt = d.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, 7, 'u7', 'format', 'null', ?, 'rules', '{}', ?, 'proposed', ?, 0, 0)`,
    );
    const runClass = under.run === undefined ? formatClass : under.run;
    if (runClass !== null) fmt.run(library, JSON.stringify(format), runClass, 'arrivals:1');
    getStage(d, library, 4);
    d.prepare(`UPDATE stages SET progress_json = ? WHERE stage = 4 AND library_id = ?`).run(
      JSON.stringify({ analysisId: 'lib4' }),
      library,
    );
    if (under.library) fmt.run(library, JSON.stringify(format), under.library, 'lib4');
    const items = new Map<string, { evidence: unknown; hash: string }>();
    const answer = {
      state: 'answered',
      answer: {
        genres: ['romance'],
        subjects: [],
        tags: ['childhood_friend'],
        anime: false,
        manga: false,
        dropped: 0,
      },
    };
    const runner = {
      putItems: (_: unknown, xs: { key: string; evidence: unknown }[]) => {
        for (const x of xs) items.set(x.key, { evidence: x.evidence, hash: 'h' });
        return xs.length;
      },
      enqueue: () => undefined,
      step: async () => ({ pending: 0, sent: 0, answered: 0, wait: null }),
      evidenceOf: (_: unknown, k: string) => items.get(k) ?? null,
      answerOf: () => answer,
      answerOfAnyList: () => answer,
    };
    const book = { calibreId: 7, uuid: 'u7', title: '本', authors: ['作者'], tags: [] };
    const rec = {
      calibre: { cal_title: '本', cal_authors: '作者' },
      file: { opf_title: '本', front_text: '本文' },
      amazon: null,
      bookwalker: null,
      ranobedb: null,
    };
    const analysis = {
      aiInputs: () => ({
        book,
        base: rec,
        record: rec,
        decision: {
          trace: { amazonIdentified: false, ranobedbIdentified: false, cleaned: {} },
          amazonRejected: false,
        },
      }),
      extrasOf: () => null,
      loadSnapshot: () => ({ books: new Map([[7, { ...book, lastModified: 0 }]]) }),
      loadRef: () => ({ file: { chars: 100 } }),
    };
    const pass = new ArrivalStage5({
      db: d,
      runner: runner as unknown as ConstructorParameters<typeof ArrivalStage5>[0]['runner'],
      analysis: analysis as unknown as ConstructorParameters<typeof ArrivalStage5>[0]['analysis'],
    });
    const view = { libraryId: library, analysisId: 'arrivals:1' } as unknown as Parameters<
      ArrivalStage5['step']
    >[0];
    const prog = emptyStage5Pass();
    for (let i = 0; i < 6 && prog.phase !== 'done'; i++)
      await pass.step(view, prog, ['u7'], () => false);
    const row = d
      .prepare(`SELECT new_json FROM proposed_changes WHERE stage = 5 AND calibre_uuid = 'u7'`)
      .get() as { new_json: string } | undefined;
    d.close();
    return row ? (JSON.parse(row.new_json) as { add: string[]; remove: string[] }) : null;
  };

  it('a manga book in the manga library: the format tag only', async () => {
    expect((await run(ML, 'manga'))!.add.sort()).toEqual(['マンガ']);
  });

  it('a manga book in japanese-library: the format tag only', async () => {
    expect((await run(JP, 'manga'))!.add.sort()).toEqual(['マンガ']);
  });

  it('a format stage 4 holds for review is never tagged (さくら荘 2: ライトノベル)', async () => {
    expect((await run(JP, 'light novel', 'review'))!.add.sort()).toEqual(
      ['幼なじみ', '恋愛'].sort(),
    );
  });

  it("the library's own stage 4 took the run's format over: its automatic format is taken (run 58, 2026-12-08)", async () => {
    // Before the fix: no format at all, so run 58's manga lost マンガ.
    expect((await run(JP, 'manga', 'auto', { run: null, library: 'auto' }))!.add).toEqual([
      'マンガ',
    ]);
    expect(
      (await run(JP, 'light novel', 'auto', { run: null, library: 'auto' }))!.add.sort(),
    ).toEqual(['ライトノベル', '幼なじみ', '恋愛'].sort());
    // Only an automatic one, and never over the run's own (even one held for review).
    expect(
      (await run(JP, 'light novel', 'auto', { run: null, library: 'review' }))!.add.sort(),
    ).toEqual(['幼なじみ', '恋愛'].sort());
    expect(
      (await run(JP, 'light novel', 'auto', { run: 'review', library: 'auto' }))!.add.sort(),
    ).toEqual(['幼なじみ', '恋愛'].sort());
  });

  it('a text book in japanese-library: its genre and tag as before', async () => {
    expect((await run(JP, 'light novel'))!.add.sort()).toEqual(
      ['ライトノベル', '幼なじみ', '恋愛'].sort(),
    );
  });
});

describe('the held runs whose stage-5 changes are proposed again once', () => {
  it('lists an earlier On run that held stage 5 until its redo is done', () => {
    const d = db();
    const run = d.prepare(
      `INSERT INTO calibre_arrival_runs (id, library_id, mode, trigger, state, phase, started_at, progress_json)
       VALUES (?, ?, 'on', 'schedule', ?, 'done', 0, ?)`,
    );
    const prog = (held: number) =>
      JSON.stringify({ stage4: { analysisId: 'a4', libraryId: ML }, writes: { s5: { held } } });
    run.run(33, ML, 'done', prog(103));
    run.run(34, ML, 'done', prog(0));
    run.run(35, ML, 'failed', prog(5));
    // Version 2 (2026-12-08) proposes again a run that version 1 had done (run 58).
    run.run(
      36,
      ML,
      'done',
      JSON.stringify({
        stage4: { analysisId: 'a4', libraryId: ML },
        writes: { s5: { held: 805 } },
        s5Redo: 1,
      }),
    );
    // A run with no new file looks at this to reach its stage-5 write (run 50, 2026-12-06).
    const first = heldRuns5(d, ML, 50);
    expect(first.map((r) => r.runId)).toEqual([33, 36]);
    first.forEach((r) => r.done());
    expect(heldRuns5(d, ML, 50)).toEqual([]);
  });
});
