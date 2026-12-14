/**
 * openBD's records of ISBNs (the publisher's registration), shared by the passes that judge an
 * ISBN by its own record: Ids of another volume (wrong-volume/pass.ts) and the store-links
 * guard (series-links/pass.ts never adds an ISBN whose record is another volume of the book's
 * series). One POST names up to OPENBD_BATCH ISBNs; every ISBN a request named is kept in
 * openbd_records (found 0 when openBD has none), so no ISBN is asked twice.
 */
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import type { FetchQueue, RequestSpec } from '../stage4/queue';
import { OPENBD_URL, parseOpenbd, type OpenbdRecord } from './rules';

/** The request for these ISBN-13s (sorted, so the same set is the same request). */
export function openbdRequest(isbns: readonly string[], priority: number): RequestSpec {
  const list = [...new Set(isbns)].sort();
  return {
    site: 'openbd',
    key: `isbns:${createHash('sha1').update(list.join(',')).digest('hex')}`,
    url: OPENBD_URL,
    method: 'POST',
    body: `isbn=${list.join(',')}`,
    accept: 'application/json',
    priority,
  };
}

/** The ISBNs a stored openBD request named (from its form body). */
export function openbdRequestIsbns(body: string | null): string[] {
  const m = /(?:^|&)isbn=([^&]*)/.exec(body ?? '');
  return m ? decodeURIComponent(m[1]).split(',').filter(Boolean) : [];
}

/**
 * One answered openBD request into openbd_records: every ISBN it named, found or not. False when
 * the request is not done or its answer can't be read (nothing is recorded then).
 */
export function absorbOpenbd(db: Database.Database, queue: FetchQueue, requestId: number): boolean {
  const req = db
    .prepare("SELECT state, body FROM fetch_requests WHERE id = ? AND site = 'openbd'")
    .get(requestId) as { state: string; body: string | null } | undefined;
  if (!req || req.state !== 'done') return false;
  const answer = queue.readAnswer(requestId);
  if (!answer) return false;
  const records = parseOpenbd(answer.toString('utf8'));
  const put = db.prepare(
    `INSERT INTO openbd_records (isbn, found, title, label, publisher, credits, notes, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (isbn) DO UPDATE SET found = excluded.found, title = excluded.title,
       label = excluded.label, publisher = excluded.publisher, credits = excluded.credits,
       notes = excluded.notes, read_at = excluded.read_at`,
  );
  const now = Date.now();
  db.transaction(() => {
    for (const isbn of openbdRequestIsbns(req.body)) {
      const r = records.get(isbn);
      put.run(
        isbn,
        r ? 1 : 0,
        r?.title ?? null,
        r?.label ?? null,
        r?.publisher ?? null,
        r ? JSON.stringify(r.credits ?? []) : null,
        r ? (r.notes ?? '') : null,
        now,
      );
    }
  })();
  return true;
}

/**
 * The ISBN was read with everything the rules use: openBD has no record of it, or its record was
 * read with its credits and its own texts (records read before cleanup.db 58, or before 78,
 * are asked again).
 */
export const OPENBD_READ_SQL =
  'SELECT 1 FROM openbd_records WHERE isbn = ? AND (found = 0 OR (credits IS NOT NULL AND notes IS NOT NULL))';

export function openbdRead(db: Database.Database, isbn: string): boolean {
  return !!db.prepare(OPENBD_READ_SQL).get(isbn);
}

/** undefined: never asked; null: openBD has no record of it; else its record. */
export function openbdRecord(db: Database.Database, isbn: string): OpenbdRecord | null | undefined {
  const r = db
    .prepare(
      'SELECT found, title, label, publisher, credits, notes FROM openbd_records WHERE isbn = ?',
    )
    .get(isbn) as
    | {
        found: number;
        title: string | null;
        label: string | null;
        publisher: string | null;
        credits: string | null;
        notes: string | null;
      }
    | undefined;
  if (!r) return undefined;
  return r.found
    ? {
        isbn,
        title: r.title ?? '',
        label: r.label,
        publisher: r.publisher,
        credits: r.credits ? (JSON.parse(r.credits) as string[]) : null,
        notes: r.notes,
      }
    : null;
}

/** One prepared statement per reader database (readerChars runs for every book a pass compares). */
const CHARS_STATEMENTS = new WeakMap<Database.Database, Database.Statement>();

/** The reader's character count of a Calibre book (null: not counted, or not in the reader). */
export function readerChars(
  main: Database.Database | null,
  libraryId: string,
  uuid: string,
): number | null {
  if (!main) return null;
  let st = CHARS_STATEMENTS.get(main);
  if (!st) {
    st = main.prepare(
      `SELECT b.char_count AS n FROM book_sources s JOIN books b ON b.id = s.book_id
       WHERE s.library_id = ? AND s.calibre_uuid = ? AND s.kind = 'calibre' AND s.missing_at IS NULL LIMIT 1`,
    );
    CHARS_STATEMENTS.set(main, st);
  }
  const r = st.get(libraryId, uuid) as { n: number | null } | undefined;
  return r?.n ?? null;
}
