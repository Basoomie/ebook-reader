/**
 * Manga part A: what the cleanup knows about a book follows it to its new library. A moved book
 * gets a new Calibre id and UUID (calibredb add makes a new record), and almost every cleanup
 * table keys a book by (reader library, Calibre UUID). This module points the live state at the
 * new identity in one cleanup.db transaction, and back again on Undo.
 *
 * Re-keyed (state that steers later work, so it must stay true of the book):
 * - every proposal of the book except the removal/move records themselves (field 'book'):
 *   open and review items point at the right book, and the never-again rules (a field written,
 *   kept or undone is never proposed again) still see what was done;
 * - applied_values (which value the cleanup wrote), user_fields (your fields stay yours),
 *   calibre_marks, evidence_records, stage4_books, stage4_series_order, calibre_title_fits,
 *   calibre_seen_changes, the More Bookmeter pass's rows, the More direct links pass's picks and spot check;
 *   The stage-4 record also takes the new library's analysis id (a new-arrivals run's id stays):
 *   under the old library's id no re-decide of the new library reached the book;
 * - the AI layer's items, requests, values and designs of the Calibre stages (item key
 *   "<library>:<uuid>"), so no answer is asked or paid for again and your values still win.
 *
 * Copied (kept for both libraries): series_pair_decisions of the book's series names.
 *
 * Kept as history under the old identity (found through calibre_moves): batches, batch_items,
 * field_undo, undo_records, the move/removal proposals, file_facts / text_facts / content_pairs /
 * pair_decisions (caches and stage 3's history: duplicates across libraries are part B),
 * calibre_arrival_* (the arrivals' own records) and audio_ebook_* (manga never pair).
 */
import type Database from 'better-sqlite3';
import { currentAnalysisId } from '../stages';

export interface BookIdentity {
  libraryId: string;
  calibreId: number;
  uuid: string;
}

/** The AI layer's stages whose item key is "<reader library>:<Calibre UUID>". */
export const CALIBRE_AI_STAGES = [
  'calibre4',
  'calibre5',
  'calibre5tags',
  'calibre5look',
  'bookmeter-near',
  'bookmeter-near2',
];

/** Tables keyed by (library_id, calibre_uuid) with a calibre_id column too. */
const WITH_ID = [
  'stage4_books',
  'stage4_series_order',
  'calibre_title_fits',
  'calibre_seen_changes',
  'bookmeter_more_books',
  // More direct links (stage4/link-discovery.ts, cleanup.db v33): the picks per book and site.
  'link_discovery_picks',
  // Bookmeter links (stage4/bookmeter-listing.ts, cleanup.db v35): one row per saved id.
  'bookmeter_listing_books',
  // Book covers (edits/cover-archive.ts, cleanup.db v37): the pictures kept and still wanted.
  'cover_archive',
  'cover_archive_wanted',
  // Converted books' placeholders (placeholders/pass.ts, cleanup.db 63): one row per book.
  'calibre_placeholder_books',
];
/** Tables keyed by (library_id, calibre_uuid) without a calibre_id. */
const WITHOUT_ID = [
  'applied_values',
  'user_fields',
  'calibre_marks',
  'evidence_records',
  'bookmeter_more_waiters',
  'bookmeter_more_spot',
  // More Bookmeter matches' daily pass (cleanup.db 80): the books it has yet to look at.
  'bookmeter_more_queue',
  'link_discovery_spot',
  'bookmeter_listing_waiters',
  'bookmeter_listing_spot',
  // Bookmeter links' daily pass (cleanup.db 81): the books it looks at and has looked at.
  'bookmeter_listing_queue',
  // Stage 4's books to look up again (cleanup.db 63).
  'stage4_relook',
];

/**
 * Points the book's cleanup state at its new identity. Returns the rows changed per table.
 * Runs inside the caller's transaction when there is one (better-sqlite3 nests savepoints).
 */
