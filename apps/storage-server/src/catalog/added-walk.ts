/**
 * The newest-first walk of books_added (added_at DESC, id DESC) in windows (the server's stalls,
 * parts 5-6, 2026-11-30). The thumbnails' and character counts' background passes look for the
 * next books to do with one query over this walk, cut at a limit; with nothing to do, that query
 * read every book at once (78,000 books: 0.36-0.85 s on the NAS, after every index). Here the walk
 * is read a window of books at a time, each window's matches in the walk's order, so the windows
 * together give exactly the matches of one walk, cut at the same limit.
 */
import type Database from 'better-sqlite3';

/** Position in the newest-first walk. */
export interface AddedCursor {
  addedAt: number;
  bookId: string;
}

/** Books of the walk read per window. */
export const ADDED_WINDOW = 2000;

/** Before the first book of the walk. */
export const WALK_START: AddedCursor = { addedAt: Number.MAX_SAFE_INTEGER, bookId: '￿' };

/** The walk's condition after `cursor` (named @addedAt, @bookId), for `b` = books. */
export const AFTER_CURSOR = '(b.added_at < @addedAt OR (b.added_at = @addedAt AND b.id < @bookId))';
/** The window's lower end, inclusive (named @lastAddedAt, @lastBookId). */
export const DOWN_TO_LAST =
  '(b.added_at > @lastAddedAt OR (b.added_at = @lastAddedAt AND b.id >= @lastBookId))';

/**
 * Runs `matches(cursor, last, remaining)` over consecutive windows (`last` the window's last
 * book, null when the walk ends inside it), `yield` between windows, until `limit` rows.
 */
export function* addedWindows<T>(
  db: Database.Database,
  limit: number,
  after: AddedCursor | undefined,
  matches: (cursor: AddedCursor, last: AddedCursor | null, remaining: number) => T[],
  window = ADDED_WINDOW,
): Generator<void, T[]> {
  let cursor = after ?? WALK_START;
  const edge = db.prepare(
    `SELECT added_at AS addedAt, id AS bookId FROM books INDEXED BY books_added
     WHERE added_at < ? OR (added_at = ? AND id < ?)
     ORDER BY added_at DESC, id DESC LIMIT 1 OFFSET ?`,
  );
  const out: T[] = [];
  for (;;) {
    const last = (edge.get(cursor.addedAt, cursor.addedAt, cursor.bookId, window - 1) ??
      null) as AddedCursor | null;
    out.push(...matches(cursor, last, limit - out.length));
    if (!last || out.length >= limit) return out;
    cursor = last;
    yield;
  }
}

/** Runs a slice generator to its end in one go. */
export function drainWindows<T>(it: Generator<void, T>): T {
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}

/** Runs a slice generator with a turn of the event loop between slices. */
export async function drainWindowsAsync<T>(it: Generator<void, T>): Promise<T> {
  let r = it.next();
  while (!r.done) {
    await new Promise<void>((res) => setImmediate(res));
    r = it.next();
  }
  return r.value;
}
