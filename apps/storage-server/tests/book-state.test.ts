/**
 * WP8a: book-state kinds (book-status, book-favorite, book-blur, read-through).
 */
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { parseReadThroughId } from '../src/sync/kinds';
import { makeTestApp } from './helpers/test-app';

function insertBook(db: Database.Database): string {
  const now = Date.now();
  db.prepare(
    `INSERT OR IGNORE INTO libraries (id, folder, name, discovered_at, updated_at)
     VALUES ('lib1', 'lib', 'Lib', ?, ?)`,
  ).run(now, now);
  const id = randomUUID();
  db.prepare(
    `INSERT INTO books (id, library_id, title, added_at, created_at, updated_at)
     VALUES (?, 'lib1', 'Book', ?, ?, ?)`,
  ).run(id, now, now, now);
  return id;
}

function setup() {
  const t = makeTestApp();
  if (!t.database.ok) throw new Error('no database');
  const db = t.database.db;
  async function device(label: string) {
    const token = t.newUserToken(label);
    const auth = { Authorization: `Bearer ${token}` };
    const res = await request(t.app)
      .post('/api/v1/devices/register')
      .set(auth)
      .send({ deviceId: randomUUID() });
    expect(res.status).toBe(200);
    return { auth, id: res.body.device.id as string };
  }
  const push = async (auth: object, changes: unknown[]) =>
    (await request(t.app).post('/api/v1/sync').set(auth).send({ changes })).body.results as any[];
  const pull = async (auth: object) =>
    (await request(t.app).get('/api/v1/sync').set(auth)).body.records as any[];
  return { ...t, db, device, push, pull };
}

const readThrough = (number: number, extra: Record<string, unknown> = {}) => ({
  number,
  origin: 'start-over',
  startedOn: '2026-11-09',
  finished: false,
  finishedOn: null,
  manual: false,
  charCount: null,
  ...extra,
});

describe('book-show-with', () => {
  it('keeps a language code or none, and reaches another device', async () => {
    const t = setup();
    const a = await t.device('A');
    const book = insertBook(t.db);
    const at = Date.now();
    const change = (language: unknown, updatedAt = at) => ({
      kind: 'book-show-with',
      id: book,
      updatedAt,
      data: { language },
    });
    const results = await t.push(a.auth, [
      change('en'),
      change('English'),
      change(5),
      { ...change('en'), id: randomUUID() },
    ]);
    expect(results.map((r) => r.error?.code ?? r.status)).toEqual([
      'applied',
      'invalid_data',
      'invalid_data',
      'unknown_book',
    ]);
    const kept = async () =>
      (await t.pull(a.auth)).filter((r) => r.kind === 'book-show-with').map((r) => r.data);
    expect(await kept()).toEqual([{ language: 'en' }]);
    await t.push(a.auth, [change(null, at + 1)]);
    expect(await kept()).toEqual([{ language: null }]);
  });
});

describe('book-reader', () => {
  it('keeps which reader a book opens in, and reaches another device', async () => {
    const t = setup();
    const a = await t.device('A');
    const b = await t.device('B');
    const book = insertBook(t.db);
    const at = Date.now();
    const change = (reader: unknown, updatedAt = at) => ({
      kind: 'book-reader',
      id: book,
      updatedAt,
      data: { reader },
    });
    const results = await t.push(a.auth, [
      change('pictures'),
      change('manga'),
      change(null),
      { ...change('pictures'), id: randomUUID() },
    ]);
    expect(results.map((r) => r.error?.code ?? r.status)).toEqual([
      'applied',
      'invalid_data',
      'invalid_data',
      'unknown_book',
    ]);
    const kept = async (auth: typeof a.auth) =>
      (await t.pull(auth)).filter((r) => r.kind === 'book-reader').map((r) => r.data);
    expect(await kept(b.auth)).toEqual([{ reader: 'pictures' }]);
    await t.push(b.auth, [change('text', at + 1)]);
    expect(await kept(a.auth)).toEqual([{ reader: 'text' }]);
    await t.push(a.auth, [change('auto', at + 2)]);
    expect(await kept(b.auth)).toEqual([{ reader: 'auto' }]);
  });
});

