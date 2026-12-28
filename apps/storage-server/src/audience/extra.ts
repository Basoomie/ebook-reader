/**
 * Answers for light novels the rules have no clue for (ttsu.db `audience_extra`, migration 54), by
 * where they come from: `list` = the checked list (checked-list.ts), `lookup` = a new arrival's own
 * lookup. The rules always win: an extra answer shows only where they find no clue at all (`noClue`
 * in rules.ts), it is never a clue for another book, and yours wins over both.
 *
 * Kept under the app's own book id, so a book that gets another Calibre uuid keeps its answer.
 */
import type Database from 'better-sqlite3';
import { CHECKED_LIST } from './checked-list';

export type ExtraSource = 'list' | 'lookup';
export type ExtraValue = 1 | 2;
/** A book of the checked list that has no row yet. */
export type Listed = [bookId: string, value: ExtraValue];

/** Every book's extra answer (the list before a lookup), and the list's rows still to be saved. */
export function readExtra(
  db: Database.Database,
  list: ReadonlyMap<string, ExtraValue> = CHECKED_LIST,
): { extra: Map<string, ExtraValue>; listed: Listed[] } {
  const extra = new Map<string, ExtraValue>();
  const saved = new Set<string>();
  for (const [id, source, value] of db
    // 'lookup' first: a book's list answer is put over it.
    .prepare('SELECT book_id, source, value FROM audience_extra ORDER BY source DESC')
    .raw()
    .iterate() as Iterable<[string, ExtraSource, ExtraValue]>) {
    extra.set(id, value);
    if (source === 'list') saved.add(id);
  }
  const listed: Listed[] = [];
  for (const [id, uuid] of db
    .prepare("SELECT book_id, calibre_uuid FROM book_sources WHERE kind = 'calibre'")
    .raw()
    .iterate() as Iterable<[string, string]>) {
    const value = list.get(uuid);
    if (value === undefined || saved.has(id)) continue;
    saved.add(id);
    extra.set(id, value);
    listed.push([id, value]);
  }
  return { extra, listed };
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

/** Saves the list's answers for books that have none yet (a book deleted meanwhile is skipped). */
export function saveListed(db: Database.Database, listed: readonly Listed[], at: number): void {
  const put = db.prepare(
    `INSERT INTO audience_extra (book_id, source, value, at)
     SELECT id, 'list', ?, ? FROM books WHERE id = ? ON CONFLICT DO NOTHING`,
  );
  db.transaction(() => {
    for (const [id, value] of listed) put.run(value, at, id);
  })();
}
