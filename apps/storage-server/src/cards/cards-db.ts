/**
 * cards.db (Anki cards from a book, the measuring step): the feature's own database beside
 * ttsu.db in DB_DIR, as the shared AI layer asks of every feature (its questions and answers in
 * its own database; the keys, provider settings and spending in ttsu.db). Made only by
 * `cli cards test-run` for now: the server never opens it.
 *
 * Migrations work like ttsu.db's: applied in order, tracked with PRAGMA user_version, never
 * edited once shipped; a newer file is refused.
 */
import Database from 'better-sqlite3';
import path from 'path';

export const CARDS_DB_FILENAME = 'cards.db';

export function cardsDbPath(dbDir: string): string {
  return path.join(dbDir, CARDS_DB_FILENAME);
}

export const CARDS_MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "the AI queue (the shared layer runner) and the measuring step's runs",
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

      -- The measuring step: one row per run of a setup on a book, its result as JSON (the
      -- checked facts, the cards, what was left out and why, the counts and the costs).
      CREATE TABLE test_runs (
        id           TEXT PRIMARY KEY,
        book_key     TEXT NOT NULL,
        title        TEXT NOT NULL,
        setup        TEXT NOT NULL,
        state        TEXT NOT NULL CHECK (state IN ('running', 'done', 'stopped', 'failed')),
        error        TEXT,
        result_json  TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
        started_at   INTEGER NOT NULL,
        ended_at     INTEGER
      );
    `,
  },
];

export const CARDS_SCHEMA_VERSION = CARDS_MIGRATIONS[CARDS_MIGRATIONS.length - 1].version;

export function migrateCards(db: Database.Database): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > CARDS_SCHEMA_VERSION)
    throw new Error(
      `cards.db is schema ${current}, newer than this server (${CARDS_SCHEMA_VERSION})`,
    );
  for (const m of CARDS_MIGRATIONS) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
}

export function openCardsDb(file: string): Database.Database {
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrateCards(db);
  return db;
}
