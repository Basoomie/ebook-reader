/**
 * New arrivals' manga outside the manga library (2026-12-08, the user's option A after run 58).
 *
 * Stage 5 adds マンガ only in the manga library (hold.ts): in another library stage 4's format
 * alone can be a novel's scan (STEINS;GATE 閉時曲線のエピグラフ). But the import of a source folder
 * into japanese-library adds its manga there first, and the move takes only books tagged マンガ, so
 * run 58's 805 manga (the TMW collection's `Manga` folder) kept no format tag and never moved.
 *
 * A book of a library that isn't the manga library is held as a book of the manga library (マンガ
 * with the terms decided for it from the sources; the user's A1, 2026-12-08, after the first
 * version allowed マンガ alone and run 58's changes came back with genres) when three
 * independent facts agree:
 * - stage 4 decided its format manga (its own format proposal, as format-gate.ts reads it; not
 *   image-only);
 * - its source file, which a new-arrivals run added (outcome added/better), sat under a folder
 *   named as a manga folder (settings.move.arrivalMangaFolders, one path segment, any case);
 * - the reader counted fewer than settings.move.arrivalMangaMaxChars characters in it (counted on
 *   this file, as the move trusts a count: move/select.ts readReaderFacts).
 * A book added by hand, uncounted, counted on another file, or from any other folder is held as
 * before.
 */
import type Database from 'better-sqlite3';

export interface ArrivalMangaRules {
  folders: readonly string[];
  maxChars: number;
}

/** Whether a source path (relative, "/"-separated, the file last) sits under a manga folder. */
export function underMangaFolder(relPath: string, folders: readonly string[]): boolean {
  const names = new Set(folders.map((f) => f.trim().normalize('NFKC').toLowerCase()));
  const parts = relPath.split(/[\\/]/).slice(0, -1);
  return parts.some((p) => names.has(p.trim().normalize('NFKC').toLowerCase()));
}

/**
 * Of these books of one library (not the manga library), the ones that may get マンガ by the three
 * facts above. Reads cleanup.db (stage 4's format proposals, the arrivals' files) and ttsu.db (the
 * reader's counts); nothing is written. One call reads every book given at once: the planner uses
 * ArrivalMangaCache, which reads in slices.
 */
export function arrivalMangaBooks(
  db: Database.Database,
  main: Database.Database | null,
  libraryId: string,
  uuids: readonly string[],
  rules: ArrivalMangaRules,
): Set<string> {
  const out = new Set<string>();
  if (!main || uuids.length === 0 || rules.folders.length === 0) return out;
  const fromFolder: string[] = [];
  const formatQ = db.prepare(
    `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'format'
       AND state = 'proposed' AND new_json = '"manga"' LIMIT 1`,
  );
  const filesQ = db.prepare(
    `SELECT f.rel_path FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_book
     JOIN calibre_arrival_pairs p ON p.pair_key = f.pair_key
     WHERE f.calibre_uuid = ? AND p.library_id = ? AND f.outcome IN ('added', 'better')`,
  );
  for (const uuid of new Set(uuids)) {
    if (!formatQ.get(libraryId, uuid)) continue;
    const files = filesQ.all(uuid, libraryId) as { rel_path: string }[];
    if (files.length === 0) continue;
    if (!files.every((f) => underMangaFolder(f.rel_path, rules.folders))) continue;
    fromFolder.push(uuid);
  }
  if (fromFolder.length === 0) return out;
  // The reader's count, trusted as the move trusts it (move/select.ts readReaderFacts: counted
  // 'ok' on a file of the source's size), one book at a time on (library_id, calibre_uuid)'s
  // unique index (readReaderFacts' IN list took 130-490 ms a call on the NAS, whatever its size).
  const countQ = main.prepare(
    `SELECT s.file_size, c.status, c.characters, c.file_bytes
     FROM book_sources s INDEXED BY book_sources_calibre
     LEFT JOIN char_counts c ON c.book_id = s.book_id
     WHERE s.library_id = ? AND s.calibre_uuid = ? AND s.kind = 'calibre' AND s.missing_at IS NULL`,
  );
  for (const uuid of fromFolder) {
    const r = countQ.get(libraryId, uuid) as
      | {
          file_size: number | null;
          status: string | null;
          characters: number | null;
          file_bytes: number | null;
        }
      | undefined;
    if (
      r &&
      r.status === 'ok' &&
      r.characters !== null &&
      r.file_bytes !== null &&
      r.file_bytes === r.file_size &&
      r.characters < rules.maxChars
    )
      out.add(uuid);
  }
  return out;
}

/** Books per slice, and how long a book's answer is reused (the planner runs every round). */
export const ARRIVAL_MANGA_SLICE = 50;
export const ARRIVAL_MANGA_KEEP_MS = 10 * 60_000;

/**
 * The planner's reads of arrivalMangaBooks, in slices of ARRIVAL_MANGA_SLICE books with a turn of
 * the event loop between them, and each book's answer kept ARRIVAL_MANGA_KEEP_MS (measured on the
 * NAS 2026-12-08: 998 books in one call held the main thread 0.36-1.7 s, the reader's counts most
 * of it; "The server's stalls").
 */
export class ArrivalMangaCache {
  private readonly kept = new Map<string, { yes: boolean; at: number }>();

  async books(
    db: Database.Database,
    main: Database.Database | null,
    libraryId: string,
    uuids: readonly string[],
    rules: ArrivalMangaRules,
    now: () => number = Date.now,
  ): Promise<Set<string>> {
    const out = new Set<string>();
    const rulesKey = `${rules.maxChars}|${rules.folders.join('|')}`;
    const keyOf = (u: string) => `${libraryId}|${rulesKey}|${u}`;
    const todo: string[] = [];
    for (const u of new Set(uuids)) {
      const k = this.kept.get(keyOf(u));
      if (k && now() - k.at < ARRIVAL_MANGA_KEEP_MS) {
        if (k.yes) out.add(u);
      } else todo.push(u);
    }
    for (let i = 0; i < todo.length; i += ARRIVAL_MANGA_SLICE) {
      if (i > 0) await new Promise((r) => setImmediate(r));
      const slice = todo.slice(i, i + ARRIVAL_MANGA_SLICE);
      const yes = arrivalMangaBooks(db, main, libraryId, slice, rules);
      const at = now();
      for (const u of slice) {
        this.kept.set(keyOf(u), { yes: yes.has(u), at });
        if (yes.has(u)) out.add(u);
      }
    }
    if (this.kept.size > 50_000)
      for (const [k, v] of this.kept)
        if (now() - v.at >= ARRIVAL_MANGA_KEEP_MS) this.kept.delete(k);
    return out;
  }
}
