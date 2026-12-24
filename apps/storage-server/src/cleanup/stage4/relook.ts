/**
 * Stage 4's books to look up again from the start (cleanup.db 63 `stage4_relook`): a pass that
 * finds stage 4 looked a book up under wrong facts puts it here (placeholders/pass.ts: the
 * converted books searched under calibre's placeholder title "in"; analysis.ts
 * convertedLookupsStep: the imports a run searched under it, 2026-12-24).
 *
 * - From the moment a book is listed until it is looked up again, stage 4 proposes nothing for it
 *   and withdraws its own open proposals (they were made from those lookups).
 * - It is looked up again once the pass that asked is done with it (its own proposals for the
 *   book written, refused or undone) and the reader's metadata.db snapshot holds what that pass
 *   wrote (Calibre's last_modified at least the writes'), so the searches use the book's own
 *   values. A book waiting is checked again after RELOOK_RECHECK_MS.
 */
import type Database from 'better-sqlite3';
import { parseCalibreDate } from '../../calibre/ingest';

/** Books handled in one step (each reads its EPUB again). */
export const RELOOK_CHUNK = 25;
/** A waiting book is looked at again after this long. */
export const RELOOK_RECHECK_MS = 60_000;
/** The analysis whose proposals a 'placeholder' relook waits for (placeholders/pass.ts). */
const PLACEHOLDER_ANALYSIS = 'placeholders';

export interface RelookRow {
  calibre_uuid: string;
  reason: string;
}

/** The relook of a book whose stored lookups were made under the converter's title. */
export const CONVERTED_LOOKUPS_REASON = 'converted-lookups';

/**
 * A library's converted books looked up again because of the converter's title. Stage 5 goes on
 * deciding them as the pictures a run converted (the catalogs alone), never asking the models.
 */
export function convertedRelooked(db: Database.Database, libraryId: string): Set<string> {
  return new Set(
    db
      .prepare('SELECT calibre_uuid FROM stage4_relook WHERE library_id = ? AND reason = ?')
      .pluck()
      .all(libraryId, CONVERTED_LOOKUPS_REASON) as string[],
  );
}

/** Lists a book to be looked up again from the start (again, when it was before). */
export function askRelook(
  db: Database.Database,
  libraryId: string,
  uuid: string,
  reason: string,
  now = Date.now(),
): void {
  db.prepare(
    `INSERT INTO stage4_relook (library_id, calibre_uuid, reason, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (library_id, calibre_uuid) DO UPDATE SET reason = excluded.reason,
       created_at = excluded.created_at, checked_at = NULL, done_at = NULL, outcome = NULL`,
  ).run(libraryId, uuid, reason, now);
}

/** Whether the book waits for (or is in) a look again: stage 4 proposes nothing for it. */
export function relookOpen(db: Database.Database, libraryId: string, uuid: string): boolean {
  try {
    return (
      db
        .prepare(
          'SELECT 1 FROM stage4_relook WHERE library_id = ? AND calibre_uuid = ? AND done_at IS NULL',
        )
        .get(libraryId, uuid) !== undefined
    );
  } catch {
    return false; // a database before cleanup.db 63 (tools on old copies)
  }
}

/** The listed books due a look now (new ones, and waiting ones not checked for a while). */
export function relookDue(
  db: Database.Database,
  libraryId: string,
  now = Date.now(),
  limit = RELOOK_CHUNK,
): RelookRow[] {
  try {
    return db
      .prepare(
        `SELECT calibre_uuid, reason FROM stage4_relook INDEXED BY stage4_relook_open
         WHERE library_id = ? AND done_at IS NULL AND (checked_at IS NULL OR checked_at < ?)
         ORDER BY created_at LIMIT ?`,
      )
      .all(libraryId, now - RELOOK_RECHECK_MS, limit) as RelookRow[];
  } catch {
    return [];
  }
}

/**
 * Whether the pass that listed the book is done with it, and the latest Calibre last_modified its
 * writes left (null when it wrote nothing).
 */
export function relookWaitsFor(
  db: Database.Database,
  libraryId: string,
  uuid: string,
  reason: string,
): { done: boolean; after: string | null } {
  if (reason !== 'placeholder') return { done: true, after: null };
  const open = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND analysis_id = '${PLACEHOLDER_ANALYSIS}'
           AND state IN ('proposed', 'queued', 'verified')`,
      )
      .get(libraryId, uuid) as { n: number }
  ).n;
  if (open > 0) return { done: false, after: null };
  const rows = db
    .prepare(
      `SELECT a.last_modified_after AS m FROM proposed_changes AS c INDEXED BY proposed_changes_book
         JOIN applied_values a ON a.change_id = c.id
       WHERE c.library_id = ? AND c.calibre_uuid = ? AND c.analysis_id = '${PLACEHOLDER_ANALYSIS}'
         AND c.state = 'applied'`,
    )
    .all(libraryId, uuid) as { m: string | null }[];
  let after: string | null = null;
  let at = -Infinity;
  for (const r of rows) {
    const t = parseCalibreDate(r.m);
    if (t !== null && t > at) {
      at = t;
      after = r.m;
    }
  }
  return { done: true, after };
}

/** Whether the snapshot's last_modified is at least `after` (to the whole second). */
export function heldBySnapshot(snapshot: string | null, after: string | null): boolean {
  if (after === null) return true;
  const a = parseCalibreDate(after);
  const s = parseCalibreDate(snapshot);
  if (a === null) return true;
  return s !== null && Math.floor(s / 1000) >= Math.floor(a / 1000);
}

/**
 * Stage 4's own open proposals of the book, its library analysis' and the new-arrivals runs'
 * (both made from its lookups); never another pass's, never one a batch holds. The pass that
 * lists a book calls it at once (stage 4 reaches the list only between its runs).
 */
export function withdrawOwnOpen(
  db: Database.Database,
  libraryId: string,
  uuid: string,
  analysisId: string,
): number {
  return db
    .prepare(
      `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE stage = 4 AND library_id = ? AND calibre_uuid = ? AND state = 'proposed'
         AND batch_id IS NULL
         AND (analysis_id = ? OR analysis_id IS NULL OR analysis_id NOT LIKE '%:%'
           OR analysis_id LIKE 'arrivals:%')
         AND NOT EXISTS (SELECT 1 FROM batch_items i WHERE i.change_id = proposed_changes.id)`,
    )
    .run(libraryId, uuid, analysisId).changes;
}

export function markRelook(
  db: Database.Database,
  libraryId: string,
  uuid: string,
  outcome: 'waiting' | 'reopened' | 'gone' | 'unreadable',
  now = Date.now(),
): void {
  db.prepare(
    `UPDATE stage4_relook SET checked_at = ?, outcome = ?, done_at = ?
     WHERE library_id = ? AND calibre_uuid = ?`,
  ).run(now, outcome, outcome === 'waiting' ? null : now, libraryId, uuid);
}
