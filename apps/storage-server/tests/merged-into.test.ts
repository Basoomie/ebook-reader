import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { decidedIsSeries, Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { seriesKey } from '../src/cleanup/stage4/series-spelling';
import { makeTempDir } from './helpers/spawn-server';

// Series under two names: a merge's kept name for books decided under the merged-away name
// (2026-11-28: new arrivals wrote 忘却探偵シリーズ after the merge into 忘却探偵), unless the user
// set the merged-away name on a book since (ヘルモード ～…～, 朝倉恭介VS川瀬雅彦).
describe('mergedInto', () => {
  const LIB = 'lib';
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const make = () => {
    dir = makeTempDir('merged-into-');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    open = db;
    const decide = (a: string, b: string) =>
      db
        .prepare(
          `INSERT INTO series_pair_decisions (library_id, name_a, name_b, decision, decided_at, decided_by)
           VALUES (?, ?, ?, 'merged', ?, 'rules')`,
        )
        .run(LIB, a, b, Date.now());
    const analysis = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: null as never,
      calibreDir: '',
      cacheDir: dir,
      dbDir: null,
      queue: null as never,
    });
    return { db, decide, analysis };
  };

  it('maps the merged-away name to the kept name as written', () => {
    const { decide, analysis } = make();
    decide('忘却探偵', '忘却探偵シリーズ');
    decide('「リング」シリーズ', 'リング');
    const into = analysis.mergedInto(LIB)!;
    expect(into.get(seriesKey('忘却探偵シリーズ'))).toBe('忘却探偵');
    expect(into.get(seriesKey('「リング」シリーズ'))).toBe('リング');
    expect(into.has(seriesKey('忘却探偵'))).toBe(false);
  });

  it('a merged-away name the user set on a book is theirs: no kept name for it', () => {
    const { db, decide, analysis } = make();
    decide('ヘルモード', 'ヘルモード ～やり込み好きのゲーマーは廃設定の異世界で無双する～');
    decide('忘却探偵', '忘却探偵シリーズ');
    expect(
      analysis
        .mergedInto(LIB)!
        .has(seriesKey('ヘルモード ～やり込み好きのゲーマーは廃設定の異世界で無双する～')),
    ).toBe(true);
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since)
       VALUES (?, 'u1', 'series', ?, 'edit', 1)`,
    ).run(
      LIB,
      JSON.stringify({
        name: 'ヘルモード ～やり込み好きのゲーマーは廃設定の異世界で無双する～',
        index: 8,
      }),
    );
    // Read again once the user's value is there (the cache follows user_fields).
    const into = analysis.mergedInto(LIB)!;
    expect(
      into.has(seriesKey('ヘルモード ～やり込み好きのゲーマーは廃設定の異世界で無双する～')),
    ).toBe(false);
    // Other merges stay, and books already under a kept name are still kept there.
    expect(into.get(seriesKey('忘却探偵シリーズ'))).toBe('忘却探偵');
    expect(analysis.mergedSeries(LIB)!.get(seriesKey('ヘルモード'))?.size).toBe(1);
  });

  it('a merge that kept the long name (recorded since cleanup.db 68) maps the short name to it', () => {
    const { db, decide, analysis } = make();
    const long = '本好きの下剋上 〜司書になるためには手段を選んでいられません〜';
    decide('本好きの下剋上', long);
    db.prepare(`UPDATE series_pair_decisions SET kept = ? WHERE name_a = '本好きの下剋上'`).run(
      long,
    );
    const into = analysis.mergedInto(LIB)!;
    expect(into.get(seriesKey('本好きの下剋上'))).toBe(long);
    expect(into.has(seriesKey(long))).toBe(false);
    expect([...analysis.mergedSeries(LIB)!.get(seriesKey(long))!]).toEqual([
      seriesKey('本好きの下剋上'),
    ]);
  });
});

// The series step orders a book whose decided name was merged into its current one (2026-11-29:
// 化物語（中） was read as Calibre's own after 〈物語〉シリーズ was merged into 物語, and the models'
// bare 1 came back over the series step's 2).
describe('decidedIsSeries', () => {
  const merged = new Map([[seriesKey('物語'), new Set([seriesKey('〈物語〉シリーズ')])]]);
  it('the same name, or a name merged into it, is the series', () => {
    expect(decidedIsSeries('物語', '物語', '物語', null)).toBe(true);
    expect(decidedIsSeries('〈物語〉シリーズ', '〈物語〉シリーズ', '物語', merged)).toBe(true);
    expect(decidedIsSeries('〈物語〉シリーズ', '〈物語〉シリーズ', '物語', null)).toBe(false);
  });
  it('another series, or none, is not', () => {
    expect(decidedIsSeries('戯言シリーズ', '戯言シリーズ', '物語', merged)).toBe(false);
    expect(decidedIsSeries(null, null, '物語', merged)).toBe(false);
    // The merge goes one way: the kept name decided for a book under the merged-away one.
    expect(decidedIsSeries('物語', '物語', '〈物語〉シリーズ', merged)).toBe(false);
  });
});

// The series step's state after On counts a series held only as a best guess (2026-12-02: read as
// Calibre's, the step left the book out and the next decision made the models' number automatic).
describe('seriesStateAfterOn', () => {
  const LIB = 'lib';
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('takes automatic proposals, held best guesses and the step reviews, not other review items', () => {
    dir = makeTempDir('after-on-');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    open = db;
    const add = (uuid: string, id: number, cls: string, ev: unknown) =>
      db
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, evidence_json, created_at, updated_at)
           VALUES (4, ?, ?, ?, 'series', ?, ?, 'rules', ?, 'proposed', 'a', ?, 0, 0)`,
        )
        .run(
          LIB,
          id,
          uuid,
          JSON.stringify({ name: 'カルブレ', index: 1 }),
          JSON.stringify({ name: `決定${id}`, index: 5 }),
          cls,
          JSON.stringify(ev ?? {}),
        );
    add('u1', 1, 'auto', null);
    add('u2', 2, 'review', { unconfirmed: true });
    add('u3', 3, 'review', { seriesOrder: { from: 'its own title' } });
    add('u4', 4, 'review', { ai: {} });
    const analysis = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: null as never,
      calibreDir: '',
      cacheDir: dir,
      dbDir: null,
      queue: null as never,
    });
    const books = new Map(
      [1, 2, 3, 4].map((i) => [`u${i}`, { uuid: `u${i}`, calibreId: i, title: `本${i}` }]),
    );
    Object.assign(analysis, {
      loadSnapshot: () => ({ books }),
      seriesSpelling: () => null,
      extras: new Map([1, 2, 3, 4].map((i) => [i, { series: 'カルブレ', seriesIndex: 1 }])),
    });
    const after = analysis.seriesStateAfterOn({ libraryId: LIB } as never);
    expect(after.get('u1')).toMatchObject({ name: '決定1', index: 5, proposed: true });
    expect(after.get('u2')).toMatchObject({ name: '決定2', index: 5, proposed: true });
    expect(after.get('u3')).toMatchObject({ name: '決定3', index: 5, proposed: true });
    expect(after.get('u4')).toMatchObject({ name: 'カルブレ', index: 1, proposed: false });
  });
});

