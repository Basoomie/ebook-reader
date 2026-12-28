/**
 * What the cleanup page's audiobook rows show of the library (2026-12-27), reading only: each
 * row's page in Audiobookshelf, the library book of each compared copy (its cover), and the
 * recording the library already has beside a better copy. Through the real routes, with a
 * stand-in Audiobookshelf.
 */
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AbsCovers, ITEMS_MAX_AGE_MS, LINKS_WAIT_MS } from '../src/cleanup/audio/abs-covers';
import { JAPANESE_AUDIO } from '../src/cleanup/audio/library';
import { LibraryFolders, TWIN_SQL, UNIT_FILES_SQL } from '../src/cleanup/audio/library-folders';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';
import { makeTempDir } from './helpers/spawn-server';

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const PAGE = (n: number) => `http://abs.test/item/${id(n)}`;

let env: CleanupEnv | null = null;
const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await env?.close();
  env = null;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** Audiobookshelf's items by folder; `gate` holds its answers back. */
function fakeAbs(items: Record<string, string>, gate?: Promise<unknown>) {
  const calls: { path: string; method: string }[] = [];
  const state = { items, down: false };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const p = new URL(String(input)).pathname;
    calls.push({ path: p, method: init?.method ?? 'GET' });
    await gate;
    if (state.down) throw new Error('connect ECONNREFUSED');
    const of = (top: string) =>
      Object.entries(state.items)
        .filter(([f]) => f.startsWith(`${top}/`))
        .map(([f, itemId]) => ({ id: itemId, relPath: f.slice(top.length + 1) }));
    const body =
      p === '/api/libraries'
        ? {
            libraries: ['japanese', 'japanese-generated'].map((t) => ({
              id: t,
              folders: [{ fullPath: `/audiobooks/${t}` }],
            })),
          }
        : { results: of(p.split('/')[3]) };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, state, fetchImpl };
}

let inode = 100;
/** A download, and (with `library`) the library file that is the same file. */
function file(db: Database.Database, rel: string, library?: string): number {
  const ino = ++inode;
  const put = db.prepare(
    `INSERT INTO audio_files (library, root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink, first_seen_at, seen_at)
     VALUES ('japanese', ?, ?, 'm4b', 'audio', 1, 1, 53, ?, 2, 1, 1)`,
  );
  if (library) put.run('library', library, ino);
  return Number(put.run('torrents', rel, ino).lastInsertRowid);
}

