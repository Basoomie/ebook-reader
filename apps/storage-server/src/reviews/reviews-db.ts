/**
 * reviews.db (book reviews on the book page, 2026-12-02, docs/design/book-reviews.md): the
 * reviews read from 読書メーター, Amazon and Natively (and, for English books since migration 3,
 * Goodreads and Amazon US's summary), beside ttsu.db in DB_DIR so ttsu.db and its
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
  {
    version: 2,
    name: 'what readers say: the AI queue and the cards',
    sql: `
      -- The shared AI layer's queue (src/ai/runner.ts), the same shape as summaries.db's.
      CREATE TABLE ai_items (
        stage             TEXT NOT NULL,
        item_key          TEXT NOT NULL,
        evidence          BLOB NOT NULL,
        evidence_version  INTEGER NOT NULL,
        evidence_hash     TEXT NOT NULL,
        labeled           INTEGER NOT NULL DEFAULT 0,
        updated_at        INTEGER NOT NULL,
        PRIMARY KEY (stage, item_key)
      );
      CREATE TABLE ai_requests (
        id                 INTEGER PRIMARY KEY,
        stage              TEXT NOT NULL,
        item_key           TEXT NOT NULL,
        role               TEXT NOT NULL,
        provider           TEXT NOT NULL CHECK (provider IN ('anthropic', 'openai')),
        model              TEXT NOT NULL,
        prompt_version     TEXT NOT NULL,
        evidence_hash      TEXT NOT NULL,
        state              TEXT NOT NULL
                           CHECK (state IN ('queued', 'sent', 'answered', 'blocked', 'invalid', 'failed')),
        mode               TEXT CHECK (mode IS NULL OR mode IN ('direct', 'batch')),
        batch_id           TEXT,
        attempts           INTEGER NOT NULL DEFAULT 0,
        answer_json        TEXT CHECK (answer_json IS NULL OR json_valid(answer_json)),
        raw_text           TEXT,
        input_tokens       INTEGER,
        output_tokens      INTEGER,
        cache_read_tokens  INTEGER,
        cost_usd           REAL,
        error              TEXT,
        run_id             TEXT,
        labeled            INTEGER NOT NULL DEFAULT 0,
        created_at         INTEGER NOT NULL,
        sent_at            INTEGER,
        answered_at        INTEGER,
        UNIQUE (stage, item_key, model, prompt_version, evidence_hash)
      );
      CREATE INDEX ai_requests_state ON ai_requests (stage, state, model, labeled);
      CREATE INDEX ai_requests_batch ON ai_requests (batch_id) WHERE batch_id IS NOT NULL;
      CREATE INDEX ai_requests_run ON ai_requests (run_id, stage, state, model, labeled);
      CREATE INDEX ai_requests_model ON ai_requests (model, state);
      CREATE INDEX ai_requests_item ON ai_requests (stage, item_key);
      CREATE INDEX ai_requests_cost ON ai_requests (cost_usd) WHERE cost_usd IS NOT NULL;
      CREATE INDEX ai_requests_run_cost ON ai_requests (stage, run_id, model, item_key, cost_usd)
        WHERE cost_usd IS NOT NULL;
      CREATE INDEX ai_requests_run_items ON ai_requests (stage, run_id, item_key)
        WHERE cost_usd IS NOT NULL;
      CREATE INDEX ai_requests_returned ON ai_requests (run_id, stage, model, labeled)
        WHERE state = 'queued' AND mode = 'direct';
      CREATE TABLE ai_batches (
        id               TEXT PRIMARY KEY,
        provider         TEXT NOT NULL,
        model            TEXT NOT NULL,
        stage            TEXT NOT NULL,
        state            TEXT NOT NULL CHECK (state IN ('submitted', 'collected', 'failed')),
        requests         INTEGER NOT NULL,
        estimate_usd     REAL NOT NULL,
        cost_usd         REAL,
        provider_status  TEXT,
        input_file_id    TEXT,
        error            TEXT,
        submitted_at     INTEGER NOT NULL,
        checked_at       INTEGER,
        ended_at         INTEGER,
        files_deleted_at INTEGER
      );
      CREATE INDEX ai_batches_state ON ai_batches (state, provider);
      CREATE INDEX ai_batches_files ON ai_batches (submitted_at)
        WHERE state <> 'submitted' AND files_deleted_at IS NULL;

      -- One "What readers say" card per set of review sources (card_key: the book's site ids,
      -- so two books sharing their ids share one card, as they share their reviews).
      -- state: queued/writing (being made), ok (shown), none (made, fewer than 2 points passed),
      -- failed (error; asked again after a day). A card being written again keeps its points. round: Regenerate's count (part of the AI keys).
      CREATE TABLE reader_cards (
        card_key          TEXT PRIMARY KEY,
        book_id           TEXT NOT NULL,
        lang              TEXT NOT NULL,
        state             TEXT NOT NULL CHECK (state IN ('queued', 'writing', 'ok', 'none', 'failed')),
        direct            INTEGER NOT NULL DEFAULT 0,
        round             INTEGER NOT NULL DEFAULT 0,
        step              TEXT,
        points_json       TEXT CHECK (points_json IS NULL OR json_valid(points_json)),
        -- The reviews the card was made from: how many, their keys ("site:id") and their digest
        -- (a card is written again after enough new ones: the settings).
        from_reviews      INTEGER,
        review_keys_json  TEXT CHECK (review_keys_json IS NULL OR json_valid(review_keys_json)),
        reviews_hash      TEXT,
        cost_usd          REAL,
        error             TEXT,
        asked_at          INTEGER NOT NULL,
        made_at           INTEGER
      );
      CREATE INDEX reader_cards_open ON reader_cards (state) WHERE state IN ('queued', 'writing');

      -- A card's translation (the language buttons); source_hash: the card's points it was made
      -- from, so a rewritten card is translated again.
      CREATE TABLE reader_card_translations (
        card_key     TEXT NOT NULL REFERENCES reader_cards(card_key) ON DELETE CASCADE,
        lang         TEXT NOT NULL,
        source_hash  TEXT NOT NULL,
        points_json  TEXT CHECK (points_json IS NULL OR json_valid(points_json)),
        state        TEXT NOT NULL CHECK (state IN ('queued', 'done', 'failed')),
        error        TEXT,
        asked_at     INTEGER NOT NULL,
        made_at      INTEGER,
        PRIMARY KEY (card_key, lang)
      );
    `,
  },
  {
    version: 3,
    name: 'Goodreads and Amazon US (English books)',
    // The site CHECK gains goodreads and amazon. review_sets is the parent of reviews (ON DELETE
    // CASCADE, foreign keys on during migrations): both are built anew beside the old ones and
    // copied row for row, the old child dropped before its parent, then the new ones renamed (the
    // rename carries reviews' reference to its parent's new name).
    sql: `
      CREATE TABLE review_sets_new (
        site          TEXT NOT NULL
                      CHECK (site IN ('bookmeter', 'amazon_jp', 'natively', 'goodreads', 'amazon')),
        site_id       TEXT NOT NULL,
        state         TEXT NOT NULL CHECK (state IN ('ok', 'none', 'gone', 'error')),
        total         INTEGER,
        read_count    INTEGER NOT NULL DEFAULT 0,
        pages_read    INTEGER NOT NULL DEFAULT 0,
        pages_wanted  INTEGER NOT NULL DEFAULT 0,
        setting       INTEGER,
        summary       TEXT,
        aspects_json  TEXT CHECK (aspects_json IS NULL OR json_valid(aspects_json)),
        checked_at    INTEGER NOT NULL,
        fails         INTEGER NOT NULL DEFAULT 0,
        error         TEXT,
        PRIMARY KEY (site, site_id)
      );
      INSERT INTO review_sets_new SELECT site, site_id, state, total, read_count, pages_read,
        pages_wanted, setting, summary, aspects_json, checked_at, fails, error FROM review_sets;

      CREATE TABLE reviews_new (
        site        TEXT NOT NULL,
        site_id     TEXT NOT NULL,
        review_id   TEXT NOT NULL,
        rank        INTEGER NOT NULL,
        author      TEXT,
        date        TEXT,
        stars       INTEGER,
        nice        INTEGER,
        favorites   INTEGER,
        spoiler     TEXT NOT NULL CHECK (spoiler IN ('none', 'flag', 'self', 'parts')),
        title       TEXT,
        text        TEXT NOT NULL,
        parts_json  TEXT CHECK (parts_json IS NULL OR json_valid(parts_json)),
        verified    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (site, site_id, review_id),
        FOREIGN KEY (site, site_id) REFERENCES review_sets_new (site, site_id) ON DELETE CASCADE
      );
      INSERT INTO reviews_new SELECT site, site_id, review_id, rank, author, date, stars, nice,
        favorites, spoiler, title, text, parts_json, verified FROM reviews;

      DROP TABLE reviews;
      DROP TABLE review_sets;
      ALTER TABLE review_sets_new RENAME TO review_sets;
      ALTER TABLE reviews_new RENAME TO reviews;
      CREATE INDEX review_sets_checked ON review_sets (site, checked_at);
      CREATE INDEX reviews_rank ON reviews (site, site_id, rank);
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
