/**
 * English books part I: the books of a library that an arrivals run hasn't finished with, which
 * the library-wide English stages 4 and 5 leave alone (the user's answer "Inside the run",
 * 2026-12-07: the run decides stages 4 and 5 for its own books after its stage-2 write is
 * indexed; Preview shows them, On writes them; the library-wide stages leave a book alone until
 * an On run is done with it).
 *
 * A book is the run's while it is a new book (added by a run, added by hand, converted, or moved
 * here by language) and:
 *   - no run has taken it in yet (a book added by hand waits for its settle time), or
 *   - its run hasn't finished, or
 *   - its run was a Preview (its proposals are only shown; the first On run takes it in again).
 * A finished On run (done, stopped or failed) is done with its books: from then on the library's
 * stages decide them like every other book. A book the snapshot has but the arrivals never
 * recorded (added by hand since their last look) is the next run's.
 *
 * Nothing is held while the library's new arrivals are Off (no run would ever take the books in)
 * or when the arrivals never recorded the library.
 */
import type Database from 'better-sqlite3';

export function arrivalsHeldBooks(
  db: Database.Database,
  libraryId: string,
  snapshotUuids: Iterable<string>,
): Set<string> {
  const held = new Set<string>();
  const mode = db
    .prepare('SELECT mode FROM calibre_arrivals_state WHERE library_id = ?')
    .get(libraryId) as { mode: string } | undefined;
  if (!mode || mode.mode === 'off') return held;
  const done = new Map<string, boolean>();
  for (const r of db
    .prepare(
      `SELECT k.calibre_uuid AS u,
              (k.origin IN ('baseline', 'move', 'undo')
                OR (k.run_id IS NOT NULL AND r.finished_at IS NOT NULL AND r.mode = 'on')) AS done
         FROM calibre_known_books k LEFT JOIN calibre_arrival_runs r ON r.id = k.run_id
        WHERE k.library_id = ? AND k.gone_at IS NULL`,
    )
    .all(libraryId) as { u: string; done: number }[])
    done.set(r.u, done.get(r.u) === true || r.done === 1);
  if (!done.size) return held;
  for (const u of snapshotUuids) if (done.get(u) !== true) held.add(u);
  return held;
}

/**
 * The SQL test of a proposal of an On run that didn't fail (`proposed_changes.analysis_id`): a
 * change such a run still holds open is written by a later On run once its field resumes, so the
 * library's stages never propose the same field beside it. A Preview run's proposals are only
 * shown, and a failed run's are never written: neither holds a field.
 */
export const ON_RUN_ANALYSIS = `analysis_id IN (SELECT 'arrivals:' || id FROM calibre_arrival_runs WHERE mode = 'on' AND state <> 'failed')`;
