/**
 * The cleanup pages' redesign, the server's part (2026-12-27): reading only. Covers of Calibre
 * books for the cleanup's rows, an audiobook's cover fetched from Audiobookshelf, one run's own
 * rows of the daily run's lists (books and audiobooks), and the setting the page reads.
 */
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AI_SETTINGS } from '../src/ai/settings';
import { verifyThumbnailUrl, calibreCoverUrls } from '../src/catalog/queries';
import { RUN_LISTS, arrivalsList } from '../src/cleanup/arrivals/views';
import { runDetail } from '../src/cleanup/arrivals/run-detail';
import { AbsCovers, ITEMS_MAX_AGE_MS, fetchAbsCover } from '../src/cleanup/audio/abs-covers';
import { ENGLISH_AUDIO, JAPANESE_AUDIO } from '../src/cleanup/audio/library';
import { AudioStage7 } from '../src/cleanup/audio/stage7-arrivals';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { DiskLock } from '../src/cleanup/disk-lock';
import { DEFAULT_SETTINGS, getSettings, updateSettings } from '../src/cleanup/settings';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeTempDir } from './helpers/spawn-server';

const SRC = path.join(__dirname, '..', 'src');
const ITEM_A = '11111111-1111-4111-8111-111111111111';
const ITEM_B = '22222222-2222-4222-8222-222222222222';
const ITEM_C = '33333333-3333-4333-8333-333333333333';

let env: CleanupEnv | null = null;
const dbs: Database.Database[] = [];
const dirs: string[] = [];

