/**
 * Hardcover shelf sync (2026-12-08, design goodreads-hardcover.md part C): which reader books a
 * Hardcover entry is. The rules measured at stop 1 on the user's 240 entries against the live
 * English library (`.tmp-e2e/goodreads/scripts/hc-match3.cjs`: 203 matched, every match
 * checked; the 37 unmatched each searched by author: none is in the library):
 *
 *   1. the user's own choice (Link / Not in my library), never decided again;
 *   2. the ids, the first kind that finds a book: the shelf edition's ASIN or ISBN, then any
 *      other edition's ASIN or ISBN, then the book's Goodreads id, against the library's
 *      `amazon`, `isbn` and `goodreads` identifiers;
 *   3. the title: the same title (or one the start of the other, a word boundary apart, when the
 *      longer one only adds a year or edition words: `extraIsEdition`; "The Magic of Manifesting
 *      Love" is not "The Magic of Manifesting", found live 2026-12-08), the
 *      whole title preferred over its main part, with an author surname in common; or, when
 *      one side names no author, the title alone. Titles whose authors are named on both sides
 *      and share none never match.
 *
 * Only books of English libraries (the settings' libraries, default every English one) that are
 * in the library now. Several copies all match; the status goes on one (`targetBook`).
 */
import type Database from 'better-sqlite3';
import { bookListVersion } from '../catalog/catalog-version';
import { asinKey, isbn13, type HardcoverEntry } from './parse';

export interface HcBook {
  id: string;
  libraryId: string;
  title: string;
  authors: string[];
  createdAt: number;
  asin: string[];
  isbn: string[];
  goodreads: string[];
}

export interface HcIndex {
  version: string;
  books: Map<string, HcBook>;
  byId: Map<string, HcBook[]>;
}

const push = <T>(m: Map<string, T[]>, k: string, v: T) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};

/** The reader libraries whose books Hardcover is matched with: English ones. */
export function englishLibraries(db: Database.Database): string[] {
  return (
    db
      .prepare(`SELECT id FROM libraries WHERE language = 'en' OR language LIKE 'en-%' ORDER BY id`)
      .all() as { id: string }[]
  ).map((r) => r.id);
}

let cached: { db: Database.Database; index: HcIndex } | null = null;

/** The English libraries' books in the library now (a few hundred: built in one go). */
export function hcIndex(db: Database.Database): HcIndex {
  const version = bookListVersion(db);
  if (cached && cached.db === db && cached.index.version === version) return cached.index;
  const libs = englishLibraries(db);
  const books = new Map<string, HcBook>();
  const byId = new Map<string, HcBook[]>();
  if (libs.length) {
    const rows = db
      .prepare(
        `SELECT b.id, b.library_id AS libraryId, b.title, b.created_at AS createdAt
         FROM books b
         WHERE b.library_id IN (${libs.map(() => '?').join(',')})
           AND EXISTS (SELECT 1 FROM book_sources src WHERE src.book_id = b.id AND src.missing_at IS NULL)`,
      )
      .all(...libs) as { id: string; libraryId: string; title: string; createdAt: number }[];
    const authorsOf = db.prepare(
      `SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
       WHERE ba.book_id = ? ORDER BY ba.position`,
    );
    authorsOf.pluck();
    const idsOf = db.prepare(
      `SELECT type, value FROM book_identifiers WHERE book_id = ? AND type IN ('amazon', 'isbn', 'goodreads')`,
    );
    for (const r of rows) {
      const b: HcBook = {
        ...r,
        authors: authorsOf.all(r.id) as string[],
        asin: [],
        isbn: [],
        goodreads: [],
      };
      for (const i of idsOf.all(r.id) as { type: string; value: string }[]) {
        if (i.type === 'amazon') {
          const a = asinKey(i.value);
          if (a) b.asin.push(a);
          // An ISBN-10 saved as the amazon id is that ISBN's book too.
          const n = isbn13(i.value);
          if (n) b.isbn.push(n);
        } else if (i.type === 'isbn') {
          const n = isbn13(i.value);
          if (n) b.isbn.push(n);
        } else {
          const g = i.value.replace(/\D/g, '');
          if (g) b.goodreads.push(g);
        }
      }
      books.set(b.id, b);
      for (const a of b.asin) push(byId, `asin:${a}`, b);
      for (const n of new Set(b.isbn)) push(byId, `isbn:${n}`, b);
      for (const g of b.goodreads) push(byId, `gr:${g}`, b);
    }
  }
  const index = { version, books, byId };
  cached = { db, index };
  return index;
}

// ---------------------------------------------------------------- titles

/** A title's words: lower case, accents and apostrophes dropped, brackets and articles out. */
export function titleWords(t: string): string[] {
  return String(t || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w && w !== 'the' && w !== 'a' && w !== 'an');
}

/** The title before its subtitle (":", " — ", " - "). */
export const mainTitle = (t: string): string =>
  titleWords(String(t || '').split(/:| — | - /)[0]).join(' ');

/** A name's words of three letters or more (its surname among them). */
export const nameWords = (n: string): string[] => titleWords(n).filter((w) => w.length > 2);

const shareAuthor = (a: string[], b: string[]): boolean => {
  const set = new Set(a.flatMap(nameWords));
  return b.flatMap(nameWords).some((w) => set.has(w));
};

