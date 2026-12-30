/**
 * A new file that is proven to be a book you have (the same text, or another edition of it) and
 * whose own title was never filled in or whose author is unknown is added under your copy's title
 * or authors (the user, 2026-12-30).
 */
import Database from 'better-sqlite3';
import { isUnknownName } from '../title-rules';
import { isPlaceholderTitle } from '../title-fit';

export interface FileNames {
  title?: string | null;
  authors?: string[];
  placeholderTitle?: boolean;
  addTitle?: string;
  addAuthors?: string[];
  verdicts?: { otherKey: number; cls: string }[];
}

/** The library book the file is another copy of, when the file lacks a title or an author. */
export function twinNeeded(f: FileNames): number | null {
  const untitled = !!f.placeholderTitle || isPlaceholderTitle(f.title ?? '');
  const unnamed = (f.authors ?? []).every((a) => isUnknownName(a));
  if (!untitled && !unnamed) return null;
  const same = f.verdicts?.find(
    (v) => v.otherKey > 0 && (v.cls === 'duplicate' || v.cls === 'keep_both'),
  );
  return same?.otherKey ?? null;
}

/** The facts with what the file lacks taken from the library's copy. */
export function namesFromTwin<T extends FileNames>(
  f: T,
  twin: { title: string; authors: string[] },
): T {
  const out = { ...f };
  const untitled = !!f.placeholderTitle || isPlaceholderTitle(f.title ?? '');
  if (untitled && !isPlaceholderTitle(twin.title)) out.addTitle = twin.title;
  const known = twin.authors.filter((a) => !isUnknownName(a));
  if ((f.authors ?? []).every((a) => isUnknownName(a)) && known.length) out.addAuthors = known;
  return out;
}

/** A library book's title and authors, from the reader's copy of its metadata.db. */
export function twinNames(
  snapshot: string,
  calibreId: number,
): { title: string; authors: string[] } | null {
  const db = new Database(snapshot, { readonly: true, fileMustExist: true });
  try {
    const book = db.prepare('SELECT title FROM books WHERE id = ?').get(calibreId) as
      | { title: string }
      | undefined;
    if (!book) return null;
    const authors = db
      .prepare(
        `SELECT a.name FROM books_authors_link l JOIN authors a ON a.id = l.author
         WHERE l.book = ? ORDER BY l.id`,
      )
      .all(calibreId) as { name: string }[];
    return { title: book.title, authors: authors.map((a) => a.name.replace(/\|/g, ',')) };
  } finally {
    db.close();
  }
}