describe('page-text-fix', () => {
  it('keeps a corrected bubble for a book, reaches another device, and can be taken back', async () => {
    const t = setup();
    const a = await t.device('A');
    const b = await t.device('B');
    const book = insertBook(t.db);
    const at = Date.now();
    const good = { crc32: 4_000_000_000, bytes: 1234, box: [10, 20, 110, 220.5], createdAt: at };
    const change = (data: Record<string, unknown>, id = `${book}:${randomUUID()}`) => ({
      kind: 'page-text-fix',
      id,
      updatedAt: at,
      data,
    });
    const mine = `${book}:${randomUUID()}`;
    const results = await t.push(a.auth, [
      change({ ...good, text: '野菜\nじゃん', was: '野莱じゃん' }, mine),
      change({ ...good, text: 'あれ' }),
      change({ ...good, text: '  ' }),
      change({ ...good, text: 'あ'.repeat(2001) }),
      change({ ...good, text: 'あ', box: [10, 20, 10, 220] }),
      change({ ...good, text: 'あ', box: [10, 20, 110] }),
      change({ ...good, text: 'あ', crc32: -1 }),
      change({ ...good, text: 'あ', bytes: 0 }),
      change({ ...good, text: 'あ' }, book),
      change({ ...good, text: 'あ' }, `${randomUUID()}:${randomUUID()}`),
    ]);
    expect(results.map((r) => r.error?.code ?? r.status)).toEqual([
      'applied',
      'applied',
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'invalid_id',
      'unknown_book',
    ]);
    const kept = async (auth: typeof a.auth) =>
      (await t.pull(auth)).filter((r) => r.kind === 'page-text-fix' && r.id === mine);
    expect((await kept(b.auth)).map((r) => r.data)).toEqual([
      { ...good, text: '野菜\nじゃん', was: '野莱じゃん' },
    ]);
    const gone = await t.push(b.auth, [
      { kind: 'page-text-fix', id: mine, updatedAt: at + 1, deletedAt: at + 1 },
    ]);
    expect(gone.map((r) => r.error?.code ?? r.status)).toEqual(['applied']);
    expect((await kept(a.auth)).map((r) => [r.deletedAt, r.data])).toEqual([[at + 1, {}]]);
  });
});

describe('book-language', () => {
  it('keeps a language code or none, for a book of the server', async () => {
    const t = setup();
    const a = await t.device('A');
    const book = insertBook(t.db);
    const change = (language: unknown, id = book) => ({
      kind: 'book-language',
      id,
      updatedAt: Date.now(),
      data: { language },
    });
    const results = await t.push(a.auth, [
      change('grc'),
      change('en-US'),
      change('en', randomUUID()),
    ]);
    expect(results.map((r) => r.error?.code ?? r.status)).toEqual([
      'applied',
      'invalid_data',
      'unknown_book',
    ]);
  });
});

