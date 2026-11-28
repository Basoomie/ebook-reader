import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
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
});