export function rekeyCleanupState(
  db: Database.Database,
  from: BookIdentity,
  to: BookIdentity,
  seriesNames: string[] = [],
): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (name: string, n: number) => {
    if (n > 0) counts[name] = (counts[name] ?? 0) + n;
  };
  db.transaction(() => {
    add(
      'proposed_changes',
      db
        .prepare(
          `UPDATE proposed_changes SET library_id = ?, calibre_uuid = ?, calibre_id = ?
           WHERE library_id = ? AND calibre_uuid = ? AND field <> 'book'`,
        )
        .run(to.libraryId, to.uuid, to.calibreId, from.libraryId, from.uuid).changes,
    );
    for (const table of WITH_ID)
      add(
        table,
        db
          .prepare(
            `UPDATE ${table} SET library_id = ?, calibre_uuid = ?, calibre_id = ?
             WHERE library_id = ? AND calibre_uuid = ?`,
          )
          .run(to.libraryId, to.uuid, to.calibreId, from.libraryId, from.uuid).changes,
      );
    const analysis = currentAnalysisId(db, to.libraryId, 4);
    if (analysis)
      db.prepare(
        `UPDATE stage4_books SET analysis_id = ?
         WHERE library_id = ? AND calibre_uuid = ? AND analysis_id NOT LIKE 'arrivals:%'`,
      ).run(analysis, to.libraryId, to.uuid);
    for (const table of WITHOUT_ID)
      add(
        table,
        db
          .prepare(
            `UPDATE ${table} SET library_id = ?, calibre_uuid = ?
             WHERE library_id = ? AND calibre_uuid = ?`,
          )
          .run(to.libraryId, to.uuid, from.libraryId, from.uuid).changes,
      );
    // More Bookmeter matches' daily pass keeps its rows under <library>#new (one pipeline P2):
    // a listed match follows its book (OR REPLACE: the new library's pass may know the book).
    for (const [table, withId] of [
      ['bookmeter_more_books', true],
      ['bookmeter_more_waiters', false],
    ] as const)
      add(
        `${table}#new`,
        db
          .prepare(
            `UPDATE OR REPLACE ${table} SET library_id = ?, calibre_uuid = ?${withId ? ', calibre_id = ?' : ''}
             WHERE library_id = ? AND calibre_uuid = ?`,
          )
          .run(
            ...[`${to.libraryId}#new`, to.uuid, ...(withId ? [to.calibreId] : [])],
            `${from.libraryId}#new`,
            from.uuid,
          ).changes,
      );
    const oldKey = `${from.libraryId}:${from.uuid}`;
    const newKey = `${to.libraryId}:${to.uuid}`;
    const stages = CALIBRE_AI_STAGES.map(() => '?').join(',');
    for (const table of ['ai_items', 'ai_requests', 'ai_values', 'ai_item_designs'])
      add(
        table,
        db
          .prepare(`UPDATE ${table} SET item_key = ? WHERE stage IN (${stages}) AND item_key = ?`)
          .run(newKey, ...CALIBRE_AI_STAGES, oldKey).changes,
      );
    const names = [...new Set(seriesNames.filter((n) => n.trim() !== ''))];
    if (names.length > 0) {
      const inList = names.map(() => '?').join(',');
      add(
        'series_pair_decisions',
        db
          .prepare(
            `INSERT OR IGNORE INTO series_pair_decisions
               (library_id, name_a, name_b, decision, decided_at, decided_by, note, kept)
             SELECT ?, name_a, name_b, decision, decided_at, decided_by, note, kept
             FROM series_pair_decisions
             WHERE library_id = ? AND (name_a IN (${inList}) OR name_b IN (${inList}))`,
          )
          .run(to.libraryId, from.libraryId, ...names, ...names).changes,
      );
    }
  })();
  return counts;
}

/**
 * Move books by language (move-by-language.md, B5): what follows a book moved to the library of
 * its language. Only the state that is the book's own whatever the language's rules: the values
 * the cleanup wrote (applied_values: the English stages read them as written in another library,
 * stage2.ts hereOnly; English stage 5 respells the Japanese labels it added), your fields
 * (user_fields: still yours there) and the cover archive. The Japanese stages' own state
 * (stage 4's books and series order, their AI answers, the passes' rows) stays under the old
 * identity as history: the English stages decide the book afresh, as one added by hand. The
 * Japanese stages' open proposals of the book (nobody decided them, in no batch) are withdrawn:
 * the book is gone from that library. Returns the rows changed per table.
 */
const LANG_WITH_ID = ['cover_archive', 'cover_archive_wanted'];
const LANG_WITHOUT_ID = ['applied_values', 'user_fields'];

