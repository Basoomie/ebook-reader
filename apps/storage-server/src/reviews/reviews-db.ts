/**
 * reviews.db (book reviews on the book page, 2026-12-02, docs/design/book-reviews.md): the
 * reviews read from 読書メーター, Amazon and Natively, beside ttsu.db in DB_DIR so ttsu.db and its
 * snapshots stay small (a few hundred MB of review text in all).
 *
 * Kept per site id (two books sharing an id share their reviews); only the best are kept
 * (読書メーター's best 30 by ナイス of what was read, Amazon's 8, Natively's up to 20).
 *
 * Migrations work like ttsu.db's: applied in order, tracked with PRAGMA user_version, never
 * edited once shipped; a newer file is refused.
 */
import Database from 'better-sqlite3';
import path from 'path';

export const REVIEWS_DB_FILENAME = 'reviews.db';

export function reviewsDbPath(dbDir: string): string {
  return path.join(dbDir, REVIEWS_DB_FILENAME);
}

export const REVIEWS_MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'review sets, reviews, 読書メーター requests and the settings',
    sql: `
      -- One row per site id: what was read and when.
      CREATE TABLE review_sets (
        site          TEXT NOT NULL CHECK (site IN ('bookmeter', 'amazon_jp', 'natively')),
        site_id       TEXT NOT NULL,
        state         TEXT NOT NULL CHECK (state IN ('ok', 'none', 'gone', 'error')),
        -- The site's own review count (読書メーター's 感想, Amazon's ratings, Natively's reviews).
        total         INTEGER,
        -- 読書メーター: reviews read this round, pages read, pages this round reads.
        read_count    INTEGER NOT NULL DEFAULT 0,
        pages_read    INTEGER NOT NULL DEFAULT 0,
        pages_wanted  INTEGER NOT NULL DEFAULT 0,
        -- The 読書メーター setting this round used (pages; 0 = all).
        setting       INTEGER,
        -- Amazon's own AI summary and its aspect lines (JSON array of strings).
        summary       TEXT,
        aspects_json  TEXT CHECK (aspects_json IS NULL OR json_valid(aspects_json)),
        checked_at    INTEGER NOT NULL,
        fails         INTEGER NOT NULL DEFAULT 0,
        error         TEXT,
        PRIMARY KEY (site, site_id)
      );
      CREATE INDEX review_sets_checked ON review_sets (site, checked_at);

      -- The kept reviews, in the order shown (rank 0 first).
      CREATE TABLE reviews (
        site        TEXT NOT NULL,
        site_id     TEXT NOT NULL,
        review_id   TEXT NOT NULL,
        rank        INTEGER NOT NULL,
        author      TEXT,
        date        TEXT,
        stars       INTEGER,
        nice        INTEGER,
        favorites   INTEGER,
        -- none; flag (the site's own spoiler flag); self (the writer's own words say ネタバレ);
        -- parts (Natively: marked parts inside the text, in parts_json).
        spoiler     TEXT NOT NULL CHECK (spoiler IN ('none', 'flag', 'self', 'parts')),
        title       TEXT,
        text        TEXT NOT NULL,
        parts_json  TEXT CHECK (parts_json IS NULL OR json_valid(parts_json)),
        verified    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (site, site_id, review_id),
        FOREIGN KEY (site, site_id) REFERENCES review_sets (site, site_id) ON DELETE CASCADE
      );
      CREATE INDEX reviews_rank ON reviews (site, site_id, rank);

      -- 読書メーター pages asked of the fetch queue (one page at a time per id).
      CREATE TABLE bookmeter_requests (
        site_id     TEXT PRIMARY KEY,
        page        INTEGER NOT NULL,
        request_id  INTEGER NOT NULL,
        priority    INTEGER NOT NULL,
        asked_at    INTEGER NOT NULL
      );

      -- The server's settings (one row, JSON).
      CREATE TABLE review_settings (
        id     INTEGER PRIMARY KEY CHECK (id = 1),
        value  TEXT NOT NULL CHECK (json_valid(value))
      );
    `,
  },
];

export const REVIEWS_SCHEMA_VERSION = REVIEWS_MIGRATIONS[REVIEWS_MIGRATIONS.length - 1].version;

export function migrateReviews(db: Database.Database): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > REVIEWS_SCHEMA_VERSION)
    throw new Error(
      `reviews.db is schema ${current}, newer than this server (${REVIEWS_SCHEMA_VERSION})`,
    );
  for (const m of REVIEWS_MIGRATIONS) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
}

export function openReviewsDb(file: string): Database.Database {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrateReviews(db);
  return db;
}
