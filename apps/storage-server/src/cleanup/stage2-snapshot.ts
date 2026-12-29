/**
 * Stage 2 (WP20b): the Calibre side of each book, read from the indexer's metadata.db
 * snapshot (a read-only copy in CACHE_DIR, never the live library): title and its sort,
 * authors in order and author_sort, tags, cover flag, identifiers, publisher, languages and
 * the #illustrator custom column, plus every author/publisher/illustrator name in the
 * library (Calibre matches those names ignoring case, decision D4).
 */
import { currentTagNames, pushTag } from './stage5/tag-names';
import fs from 'fs';
import Database from 'better-sqlite3';
import type { CalibreFacts, CoverFacts, SpellingLookup } from './stage2-rules';

export interface Stage2Book {
  calibreId: number;
  uuid: string;
  title: string;
  titleSort: string | null;
  authors: string[];
  authorSort: string | null;
  tags: string[];
  hasCover: boolean;
  /** The book folder, relative to the library. */
  path: string;
  /** The EPUB, relative to the library; null when the book has no EPUB. */
  filePath: string | null;
  lastModified: string | null;
  identifiers: Record<string, string>;
  publisher: string | null;
  languages: string[];
  /** null when the library has no #illustrator column. */
  illustrators: string[] | null;
  /** The Google run's marks recorded before stage 5 removed them (marks.ts; not Calibre's). */
  marks?: string[];
}

export interface Stage2Snapshot {
  books: Map<number, Stage2Book>;
  /** Lower-case name → Calibre's spelling, per kind. */
  names: Record<'author' | 'publisher' | 'illustrator', Map<string, string>>;
  illustratorColumn: boolean;
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

/**
 * Whether the library's #illustrator column holds names ("Contains names" in Calibre): such a
 * column separates values with "&" like authors, so "A,B" is one name (checked on real calibre
 * 9.18, 2026-11-15). Without the flag, "," separates values.
 */
export function illustratorIsNames(file: string): boolean {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const row = db
      .prepare(`SELECT display FROM custom_columns WHERE label = 'illustrator'`)
      .get() as { display: string | null } | undefined;
    if (!row?.display) return false;
    return (JSON.parse(row.display) as { is_names?: boolean }).is_names === true;
  } catch {
    return false;
  } finally {
    db.close();
  }
}

/** Calibre book ids per slice of a snapshot read (a few ms each on the PC). */
const SNAPSHOT_IDS_PER_SLICE = 250;

/**
 * The snapshot read a range of book ids at a time (`yield` between slices): the same books,
 * authors, tags, identifiers, publisher, languages and illustrators in the same order as one read
 * of the whole file, since every per-book list keeps its order within the book (authors and
 * illustrators by link, tags by name, identifiers by row, languages by their order). The name
 * maps are read whole, as before (small; their order decides which spelling wins).
 */
