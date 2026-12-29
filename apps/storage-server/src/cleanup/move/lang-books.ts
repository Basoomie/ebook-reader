/**
 * Move books by language (move-by-language.md): the books of a library as the language rule reads
 * them from the reader's snapshot of its metadata.db (read only), a page at a time by Calibre id
 * (a whole library at once held the server: the server's stalls), and the facts kept per book
 * (lang_facts).
 */
import { pushTag } from '../stage5/tag-names';
import type Database from 'better-sqlite3';
import { openSourceDatabase } from '../../calibre/source-fs';
import type { ScriptRead } from './language';

export interface LangBook {
  calibreId: number;
  uuid: string;
  title: string;
  authors: string[];
  lastModified: string | null;
  path: string;
  epubPath: string | null;
  epubSize: number | null;
  formats: string[];
  tags: string[];
  /** Calibre's Languages field (ISO 639-2 codes). */
  languages: string[];
  series: string | null;
  /**
   * The move's custom columns (labels without #) the book has a value in: a library without one
   * of them can't take the book (the sidecar's guard, move.ts missingColumns).
   */
  columns: string[];
}

/** The custom columns a move carries (the sidecar's MOVE_COLUMNS). */
export const MOVE_COLUMNS = ['illustrator', 'characters'] as const;

/** A snapshot's custom column labels (without #). */
export function readColumnLabels(file: string): Set<string> {
  const db = openSourceDatabase(file);
  try {
    return new Set(columnsOf(db).map((c) => c.label));
  } finally {
    db.close();
  }
}

function columnsOf(db: Database.Database): { id: number; label: string; normalized: number }[] {
  const has = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'custom_columns'`)
    .get();
  return has
    ? (db.prepare('SELECT id, label, normalized FROM custom_columns').all() as {
        id: number;
        label: string;
        normalized: number;
      }[])
    : [];
}

/** One page of a snapshot's books, by Calibre id after `afterId`. */
export function readLangBooks(file: string, afterId: number, limit: number): LangBook[] {
  const db = openSourceDatabase(file);
  try {
    return readLangBooksFrom(db, afterId, limit);
  } finally {
    db.close();
  }
}

export function readLangBooksFrom(
  db: Database.Database,
  afterId: number,
  limit: number,
): LangBook[] {
  const rows = db
    .prepare(
      `SELECT id, uuid, title, last_modified, path FROM books
       WHERE id > ? AND uuid IS NOT NULL AND uuid <> '' ORDER BY id LIMIT ?`,
    )
    .all(afterId, limit) as {
    id: number;
    uuid: string;
    title: string;
    last_modified: string | null;
    path: string;
  }[];
  if (rows.length === 0) return [];
  const byId = new Map<number, LangBook>();
  for (const r of rows)
    byId.set(r.id, {
      calibreId: r.id,
      uuid: r.uuid,
      title: r.title,
      authors: [],
      lastModified: r.last_modified,
      path: r.path,
      epubPath: null,
      epubSize: null,
      formats: [],
      tags: [],
      languages: [],
      series: null,
      columns: [],
    });
  const lo = rows[0].id;
  const hi = rows[rows.length - 1].id;
  const get = (id: number) => byId.get(id);
  for (const f of db
    .prepare(
      `SELECT book, format, name, uncompressed_size FROM data WHERE book BETWEEN ? AND ? ORDER BY format`,
    )
    .all(lo, hi) as {
    book: number;
    format: string;
    name: string;
    uncompressed_size: number | null;
  }[]) {
    const c = get(f.book);
    if (!c) continue;
    const fmt = f.format.toUpperCase();
    c.formats.push(fmt);
    if (fmt === 'EPUB') {
      c.epubPath = `${c.path}/${f.name}.epub`;
      c.epubSize = f.uncompressed_size;
    }
  }
  for (const a of db
    .prepare(
      `SELECT l.book, a.name FROM books_authors_link l JOIN authors a ON a.id = l.author
       WHERE l.book BETWEEN ? AND ? ORDER BY l.book, l.id`,
    )
    .all(lo, hi) as { book: number; name: string }[])
    get(a.book)?.authors.push(a.name);
  for (const t of db
    .prepare(
      `SELECT l.book, t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag
       WHERE l.book BETWEEN ? AND ? ORDER BY t.name`,
    )
    .all(lo, hi) as { book: number; name: string }[])
    pushTag(get(t.book)?.tags, t.name);
  // Calibre's Languages field (a library made before Calibre had one lacks the tables, as the
  // reader's index allows: ingest.ts hasLanguages).
  const hasLanguages =
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('books_languages_link', 'languages')`,
        )
        .get() as { n: number }
    ).n === 2;
  if (hasLanguages)
    for (const l of db
      .prepare(
        `SELECT bl.book, l.lang_code FROM books_languages_link bl JOIN languages l ON l.id = bl.lang_code
         WHERE bl.book BETWEEN ? AND ? ORDER BY bl.book, bl.item_order`,
      )
      .all(lo, hi) as { book: number; lang_code: string }[])
      get(l.book)?.languages.push(l.lang_code);
  for (const s of db
    .prepare(
      `SELECT l.book, s.name FROM books_series_link l JOIN series s ON s.id = l.series
       WHERE l.book BETWEEN ? AND ?`,
    )
    .all(lo, hi) as { book: number; name: string }[]) {
    const c = get(s.book);
    if (c) c.series = s.name;
  }
  for (const c of columnsOf(db)) {
    if (!(MOVE_COLUMNS as readonly string[]).includes(c.label) || !Number.isInteger(c.id)) continue;
    const table = c.normalized ? `books_custom_column_${c.id}_link` : `custom_column_${c.id}`;
    const exists = db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(table);
    if (!exists) continue;
    for (const r of db
      .prepare(`SELECT DISTINCT book FROM ${table} WHERE book BETWEEN ? AND ?`)
      .all(lo, hi) as { book: number }[])
      get(r.book)?.columns.push(c.label);
  }
  return [...byId.values()];
}

