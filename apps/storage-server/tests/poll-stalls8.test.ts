/**
 * The server's stalls, part 8 (2026-11-30): the stage-4 card's field counts from
 * proposal_counts, the planner's held long names by cleanup.db 55's review index and the move
 * card's last moves by cleanup.db 56's index equal the old queries.
 */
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

describe("the /cleanup page's polls and the planner's held names", () => {
  it('read the new tables and indexes with the same answers', () => {
    const s = initCleanupDatabase(makeTempDir('poll-stalls8'));
    if (!s.ok) throw new Error(s.error);
    const db = s.db;
    const r = rand(21);
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, new_json,
         source, class, state, analysis_id, review_reason, decided_by, evidence_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '"x"', 'test', ?, ?, ?, ?, ?, ?, 0, 0)`,
    );
    db.transaction(() => {
      for (let i = 0; i < 4000; i++)
        ins.run(
          pick(r, [2, 4, 4, 5]),
          pick(r, ['lib-a', 'lib-b']),
          i,
          `u${i}`,
          pick(r, ['title', 'authors', 'series', 'tags']),
          pick(r, ['auto', 'review']),
          pick(r, ['proposed', 'proposed', 'queued', 'skipped']),
          pick(r, ['an-1', 'an-2', null]),
          pick(r, [null, 'Too long', 'Other']),
          r() < 0.1 ? 'user' : null,
          pick(r, ['{}', '{"unconfirmed":true}', '{"unconfirmed":0}']),
        );
    })();
    for (const lib of ['lib-a', 'lib-b'])
      for (const a of ['an-1', 'an-2']) {
        const old = db
          .prepare(
            `SELECT field, class, COUNT(*) AS n FROM proposed_changes WHERE stage = 4 AND library_id = ?
             AND state = 'proposed' AND analysis_id = ? GROUP BY field, class`,
          )
          .all(lib, a);
        const now = db
          .prepare(
            `SELECT field, class, SUM(n) AS n FROM proposal_counts WHERE stage = 4 AND library_id = ?
             AND state = 'proposed' AND analysis_id = ? GROUP BY field, class HAVING SUM(n) > 0
             ORDER BY field, class`,
          )
          .all(lib, a);
        expect(now).toEqual(old);
        for (const stage of [2, 4, 5]) {
          const held = (index: string) =>
            (
              db
                .prepare(
                  `SELECT id FROM proposed_changes ${index}
                   WHERE stage = ? AND state = 'proposed' AND class = 'review' AND library_id = ?
                     AND review_reason = ? AND decided_by IS NULL
                     AND COALESCE(json_extract(evidence_json, '$.unconfirmed'), 0) = 0`,
                )
                .all(stage, lib, 'Too long') as { id: number }[]
            )
              .map((x) => x.id)
              .sort((x, y) => x - y);
          expect(held('INDEXED BY proposed_changes_review')).toEqual(held(''));
        }
      }
    // The last moves, by time.
    const batch = db.prepare(
      `INSERT INTO batches (id, stage, library_id, kind, state, item_count, created_at, updated_at)
       VALUES ('b', 11, 'lib-a', 'apply', 'applied', 0, 0, 0)`,
    );
    batch.run();
    const move = db.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
         to_library_id, to_calibre_id, to_uuid, handoff_json, state, moved_at)
       VALUES (?, 'b', ?, ?, ?, 'lib-m', ?, ?, ?, 'moved', ?)`,
    );
    const ids = (db.prepare('SELECT id FROM proposed_changes').all() as { id: number }[]).map(
      (x) => x.id,
    );
    db.transaction(() => {
      for (let i = 0; i < 900; i++)
        move.run(
          ids[i],
          pick(r, ['lib-a', 'lib-b']),
          i,
          `u${i}`,
          i,
          `m${i}`,
          JSON.stringify({ big: 'x'.repeat(2000) }),
          Math.floor(r() * 500),
        );
    })();
    for (const lib of ['lib-a', 'lib-b']) {
      const last = (index: string) =>
        (
          db
            .prepare(
              `SELECT moved_at FROM calibre_moves INDEXED BY ${index}
               WHERE from_library_id = ? ORDER BY moved_at DESC LIMIT 200`,
            )
            .all(lib) as { moved_at: number }[]
        ).map((x) => x.moved_at);
      expect(last('calibre_moves_moved')).toEqual(last('calibre_moves_from'));
    }
    const plan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT moved_at FROM calibre_moves INDEXED BY calibre_moves_moved
           WHERE from_library_id = ? ORDER BY moved_at DESC LIMIT 200`,
        )
        .all('lib-a') as { detail: string }[]
    )
      .map((x) => x.detail)
      .join(' ');
    expect(plan).toContain('COVERING INDEX calibre_moves_moved');
    expect(plan).not.toContain('TEMP B-TREE');
    db.close();
  });
});