function* snapshotSlices(
  db: Database.Database,
  /** Filled with the books by UUID as they are read (the planner's lookup). */
  byUuid?: Map<string, Stage2Book>,
): Generator<void, Stage2Snapshot> {
  const books = new Map<number, Stage2Book>();
  const names: Stage2Snapshot['names'] = {
    author: new Map(),
    publisher: new Map(),
    illustrator: new Map(),
  };
  for (const a of db.prepare('SELECT name FROM authors').all() as { name: string }[]) {
    const n = a.name.replace(/\|/g, ',');
    names.author.set(n.toLowerCase(), n);
  }
  yield;
  const hasPublishers = tableExists(db, 'publishers');
  if (hasPublishers)
    for (const p of db.prepare('SELECT name FROM publishers').all() as { name: string }[]) {
      names.publisher.set(p.name.toLowerCase(), p.name);
    }
  yield;
  let illustratorColumn = false;
  let illustratorSql: string | null = null;
  if (tableExists(db, 'custom_columns')) {
    const col = db.prepare(`SELECT id FROM custom_columns WHERE label = 'illustrator'`).get() as
      | { id: number }
      | undefined;
    const value = col ? `custom_column_${col.id}` : null;
    const link = col ? `books_custom_column_${col.id}_link` : null;
    if (value && link && tableExists(db, value) && tableExists(db, link)) {
      illustratorColumn = true;
      illustratorSql = `SELECT l.book, v.value FROM ${link} l JOIN ${value} v ON v.id = l.value
         WHERE l.book BETWEEN ? AND ? ORDER BY l.id`;
      for (const v of db.prepare(`SELECT value FROM ${value}`).all() as { value: string }[]) {
        names.illustrator.set(v.value.toLowerCase(), v.value);
      }
    }
  }
  yield;
  const booksIn = db.prepare(
    `SELECT b.id, b.uuid, b.title, b.sort, b.author_sort, b.has_cover, b.path, b.last_modified,
            (SELECT d.name FROM data d WHERE d.book = b.id AND d.format = 'EPUB' LIMIT 1) AS epub
     FROM books b WHERE b.id BETWEEN ? AND ? AND b.uuid IS NOT NULL AND b.uuid <> '' ORDER BY b.id`,
  );
  const authorsIn = db.prepare(
    `SELECT l.book, a.name FROM books_authors_link l JOIN authors a ON a.id = l.author
     WHERE l.book BETWEEN ? AND ? ORDER BY l.id`,
  );
  const tagsIn = db.prepare(
    `SELECT l.book, t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag
     WHERE l.book BETWEEN ? AND ? ORDER BY t.name`,
  );
  const identifiersIn = tableExists(db, 'identifiers')
    ? db.prepare('SELECT book, type, val FROM identifiers WHERE book BETWEEN ? AND ? ORDER BY id')
    : null;
  const publishersIn = hasPublishers
    ? db.prepare(
        `SELECT l.book, p.name FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher
         WHERE l.book BETWEEN ? AND ? ORDER BY l.id`,
      )
    : null;
  // Two languages of a book on one item_order (calibre writes 0 for both, found 2026-11-30) come
  // in the order of Calibre's (book, lang_code) index, as one whole read had them: that index
  // is used by name when the library has it (a range alone takes the (book) index).
  const languagesIndex = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`)
    .get('sqlite_autoindex_books_languages_link_1')
    ? 'INDEXED BY sqlite_autoindex_books_languages_link_1'
    : '';
  const languagesIn =
    tableExists(db, 'books_languages_link') && tableExists(db, 'languages')
      ? db.prepare(
          `SELECT l.book, g.lang_code FROM books_languages_link l ${languagesIndex}
           JOIN languages g ON g.id = l.lang_code
           WHERE l.book BETWEEN ? AND ? ORDER BY l.book, l.item_order`,
        )
      : null;
  const illustratorsIn = illustratorSql ? db.prepare(illustratorSql) : null;
  const maxId = (db.prepare('SELECT MAX(id) AS m FROM books').get() as { m: number | null }).m ?? 0;
  for (let from = 0; from <= maxId; from += SNAPSHOT_IDS_PER_SLICE) {
    const to = from + SNAPSHOT_IDS_PER_SLICE - 1;
    for (const r of booksIn.all(from, to) as {
      id: number;
      uuid: string;
      title: string | null;
      sort: string | null;
      author_sort: string | null;
      has_cover: number | null;
      path: string;
      last_modified: string | null;
      epub: string | null;
    }[]) {
      const book: Stage2Book = {
        calibreId: r.id,
        uuid: r.uuid,
        title: r.title ?? '',
        titleSort: r.sort,
        authors: [],
        authorSort: r.author_sort,
        tags: [],
        hasCover: r.has_cover === 1,
        path: r.path,
        filePath: r.epub !== null ? `${r.path}/${r.epub}.epub` : null,
        lastModified: r.last_modified,
        identifiers: {},
        publisher: null,
        languages: [],
        illustrators: illustratorColumn ? [] : null,
      };
      books.set(r.id, book);
      byUuid?.set(r.uuid, book);
    }
    for (const a of authorsIn.all(from, to) as { book: number; name: string }[]) {
      // Calibre stores a comma inside an author name as '|'.
      books.get(a.book)?.authors.push(a.name.replace(/\|/g, ','));
    }
    for (const t of tagsIn.all(from, to) as { book: number; name: string }[]) {
      pushTag(books.get(t.book)?.tags, t.name);
    }
    if (identifiersIn)
      for (const i of identifiersIn.all(from, to) as {
        book: number;
        type: string;
        val: string;
      }[]) {
        const b = books.get(i.book);
        if (b) b.identifiers[i.type.toLowerCase()] = i.val;
      }
    if (publishersIn)
      for (const p of publishersIn.all(from, to) as { book: number; name: string }[]) {
        const b = books.get(p.book);
        if (b && b.publisher === null) b.publisher = p.name;
      }
    if (languagesIn)
      for (const l of languagesIn.all(from, to) as { book: number; lang_code: string }[]) {
        books.get(l.book)?.languages.push(l.lang_code);
      }
    if (illustratorsIn)
      for (const v of illustratorsIn.all(from, to) as { book: number; value: string }[]) {
        books.get(v.book)?.illustrators?.push(v.value);
      }
    yield;
  }
  return { books, names, illustratorColumn };
}

/** Runs a slice generator to its end in one go. */
export function drain<T>(it: Generator<void, T>): T {
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}

/** Runs a slice generator with a turn of the event loop between slices. */
export async function drainAsync<T>(it: Generator<void, T>): Promise<T> {
  let r = it.next();
  while (!r.done) {
    await new Promise<void>((res) => setImmediate(res));
    r = it.next();
  }
  return r.value;
}

export function readStage2Snapshot(file: string): Stage2Snapshot {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return drain(snapshotSlices(db));
  } finally {
    db.close();
  }
}

/**
 * The same, a slice at a time with a turn of the event loop between slices (the server's stalls,
 * part 4, 2026-11-30: the batch planner read the whole snapshot at once, 1.3 s on the loaded NAS
 * for every batch planned). The indexer replaces a snapshot by renaming a new file over it, so an
 * open read keeps reading the file it opened.
 */
export async function readStage2SnapshotAsync(file: string): Promise<Stage2Snapshot> {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return await drainAsync(snapshotSlices(db));
  } finally {
    db.close();
  }
}

/** A snapshot with its books by UUID, as the batch planner uses it. */
export interface PlannerSnapshot {
  snap: Stage2Snapshot;
  byUuid: Map<string, Stage2Book>;
}

/** The last snapshot read per file, with the file's size, time and inode it was read at. */
const plannerSnapshots = new Map<string, { key: string; value: Promise<PlannerSnapshot> }>();

/**
 * The batch planner's snapshot (stage2-batches.ts: plan, the held long names, a cover's old
 * picture): read a slice at a time, once per version of the file, and shared until the indexer
 * writes a new one (each batch written does). The planner only reads these books; never change
 * them.
 */
export function plannerSnapshot(file: string): Promise<PlannerSnapshot> {
  const st = fs.statSync(file);
  const key = `${st.size}:${st.mtimeMs}:${st.ino}${currentTagNames().version}`;
  const hit = plannerSnapshots.get(file);
  if (hit && hit.key === key) return hit.value;
  const value = (async () => {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const byUuid = new Map<string, Stage2Book>();
      const snap = await drainAsync(snapshotSlices(db, byUuid));
      return { snap, byUuid };
    } finally {
      db.close();
    }
  })();
  plannerSnapshots.set(file, { key, value });
  value.catch(() => {
    if (plannerSnapshots.get(file)?.value === value) plannerSnapshots.delete(file);
  });
  return value;
}

export function calibreFactsOf(book: Stage2Book, cover: CoverFacts | null): CalibreFacts {
  return {
    title: book.title,
    titleSort: book.titleSort,
    authors: book.authors,
    authorSort: book.authorSort,
    tags: book.tags,
    hasCover: book.hasCover,
    cover,
    identifiers: book.identifiers,
    publisher: book.publisher,
    languages: book.languages,
    illustrators: book.illustrators,
    marks: book.marks ?? [],
  };
}

/**
 * Calibre's spelling of a name that matches ignoring case, else the name itself; names used
 * earlier in the same analysis count too, so two books never bring in two spellings.
 */
export function spellingLookup(names: Stage2Snapshot['names']): SpellingLookup {
  const own: Stage2Snapshot['names'] = {
    author: new Map(names.author),
    publisher: new Map(names.publisher),
    illustrator: new Map(names.illustrator),
  };
  return (kind, name) => {
    const key = name.toLowerCase();
    const found = own[kind].get(key);
    if (found !== undefined) return found;
    own[kind].set(key, name);
    return name;
  };
}