// Stage 4 never puts back a store id a later pass took off (2026-12-02: rules 20's live run had 10).
describe('takenOff', () => {
  const LIB = 'lib';
  let dir: string;
  let open: { close: () => void } | null = null;
  afterEach(() => {
    open?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads the ids an applied change took off or replaced, not those it kept or added', () => {
    dir = makeTempDir('taken-off-');
    const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    open = db;
    const add = (state: string, o: unknown, n: unknown) =>
      db
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, evidence_json, created_at, updated_at)
           VALUES (4, ?, 1, 'u1', 'identifiers', ?, ?, 'x', 'auto', ?, 'wrong-volume:2', '{}', 0, 0)`,
        )
        .run(LIB, JSON.stringify(o), JSON.stringify(n), state);
    add(
      'applied',
      { isbn: 'A', honto: 'H', bookmeter: 'B1' },
      { honto: 'H', bookmeter: 'B2', unext: 'U' },
    );
    add('proposed', { natively: 'N' }, {});
    const analysis = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: null as never,
      calibreDir: '',
      cacheDir: dir,
      dbDir: null,
      queue: null as never,
    });
    const off = analysis.takenOff(LIB, 'u1');
    expect(off('isbn', 'A')).toBe(true);
    expect(off('bookmeter', 'B1')).toBe(true);
    expect(off('honto', 'H')).toBe(false);
    expect(off('bookmeter', 'B2')).toBe(false);
    expect(off('unext', 'U')).toBe(false);
    expect(off('natively', 'N')).toBe(false);
    expect(analysis.takenOff(LIB, 'u2')('isbn', 'A')).toBe(false);
  });
});
