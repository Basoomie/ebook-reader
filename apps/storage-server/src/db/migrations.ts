import type Database from 'better-sqlite3';

/**
 * Migration 33's SET clause for one book's rating columns (correlated on `books.id`): the pooled
 * Amazon + BOOK☆WALKER average (x10, rounded) and count, the sort score (the average pulled toward
 * store_rating_params.m by c ratings, x1000) and 読書メーター's 登録数. Shipped with migration 33:
 * never change it; a new rule needs a new migration (ratings/sql.ts reuses it).
 */
export const BOOK_RATING_SET = `
  rating_count = (SELECT SUM(r.count) FROM book_identifiers bi
    JOIN store_ratings r ON r.site = bi.type AND r.site_id = bi.value
    WHERE bi.book_id = books.id AND bi.type IN ('amazon_jp', 'bookwalker')
      AND r.avg IS NOT NULL AND r.count > 0),
  rating_x10 = (SELECT CAST(ROUND(SUM(r.avg * r.count) * 10.0 / SUM(r.count)) AS INTEGER)
    FROM book_identifiers bi
    JOIN store_ratings r ON r.site = bi.type AND r.site_id = bi.value
    WHERE bi.book_id = books.id AND bi.type IN ('amazon_jp', 'bookwalker')
      AND r.avg IS NOT NULL AND r.count > 0),
  rating_score = (SELECT CAST(ROUND(1000.0 * (p.c * p.m + SUM(r.avg * r.count)) / (p.c + SUM(r.count))) AS INTEGER)
    FROM book_identifiers bi
    JOIN store_ratings r ON r.site = bi.type AND r.site_id = bi.value
    JOIN store_rating_params p ON p.id = 1
    WHERE bi.book_id = books.id AND bi.type IN ('amazon_jp', 'bookwalker')
      AND r.avg IS NOT NULL AND r.count > 0),
  readers = (SELECT MAX(r.count) FROM book_identifiers bi
    JOIN store_ratings r ON r.site = 'bookmeter' AND r.site_id = bi.value
    WHERE bi.book_id = books.id AND bi.type = 'bookmeter' AND r.count IS NOT NULL)`;

/** Migration 43: a book counts as English when its library's language is English. */
/** SQL: is the language tag `lang` English ('en', 'en-GB'…). */
export const IS_EN_LANG = (lang: string): string => `(${lang} = 'en' OR ${lang} LIKE 'en-%')`;
const EN_BOOK = `EXISTS (SELECT 1 FROM libraries l WHERE l.id = books.library_id AND ${IS_EN_LANG('l.language')})`;

/** Migration 43: an English book's pooled Goodreads + Amazon US ratings (`what` over `r`). */
const enPooled = (what: string, extraJoin = '') => `(SELECT ${what} FROM book_identifiers bi
    JOIN store_ratings r ON r.site = bi.type AND r.site_id = bi.value${extraJoin}
    WHERE bi.book_id = books.id AND bi.type IN ('goodreads', 'amazon')
      AND r.avg IS NOT NULL AND r.count > 0)`;

