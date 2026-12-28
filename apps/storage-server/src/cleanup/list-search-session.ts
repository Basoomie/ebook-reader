/**
 * One search of the cleanup's lists on a pair of connections (list-search.ts): the books it finds
 * as temp tables beside cleanup.db, kept for the next page and the count, then the list's own
 * statement. Runs in the worker (or in place on in-memory databases).
 */
import type Database from 'better-sqlite3';
import { foldForSearch } from '../catalog/fold';
import { likePattern } from '../catalog/search-sql';

export interface ListQuery {
  words: string[];
  sql: string;
  args: unknown[];
  /** One row (`get`) instead of all. */
  one: boolean;
}

/** The found books are looked up again after this long (the next page, a poll: the same ones). */
const KEEP_MS = 60_000;
/**
 * Up to this many found books their batches are reached from the books' changes, above it from
 * the batches (live-size copy, 2026-12-27: 283 books 81 against 1,114 ms, 2,087 books 892 against
 * 323 ms, 46,913 books 10,727 against 30 ms).
 */
const FEW_BOOKS = 1_000;
export class ListSearchSession {
  private words: string[] = [];
  private filled: {
    key: string;
    at: number;
    books: number;
    changes: boolean;
    batches: boolean;
  } | null = null;

  constructor(
    private readonly cleanup: Database.Database,
    private readonly main: Database.Database,
    private readonly now: () => number = Date.now,
  ) {
    cleanup.function('list_has', { varargs: true }, (...texts: unknown[]) => {
      const text = foldForSearch(texts.filter((t) => typeof t === 'string').join('\n'));
      return this.words.every((w) => text.includes(w)) ? 1 : 0;
    });
    cleanup.exec(
      `CREATE TEMP TABLE IF NOT EXISTS list_found (uuid TEXT PRIMARY KEY) WITHOUT ROWID;
       CREATE TEMP TABLE IF NOT EXISTS list_found_reader (book_id TEXT PRIMARY KEY) WITHOUT ROWID;
       CREATE TEMP TABLE IF NOT EXISTS list_found_change (id INTEGER PRIMARY KEY);
       CREATE TEMP TABLE IF NOT EXISTS list_found_batch (batch_id TEXT PRIMARY KEY) WITHOUT ROWID;
       CREATE TEMP TABLE IF NOT EXISTS list_libraries (id TEXT PRIMARY KEY) WITHOUT ROWID;`,
    );
  }

  query(q: ListQuery): unknown {
    this.words = q.words;
    this.fill();
    if (q.sql.includes('list_found_batch')) this.fillBatches();
    if (q.sql.includes('list_found_change')) this.fillChanges();
    const stmt = this.cleanup.prepare(q.sql);
    return q.one ? stmt.get(...q.args) : stmt.all(...q.args);
  }

