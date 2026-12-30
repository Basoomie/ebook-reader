/**
 * Answers for light novels the rules have no clue for (ttsu.db `audience_extra`, migration 54), by
 * where they come from: `list` = checked by hand once (2026-12-28; the rows are the only copy, no
 * book is named in the code), `lookup` = a new arrival's own lookup. The rules always win: an extra
 * answer shows only where they find no clue at all (`noClue` in rules.ts), it is never a clue for
 * another book, and yours wins over both.
 *
 * Kept under the app's own book id, so a book that gets another Calibre uuid keeps its answer.
 */
import type Database from 'better-sqlite3';

export type ExtraSource = 'list' | 'lookup';
export type ExtraValue = 1 | 2;

/** Every book's extra answer (one checked by hand before a lookup). */
export function readExtra(db: Database.Database): Map<string, ExtraValue> {
  return new Map(
    db
      // 'lookup' first: a book's checked answer is put over it.
      .prepare('SELECT book_id, value FROM audience_extra ORDER BY source DESC')
      .raw()
      .all() as [string, ExtraValue][],
  );
}

/** A new light novel's own lookup (src/audience-lookup/): its answer, and what it was told. */
export interface LookedUp {
  bookId: string;
  value: ExtraValue;
  /** JSON: what BookLive and each model said. */
  note: string;
}

export function saveLookedUp(
  db: Database.Database,
  answers: readonly LookedUp[],
  at: number,
): void {
  const put = db.prepare(
    `INSERT INTO audience_extra (book_id, source, value, at, note)
     SELECT id, 'lookup', ?, ?, ? FROM books WHERE id = ?
     ON CONFLICT (book_id, source) DO UPDATE
       SET value = excluded.value, at = excluded.at, note = excluded.note`,
  );
  db.transaction(() => {
    for (const a of answers) put.run(a.value, at, a.note, a.bookId);
  })();
}