describe('book-status, book-favorite, book-blur', () => {
  it('validates ids and payloads', async () => {
    const t = setup();
    const a = await t.device('A');
    const book = insertBook(t.db);
    const at = Date.now();
    const results = await t.push(a.auth, [
      { kind: 'book-status', id: book, updatedAt: at, data: { status: 'reading', auto: true } },
      { kind: 'book-status', id: book, updatedAt: at, data: { status: 'planned', auto: false } },
      {
        kind: 'book-status',
        id: randomUUID(),
        updatedAt: at,
        data: { status: 'reading', auto: false },
      },
      { kind: 'book-status', id: 'nope', updatedAt: at, data: { status: 'reading', auto: false } },
      { kind: 'book-status', id: book, updatedAt: at, deletedAt: at },
      { kind: 'book-favorite', id: book, updatedAt: at, data: { favorite: true } },
      { kind: 'book-favorite', id: book, updatedAt: at, data: { favorite: 'yes' } },
      { kind: 'book-blur', id: book, updatedAt: at, data: { blur: 'always' } },
      { kind: 'book-blur', id: book, updatedAt: at, data: { blur: 'sometimes' } },
    ]);
    expect(results.map((r) => r.error?.code ?? r.status)).toEqual([
      'applied',
      'invalid_data',
      'unknown_book',
      'invalid_id',
      'not_deletable',
      'applied',
      'invalid_data',
      'applied',
      'invalid_data',
    ]);
    const records = await t.pull(a.auth);
    expect(records.find((r) => r.kind === 'book-status')).toMatchObject({
      bookId: book,
      data: { status: 'reading', auto: true },
    });
    expect(records.find((r) => r.kind === 'book-blur')).toMatchObject({
      bookId: book,
      data: { blur: 'always' },
    });
  });

  it('keeps fields edited on different devices apart (separate records, lww each)', async () => {
    const t = setup();
    const a = await t.device('A');
    const b = await t.device('B');
    const book = insertBook(t.db);
    const at = Date.now();
    // A sets the favorite; B (offline, older clock) later pushes an automatic status.
    await t.push(a.auth, [
      { kind: 'book-favorite', id: book, updatedAt: at + 10, data: { favorite: true } },
    ]);
    const res = await t.push(b.auth, [
      { kind: 'book-status', id: book, updatedAt: at, data: { status: 'reading', auto: true } },
    ]);
    expect(res[0].status).toBe('applied');
    const records = await t.pull(a.auth);
    expect(records.find((r) => r.kind === 'book-favorite').data).toEqual({ favorite: true });
    expect(records.find((r) => r.kind === 'book-status').data).toEqual({
      status: 'reading',
      auto: true,
    });
    // Within one record the newer write wins.
    const stale = await t.push(a.auth, [
      {
        kind: 'book-status',
        id: book,
        updatedAt: at - 5,
        data: { status: 'dropped', auto: false },
      },
    ]);
    expect(stale[0].status).toBe('stale');
  });
});