  private fill(): void {
    const key = JSON.stringify(this.words);
    const now = this.now();
    if (this.filled?.key === key && now - this.filled.at < KEEP_MS) return;
    this.filled = null;
    const word = `(b.title_fold LIKE ? ESCAPE '!'
        OR b.series_id IN (SELECT id FROM series WHERE name_fold LIKE ? ESCAPE '!')
        OR b.id IN (SELECT ba.book_id FROM book_authors ba JOIN authors a ON a.id = ba.author_id
                    WHERE a.name_fold LIKE ? ESCAPE '!'))`;
    // Copies the cleanup removed are still in the reader's index, flagged missing: found too.
    const books = this.main
      .prepare(`SELECT b.id FROM books b WHERE ${this.words.map(() => word).join(' AND ')}`)
      .pluck()
      .all(...this.words.flatMap((w) => Array<string>(3).fill(likePattern(w)))) as string[];
    const sources = this.main
      .prepare(
        `SELECT s.calibre_uuid FROM json_each(?) j CROSS JOIN book_sources s ON s.book_id = j.value
         WHERE s.calibre_uuid IS NOT NULL`,
      )
      .pluck()
      .all(JSON.stringify(books)) as string[];
    const db = this.cleanup;
    db.exec('DELETE FROM temp.list_found; DELETE FROM temp.list_found_reader');
    db.prepare(
      'INSERT OR IGNORE INTO temp.list_found_reader (book_id) SELECT value FROM json_each(?)',
    ).run(JSON.stringify(books));
    db.prepare('INSERT OR IGNORE INTO temp.list_found (uuid) SELECT value FROM json_each(?)').run(
      JSON.stringify(sources),
    );
    // Books without an EPUB are not in the reader's index: by the title and authors kept here.
    db.prepare(
      `INSERT OR IGNORE INTO temp.list_found (uuid)
         SELECT calibre_uuid FROM calibre_format_books WHERE list_has(title, authors_json)`,
    ).run();
    // A moved book has another uuid in each library: rows from before and after the move.
    db.prepare(
      `INSERT OR IGNORE INTO temp.list_found (uuid)
         SELECT j.value FROM calibre_moves m, json_each(json_array(m.from_uuid, m.to_uuid, m.back_uuid)) j
         WHERE j.value IS NOT NULL
           AND (m.from_uuid IN (SELECT uuid FROM temp.list_found)
             OR m.to_uuid IN (SELECT uuid FROM temp.list_found)
             OR m.back_uuid IN (SELECT uuid FROM temp.list_found))`,
    ).run();
    // The libraries that have changes, by jumps through the (library_id, calibre_uuid) index.
    db.exec(
      `DELETE FROM temp.list_libraries;
       INSERT INTO temp.list_libraries (id)
         WITH RECURSIVE l(id) AS (
           SELECT MIN(library_id) FROM proposed_changes
           UNION ALL
           SELECT (SELECT MIN(library_id) FROM proposed_changes WHERE library_id > l.id)
           FROM l WHERE l.id IS NOT NULL)
         SELECT id FROM l WHERE id IS NOT NULL;`,
    );
    const { n } = db.prepare('SELECT COUNT(*) AS n FROM temp.list_found').get() as { n: number };
    this.filled = { key, at: now, books: n, changes: false, batches: false };
  }

  /**
   * The changes of the found books, once per search: the lists of changes count and page through
   * indexes that hold the change's id but not its book, so each row costs one look-up here.
   */
  private fillChanges(): void {
    if (!this.filled || this.filled.changes) return;
    this.cleanup.exec('DELETE FROM temp.list_found_change');
    this.cleanup
      .prepare(
        `INSERT INTO temp.list_found_change (id)
         SELECT pc.id FROM temp.list_found lf CROSS JOIN temp.list_libraries ll
           CROSS JOIN proposed_changes pc INDEXED BY proposed_changes_book
         WHERE pc.library_id = ll.id AND pc.calibre_uuid = lf.uuid`,
      )
      .run();
    this.filled.changes = true;
  }

  /** The batches holding a change of a found book: only the lists of batches ask for them. */
  private fillBatches(): void {
    if (!this.filled || this.filled.batches) return;
    const db = this.cleanup;
    db.exec(
      `DELETE FROM temp.list_found_batch;
       INSERT OR IGNORE INTO temp.list_found_batch (batch_id) ${
         this.filled.books <= FEW_BOOKS
           ? `SELECT i.batch_id FROM temp.list_found lf CROSS JOIN temp.list_libraries ll
                CROSS JOIN proposed_changes pc INDEXED BY proposed_changes_book
                CROSS JOIN batch_items i ON i.change_id = pc.id
              WHERE pc.library_id = ll.id AND pc.calibre_uuid = lf.uuid`
           : `SELECT b.id FROM batches b WHERE EXISTS (
                SELECT 1 FROM batch_items i JOIN proposed_changes c ON c.id = i.change_id
                WHERE i.batch_id = b.id AND c.calibre_uuid IN (SELECT uuid FROM temp.list_found))`
       };`,
    );
    this.filled.batches = true;
  }
}
