/**
 * The title, authors and publisher of a page's rows that name a Calibre book by its uuid ("Books
 * added in Calibre, not by the daily run", an opened batch; 2026-12-27). Those rows record what
 * was done, not always which book it was, and a search finds them by today's title. Reading only,
 * for the rows of one page, through indexes on (library, uuid): never a table read whole.
 *
 * Where a name comes from, in order: the reader's index (a copy the cleanup removed is still
 * there, flagged missing), the same book under the uuid a move between libraries gave it, and the
 * cleanup's own record of a book without an EPUB (the reader's index has none of those).
 */
import type Database from 'better-sqlite3';

export interface BookName {
  title: string;
  authors: string[];
  publisher: string | null;
  /** Where the book is today, when that is not where the row knew it (a move between libraries). */
  now?: { library_id: string; calibre_id: number };
}

type Dbs = { main: Database.Database; cleanup: Database.Database };

/** Names by uuid, of books of `libraryId` (as a row knew it); a book nobody knows is left out. */
export function bookNames(
  { main, cleanup }: Dbs,
  libraryId: string,
  uuids: Iterable<string>,
): Map<string, BookName> {
  const out = new Map<string, BookName>();
  const wanted = [...new Set(uuids)].filter(Boolean);
  if (wanted.length === 0) return out;

  const inReader = main.prepare(
    `SELECT b.id, b.title, b.publisher, s.calibre_id, s.missing_at FROM book_sources s INDEXED BY book_sources_calibre
       JOIN books b ON b.id = s.book_id
     WHERE s.kind = 'calibre' AND s.library_id = ? AND s.calibre_uuid = ?`,
  );
  const authors = main
    .prepare(
      `SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
       WHERE ba.book_id = ? ORDER BY ba.position`,
    )
    .pluck();
  const reader = (library: string, uuid: string, elsewhere = false): BookName | null => {
    const r = inReader.get(library, uuid) as
      | {
          id: string;
          title: string;
          publisher: string | null;
          calibre_id: number | null;
          missing_at: number | null;
        }
      | undefined;
    if (!r?.title) return null;
    return {
      title: r.title,
      authors: authors.all(r.id) as string[],
      publisher: r.publisher,
      ...(elsewhere && r.calibre_id && r.missing_at === null
        ? { now: { library_id: library, calibre_id: r.calibre_id } }
        : {}),
    };
  };
  // Each move of the book, whichever of its uuids the row has: the places it can be under today.
  const moves = cleanup.prepare(
    `SELECT from_library_id, from_uuid, to_library_id, to_uuid, back_uuid, moved_at
       FROM calibre_moves INDEXED BY calibre_moves_from WHERE from_library_id = @lib AND from_uuid = @uuid
     UNION ALL
     SELECT from_library_id, from_uuid, to_library_id, to_uuid, back_uuid, moved_at
       FROM calibre_moves INDEXED BY calibre_moves_to WHERE to_library_id = @lib AND to_uuid = @uuid
     UNION ALL
     SELECT from_library_id, from_uuid, to_library_id, to_uuid, back_uuid, moved_at
       FROM calibre_moves INDEXED BY calibre_moves_back WHERE from_library_id = @lib AND back_uuid = @uuid
     ORDER BY moved_at DESC`,
  );
  const moved = (uuid: string): BookName | null => {
    for (const m of moves.all({ lib: libraryId, uuid }) as Record<string, string | null>[]) {
      const name =
        reader(m.to_library_id!, m.to_uuid!, true) ??
        (m.back_uuid ? reader(m.from_library_id!, m.back_uuid, true) : null) ??
        reader(m.from_library_id!, m.from_uuid!, true);
      if (name) return name;
    }
    return null;
  };
  const noEpub = cleanup.prepare(
    `SELECT title, authors_json FROM calibre_format_books
     WHERE library_id = ? AND calibre_uuid = ? ORDER BY id DESC LIMIT 1`,
  );
  const listed = (uuid: string): BookName | null => {
    const r = noEpub.get(libraryId, uuid) as { title: string; authors_json: string } | undefined;
    if (!r?.title) return null;
    return { title: r.title, authors: JSON.parse(r.authors_json) as string[], publisher: null };
  };

  for (const uuid of wanted) {
    const name = reader(libraryId, uuid) ?? moved(uuid) ?? listed(uuid);
    if (name) out.set(uuid, name);
  }
  return out;
}

/**
 * The rows with `book`: the name of the book of `calibre_uuid`, or null when nobody knows it. A
 * removed copy's row also gets `kept_book`, the book that stays (its evidence names it).
 * `libraryId` is the library the list is of. A row may name its own (`library_id`): the records
 * of a book moved since are of the library it is in now, a batch stays the old one's.
 */
export function withBookNames<T extends object>(
  dbs: Dbs,
  libraryId: string | null,
  items: T[],
): (T & { book?: BookName | null; kept_book?: BookName | null })[] {
  if (!libraryId) return items;
  const own = (r: object) => (r as { calibre_uuid?: string | null }).calibre_uuid ?? '';
  const kept = (r: object) =>
    (r as { evidence?: { kept?: { uuid?: string } } | null }).evidence?.kept?.uuid ?? '';
  const libraryOf = (r: object) => (r as { library_id?: string | null }).library_id || libraryId;
  const wanted = new Map<string, string[]>();
  const want = (library: string, uuid: string) => {
    if (uuid) wanted.set(library, [...(wanted.get(library) ?? []), uuid]);
  };
  for (const r of items) {
    want(libraryOf(r), own(r));
    want(libraryId, kept(r));
  }
  const names = new Map([...wanted].map(([lib, uuids]) => [lib, bookNames(dbs, lib, uuids)]));
  const nameOf = (library: string, uuid: string) => names.get(library)?.get(uuid) ?? null;
  return items.map((r) => ({
    ...r,
    ...(own(r) ? { book: nameOf(libraryOf(r), own(r)) } : {}),
    ...(kept(r) ? { kept_book: nameOf(libraryId, kept(r)) } : {}),
  }));
}
