/**
 * Manga part C: the Calibre books that came from a conversion (a picture folder, archive, mokuro
 * volume, Kindle file or saved web page converted to EPUB on import).
 *
 * Their EPUB's own metadata is calibre's placeholder, not the book's: the sidecar converts a
 * file named `in.cbz`, so the title is "in" and the creator calibre's default. Their values come
 * from the identification (identify-pictures.ts). Found live 2026-12-01 (stop 3): stage 2
 * proposed the title "in" for all 334 added books and stage 4's models, given "in" as the file's
 * title, guessed another manga for 79 of them. Stages 2 and 4 therefore read no title, people,
 * publisher, identifiers or ASIN from a converted book's file (`blankFileFacts`,
 * `blankRefFile`); its language (set at conversion), cover, pages and counts stay.
 */
import type Database from 'better-sqlite3';
import type { FileFacts } from '../stage2-rules';
import type { RefFile } from '../stage4/ref-epub';

/** How often the set is checked for new add batches (a query of two numbers). */
export const CONVERTED_CHECK_MS = 5_000;

interface Cached {
  key: string;
  at: number;
  uuids: Set<string>;
}

const cache = new WeakMap<Database.Database, Cached>();

/** The uuids of the Calibre books an add batch added from a converted unit. */
export function convertedUuids(db: Database.Database, now = Date.now()): Set<string> {
  const c = cache.get(db);
  if (c && now - c.at < CONVERTED_CHECK_MS) return c.uuids;
  let key = '';
  try {
    const k = db
      .prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM calibre_arrival_batch_items')
      .get() as { n: number; u: number | null };
    key = `${k.n}|${k.u ?? 0}`;
  } catch {
    // A database without the arrivals' tables (tests of other stages): nothing converted.
    const empty = { key: '', at: now, uuids: new Set<string>() };
    cache.set(db, empty);
    return empty.uuids;
  }
  if (c && c.key === key) {
    c.at = now;
    return c.uuids;
  }
  const uuids = new Set(
    (
      db
        .prepare(
          `SELECT i.calibre_uuid AS u FROM calibre_arrival_batch_items i
             JOIN calibre_arrival_files f ON f.id = i.file_id
           WHERE f.unit_id IS NOT NULL AND i.calibre_uuid IS NOT NULL AND i.state = 'added'`,
        )
        .all() as { u: string }[]
    ).map((r) => r.u),
  );
  cache.set(db, { key, at: now, uuids });
  return uuids;
}

export function isConvertedBook(db: Database.Database, uuid: string): boolean {
  return convertedUuids(db).has(uuid);
}

/** Stage 2's file facts of a converted book: its placeholder metadata left out. */
export function blankFileFacts(f: FileFacts): FileFacts {
  return { ...f, title: null, creators: [], publishers: [], identifiers: [], asin: null };
}

/** Stage 4's file facts of a converted book: its placeholder metadata left out. */
export function blankRefFile(f: RefFile): RefFile {
  return {
    ...f,
    opf_title: null,
    creators: [],
    publisher: [],
    identifiers: [],
    asin: null,
    description: '',
  };
}