/** Words a longer title may add and still be the same book: a year or an edition word. */
const EDITION_WORD =
  /^(?:1[5-9]\d\d|20\d\d|illustrated|edition|revised|annotated|unabridged|complete|expanded|updated)$/;

/** The longer main title is the shorter one plus only a year or edition words. */
export function extraIsEdition(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (!long.startsWith(short + ' ')) return false;
  return long
    .slice(short.length + 1)
    .split(' ')
    .every((w) => EDITION_WORD.test(w));
}

export type HcHow = 'id' | 'rules' | 'user';

export interface HcMatch {
  links: { bookId: string; how: HcHow }[];
  /** Which id or rule found them (for the measurement and the book page). */
  via: string | null;
}

const inScope = (b: HcBook, libraries: string[]) =>
  libraries.length === 0 || libraries.includes(b.libraryId);

/** Books the entry's title names, by the rules above (no id). */
export function titleMatches(
  books: Iterable<HcBook>,
  e: Pick<HardcoverEntry, 'title' | 'authors'>,
): { books: HcBook[]; via: string | null } {
  const ut = mainTitle(e.title);
  if (!ut) return { books: [], via: null };
  const cands = [...books].filter((b) => {
    const bt = mainTitle(b.title);
    return bt && (bt === ut || extraIsEdition(bt, ut));
  });
  if (!cands.length) return { books: [], via: null };
  const full = titleWords(e.title).join(' ');
  const same = cands.filter((b) => titleWords(b.title).join(' ') === full);
  const exact = same.length ? same : cands.filter((b) => mainTitle(b.title) === full);
  const pool = exact.length ? exact : cands;
  const withAuthor = pool.filter((b) => shareAuthor(e.authors, b.authors));
  if (withAuthor.length) return { books: withAuthor, via: 'title+author' };
  const hcNames = e.authors.flatMap(nameWords);
  if (!hcNames.length || pool.every((b) => !b.authors.flatMap(nameWords).length))
    return { books: pool, via: 'title, an author missing' };
  return { books: [], via: null };
}

/**
 * The reader books an entry is. `choice`: the user's own (a book id, or null for "not in my
 * library"); undefined when they made none.
 */
export function matchEntry(
  index: HcIndex,
  e: HardcoverEntry,
  libraries: string[],
  choice: string | null | undefined,
): HcMatch {
  if (choice !== undefined) {
    const b = choice === null ? undefined : index.books.get(choice);
    return {
      links: b && inScope(b, libraries) ? [{ bookId: b.id, how: 'user' }] : [],
      via: 'your choice',
    };
  }
  const tiers: [string, string[]][] = [
    ['edition asin', e.ids.edition.asin.map((a) => `asin:${a}`)],
    ['edition isbn', e.ids.edition.isbn.map((i) => `isbn:${i}`)],
    [
      'other edition',
      [...e.ids.other.asin.map((a) => `asin:${a}`), ...e.ids.other.isbn.map((i) => `isbn:${i}`)],
    ],
    ['goodreads', e.ids.goodreads.map((g) => `gr:${g}`)],
  ];
  for (const [via, keys] of tiers) {
    const found = new Map<string, HcBook>();
    for (const k of keys)
      for (const b of index.byId.get(k) ?? []) if (inScope(b, libraries)) found.set(b.id, b);
    if (found.size)
      return { links: [...found.keys()].map((bookId) => ({ bookId, how: 'id' })), via };
  }
  const t = titleMatches(
    [...index.books.values()].filter((b) => inScope(b, libraries)),
    e,
  );
  return { links: t.books.map((b) => ({ bookId: b.id, how: 'rules' })), via: t.via };
}

export interface HcNearBook {
  id: string;
  libraryId: string;
  title: string;
  authors: string[];
  score: number;
}

/** Word overlap of two titles (0-1). */
export function titleScore(a: string, b: string): number {
  const x = new Set(titleWords(a));
  const y = new Set(titleWords(b));
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.max(x.size, y.size);
}

/** For an entry nothing matched: books by a shared author or with title words in common. */
export function nearBooks(
  index: HcIndex,
  e: Pick<HardcoverEntry, 'title' | 'authors'>,
  libraries: string[],
  limit = 6,
): HcNearBook[] {
  const out: HcNearBook[] = [];
  for (const b of index.books.values()) {
    if (!inScope(b, libraries)) continue;
    const score = titleScore(b.title, e.title) + (shareAuthor(e.authors, b.authors) ? 0.5 : 0);
    if (score < 0.3) continue;
    out.push({ id: b.id, libraryId: b.libraryId, title: b.title, authors: b.authors, score });
  }
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
}

/** Books whose title has the words (the Link dialog's search). */
export function searchBooks(
  index: HcIndex,
  q: string,
  libraries: string[],
  limit = 20,
): HcNearBook[] {
  const want = titleWords(q);
  if (!want.length) return [];
  const out: HcNearBook[] = [];
  for (const b of index.books.values()) {
    if (!inScope(b, libraries)) continue;
    const words = new Set([...titleWords(b.title), ...b.authors.flatMap(titleWords)]);
    if (!want.every((w) => words.has(w) || [...words].some((x) => x.startsWith(w)))) continue;
    out.push({
      id: b.id,
      libraryId: b.libraryId,
      title: b.title,
      authors: b.authors,
      score: titleScore(b.title, q),
    });
  }
  return out.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title)).slice(0, limit);
}
