/**
 * Stage 8's gate: a labeled Calibre id followed to the book that took its place, through the
 * records the cleanup already keeps (no Calibre read):
 *
 * - removed by stage 1 or 3, or replaced by a new arrival's better copy (`undo_records`, the same
 *   text proven by those stages): the kept copy; a removal Undo put back: the restored book;
 * - folded into its EPUB twin by "Books without an EPUB" (`calibre_format_writes` kind fold):
 *   the twin;
 * - moved to another library by manga part A (`calibre_moves`): nothing in this library (the
 *   label stays as written); a move Undo put back: the book moved back.
 *
 * Followed as far as the records go (a kept copy replaced again is followed again). An id with no
 * record is the book itself (still there, or gone with no successor: kept as written).
 */
import type Database from 'better-sqlite3';

export interface FollowedLabel {
  id: string;
  from: number[];
  to: number[];
}

/** One step from an id: the ids that took its place in this library (null: moved out of it). */
type Step = (number | null)[];

export function ebookSuccessors(
  db: Database.Database,
  libraryId: string,
): (ids: number[]) => number[] {
  const steps = new Map<number, Step>();
  const add = (from: number, to: number | null) => {
    if (to === from) return;
    const s = steps.get(from);
    if (s) s.push(to);
    else steps.set(from, [to]);
  };
  for (const r of db
    .prepare(
      `SELECT removed_calibre_id AS a, kept_calibre_id AS k, restored_at AS ra,
         restored_calibre_id AS rid FROM undo_records WHERE library_id = ?`,
    )
    .all(libraryId) as { a: number; k: number; ra: number | null; rid: number | null }[]) {
    if (r.ra === null) add(r.a, r.k);
    else if (r.rid !== null) add(r.a, r.rid);
  }
  for (const r of db
    .prepare(
      `SELECT calibre_id AS a, twin_id AS k FROM calibre_format_writes
       WHERE library_id = ? AND kind = 'fold' AND state = 'written' AND twin_id IS NOT NULL`,
    )
    .all(libraryId) as { a: number; k: number }[])
    add(r.a, r.k);
  for (const r of db
    .prepare(
      `SELECT from_calibre_id AS a, state, back_calibre_id AS b FROM calibre_moves
       WHERE from_library_id = ?`,
    )
    .all(libraryId) as { a: number; state: string; b: number | null }[]) {
    if (r.state === 'moved') add(r.a, null);
    else if (r.b !== null) add(r.a, r.b);
  }

  const follow = (id: number): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    const walk = (x: number) => {
      if (seen.has(x)) return;
      seen.add(x);
      const s = steps.get(x);
      if (!s) {
        out.push(x);
        return;
      }
      for (const y of s) if (y !== null) walk(y);
    };
    walk(id);
    // Moved out of this library (or a loop): nothing here took its place; kept as written.
    return out.length ? out : [id];
  };
  return (ids) => [...new Set(ids.flatMap(follow))].sort((a, b) => a - b);
}

/**
 * Stage 8's gate: the ebook was added to Calibre after the labels were made (from the library of
 * 2026-11-22; the new arrivals' baseline was taken 2026-11-23 01:01 UTC and their first book came
 * 2026-11-25), as the cleanup recorded it (`calibre_known_books`):
 * brought in by the new arrivals (import), added by hand, or moved in from another library. Books
 * the baseline found, an EPUB given to a book already there (format) and a book Undo put back were
 * all in the library the labels were made from.
 */
export function ebookAddedLater(
  db: Database.Database,
  libraryId: string,
): (calibreId: number) => boolean {
  const q = db.prepare(
    `SELECT 1 FROM calibre_known_books WHERE library_id = ? AND calibre_id = ?
       AND origin IN ('import', 'hand', 'move')`,
  );
  return (id) => q.get(libraryId, id) !== undefined;
}