/** Every title of a snapshot (the target's: "a book with this title is there already"). */
export function readTitles(file: string): string[] {
  const db = openSourceDatabase(file);
  try {
    return (db.prepare('SELECT title FROM books').all() as { title: string }[]).map((r) => r.title);
  } finally {
    db.close();
  }
}

/** A book's stored language facts (null when never read). */
export interface LangFacts extends ScriptRead {
  lastModified: string | null;
  epubSize: number | null;
  build: string;
  error: string | null;
  outcome: string | null;
  reason: string | null;
}

export function langFactsOf(
  db: Database.Database,
  libraryId: string,
  uuids: string[],
): Map<string, LangFacts> {
  const out = new Map<string, LangFacts>();
  const q = db.prepare(
    `SELECT calibre_uuid, last_modified, epub_size, build, kana, kanji, latin, hangul, latin_words,
       common_words, sample_en, sample_ja, error, outcome, reason
     FROM lang_facts WHERE library_id = ? AND calibre_uuid = ?`,
  );
  for (const u of uuids) {
    const r = q.get(libraryId, u) as
      | {
          calibre_uuid: string;
          last_modified: string | null;
          epub_size: number | null;
          build: string;
          kana: number;
          kanji: number;
          latin: number;
          hangul: number;
          latin_words: number;
          common_words: number;
          sample_en: string | null;
          sample_ja: string | null;
          error: string | null;
          outcome: string | null;
          reason: string | null;
        }
      | undefined;
    if (r)
      out.set(u, {
        lastModified: r.last_modified,
        epubSize: r.epub_size,
        build: r.build,
        kana: r.kana,
        kanji: r.kanji,
        latin: r.latin,
        hangul: r.hangul,
        latinWords: r.latin_words,
        commonWords: r.common_words,
        sampleEn: r.sample_en ?? '',
        sampleJa: r.sample_ja ?? '',
        error: r.error,
        outcome: r.outcome,
        reason: r.reason,
      });
  }
  return out;
}

/**
 * Whether a book's facts are of its EPUB as it is now (else it is read again): the same size as
 * Calibre records it and the same bundle. Not its last_modified: every metadata write changes
 * it (the stages write thousands of books) while the text stays; a replaced or re-embedded EPUB
 * changes its size. No file is looked at (a stat through the NAS's share layer waits ~0.3 s).
 */
export function factsCurrent(f: LangFacts | undefined, b: LangBook, build: string): boolean {
  return !!f && f.build === build && (f.epubSize ?? null) === (b.epubSize ?? null);
}
