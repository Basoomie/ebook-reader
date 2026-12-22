/**
 * Series from RanobeDB: a whole-library look that leaves nothing to write and nothing waiting
 * stands in for the spot check (2026-12-22). The look is run from its propose phase on decisions
 * stored as the card's earlier phases leave them (the lists and matches need RanobeDB's answers).
 */
import type Database from 'better-sqlite3';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { isEmptyLook } from '../src/cleanup/pipeline/empty-look';
import { RDB_RULES_VERSION, RdbSeriesPass, emptyRdbProgress } from '../src/cleanup/rdb-series/pass';
import type { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'lib-rdb';

describe('Series from RanobeDB: a look that lists nothing', () => {
  let db: Database.Database;
  const planned: string[] = [];
  const analysis = {
    loadSnapshot: () => undefined,
    loadSnapshotAsync: async () => undefined,
    snapshotBook: (_l: string, u: string) => ({
      uuid: u,
      calibreId: 1,
      title: 'X物語 2',
      authors: ['作者'],
      identifiers: {},
      tags: [],
      filePath: '/books/x2.epub',
    }),
    calibreExtras: () => ({ series: null, seriesIndex: null, comments: null }),
  } as unknown as Stage4Analysis;

  beforeEach(() => {
    db = openCleanupDatabase(path.join(makeTempDir('rdb-empty-'), 'cleanup.db'));
    planned.length = 0;
    // The decision the card's match and decide phases left: X物語 2 joins its RanobeDB series.
    db.prepare(
      `INSERT INTO rdb_series_books (library_id, calibre_uuid, calibre_id, title, tkey, cal_series, cal_index,
         sid, bid, grp, outcome, name, idx, why, proposed, updated_at)
       VALUES (?, 'x2', 1, 'X物語 2', 'x物語2', NULL, NULL, 's1', 'b2', NULL, 'join', 'X物語', 2, 'its entry', NULL, 1)`,
    ).run(LIB);
  });
  afterEach(() => db.close());

  const makePass = (scoped = false) =>
    new RdbSeriesPass({
      scoped,
      db,
      analysis,
      queue: null as never,
      batches: {
        plan: async (_lib: string, o: { analysisId: string }) => {
          planned.push(o.analysisId);
          return { batch: null, reason: 'Nothing left to write' };
        },
      } as never,
      libraryId: LIB,
      stage4Done: () => true,
      writeWait: () => null,
    });
  /** A look of the card's: its decisions made, from the propose phase on, under today's rules. */
  const look = async (p: RdbSeriesPass, mode: 'analyse' | 'on', approved: number | null) => {
    const fresh = {
      ...emptyRdbProgress(1, LIB),
      phase: 'propose' as const,
      rules: RDB_RULES_VERSION,
    };
    db.prepare(
      `UPDATE rdb_series_state SET mode = ?, approved_rules = ?, progress_json = ? WHERE library_id = ?`,
    ).run(mode, approved, JSON.stringify(fresh), LIB);
    expect(p.emptyLook()).toBe(false); // the look has not ended
    for (let i = 0; i < 20 && (await p.step()) === 'more'; i++);
  };
  const mine = () =>
    (
      db
        .prepare(`SELECT COUNT(*) AS n FROM proposed_changes WHERE analysis_id LIKE 'rdb-series:%'`)
        .get() as { n: number }
    ).n;
  const userSeries = () =>
    db
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'x2', 'series', 'edit', 1)`,
      )
      .run(LIB);
  const openOther = () =>
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 1, 'x2', 'series', '{}', '{}', 'test', '{}', 'auto', NULL, 'proposed', 'other:1', 1, 1)`,
      )
      .run(LIB);

  it('a look that lists nothing can be switched On and approves the rules; nothing is written by it', async () => {
    userSeries();
    const p = makePass();
    p.state();
    expect(() => p.setMode('on')).toThrow(/spot check/);
    await look(p, 'analyse', null);
    expect(p.state().progress).toMatchObject({ phase: 'done', propose: { proposed: 0, held: 0 } });
    expect(p.emptyLook()).toBe(true);
    expect(p.approvedRules()).toBeNull();
    p.setMode('on');
    expect(p.approvedRules()).toBe(RDB_RULES_VERSION);
    expect(mine()).toBe(0);
    expect(planned).toEqual([]);
    expect(makePass(true).emptyLook()).toBe(false);
    // An On card after a rules change: its next look that lists nothing approves them.
    await look(p, 'on', 1);
    expect(p.state().mode).toBe('on');
    expect(p.approvedRules()).toBe(RDB_RULES_VERSION);
    // A look made under earlier rules is no empty look.
    const st = p.state().progress;
    db.prepare('UPDATE rdb_series_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify({ ...st, rules: RDB_RULES_VERSION - 1 }),
      LIB,
    );
    expect(p.emptyLook()).toBe(false);
    expect(mine()).toBe(0);
  });

  it('a look whose only change waits behind another open change is no empty look', async () => {
    openOther();
    const p = makePass();
    p.state();
    await look(p, 'analyse', null);
    expect(p.state().progress).toMatchObject({ phase: 'done', propose: { proposed: 0, held: 1 } });
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    await look(p, 'on', 1);
    expect(p.approvedRules()).toBe(1);
    expect(mine()).toBe(0);
  });

  it('a look that listed a change is never an empty look', async () => {
    const p = makePass();
    p.state();
    await look(p, 'analyse', null);
    expect(p.state().progress.propose.proposed).toBe(1);
    expect(p.state().progress.phase).toBe('spot');
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    // An On card whose look listed a change: nothing approved by the look itself.
    await look(p, 'on', 1);
    expect(p.approvedRules()).toBe(1);
  });
});

describe('an empty look (pipeline/empty-look.ts)', () => {
  const done = { phase: 'done', rules: 2, propose: { proposed: 0, held: 0, noepub: 0 } };
  it('is a finished look under today’s rules with nothing listed, drawn or waiting', () => {
    expect(isEmptyLook(done, 2, 0)).toBe(true);
    expect(isEmptyLook({ ...done, propose: { proposed: 0 } }, 2, 0)).toBe(true);
  });
  it('is not one while running, under other rules, with a spot check, a change, or one waiting', () => {
    expect(isEmptyLook({ ...done, phase: 'propose' }, 2, 0)).toBe(false);
    expect(isEmptyLook({ ...done, rules: 1 }, 2, 0)).toBe(false);
    expect(isEmptyLook({ ...done, rules: null }, 2, 0)).toBe(false);
    expect(isEmptyLook(done, 2, 1)).toBe(false);
    expect(isEmptyLook({ ...done, propose: { proposed: 1 } }, 2, 0)).toBe(false);
    expect(isEmptyLook({ ...done, propose: { proposed: 0, held: 1 } }, 2, 0)).toBe(false);
    expect(isEmptyLook({ ...done, propose: { proposed: 0, noepub: 1 } }, 2, 0)).toBe(false);
  });
});
