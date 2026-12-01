/**
 * Manga part C (apply sidecar 1.9.1): a converted book's EPUB gets Calibre's own metadata.
 *
 * Calibre's converter writes the converted file's name ("in") into the EPUB it makes, and the
 * reader shows an EPUB's own title while reading (the tab title Yomitan copies into Anki). Once a
 * converted book is in Calibre, the sidecar runs `calibredb embed_metadata --only-formats EPUB`
 * for it: Calibre writes the title, authors, series and language it holds into the EPUB, the
 * kept original untouched (proved on calibre 9.18 through the content server, 2026-12-01).
 *
 * The state is the unit's identification record: `$.embedded` (1 done, 'gone' when the Calibre
 * id no longer holds that book, 'failed' after EMBED_TRIES failures; `$.embedTries` counts).
 */
import type Database from 'better-sqlite3';

/** Books handed out per job (one library's). */
export const EMBED_PER_JOB = 50;
/** Failures before a book is given up (listed as failed; asked again by nobody). */
export const EMBED_TRIES = 3;

export interface EmbedJob {
  calibreLibrary: string | null;
  books: { unitId: number; calibreId: number; uuid: string }[];
}

export interface EmbedResult {
  unitId: number;
  outcome: 'embedded' | 'gone' | 'failed';
  detail: string | null;
}

/** The converted books in Calibre whose EPUB has not had Calibre's metadata written into it. */
export function embedClaim(
  db: Database.Database,
  calibreLibraryOf: (readerLibraryId: string) => string | null,
  defaultLibrary: string | null,
): EmbedJob | null {
  const rows = db
    .prepare(
      `SELECT u.id AS unit, i.calibre_id AS id, i.calibre_uuid AS uuid, b.library_id AS lib
         FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
         JOIN calibre_arrival_units u ON u.id = f.unit_id
         JOIN calibre_arrival_batch_items i ON i.file_id = f.id
         JOIN calibre_arrival_batches b ON b.id = i.batch_id
       WHERE f.unit_id IS NOT NULL AND i.state = 'added' AND b.kind = 'add'
         AND i.calibre_id IS NOT NULL AND i.calibre_uuid IS NOT NULL
         AND json_extract(u.identify_json, '$.embedded') IS NULL
       ORDER BY b.library_id, i.id`,
    )
    .all() as { unit: number; id: number; uuid: string; lib: string }[];
  if (!rows.length) return null;
  const lib = rows[0].lib;
  return {
    calibreLibrary: calibreLibraryOf(lib) ?? defaultLibrary,
    books: rows
      .filter((r) => r.lib === lib)
      .slice(0, EMBED_PER_JOB)
      .map((r) => ({ unitId: r.unit, calibreId: r.id, uuid: r.uuid })),
  };
}

/** The sidecar's results: each book embedded, gone, or failed (given up after EMBED_TRIES). */
export function embedDone(db: Database.Database, results: EmbedResult[]): void {
  const get = db.prepare('SELECT identify_json FROM calibre_arrival_units WHERE id = ?');
  const set = db.prepare(
    'UPDATE calibre_arrival_units SET identify_json = ?, updated_at = ? WHERE id = ?',
  );
  const now = Date.now();
  db.transaction(() => {
    for (const r of results) {
      const row = get.get(r.unitId) as { identify_json: string | null } | undefined;
      if (!row) continue;
      const st = (row.identify_json ? JSON.parse(row.identify_json) : {}) as Record<
        string,
        unknown
      >;
      if (r.outcome === 'embedded') st.embedded = 1;
      else if (r.outcome === 'gone') st.embedded = 'gone';
      else {
        const tries = (Number(st.embedTries) || 0) + 1;
        st.embedTries = tries;
        st.embedDetail = r.detail;
        if (tries >= EMBED_TRIES) st.embedded = 'failed';
      }
      set.run(JSON.stringify(st), now, r.unitId);
    }
  })();
}
