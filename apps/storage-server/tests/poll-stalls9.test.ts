/**
 * The server's stalls, part 9 (2026-11-30): cleanup.db 57's batch item counts stay equal to
 * counting the rows through any mix of changes, and new arrivals' library list read through
 * text_facts_present is the old list in the old order.
 */
import { describe, expect, it } from 'vitest';
import { BatchService } from '../src/cleanup/batches';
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

const cleanupDb = () => {
  const s = initCleanupDatabase(makeTempDir('poll-stalls9'));
  if (!s.ok) throw new Error(s.error);
  return s.db;
};

describe("batch items' counts kept by triggers", () => {
  it('equal counting the rows through inserts, updates and deletes', () => {
    const db = cleanupDb();
    const r = rand(31);
    const states = [
      'pending',
      'verified',
      'exported',
      'tagged',
      'removed',
      'restored',
      'failed',
      'skipped',
    ];
    const batches = ['b1', 'b2', 'b3'];
    for (const id of batches)
      db.prepare(
        `INSERT INTO batches (id, stage, library_id, kind, state, item_count, created_at, updated_at)
         VALUES (?, 2, 'lib', 'apply', 'applied', 0, 0, 0)`,
      ).run(id);
    const change = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, new_json,
         source, class, state, created_at, updated_at)
       VALUES (2, 'lib', ?, ?, 'title', '"x"', 'test', 'auto', 'queued', 0, 0)`,
    );
    const item = db.prepare(
      `INSERT INTO batch_items (batch_id, change_id, position, state, updated_at) VALUES (?, ?, ?, ?, 0)`,
    );
    // Only the counts are read (no batch is written): the service's own method on this database.
    const svc = {
      itemCounts: (b: string) =>
        BatchService.prototype.itemCounts.call({ db } as unknown as BatchService, b),
    };
    const counted = (b: string) =>
      Object.fromEntries(
        (
          db
            .prepare(
              'SELECT state, COUNT(*) AS n FROM batch_items WHERE batch_id = ? GROUP BY state',
            )
            .all(b) as { state: string; n: number }[]
        ).map((x) => [x.state, x.n]),
      );
    for (let i = 0; i < 1200; i++) {
      const op = r();
      const ids = (db.prepare('SELECT id FROM batch_items').all() as { id: number }[]).map(
        (x) => x.id,
      );
      if (op < 0.45 || ids.length === 0) {
        const c = change.run(i, `u${i}`).lastInsertRowid;
        item.run(pick(r, batches), c, i, pick(r, states));
      } else if (op < 0.9) {
        const col = pick(r, ['state', 'batch_id', 'detail']);
        const value =
          col === 'state' ? pick(r, states) : col === 'batch_id' ? pick(r, batches) : 'x';
        db.prepare(`UPDATE batch_items SET ${col} = ? WHERE id = ?`).run(value, pick(r, ids));
      } else {
        db.prepare('DELETE FROM batch_items WHERE id = ?').run(pick(r, ids));
      }
      if (i % 100 === 0) for (const b of batches) expect(svc.itemCounts(b)).toEqual(counted(b));
    }
    for (const b of [...batches, 'none']) {
      expect(svc.itemCounts(b)).toEqual(counted(b));
      expect(Object.keys(svc.itemCounts(b))).toEqual(Object.keys(counted(b)));
    }
    db.close();
  });
});

describe("new arrivals' library list", () => {
  it('is the old list in the old order', () => {
    const db = cleanupDb();
    const r = rand(37);
    const ins = db.prepare(
      `INSERT INTO text_facts (library_id, calibre_id, calibre_uuid, file_path, samples, image_only, error)
       VALUES (?, ?, ?, 'f', ?, ?, ?)`,
    );
    db.transaction(() => {
      for (let i = 0; i < 3000; i++)
        ins.run(
          pick(r, ['lib-a', 'lib-b']),
          i,
          `${Math.floor(r() * 1e9).toString(16)}-${i}`,
          pick(r, [0, 3, 12, null]),
          r() < 0.1 ? 1 : 0,
          r() < 0.05 ? 'broken' : null,
        );
    })();
    const W = `library_id = ? AND error IS NULL AND image_only = 0 AND samples > 0`;
    for (const lib of ['lib-a', 'lib-b']) {
      const old = db
        .prepare(`SELECT calibre_id FROM text_facts INDEXED BY text_facts_uuid WHERE ${W}`)
        .all(lib);
      const now = db
        .prepare(`SELECT calibre_id FROM text_facts INDEXED BY text_facts_present WHERE ${W}`)
        .all(lib);
      expect(now).toEqual(old);
      const plan = (
        db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT calibre_id FROM text_facts INDEXED BY text_facts_present WHERE ${W}`,
          )
          .all(lib) as { detail: string }[]
      )
        .map((x) => x.detail)
        .join(' ');
      expect(plan).toContain('COVERING INDEX text_facts_present');
    }
    db.close();
  });
});
