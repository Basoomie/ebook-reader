/**
 * The book named on rows that record only its Calibre number (src/cleanup/book-names.ts,
 * 2026-12-27): "Books added in Calibre, not by the daily run" and an opened batch.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';

let env: CleanupEnv;
let lib: string;
let auth: Record<string, string>;
const id: Record<string, number> = {};
const uuid: Record<string, string> = {};

const get = async (path: string) =>
  (await request(env.app).get(`/api/v1${path}`).set(auth).expect(200)).body;

beforeAll(async () => {
  const made = await makeCleanupEnv();
  env = made.env;
  id.here = await env.lib.addBook({ title: '今ある本', authors: ['甲', '乙'], publisher: '社' });
  id.removed = await env.lib.addBook({ title: '消した本', authors: ['丙'] });
  id.moved = await env.lib.addBook({ title: '移した本', authors: ['丁'] });
  await made.setup();
  lib = env.libraryId();
  // Where the book of the old number is today, for its cover and its link.
  names.old.now = { library_id: lib, calibre_id: id.moved };
  auth = { Authorization: `Bearer ${env.userToken()}` };
  for (const r of env.db.prepare('SELECT calibre_id, calibre_uuid FROM book_sources').all() as {
    calibre_id: number;
    calibre_uuid: string;
  }[])
    for (const k of Object.keys(id)) if (id[k] === r.calibre_id) uuid[k] = r.calibre_uuid;
  env.db.prepare('UPDATE book_sources SET missing_at = 1 WHERE calibre_id = ?').run(id.removed);
  Object.assign(id, { old: 901, comic: 902, nobody: 903 });
  Object.assign(uuid, { old: 'u-old', comic: 'u-comic', nobody: 'u-nobody' });

  const c = env.cleanupDb;
  const known = c.prepare(
    `INSERT OR REPLACE INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at, run_id)
     VALUES (?, ?, ?, 'hand', ?, 3)`,
  );
  Object.keys(id).forEach((k, i) => known.run(lib, id[k], uuid[k], 100 - i));
  c.prepare(
    `INSERT INTO calibre_format_books (library_id, calibre_uuid, calibre_id, run, title, authors_json, state, updated_at)
     VALUES (?, 'u-comic', 902, 1, '漫画の圧縮', '["戊"]', 'listed', 1)`,
  ).run(lib);

  const batch = c.prepare(
    `INSERT INTO batches (id, stage, kind, library_id, state, created_at, updated_at, item_count)
     VALUES (?, ?, 'apply', ?, 'applied', ?, 1, 1)`,
  );
  const change = c.prepare(
    `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
       source, evidence_json, class, state, analysis_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'null', '"x"', 'rules', ?, 'auto', 'applied', 'a', 0, 0)`,
  );
  const item = c.prepare(
    `INSERT INTO batch_items (batch_id, change_id, position, state, updated_at) VALUES (?, ?, ?, 'written', 1)`,
  );
  const add = (b: string, stage: number, library: string, k: string, i: number, ev = {}) => {
    const row = change.run(
      stage,
      library,
      id[k],
      uuid[k],
      stage === 1 ? 'book' : 'publisher',
      JSON.stringify(ev),
    );
    item.run(b, row.lastInsertRowid, i);
    return row.lastInsertRowid;
  };
  batch.run('b2', 2, lib, 1);
  Object.keys(id).forEach((k, i) => add('b2', 2, lib, k, i));
  batch.run('b1', 1, lib, 2);
  add('b1', 1, lib, 'removed', 0, {
    removed: {
      calibreId: id.removed,
      uuid: uuid.removed,
      title: '消した本',
      tags: [],
      formats: [],
    },
    kept: { calibreId: id.here, uuid: uuid.here, title: '今ある本', tags: [], formats: [] },
  });
  // A batch of another library whose change follows its book, which moved here since.
  batch.run('b3', 2, 'other-library', 3);
  const m = add('b3', 2, lib, 'moved', 0);
  c.prepare(
    `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
       to_library_id, to_calibre_id, to_uuid, state, moved_at)
     VALUES (?, 'b3', ?, 901, 'u-old', ?, ?, ?, 'moved', 1)`,
  ).run(m, lib, lib, id.moved, uuid.moved);
});

afterAll(() => env.close());

const names = {
  here: { title: '今ある本', authors: ['甲', '乙'], publisher: '社' },
  // A copy the cleanup removed is still in the reader's index.
  removed: { title: '消した本', authors: ['丙'], publisher: null },
  moved: { title: '移した本', authors: ['丁'], publisher: null },
  // The number of before a move.
  old: { title: '移した本', authors: ['丁'], publisher: null, now: {} as object },
  // A book without an EPUB: the reader has none of those.
  comic: { title: '漫画の圧縮', authors: ['戊'], publisher: null },
  nobody: null,
};
const byBook = (items: { calibre_id: number; book: unknown }[]) =>
  Object.fromEntries(
    Object.keys(id).map((k) => [k, items.find((r) => r.calibre_id === id[k])?.book]),
  );

describe('the book of a row that records only its Calibre number', () => {
  it('is named in “Books added in Calibre”, null when nobody knows it', async () => {
    const list = await get(`/cleanup/arrivals/lists/hand?library=${lib}`);
    expect(byBook(list.items)).toEqual(names);
  });

  it('is named in an opened batch, a removed copy’s with the book that stays', async () => {
    expect(byBook((await get('/cleanup/batches/b2')).items)).toEqual(names);
    const [copy] = (await get('/cleanup/batches/b1')).items;
    expect([copy.book, copy.kept_book]).toEqual([names.removed, names.here]);
  });

  it('is looked up in the library the book is in now', async () => {
    const [row] = (await get('/cleanup/batches/b3')).items;
    expect([row.library_id, row.book]).toEqual([lib, names.moved]);
  });

  it('is named in a search’s results too', async () => {
    const q = encodeURIComponent('今ある');
    const list = await get(`/cleanup/arrivals/lists/hand?library=${lib}&q=${q}`);
    const batch = await get(`/cleanup/batches/b2?q=${q}`);
    for (const r of [list, batch])
      expect(r.items.map((i: { book: unknown }) => i.book)).toEqual([names.here]);
    expect(batch.found).toBe(1);
  });
});