function book(
  db: Database.Database,
  folder: string,
  unit: string,
  files: number[] = [],
  ai = false,
) {
  return Number(
    db
      .prepare(
        `INSERT INTO audio_library_books (library, folder, base_folder, area, origin_ref, unit_key, files_json, metadata, decided, updated_at)
         VALUES ('japanese', ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        folder,
        folder,
        ai ? 'ai' : 'main',
        `b:${folder}`,
        unit,
        JSON.stringify(files.map((fileId) => ({ fileId, name: 'x.m4b' }))),
        Buffer.from('{}'),
        Buffer.from('{}'),
      ).lastInsertRowid,
  );
}

function copy(db: Database.Database, key: string, files: number[], seconds = 29_520): number {
  return Number(
    db
      .prepare(
        `INSERT INTO audio_dup_copies (analysis_id, copy_key, book_key, kind, file_ids, name, seconds)
         VALUES ('an', ?, ?, 'file', ?, ?, ?)`,
      )
      .run(key, key, JSON.stringify(files), `name of ${key}`, seconds).lastInsertRowid,
  );
}

const progress = (db: Database.Database, stage: number, value: object) =>
  db
    .prepare('UPDATE audio_stages SET progress_json = ? WHERE stage = ?')
    .run(JSON.stringify(value), stage);

async function app(abs: ReturnType<typeof fakeAbs>, connected = true) {
  const dir = makeTempDir('rows');
  dirs.push(dir);
  const roots = { torrents: path.join(dir, 't'), library: path.join(dir, 'l'), media: null };
  fs.mkdirSync(roots.torrents);
  fs.mkdirSync(roots.library);
  const made = await makeCleanupEnv({
    audio: { fetchImpl: abs.fetchImpl, roots, calibre: () => null },
  });
  env = made.env;
  await made.setup();
  const db = env.cleanupDb;
  if (connected) {
    updateSettings(db, {
      audiobooks: { ...getSettings(db).audiobooks, absUrl: 'http://abs.test' },
    });
    env.service.secrets.put('absApiKey', 'secret-key');
  }
  const auth = { Authorization: `Bearer ${env.userToken()}` };
  const get = async (url: string) =>
    (await request(env!.app).get(`/api/v1/cleanup/audio/${url}`).set(auth).expect(200)).body as {
      total: number;
      items: Record<string, any>[];
    };
  return { db, get };
}

describe('“Open in Audiobookshelf” on the audiobook rows', () => {
  it('every list of library books carries each book’s page; a book it does not have has none', async () => {
    const abs = fakeAbs({
      'japanese/著者/本A': id(1),
      'japanese/著者/本B 新': id(2),
      'japanese-generated/AI本': id(3),
    });
    const { db, get } = await app(abs);
    const a = book(db, 'japanese/著者/本A', 'u:a');
    const b = book(db, 'japanese/著者/本B 新', 'u:b');
    book(db, 'japanese-generated/AI本', 'u:ai', [], true);
    db.prepare(
      `INSERT INTO audio_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library)
       VALUES (4, 'schedule', 'on', 'done', 'done', 1, '{}', 'japanese')`,
    ).run();
    const change = db.prepare(
      `INSERT INTO audio_library_changes (run_id, book_id, state, folder_from, folder_to, fields_json, user_fields_json,
         conflicts_json, renames_json, reviews_json, abs_item_id, created_at)
       VALUES (4, ?, ?, ?, ?, '[]', '[]', '[]', '[]', '[{"kind":"x","text":"y"}]', ?, 1)`,
    );
    change.run(a, 'review', 'japanese/著者/本A', null, null);
    change.run(b, 'applied', 'japanese/著者/本B', 'japanese/著者/本B 新', null);
    change.run(a, 'planned', 'japanese/著者/消えた', 'japanese/著者/本A', null);
    change.run(a, 'planned', 'japanese/著者/記録', null, id(9));
    const links = (r: { items: Record<string, any>[] }) => r.items.map((x) => x.absItemUrl);

    const changes = await get('arrivals?list=library_changes&run=4');
    expect(Object.fromEntries(changes.items.map((x) => [x.folderFrom, x.absItemUrl]))).toEqual({
      'japanese/著者/本A': PAGE(1),
      'japanese/著者/本B': PAGE(2), // moved: where it is now
      'japanese/著者/消えた': null, // not moved yet, and not in Audiobookshelf
      'japanese/著者/記録': PAGE(9), // the item the run recorded
    });
    expect(links(await get('arrivals?list=library_review&run=4'))).toHaveLength(4);

    const arrival = db.prepare(
      `INSERT INTO audio_arrivals (run_id, unit_key, name, outcome) VALUES (4, ?, ?, 'new')`,
    );
    arrival.run('u:a', '1');
    arrival.run('u:ai', '2');
    arrival.run('u:nobody', '3');
    expect(links(await get('arrivals?list=new&run=4'))).toEqual([PAGE(1), PAGE(3), null]);

    const pair = db.prepare(
      `INSERT INTO audio_ebook_preview (library, book_id, folder_from, fields_json, reviews_json, created_at)
       VALUES ('japanese', ?, ?, '[]', '[]', 1)`,
    );
    pair.run(a, 'japanese/著者/本A');
    expect(links(await get('ebooks?list=preview'))).toEqual([PAGE(1)]);

    // A search's rows carry their links too, and the answer still says which search it is.
    const q = encodeURIComponent('消えた');
    const found = await get(`arrivals?list=library_changes&run=4&q=${q}`);
    expect(found).toMatchObject({ total: 1, q: '消えた' });
    expect(found.items[0]).toMatchObject({ folderFrom: 'japanese/著者/消えた', absItemUrl: null });
    const kept = await get(`arrivals?list=library_changes&run=4&q=${encodeURIComponent('記録')}`);
    expect(links(kept)).toEqual([PAGE(9)]);

    expect(new Set(abs.calls.map((c) => c.method))).toEqual(new Set(['GET']));
  });

  it('a book in the downloads has the cover and page of the library book made of it', async () => {
    const abs = fakeAbs({ 'japanese/著者/本A': id(1) });
    const { db, get } = await app(abs);
    book(db, 'japanese/著者/本A', 'u:a');
    const linked = file(db, '落/1.m4b', '著者/本A/Disc 1/1.m4b');
    const loose = file(db, '他/1.m4b');
    progress(db, 2, { analysisId: 'b2', phase: 'done' });
    for (const [rel, f] of [
      ['落', linked],
      ['他', loose],
    ] as const) {
      const r = db
        .prepare(
          `INSERT INTO audio_books (analysis_id, book_key, root, unit_rel_path, unit_kind, source, name_raw, file_count, multi_class)
           VALUES ('b2', ?, 'torrents', ?, 'folder', 'x', ?, 1, 'parts')`,
        )
        .run(rel, rel, rel);
      db.prepare('INSERT INTO audio_book_files (book_id, file_id, position) VALUES (?, ?, 0)').run(
        r.lastInsertRowid,
        f,
      );
    }
    const rows = await get('books?list=parts');
    expect(
      Object.fromEntries(rows.items.map((x) => [x.unit_rel_path, [x.absFolder, x.absItemUrl]])),
    ).toEqual({ 落: ['japanese/著者/本A', PAGE(1)], 他: [null, null] });
  });

  it('a recording grouped anew since its book was built finds it through its files', async () => {
    const abs = fakeAbs({ 'japanese/著者/本A': id(1) });
    const { db, get } = await app(abs);
    book(db, 'japanese/著者/本A', 'u:before');
    copy(db, 'other', [file(db, 'x/1.m4b')]);
    copy(db, 'same', [file(db, 'y/1.m4b', '著者/本A/1.m4b')]);
    copy(db, 'loose', [file(db, 'z/1.m4b')]);
    progress(db, 3, { analysisId: 'an', phase: 'done' });
    progress(db, 4, { analysisId: 'on', phase: 'done' });
    const unit = db.prepare(
      `INSERT INTO audio_online_units (library, analysis_id, unit_key, copy_keys, book_keys, name, kind, state, class, inputs_json, updated_at)
       VALUES ('japanese', 'on', ?, ?, '[]', ?, 'lookup', 'decided', 'auto', '{}', 1)`,
    );
    unit.run('u:now', '["other","same"]', 'a');
    unit.run('u:download', '["loose"]', 'b');
    db.prepare(
      `INSERT INTO audio_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library)
       VALUES (4, 'schedule', 'on', 'done', 'done', 1, '{}', 'japanese')`,
    ).run();
    for (const key of ['u:now', 'u:download'])
      db.prepare(
        `INSERT INTO audio_arrivals (run_id, unit_key, name, outcome) VALUES (4, ?, 'x', 'new')`,
      ).run(key);
    const rows = await get('arrivals?list=new&run=4');
    expect(Object.fromEntries(rows.items.map((x) => [x.unit_key, x.absItemUrl]))).toEqual({
      'u:now': PAGE(1),
      'u:download': null,
    });
  });

  it('the lists answer without links while Audiobookshelf is not set up or is down', async () => {
    const abs = fakeAbs({ 'japanese/著者/本A': id(1) });
    const { db, get } = await app(abs, false);
    const a = book(db, 'japanese/著者/本A', 'u:a');
    db.prepare(
      `INSERT INTO audio_ebook_preview (library, book_id, folder_from, fields_json, reviews_json, created_at)
       VALUES ('japanese', ?, 'japanese/著者/本A', '[]', '[]', 1)`,
    ).run(a);
    expect((await get('ebooks?list=preview')).items[0].absItemUrl).toBeNull();
    expect(abs.calls).toEqual([]);

    updateSettings(db, {
      audiobooks: { ...getSettings(db).audiobooks, absUrl: 'http://abs.test' },
    });
    env!.service.secrets.put('absApiKey', 'secret-key');
    abs.state.down = true;
    expect((await get('ebooks?list=preview')).items[0].absItemUrl).toBeNull();
    abs.state.down = false;
    expect((await get('ebooks?list=preview')).items[0].absItemUrl).toBe(PAGE(1));
  });
});

describe('how long a list waits for Audiobookshelf', () => {
  const covers = (db: Database.Database, abs: ReturnType<typeof fakeAbs>, now: () => number) =>
    new AbsCovers({
      db,
      lib: JAPANESE_AUDIO,
      abs: () => ({ baseUrl: 'http://abs.test/', apiKey: 'k', timeoutMs: 3_600_000 }),
      mediaFolder: () => '/audiobooks',
      fetchImpl: abs.fetchImpl,
      now,
    });
  const ref = { folder: 'japanese/著者/本A' };

  it('gives up on a silent Audiobookshelf after the limit, and uses the answer once it is there', async () => {
    const { db } = await app(fakeAbs({}));
    let open = () => undefined as void;
    const gate = new Promise<void>((r) => (open = r));
    const abs = fakeAbs({ 'japanese/著者/本A': id(1) }, gate);
    let now = 0;
    const c = covers(db, abs, () => now);
    vi.useFakeTimers();
    const first = c.itemUrls([ref, null]);
    await vi.advanceTimersByTimeAsync(LINKS_WAIT_MS);
    expect(await first).toEqual([null, null]);
    // The next list doesn't wait those seconds again: the reading began long enough ago.
    now = LINKS_WAIT_MS;
    const second = c.itemUrls([ref]);
    await vi.advanceTimersByTimeAsync(0);
    expect(await second).toEqual([null]);
    vi.useRealTimers();
    open();
    expect(await c.itemUrls([ref])).toEqual([PAGE(1)]);
  });

  it('an old list is used while the new one is read, never waited for', async () => {
    const { db } = await app(fakeAbs({}));
    let now = 0;
    const abs = fakeAbs({ 'japanese/著者/本A': id(1) });
    const c = covers(db, abs, () => now);
    c.warm();
    expect(await c.itemUrls([ref])).toEqual([PAGE(1)]);
    const asked = abs.calls.length;
    c.warm(); // read already: nothing is asked again
    expect(abs.calls).toHaveLength(asked);
    abs.state.items = { 'japanese/著者/本A': id(2) };
    now = ITEMS_MAX_AGE_MS + 1;
    expect(await c.itemUrls([ref])).toEqual([PAGE(1)]);
    // The list it asked for meanwhile serves the next one (itemId waits for that same reading).
    const opts = { baseUrl: 'http://abs.test', apiKey: 'k', timeoutMs: 3_600_000 };
    await c.itemId(ref, { ...opts, fetchImpl: abs.fetchImpl });
    expect(await c.itemUrls([ref])).toEqual([PAGE(2)]);
  });
});

describe('“Same recording twice?” and “A better copy”', () => {
  it('each copy names the library book made of it (its cover); one only in the downloads none', async () => {
    const { db, get } = await app(fakeAbs({}));
    book(db, 'japanese/著者/本A', 'u:a');
    const aiFile = file(db, 'AI/3.mp3');
    book(db, 'japanese-generated/AI本', 'u:ai', [aiFile], true);
    const ids = [
      copy(db, 'k1', [file(db, 'd/1.m4b', '著者/本A/1.m4b')]),
      copy(db, 'k2', [file(db, 'd/2.m4b')]),
      copy(db, 'k3', [aiFile]),
    ];
    progress(db, 3, { analysisId: 'an', phase: 'done' });
    db.prepare(
      `INSERT INTO audio_dup_groups (id, analysis_id, group_key, kind, first_test, tests_json, members, outcome)
       VALUES (1, 'an', 'g', 'group', 'title', '[]', 3, 'review')`,
    ).run();
    ids.forEach((c, i) =>
      db
        .prepare(
          `INSERT INTO audio_dup_members (group_id, copy_id, rank, role) VALUES (1, ?, ?, 'review')`,
        )
        .run(c, i),
    );
    const r = await get('dups?list=review');
    expect(r.items[0].copies.map((c: { absFolder: string | null }) => c.absFolder)).toEqual([
      'japanese/著者/本A',
      null,
      'japanese-generated/AI本',
    ]);
  });

  it('a better copy comes with both recordings, the library’s with its page', async () => {
    const abs = fakeAbs({ 'japanese/著者/本A': id(1) });
    const { db, get } = await app(abs);
    book(db, 'japanese/著者/本A', 'u:a');
    copy(db, 'new', [file(db, 'n/new.m4b')], 29_520);
    copy(db, 'have', [file(db, 'o/old.mp3', '著者/本A/old.mp3')], 29_640);
    progress(db, 3, { analysisId: 'an', phase: 'done' });
    const review = db.prepare(
      `INSERT INTO audio_arrival_reviews (library, review_key, kind, title, detail_json, first_run_id, last_run_id)
       VALUES ('japanese', ?, ?, ?, ?, 1, 1)`,
    );
    review.run('b1', 'better_copy', '本A', '{"arrivals":["new"],"linked":["have"],"link":[]}');
    review.run('b2', 'better_copy', '本Z', '{"arrivals":["gone"],"linked":["gone too"]}');
    review.run('a1', 'archive', 'x.zip', '{}');
    const items = Object.fromEntries(
      (await get('arrivals?list=review')).items.map((r) => [r.title, r]),
    );
    const { recordings } = items['本A'];
    expect(recordings.new).toMatchObject([
      { key: 'new', seconds: 29_520, paths: ['torrents/n/new.m4b'], absFolder: null },
    ]);
    expect(recordings.have).toMatchObject([
      { key: 'have', seconds: 29_640, absFolder: 'japanese/著者/本A', absItemUrl: PAGE(1) },
    ]);
    // Copies the last comparison no longer has: the card shows the new recording alone, as before.
    expect(items['本Z'].recordings).toEqual({ new: [], have: [] });
    expect(items['x.zip'].recordings).toBeUndefined();
    // The same rows in the step's list name the library's book.
    db.prepare(
      `INSERT INTO audio_arrival_runs (id, trigger, mode, state, phase, started_at, progress_json, library)
       VALUES (4, 'schedule', 'on', 'done', 'done', 1, '{}', 'japanese')`,
    ).run();
    db.prepare(
      `INSERT INTO audio_arrivals (run_id, unit_key, name, outcome, detail_json)
       VALUES (4, 'u:n', '本A', 'better', '{"arrivals":["new"],"linked":["have"]}')`,
    ).run();
    expect((await get('arrivals?list=better&run=4')).items[0]).toMatchObject({
      absFolder: 'japanese/著者/本A',
      absItemUrl: PAGE(1),
    });
  });

  it('a copy’s book is found through the indexes, and nothing here writes', async () => {
    const { db } = await app(fakeAbs({}));
    const plan = (sql: string, ...a: unknown[]) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...a) as { detail: string }[])
        .map((r) => r.detail)
        .join(' | ');
    expect(plan(TWIN_SQL, 1, 'japanese')).toMatch(
      /SEARCH t USING INTEGER PRIMARY KEY.*SEARCH l USING INDEX audio_files_inode \(dev=\? AND ino=\?\)/,
    );
    const units = plan(UNIT_FILES_SQL, 'a', 'b', 'u');
    expect(units).toMatch(/SEARCH u USING INDEX \S+ \(analysis_id=\? AND unit_key=\?\)/);
    expect(units).toMatch(/SEARCH c USING INDEX \S+ \(analysis_id=\? AND copy_key=\?\)/);
    expect(
      plan('SELECT 1 FROM audio_library_books WHERE folder = ? AND library = ?', 'f', 'l'),
    ).toMatch(/\(folder=\?\)/);
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'cleanup', 'audio', 'library-folders.ts'),
      'utf8',
    );
    expect(src).not.toMatch(/\b(INSERT|UPDATE|REPLACE|DELETE)\b/);
    expect(new LibraryFolders(db, JAPANESE_AUDIO).of([])).toBeNull();
  });
});
