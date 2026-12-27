/**
 * The cleanup pages' redesign, "Open in the library" on the daily run's rows (2026-12-27): the
 * rows of GET /cleanup/arrivals/lists/:list name the reader's book of their Calibre book. Reading
 * only, one look-up per page through the index book_sources_calibre_id.
 */
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { calibreReaderBookIds } from '../src/catalog/queries';
import { withReaderBookIds } from '../src/cleanup/arrivals/views';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';

let env: CleanupEnv | null = null;

afterEach(async () => {
  await env?.close();
  env = null;
});

describe('the reader’s book of a daily-run row', () => {
  it('names it on rows with a Calibre id and on a report’s kept books; null when it is not in the reader', async () => {
    const made = await makeCleanupEnv();
    env = made.env;
    const here = await env.lib.addBook({ title: '読める本' });
    const became = await env.lib.addBook({ title: '良い版' });
    const gone = await env.lib.addBook({ title: '消えた本' });
    await made.setup();
    env.db.prepare('UPDATE book_sources SET missing_at = 1 WHERE calibre_id = ?').run(gone);
    const lib = env.libraryId();
    const bookOf = (calibreId: number) =>
      (
        env!.db.prepare('SELECT book_id FROM book_sources WHERE calibre_id = ?').get(calibreId) as {
          book_id: string;
        }
      ).book_id;

    const db = env.cleanupDb;
    const report = {
      keptChanged: {
        total: 2,
        books: [
          { calibreId: here, title: '読める本', why: 'its tags changed' },
          { calibreId: 99999, title: 'どこにもない', why: 'its file changed' },
        ],
      },
    };
    db.prepare(
      `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, finished_at, progress_json, report_json, library_id)
       VALUES (7, 'schedule', 'on', 'done', 'done', 1, 2, '{}', ?, ?)`,
    ).run(JSON.stringify(report), lib);
    db.prepare(
      `INSERT INTO calibre_arrival_pairs (pair_key, pair_id, source, library_id, created_at)
       VALUES ('p|books', 'p', 'books', ?, 1)`,
    ).run(lib);
    const file = db.prepare(
      `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, outcome, run_id, facts_json, calibre_id)
       VALUES ('p|books', ?, 1, 1, 1, 1, 'epub', ?, 7, ?, ?)`,
    );
    file.run('a.epub', 'identical', '{}', here);
    file.run('b.epub', 'identical', '{}', gone);
    file.run('c.epub', 'identical', '{}', 99999);
    file.run('d.epub', 'added', JSON.stringify({ addedAs: { calibreId: became } }), here);
    file.run('e.epub', 'failed', '{}', null);

    const auth = { Authorization: `Bearer ${env.userToken()}` };
    const list = async (name: string, more = '') =>
      (
        await request(env!.app)
          .get(`/api/v1/cleanup/arrivals/lists/${name}?library=${lib}${more}`)
          .set(auth)
          .expect(200)
      ).body as { total: number; items: Record<string, unknown>[] };
    const by = (page: { items: Record<string, unknown>[] }) =>
      Object.fromEntries(page.items.map((r) => [r.rel_path, r.reader_book_id]));

    const copies = await list('identical');
    expect(copies.total).toBe(3);
    expect(by(copies)).toEqual({ 'a.epub': bookOf(here), 'b.epub': null, 'c.epub': null });

    // A better copy that was added: the book it became, as the page's row shows that one.
    expect(by(await list('added'))).toEqual({ 'd.epub': bookOf(became) });
    // One run's own rows carry it too.
    expect(by(await list('identical', '&run=7'))['a.epub']).toBe(bookOf(here));

    // A row without a Calibre book gets no such field.
    const failed = await list('failed');
    expect(failed.items).toHaveLength(1);
    expect('reader_book_id' in failed.items[0]).toBe(false);

    // The run report's kept books, in the list of runs.
    const runs = await list('runs');
    const kept = (
      runs.items[0].report as { keptChanged: { total: number; books: Record<string, unknown>[] } }
    ).keptChanged;
    expect(kept.total).toBe(2);
    expect(kept.books).toEqual([
      { calibreId: here, title: '読める本', why: 'its tags changed', readerBookId: bookOf(here) },
      { calibreId: 99999, title: 'どこにもない', why: 'its file changed', readerBookId: null },
    ]);
  });

  it('asks once per library with every id of the page, and reads through the index', async () => {
    const calls: { lib: string; ids: number[] }[] = [];
    const lookup = (lib: string, ids: number[]) => {
      calls.push({ lib, ids: [...ids].sort((a, b) => a - b) });
      return Object.fromEntries(ids.map((id) => [String(id), `${lib}:${id}`]));
    };
    const rows = [
      { rel_path: 'a', calibre_id: 1, calibre_library_id: null },
      { rel_path: 'b', calibre_id: 2, calibre_library_id: 'jp' },
      { rel_path: 'c', calibre_id: 2, added_as: 3 },
      { rel_path: 'd', calibre_id: 9, calibre_library_id: 'manga' },
      { rel_path: 'e', calibre_id: null },
    ];
    const out = withReaderBookIds(rows, 'jp', lookup) as Record<string, unknown>[];
    expect(calls).toEqual([
      { lib: 'jp', ids: [1, 2, 3] },
      { lib: 'manga', ids: [9] },
    ]);
    expect(out.map((r) => r.reader_book_id)).toEqual([
      'jp:1',
      'jp:2',
      'jp:3',
      'manga:9',
      undefined,
    ]);
    // The rows given are not changed, and a page that names no book asks nothing.
    expect('reader_book_id' in rows[0]).toBe(false);
    calls.length = 0;
    expect(withReaderBookIds([{ rel_path: 'x' }], 'jp', lookup)).toEqual([{ rel_path: 'x' }]);
    expect(calls).toEqual([]);

    const made = await makeCleanupEnv();
    env = made.env;
    await made.setup();
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    expect(Object.keys(calibreReaderBookIds(env.db, env.libraryId(), ids))).toHaveLength(200);
    const plan = (
      env.db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT calibre_id, book_id FROM book_sources INDEXED BY book_sources_calibre_id
           WHERE library_id = ? AND kind = 'calibre' AND calibre_id IN (${ids.map(() => '?').join(', ')})
             AND missing_at IS NULL`,
        )
        .all('l', ...ids) as { detail: string }[]
    )
      .map((r) => r.detail)
      .join(' | ');
    expect(plan).toMatch(
      /SEARCH book_sources USING INDEX book_sources_calibre_id \(library_id=\? AND calibre_id=\?\)/,
    );
    expect(plan).not.toMatch(/SCAN/);
  });
});
