/**
 * What one daily run did, step by step, for the cleanup page (arrivals/run-detail.ts): reading
 * only, each number from where the run or its cards stored it.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { runDetail } from '../src/cleanup/arrivals/run-detail';

const LIB = 'japanese-library';
let dir: string;
let db: Database.Database;

function change(stage: number, id: number, field: string, state: string, analysis: string): number {
  return Number(
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'null', 'null', 'rules', '{}', 'auto', ?, ?, 0, 0)`,
      )
      .run(stage, LIB, id, `u${id}`, field, state, analysis).lastInsertRowid,
  );
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-run-detail-'));
  db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
  const progress = {
    times: { scan: 61_000, stage4: 120_000 },
    counts: { scan: { done: 3, total: 3, bytesTotal: 1_000 }, convert: { done: 1, total: 1 } },
    move: { tagged: 2, auto: 1, held: { series: 1 }, batches: [], moved: 1, note: null },
  };
  db.prepare(
    `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, finished_at, progress_json, library_id)
     VALUES (7, 'schedule', 'on', 'done', 'done', 1, 2, ?, ?)`,
  ).run(JSON.stringify(progress), LIB);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('a run step by step', () => {
  it('answers nothing for a run that does not exist', () => {
    expect(runDetail(db, 99)).toBeNull();
  });

  it('gives the times, counts and move the run kept', () => {
    const d = runDetail(db, 7)!;
    expect(d.times).toEqual({ scan: 61_000, stage4: 120_000 });
    expect(d.counts.scan).toEqual({ done: 3, total: 3, bytesTotal: 1_000 });
    expect(d.counts.convert).toEqual({ done: 1, total: 1 });
    expect(d.move).toEqual({ tagged: 2, auto: 1, held: 1, moved: 1, note: null });
    expect(d.libraryId).toBe(LIB);
  });

  it('counts only this run’s applied removals, per stage', () => {
    change(1, 1, 'book', 'applied', 'arrivals:7');
    change(3, 2, 'book', 'applied', 'arrivals:7');
    change(3, 3, 'book', 'applied', 'arrivals:7');
    change(3, 4, 'book', 'proposed', 'arrivals:7');
    change(3, 5, 'book', 'applied', 'arrivals:6');
    change(3, 6, 'book', 'applied', 'stage3:1');
    expect(runDetail(db, 7)!.removed).toEqual({ s1: 1, s3: 2 });
  });

  it('counts what each id card listed or wrote for this run only', () => {
    change(4, 1, 'identifiers', 'applied', 'link-discovery:new:7');
    change(4, 2, 'identifiers', 'applied', 'link-discovery:new:7');
    change(4, 3, 'identifiers', 'proposed', 'link-discovery:new:7');
    change(4, 4, 'identifiers', 'applied', 'link-discovery:new:6');
    change(4, 5, 'identifiers', 'applied', 'link-discovery:3');
    change(4, 6, 'series', 'queued', 'rdb-series:new:7');
    change(4, 7, 'identifiers', 'applied', 'bookmeter-listing:new:7');
    change(4, 8, 'identifiers', 'applied', 'bookmeter-listing:7');
    const d = runDetail(db, 7)!;
    expect(d.ids.links).toEqual({ listed: 1, written: 2 });
    expect(d.ids.rdb).toEqual({ listed: 1, written: 0 });
    expect(d.ids.wv).toEqual({ listed: 0, written: 0 });
    // “Bookmeter links”: the daily pass's own changes, not the whole-library run's.
    expect(d.ids.bl).toEqual({ listed: 0, written: 1 });
    expect(d.ids.bm).toEqual({ listed: 0, written: 0 });
  });

  it('counts the replaced books of this run by what they were given', () => {
    const mine = change(3, 1, 'book', 'applied', 'arrivals:7');
    const older = change(3, 2, 'book', 'applied', 'arrivals:6');
    const put = db.prepare(
      `INSERT INTO calibre_inherits (library_id, removed_uuid, removed_calibre_id, kept_uuid, kept_calibre_id,
         removal_change_id, state, decided_at) VALUES (?, ?, 1, ?, 2, ?, ?, 0)`,
    );
    put.run(LIB, 'r1', 'k1', mine, 'proposed');
    put.run(LIB, 'r2', 'k2', mine, 'nothing');
    put.run(LIB, 'r3', 'k3', older, 'proposed');
    expect(runDetail(db, 7)!.inherited).toEqual({ proposed: 1, nothing: 1, gone: 0 });
  });

  it('counts the run’s files by outcome and the questions it left', () => {
    const file = db.prepare(
      `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, outcome, run_id)
       VALUES ('p', ?, 1, 1, 1, 1, 'epub', ?, ?)`,
    );
    file.run('a', 'identical', 7);
    file.run('b', 'identical', 7);
    file.run('c', 'failed', 7);
    file.run('d', 'identical', 6);
    db.prepare(
      `INSERT INTO calibre_arrival_reviews (review_key, kind, run_id, created_at) VALUES ('k', 'better_copy', 7, 0)`,
    ).run();
    const d = runDetail(db, 7)!;
    expect(d.outcomes).toEqual({ identical: 2, failed: 1 });
    expect(d.newReview).toBe(1);
  });
});