/** Migration 33's expressions, one per column (the Japanese side of migration 43's SET). */
const JA_COLUMN = (column: string): string => {
  for (const part of BOOK_RATING_SET.replace(/\r\n/g, '\n').split(/,\n {2}(?=[a-z0-9_]+ = \()/)) {
    const m = /^\s*([a-z0-9_]+) = (\([\s\S]*\))\s*$/.exec(part);
    if (m && m[1] === column) return m[2];
  }
  throw new Error(`migration 33's SET has no ${column}`);
};

/**
 * Migration 43: how many stars Amazon US rates above Goodreads, until the English group's own
 * shift is worked out (store_rating_groups.shift): measured 2026-12-08 on the 104 English books
 * with both, the median difference 0.48 (103 of 104 higher on Amazon US), after it the two agree
 * within 0.09 stars on a typical book.
 */
export const AMAZON_US_SHIFT_DEFAULT = 0.48;

/** An English rating's average on Goodreads' scale: Amazon US's less the group's shift (`g`). */
const EN_AVG = `(r.avg - CASE WHEN r.site = 'amazon'
      THEN IFNULL(g.shift, ${AMAZON_US_SHIFT_DEFAULT}) ELSE 0 END)`;
const EN_GROUP = "\n    JOIN store_rating_groups g ON g.grp = 'en'";

const EN_SCORE = enPooled(
  `CAST(ROUND(1000.0 * (g.c * g.m + SUM(${EN_AVG} * r.count)) / (g.c + SUM(r.count))) AS INTEGER)`,
  EN_GROUP,
);

/**
 * Migration 43: a score's rank against its group's spread (`g`). Before a group's spread is
 * first worked out (a new database, a library's first ratings) a fixed middle (4.0 stars) and
 * spread (0.25) stand in: the order within the group is the score's either way.
 */
const rankOf = (score: string): string =>
  `CAST(ROUND(1000000.0 * (${score} - IFNULL(g.mu, 4000)) / IFNULL(NULLIF(g.mad, 0), 250)) AS INTEGER)`;

/**
 * Migration 43's SET clause (English books, 2026-12-08, design goodreads-hardcover.md part A): a
 * book of an English library pools Goodreads + Amazon US (identifier types `goodreads`,
 * `amazon`), Amazon US's average first put on Goodreads' scale (less the group's shift: Amazon
 * US rates about half a star higher on the same book), and its score pulls toward the English
 * group's own middle (store_rating_groups 'en'); `readers` is Goodreads' ratings count. Every other book keeps migration 33's
 * expressions exactly (BOOK_RATING_SET, the same text). rating_rank: the score measured against
 * its own language's books (how far above that group's mean score, in its mean absolute
 * deviations, x1e6), the "compare within each language" Rating sort; within one language it orders
 * exactly as the score. Shipped with migration 43: never change it; a new rule needs a new
 * migration.
 */
export const BOOK_RATING_SET_43 = `
  rating_count = CASE WHEN ${EN_BOOK} THEN ${enPooled('SUM(r.count)')}
    ELSE ${JA_COLUMN('rating_count')} END,
  rating_x10 = CASE WHEN ${EN_BOOK}
    THEN ${enPooled(`CAST(ROUND(SUM(${EN_AVG} * r.count) * 10.0 / SUM(r.count)) AS INTEGER)`, EN_GROUP)}
    ELSE ${JA_COLUMN('rating_x10')} END,
  rating_score = CASE WHEN ${EN_BOOK} THEN ${EN_SCORE}
    ELSE ${JA_COLUMN('rating_score')} END,
  readers = CASE WHEN ${EN_BOOK} THEN (SELECT MAX(r.count) FROM book_identifiers bi
      JOIN store_ratings r ON r.site = 'goodreads' AND r.site_id = bi.value
      WHERE bi.book_id = books.id AND bi.type = 'goodreads' AND r.count IS NOT NULL)
    ELSE ${JA_COLUMN('readers')} END,
  rating_rank = CASE WHEN ${EN_BOOK}
    THEN (SELECT ${rankOf(EN_SCORE)} FROM store_rating_groups g WHERE g.grp = 'en')
    ELSE (SELECT ${rankOf(JA_COLUMN('rating_score'))} FROM store_rating_groups g
          WHERE g.grp = 'ja') END`;

/** Migration 43's trigger conditions: the identifier types a book's figures read. */
const RATED_TYPES_43 = `('amazon_jp', 'bookwalker', 'bookmeter', 'goodreads', 'amazon')`;

/**
 * Schema migrations, applied in order and tracked with PRAGMA user_version.
 * Never edit a migration that has shipped; add a new one instead.
 */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'users and api tokens',
    sql: `
      CREATE TABLE users (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL UNIQUE,
        created_at  INTEGER NOT NULL
      );

      CREATE TABLE api_tokens (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id),
        label         TEXT NOT NULL,
        token_hash    TEXT NOT NULL UNIQUE,
        created_at    INTEGER NOT NULL,
        last_used_at  INTEGER,
        revoked_at    INTEGER
      );

      CREATE INDEX api_tokens_user ON api_tokens(user_id);
    `,
  },
  {
    version: 2,
    name: 'calibre catalog: libraries, books, sources, thumbnails',
    // Catalog data is shared by all users (no user_id); per-user library
    // visibility comes with multi-user support (decisions.md, WP2).
    sql: `
      CREATE TABLE libraries (
        id                    TEXT PRIMARY KEY,
        folder                TEXT NOT NULL UNIQUE,
        calibre_library_uuid  TEXT UNIQUE,
        name                  TEXT NOT NULL,
        language              TEXT,
        enabled               INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        available             INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
        srt_archive_path      TEXT,
        discovered_at         INTEGER NOT NULL,
        updated_at            INTEGER NOT NULL,
        CHECK (enabled = 0 OR language IS NOT NULL)
      );

      CREATE TABLE library_index_state (
        library_id            TEXT PRIMARY KEY REFERENCES libraries(id) ON DELETE CASCADE,
        status                TEXT NOT NULL DEFAULT 'idle'
                              CHECK (status IN ('idle', 'settling', 'snapshotting', 'ingesting', 'error')),
        source_mtime_ms       INTEGER,
        source_size           INTEGER,
        snapshot_at           INTEGER,
        indexed_at            INTEGER,
        last_error            TEXT,
        last_error_at         INTEGER,
        last_warning          TEXT,
        last_warning_at       INTEGER,
        books_indexed         INTEGER NOT NULL DEFAULT 0,
        books_missing         INTEGER NOT NULL DEFAULT 0,
        books_skipped         INTEGER NOT NULL DEFAULT 0,
        reindex_requested_at  INTEGER,
        allow_mass_missing    INTEGER NOT NULL DEFAULT 0 CHECK (allow_mass_missing IN (0, 1))
      );

      CREATE TABLE authors (
        id    INTEGER PRIMARY KEY,
        name  TEXT NOT NULL UNIQUE,
        sort  TEXT
      );

      CREATE TABLE series (
        id    INTEGER PRIMARY KEY,
        name  TEXT NOT NULL UNIQUE,
        sort  TEXT
      );

      CREATE TABLE tags (
        id    INTEGER PRIMARY KEY,
        name  TEXT NOT NULL UNIQUE
      );

      CREATE TABLE books (
        id            TEXT PRIMARY KEY,
        library_id    TEXT NOT NULL REFERENCES libraries(id),
        title         TEXT NOT NULL,
        title_sort    TEXT,
        author_sort   TEXT,
        series_id     INTEGER REFERENCES series(id),
        series_index  REAL,
        description   TEXT,
        publisher     TEXT,
        published_at  INTEGER,
        added_at      INTEGER NOT NULL,
        char_count    INTEGER,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );

      CREATE INDEX books_added ON books(added_at DESC, id DESC);
      CREATE INDEX books_library_added ON books(library_id, added_at DESC, id DESC);
      CREATE INDEX books_series ON books(series_id, series_index);

      CREATE TABLE book_authors (
        book_id    TEXT NOT NULL REFERENCES books(id),
        author_id  INTEGER NOT NULL REFERENCES authors(id),
        position   INTEGER NOT NULL,
        PRIMARY KEY (book_id, position)
      );

      CREATE INDEX book_authors_author ON book_authors(author_id);

      CREATE TABLE book_tags (
        book_id  TEXT NOT NULL REFERENCES books(id),
        tag_id   INTEGER NOT NULL REFERENCES tags(id),
        PRIMARY KEY (book_id, tag_id)
      );

      CREATE INDEX book_tags_tag ON book_tags(tag_id);

      CREATE TABLE book_sources (
        id                     TEXT PRIMARY KEY,
        book_id                TEXT NOT NULL REFERENCES books(id),
        kind                   TEXT NOT NULL CHECK (kind IN ('calibre', 'upload')),
        library_id             TEXT NOT NULL REFERENCES libraries(id),
        calibre_uuid           TEXT,
        calibre_id             INTEGER,
        calibre_path           TEXT,
        file_path              TEXT,
        file_size              INTEGER,
        has_cover              INTEGER NOT NULL DEFAULT 0 CHECK (has_cover IN (0, 1)),
        calibre_last_modified  INTEGER,
        meta_hash              TEXT,
        content_hash           TEXT,
        missing_at             INTEGER,
        created_at             INTEGER NOT NULL,
        updated_at             INTEGER NOT NULL,
        CHECK (kind <> 'calibre' OR calibre_uuid IS NOT NULL)
      );

      CREATE UNIQUE INDEX book_sources_calibre ON book_sources(library_id, calibre_uuid)
        WHERE kind = 'calibre';
      CREATE INDEX book_sources_book ON book_sources(book_id);

      CREATE TABLE thumbnails (
        book_id       TEXT PRIMARY KEY REFERENCES books(id),
        status        TEXT NOT NULL CHECK (status IN ('ok', 'none', 'error')),
        source_key    TEXT NOT NULL,
        spec          INTEGER NOT NULL,
        width         INTEGER,
        height        INTEGER,
        bytes         INTEGER,
        attempts      INTEGER NOT NULL DEFAULT 0,
        error         TEXT,
        generated_at  INTEGER NOT NULL
      );
    `,
  },
  {
    version: 3,
    name: 'device pairing codes and server secrets',
    sql: `
      -- One-time codes a device trades for its own API token (WP6).
      -- Only a hash of the code is stored.
      CREATE TABLE pairing_codes (
        code_hash   TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id),
        label       TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        expires_at  INTEGER NOT NULL,
        used_at     INTEGER,
        token_id    TEXT REFERENCES api_tokens(id)
      );

      -- Server-side keys, e.g. the HMAC key that signs thumbnail URLs.
      CREATE TABLE server_secrets (
        name        TEXT PRIMARY KEY,
        value       BLOB NOT NULL,
        created_at  INTEGER NOT NULL
      );
    `,
  },
  {
    version: 4,
    name: 'sync engine: devices and user-data records',
    // WP4. One generic store for every user-data kind: the sync columns are
    // real columns, the payload is JSON validated per kind in src/sync/kinds.ts.
    sql: `
      -- A device keeps its id across re-pairing; each token is bound to one device.
      CREATE TABLE devices (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id),
        created_at    INTEGER NOT NULL,
        last_seen_at  INTEGER
      );

      CREATE INDEX devices_user ON devices(user_id);

      ALTER TABLE api_tokens ADD COLUMN device_id TEXT REFERENCES devices(id);

      -- Per-user change counter. The epoch changes after a database restore so
      -- devices notice that their cursor no longer means anything.
      CREATE TABLE sync_state (
        user_id   TEXT PRIMARY KEY REFERENCES users(id),
        epoch     TEXT NOT NULL,
        last_rev  INTEGER NOT NULL
      );

      CREATE TABLE sync_records (
        user_id      TEXT NOT NULL REFERENCES users(id),
        kind         TEXT NOT NULL,
        id           TEXT NOT NULL,
        book_id      TEXT,
        device_id    TEXT NOT NULL,
        updated_at   INTEGER NOT NULL,
        deleted_at   INTEGER,
        rev          INTEGER NOT NULL,
        data         TEXT NOT NULL CHECK (json_valid(data)),
        received_at  INTEGER NOT NULL,
        PRIMARY KEY (user_id, kind, id)
      );

      CREATE UNIQUE INDEX sync_records_rev ON sync_records(user_id, rev);
      CREATE INDEX sync_records_book ON sync_records(user_id, book_id, kind)
        WHERE book_id IS NOT NULL;
    `,
  },
  {
    version: 5,
    name: 'migration off the old file sync',
    // WP5. Server-only bookkeeping of the one-time migration; the results that
    // devices need (links, positions, stats) are ordinary sync records.
    sql: `
      -- One row per book folder of the old sync (DATA_DIR/<folder>).
      CREATE TABLE legacy_books (
        user_id      TEXT NOT NULL REFERENCES users(id),
        folder       TEXT NOT NULL,
        title        TEXT NOT NULL,
        state        TEXT NOT NULL CHECK (state IN ('linked', 'needs_user', 'deferred')),
        reason       TEXT,
        method       TEXT CHECK (method IN ('calibre-link', 'fingerprint', 'user')),
        book_id      TEXT REFERENCES books(id),
        candidates   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(candidates)),
        details      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details)),
        scanned_at   INTEGER NOT NULL,
        decided_at   INTEGER,
        imported_at  INTEGER,
        PRIMARY KEY (user_id, folder),
        CHECK (state <> 'linked' OR (book_id IS NOT NULL AND method IS NOT NULL))
      );

      -- What each device holds locally (its Calibre links and titles with reading data).
      CREATE TABLE legacy_device_reports (
        user_id      TEXT NOT NULL REFERENCES users(id),
        device_id    TEXT NOT NULL REFERENCES devices(id),
        reported_at  INTEGER NOT NULL,
        data         TEXT NOT NULL CHECK (json_valid(data)),
        PRIMARY KEY (user_id, device_id)
      );

      CREATE TABLE migration_state (
        user_id           TEXT PRIMARY KEY REFERENCES users(id),
        import_device_id  TEXT REFERENCES devices(id),
        last_scan_at      INTEGER,
        last_import_at    INTEGER,
        last_snapshot     TEXT
      );
    `,
  },
  {
    version: 6,
    name: 'character counts',
    // WP3b. Per-book state of the background character count (like thumbnails).
    // The count itself is served from books.char_count, written in the same
    // transaction: the count when status = 'ok', NULL when status = 'error'.
    sql: `
      CREATE TABLE char_counts (
        book_id      TEXT PRIMARY KEY REFERENCES books(id),
        status       TEXT NOT NULL CHECK (status IN ('ok', 'error')),
        -- Calibre last_modified | EPUB path | EPUB size when counted.
        source_key   TEXT NOT NULL,
        -- Counting rules and import settings, e.g. 'v1|Off|anchor'.
        spec         TEXT NOT NULL,
        characters   INTEGER CHECK (characters IS NULL OR characters >= 0),
        -- Counter bundle build (for diagnostics only).
        build        TEXT,
        attempts     INTEGER NOT NULL DEFAULT 0,
        error_code   TEXT,
        error        TEXT,
        duration_ms  INTEGER,
        bytes_read   INTEGER,
        counted_at   INTEGER NOT NULL,
        CHECK ((status = 'ok') = (characters IS NOT NULL))
      );
    `,
  },
  {
    version: 7,
    name: 'user seeds',
    // WP8b. Records the server writes once per user (the empty "Planned" collection).
    // A row means it was done; the record itself may since have been renamed or deleted
    // by the user, and is never written again.
    sql: `
      CREATE TABLE user_seeds (
        user_id    TEXT NOT NULL REFERENCES users(id),
        name       TEXT NOT NULL,
        device_id  TEXT REFERENCES devices(id),
        done_at    INTEGER NOT NULL,
        PRIMARY KEY (user_id, name)
      );
    `,
  },
  {
    version: 8,
    name: 'custom fonts',
    // WP13. One row per uploaded font file (DATA_DIR/.uploads/fonts/<file_path>). The
    // "font" sync record must match its row, so devices can delete or restore a font
    // but never invent one or change its file. Rows are never deleted: a deleted font's
    // file stays on the server and can be restored.
    sql: `
      CREATE TABLE fonts (
        id          TEXT PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id),
        name        TEXT NOT NULL,
        file_name   TEXT NOT NULL,
        format      TEXT NOT NULL CHECK (format IN ('woff2', 'woff', 'ttf', 'otf')),
        size        INTEGER NOT NULL CHECK (size > 0),
        sha256      TEXT NOT NULL,
        file_path   TEXT NOT NULL,
        created_at  INTEGER NOT NULL
      );
      CREATE INDEX fonts_user ON fonts (user_id);
    `,
  },
  {
    version: 9,
    name: 'library sort indexes',
    // WP19a. One index per sort expression in catalog/sort.ts (they must match exactly).
    // Books without a value sort last in both directions, so author, length and
    // publication date have one expression (and index) per direction; title has no
    // NULLs and one index, walked backwards for Z→A. Date added uses books_added.
    sql: `
      CREATE INDEX books_sort_title ON books (COALESCE(title_sort, title), id);
      CREATE INDEX books_sort_author_asc ON books (IFNULL(author_sort, char(1114111)), id);
      CREATE INDEX books_sort_author_desc ON books (IFNULL(author_sort, ''), id);
      CREATE INDEX books_sort_chars_asc ON books (IFNULL(char_count, 9000000000000000), id);
      CREATE INDEX books_sort_chars_desc ON books (IFNULL(char_count, -1), id);
      CREATE INDEX books_sort_published_asc ON books (IFNULL(published_at, 9000000000000000), id);
      CREATE INDEX books_sort_published_desc ON books (IFNULL(published_at, -9000000000000000), id);
    `,
  },
  {
    version: 10,
    name: 'audiobook folder and subtitle index',
    // WP15a. The audiobooks root is mounted read-only; these tables only describe
    // what a scan found there. Paths are relative to that root, with forward
    // slashes, so a link survives a change of a library's audio folder setting.
    // A folder or file that disappears is marked missing, never deleted, so a
    // link to it can say so. libraries.srt_archive_path (v2) is the subtitle folder.
    sql: `
      ALTER TABLE libraries ADD COLUMN audio_dir TEXT;

      CREATE TABLE audio_folders (
        id                INTEGER PRIMARY KEY,
        library_id        TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
        rel_path          TEXT NOT NULL,
        name              TEXT NOT NULL,
        parent_name       TEXT,
        title_key         TEXT NOT NULL,
        loose_key         TEXT NOT NULL,
        volume            REAL,
        meta_title        TEXT,
        meta_series       TEXT,
        meta_sequence     TEXT,
        asin              TEXT,
        files             TEXT NOT NULL,
        file_count        INTEGER NOT NULL CHECK (file_count >= 1),
        total_bytes       INTEGER NOT NULL,
        duration_seconds  REAL,
        seen_at           INTEGER NOT NULL,
        missing_at        INTEGER,
        UNIQUE (library_id, rel_path)
      );
      CREATE INDEX audio_folders_title ON audio_folders (library_id, title_key);

      CREATE TABLE subtitle_files (
        id          INTEGER PRIMARY KEY,
        library_id  TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
        rel_path    TEXT NOT NULL,
        name        TEXT NOT NULL,
        parent_name TEXT,
        title_key   TEXT NOT NULL,
        loose_key   TEXT NOT NULL,
        volume      REAL,
        size        INTEGER NOT NULL,
        mtime_ms    INTEGER NOT NULL,
        seen_at     INTEGER NOT NULL,
        missing_at  INTEGER,
        UNIQUE (library_id, rel_path)
      );

      CREATE TABLE audio_scan_state (
        library_id         TEXT PRIMARY KEY REFERENCES libraries(id) ON DELETE CASCADE,
        status             TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'scanning', 'error')),
        scanned_at         INTEGER,
        folders            INTEGER NOT NULL DEFAULT 0,
        subtitles          INTEGER NOT NULL DEFAULT 0,
        archives_skipped   INTEGER NOT NULL DEFAULT 0,
        last_error         TEXT,
        last_error_at      INTEGER,
        scan_requested_at  INTEGER
      );
    `,
  },
  {
    version: 11,
    name: 'audio links',
    // WP15b. The user's confirmed choice of audiobook (and subtitle file) for a book.
    // Stored by root-relative path, never by index row id, so a link survives rescans;
    // a folder that disappears shows as missing and is never relinked automatically.
    // state 'none' = "No audiobook" (stops suggestions). subtitle_state NULL = the
    // subtitle step hasn't been answered yet. book_id has no foreign key: a book that
    // leaves Calibre keeps its link, like its reading data.
    sql: `
      CREATE TABLE audio_links (
        user_id            TEXT NOT NULL REFERENCES users(id),
        book_id            TEXT NOT NULL,
        state              TEXT NOT NULL CHECK (state IN ('linked', 'none')),
        folder_rel_path    TEXT,
        file_name          TEXT,
        subtitle_rel_path  TEXT,
        subtitle_state     TEXT CHECK (subtitle_state IN ('linked', 'none')),
        source             TEXT NOT NULL DEFAULT 'library' CHECK (source IN ('library', 'migrated')),
        confirmed_at       INTEGER NOT NULL,
        PRIMARY KEY (user_id, book_id),
        CHECK ((state = 'linked') = (folder_rel_path IS NOT NULL)),
        CHECK ((subtitle_state = 'linked') = (subtitle_rel_path IS NOT NULL)),
        CHECK (state = 'linked' OR subtitle_state IS NULL)
      );
    `,
  },
  {
    version: 12,
    name: 'book attachments',
    // WP15c. Files of one book of one user that are too large for a sync record
    // (whispersync's saved subtitles and saved match), stored in
    // DATA_DIR/.uploads/attachments/<file_path>. The "book-attachment" sync record must
    // match its row, so a device can delete or restore it but never invent one.
    // modified_at is the device's own save time (newest wins).
    sql: `
      CREATE TABLE book_attachments (
        user_id      TEXT NOT NULL REFERENCES users(id),
        book_id      TEXT NOT NULL,
        name         TEXT NOT NULL CHECK (name IN ('whispersync-subtitles', 'whispersync-match')),
        size         INTEGER NOT NULL,
        sha256       TEXT NOT NULL,
        modified_at  INTEGER NOT NULL,
        file_path    TEXT NOT NULL,
        updated_at   INTEGER NOT NULL,
        PRIMARY KEY (user_id, book_id, name)
      );
    `,
  },
  {
    version: 13,
    name: 'audio merges',
    // WP15f. audio_merge_jobs: the user's "Merge into one file" requests (one runs at a
    // time). file_names is the JSON list in the user's order. link_confirmed_at is the
    // book's link confirmed_at when the merge was asked for (NULL = no link): the merged
    // file is linked only if the link is unchanged by then.
    // audio_writes: every file src/audio/audio-write.ts creates in the audiobooks folder,
    // recorded before it is created, so an interrupted write can remove its own partial
    // file (and nothing else) at the next start. temp_rel_path is the file being written
    // (a hidden .ttsu-merge-<id>.partial, or the final name itself when hard links are
    // not available, direct = 1); final_rel_path is set once the file is published.
    sql: `
      CREATE TABLE audio_merge_jobs (
        id                 INTEGER PRIMARY KEY,
        user_id            TEXT NOT NULL REFERENCES users(id),
        book_id            TEXT NOT NULL,
        library_id         TEXT NOT NULL,
        folder_rel_path    TEXT NOT NULL,
        file_names         TEXT NOT NULL,
        state              TEXT NOT NULL CHECK (state IN ('queued', 'running', 'saving', 'done', 'failed', 'cancelled')),
        mode               TEXT CHECK (mode IN ('copy', 'reencode')),
        progress           REAL NOT NULL DEFAULT 0,
        output_name        TEXT,
        error              TEXT,
        linked             INTEGER NOT NULL DEFAULT 0,
        link_confirmed_at  INTEGER,
        created_at         INTEGER NOT NULL,
        started_at         INTEGER,
        finished_at        INTEGER,
        updated_at         INTEGER NOT NULL
      );
      CREATE INDEX audio_merge_jobs_book ON audio_merge_jobs (user_id, book_id, id);

      CREATE TABLE audio_writes (
        id              INTEGER PRIMARY KEY,
        purpose         TEXT NOT NULL CHECK (purpose IN ('merge', 'generated')),
        temp_rel_path   TEXT NOT NULL,
        final_rel_path  TEXT,
        direct          INTEGER NOT NULL DEFAULT 0,
        state           TEXT NOT NULL CHECK (state IN ('reserving', 'writing', 'published', 'done', 'cleaned')),
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );
    `,
  },
  {
    version: 14,
    name: 'gpu worker jobs',
    // WP16. worker_jobs: jobs for the GPU worker on the user's PC (the design doc's Job
    // table; kind 'sync_subtitles' = SubPlz, WP17 adds 'generate_audiobook'). Queued only
    // by the user from a book's page; the worker claims one at a time and holds it with a
    // lease (lease_expires_at) that its progress reports extend; an expired lease puts the
    // job back in the queue (attempts + 1). audio_folder_rel_path/audio_file_name are the
    // book's linked file when the job was queued; link_confirmed_at is the link's
    // confirmed_at then (the result is linked only if the link is unchanged).
    // worker_status: one row (id 1): the pause switch and what the worker last reported.
    // api_tokens.scope: 'worker' tokens reach only /api/v1/worker/* (R7).
    sql: `
      CREATE TABLE worker_jobs (
        id                     INTEGER PRIMARY KEY,
        user_id                TEXT NOT NULL REFERENCES users(id),
        book_id                TEXT NOT NULL,
        kind                   TEXT NOT NULL CHECK (kind IN ('sync_subtitles')),
        library_id             TEXT NOT NULL,
        audio_folder_rel_path  TEXT NOT NULL,
        audio_file_name        TEXT NOT NULL,
        link_confirmed_at      INTEGER,
        state                  TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        stage                  TEXT CHECK (stage IN ('downloading', 'syncing', 'uploading', 'saving')),
        progress               REAL,
        message                TEXT,
        cancel_requested       INTEGER NOT NULL DEFAULT 0,
        attempts               INTEGER NOT NULL DEFAULT 0,
        lease_expires_at       INTEGER,
        output_rel_path        TEXT,
        linked                 INTEGER NOT NULL DEFAULT 0,
        error                  TEXT,
        log_tail               TEXT,
        created_at             INTEGER NOT NULL,
        started_at             INTEGER,
        finished_at            INTEGER,
        updated_at             INTEGER NOT NULL
      );
      CREATE INDEX worker_jobs_book ON worker_jobs (user_id, book_id, id);
      CREATE INDEX worker_jobs_state ON worker_jobs (state, id);

      CREATE TABLE worker_status (
        id              INTEGER PRIMARY KEY CHECK (id = 1),
        paused          INTEGER NOT NULL DEFAULT 0,
        last_seen_at    INTEGER,
        worker_version  TEXT,
        image           TEXT,
        problem         TEXT,
        updated_at      INTEGER NOT NULL
      );

      ALTER TABLE api_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT 'user' CHECK (scope IN ('user', 'worker'));
    `,
  },
  {
    version: 15,
    name: 'generated audiobooks',
    // WP17. worker_jobs is rebuilt (SQLite can't change a CHECK) for three new kinds:
    // 'generate_audiobook' (a whole book, chapter by chapter, resumable), 'preview_audiobook'
    // (about a minute of one chapter) and 'voice_sample' (a described voice, no book). The
    // audio columns are only for 'sync_subtitles' now; library_id/book_id are NULL for a
    // voice sample. params = the job's settings as JSON (voice map v1: voice, model, seed,
    // pauses); version = the generated audiobook's version (folder <Title> / <Title> (vN));
    // chapters_total/chapters_done = progress; claim_chapters = chapters_done when the job was
    // last handed out (a lease that runs out after new chapters doesn't count as an attempt).
    // tts_job_chapters: a finished chapter of a running job (its audio part waits in
    // CACHE_DIR/tts-parts/<job>/ until the book is put together).
    // tts_models: the TTS models offered (Settings > Audiobooks), each pinned to the revision
    // recorded when it was added; removed_at hides it (the PC then deletes its files).
    // tts_voices: voice presets, their reference clip in DATA_DIR/.uploads/voices/<id>/.
    // generated: index rows found under <audio folder>-generated/.
    sql: `
      CREATE TABLE worker_jobs_v15 (
        id                     INTEGER PRIMARY KEY,
        user_id                TEXT NOT NULL REFERENCES users(id),
        book_id                TEXT,
        kind                   TEXT NOT NULL CHECK (kind IN ('sync_subtitles', 'generate_audiobook', 'preview_audiobook', 'voice_sample')),
        library_id             TEXT,
        audio_folder_rel_path  TEXT,
        audio_file_name        TEXT,
        link_confirmed_at      INTEGER,
        state                  TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        stage                  TEXT CHECK (stage IN ('downloading', 'syncing', 'uploading', 'saving', 'preparing', 'generating', 'assembling')),
        progress               REAL,
        message                TEXT,
        cancel_requested       INTEGER NOT NULL DEFAULT 0,
        attempts               INTEGER NOT NULL DEFAULT 0,
        lease_expires_at       INTEGER,
        output_rel_path        TEXT,
        linked                 INTEGER NOT NULL DEFAULT 0,
        error                  TEXT,
        log_tail               TEXT,
        params                 TEXT,
        version                INTEGER,
        chapters_total         INTEGER,
        chapters_done          INTEGER NOT NULL DEFAULT 0,
        claim_chapters         INTEGER,
        created_at             INTEGER NOT NULL,
        started_at             INTEGER,
        finished_at            INTEGER,
        updated_at             INTEGER NOT NULL,
        CHECK (kind <> 'sync_subtitles' OR (book_id IS NOT NULL AND library_id IS NOT NULL
          AND audio_folder_rel_path IS NOT NULL AND audio_file_name IS NOT NULL)),
        CHECK (kind = 'voice_sample' OR book_id IS NOT NULL)
      );
      INSERT INTO worker_jobs_v15 (id, user_id, book_id, kind, library_id, audio_folder_rel_path,
        audio_file_name, link_confirmed_at, state, stage, progress, message, cancel_requested,
        attempts, lease_expires_at, output_rel_path, linked, error, log_tail, created_at,
        started_at, finished_at, updated_at)
      SELECT id, user_id, book_id, kind, library_id, audio_folder_rel_path, audio_file_name,
        link_confirmed_at, state, stage, progress, message, cancel_requested, attempts,
        lease_expires_at, output_rel_path, linked, error, log_tail, created_at, started_at,
        finished_at, updated_at
      FROM worker_jobs;
      DROP TABLE worker_jobs;
      ALTER TABLE worker_jobs_v15 RENAME TO worker_jobs;
      CREATE INDEX worker_jobs_book ON worker_jobs (user_id, book_id, id);
      CREATE INDEX worker_jobs_state ON worker_jobs (state, id);

      CREATE TABLE tts_job_chapters (
        job_id       INTEGER NOT NULL REFERENCES worker_jobs(id) ON DELETE CASCADE,
        idx          INTEGER NOT NULL,
        title        TEXT NOT NULL,
        duration_ms  INTEGER NOT NULL,
        cues         TEXT NOT NULL,
        part_file    TEXT NOT NULL,
        bytes        INTEGER NOT NULL,
        done_at      INTEGER NOT NULL,
        PRIMARY KEY (job_id, idx)
      );

      CREATE TABLE tts_models (
        id                    INTEGER PRIMARY KEY,
        source                TEXT NOT NULL,
        revision              TEXT NOT NULL,
        label                 TEXT NOT NULL,
        note                  TEXT,
        supports_description  INTEGER,
        supports_clip         INTEGER,
        is_default            INTEGER NOT NULL DEFAULT 0,
        added_at              INTEGER NOT NULL,
        removed_at            INTEGER
      );
      CREATE UNIQUE INDEX tts_models_present ON tts_models (source) WHERE removed_at IS NULL;
      INSERT INTO tts_models (source, revision, label, note, supports_description, supports_clip, is_default, added_at) VALUES
        ('Aratako/Irodori-TTS-v4.1-Small', '2b28324dc263ed5e6638b3cf3dd94c82ead07b4b', 'Irodori v4.1 Small', 'Recommended. About 7 times faster than real time on the RTX 4070.', 1, 1, 1, 0),
        ('Aratako/Irodori-TTS-v4.1-Small-MF', 'ccc78f5d480b6e51b69b2d5042a14c4da04fea6e', 'Irodori v4.1 Small MF', 'Fastest (about 14 times real time); a shortcut version of Small.', 1, 1, 0, 0),
        ('Aratako/Irodori-TTS-500M-v3', '236c1e56591279fc24e3c1bf6609fc06e48dde28', 'Irodori 500M v3', 'Older model. Copies a voice clip only (no described voices).', 0, 1, 0, 0),
        ('Aratako/Irodori-TTS-v4-Large-Quantized/float8-weight-only', 'bdef9592db4426bd1c99ccdf0cfc3a213223fb61', 'Irodori v4 Large (fp8)', 'Very slow: slower than real time, about 14 hours for a long novel. Gemma Terms of Use.', 1, 1, 0, 0);

      CREATE TABLE tts_voices (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id),
        name          TEXT NOT NULL,
        kind          TEXT NOT NULL CHECK (kind IN ('clip', 'design')),
        description   TEXT,
        model_source  TEXT,
        seed          INTEGER,
        clip_seconds  REAL NOT NULL,
        size          INTEGER NOT NULL,
        sha256        TEXT NOT NULL,
        consent_at    INTEGER,
        created_at    INTEGER NOT NULL,
        CHECK (kind = 'design' OR consent_at IS NOT NULL)
      );

      ALTER TABLE audio_folders ADD COLUMN generated INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE subtitle_files ADD COLUMN generated INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE worker_status ADD COLUMN tts_image TEXT;
    `,
  },
  {
    version: 16,
    name: 'search folding',
    // fix-search-width-folding: folded copies (NFKC + lower case, catalog/fold.ts) of the
    // searchable names, so library search matches full-width and half-width alike without
    // folding every row per query. Search only; displayed text keeps the original columns.
    // NULL = not folded yet: openDatabase() fills them (fillSearchFolds) right after
    // migrating, and the catalog writers set them from then on.
    sql: `
      ALTER TABLE books ADD COLUMN title_fold TEXT;
      ALTER TABLE authors ADD COLUMN name_fold TEXT;
      ALTER TABLE series ADD COLUMN name_fold TEXT;
      ALTER TABLE tags ADD COLUMN name_fold TEXT;
    `,
  },
  {
    version: 17,
    name: 'count and cover file identity',
    // fix-count-file-identity: the size and modified time (nanoseconds, as text) of the file
    // a count or thumbnail was made from. Calibre bumps last_modified for any metadata edit;
    // when only that (or the book folder) changed and the file is the same, the count or
    // thumbnail is kept instead of made again. NULL = made before this migration (then the
    // file must be older than counted_at / generated_at to count as unchanged).
    sql: `
      ALTER TABLE char_counts ADD COLUMN file_bytes INTEGER;
      ALTER TABLE char_counts ADD COLUMN file_mtime_ns TEXT;
      ALTER TABLE thumbnails ADD COLUMN cover_bytes INTEGER;
      ALTER TABLE thumbnails ADD COLUMN cover_mtime_ns TEXT;
    `,
  },
  {
    version: 18,
    name: 'book file hashes',
    // Season 2 "Cached book whose Calibre file changed": the SHA-256 of a book's EPUB with
    // the size and modified time (nanoseconds, as text) of the file it was made from, so a
    // device can tell a changed file from a metadata edit. Made when a device asks
    // (catalog/file-hashes.ts); hashed again only when the file's size or modified time
    // changed. No book_id foreign key: a row is only a cache and is replaced, never read
    // for a book the catalog no longer has.
    sql: `
      CREATE TABLE file_hashes (
        book_id    TEXT PRIMARY KEY,
        bytes      INTEGER NOT NULL,
        mtime_ns   TEXT NOT NULL,
        sha256     TEXT NOT NULL,
        hashed_at  INTEGER NOT NULL
      );
    `,
  },
  {
    version: 19,
    name: 'google fonts',
    // Season 2 Phase 10: fonts added from Google Fonts. A Google font's `fonts` row is its
    // regular file (so the WP13 record fields and file route stay as they are); its other
    // weights (bold) are in font_faces. source is 'upload' for every font before this.
    // copyright and license_url come from the font file's own name table.
    sql: `
      ALTER TABLE fonts ADD COLUMN source TEXT NOT NULL DEFAULT 'upload'
        CHECK (source IN ('upload', 'google'));
      ALTER TABLE fonts ADD COLUMN copyright TEXT;
      ALTER TABLE fonts ADD COLUMN license_url TEXT;
      CREATE TABLE font_faces (
        font_id    TEXT NOT NULL REFERENCES fonts(id),
        weight     INTEGER NOT NULL CHECK (weight BETWEEN 1 AND 1000),
        format     TEXT NOT NULL CHECK (format IN ('woff2', 'woff', 'ttf', 'otf')),
        size       INTEGER NOT NULL CHECK (size > 0),
        sha256     TEXT NOT NULL,
        file_path  TEXT NOT NULL,
        PRIMARY KEY (font_id, weight)
      );
    `,
  },
  {
    version: 20,
    name: 'pronunciation fixes',
    // Season 2 Phase 12: the per-book (book_id) and global (book_id NULL) pronunciation
    // fixes the PC voices use: a plain word or a JavaScript regex pattern, and the reading
    // to say instead (src/pronunciation/). No book_id foreign key, like audio_links: a fix
    // stays when the catalog forgets a book. Order within a list: created_at, then id.
    sql: `
      CREATE TABLE pronunciation_fixes (
        id          INTEGER PRIMARY KEY,
        user_id     TEXT NOT NULL REFERENCES users(id),
        book_id     TEXT,
        kind        TEXT NOT NULL CHECK (kind IN ('word', 'pattern')),
        match       TEXT NOT NULL,
        reading     TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX pronunciation_fixes_book
        ON pronunciation_fixes (user_id, book_id, kind, match) WHERE book_id IS NOT NULL;
      CREATE UNIQUE INDEX pronunciation_fixes_global
        ON pronunciation_fixes (user_id, kind, match) WHERE book_id IS NULL;
    `,
  },
  {
    version: 21,
    name: 'sentence audio from the PC',
    // Season 2 Phase 12: Enrich's sentence audio read by the PC for a book without an
    // audiobook (audio/sentence-audio.ts).
    // worker_jobs: rebuilt for the new kind 'sentence_audio' (its rows kept as they are).
    //   tts_job_chapters references it, so it is set aside and put back around the rebuild
    //   (a DROP TABLE with foreign keys on would delete its rows).
    // tts_sentence_clips: one clip a device asked for; it is one chapter (idx) of a
    //   'sentence_audio' job; its MP3 waits in CACHE_DIR/tts/<job>/ until the device has it.
    // tts_voice_choices: the voice and model the PC reads with, per book (book_id) or for
    //   every book (book_id NULL). No book foreign key, like audio_links.
    // worker_status.kinds: the job kinds the PC asked for in its last claim (JSON), so a
    //   long audiobook only makes way for sentence audio when the PC can read it.
    sql: `
      CREATE TABLE tts_job_chapters_keep AS SELECT * FROM tts_job_chapters;
      DROP TABLE tts_job_chapters;

      CREATE TABLE worker_jobs_v21 (
        id                     INTEGER PRIMARY KEY,
        user_id                TEXT NOT NULL REFERENCES users(id),
        book_id                TEXT,
        kind                   TEXT NOT NULL CHECK (kind IN ('sync_subtitles', 'generate_audiobook', 'preview_audiobook', 'voice_sample', 'sentence_audio')),
        library_id             TEXT,
        audio_folder_rel_path  TEXT,
        audio_file_name        TEXT,
        link_confirmed_at      INTEGER,
        state                  TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        stage                  TEXT CHECK (stage IN ('downloading', 'syncing', 'uploading', 'saving', 'preparing', 'generating', 'assembling')),
        progress               REAL,
        message                TEXT,
        cancel_requested       INTEGER NOT NULL DEFAULT 0,
        attempts               INTEGER NOT NULL DEFAULT 0,
        lease_expires_at       INTEGER,
        output_rel_path        TEXT,
        linked                 INTEGER NOT NULL DEFAULT 0,
        error                  TEXT,
        log_tail               TEXT,
        params                 TEXT,
        version                INTEGER,
        chapters_total         INTEGER,
        chapters_done          INTEGER NOT NULL DEFAULT 0,
        claim_chapters         INTEGER,
        created_at             INTEGER NOT NULL,
        started_at             INTEGER,
        finished_at            INTEGER,
        updated_at             INTEGER NOT NULL,
        CHECK (kind <> 'sync_subtitles' OR (book_id IS NOT NULL AND library_id IS NOT NULL
          AND audio_folder_rel_path IS NOT NULL AND audio_file_name IS NOT NULL)),
        CHECK (kind = 'voice_sample' OR book_id IS NOT NULL)
      );
      INSERT INTO worker_jobs_v21 SELECT * FROM worker_jobs;
      DROP TABLE worker_jobs;
      ALTER TABLE worker_jobs_v21 RENAME TO worker_jobs;
      CREATE INDEX worker_jobs_book ON worker_jobs (user_id, book_id, id);
      CREATE INDEX worker_jobs_state ON worker_jobs (state, id);

      CREATE TABLE tts_job_chapters (
        job_id       INTEGER NOT NULL REFERENCES worker_jobs(id) ON DELETE CASCADE,
        idx          INTEGER NOT NULL,
        title        TEXT NOT NULL,
        duration_ms  INTEGER NOT NULL,
        cues         TEXT NOT NULL,
        part_file    TEXT NOT NULL,
        bytes        INTEGER NOT NULL,
        done_at      INTEGER NOT NULL,
        PRIMARY KEY (job_id, idx)
      );
      INSERT INTO tts_job_chapters (job_id, idx, title, duration_ms, cues, part_file, bytes, done_at)
        SELECT job_id, idx, title, duration_ms, cues, part_file, bytes, done_at FROM tts_job_chapters_keep;
      DROP TABLE tts_job_chapters_keep;

      CREATE TABLE tts_sentence_clips (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id),
        book_id       TEXT NOT NULL,
        job_id        INTEGER,
        idx           INTEGER,
        text          TEXT NOT NULL,
        sentences     TEXT NOT NULL CHECK (json_valid(sentences)),
        found         INTEGER NOT NULL DEFAULT 1,
        fixes         TEXT,
        state         TEXT NOT NULL CHECK (state IN ('waiting', 'done', 'failed', 'cancelled')),
        duration_ms   INTEGER,
        bytes         INTEGER,
        error         TEXT,
        created_at    INTEGER NOT NULL,
        done_at       INTEGER,
        picked_up_at  INTEGER
      );
      CREATE INDEX tts_sentence_clips_job ON tts_sentence_clips (job_id, idx);

      CREATE TABLE tts_voice_choices (
        user_id     TEXT NOT NULL REFERENCES users(id),
        book_id     TEXT,
        voice_id    TEXT NOT NULL,
        model_id    INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX tts_voice_choices_book
        ON tts_voice_choices (user_id, book_id) WHERE book_id IS NOT NULL;
      CREATE UNIQUE INDEX tts_voice_choices_global
        ON tts_voice_choices (user_id) WHERE book_id IS NULL;

      ALTER TABLE worker_status ADD COLUMN kinds TEXT;
    `,
  },
  {
    version: 22,
    name: 'live read-aloud with the PC voice',
    // Season 2 Phase 12 session 3 (audio/read-aloud.ts): the PC keeps one voice process
    // loaded for read-aloud and Enrich clips.
    // keep_loaded_minutes: how long it stays loaded after read-aloud's last activity (a user
    //   setting, Settings > Audiobooks, stored here like the pause switch).
    // engine: what the PC last reported about that process (JSON: model, state, since), or NULL.
    // voice_used_at: the last time the loaded voice was used (read-aloud or a clip); the
    //   keep time counts from it, also across a server restart.
    sql: `
      ALTER TABLE worker_status ADD COLUMN keep_loaded_minutes INTEGER NOT NULL DEFAULT 10;
      ALTER TABLE worker_status ADD COLUMN engine TEXT;
      ALTER TABLE worker_status ADD COLUMN voice_used_at INTEGER;
    `,
  },
  {
    version: 23,
    name: 'narration and dialogue voices',
    // Season 2 Phase 12 session 4 (audio/voice-map.ts): the PC voice choice (every book, or
    // one book) can name a second voice for dialogue. NULL: one voice reads everything.
    sql: `
      ALTER TABLE tts_voice_choices ADD COLUMN dialogue_voice_id TEXT;
    `,
  },
  {
    version: 24,
    name: 'per-character voices',
    // Season 2 Phase 12 session 5 (audio/speakers/): a model on the PC works out who speaks
    // each quote of a book; each character can have a voice.
    // worker_jobs: rebuilt for the new kind 'attribute_speakers' (rows kept as they are;
    //   tts_job_chapters set aside and put back, as in migration 21).
    // speaker_models: the speaker models offered (Settings > Audiobooks), one GGUF file of a
    //   Hugging Face repo each, pinned to a revision, with the file's size and sha256 (the PC
    //   checks its download). Seeded with the model picked in step A (2026-11-17).
    // speaker_books: per book, the last finished run, what it read (script version, dialogue
    //   rule, the EPUB's size|mtime) and who reads the narration (the narration voice, or the
    //   narrator character's voice: a per-book setting, user 2026-11-16).
    // speaker_characters: the book's characters; `no` is their number in the book (C<no> in
    //   the model's prompts); `edited`: the user renamed it (a run never renames it again);
    //   `hidden`: "not a character" (never offered as a speaker).
    // speaker_quotes: one row per quote, keyed by its text (quote_key: occurrence + the first
    //   40 characters), so a renumbered book finds them again. The model's answer and the
    //   user's correction are kept apart: a run writes only the model columns.
    // speaker_steps: the answers of a running job (what lets it continue after a pause);
    //   removed when the job ends.
    sql: `
      CREATE TABLE tts_job_chapters_keep AS SELECT * FROM tts_job_chapters;
      DROP TABLE tts_job_chapters;

      CREATE TABLE worker_jobs_v24 (
        id                     INTEGER PRIMARY KEY,
        user_id                TEXT NOT NULL REFERENCES users(id),
        book_id                TEXT,
        kind                   TEXT NOT NULL CHECK (kind IN ('sync_subtitles', 'generate_audiobook', 'preview_audiobook', 'voice_sample', 'sentence_audio', 'attribute_speakers')),
        library_id             TEXT,
        audio_folder_rel_path  TEXT,
        audio_file_name        TEXT,
        link_confirmed_at      INTEGER,
        state                  TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        stage                  TEXT CHECK (stage IN ('downloading', 'syncing', 'uploading', 'saving', 'preparing', 'generating', 'assembling')),
        progress               REAL,
        message                TEXT,
        cancel_requested       INTEGER NOT NULL DEFAULT 0,
        attempts               INTEGER NOT NULL DEFAULT 0,
        lease_expires_at       INTEGER,
        output_rel_path        TEXT,
        linked                 INTEGER NOT NULL DEFAULT 0,
        error                  TEXT,
        log_tail               TEXT,
        params                 TEXT,
        version                INTEGER,
        chapters_total         INTEGER,
        chapters_done          INTEGER NOT NULL DEFAULT 0,
        claim_chapters         INTEGER,
        created_at             INTEGER NOT NULL,
        started_at             INTEGER,
        finished_at            INTEGER,
        updated_at             INTEGER NOT NULL,
        CHECK (kind <> 'sync_subtitles' OR (book_id IS NOT NULL AND library_id IS NOT NULL
          AND audio_folder_rel_path IS NOT NULL AND audio_file_name IS NOT NULL)),
        CHECK (kind = 'voice_sample' OR book_id IS NOT NULL)
      );
      INSERT INTO worker_jobs_v24 SELECT * FROM worker_jobs;
      DROP TABLE worker_jobs;
      ALTER TABLE worker_jobs_v24 RENAME TO worker_jobs;
      CREATE INDEX worker_jobs_book ON worker_jobs (user_id, book_id, id);
      CREATE INDEX worker_jobs_state ON worker_jobs (state, id);

      CREATE TABLE tts_job_chapters (
        job_id       INTEGER NOT NULL REFERENCES worker_jobs(id) ON DELETE CASCADE,
        idx          INTEGER NOT NULL,
        title        TEXT NOT NULL,
        duration_ms  INTEGER NOT NULL,
        cues         TEXT NOT NULL,
        part_file    TEXT NOT NULL,
        bytes        INTEGER NOT NULL,
        done_at      INTEGER NOT NULL,
        PRIMARY KEY (job_id, idx)
      );
      INSERT INTO tts_job_chapters (job_id, idx, title, duration_ms, cues, part_file, bytes, done_at)
        SELECT job_id, idx, title, duration_ms, cues, part_file, bytes, done_at FROM tts_job_chapters_keep;
      DROP TABLE tts_job_chapters_keep;

      CREATE TABLE speaker_models (
        id          INTEGER PRIMARY KEY,
        repo        TEXT NOT NULL,
        file        TEXT NOT NULL,
        revision    TEXT NOT NULL,
        size        INTEGER,
        sha256      TEXT,
        label       TEXT NOT NULL,
        is_default  INTEGER NOT NULL DEFAULT 0,
        added_at    INTEGER NOT NULL,
        removed_at  INTEGER
      );
      INSERT INTO speaker_models (repo, file, revision, size, sha256, label, is_default, added_at)
        VALUES ('unsloth/gemma-4-26B-A4B-it-GGUF', 'gemma-4-26B-A4B-it-UD-IQ4_XS.gguf',
          'c099eb48e663fd284577b04978a94ffccb261841', 13597177568,
          'babd1e389d386352f71600765d37390f7dc993fbfad6725caccf996ffe34aecf',
          'Gemma 4 26B A4B', 1, CAST(strftime('%s', 'now') AS INTEGER) * 1000);

      CREATE TABLE speaker_books (
        user_id         TEXT NOT NULL REFERENCES users(id),
        book_id         TEXT NOT NULL,
        job_id          INTEGER,
        model_id        INTEGER,
        prompt_version  INTEGER,
        script_version  INTEGER,
        dialogue_rule   INTEGER,
        file_key        TEXT,
        quotes          INTEGER,
        finished_at     INTEGER,
        narration_by    TEXT NOT NULL DEFAULT 'narration' CHECK (narration_by IN ('narration', 'narrator')),
        updated_at      INTEGER NOT NULL,
        PRIMARY KEY (user_id, book_id)
      );

      CREATE TABLE speaker_characters (
        id            INTEGER PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id),
        book_id       TEXT NOT NULL,
        no            INTEGER NOT NULL,
        name          TEXT NOT NULL,
        aliases       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(aliases)),
        first_person  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(first_person)),
        gender        TEXT NOT NULL DEFAULT '不明',
        narrator      INTEGER NOT NULL DEFAULT 0,
        voice_id      TEXT,
        origin        TEXT NOT NULL CHECK (origin IN ('model', 'user')),
        edited        INTEGER NOT NULL DEFAULT 0,
        hidden        INTEGER NOT NULL DEFAULT 0,
        windows       INTEGER NOT NULL DEFAULT 0,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL,
        UNIQUE (user_id, book_id, no)
      );

      CREATE TABLE speaker_quotes (
        user_id          TEXT NOT NULL REFERENCES users(id),
        book_id          TEXT NOT NULL,
        quote_key        TEXT NOT NULL,
        quote            INTEGER NOT NULL,
        text             TEXT NOT NULL,
        paragraph        INTEGER,
        position         INTEGER,
        model_character  INTEGER,
        model_p          REAL,
        model_unknown    INTEGER NOT NULL DEFAULT 0,
        user_set         INTEGER NOT NULL DEFAULT 0,
        user_character   INTEGER,
        user_at          INTEGER,
        lost             INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, book_id, quote_key)
      );
      CREATE INDEX speaker_quotes_quote ON speaker_quotes (user_id, book_id, quote);

      CREATE TABLE speaker_steps (
        job_id      INTEGER NOT NULL,
        seq         INTEGER NOT NULL,
        stage       TEXT NOT NULL,
        answer      TEXT NOT NULL,
        ms          INTEGER,
        created_at  INTEGER NOT NULL,
        PRIMARY KEY (job_id, seq)
      );
    `,
  },
  {
    version: 25,
    name: 'notifications',
    // Notifications N1 (src/notifications/): the server tells the user about problems through
    // Discord and Gmail.
    // notification_settings: one JSON value per key ('settings'), like cleanup.db's settings.
    // notification_secrets: the webhook URL and the Gmail app password, AES-256-GCM; the key
    //   is NOT in this database but in its own file beside it (DB_DIR/notification-secrets.key,
    //   decided with the user 2026-11-18), so copies of ttsu.db reveal nothing.
    // notification_problems: one row per problem the watcher has seen (waiting for its wait
    //   time, open, or resolved and waiting for the digest's "resolved" line).
    // notification_log: every message, also the outbox (pending → sent / failed after retries).
    // notification_digest_lines: lines waiting for the next daily digest.
    // notification_state: watermarks and the last digest day.
    sql: `
      CREATE TABLE notification_settings (
        key         TEXT PRIMARY KEY,
        value_json  TEXT NOT NULL CHECK (json_valid(value_json)),
        updated_at  INTEGER NOT NULL
      );

      CREATE TABLE notification_secrets (
        name        TEXT PRIMARY KEY,
        ciphertext  BLOB NOT NULL,
        nonce       BLOB NOT NULL,
        tag         BLOB NOT NULL,
        updated_at  INTEGER NOT NULL
      );

      CREATE TABLE notification_problems (
        key             TEXT PRIMARY KEY,
        event           TEXT NOT NULL,
        first_seen_at   INTEGER NOT NULL,
        last_active_at  INTEGER NOT NULL,
        noticed_at      INTEGER,
        resolved_at     INTEGER,
        summary         TEXT,
        detail          TEXT
      );

      CREATE TABLE notification_log (
        id          INTEGER PRIMARY KEY,
        created_at  INTEGER NOT NULL,
        event       TEXT NOT NULL,
        kind        TEXT NOT NULL CHECK (kind IN ('now', 'digest', 'test')),
        channel     TEXT NOT NULL CHECK (channel IN ('discord', 'email')),
        text        TEXT NOT NULL,
        status      TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
        attempts    INTEGER NOT NULL DEFAULT 0,
        next_at     INTEGER,
        error       TEXT,
        sent_at     INTEGER
      );
      CREATE INDEX notification_log_pending ON notification_log (status, next_at);

      CREATE TABLE notification_digest_lines (
        id          INTEGER PRIMARY KEY,
        event       TEXT NOT NULL,
        text        TEXT NOT NULL,
        link        TEXT,
        created_at  INTEGER NOT NULL
      );

      CREATE TABLE notification_state (
        name        TEXT PRIMARY KEY,
        value_json  TEXT NOT NULL CHECK (json_valid(value_json))
      );
    `,
  },
  {
    version: 26,
    name: 'notification-stats-reports',
    // Notifications N2: the daily, weekly and monthly stats messages are logged (and sent
    // from the outbox) with kind 'report'. SQLite can't change a CHECK, so the log table is
    // rebuilt with the same columns and rows (at most NOTIFY_LOG_KEEP, 500) and its index.
    sql: `
      CREATE TABLE notification_log_new (
        id          INTEGER PRIMARY KEY,
        created_at  INTEGER NOT NULL,
        event       TEXT NOT NULL,
        kind        TEXT NOT NULL CHECK (kind IN ('now', 'digest', 'test', 'report')),
        channel     TEXT NOT NULL CHECK (channel IN ('discord', 'email')),
        text        TEXT NOT NULL,
        status      TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed')),
        attempts    INTEGER NOT NULL DEFAULT 0,
        next_at     INTEGER,
        error       TEXT,
        sent_at     INTEGER
      );
      INSERT INTO notification_log_new
        (id, created_at, event, kind, channel, text, status, attempts, next_at, error, sent_at)
        SELECT id, created_at, event, kind, channel, text, status, attempts, next_at, error, sent_at
        FROM notification_log;
      DROP TABLE notification_log;
      ALTER TABLE notification_log_new RENAME TO notification_log;
      CREATE INDEX notification_log_pending ON notification_log (status, next_at);
    `,
  },
  {
    version: 27,
    name: 'audio-hold',
    // WP21e-2: the reader's audiobook hold (src/audio/audio-hold.ts). 'switch' while the
    // audiobook cleanup renames the library's audio folder and remaps the links (scans,
    // merges, PC jobs, link edits and writes wait); 'merge_wait' refuses merges until the
    // switch is done. Kept here so a restart in the middle keeps it.
    sql: `
      CREATE TABLE audio_hold (
        kind    TEXT PRIMARY KEY CHECK (kind IN ('switch', 'merge_wait')),
        reason  TEXT NOT NULL,
        since   INTEGER NOT NULL
      );
    `,
  },
  {
    version: 28,
    name: 'length sort: zero counts last',
    // "Shortest first" puts books counted as 0 characters (a count that failed, or a book
    // of pictures only) after the counted ones, with the books not counted yet, so they
    // don't fill the top of the list. The expression must match catalog/sort.ts.
    sql: `
      DROP INDEX books_sort_chars_asc;
      CREATE INDEX books_sort_chars_asc ON books (IFNULL(NULLIF(char_count, 0), 9000000000000000), id);
    `,
  },
  {
    version: 29,
    name: 'the shared AI layer',
    // Book summaries session 1 (src/ai/): what every AI feature shares, moved here from
    // cleanup.db so a feature keeps working without it (as notifications keep theirs). The
    // provider settings (one JSON row), the two API keys (AES-256-GCM, the key in its own file
    // DB_DIR/ai-secrets.key), the model checks, the batch tests, the spending ledger (one row
    // per paid request, the month's total for the one monthly limit), the holds of batches
    // still at a provider, the features waiting for room under the limit, and the one-time
    // move's marker. Each feature keeps its own questions and answers in its own database.
    sql: `
      CREATE TABLE ai_settings (
        key         TEXT PRIMARY KEY,
        value_json  TEXT NOT NULL CHECK (json_valid(value_json)),
        updated_at  INTEGER NOT NULL
      );
      CREATE TABLE ai_secrets (
        name        TEXT PRIMARY KEY,
        ciphertext  BLOB NOT NULL,
        nonce       BLOB NOT NULL,
        tag         BLOB NOT NULL,
        hint        TEXT,
        updated_at  INTEGER NOT NULL
      );
      CREATE TABLE ai_model_checks (
        provider     TEXT PRIMARY KEY,
        checked_at   INTEGER NOT NULL,
        models_json  TEXT,
        error        TEXT
      );
      CREATE TABLE ai_batch_tests (
        id                INTEGER PRIMARY KEY,
        provider          TEXT NOT NULL CHECK (provider IN ('anthropic', 'openai')),
        model             TEXT NOT NULL,
        batch_id          TEXT NOT NULL,
        state             TEXT NOT NULL CHECK (state IN ('open', 'answered', 'nothing', 'failed')),
        submitted_at      INTEGER NOT NULL,
        checked_at        INTEGER,
        ended_at          INTEGER,
        cost_usd          REAL,
        detail            TEXT,
        files_deleted_at  INTEGER
      );
      CREATE INDEX ai_batch_tests_model ON ai_batch_tests (model, id);
      CREATE INDEX ai_batch_tests_open ON ai_batch_tests (state) WHERE state = 'open';
      CREATE INDEX ai_batch_tests_files ON ai_batch_tests (id)
        WHERE state <> 'open' AND files_deleted_at IS NULL;
      CREATE TABLE ai_spend (
        id        INTEGER PRIMARY KEY,
        -- The queue the request came from ('cleanup': cleanup.db's ai_requests; 'ai': Settings'
        -- batch tests) and its id there: one row per paid request.
        source    TEXT NOT NULL,
        ref       INTEGER NOT NULL,
        feature   TEXT NOT NULL,
        stage     TEXT NOT NULL,
        provider  TEXT NOT NULL,
        model     TEXT NOT NULL,
        mode      TEXT,
        cost_usd  REAL NOT NULL,
        at        INTEGER NOT NULL,
        UNIQUE (source, ref)
      );
      CREATE INDEX ai_spend_at ON ai_spend (at);
      CREATE TABLE ai_holds (
        source        TEXT NOT NULL,
        batch_id      TEXT NOT NULL,
        feature       TEXT NOT NULL,
        estimate_usd  REAL NOT NULL,
        since         INTEGER NOT NULL,
        PRIMARY KEY (source, batch_id)
      );
      CREATE TABLE ai_waits (
        feature  TEXT PRIMARY KEY,
        label    TEXT NOT NULL,
        detail   TEXT NOT NULL,
        since    INTEGER NOT NULL
      );
      CREATE TABLE ai_state (
        key         TEXT PRIMARY KEY,
        value_json  TEXT NOT NULL CHECK (json_valid(value_json)),
        updated_at  INTEGER NOT NULL
      );
    `,
  },
  {
    version: 30,
    name: 'illustrators and identifiers',
    // Calibre metadata on the book page: Calibre's #illustrator column (several names, in
    // Calibre's order; searched like authors, so a folded copy) and its identifiers (the store
    // and book-site ids the links use). The ingest fills them: every book's change hash covers
    // the new fields, so the first index after this migration rewrites every Calibre book once
    // (in batches with yields); the request below starts that index at the first poll instead
    // of waiting for Calibre to change metadata.db. Uploaded books have neither.
    sql: `
      CREATE TABLE illustrators (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL UNIQUE,
        name_fold  TEXT
      );
      CREATE TABLE book_illustrators (
        book_id         TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        illustrator_id  INTEGER NOT NULL REFERENCES illustrators(id),
        position        INTEGER NOT NULL,
        PRIMARY KEY (book_id, position)
      );
      CREATE INDEX book_illustrators_illustrator ON book_illustrators (illustrator_id);
      CREATE TABLE book_identifiers (
        book_id  TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        type     TEXT NOT NULL,
        value    TEXT NOT NULL,
        PRIMARY KEY (book_id, type)
      );
      UPDATE library_index_state SET reindex_requested_at = 1
        WHERE reindex_requested_at IS NULL;
    `,
  },
  {
    version: 31,
    name: 'rating, languages and the fields Calibre changed',
    // Calibre metadata editing (tier 3 item 2): the book page shows the rating and the edit form
    // the languages, so the catalog keeps both (rating as Calibre stores it, 0-10 in half stars;
    // languages as a JSON list of codes). They have their own small change hash (meta2_hash) so
    // the first index after this migration updates only these two columns, never the whole
    // catalog (item 1's full rewrite blocked the NAS for seconds per batch). cover_sig is the
    // size and mtime of the book's cover.jpg, read for books whose record changed.
    // calibre_field_changes: what the index saw change per field (old and new as stored here),
    // for books it already had; the cleanup service attributes each row (the user's edit, the
    // cleanup's write, or changed in Calibre's own program) and deletes it. Kept in ttsu.db, in
    // the ingest's own transaction, so a restart loses none.
    sql: `
      ALTER TABLE books ADD COLUMN rating INTEGER;
      ALTER TABLE books ADD COLUMN languages TEXT;
      ALTER TABLE book_sources ADD COLUMN meta2_hash TEXT;
      ALTER TABLE book_sources ADD COLUMN cover_sig TEXT;
      CREATE TABLE calibre_field_changes (
        id            INTEGER PRIMARY KEY,
        library_id    TEXT NOT NULL,
        calibre_uuid  TEXT NOT NULL,
        calibre_id    INTEGER NOT NULL,
        book_id       TEXT NOT NULL,
        field         TEXT NOT NULL,
        old_json      TEXT NOT NULL,
        new_json      TEXT NOT NULL,
        last_modified INTEGER,
        before_modified INTEGER,
        seen_at       INTEGER NOT NULL
      );
      UPDATE library_index_state SET reindex_requested_at = 1
        WHERE reindex_requested_at IS NULL;
    `,
  },
  {
    version: 32,
    name: 'Natively levels',
    // The Natively level (2026-11-24): the last level read from a book's Natively page, kept per
    // Natively id (copies of a book share it). `level`/`temporary` are the last good answer (an
    // error keeps them; "no level yet" and a removed page clear them); `state` says how the last
    // read went. books.natively_level/natively_temporary mirror it for the level: filter and the
    // Level sort (indexed like the other sorts, sort.ts); the triggers keep the mirror right when
    // a level is saved and when the ingest rewrites a book's identifiers. natively_settings: the
    // fetcher's settings, one JSON value laid over the defaults (natively/settings.ts).
    sql: `
      CREATE TABLE natively_levels (
        natively_id  TEXT PRIMARY KEY,
        level        INTEGER,
        temporary    INTEGER NOT NULL DEFAULT 0,
        state        TEXT NOT NULL CHECK (state IN ('ok', 'none', 'gone', 'error')),
        checked_at   INTEGER NOT NULL,
        error        TEXT,
        fails        INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE natively_settings (
        id    INTEGER PRIMARY KEY CHECK (id = 1),
        json  TEXT NOT NULL
      );
      ALTER TABLE books ADD COLUMN natively_level INTEGER;
      ALTER TABLE books ADD COLUMN natively_temporary INTEGER;
      CREATE INDEX books_sort_level_asc ON books (IFNULL(natively_level, 9000000000000000), id);
      CREATE INDEX books_sort_level_desc ON books (IFNULL(natively_level, -1), id);
      CREATE INDEX book_identifiers_natively ON book_identifiers (value) WHERE type = 'natively';

      CREATE TRIGGER natively_levels_ins AFTER INSERT ON natively_levels BEGIN
        UPDATE books SET natively_level = NEW.level, natively_temporary = NEW.temporary
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = 'natively' AND value = NEW.natively_id);
      END;
      CREATE TRIGGER natively_levels_upd AFTER UPDATE OF level, temporary ON natively_levels BEGIN
        UPDATE books SET natively_level = NEW.level, natively_temporary = NEW.temporary
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = 'natively' AND value = NEW.natively_id);
      END;
      CREATE TRIGGER book_identifiers_natively_ins AFTER INSERT ON book_identifiers
        WHEN NEW.type = 'natively' BEGIN
        UPDATE books SET
          natively_level = (SELECT level FROM natively_levels WHERE natively_id = NEW.value),
          natively_temporary = (SELECT temporary FROM natively_levels WHERE natively_id = NEW.value)
          WHERE id = NEW.book_id;
      END;
      CREATE TRIGGER book_identifiers_natively_upd AFTER UPDATE ON book_identifiers
        WHEN NEW.type = 'natively' OR OLD.type = 'natively' BEGIN
        UPDATE books SET
          natively_level = (SELECT nl.level FROM book_identifiers bi
                            JOIN natively_levels nl ON nl.natively_id = bi.value
                            WHERE bi.book_id = NEW.book_id AND bi.type = 'natively'),
          natively_temporary = (SELECT nl.temporary FROM book_identifiers bi
                                JOIN natively_levels nl ON nl.natively_id = bi.value
                                WHERE bi.book_id = NEW.book_id AND bi.type = 'natively')
          WHERE id = NEW.book_id;
      END;
      CREATE TRIGGER book_identifiers_natively_del AFTER DELETE ON book_identifiers
        WHEN OLD.type = 'natively' BEGIN
        UPDATE books SET natively_level = NULL, natively_temporary = NULL WHERE id = OLD.book_id;
      END;
    `,
  },
  {
    version: 33,
    name: 'Store ratings',
    // Store ratings (2026-11-25, docs/design/store-ratings.md): what other readers thought, read
    // from a book's store pages by its saved ids. One row per site and id (copies of a book share
    // it); `site` is the identifier type it was read for (amazon_jp, bookwalker, bookmeter,
    // natively). avg/count are the last good answer (an error keeps them; "no ratings" and a
    // removed page clear them); bookmeter's count is its 登録数 and `reviews` its 感想 count.
    // books.rating_x10/rating_count/rating_score mirror the pooled Amazon + BOOK☆WALKER rating
    // (rating_score: the average pulled toward store_rating_params.m by c ratings, x1000, for the
    // Rating sort) and books.readers 読書メーター's 登録数, kept by the triggers below (ratings/sql.ts
    // holds the same SET clause for the server's own recomputes). store_rating_requests: the
    // cleanup fetch queue's request each id waits on.
    sql: `
      CREATE TABLE store_ratings (
        site        TEXT NOT NULL CHECK (site IN ('amazon_jp', 'bookwalker', 'bookmeter', 'natively')),
        site_id     TEXT NOT NULL,
        avg         REAL,
        count       INTEGER,
        reviews     INTEGER,
        state       TEXT NOT NULL CHECK (state IN ('ok', 'none', 'gone', 'error')),
        checked_at  INTEGER NOT NULL,
        error       TEXT,
        fails       INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (site, site_id)
      );
      CREATE INDEX store_ratings_due ON store_ratings (site, checked_at);
      CREATE TABLE store_rating_requests (
        site        TEXT NOT NULL,
        site_id     TEXT NOT NULL,
        request_id  INTEGER NOT NULL,
        asked_at    INTEGER NOT NULL,
        urgent      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (site, site_id)
      );
      CREATE TABLE store_rating_params (
        id  INTEGER PRIMARY KEY CHECK (id = 1),
        m   REAL NOT NULL,
        c   REAL NOT NULL
      );
      INSERT INTO store_rating_params (id, m, c) VALUES (1, 4.1, 20);
      CREATE TABLE store_rating_settings (
        id    INTEGER PRIMARY KEY CHECK (id = 1),
        json  TEXT NOT NULL
      );
      ALTER TABLE books ADD COLUMN rating_x10 INTEGER;
      ALTER TABLE books ADD COLUMN rating_count INTEGER;
      ALTER TABLE books ADD COLUMN rating_score INTEGER;
      ALTER TABLE books ADD COLUMN readers INTEGER;
      CREATE INDEX books_sort_rating_asc ON books (IFNULL(rating_score, 9000000000000000), id);
      CREATE INDEX books_sort_rating_desc ON books (IFNULL(rating_score, -1), id);
      CREATE INDEX books_sort_ratings_asc ON books (IFNULL(rating_count, 9000000000000000), id);
      CREATE INDEX books_sort_ratings_desc ON books (IFNULL(rating_count, -1), id);
      CREATE INDEX books_sort_readers_asc ON books (IFNULL(readers, 9000000000000000), id);
      CREATE INDEX books_sort_readers_desc ON books (IFNULL(readers, -1), id);
      CREATE INDEX book_identifiers_type_value ON book_identifiers (type, value);

      CREATE TRIGGER store_ratings_ins AFTER INSERT ON store_ratings
        WHEN NEW.site IN ('amazon_jp', 'bookwalker', 'bookmeter') BEGIN
        UPDATE books SET ${BOOK_RATING_SET}
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = NEW.site AND value = NEW.site_id);
      END;
      CREATE TRIGGER store_ratings_upd AFTER UPDATE OF avg, count, state ON store_ratings
        WHEN NEW.site IN ('amazon_jp', 'bookwalker', 'bookmeter') BEGIN
        UPDATE books SET ${BOOK_RATING_SET}
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = NEW.site AND value = NEW.site_id);
      END;
      CREATE TRIGGER store_ratings_del AFTER DELETE ON store_ratings
        WHEN OLD.site IN ('amazon_jp', 'bookwalker', 'bookmeter') BEGIN
        UPDATE books SET ${BOOK_RATING_SET}
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = OLD.site AND value = OLD.site_id);
      END;
      CREATE TRIGGER book_identifiers_rating_ins AFTER INSERT ON book_identifiers
        WHEN NEW.type IN ('amazon_jp', 'bookwalker', 'bookmeter') BEGIN
        UPDATE books SET ${BOOK_RATING_SET} WHERE id = NEW.book_id;
      END;
      CREATE TRIGGER book_identifiers_rating_upd AFTER UPDATE ON book_identifiers
        WHEN NEW.type IN ('amazon_jp', 'bookwalker', 'bookmeter')
          OR OLD.type IN ('amazon_jp', 'bookwalker', 'bookmeter') BEGIN
        UPDATE books SET ${BOOK_RATING_SET} WHERE id = NEW.book_id;
      END;
      CREATE TRIGGER book_identifiers_rating_del AFTER DELETE ON book_identifiers
        WHEN OLD.type IN ('amazon_jp', 'bookwalker', 'bookmeter') BEGIN
        UPDATE books SET ${BOOK_RATING_SET} WHERE id = OLD.book_id;
      END;
    `,
  },
  {
    version: 34,
    name: 'Bookmeter sync',
    // Bookmeter sync (2026-11-25, docs/design/bookmeter-sync.md): the user's 読書メーター lists
    // read from their public pages through the cleanup's fetch queue. bookmeter_settings: one
    // JSON value (accounts and how often to check). bookmeter_entries: one row per account and
    // listing (a listing is on one list at a time); `rank` counts from the list's oldest entry
    // (stable when new ones are added at the top); `first_seen_at` dates "wanted before it
    // arrived". bookmeter_links: the reader books each entry matched (how: saved-id, rules,
    // user). bookmeter_choices: the user's own Link / Not in my library, never decided again.
    // bookmeter_pages: a check's answered pages until all of its pages are in.
    // bookmeter_requests: the fetch queue's request each page waits on. bookmeter_state: per
    // account, the last checks and their result. bookmeter_arrivals: wanted books whose
    // arrival was told once.
    sql: `
      CREATE TABLE bookmeter_settings (
        id    INTEGER PRIMARY KEY CHECK (id = 1),
        json  TEXT NOT NULL
      );
      CREATE TABLE bookmeter_entries (
        account_id     TEXT NOT NULL,
        listing_id     TEXT NOT NULL,
        list           TEXT NOT NULL CHECK (list IN ('read', 'reading', 'stacked', 'wish')),
        date           TEXT,
        title          TEXT NOT NULL,
        authors        TEXT NOT NULL,
        cover          TEXT,
        pages          INTEGER,
        rank           INTEGER NOT NULL,
        first_seen_at  INTEGER NOT NULL,
        seen_at        INTEGER NOT NULL,
        PRIMARY KEY (account_id, listing_id)
      );
      CREATE INDEX bookmeter_entries_list ON bookmeter_entries (account_id, list, rank);
      CREATE TABLE bookmeter_links (
        account_id  TEXT NOT NULL,
        listing_id  TEXT NOT NULL,
        book_id     TEXT NOT NULL,
        how         TEXT NOT NULL CHECK (how IN ('saved-id', 'rules', 'user')),
        PRIMARY KEY (account_id, listing_id, book_id)
      );
      CREATE INDEX bookmeter_links_book ON bookmeter_links (book_id);
      CREATE TABLE bookmeter_choices (
        account_id  TEXT NOT NULL,
        listing_id  TEXT NOT NULL,
        book_id     TEXT,
        decided_at  INTEGER NOT NULL,
        PRIMARY KEY (account_id, listing_id)
      );
      CREATE TABLE bookmeter_pages (
        account_id  TEXT NOT NULL,
        round       TEXT NOT NULL,
        list        TEXT NOT NULL,
        page        INTEGER NOT NULL,
        total       INTEGER,
        entries     TEXT NOT NULL,
        PRIMARY KEY (account_id, round, list, page)
      );
      CREATE TABLE bookmeter_requests (
        account_id  TEXT NOT NULL,
        round       TEXT NOT NULL,
        list        TEXT NOT NULL,
        page        INTEGER NOT NULL,
        request_id  INTEGER NOT NULL,
        asked_at    INTEGER NOT NULL,
        PRIMARY KEY (account_id, round, list, page)
      );
      CREATE TABLE bookmeter_state (
        account_id     TEXT PRIMARY KEY,
        round          TEXT,
        round_kind     TEXT,
        round_started  INTEGER,
        quick_at       INTEGER,
        full_at        INTEGER,
        profile_at     INTEGER,
        name           TEXT,
        counts         TEXT,
        result         TEXT,
        error          TEXT,
        error_at       INTEGER
      );
      CREATE TABLE bookmeter_arrivals (
        account_id  TEXT NOT NULL,
        listing_id  TEXT NOT NULL,
        book_id     TEXT NOT NULL,
        told_at     INTEGER NOT NULL,
        PRIMARY KEY (account_id, listing_id, book_id)
      );
    `,
  },
  {
    version: 35,
    name: 'New volumes of series you are reading',
    // The series-arrival alert (2026-11-25, docs/design/series-arrivals.md).
    // series_arrival_state: per user, when the alert was switched on (books created before
    // are never announced; no row = off). series_arrival_series: the series (within one
    // library) that count as read, and since when (a book created before is not news).
    // series_arrival_books: every book that arrived while the alert was on, decided once
    // when it settled (told or why not), so no book is ever told twice. books_created: the
    // rounds find the books not decided yet by their arrival time.
    sql: `
      CREATE TABLE series_arrival_state (
        user_id   TEXT PRIMARY KEY,
        on_since  INTEGER NOT NULL
      );
      CREATE TABLE series_arrival_series (
        user_id     TEXT NOT NULL,
        library_id  TEXT NOT NULL,
        series_id   INTEGER NOT NULL,
        since       INTEGER NOT NULL,
        PRIMARY KEY (user_id, library_id, series_id)
      );
      CREATE TABLE series_arrival_books (
        user_id     TEXT NOT NULL,
        book_id     TEXT NOT NULL,
        decided_at  INTEGER NOT NULL,
        told        INTEGER NOT NULL CHECK (told IN (0, 1)),
        reason      TEXT NOT NULL,
        library_id  TEXT,
        series_id   INTEGER,
        series_index REAL,
        PRIMARY KEY (user_id, book_id)
      );
      CREATE INDEX books_created ON books (created_at);
    `,
  },
  {
    version: 36,
    name: 'Present books counted from an index',
    // The server's stalls (2026-11-26): the cleanup's count of a library's present Calibre
    // books (cleanup/handoff.ts presentBookCount, on the page's polls and every batch) read
    // every row of the library (0.45 s on the PC, over 1 s on the NAS); from this index it
    // reads only the index (2 ms).
    sql: `
      CREATE INDEX book_sources_present ON book_sources (library_id, kind, missing_at);
    `,
  },
  {
    version: 37,
    name: 'The Calibre index: behind since, checked at',
    // 2026-11-26 (the japanese-library index stall): indexed_at only moves when an index runs,
    // so a library that was up to date and one whose copies kept failing looked the same.
    // checked_at: the last time the indexer found the reader's copy matching Calibre (or
    // finished an index). behind_since: the first time it saw a change of metadata.db it has
    // not taken in yet (NULL when caught up). failures: copies or indexes failed in a row since
    // the last success; last_problem: why it isn't caught up (a wait or the last failure).
    sql: `
      ALTER TABLE library_index_state ADD COLUMN checked_at INTEGER;
      ALTER TABLE library_index_state ADD COLUMN behind_since INTEGER;
      ALTER TABLE library_index_state ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE library_index_state ADD COLUMN last_problem TEXT;
    `,
  },
  {
    version: 38,
    name: 'Text from the pages of image-only books (manga part E)',
    // Manga part E (ocr/): the PC reads the pages of a book whose EPUB is only pictures.
    // worker_jobs: rebuilt for the new kind 'ocr_book' (rows kept; tts_job_chapters set aside
    //   and put back, as in migrations 21 and 24).
    // ocr_files: every OCR result kept (new files only, under DATA_DIR/ocr/<book>/<dir>): what
    //   made it (record: engines, versions, models, settings, the PC), the pages it read
    //   (manifest hash, the EPUB's sha256), and its character count counted the reader's way.
    //   `current`: the one the book uses (one per book).
    // books.char_count_ocr: 1 when books.char_count is the OCR count ("estimated from the
    //   pages": the EPUB itself has no text).
    sql: `
      CREATE TABLE tts_job_chapters_keep AS SELECT * FROM tts_job_chapters;
      DROP TABLE tts_job_chapters;

      CREATE TABLE worker_jobs_v38 (
        id                     INTEGER PRIMARY KEY,
        user_id                TEXT NOT NULL REFERENCES users(id),
        book_id                TEXT,
        kind                   TEXT NOT NULL CHECK (kind IN ('sync_subtitles', 'generate_audiobook', 'preview_audiobook', 'voice_sample', 'sentence_audio', 'attribute_speakers', 'ocr_book')),
        library_id             TEXT,
        audio_folder_rel_path  TEXT,
        audio_file_name        TEXT,
        link_confirmed_at      INTEGER,
        state                  TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        stage                  TEXT CHECK (stage IN ('downloading', 'syncing', 'uploading', 'saving', 'preparing', 'generating', 'assembling')),
        progress               REAL,
        message                TEXT,
        cancel_requested       INTEGER NOT NULL DEFAULT 0,
        attempts               INTEGER NOT NULL DEFAULT 0,
        lease_expires_at       INTEGER,
        output_rel_path        TEXT,
        linked                 INTEGER NOT NULL DEFAULT 0,
        error                  TEXT,
        log_tail               TEXT,
        params                 TEXT,
        version                INTEGER,
        chapters_total         INTEGER,
        chapters_done          INTEGER NOT NULL DEFAULT 0,
        claim_chapters         INTEGER,
        created_at             INTEGER NOT NULL,
        started_at             INTEGER,
        finished_at            INTEGER,
        updated_at             INTEGER NOT NULL,
        CHECK (kind <> 'sync_subtitles' OR (book_id IS NOT NULL AND library_id IS NOT NULL
          AND audio_folder_rel_path IS NOT NULL AND audio_file_name IS NOT NULL)),
        CHECK (kind = 'voice_sample' OR book_id IS NOT NULL)
      );
      INSERT INTO worker_jobs_v38 SELECT * FROM worker_jobs;
      DROP TABLE worker_jobs;
      ALTER TABLE worker_jobs_v38 RENAME TO worker_jobs;
      CREATE INDEX worker_jobs_book ON worker_jobs (user_id, book_id, id);
      CREATE INDEX worker_jobs_state ON worker_jobs (state, id);

      CREATE TABLE tts_job_chapters (
        job_id       INTEGER NOT NULL REFERENCES worker_jobs(id) ON DELETE CASCADE,
        idx          INTEGER NOT NULL,
        title        TEXT NOT NULL,
        duration_ms  INTEGER NOT NULL,
        cues         TEXT NOT NULL,
        part_file    TEXT NOT NULL,
        bytes        INTEGER NOT NULL,
        done_at      INTEGER NOT NULL,
        PRIMARY KEY (job_id, idx)
      );
      INSERT INTO tts_job_chapters SELECT * FROM tts_job_chapters_keep;
      DROP TABLE tts_job_chapters_keep;

      CREATE TABLE ocr_files (
        id               INTEGER PRIMARY KEY,
        book_id          TEXT NOT NULL,
        kind             TEXT NOT NULL CHECK (kind IN ('manga', 'scan', 'art')),
        engine           TEXT NOT NULL,
        dir              TEXT NOT NULL UNIQUE,
        epub_sha256      TEXT NOT NULL,
        manifest_sha256  TEXT NOT NULL,
        pages            INTEGER NOT NULL,
        char_count       INTEGER NOT NULL,
        record           TEXT NOT NULL,
        job_id           INTEGER,
        pipeline_version INTEGER NOT NULL DEFAULT 0,
        current          INTEGER NOT NULL DEFAULT 0,
        created_at       INTEGER NOT NULL
      );
      CREATE INDEX ocr_files_book ON ocr_files (book_id, current, id);
      CREATE UNIQUE INDEX ocr_files_one_current ON ocr_files (book_id) WHERE current = 1;
      -- The whole-library run looks up each book's OCR jobs.
      CREATE INDEX worker_jobs_ocr_book ON worker_jobs (book_id) WHERE kind = 'ocr_book';

      ALTER TABLE books ADD COLUMN char_count_ocr INTEGER NOT NULL DEFAULT 0;

      -- The OCR settings (one JSON row, ocr/ocr-settings.ts) and the whole-library run per
      -- reader library: Off / Preview / On, paused, who switched it on (the jobs' owner).
      CREATE TABLE ocr_settings (
        id          INTEGER PRIMARY KEY CHECK (id = 1),
        json        TEXT NOT NULL,
        updated_at  INTEGER NOT NULL
      );
      CREATE TABLE ocr_bulk (
        library_id  TEXT PRIMARY KEY,
        mode        TEXT NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'analyse', 'on')),
        paused      INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
        user_id     TEXT,
        on_since    INTEGER,
        updated_at  INTEGER NOT NULL
      );
    `,
  },
  {
    version: 39,
    name: 'Page reading of books not in the library (manga part E, 12b)',
    // 12b: the new arrivals' held picture books have some pages read before they are in the
    // library: an 'ocr_book' job without a book (params.mode 'pages'). worker_jobs rebuilt for
    // that check only (rows kept; tts_job_chapters set aside and put back, as in 38).
    sql: `
      CREATE TABLE tts_job_chapters_keep AS SELECT * FROM tts_job_chapters;
      DROP TABLE tts_job_chapters;

      CREATE TABLE worker_jobs_v39 (
        id                     INTEGER PRIMARY KEY,
        user_id                TEXT NOT NULL REFERENCES users(id),
        book_id                TEXT,
        kind                   TEXT NOT NULL CHECK (kind IN ('sync_subtitles', 'generate_audiobook', 'preview_audiobook', 'voice_sample', 'sentence_audio', 'attribute_speakers', 'ocr_book')),
        library_id             TEXT,
        audio_folder_rel_path  TEXT,
        audio_file_name        TEXT,
        link_confirmed_at      INTEGER,
        state                  TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'cancelled')),
        stage                  TEXT CHECK (stage IN ('downloading', 'syncing', 'uploading', 'saving', 'preparing', 'generating', 'assembling')),
        progress               REAL,
        message                TEXT,
        cancel_requested       INTEGER NOT NULL DEFAULT 0,
        attempts               INTEGER NOT NULL DEFAULT 0,
        lease_expires_at       INTEGER,
        output_rel_path        TEXT,
        linked                 INTEGER NOT NULL DEFAULT 0,
        error                  TEXT,
        log_tail               TEXT,
        params                 TEXT,
        version                INTEGER,
        chapters_total         INTEGER,
        chapters_done          INTEGER NOT NULL DEFAULT 0,
        claim_chapters         INTEGER,
        created_at             INTEGER NOT NULL,
        started_at             INTEGER,
        finished_at            INTEGER,
        updated_at             INTEGER NOT NULL,
        CHECK (kind <> 'sync_subtitles' OR (book_id IS NOT NULL AND library_id IS NOT NULL
          AND audio_folder_rel_path IS NOT NULL AND audio_file_name IS NOT NULL)),
        CHECK (kind IN ('voice_sample', 'ocr_book') OR book_id IS NOT NULL)
      );
      INSERT INTO worker_jobs_v39 SELECT * FROM worker_jobs;
      DROP TABLE worker_jobs;
      ALTER TABLE worker_jobs_v39 RENAME TO worker_jobs;
      CREATE INDEX worker_jobs_book ON worker_jobs (user_id, book_id, id);
      CREATE INDEX worker_jobs_state ON worker_jobs (state, id);

      CREATE TABLE tts_job_chapters (
        job_id       INTEGER NOT NULL REFERENCES worker_jobs(id) ON DELETE CASCADE,
        idx          INTEGER NOT NULL,
        title        TEXT NOT NULL,
        duration_ms  INTEGER NOT NULL,
        cues         TEXT NOT NULL,
        part_file    TEXT NOT NULL,
        bytes        INTEGER NOT NULL,
        done_at      INTEGER NOT NULL,
        PRIMARY KEY (job_id, idx)
      );
      INSERT INTO tts_job_chapters SELECT * FROM tts_job_chapters_keep;
      DROP TABLE tts_job_chapters_keep;

      CREATE INDEX worker_jobs_ocr_book ON worker_jobs (book_id) WHERE kind = 'ocr_book';
    `,
  },
  {
    version: 40,
    name: 'word counts (English library, part G)',
    // Books of a library whose language counts in words (the synced setting wordCountLanguages,
    // English by default) get a word count beside their character count, made by the same
    // counter over the same import (counts/word-units.ts). char_counts keeps it with its own
    // spec (word_spec: the character spec plus WORD_COUNT_VERSION), so the character counts and
    // EPUB_COUNT_VERSION never move for it and no other book is counted again.
    // books.word_count is set only for a word book (NULL for every other book): the length
    // sort's discriminator. "Length" lists character books first, then word books, each by its
    // own unit, in both directions; books without a count last (catalog/sort.ts, which must use
    // exactly these expressions). With no word book the order is exactly migration 28's.
    sql: `
      ALTER TABLE char_counts ADD COLUMN words INTEGER;
      ALTER TABLE char_counts ADD COLUMN word_spec TEXT;
      ALTER TABLE books ADD COLUMN word_count INTEGER;

      DROP INDEX books_sort_chars_asc;
      DROP INDEX books_sort_chars_desc;
      CREATE INDEX books_sort_length_asc ON books (
        CASE WHEN word_count IS NULL THEN IFNULL(NULLIF(char_count, 0), 9000000000000000)
             ELSE IFNULL(NULLIF(word_count, 0) + 1000000000000000, 9000000000000000) END, id);
      CREATE INDEX books_sort_length_desc ON books (
        CASE WHEN word_count IS NULL THEN IFNULL(char_count + 1000000000000000, -1)
             ELSE word_count END, id);
      CREATE INDEX books_word_count ON books (library_id) WHERE word_count IS NOT NULL;
    `,
  },
  {
    version: 41,
    name: 'audiobook authors, tags and abridged flag (English library, part H)',
    // What the scanner reads from a folder's Audiobookshelf metadata.json beside its title and
    // series: the authors (JSON array), the tags (JSON array) and the abridged flag (0/1). Only
    // the English matcher reads them (audio/match.ts rankEnglish: the author decides with the
    // title, a dramatized or abridged recording is never suggested); the Japanese matcher never
    // does. NULL until the folder's next scan.
    sql: `
      ALTER TABLE audio_folders ADD COLUMN meta_authors TEXT;
      ALTER TABLE audio_folders ADD COLUMN meta_tags TEXT;
      ALTER TABLE audio_folders ADD COLUMN meta_abridged INTEGER;
    `,
  },
  {
    version: 42,
    name: 'stage 5 labels of one term (one tag across languages, lang:)',
    // Stage 5's vocabulary with both labels of each term (catalog/tag-terms.ts), so the catalog's
    // SQL finds a tag's term by name: a Japanese and an English label of one term are one tag in
    // the reader (Calibre keeps both). Filled from the query bundle when the database opens
    // (syncTermLabels), never by hand. guard: what keeps the label from its term on a book;
    // raises: the guard a format's label raises.
    sql: `
      CREATE TABLE term_labels (
        label TEXT PRIMARY KEY,
        label_fold TEXT NOT NULL,
        term TEXT NOT NULL,
        lang TEXT NOT NULL,
        kind TEXT NOT NULL,
        guard TEXT,
        raises TEXT
      );
      CREATE INDEX term_labels_term ON term_labels (term);
    `,
  },
  {
    version: 43,
    name: 'English store ratings: Goodreads and Amazon US, a rank per language',
    // English books' store ratings (2026-12-08, design goodreads-hardcover.md part A). store_ratings
    // takes two more sites, named as the identifier types the English cleanup writes: goodreads
    // (the Work's average and ratings count; reviews = its text reviews; extra_json its 1-5 counts,
    // currently reading and want to read) and amazon (amazon.com's average and count). A book of an
    // English library pools those two; every other book keeps migration 33's figures exactly
    // (BOOK_RATING_SET_43). store_rating_groups: per language group ('ja', 'en') the mean score and
    // mean absolute deviation the rank measures against, and the English score's own middle m and
    // c (the Japanese m and c stay in store_rating_params), and for 'en' the shift: how many stars
    // Amazon US rates above Goodreads on the same book (NULL until worked out: 0.48 stands in). books.rating_rank: the score against its
    // own language's books, for the Rating sort's "compare within each language" (the setting
    // ratingSortAcrossLanguages); within one language the same order as the score. The table is
    // rebuilt for its CHECK (SQLite can't change one): its triggers and book_identifiers' rating
    // triggers are made again with the new set and types.
    sql: `
      DROP TRIGGER store_ratings_ins;
      DROP TRIGGER store_ratings_upd;
      DROP TRIGGER store_ratings_del;
      DROP TRIGGER book_identifiers_rating_ins;
      DROP TRIGGER book_identifiers_rating_upd;
      DROP TRIGGER book_identifiers_rating_del;

      CREATE TABLE store_ratings_43 (
        site        TEXT NOT NULL CHECK (site IN ('amazon_jp', 'bookwalker', 'bookmeter', 'natively',
                                                  'goodreads', 'amazon')),
        site_id     TEXT NOT NULL,
        avg         REAL,
        count       INTEGER,
        reviews     INTEGER,
        state       TEXT NOT NULL CHECK (state IN ('ok', 'none', 'gone', 'error')),
        checked_at  INTEGER NOT NULL,
        error       TEXT,
        fails       INTEGER NOT NULL DEFAULT 0,
        extra_json  TEXT,
        PRIMARY KEY (site, site_id)
      );
      INSERT INTO store_ratings_43 (site, site_id, avg, count, reviews, state, checked_at, error, fails)
        SELECT site, site_id, avg, count, reviews, state, checked_at, error, fails FROM store_ratings;
      DROP TABLE store_ratings;
      ALTER TABLE store_ratings_43 RENAME TO store_ratings;
      CREATE INDEX store_ratings_due ON store_ratings (site, checked_at);

      CREATE TABLE store_rating_groups (
        grp  TEXT PRIMARY KEY CHECK (grp IN ('ja', 'en')),
        m    REAL,
        c    REAL,
        mu   REAL,
        mad  REAL,
        shift REAL
      );
      INSERT INTO store_rating_groups (grp, m, c) VALUES ('ja', NULL, NULL);
      INSERT INTO store_rating_groups (grp, m, c)
        SELECT 'en', 4.1, c FROM store_rating_params WHERE id = 1;
      UPDATE store_rating_groups SET mu = (
        SELECT AVG(b.rating_score) FROM books b LEFT JOIN libraries l ON l.id = b.library_id
        WHERE b.rating_score IS NOT NULL AND NOT ${IS_EN_LANG("IFNULL(l.language, '')")}) WHERE grp = 'ja';
      UPDATE store_rating_groups SET mad = (
        SELECT AVG(ABS(b.rating_score - store_rating_groups.mu)) FROM books b
        LEFT JOIN libraries l ON l.id = b.library_id
        WHERE b.rating_score IS NOT NULL AND NOT ${IS_EN_LANG("IFNULL(l.language, '')")}) WHERE grp = 'ja';

      ALTER TABLE books ADD COLUMN rating_rank INTEGER;
      CREATE INDEX books_sort_rank_asc ON books (IFNULL(rating_rank, 9000000000000000), id);
      CREATE INDEX books_sort_rank_desc ON books (IFNULL(rating_rank, -9000000000000000), id);
      UPDATE books SET ${BOOK_RATING_SET_43}
        WHERE rating_count IS NOT NULL OR readers IS NOT NULL;

      CREATE TRIGGER store_ratings_ins AFTER INSERT ON store_ratings
        WHEN NEW.site IN ${RATED_TYPES_43} BEGIN
        UPDATE books SET ${BOOK_RATING_SET_43}
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = NEW.site AND value = NEW.site_id);
      END;
      CREATE TRIGGER store_ratings_upd AFTER UPDATE OF avg, count, state ON store_ratings
        WHEN NEW.site IN ${RATED_TYPES_43} BEGIN
        UPDATE books SET ${BOOK_RATING_SET_43}
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = NEW.site AND value = NEW.site_id);
      END;
      CREATE TRIGGER store_ratings_del AFTER DELETE ON store_ratings
        WHEN OLD.site IN ${RATED_TYPES_43} BEGIN
        UPDATE books SET ${BOOK_RATING_SET_43}
          WHERE id IN (SELECT book_id FROM book_identifiers
                       WHERE type = OLD.site AND value = OLD.site_id);
      END;
      CREATE TRIGGER book_identifiers_rating_ins AFTER INSERT ON book_identifiers
        WHEN NEW.type IN ${RATED_TYPES_43} BEGIN
        UPDATE books SET ${BOOK_RATING_SET_43} WHERE id = NEW.book_id;
      END;
      CREATE TRIGGER book_identifiers_rating_upd AFTER UPDATE ON book_identifiers
        WHEN NEW.type IN ${RATED_TYPES_43} OR OLD.type IN ${RATED_TYPES_43} BEGIN
        UPDATE books SET ${BOOK_RATING_SET_43} WHERE id = NEW.book_id;
      END;
      CREATE TRIGGER book_identifiers_rating_del AFTER DELETE ON book_identifiers
        WHEN OLD.type IN ${RATED_TYPES_43} BEGIN
        UPDATE books SET ${BOOK_RATING_SET_43} WHERE id = OLD.book_id;
      END;
    `,
  },
  {
    version: 44,
    name: 'Hardcover shelf sync',
    // The Hardcover shelf sync (2026-12-08, design goodreads-hardcover.md part C): the user's
    // Hardcover shelves read with their own read-only token (nothing is written to Hardcover).
    // hardcover_settings: one JSON value (on/off, libraries, switches, how often). hardcover_secrets:
    // the token, AES-256-GCM, its key in DB_DIR/hardcover-secrets.key (as the AI keys).
    // hardcover_state: the account's name and the last checks. hardcover_entries: one row per
    // Hardcover book on a shelf (list read/reading/wish/paused/dnf; reads_json each read-through
    // with its dates; ids_json the ASINs, ISBN-13s and Goodreads ids of every edition); `rank`
    // the user_books id (grows with when it was shelved). hardcover_links: the reader books an
    // entry matched (how: id, rules, user). hardcover_choices: the user's own Link / Not in my
    // library. hardcover_arrivals: wanted books whose arrival was told once.
    sql: `
      CREATE TABLE hardcover_settings (
        id    INTEGER PRIMARY KEY CHECK (id = 1),
        json  TEXT NOT NULL
      );
      CREATE TABLE hardcover_secrets (
        name        TEXT PRIMARY KEY,
        ciphertext  BLOB NOT NULL,
        nonce       BLOB NOT NULL,
        tag         BLOB NOT NULL,
        hint        TEXT,
        updated_at  INTEGER NOT NULL
      );
      CREATE TABLE hardcover_state (
        id           INTEGER PRIMARY KEY CHECK (id = 1),
        user_id      INTEGER,
        username     TEXT,
        quick_at     INTEGER,
        full_at      INTEGER,
        since        TEXT,
        result       TEXT,
        error        TEXT,
        error_at     INTEGER,
        refused_at   INTEGER
      );
      CREATE TABLE hardcover_entries (
        hc_book_id     INTEGER PRIMARY KEY,
        user_book_id   INTEGER NOT NULL,
        list           TEXT NOT NULL CHECK (list IN ('read', 'reading', 'wish', 'paused', 'dnf')),
        date           TEXT,
        reads_json     TEXT NOT NULL CHECK (json_valid(reads_json)),
        title          TEXT NOT NULL,
        authors        TEXT NOT NULL CHECK (json_valid(authors)),
        ids_json       TEXT NOT NULL CHECK (json_valid(ids_json)),
        slug           TEXT,
        updated_at     TEXT,
        rank           INTEGER NOT NULL,
        first_seen_at  INTEGER NOT NULL,
        seen_at        INTEGER NOT NULL
      );
      CREATE INDEX hardcover_entries_list ON hardcover_entries (list, rank);
      CREATE TABLE hardcover_links (
        hc_book_id  INTEGER NOT NULL,
        book_id     TEXT NOT NULL,
        how         TEXT NOT NULL CHECK (how IN ('id', 'rules', 'user')),
        PRIMARY KEY (hc_book_id, book_id)
      );
      CREATE INDEX hardcover_links_book ON hardcover_links (book_id);
      CREATE TABLE hardcover_choices (
        hc_book_id  INTEGER PRIMARY KEY,
        book_id     TEXT,
        decided_at  INTEGER NOT NULL
      );
      CREATE TABLE hardcover_arrivals (
        hc_book_id  INTEGER NOT NULL,
        book_id     TEXT NOT NULL,
        told_at     INTEGER NOT NULL,
        PRIMARY KEY (hc_book_id, book_id)
      );
    `,
  },
  {
    version: 45,
    name: 'editions in other languages and manga adaptations',
    // A book's editions in other languages and its manga adaptations (2026-12-08, design
    // ln-original-links.md): rebuilt from the keys after every index (src/editions/), so a book
    // that moves keeps its links, a replaced book's links go to its new copy and a removed book's
    // disappear. edition_members: the books of one volume across languages (grp = one member's
    // id), how each joined. edition_keys: an English book's RanobeDB book and Goodreads original
    // title. edition_manga: a novel series and a manga series adapting it. edition_requests:
    // RanobeDB answers asked through the cleanup's fetch queue. edition_goodreads: the original
    // title of each Goodreads page the store ratings read (they delete the page once read).
    // edition_state: the last build.
    sql: `
      CREATE TABLE edition_members (
        book_id  TEXT PRIMARY KEY,
        grp      TEXT NOT NULL,
        how      TEXT NOT NULL
      );
      CREATE INDEX edition_members_grp ON edition_members (grp);
      CREATE TABLE edition_keys (
        book_id         TEXT PRIMARY KEY,
        rdb_id          INTEGER,
        original_title  TEXT
      );
      CREATE TABLE edition_manga (
        novel_library_id  TEXT NOT NULL,
        novel_series_id   INTEGER NOT NULL,
        manga_library_id  TEXT NOT NULL,
        manga_series_id   INTEGER NOT NULL,
        how               TEXT NOT NULL,
        PRIMARY KEY (novel_library_id, novel_series_id, manga_library_id, manga_series_id)
      );
      CREATE INDEX edition_manga_manga ON edition_manga (manga_library_id, manga_series_id);
      CREATE TABLE edition_requests (
        site        TEXT NOT NULL,
        key         TEXT NOT NULL,
        request_id  INTEGER NOT NULL,
        asked_at    INTEGER NOT NULL,
        PRIMARY KEY (site, key)
      );
      CREATE TABLE edition_goodreads (
        goodreads_id    TEXT PRIMARY KEY,
        original_title  TEXT,
        read_at         INTEGER NOT NULL
      );
      CREATE TABLE edition_state (
        id        INTEGER PRIMARY KEY CHECK (id = 1),
        built_at  INTEGER,
        members   INTEGER,
        manga     INTEGER
      );
    `,
  },
  {
    version: 46,
    name: 'stored key checks',
    // Settings › Setup (2026-12-12, the user's "All recommended, in order": every stored key gets
    // a read-only Check). The last Check of each stored key that has no check record of its own
    // (Discord, Gmail, the Calibre password, the Audiobookshelf key, the Hardcover token), kept
    // with the key's own save time so a replaced key needs a new Check (src/readiness/).
    sql: `
      CREATE TABLE key_checks (
        name            TEXT PRIMARY KEY,
        key_updated_at  INTEGER NOT NULL,
        passed          INTEGER NOT NULL CHECK (passed IN (0, 1)),
        message         TEXT NOT NULL,
        checked_at      INTEGER NOT NULL
      );
    `,
  },
  {
    version: 47,
    name: "each book's own language (reading in several languages, step 7)",
    // Words or characters follow the book's own language, no longer its library's
    // (counts/book-languages.ts). char_counts.text_language: what the counted text proves ('ja',
    // 'en', '' nothing, null not read yet). books.language: the decided language. The books that
    // count in words now start with the language they were counted by, so none leaves words
    // before its own text has been read; a book tagged Japanese
    // is Japanese (66,493 of 67,000: in one go here, not a slice at a time while the
    // server answers); every other book gets its own with the next pass.
    sql: `
      ALTER TABLE char_counts ADD COLUMN text_language TEXT;
      ALTER TABLE books ADD COLUMN language TEXT;
      UPDATE books SET language = (
        SELECT lower(substr(l.language, 1, instr(replace(l.language, '_', '-') || '-', '-') - 1))
          FROM libraries l WHERE l.id = books.library_id)
       WHERE word_count IS NOT NULL;
      UPDATE books SET language = 'ja'
       WHERE word_count IS NULL AND json_valid(languages)
         AND json_extract(languages, '$[0]') = 'jpn';
    `,
  },
  {
    version: 48,
    name: 'book page facts',
    // The picture reader, package 1 (2026-12-23, design picture-reader.md): what each book's EPUB
    // holds as pages, learned by a pass of its own after each index (src/pages/). Never the
    // character counts: this table decides only which reader a book opens in. source_key is what
    // the index knew of the file when it was read (a book Calibre touched is looked at again),
    // bytes and mtime_ns the file itself (the same file keeps its facts without a read).
    // docs = spine documents; single_docs = those showing exactly one picture (or being one);
    // chars = the text of every document read; complete 0 = reading stopped once the text
    // passed the most the rule can allow.
    sql: `
      CREATE TABLE book_page_facts (
        book_id           TEXT PRIMARY KEY REFERENCES books(id),
        rule              INTEGER NOT NULL,
        source_key        TEXT NOT NULL,
        bytes             INTEGER,
        mtime_ns          TEXT,
        status            TEXT NOT NULL CHECK (status IN ('ok', 'error')),
        docs              INTEGER NOT NULL DEFAULT 0,
        single_docs       INTEGER NOT NULL DEFAULT 0,
        multi_docs        INTEGER NOT NULL DEFAULT 0,
        text_docs         INTEGER NOT NULL DEFAULT 0,
        mixed_docs        INTEGER NOT NULL DEFAULT 0,
        empty_docs        INTEGER NOT NULL DEFAULT 0,
        picture_pages     INTEGER NOT NULL DEFAULT 0,
        chars             INTEGER NOT NULL DEFAULT 0,
        pictures_in_file  INTEGER NOT NULL DEFAULT 0,
        direction         TEXT,
        complete          INTEGER NOT NULL DEFAULT 0 CHECK (complete IN (0, 1)),
        error             TEXT,
        read_at           INTEGER NOT NULL
      );
    `,
  },
  {
    version: 49,
    name: 'voices in other languages',
    // English text-to-speech (the user, 2026-12-24; design audiobook-languages.md 7b). Everything
    // there before is Japanese and stays as it was.
    // tts_models: the program that runs a model ('irodori', or 'audiocpp' for other languages),
    //   the languages it reads (JSON), and those it is the default for (JSON, was is_default).
    // tts_voices: the language spoken in the clip, and its words (the voices of other languages
    //   copy a clip only together with them). words_wanted 1: the PC writes them down when it is
    //   idle; words_error: why it couldn't (the user types them then).
    // tts_voice_choices, pronunciation_fixes: the choice and the fixes for every book are one per
    //   language (a book's own row: its language says nothing, the book does).
    // worker_status.voice_engines: the voice programs the PC has (JSON; NULL: before 1.8.0,
    //   Irodori only).
    sql: `
      ALTER TABLE tts_models ADD COLUMN engine TEXT NOT NULL DEFAULT 'irodori'
        CHECK (engine IN ('irodori', 'audiocpp'));
      ALTER TABLE tts_models ADD COLUMN languages TEXT NOT NULL DEFAULT '["ja"]'
        CHECK (json_valid(languages));
      ALTER TABLE tts_models ADD COLUMN default_for TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(default_for));
      UPDATE tts_models SET default_for = '["ja"]' WHERE is_default = 1;
      ALTER TABLE tts_models DROP COLUMN is_default;
      INSERT INTO tts_models (source, revision, label, note, supports_description, supports_clip, added_at, engine, languages, default_for) VALUES
        ('audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-Base-GGUF', '11e3c47bb075d56ca5ecce2a71efd10a912188a9', 'Qwen3 TTS 1.7B', 'Recommended. Made the fewest mistakes. Free to use for anything.', 0, 1, 0, 'audiocpp', '["en"]', '["en"]'),
        ('audio-cpp/audio.cpp-gguf/OmniVoice-GGUF', '11e3c47bb075d56ca5ecce2a71efd10a912188a9', 'OmniVoice', 'The fastest. Makes more mistakes, mostly in notes and indexes. Its licence allows personal use only.', 0, 1, 0, 'audiocpp', '["en"]', '[]'),
        ('audio-cpp/audio.cpp-gguf/Higgs-Audio-v3-TTS-4B-GGUF', '11e3c47bb075d56ca5ecce2a71efd10a912188a9', 'Higgs Audio v3', 'The slowest, and needs the most graphics memory. Its licence allows personal use only.', 0, 1, 0, 'audiocpp', '["en"]', '[]');

      ALTER TABLE tts_voices ADD COLUMN language TEXT NOT NULL DEFAULT 'ja';
      ALTER TABLE tts_voices ADD COLUMN words TEXT;
      ALTER TABLE tts_voices ADD COLUMN words_wanted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tts_voices ADD COLUMN words_error TEXT;

      ALTER TABLE tts_voice_choices ADD COLUMN language TEXT NOT NULL DEFAULT 'ja';
      DROP INDEX tts_voice_choices_global;
      CREATE UNIQUE INDEX tts_voice_choices_global
        ON tts_voice_choices (user_id, language) WHERE book_id IS NULL;

      ALTER TABLE pronunciation_fixes ADD COLUMN language TEXT NOT NULL DEFAULT 'ja';
      DROP INDEX pronunciation_fixes_global;
      CREATE UNIQUE INDEX pronunciation_fixes_global
        ON pronunciation_fixes (user_id, language, kind, match) WHERE book_id IS NULL;

      ALTER TABLE worker_status ADD COLUMN voice_engines TEXT;
    `,
  },
  {
    version: 50,
    name: 'which books the pages pass looks at',
    // Picture reader, the user's option C (2026-12-24): "Automatic" goes by the cleanup's labels,
    // so the server no longer looks at every book's pages. Its pass reads only
    //   - books added after `since_added_at`: the newest book there is when this step runs (a
    //     library that is already here is never gone through; a new install starts at 0 and
    //     looks at every book as it arrives),
    //   - and the books listed in page_look_wanted (`cli pages want`: picture books the cleanup
    //     has not labelled).
    sql: `
      CREATE TABLE page_look_state (
        id             INTEGER PRIMARY KEY CHECK (id = 1),
        since_added_at INTEGER NOT NULL
      );
      INSERT INTO page_look_state (id, since_added_at)
        SELECT 1, COALESCE(MAX(added_at), 0) FROM books;
      CREATE TABLE page_look_wanted (
        book_id  TEXT PRIMARY KEY,
        asked_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 51,
    name: 'voice models of any language',
    // Voices and models in Settings (the user, 2026-12-25; design audiobook-languages.md 7c).
    // tts_models: summary: a few words for its line in Settings; spec: how the PC's program runs a
    //   model it doesn't know itself (JSON: family, file, language); licence and size (bytes) as
    //   shown before adding; tested: the languages the PC has read with it (JSON).
    // The described English voices' model, and the other languages Qwen3 reads. Japanese is left
    //   out of an 'audiocpp' model's languages: Japanese books are read by Irodori only.
    // tts_model_tests: a model being added. The PC reads one sentence with it (job_id); it joins
    //   the list only when that worked. closed: the user has seen a failed one off.
    sql: `
      ALTER TABLE tts_models ADD COLUMN summary TEXT;
      ALTER TABLE tts_models ADD COLUMN spec TEXT CHECK (spec IS NULL OR json_valid(spec));
      ALTER TABLE tts_models ADD COLUMN licence TEXT;
      ALTER TABLE tts_models ADD COLUMN size INTEGER;
      ALTER TABLE tts_models ADD COLUMN tested TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tested));
      UPDATE tts_models SET tested = languages WHERE added_at = 0;
      UPDATE tts_models SET summary = 'Recommended', licence = 'MIT' WHERE source = 'Aratako/Irodori-TTS-v4.1-Small';
      UPDATE tts_models SET summary = 'Fastest', licence = 'MIT' WHERE source = 'Aratako/Irodori-TTS-v4.1-Small-MF';
      UPDATE tts_models SET summary = 'Older', licence = 'MIT' WHERE source = 'Aratako/Irodori-TTS-500M-v3';
      UPDATE tts_models SET summary = 'Very slow', licence = 'Gemma Terms of Use'
        WHERE source = 'Aratako/Irodori-TTS-v4-Large-Quantized/float8-weight-only';
      UPDATE tts_models SET summary = 'Recommended', licence = 'Apache-2.0', size = 2695186240,
          languages = '["en","zh","ko","de","fr","ru","pt","es","it"]'
        WHERE source = 'audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-Base-GGUF';
      UPDATE tts_models SET default_for = '["en","zh","ko","de","fr","ru","pt","es","it"]'
        WHERE source = 'audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-Base-GGUF' AND default_for = '["en"]';
      UPDATE tts_models SET summary = 'Fastest, more mistakes', licence = 'CC-BY-NC', size = 1350296096
        WHERE source = 'audio-cpp/audio.cpp-gguf/OmniVoice-GGUF';
      UPDATE tts_models SET summary = 'Slowest', size = 5095359136,
          licence = 'Boson Higgs TTS 3 Research and Non-Commercial License'
        WHERE source = 'audio-cpp/audio.cpp-gguf/Higgs-Audio-v3-TTS-4B-GGUF';
      INSERT INTO tts_models (source, revision, label, summary, note, supports_description, supports_clip, added_at, engine, languages, default_for, tested, licence, size) VALUES
        ('audio-cpp/audio.cpp-gguf/Qwen3-TTS-12Hz-1.7B-VoiceDesign-GGUF', '11e3c47bb075d56ca5ecce2a71efd10a912188a9', 'Qwen3 VoiceDesign', 'Only for describing a voice', 'Makes the sample of a described voice. Books are then read with that voice by the other models. Free to use for anything.', 1, 0, 0, 'audiocpp', '["en","zh","ko","de","fr","ru","pt","es","it"]', '[]', '["en"]', 'Apache-2.0', 2817000064);

      CREATE TABLE tts_model_tests (
        id          INTEGER PRIMARY KEY,
        source      TEXT NOT NULL,
        revision    TEXT NOT NULL,
        label       TEXT NOT NULL,
        engine      TEXT NOT NULL CHECK (engine IN ('irodori', 'audiocpp')),
        languages   TEXT NOT NULL CHECK (json_valid(languages)),
        language    TEXT NOT NULL,
        spec        TEXT CHECK (spec IS NULL OR json_valid(spec)),
        licence     TEXT,
        size        INTEGER,
        job_id      INTEGER,
        state       TEXT NOT NULL CHECK (state IN ('testing', 'failed', 'done')),
        error       TEXT,
        created_at  INTEGER NOT NULL,
        closed      INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    version: 52,
    name: 'a Calibre book of a library by its Calibre id',
    // The cleanup pages' covers (the redesign, 2026-12-27): GET /cleanup/covers looks up to 200
    // books up by (library, Calibre id). Without this index SQLite read every row of the library
    // through book_sources_present; with it, one index look-up per id.
    sql: `
      CREATE INDEX book_sources_calibre_id ON book_sources (library_id, calibre_id)
        WHERE kind = 'calibre';
    `,
  },
  {
    version: 53,
    name: 'whom a book is for',
    // The Library's Audience filter (2026-12-28, src/audience). book_audience: every light novel,
    // manga, BL and TL book. auto = worked out (1 male, 2 female, 3 both, 4 not known; NULL: the
    // book no longer has an audience), mine = yours (0 = the automatic answer, for this book
    // alone), value = the one shown. audience_facts: the few facts read out of the cleanup's
    // saved records and store pages, each read once.
    sql: `
      CREATE TABLE book_audience (
        book_id     TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        auto        INTEGER CHECK (auto IS NULL OR auto IN (1, 2, 3, 4)),
        mine        INTEGER CHECK (mine IS NULL OR mine IN (0, 1, 2, 3, 4)),
        mine_series INTEGER NOT NULL DEFAULT 0 CHECK (mine_series IN (0, 1)),
        mine_at     INTEGER,
        value       INTEGER GENERATED ALWAYS AS
                      (CASE WHEN auto IS NULL THEN NULL ELSE COALESCE(NULLIF(mine, 0), auto) END) VIRTUAL
      ) WITHOUT ROWID;
      CREATE INDEX book_audience_value ON book_audience (value);
      CREATE TABLE audience_facts (
        kind  TEXT NOT NULL,
        key   TEXT NOT NULL,
        stamp TEXT NOT NULL,
        data  TEXT NOT NULL CHECK (json_valid(data)),
        PRIMARY KEY (kind, key)
      ) WITHOUT ROWID;
      CREATE TABLE audience_state (
        id      INTEGER PRIMARY KEY CHECK (id = 1),
        rules   INTEGER NOT NULL,
        done_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 54,
    name: 'whom a book is for: answers where the rules have no clue',
    // src/audience/extra.ts (2026-12-28). source: 'list' = the checked list the server ships with,
    // 'lookup' = a new arrival's own lookup; value 1 male, 2 female; note: what a lookup was told.
    sql: `
      CREATE TABLE audience_extra (
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        source  TEXT NOT NULL CHECK (source IN ('list', 'lookup')),
        value   INTEGER NOT NULL CHECK (value IN (1, 2)),
        at      INTEGER NOT NULL,
        note    TEXT CHECK (note IS NULL OR json_valid(note)),
        PRIMARY KEY (book_id, source)
      ) WITHOUT ROWID;
    `,
  },
  {
    version: 55,
    name: 'whom new light novels are for: their lookups',
    // src/audience-lookup/ (2026-12-28). One row per new book the Audience rules have no clue for.
    // fresh_after: an answer in the fetch cache counts when it is newer; again: 1 = asked once more
    // after "not there"; booklive / value: M or F; run_id: the daily run that read it (cleanup.db).
    // audience_lookup_state.since: books that came before it was first switched on aren't new.
    sql: `
      CREATE TABLE audience_lookups (
        book_id     TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        state       TEXT NOT NULL CHECK (state IN ('search', 'ask', 'done')),
        fresh_after INTEGER NOT NULL,
        tries       INTEGER NOT NULL DEFAULT 0,
        next_at     INTEGER NOT NULL DEFAULT 0,
        again       INTEGER NOT NULL DEFAULT 0 CHECK (again IN (0, 1)),
        booklive    TEXT CHECK (booklive IN ('M', 'F')),
        answers     TEXT CHECK (answers IS NULL OR json_valid(answers)),
        value       TEXT CHECK (value IN ('M', 'F')),
        why         TEXT,
        run_id      INTEGER,
        saved_at    INTEGER,
        created_at  INTEGER NOT NULL,
        done_at     INTEGER
      ) WITHOUT ROWID;
      CREATE INDEX audience_lookups_state ON audience_lookups(state);
      CREATE INDEX audience_lookups_run ON audience_lookups(run_id);
      CREATE TABLE audience_lookup_state (
        id    INTEGER PRIMARY KEY CHECK (id = 1),
        since INTEGER NOT NULL
      );
    `,
  },
  {
    version: 56,
    name: 'the launcher on the PC',
    // src/audio/pc-launcher.ts (2026-12-30). One row: what the launcher that keeps the PC's worker
    // running last said, and a Restart from Settings it hasn't carried out yet.
    sql: `
      CREATE TABLE worker_launcher (
        id                INTEGER PRIMARY KEY CHECK (id = 1),
        last_seen_at      INTEGER NOT NULL,
        state             TEXT NOT NULL CHECK (state IN ('running', 'waiting', 'stopped')),
        error             TEXT,
        worker_started_at INTEGER,
        restart_asked_at  INTEGER
      );
    `,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export function getSchemaVersion(db: Database.Database): number {
  return db.pragma('user_version', { simple: true }) as number;
}

/** Applies pending migrations, each in its own transaction. Returns the resulting version. */
export function migrate(db: Database.Database): number {
  const current = getSchemaVersion(db);
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${current} is newer than this server supports (${LATEST_SCHEMA_VERSION}). ` +
        'Refusing to run an older server against a newer database.',
    );
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    db.transaction(() => {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
    })();
    console.log(`Database: applied migration ${migration.version} (${migration.name})`);
  }
  return getSchemaVersion(db);
}
