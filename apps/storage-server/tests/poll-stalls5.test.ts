/**
 * The server's stalls, part 5 (2026-11-30): the thumbnails' pending books read in windows equal
 * one walk of the newest-first index, for any cursor and limit; the moved books' count reads
 * cleanup.db 53's index.
 */
import path from 'path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { migrate } from '../src/db/migrations';
import { ThumbnailService, type PendingCursor } from '../src/thumbnails/thumbnails';
import { makeTempDir } from './helpers/spawn-server';

function rand(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}

/** The walk as one query, before part 5. */
function oneWalk(db: Database.Database, limit: number, after?: PendingCursor) {
  const c = after ?? { addedAt: Number.MAX_SAFE_INTEGER, bookId: '￿' };
  return (
    db
      .prepare(
        `SELECT b.id AS book_id, b.added_at FROM books b INDEXED BY books_added
         CROSS JOIN book_sources s
           ON s.book_id = b.id AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL
         JOIN libraries l ON l.id = s.library_id AND l.enabled = 1 AND l.available = 1
         LEFT JOIN thumbnails t ON t.book_id = b.id
         WHERE s.has_cover = 1
           AND (b.added_at < ? OR (b.added_at = ? AND b.id < ?))
           AND (t.book_id IS NULL OR t.spec <> 1 OR t.source_key <> (COALESCE(s.calibre_last_modified, '') || '|' ||
             COALESCE(s.calibre_path, 'upload:' || COALESCE(s.content_hash, '')) || '|' || s.has_cover))
         ORDER BY b.added_at DESC, b.id DESC LIMIT ?`,
      )
      .all(c.addedAt, c.addedAt, c.bookId, limit) as { book_id: string; added_at: number }[]
  ).map((r) => ({ bookId: r.book_id, addedAt: r.added_at }));
}

describe("the thumbnails' pending books in windows", () => {
  it('equal one walk for any cursor and limit', async () => {
    const dir = makeTempDir('poll-stalls5');
    const db = new Database(path.join(dir, 'ttsu.db'));
    migrate(db);
    const r = rand(3);
    db.exec(`
      INSERT INTO libraries (id, folder, name, language, enabled, available, discovered_at, updated_at)
        VALUES ('on', 'a', 'A', 'ja', 1, 1, 1, 1), ('off', 'b', 'B', 'ja', 0, 1, 1, 1);
    `);
    const book = db.prepare(
      'INSERT INTO books (id, library_id, title, added_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)',
    );
    const source = db.prepare(
      `INSERT INTO book_sources (id, book_id, kind, library_id, calibre_uuid, calibre_path, has_cover,
         calibre_last_modified, missing_at, created_at, updated_at)
       VALUES (?, ?, 'calibre', ?, ?, ?, ?, ?, ?, 1, 1)`,
    );
    const thumb = db.prepare(
      `INSERT INTO thumbnails (book_id, status, source_key, spec, generated_at) VALUES (?, 'ok', ?, ?, 1)`,
    );
    db.transaction(() => {
      for (let i = 0; i < 5200; i++) {
        const id = `b${String(Math.floor(r() * 1e9)).padStart(9, '0')}-${i}`;
        // Many books share an added_at (a whole import at once).
        const added = Math.floor(r() * 400);
        const lib = r() < 0.9 ? 'on' : 'off';
        book.run(id, lib, `T${i}`, added);
        const cover = r() < 0.8 ? 1 : 0;
        const lm = Math.floor(r() * 3);
        source.run(`s${i}`, id, lib, `u${i}`, `p${i}`, cover, lm, r() < 0.05 ? 1 : null);
        // Most books already have their thumbnail (nothing pending for long stretches).
        if (r() < 0.93)
          thumb.run(id, r() < 0.9 ? `${lm}|p${i}|${cover}` : 'old', r() < 0.97 ? 1 : 0);
      }
    })();
    const svc = new ThumbnailService({
      db,
      calibreDir: dir,
      cacheDir: dir,
      concurrency: 1,
      perSecond: 0,
      background: false,
    });
    const pick = (x: { bookId: string; addedAt: number }) => ({
      bookId: x.bookId,
      addedAt: x.addedAt,
    });
    const all = oneWalk(db, 100000);
    expect(all.length).toBeGreaterThan(200);
    for (const limit of [1, 7, 200, 100000]) {
      let after: PendingCursor | undefined;
      for (let page = 0; page < 6; page++) {
        const want = oneWalk(db, limit, after);
        expect(svc.pending(limit, after).map(pick)).toEqual(want);
        expect((await svc.pendingAsync(limit, after)).map(pick)).toEqual(want);
        if (want.length === 0) break;
        after = want[want.length - 1];
      }
    }
    // Cursors in the middle of a run of books added together.
    for (const k of [0, 13, 150, all.length - 2])
      expect((await svc.pendingAsync(50, all[k])).map(pick)).toEqual(oneWalk(db, 50, all[k]));
    db.close();
  });
});

describe("the moved books' count", () => {
  it('reads the (library, state) index alone', () => {
    const s = initCleanupDatabase(makeTempDir('poll-stalls5-c'));
    if (!s.ok) throw new Error(s.error);
    const detail = (
      s.db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM calibre_moves WHERE from_library_id = ? AND state = 'moved'`,
        )
        .all('lib') as { detail: string }[]
    )
      .map((r) => r.detail)
      .join(' ');
    expect(detail).toContain('COVERING INDEX calibre_moves_state');
    s.db.close();
  });
});
