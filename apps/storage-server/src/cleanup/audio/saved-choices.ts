/**
 * What was decided by hand about one recording, kept in cleanup.db (`audio_saved_choices`,
 * migration 90) under a file of it, never in the code (the user, 2026-12-29: "There should not be
 * any rules that call out specific books"):
 *
 *   a field (title, authors, narrators, series, multi_narr)   stage 5 gives it to the recording as
 *            the user's own value wherever it has none. The value itself lives in `ai_values` under
 *            the recording's key, and that key changes when its copies are grouped anew; the file
 *            doesn't.
 *   `record`   the store record stage 4 takes as decided, whatever its checks say.
 *
 * The files are relative to the library's torrents folder. A book "kept as built" is a choice of
 * its own (`audio_library_choices`, field `book`).
 */
import type Database from 'better-sqlite3';
import type { StoreSource } from './online-pages';

export const RECORD_CHOICE = 'record';

export interface SavedValue {
  torrent: string;
  field: string;
  value: unknown;
}

export interface SavedRecord {
  source: StoreSource;
  id: string;
  /** Why, in the words shown with the recording. */
  reason?: string;
}

const rows = (db: Database.Database, library: string, record: boolean): SavedValue[] =>
  (
    db
      .prepare(
        `SELECT torrent, field, value_json FROM audio_saved_choices
         WHERE library = ? AND field ${record ? '=' : '<>'} '${RECORD_CHOICE}' ORDER BY torrent, field`,
      )
      .all(library) as { torrent: string; field: string; value_json: string }[]
  ).map((r) => ({
    torrent: r.torrent,
    field: r.field,
    value: JSON.parse(r.value_json) as unknown,
  }));

export const savedValues = (db: Database.Database, library: string): SavedValue[] =>
  rows(db, library, false);

/** Torrent file -> the store record chosen for its recording. */
export const savedRecords = (db: Database.Database, library: string): Map<string, SavedRecord> =>
  new Map(rows(db, library, true).map((r) => [r.torrent, r.value as SavedRecord]));

export function saveChoice(
  db: Database.Database,
  library: string,
  torrent: string,
  field: string,
  value: unknown,
  now = Date.now(),
): void {
  db.prepare(
    `INSERT INTO audio_saved_choices (library, torrent, field, value_json, saved_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (library, torrent, field) DO UPDATE
       SET value_json = excluded.value_json, saved_at = excluded.saved_at`,
  ).run(library, torrent, field, JSON.stringify(value), now);
}