export function rekeyLanguageMove(
  db: Database.Database,
  from: BookIdentity,
  to: BookIdentity,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (name: string, n: number) => {
    if (n > 0) counts[name] = (counts[name] ?? 0) + n;
  };
  db.transaction(() => {
    add(
      'withdrawn',
      db
        .prepare(
          `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
           WHERE library_id = ? AND calibre_uuid = ? AND field <> 'book' AND state = 'proposed'
             AND decided_by IS NULL
             AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)`,
        )
        .run(from.libraryId, from.uuid).changes,
    );
    for (const table of LANG_WITH_ID)
      add(
        table,
        db
          .prepare(
            `UPDATE ${table} SET library_id = ?, calibre_uuid = ?, calibre_id = ?
             WHERE library_id = ? AND calibre_uuid = ?`,
          )
          .run(to.libraryId, to.uuid, to.calibreId, from.libraryId, from.uuid).changes,
      );
    for (const table of LANG_WITHOUT_ID)
      add(
        table,
        db
          .prepare(
            `UPDATE ${table} SET library_id = ?, calibre_uuid = ?
             WHERE library_id = ? AND calibre_uuid = ?`,
          )
          .run(to.libraryId, to.uuid, from.libraryId, from.uuid).changes,
      );
  })();
  return counts;
}

/**
 * Undo of a language move: the book's own state goes back with it, and what the target's stages
 * proposed for it there and nobody decided is withdrawn (the proposals withdrawn at the move are
 * not made again: the source's stages decide the book again as they find it).
 */
export function rekeyLanguageMoveBack(
  db: Database.Database,
  movedTo: BookIdentity,
  back: BookIdentity,
): Record<string, number> {
  const counts: Record<string, number> = {};
  db.transaction(() => {
    // What the other library's stages proposed for the book there and nobody decided goes.
    const withdrawn = db
      .prepare(
        `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field <> 'book' AND state = 'proposed'
           AND decided_by IS NULL
           AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)`,
      )
      .run(movedTo.libraryId, movedTo.uuid).changes;
    if (withdrawn) counts.withdrawn = withdrawn;
    for (const table of LANG_WITH_ID) {
      const n = db
        .prepare(
          `UPDATE ${table} SET library_id = ?, calibre_uuid = ?, calibre_id = ?
           WHERE library_id = ? AND calibre_uuid = ?`,
        )
        .run(back.libraryId, back.uuid, back.calibreId, movedTo.libraryId, movedTo.uuid).changes;
      if (n) counts[table] = n;
    }
    for (const table of LANG_WITHOUT_ID) {
      const n = db
        .prepare(
          `UPDATE ${table} SET library_id = ?, calibre_uuid = ?
           WHERE library_id = ? AND calibre_uuid = ?`,
        )
        .run(back.libraryId, back.uuid, movedTo.libraryId, movedTo.uuid).changes;
      if (n) counts[table] = n;
    }
  })();
  return counts;
}

/** The newest move of a book by its identity before the move (null when it never moved). */
export function movedFrom(
  db: Database.Database,
  libraryId: string,
  uuid: string,
): { toLibraryId: string; toCalibreId: number; toUuid: string; movedAt: number } | null {
  const r = db
    .prepare(
      `SELECT to_library_id, to_calibre_id, to_uuid, moved_at FROM calibre_moves
       WHERE from_library_id = ? AND from_uuid = ? AND state = 'moved'
       ORDER BY moved_at DESC LIMIT 1`,
    )
    .get(libraryId, uuid) as
    | { to_library_id: string; to_calibre_id: number; to_uuid: string; moved_at: number }
    | undefined;
  return r
    ? {
        toLibraryId: r.to_library_id,
        toCalibreId: r.to_calibre_id,
        toUuid: r.to_uuid,
        movedAt: r.moved_at,
      }
    : null;
}

/**
 * Every identity a book had before it came to (libraryId, uuid) by moves (newest first): the
 * book page's history looks these up too.
 */
export function earlierIdentities(
  db: Database.Database,
  libraryId: string,
  uuid: string,
): BookIdentity[] {
  const out: BookIdentity[] = [];
  const seen = new Set<string>([`${libraryId}:${uuid}`]);
  let cur = { libraryId, uuid };
  for (let i = 0; i < 20; i++) {
    const r = db
      .prepare(
        `SELECT from_library_id, from_calibre_id, from_uuid FROM calibre_moves
         WHERE to_library_id = ? AND to_uuid = ? AND state = 'moved'
         ORDER BY moved_at DESC LIMIT 1`,
      )
      .get(cur.libraryId, cur.uuid) as
      | { from_library_id: string; from_calibre_id: number; from_uuid: string }
      | undefined;
    if (!r) break;
    const key = `${r.from_library_id}:${r.from_uuid}`;
    if (seen.has(key)) break;
    seen.add(key);
    out.push({ libraryId: r.from_library_id, calibreId: r.from_calibre_id, uuid: r.from_uuid });
    cur = { libraryId: r.from_library_id, uuid: r.from_uuid };
  }
  return out;
}
