/**
 * The search box of the cleanup pages' lists (src/cleanup/list-search.ts, 2026-12-27): `?q=` on a
 * list's route searches the whole list by the book's title, authors or series, or a row's own
 * text; without it a list answers as it always did. Reading only.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchWords } from '../src/cleanup/list-search';
import { makeCleanupEnv, type CleanupEnv } from './helpers/cleanup-env';

let env: CleanupEnv;
let lib: string;
let auth: Record<string, string>;
const uuids: Record<string, string> = {};

const get = async (path: string) =>
  (await request(env.app).get(`/api/v1${path}`).set(auth).expect(200)).body;
const q = (text: string) => `&q=${encodeURIComponent(text)}`;

function change(calibreId: number, uuid: string, field: string, value: string, more = {}): number {
  const c = { stage: 2, state: 'applied', library: lib, ...more };
  return Number(
    env.cleanupDb
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'null', ?, 'rules', '{}', 'auto', ?, 'a', 0, 0)`,
      )
      .run(c.stage, c.library, calibreId, uuid, field, JSON.stringify(value), c.state)
      .lastInsertRowid,
  );
}

beforeAll(async () => {
  const made = await makeCleanupEnv();
  env = made.env;
  const books: [string, string, string | null][] = [
    ['本好きの下剋上 第一部', '香月美夜', '本好きの下剋上'],
    ['領主の養女', '香月美夜', '本好きの下剋上'],
    ['Re:ゼロから始める異世界生活', '長月達平', 'Re:ゼロ'],
    ['ＡＢＣ殺人事件', 'アガサ・クリスティー', null],
  ];
  const ids: number[] = [];
  for (const [title, author, series] of books)
    ids.push(
      await env.lib.addBook({
        title,
        authors: [author],
        ...(series ? { series: { name: series, index: 1 } } : {}),
      }),
    );
  await made.setup();
  lib = env.libraryId();
  auth = { Authorization: `Bearer ${env.userToken()}` };
  const rows = env.db.prepare('SELECT calibre_id, calibre_uuid FROM book_sources').all() as {
    calibre_id: number;
    calibre_uuid: string;
  }[];
  const uuid = (i: number) => rows.find((r) => r.calibre_id === ids[i])!.calibre_uuid;
  ['first', 'second', 'zero', 'abc'].forEach((k, i) => (uuids[k] = uuid(i)));

  const c = env.cleanupDb;
  // 25 changes of the second book and one of each other.
  const second = Array.from({ length: 25 }, (_, i) =>
    change(ids[1], uuids.second, 'publisher', `出版社 ${i}`),
  );
  const first = change(ids[0], uuids.first, 'publisher', '出版社');
  const zero = change(ids[2], uuids.zero, 'publisher', '出版社');
  change(ids[3], uuids.abc, 'title', 'ABC', { state: 'kept' });
  c.prepare(
    `INSERT INTO batches (id, stage, kind, library_id, state, created_at, updated_at, item_count) VALUES (?, 2, 'apply', ?, 'applied', ?, 1, ?)`,
  ).run('b1', lib, 1, 26);
  c.prepare(
    `INSERT INTO batches (id, stage, kind, library_id, state, created_at, updated_at, item_count) VALUES (?, 2, 'apply', ?, 'applied', ?, 1, ?)`,
  ).run('b2', lib, 2, 1);
  const item = c.prepare(
    `INSERT INTO batch_items (batch_id, change_id, position, state, updated_at) VALUES (?, ?, ?, 'written', 1)`,
  );
  [...second, first].forEach((id, i) => item.run('b1', id, i));
  item.run('b2', zero, 0);

  c.prepare(
    `INSERT INTO calibre_arrival_pairs (pair_key, pair_id, source, library_id, created_at) VALUES ('p|books', 'p', 'books', ?, 1)`,
  ).run(lib);
  const file = c.prepare(
    `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at, kind, outcome, facts_json, calibre_id, calibre_uuid)
     VALUES ('p|books', ?, 1, 1, 1, 1, 'epub', 'identical', ?, ?, ?)`,
  );
  file.run('folder/x1.epub', '{}', ids[0], uuids.first);
  file.run('folder/Moon Rabbit.epub', '{}', null, null);
  file.run('folder/x3.epub', JSON.stringify({ title: '月の兎' }), null, null);
});

afterAll(() => env.close());

describe('a search in a cleanup list', () => {
  it('folds width and capitals, and is no search when nothing but spaces was typed', () => {
    expect(searchWords('  ＡＢＣ　殺人 ')).toEqual(['abc', '殺人']);
    expect(searchWords(' 　 ')).toEqual([]);
    expect(searchWords(undefined)).toEqual([]);
  });

  it('answers without q as before, with no trace of a search', async () => {
    const all = await get(`/cleanup/proposals?stage=2&library=${lib}`);
    expect(all.total).toBe(28);
    expect(all).not.toHaveProperty('q');
    expect(await get(`/cleanup/proposals?stage=2&library=${lib}&q=%20`)).toEqual(all);
  });

  it('finds by title, author and series, every word needed, inside the picked filter', async () => {
    const found = async (text: string, more = '') =>
      (await get(`/cleanup/proposals?stage=2&library=${lib}${more}${q(text)}`)).total;
    expect(await found('領主の養女')).toBe(25);
    expect(await found('香月')).toBe(26);
    expect(await found('下剋上')).toBe(26);
    expect(await found('香月 第一部')).toBe(1);
    expect(await found('香月 長月')).toBe(0);
    expect(await found('abc')).toBe(1);
    expect(await found('abc', '&state=applied')).toBe(0);
    // A publisher is not a title, an author or a series.
    expect(await found('出版社')).toBe(0);
    // LIKE's own signs are letters like any other.
    expect(await found('%')).toBe(0);
  });

  it('pages through what was found and says which search it answers', async () => {
    const path = `/cleanup/proposals?stage=2&library=${lib}&limit=20`;
    const one = await get(`${path}&offset=0${q('領主')}`);
    const two = await get(`${path}&offset=20${q('領主')}`);
    expect([one.total, one.items.length, two.items.length, one.q]).toEqual([25, 20, 5, '領主']);
    const ids = [...one.items, ...two.items].map((i: { id: number }) => i.id);
    expect(new Set(ids).size).toBe(25);
  });

  it('finds the batches that changed a book, and the book’s entries in an opened batch', async () => {
    const batches = async (text: string) =>
      (await get(`/cleanup/batches?library=${lib}${q(text)}`)) as {
        total: number;
        items?: { id: string }[];
        batches?: { id: string }[];
      };
    expect((await get(`/cleanup/batches?library=${lib}`)).total).toBe(2);
    const b = await batches('長月');
    expect(b.total).toBe(1);
    expect((b.items ?? b.batches)!.map((x) => x.id)).toEqual(['b2']);
    const open = await get(`/cleanup/batches/b1?q=${encodeURIComponent('第一部')}`);
    expect(open.found).toBe(1);
    expect(open.items).toHaveLength(1);
    expect(await get('/cleanup/batches/b1')).not.toHaveProperty('found');
  });

  it('finds files by name, by the title in the file and by the book they are', async () => {
    const files = async (text: string) =>
      (await get(`/cleanup/arrivals/lists/identical?library=${lib}${q(text)}`)).items.map(
        (i: { rel_path: string }) => i.rel_path,
      );
    expect(await files('moon ｒａｂｂｉｔ')).toEqual(['folder/Moon Rabbit.epub']);
    expect(await files('月の兎')).toEqual(['folder/x3.epub']);
    expect(await files('香月')).toEqual(['folder/x1.epub']);
  });

  it('finds a moved book’s rows from before the move', async () => {
    const db = env.cleanupDb;
    db.prepare(
      `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
         to_library_id, to_calibre_id, to_uuid, state, moved_at)
       VALUES (1, 'b1', 'other', 77, 'old-uuid', ?, 1, ?, 'moved', 1)`,
    ).run(lib, uuids.zero);
    change(77, 'old-uuid', 'publisher', '出版社', { stage: 1 });
    // Another search first: the books found last are kept for a minute.
    await get(`/cleanup/proposals?stage=1&library=${lib}${q('abc')}`);
    expect((await get(`/cleanup/proposals?stage=1&library=${lib}${q('長月達平')}`)).total).toBe(1);
  });

  it('still refuses what the list refuses', async () => {
    await request(env.app)
      .get(`/api/v1/cleanup/arrivals/lists/no-such-list?library=${lib}${q('香月')}`)
      .set(auth)
      .expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
    await request(env.app)
      .get(`/api/v1/cleanup/batches/nope?q=x`)
      .set(auth)
      .expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
  });
});
