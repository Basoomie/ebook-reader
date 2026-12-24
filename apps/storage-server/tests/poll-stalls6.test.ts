/**
 * The server's stalls, part 6 (2026-11-30): the character counter's pending books read in windows
 * of the newest-first walk equal one walk, for any cursor and limit (as the thumbnails', part 5).
 */
import path from 'path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { addedWindows, drainWindows } from '../src/catalog/added-walk';
import type { CountsConfig } from '../src/config';
import { CharCountService } from '../src/counts/count-service';
import { SQL_CURRENT, type PendingCursor } from '../src/counts/count-records';
import { migrate } from '../src/db/migrations';
import { makeTempDir } from './helpers/spawn-server';

function rand(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}

/** The walk as one query, before part 6. */
function oneWalk(db: Database.Database, spec: string, limit: number, after?: PendingCursor) {
  const c = after ?? { addedAt: Number.MAX_SAFE_INTEGER, bookId: '￿' };
  return (
    db
      .prepare(
        `SELECT b.id AS book_id, b.added_at
           FROM books b INDEXED BY books_added
           CROSS JOIN book_sources s
             ON s.book_id = b.id AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL
           JOIN libraries l ON l.id = s.library_id AND l.enabled = 1 AND l.available = 1
           LEFT JOIN char_counts c ON c.book_id = b.id
          WHERE s.file_path IS NOT NULL
            AND (s.kind = 'upload' OR s.meta_hash IS NOT NULL)
            AND (b.added_at < @addedAt OR (b.added_at = @addedAt AND b.id < @bookId))
            AND NOT ${SQL_CURRENT}
          ORDER BY b.added_at DESC, b.id DESC LIMIT @limit`,
      )
      .all({ ...c, spec, limit }) as { book_id: string; added_at: number }[]
  ).map((r) => ({ bookId: r.book_id, addedAt: r.added_at }));
}

describe("the character counter's pending books in windows", () => {
  it('equal one walk for any cursor and limit', async () => {
    const dir = makeTempDir('poll-stalls6');
    const db = new Database(path.join(dir, 'ttsu.db'));
    migrate(db);
    const r = rand(9);
    db.exec(`
      INSERT INTO libraries (id, folder, name, language, enabled, available, discovered_at, updated_at)
        VALUES ('on', 'a', 'A', 'ja', 1, 1, 1, 1), ('off', 'b', 'B', 'ja', 0, 1, 1, 1);
    `);
    const book = db.prepare(
      'INSERT INTO books (id, library_id, title, added_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)',
    );
    const source = db.prepare(
      `INSERT INTO book_sources (id, book_id, kind, library_id, calibre_uuid, file_path, file_size,
         meta_hash, calibre_last_modified, missing_at, created_at, updated_at)
       VALUES (?, ?, 'calibre', ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
    );
    const count = db.prepare(
      `INSERT INTO char_counts (book_id, status, characters, source_key, spec, attempts, counted_at, text_language)
       VALUES (?, 'ok', 1, ?, ?, 1, 1, '')`,
    );
    const svc = new CharCountService({
      db,
      calibreDir: dir,
      config: { importFixMode: 'Extended', restrictFixToAnchor: true } as CountsConfig,
      log: () => {},
    });
    db.transaction(() => {
      for (let i = 0; i < 4700; i++) {
        const id = `b${String(Math.floor(r() * 1e9)).padStart(9, '0')}-${i}`;
        const lib = r() < 0.9 ? 'on' : 'off';
        book.run(id, lib, `T${i}`, Math.floor(r() * 300));
        const file = r() < 0.97 ? `f${i}.epub` : null;
        const lm = Math.floor(r() * 3);
        source.run(
          `s${i}`,
          id,
          lib,
          `u${i}`,
          file,
          100 + i,
          r() < 0.98 ? 'h' : null,
          lm,
          r() < 0.05 ? 1 : null,
        );
        // Most books counted already, a few for an older source or spec.
        if (file && r() < 0.94)
          count.run(
            id,
            r() < 0.9 ? `${lm}|${file}|${100 + i}` : 'old',
            r() < 0.95 ? svc.spec : 'v0',
          );
      }
    })();
    const pick = (x: { bookId: string; addedAt: number }) => ({
      bookId: x.bookId,
      addedAt: x.addedAt,
    });
    const all = oneWalk(db, svc.spec, 100000);
    expect(all.length).toBeGreaterThan(200);
    for (const limit of [1, 9, 200, 100000]) {
      let after: PendingCursor | undefined;
      for (let page = 0; page < 6; page++) {
        const want = oneWalk(db, svc.spec, limit, after);
        expect(svc.pending(limit, after).map(pick)).toEqual(want);
        expect((await svc.pendingAsync(limit, after)).map(pick)).toEqual(want);
        if (want.length === 0) break;
        after = want[want.length - 1];
      }
    }
    for (const k of [0, 21, 120, all.length - 2])
      expect((await svc.pendingAsync(40, all[k])).map(pick)).toEqual(
        oneWalk(db, svc.spec, 40, all[k]),
      );
    // Windows smaller than a run of books added together.
    const ids = (cursor: PendingCursor, last: PendingCursor | null, remaining: number) =>
      oneWalk(db, svc.spec, remaining, cursor).filter(
        (b) =>
          !last ||
          b.addedAt > last.addedAt ||
          (b.addedAt === last.addedAt && b.bookId >= last.bookId),
      );
    expect(drainWindows(addedWindows(db, 300, undefined, ids, 7))).toEqual(
      oneWalk(db, svc.spec, 300),
    );
    db.close();
  });
});
