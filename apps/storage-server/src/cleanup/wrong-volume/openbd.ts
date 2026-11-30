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
    `INSERT INTO openbd_records (isbn, found, title, label, publisher, read_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (isbn) DO UPDATE SET found = excluded.found, title = excluded.title,
       label = excluded.label, publisher = excluded.publisher, read_at = excluded.read_at`,
  );
  const now = Date.now();
  db.transaction(() => {
    for (const isbn of openbdRequestIsbns(req.body)) {
      const r = records.get(isbn);
      put.run(isbn, r ? 1 : 0, r?.title ?? null, r?.label ?? null, r?.publisher ?? null, now);
    }
  })();
  return true;
}

/** undefined: never asked; null: openBD has no record of it; else its record. */
export function openbdRecord(db: Database.Database, isbn: string): OpenbdRecord | null | undefined {
  const r = db
    .prepare('SELECT found, title, label, publisher FROM openbd_records WHERE isbn = ?')
    .get(isbn) as
    | { found: number; title: string | null; label: string | null; publisher: string | null }
    | undefined;
  if (!r) return undefined;
  return r.found ? { isbn, title: r.title ?? '', label: r.label, publisher: r.publisher } : null;
}

/** The reader's character count of a Calibre book (null: not counted, or not in the reader). */
export function readerChars(
  main: Database.Database | null,
  libraryId: string,
  uuid: string,
): number | null {
  const r = main
    ?.prepare(
      `SELECT b.char_count AS n FROM book_sources s JOIN books b ON b.id = s.book_id
       WHERE s.library_id = ? AND s.calibre_uuid = ? AND s.kind = 'calibre' AND s.missing_at IS NULL LIMIT 1`,
    )
    .get(libraryId, uuid) as { n: number | null } | undefined;
  return r?.n ?? null;
}
