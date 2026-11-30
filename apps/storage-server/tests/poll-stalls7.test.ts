/**
 * The server's stalls, part 7 (2026-11-30): the review list's page and count read cleanup.db 55's
 * index and give the same rows, in the same order, as before.
 */
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { makeTempDir } from './helpers/spawn-server';

function rand(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}
const pick = <T>(r: () => number, a: readonly T[]) => a[Math.floor(r() * a.length)];

const WHERE = `class = 'review' AND state = 'proposed' AND decided_by IS NULL AND library_id = ?`;
const page = (db: Database.Database, index: string, lib: string, offset: number) =>
  db
    .prepare(
      `SELECT id, stage, review_reason FROM proposed_changes INDEXED BY ${index}
       WHERE ${WHERE} ORDER BY stage, review_reason, id LIMIT 50 OFFSET ?`,
    )
    .all(lib, offset);
const count = (db: Database.Database, index: string, lib: string) =>
  (
    db
      .prepare(`SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY ${index} WHERE ${WHERE}`)
      .get(lib) as { n: number }
  ).n;

describe('the review list', () => {
  it('gives the same page and count from its own index', () => {
    const s = initCleanupDatabase(makeTempDir('poll-stalls7'));
    if (!s.ok) throw new Error(s.error);
    const db = s.db;
    const r = rand(5);
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, new_json,
         source, class, state, review_reason, decided_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'title', '"x"', 'test', ?, ?, ?, ?, 0, 0)`,
    );
    db.transaction(() => {
      for (let i = 0; i < 3000; i++)
        ins.run(
          pick(r, [2, 3, 4, 5, 12]),
          pick(r, ['lib-a', 'lib-b']),
          i,
          `u${i}`,
          pick(r, ['review', 'review', 'auto']),
          pick(r, ['proposed', 'proposed', 'skipped', 'applied']),
          pick(r, [null, 'Too long', 'Changed in Calibre', 'B', 'a']),
          r() < 0.1 ? 'user' : null,
        );
    })();
    // Changes after the index exists (it follows them).
    db.prepare(`UPDATE proposed_changes SET decided_by = 'user' WHERE id % 17 = 0`).run();
    db.prepare(`UPDATE proposed_changes SET class = 'review' WHERE id % 23 = 0`).run();
    for (const lib of ['lib-a', 'lib-b', 'lib-c']) {
      expect(count(db, 'proposed_changes_review', lib)).toBe(
        count(db, 'proposed_changes_counts', lib),
      );
      for (const offset of [0, 50, 400, 900])
        expect(page(db, 'proposed_changes_review', lib, offset)).toEqual(
          page(db, 'proposed_changes_stage', lib, offset),
        );
    }
    const plan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_review WHERE ${WHERE}`,
        )
        .all('lib-a') as { detail: string }[]
    )
      .map((x) => x.detail)
      .join(' ');
    expect(plan).toContain('COVERING INDEX proposed_changes_review');
    db.close();
  });
});
