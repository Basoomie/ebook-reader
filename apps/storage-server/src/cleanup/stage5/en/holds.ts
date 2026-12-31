/**
 * Terms of a book that wait in Review, or that a review turned down (cleanup.db 92 review_holds).
 * A waiting term keeps the book's change in Review each time it is decided again; one turned down
 * is never proposed for the book again. The book is known by its uuid, or by its file when the
 * same file is added a second time.
 */
import type Database from 'better-sqlite3';
import { EN_LABEL_LIST } from './labels';

export interface ReviewHolds {
  held: Set<string>;
  no: Set<string>;
}

export function reviewHolds(db: Database.Database, libraryId: string, uuid: string): ReviewHolds {
  const out: ReviewHolds = { held: new Set(), no: new Set() };
  const own = db
    .prepare('SELECT term, state FROM review_holds WHERE library_id = ? AND calibre_uuid = ?')
    .all(libraryId, uuid) as { term: string; state: 'held' | 'no' }[];
  const rows = own.length
    ? own
    : (db
        .prepare(
          `SELECT h.term, h.state FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_book
           JOIN review_holds h ON h.file_sha = f.sha256
           WHERE f.calibre_uuid = ? AND f.outcome IN ('added', 'better') AND f.sha256 IS NOT NULL`,
        )
        .all(uuid) as { term: string; state: 'held' | 'no' }[]);
  for (const r of rows) out[r.state].add(r.term);
  return out;
}

/**
 * Takes the terms a review turned down out of the changes still waiting for the same books. An
 * arrivals run's change held by a pause was worked out before the answer and is written as it is
 * stored; the libraries' own step works its changes out anew. A label it only renamed comes off.
 */
export function dropRefused(db: Database.Database, libraryId: string, now = Date.now()): number {
  if (!db.prepare(`SELECT 1 FROM review_holds WHERE state = 'no' LIMIT 1`).get()) return 0;
  const open = db
    .prepare(
      `SELECT id, calibre_uuid AS uuid, new_json AS json FROM proposed_changes
       WHERE stage = 5 AND library_id = ? AND field = 'tags' AND state = 'proposed'
         AND decided_by IS NULL
         AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)`,
    )
    .all(libraryId) as { id: number; uuid: string; json: string }[];
  const put = db.prepare('UPDATE proposed_changes SET new_json = ?, updated_at = ? WHERE id = ?');
  const del = db.prepare('DELETE FROM proposed_changes WHERE id = ?');
  let n = 0;
  for (const r of open) {
    const { no } = reviewHolds(db, libraryId, r.uuid);
    if (!no.size) continue;
    const labels = new Set([...no].map((id) => EN_LABEL_LIST.label(id)?.toLowerCase()));
    const change = JSON.parse(r.json) as { add?: string[]; remove?: string[] };
    const add = (change.add ?? []).filter((l) => !labels.has(l.toLowerCase()));
    if (add.length === (change.add ?? []).length) continue;
    if (add.length || change.remove?.length) put.run(JSON.stringify({ ...change, add }), now, r.id);
    else del.run(r.id);
    n++;
  }
  return n;
}

/** A review's answer to a held change: allowed terms wait no more, refused ones never come back. */
export function settleReviewHolds(
  db: Database.Database,
  changeId: number,
  decision: 'apply' | 'keep',
  now = Date.now(),
): void {
  const r = db
    .prepare('SELECT library_id, calibre_uuid, evidence_json FROM proposed_changes WHERE id = ?')
    .get(changeId) as
    | { library_id: string; calibre_uuid: string; evidence_json: string }
    | undefined;
  if (!r) return;
  const ev = JSON.parse(r.evidence_json) as { held?: string[]; labeledWrong?: string[] };
  const terms = ev.held ?? ev.labeledWrong ?? [];
  const put = db.prepare(
    `INSERT INTO review_holds (library_id, calibre_uuid, term, file_sha, state, at)
     VALUES (?, ?, ?, (SELECT sha256 FROM calibre_arrival_files INDEXED BY calibre_arrival_files_book
                       WHERE calibre_uuid = ? AND outcome IN ('added', 'better')
                         AND sha256 IS NOT NULL ORDER BY id DESC LIMIT 1), ?, ?)
     ON CONFLICT(library_id, calibre_uuid, term) DO UPDATE SET state = excluded.state, at = excluded.at`,
  );
  // Allowed: the file's other rows go too, else a second copy would wait for the same answer.
  const off = db.prepare(
    `DELETE FROM review_holds WHERE term = @term AND (
       (library_id = @lib AND calibre_uuid = @uuid)
       OR file_sha IN (SELECT file_sha FROM review_holds
                       WHERE library_id = @lib AND calibre_uuid = @uuid AND file_sha IS NOT NULL))`,
  );
  for (const term of terms)
    if (decision === 'keep') put.run(r.library_id, r.calibre_uuid, term, r.calibre_uuid, 'no', now);
    else off.run({ term, lib: r.library_id, uuid: r.calibre_uuid });
  if (decision === 'keep') dropRefused(db, r.library_id, now);
}