afterEach(async () => {
  await env?.close();
  env = null;
  for (const d of dbs.splice(0)) d.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function freshDb(): Database.Database {
  const dir = makeTempDir('redesign');
  dirs.push(dir);
  const s = initCleanupDatabase(dir);
  if (!s.ok) throw new Error(s.error);
  dbs.push(s.db);
  return s.db;
}

const plan = (db: Database.Database, sql: string, ...args: unknown[]) =>
  (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[])
    .map((r) => r.detail)
    .join(' | ');

/** A stand-in Audiobookshelf: one library on /audiobooks/japanese with two books. */
function fakeAbs(covers: Record<string, { type: string; body: string } | undefined>) {
  const calls: { url: string; method: string; auth: string | null }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization') });
    const p = new URL(url).pathname;
    const json = (v: unknown) =>
      new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
    if (p === '/api/libraries')
      return json({
        libraries: [
          { id: 'lib-other', folders: [{ fullPath: '/podcasts' }] },
          { id: 'lib-ja', folders: [{ fullPath: '/audiobooks/japanese' }] },
        ],
      });
    if (p === '/api/libraries/lib-ja/items')
      return json({
        results: [
          { id: ITEM_A, relPath: '著者/本A' },
          { id: ITEM_B, relPath: '著者\\本B' },
        ],
      });
    const m = /^\/api\/items\/([^/]+)\/cover$/.exec(p);
    if (m) {
      const c = covers[m[1]];
      return c
        ? new Response(c.body, { headers: { 'content-type': c.type } })
        : new Response('', { status: 404 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function ledger(db: Database.Database, library: string, folder: string, unitKey: string | null) {
  db.prepare(
    `INSERT INTO audio_library_books (library, folder, base_folder, area, origin_ref, unit_key, files_json, metadata, decided, updated_at)
     VALUES (?, ?, ?, 'main', ?, ?, '[]', ?, ?, 1)`,
  ).run(library, folder, folder, `b:${folder}`, unitKey, Buffer.from('{}'), Buffer.from('{}'));
}

function audioRun(db: Database.Database, id: number, library: string, state = 'done') {
  db.prepare(
    `INSERT INTO audio_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library)
     VALUES (?, 'schedule', 'on', ?, 'done', 1, '{}', ?)`,
  ).run(id, state, library);
}

// ------------------------------------------------------------------------- covers of books

describe('covers of Calibre books for the cleanup’s rows', () => {
  it('gives each book the library’s own signed thumbnail address, null without a cover', async () => {
    const made = await makeCleanupEnv();
    env = made.env;
    const withCover = await env.lib.addBook({ title: '表紙あり', cover: 'jpeg' });
    const noCover = await env.lib.addBook({ title: '表紙なし', cover: 'none' });
    const gone = await env.lib.addBook({ title: '消えた本', cover: 'jpeg' });
    await made.setup();
    env.db.prepare('UPDATE book_sources SET missing_at = 1 WHERE calibre_id = ?').run(gone);
    const auth = { Authorization: `Bearer ${env.userToken()}` };
    const lib = env.libraryId();

    const res = await request(env.app)
      .get(`/api/v1/cleanup/covers?library=${lib}&ids=${withCover},${noCover},${gone},99999`)
      .set(auth)
      .expect(200);
    const covers = res.body.covers as Record<string, string | null>;
    expect(Object.keys(covers).sort()).toEqual(
      [withCover, noCover, gone, 99999].map(String).sort(),
    );
    expect(covers[noCover]).toBeNull();
    expect(covers[gone]).toBeNull();
    expect(covers[99999]).toBeNull();

    // The reader's book of each: also of the book without a cover, never of a missing one.
    const books = res.body.books as Record<string, string | null>;
    const bookOf = (calibreId: number) =>
      (
        env.db.prepare('SELECT book_id FROM book_sources WHERE calibre_id = ?').get(calibreId) as {
          book_id: string;
        }
      ).book_id;
    expect(books).toEqual({
      [withCover]: bookOf(withCover),
      [noCover]: bookOf(noCover),
      [gone]: null,
      99999: null,
    });

    // The same address the library's own list gives for the book.
    const url = covers[withCover]!;
    const bookId = (
      env.db.prepare('SELECT book_id FROM book_sources WHERE calibre_id = ?').get(withCover) as {
        book_id: string;
      }
    ).book_id;
    const listed = (await request(env.app).get(`/api/v1/books/${bookId}`).set(auth).expect(200))
      .body as { thumbnail?: string; book?: { thumbnail?: string } };
    expect(url).toBe(listed.thumbnail ?? listed.book?.thumbnail);
    const q = new URL(`http://x${url}`).searchParams;
    expect(
      verifyThumbnailUrl(env.db, bookId, { u: q.get('u')!, v: q.get('v')!, s: q.get('s')! }),
    ).not.toBeNull();

    // Another library's id gives nothing; the ids are checked.
    const other = await request(env.app)
      .get(`/api/v1/cleanup/covers?library=nope&ids=${withCover}`)
      .set(auth)
      .expect(200);
    expect(other.body.covers).toEqual({ [withCover]: null });
    expect(other.body.books).toEqual({ [withCover]: null });
    await request(env.app).get(`/api/v1/cleanup/covers?ids=1`).set(auth).expect(400);
    await request(env.app)
      .get(`/api/v1/cleanup/covers?library=${lib}&ids=1,x`)
      .set(auth)
      .expect(400);
    const many = Array.from({ length: 201 }, (_, i) => i + 1).join(',');
    await request(env.app)
      .get(`/api/v1/cleanup/covers?library=${lib}&ids=${many}`)
      .set(auth)
      .expect(400);
    await request(env.app).get(`/api/v1/cleanup/covers?library=${lib}&ids=1`).expect(401);
  });

  it('looks 200 ids up through the index, never the library’s rows', async () => {
    const made = await makeCleanupEnv();
    env = made.env;
    await made.setup();
    const ids = Array.from({ length: 200 }, (_, i) => i + 1);
    expect(Object.keys(calibreCoverUrls(env.db, { id: 'u' }, env.libraryId(), ids))).toHaveLength(
      200,
    );
    const p = plan(
      env.db,
      `SELECT calibre_id, book_id FROM book_sources
       WHERE library_id = ? AND kind = 'calibre' AND calibre_id IN (${ids.map(() => '?').join(', ')})
         AND has_cover = 1 AND missing_at IS NULL`,
      'l',
      ...ids,
    );
    // Without INDEXED BY the planner picks the same index (so the hint in the code costs nothing).
    expect(p).toMatch(
      /SEARCH book_sources USING INDEX book_sources_calibre_id \(library_id=\? AND calibre_id=\?\)/,
    );
    expect(p).not.toMatch(/SCAN/);
  });
});

// --------------------------------------------------------------------- one run's own books

describe('one run’s own rows of the daily run’s lists', () => {
  const LIB = 'japanese-library';
  function seed(db: Database.Database) {
    const run = db.prepare(
      `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library_id)
       VALUES (?, 'schedule', 'on', 'done', 'done', 1, '{}', ?)`,
    );
    run.run(6, LIB);
    run.run(7, LIB);
    run.run(8, 'manga-library');
    db.prepare(
      `INSERT INTO calibre_arrival_pairs (pair_key, pair_id, source, library_id, created_at)
       VALUES ('p|books', 'p', 'books', ?, 1)`,
    ).run(LIB);
    const file = db.prepare(
      `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, outcome, run_id, facts_json, gone_at, calibre_id)
       VALUES ('p|books', ?, 1, 1, 1, 1, 'epub', ?, ?, ?, ?, ?)`,
    );
    const facts = (o: object) => JSON.stringify(o);
    file.run('a.epub', 'added', 7, facts({ title: 'A' }), null, 11);
    file.run('b.epub', 'better', 7, facts({ addedAs: { calibreId: 12 } }), null, 5);
    file.run('c.epub', 'better', 7, facts({}), null, 6);
    file.run('d.epub', 'better_review', 7, facts({}), null, 7);
    file.run('e.epub', 'identical', 7, facts({}), null, 8);
    file.run('f.epub', 'identical', 7, facts({}), 99, 8);
    file.run('g.epub', 'identical', 6, facts({}), null, 8);
    file.run('h.epub', 'failed', 7, facts({}), null, null);
    file.run('i.epub', 'not_imported', 7, facts({}), null, null);
    file.run('j.pdf', 'unreadable', 7, facts({}), null, null);
    file.run('k.epub', 'added', 6, facts({}), null, 13);
    const review = db.prepare(
      `INSERT INTO calibre_arrival_reviews (review_key, kind, run_id, created_at, decision, decided_at)
       VALUES (?, 'better_copy', ?, 0, ?, ?)`,
    );
    review.run('r1', 7, null, null);
    review.run('r2', 7, 'keep', 5);
    review.run('r3', 6, null, null);
  }
  const names = (page: { items: unknown[] }) =>
    (page.items as { rel_path: string }[]).map((r) => r.rel_path);

  it('gives the run’s rows only, in the list’s own row shape, and agrees with the run’s counts', () => {
    const db = freshDb();
    seed(db);
    const all = arrivalsList(db, 'added', 0, 50, LIB);
    const mine = arrivalsList(db, 'added', 0, 50, LIB, 7);
    expect(names(all).sort()).toEqual(['a.epub', 'b.epub', 'k.epub']);
    expect(names(mine)).toEqual(['a.epub', 'b.epub']);
    expect(mine.total).toBe(2);
    expect(Object.keys(mine.items[0] as object).sort()).toEqual(
      Object.keys(all.items[0] as object).sort(),
    );
    expect((mine.items[1] as { added_as: number }).added_as).toBe(12);

    // The same definition as run-detail's `outcomes` (this run's files, still there): each list's
    // total is the sum of the outcomes it holds; "new" and "added" share the better copies.
    const d = runDetail(db, 7)!;
    const sum = (...o: string[]) => o.reduce((n, k) => n + (d.outcomes[k] ?? 0), 0);
    const total = (list: string) => arrivalsList(db, list, 0, 50, LIB, 7).total;
    expect(total('identical')).toBe(sum('identical'));
    expect(total('identical')).toBe(1);
    expect(total('failed')).toBe(sum('failed'));
    expect(total('better')).toBe(sum('better', 'better_review'));
    expect(total('not_imported')).toBe(sum('not_imported', 'unreadable'));
    expect(total('duplicate')).toBe(0);
    expect(total('too_long')).toBe(0);
    expect(total('new') + total('added')).toBe(sum('new', 'added', 'better'));

    // Paged like the list without a run.
    expect(names(arrivalsList(db, 'not_imported', 1, 1, LIB, 7))).toEqual(['j.pdf']);

    // Every question the run left, answered or not (run-detail's newReview), with the choice.
    const questions = arrivalsList(db, 'reviews', 0, 50, LIB, 7);
    expect(questions.total).toBe(d.newReview);
    expect((questions.items as { decision: string | null }[]).map((r) => r.decision)).toEqual([
      null,
      'keep',
    ]);
    expect(arrivalsList(db, 'reviews', 0, 50, LIB).total).toBe(2);
  });

  it('has no rows for a run of another library or one that does not exist', () => {
    const db = freshDb();
    seed(db);
    expect(arrivalsList(db, 'added', 0, 50, 'manga-library', 7)).toEqual({ total: 0, items: [] });
    expect(arrivalsList(db, 'added', 0, 50, LIB, 99)).toEqual({ total: 0, items: [] });
    expect(() => arrivalsList(db, 'runs', 0, 50, LIB, 7)).toThrow(/not kept per run/);
    expect(RUN_LISTS).toContain('too_long');
  });

  it('reads only the run’s rows, in the index’s order (no sort)', () => {
    const db = freshDb();
    for (const list of RUN_LISTS.filter((l) => l !== 'reviews'))
      arrivalsList(db, list, 0, 50, null, 1);
    const p = plan(
      db,
      `SELECT id FROM calibre_arrival_files INDEXED BY calibre_arrival_files_run
       WHERE run_id = ? AND outcome IN (?, ?) AND gone_at IS NULL ORDER BY outcome, id LIMIT ? OFFSET ?`,
      7,
      'better',
      'better_review',
      50,
      0,
    );
    expect(p).toMatch(/USING INDEX calibre_arrival_files_run \(run_id=\? AND outcome=\?\)/);
    expect(p).not.toMatch(/TEMP B-TREE/);
  });

  it('the route takes run= and refuses a run that is no number', async () => {
    const made = await makeCleanupEnv();
    env = made.env;
    await made.setup();
    const lib = env.libraryId();
    env.cleanupDb
      .prepare(
        `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library_id)
         VALUES (7, 'schedule', 'on', 'done', 'done', 1, '{}', ?)`,
      )
      .run(lib);
    const file = env.cleanupDb.prepare(
      `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, outcome, run_id)
       VALUES ('p', ?, 1, 1, 1, 1, 'epub', 'identical', ?)`,
    );
    file.run('mine.epub', 7);
    file.run('older.epub', null);
    const auth = { Authorization: `Bearer ${env.userToken()}` };
    const res = await request(env.app)
      .get('/api/v1/cleanup/arrivals/lists/identical?run=7')
      .set(auth)
      .expect(200);
    expect(res.body.total).toBe(1);
    expect(res.body.items.map((r: { rel_path: string }) => r.rel_path)).toEqual(['mine.epub']);
    await request(env.app)
      .get('/api/v1/cleanup/arrivals/lists/identical?run=x')
      .set(auth)
      .expect(400);
    await request(env.app).get('/api/v1/cleanup/arrivals/lists/runs?run=7').set(auth).expect(404);
  });
});

describe('the audiobooks’ daily run: another run’s rows', () => {
  function stage7(db: Database.Database, lib = JAPANESE_AUDIO) {
    return new AudioStage7({
      db,
      aiSettings: () => structuredClone(DEFAULT_AI_SETTINGS),
      roots: { torrents: '/none', library: '/none', media: null },
      lock: new DiskLock(5),
      reanalyse: () => undefined,
      abs: () => null,
      timeZone: 'UTC',
      library: lib,
    } as ConstructorParameters<typeof AudioStage7>[0]);
  }

  it('lists the named run’s rows; a run of the other library has none', () => {
    const db = freshDb();
    audioRun(db, 3, 'japanese');
    audioRun(db, 4, 'japanese');
    audioRun(db, 5, 'english');
    const put = db.prepare(
      `INSERT INTO audio_arrivals (run_id, unit_key, name, outcome) VALUES (?, ?, ?, ?)`,
    );
    put.run(3, 'u1', '古い本', 'new');
    put.run(4, 'u2', '新しい本', 'new');
    put.run(4, 'u3', '写し', 'identical');
    put.run(5, 'en:u4', 'English', 'new');
    const s = stage7(db);
    const of = (run: number | null, list = 'new') =>
      (s.list(list, { run }).items as { unit_key: string }[]).map((r) => r.unit_key);
    expect(of(3)).toEqual(['u1']);
    expect(of(4)).toEqual(['u2']);
    expect(of(4, 'identical')).toEqual(['u3']);
    expect(s.list('new', { run: 4 }).total).toBe(1);
    expect(s.list('new', { run: 5 })).toEqual({ total: 0, items: [] });
    expect(s.list('new', { run: 99 })).toEqual({ total: 0, items: [] });
    // Without a run: the last run's rows, as before (none has run through this stage here).
    expect(of(null)).toEqual([]);
  });

  it('the route takes run=', async () => {
    const made = await makeCleanupEnv({ audio: {} });
    env = made.env;
    await made.setup();
    const auth = { Authorization: `Bearer ${env.userToken()}` };
    await request(env.app)
      .get('/api/v1/cleanup/audio/arrivals?list=new&run=4')
      .set(auth)
      .expect(200);
    await request(env.app)
      .get('/api/v1/cleanup/audio/arrivals?list=new&run=x')
      .set(auth)
      .expect(400);
  });
});

// --------------------------------------------------------------- covers from Audiobookshelf

describe('an audiobook’s cover from Audiobookshelf', () => {
  const ABS = { baseUrl: 'http://abs.test/', apiKey: 'secret-key', timeoutMs: 3_600_000 };

  function covers(db: Database.Database, abs: ReturnType<typeof fakeAbs>, now = () => 0) {
    return new AbsCovers({
      db,
      lib: JAPANESE_AUDIO,
      abs: () => ABS,
      mediaFolder: () => '/audiobooks',
      fetchImpl: abs.fetchImpl,
      now,
    });
  }

  it('finds the book by its item, its folder or its recording, and passes the picture on', async () => {
    const db = freshDb();
    ledger(db, 'japanese', 'japanese/著者/本A', 'u:a');
    ledger(db, 'japanese', 'japanese/著者/本B', 'u:b');
    ledger(db, 'english', 'english/Author/Book', 'en:u:c');
    const abs = fakeAbs({
      [ITEM_A]: { type: 'image/jpeg', body: 'AAA' },
      [ITEM_C]: { type: 'image/png; charset=binary', body: 'CCC' },
    });
    const c = covers(db, abs);

    expect(await c.cover({ unitKey: 'u:a' })).toEqual({
      type: 'image/jpeg',
      bytes: Buffer.from('AAA'),
    });
    expect(await c.cover({ folder: 'japanese/著者/本A/' })).toEqual({
      type: 'image/jpeg',
      bytes: Buffer.from('AAA'),
    });
    expect((await c.cover({ itemId: ITEM_C }))!.type).toBe('image/png');
    // A book Audiobookshelf has no cover for, a recording that is no library book, another
    // library's folder, a folder Audiobookshelf has no item at: none.
    expect(await c.cover({ unitKey: 'u:b' })).toBeNull();
    expect(await c.cover({ unitKey: 'u:nobody' })).toBeNull();
    expect(await c.cover({ unitKey: 'en:u:c' })).toBeNull();
    expect(await c.cover({ folder: 'english/Author/Book' })).toBeNull();
    expect(await c.cover({ folder: 'japanese/著者/ない本' })).toBeNull();
    expect(await c.cover({ folder: '../etc' })).toBeNull();
    expect(await c.cover({ itemId: '../../users' })).toBeNull();

    // The item list was asked once for all of them; every request was a GET with the key.
    expect(abs.calls.filter((x) => x.url.includes('/libraries/lib-ja/items'))).toHaveLength(1);
    expect(abs.calls.filter((x) => x.url.endsWith('/api/libraries'))).toHaveLength(1);
    expect(new Set(abs.calls.map((x) => x.method))).toEqual(new Set(['GET']));
    expect(new Set(abs.calls.map((x) => x.auth))).toEqual(new Set(['Bearer secret-key']));
    // The cover file as it is: Audiobookshelf resizes and stores nothing for us.
    expect(abs.calls.find((x) => x.url.includes('/cover'))!.url).toBe(
      `http://abs.test/api/items/${ITEM_A}/cover?raw=1`,
    );
  });

  it('a book a daily run built is found by the item the run recorded', async () => {
    const db = freshDb();
    audioRun(db, 4, 'japanese');
    db.prepare(
      `INSERT INTO audio_arrival_books (run_id, unit_key, copy_key, area, state, folder, base_folder, author, title, notes_json, files, pdfs, metadata, design, abs_item_id, library)
       VALUES (4, 'u:new', 'c', 'main', 'built', 'japanese/著者/新刊', 'japanese/著者/新刊', '著者', '新刊', '[]', 1, 0, ?, 'J', ?, 'japanese')`,
    ).run(Buffer.from('{}'), ITEM_C);
    const abs = fakeAbs({ [ITEM_C]: { type: 'image/webp', body: 'W' } });
    expect((await covers(db, abs).cover({ unitKey: 'u:new' }))!.type).toBe('image/webp');
    expect(abs.calls.map((x) => new URL(x.url).pathname)).toEqual([`/api/items/${ITEM_C}/cover`]);
  });

  it('asks Audiobookshelf for its items again when they are old or a daily run started or ended', async () => {
    const db = freshDb();
    ledger(db, 'japanese', 'japanese/著者/本A', 'u:a');
    const abs = fakeAbs({ [ITEM_A]: { type: 'image/jpeg', body: 'A' } });
    let t = 0;
    const c = covers(db, abs, () => t);
    const lists = () => abs.calls.filter((x) => x.url.includes('/items?')).length;
    await c.cover({ unitKey: 'u:a' });
    await c.cover({ unitKey: 'u:a' });
    expect(lists()).toBe(1);
    t = ITEMS_MAX_AGE_MS + 1;
    await c.cover({ unitKey: 'u:a' });
    expect(lists()).toBe(2);
    audioRun(db, 9, 'japanese', 'running');
    await c.cover({ unitKey: 'u:a' });
    expect(lists()).toBe(3);
    db.prepare(`UPDATE audio_arrival_runs SET state = 'done' WHERE id = 9`).run();
    // The run moved the book: the ledger is read again with the items.
    db.prepare(`UPDATE audio_library_books SET folder = 'japanese/著者/本B'`).run();
    expect(await c.cover({ unitKey: 'u:a' })).toBeNull();
    expect(lists()).toBe(4);
  });

  it('answers only a picture, and says so when Audiobookshelf can’t be asked', async () => {
    const page = fakeAbs({ [ITEM_A]: { type: 'text/html', body: '<script>' } });
    expect(await fetchAbsCover({ ...ABS, fetchImpl: page.fetchImpl }, ITEM_A)).toBeNull();
    const down = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;
    await expect(fetchAbsCover({ ...ABS, fetchImpl: down }, ITEM_A)).rejects.toThrow(
      /can't be reached/,
    );
    const db = freshDb();
    const unset = new AbsCovers({
      db,
      lib: ENGLISH_AUDIO,
      abs: () => null,
      mediaFolder: () => '/audiobooks',
    });
    await expect(unset.cover({ itemId: ITEM_A })).rejects.toThrow(/not set/);
  });

  it('the cover request can only send GET, and reads through the two indexes', () => {
    const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const src = strip(fs.readFileSync(path.join(SRC, 'cleanup', 'audio', 'abs-covers.ts'), 'utf8'));
    expect(src.match(/method: '[A-Z]+'/g)).toEqual(["method: 'GET'"]);
    expect(src).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b|body:/);
    expect(src).not.toMatch(/\b(INSERT|UPDATE|REPLACE)\b|DELETE FROM/);
    const db = freshDb();
    expect(
      plan(
        db,
        `SELECT abs_item_id, folder FROM audio_arrival_books INDEXED BY audio_arrival_books_unit
         WHERE unit_key = ? AND library = ? AND state = 'built' ORDER BY id DESC LIMIT 1`,
        'u',
        'japanese',
      ),
    ).toMatch(/USING INDEX audio_arrival_books_unit \(unit_key=\?\)/);
    expect(
      plan(
        db,
        `SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS last, COALESCE(SUM(state = 'running'), 0) AS running
         FROM audio_arrival_runs WHERE library = ?`,
        'japanese',
      ),
    ).toMatch(/USING COVERING INDEX audio_arrival_runs_library \(library=\?\)/);
  });

  it('the route streams the picture with its type, 404 without one, and never shows the key', async () => {
    const abs = fakeAbs({ [ITEM_A]: { type: 'image/jpeg', body: 'JPEGBYTES' } });
    const made = await makeCleanupEnv({ audio: { fetchImpl: abs.fetchImpl } });
    env = made.env;
    await made.setup();
    const auth = { Authorization: `Bearer ${env.userToken()}` };
    ledger(env.cleanupDb, 'japanese', 'japanese/著者/本A', 'u:a');
    ledger(env.cleanupDb, 'japanese', 'japanese/著者/本B', 'u:b');

    // Not set up: refused, saying what is missing.
    const refused = await request(env.app)
      .get('/api/v1/cleanup/audio/cover?unit=u:a')
      .set(auth)
      .expect(409);
    expect(JSON.stringify(refused.body)).toMatch(/address and API key are not set/);

    updateSettings(env.cleanupDb, {
      audiobooks: { ...getSettings(env.cleanupDb).audiobooks, absUrl: 'http://abs.test' },
    });
    env.service.secrets.put('absApiKey', 'secret-key');

    const ok = await request(env.app)
      .get(`/api/v1/cleanup/audio/cover?unit=${encodeURIComponent('u:a')}`)
      .set(auth)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(ok.headers['content-type']).toMatch(/^image\/jpeg/);
    expect(ok.headers['cache-control']).toBe('private, max-age=3600');
    expect((ok.body as Buffer).toString()).toBe('JPEGBYTES');
    expect(JSON.stringify(ok.headers)).not.toContain('secret-key');

    const none = await request(env.app)
      .get('/api/v1/cleanup/audio/cover?unit=u:b')
      .set(auth)
      .expect(404);
    expect(JSON.stringify(none.body)).not.toContain('secret-key');
    await request(env.app).get('/api/v1/cleanup/audio/cover?unit=u:nobody').set(auth).expect(404);
    await request(env.app).get('/api/v1/cleanup/audio/cover').set(auth).expect(400);
    await request(env.app).get('/api/v1/cleanup/audio/cover?unit=u:a').expect(401);
  });
});

// ------------------------------------------------------------------------------ the setting

describe('the setting "Open the working stage by itself"', () => {
  it('starts on, is saved, and a save that leaves it out keeps it', () => {
    const db = freshDb();
    expect(DEFAULT_SETTINGS.arrivals.openWorkingStage).toBe(true);
    expect(getSettings(db).arrivals.openWorkingStage).toBe(true);
    updateSettings(db, { arrivals: { ...getSettings(db).arrivals, openWorkingStage: false } });
    expect(getSettings(db).arrivals.openWorkingStage).toBe(false);
    // The settings page of before sends the group without it.
    const { openWorkingStage: _left, ...old } = getSettings(db).arrivals;
    updateSettings(db, { arrivals: { ...old, settleMinutes: 45 } });
    expect(getSettings(db).arrivals).toMatchObject({ openWorkingStage: false, settleMinutes: 45 });
    expect(() =>
      updateSettings(db, {
        arrivals: { ...getSettings(db).arrivals, openWorkingStage: 'yes' as unknown as boolean },
      }),
    ).toThrow(/on or off/);
  });
});
