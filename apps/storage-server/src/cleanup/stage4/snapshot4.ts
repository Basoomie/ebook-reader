/**
 * What stage 4 reads from the reader's metadata.db snapshot beyond stage 2's book facts: the
 * series, its number and the description (comments), the current values its proposals start
 * from. Read-only.
 */
import Database from 'better-sqlite3';
import { drain, drainAsync } from '../stage2-snapshot';

export interface Stage4Extras {
  series: string | null;
  seriesIndex: number | null;
  comments: string | null;
}

/** Calibre book ids per slice (as stage 2's snapshot read). */
const IDS_PER_SLICE = 250;

/** One range of book ids at a time, `yield` between them; the same result as one whole read. */
function* extrasSlices(db: Database.Database): Generator<void, Map<number, Stage4Extras>> {
  const out = new Map<number, Stage4Extras>();
  const booksIn = db.prepare(
    'SELECT id, series_index FROM books WHERE id BETWEEN ? AND ? ORDER BY id',
  );
  const seriesIn = db.prepare(
    `SELECT l.book, s.name FROM books_series_link l JOIN series s ON s.id = l.series
     WHERE l.book BETWEEN ? AND ? ORDER BY l.id`,
  );
  const commentsIn = db.prepare(
    'SELECT book, text FROM comments WHERE book BETWEEN ? AND ? ORDER BY id',
  );
  const maxId = (db.prepare('SELECT MAX(id) AS m FROM books').get() as { m: number | null }).m ?? 0;
  for (let from = 0; from <= maxId; from += IDS_PER_SLICE) {
    const to = from + IDS_PER_SLICE - 1;
    for (const r of booksIn.all(from, to) as { id: number; series_index: number | null }[]) {
      out.set(r.id, { series: null, seriesIndex: r.series_index, comments: null });
    }
    for (const r of seriesIn.all(from, to) as { book: number; name: string }[]) {
      const e = out.get(r.book);
      if (e) e.series = r.name;
    }
    for (const r of commentsIn.all(from, to) as { book: number; text: string | null }[]) {
      const e = out.get(r.book);
      if (e) e.comments = r.text;
    }
    yield;
  }
  // A book without a series has Calibre's default number (1.0); it means nothing then.
  for (const e of out.values()) if (e.series === null) e.seriesIndex = null;
  return out;
}

export function readStage4Extras(file: string): Map<number, Stage4Extras> {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return drain(extrasSlices(db));
  } finally {
    db.close();
  }
}

/** The same with a turn of the event loop between slices (the batch planner: 0.7 s whole). */
export async function readStage4ExtrasAsync(file: string): Promise<Map<number, Stage4Extras>> {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return await drainAsync(extrasSlices(db));
  } finally {
    db.close();
  }
}