describe('read-through', () => {
  it('parses ids', () => {
    const book = randomUUID();
    expect(parseReadThroughId(`${book}:1`)).toEqual({ bookId: book, number: 1 });
    expect(parseReadThroughId(`${book}:9999`)).toEqual({ bookId: book, number: 9999 });
    expect(parseReadThroughId(`${book}:0`)).toBeNull();
    expect(parseReadThroughId(`${book}:01`)).toBeNull();
    expect(parseReadThroughId(`${book}:10000`)).toBeNull();
    expect(parseReadThroughId(book)).toBeNull();
  });

  it('validates payloads and allows deletion', async () => {
    const t = setup();
    const a = await t.device('A');
    const book = insertBook(t.db);
    const at = Date.now();
    const id = `${book}:2`;
    const results = await t.push(a.auth, [
      { kind: 'read-through', id, updatedAt: at, data: readThrough(3) },
      { kind: 'read-through', id, updatedAt: at, data: readThrough(2, { origin: 'other' }) },
      { kind: 'read-through', id, updatedAt: at, data: readThrough(2, { startedOn: '9.11.2026' }) },
      {
        kind: 'read-through',
        id,
        updatedAt: at,
        data: readThrough(2, { finishedOn: '2026-11-09' }),
      },
      { kind: 'read-through', id, updatedAt: at, data: readThrough(2, { charCount: -1 }) },
      { kind: 'read-through', id, updatedAt: at, data: readThrough(2, { manual: 1 }) },
      { kind: 'read-through', id: `${randomUUID()}:1`, updatedAt: at, data: readThrough(1) },
      { kind: 'read-through', id: `${book}:x`, updatedAt: at, data: readThrough(1) },
      {
        kind: 'read-through',
        id,
        updatedAt: at,
        data: readThrough(2, {
          origin: 'completion',
          startedOn: null,
          finished: true,
          finishedOn: null,
          manual: true,
          charCount: 120000,
        }),
      },
      { kind: 'read-through', id, updatedAt: at + 1, deletedAt: at + 1 },
    ]);
    expect(results.map((r) => r.error?.code ?? r.status)).toEqual([
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'invalid_data',
      'unknown_book',
      'invalid_id',
      'applied',
      'applied',
    ]);
    const rec = (await t.pull(a.auth)).find((r) => r.kind === 'read-through');
    expect(rec).toMatchObject({ id, bookId: book, deletedAt: at + 1 });
  });

  it('merges the same Start over made on two devices offline', async () => {
    const t = setup();
    const a = await t.device('A');
    const b = await t.device('B');
    const book = insertBook(t.db);
    const at = Date.now();
    const id = `${book}:2`;
    expect(
      (await t.push(a.auth, [{ kind: 'read-through', id, updatedAt: at, data: readThrough(2) }]))[0]
        .status,
    ).toBe('applied');
    expect(
      (
        await t.push(b.auth, [
          { kind: 'read-through', id, updatedAt: at - 1, data: readThrough(2) },
        ])
      )[0].status,
    ).toBe('stale');
    const records = (await t.pull(a.auth)).filter((r) => r.kind === 'read-through');
    expect(records).toHaveLength(1);
  });

  it('never lets an open read-through replace a finished one (stale-mirror Start over)', async () => {
    const t = setup();
    const a = await t.device('A');
    const b = await t.device('B');
    const book = insertBook(t.db);
    const at = Date.now() - 60_000;
    const rt = (n: number) => `${book}:${n}`;
    const finished = (n: number) =>
      readThrough(n, { finished: true, finishedOn: '2026-11-09', origin: 'start-over' });
    const status = (results: any[]) => results.map((r) => r.error?.code ?? r.status);

    // B finished #2; A (mirror behind) starts over as #2 later.
    expect(
      status(
        await t.push(b.auth, [
          { kind: 'read-through', id: rt(2), updatedAt: at, data: finished(2) },
        ]),
      ),
    ).toEqual(['applied']);
    const refused = await t.push(a.auth, [
      { kind: 'read-through', id: rt(2), updatedAt: at + 10, data: readThrough(2) },
    ]);
    expect(status(refused)).toEqual(['read_through_finished']);
    // The refusal carries the server's copy, unchanged.
    expect(refused[0].record).toMatchObject({
      id: rt(2),
      deviceId: b.id,
      updatedAt: at,
      deletedAt: null,
      data: { finished: true, finishedOn: '2026-11-09' },
    });
    // An older open change is just stale (e.g. a re-sent push), not refused.
    expect(
      status(
        await t.push(a.auth, [
          { kind: 'read-through', id: rt(2), updatedAt: at - 5, data: readThrough(2) },
        ]),
      ),
    ).toEqual(['stale']);

    // Everything else still follows lww.
    expect(
      status(
        await t.push(a.auth, [
          // finished replacing finished (date edit)
          {
            kind: 'read-through',
            id: rt(2),
            updatedAt: at + 20,
            data: readThrough(2, { finished: true, finishedOn: '2026-11-08' }),
          },
          // open replacing open (offline Start overs merging), then finished replacing open
          { kind: 'read-through', id: rt(3), updatedAt: at, data: readThrough(3) },
          { kind: 'read-through', id: rt(3), updatedAt: at + 1, data: readThrough(3) },
          { kind: 'read-through', id: rt(3), updatedAt: at + 2, data: finished(3) },
          // deleting a finished one (undo a completion), then reviving it as open
          { kind: 'read-through', id: rt(3), updatedAt: at + 3, deletedAt: at + 3 },
          { kind: 'read-through', id: rt(3), updatedAt: at + 4, data: readThrough(3) },
        ]),
      ),
    ).toEqual(['applied', 'applied', 'applied', 'applied', 'applied', 'applied']);

    const records = (await t.pull(b.auth)).filter((r) => r.kind === 'read-through');
    expect(records.find((r) => r.id === rt(2))?.data).toMatchObject({
      finished: true,
      finishedOn: '2026-11-08',
    });
    expect(records.find((r) => r.id === rt(3))).toMatchObject({
      deletedAt: null,
      data: { finished: false },
    });
  });
});
