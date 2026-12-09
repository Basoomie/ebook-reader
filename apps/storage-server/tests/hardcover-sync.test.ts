/**
 * Hardcover shelf sync (2026-12-08, design goodreads-hardcover.md part C): the client's pacing and
 * refusals, the token store (encrypted, never sent back), the checks against a stand-in Hardcover
 * (a check's pages applied at once, a failed request applying nothing, a quick check removing
 * nothing, a refused token told once and asked no more), matching (the shelf edition's ids,
 * Goodreads' mapping, the title rules, the user's choice, English libraries only), the records
 * the devices read, the Want to Read collection, an arrival told once, hardcover: in the catalog,
 * the routes and the record kinds.
 */
import Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listUsers } from '../src/db/users';
import { SyncStore } from '../src/sync/store';
import { noteCatalogWrite } from '../src/catalog/catalog-version';
import { HardcoverClient, parseRateLimit, TokenRefused } from '../src/hardcover/client';
import { entryOf, isbn13, type RawUserBook } from '../src/hardcover/parse';
import { HardcoverTokenStore, bareToken } from '../src/hardcover/secrets';
import { titleMatches, type HcBook } from '../src/hardcover/match';
import { HARDCOVER_ENTRY_KIND, HardcoverSync } from '../src/hardcover/service';
import { createHardcoverRouter } from '../src/hardcover/routes';
import { calibreDate, CalibreRoot, type FixtureBook } from './helpers/calibre-fixture';
import { enableLibrary, type IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';

// ------------------------------------------------------------------ a stand-in Hardcover

interface Shelf {
  id: number;
  status: number;
  updated: string;
  book: number;
  title: string;
  authors: string[];
  asin?: string;
  isbn?: string;
  otherIsbn?: string;
  goodreads?: string;
  reads?: [string | null, string | null][];
  added?: string;
}

function row(s: Shelf): RawUserBook {
  return {
    id: s.id,
    status_id: s.status,
    updated_at: s.updated,
    date_added: s.added ?? '2026-01-01',
    edition: { asin: s.asin ?? null, isbn_13: s.isbn ?? null, isbn_10: null },
    book: {
      id: s.book,
      slug: s.title.toLowerCase().replace(/\W+/g, '-'),
      title: s.title,
      cached_image: { url: `https://assets.hardcover.app/${s.book}.jpg` },
      contributions: s.authors.map((name) => ({ author: { name } })),
      editions: s.otherIsbn ? [{ isbn_13: s.otherIsbn }] : [],
      book_mappings: s.goodreads ? [{ platform_id: 1, external_id: s.goodreads }] : [],
    },
    user_book_reads: (s.reads ?? []).map(([started_at, finished_at], i) => ({
      id: i + 1,
      started_at,
      finished_at,
    })),
  };
}

interface Stand {
  shelves: Shelf[];
  /** Answers by request number (1-based): a status, or 'jwt' for GraphQL's refusal. */
  fail?: Map<number, number | 'jwt'>;
  asked: { query: string; variables: Record<string, unknown> }[];
  headers: Record<string, string>[];
}

function standIn(st: Stand) {
  return async (
    _url: string,
    init: { headers: Record<string, string>; body: string },
  ): Promise<{
    status: number;
    headers: { get(n: string): string | null };
    text(): Promise<string>;
  }> => {
    const body = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
    st.asked.push(body);
    st.headers.push(init.headers);
    const n = st.asked.length;
    const headers = { get: (h: string) => (h === 'ratelimit' ? '"Free";r=50;t=30' : null) };
    const f = st.fail?.get(n);
    if (f === 'jwt')
      return {
        status: 200,
        headers,
        text: async () =>
          JSON.stringify({
            errors: [{ message: 'Could not verify JWT', extensions: { code: 'invalid-jwt' } }],
          }),
      };
    if (typeof f === 'number') return { status: f, headers, text: async () => 'oops' };
    let data: unknown;
    if (/me \{ id username \}/.test(body.query)) data = { me: [{ id: 9, username: 'reader' }] };
    else {
      const since = body.variables.since as string | undefined;
      const all = st.shelves
        .filter((s) => !since || s.updated > since)
        .sort((a, b) => a.id - b.id)
        .map(row);
      const off = body.variables.offset as number;
      data = { me: [{ user_books: all.slice(off, off + 100) }] };
    }
    return { status: 200, headers, text: async () => JSON.stringify({ data }) };
  };
}

// ------------------------------------------------------------------ pure parts

describe('the client and the parsing', () => {
  it('reads RateLimit windows and refuses tokens by status or GraphQL code', async () => {
    expect(parseRateLimit('"Free";r=9;t=0, "daily";r=4976;t=24293')).toEqual([
      { name: 'Free', left: 9, reset: 0 },
      { name: 'daily', left: 4976, reset: 24293 },
    ]);
    const slept: number[] = [];
    let now = 10_000;
    const st: Stand = {
      shelves: [],
      asked: [],
      headers: [],
      fail: new Map([
        [2, 401],
        [3, 'jwt'],
      ]),
    };
    const c = new HardcoverClient({
      token: () => 'abc',
      fetch: standIn(st),
      now: () => now,
      sleep: async (ms) => {
        slept.push(ms);
        now += ms;
      },
    });
    await c.query('query { me { id username } }');
    await expect(c.query('query { me { id username } }')).rejects.toBeInstanceOf(TokenRefused);
    await expect(c.query('query { me { id username } }')).rejects.toBeInstanceOf(TokenRefused);
    // Paced: 1.5 s between requests; read only, with a User-Agent and the token.
    expect(slept).toEqual([1500, 1500]);
    expect(st.headers[0].authorization).toBe('Bearer abc');
    expect(st.headers[0]['user-agent']).toMatch(/read only/);
    expect(st.asked.every((a) => /^query/.test(a.query))).toBe(true);
    await expect(
      new HardcoverClient({ token: () => null }).query('query { me { id } }'),
    ).rejects.toBeInstanceOf(TokenRefused);
  });

  it('makes an entry: dates, ids of the edition and the others, Goodreads, Ignored dropped', () => {
    const e = entryOf(
      row({
        id: 1,
        status: 3,
        updated: 'x',
        book: 5,
        title: 'Dune',
        authors: ['Frank Herbert'],
        isbn: '0441013597',
        otherIsbn: '9780441013593',
        goodreads: '44767458',
        reads: [
          ['2020-01-01', '2020-02-01T00:00:00Z'],
          [null, '2024-03-05'],
        ],
      }),
    )!;
    expect(e.list).toBe('read');
    expect(e.date).toBe('2024-03-05');
    expect(e.reads.map((r) => r.finished)).toEqual(['2020-02-01', '2024-03-05']);
    expect(e.ids.edition.isbn).toEqual(['9780441013593']);
    expect(e.ids.other.isbn).toEqual([]);
    expect(e.ids.goodreads).toEqual(['44767458']);
    expect(
      entryOf(row({ id: 2, status: 6, updated: 'x', book: 6, title: 'x', authors: [] })),
    ).toBeNull();
    expect(isbn13('0-441-01359-7')).toBe('9780441013593');
    expect(bareToken('Authorization: Bearer xyz ')).toBe('xyz');
  });
});

// ------------------------------------------------------------------ the service

const envs: IndexerEnv[] = [];
const services: HardcoverSync[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (services.length) services.pop()!.stop();
  while (envs.length) await envs.pop()!.close();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const BASE = Date.UTC(2026, 0, 1);
const EN: FixtureBook[] = [
  { title: 'The Power of Habit', sort: 'a', authors: ['Charles Duhigg'] },
  { title: 'Project Hail Mary', sort: 'b', authors: ['Andy Weir'] },
  { title: 'Dune', sort: 'c', authors: ['Frank Herbert'] },
  { title: 'Dune', sort: 'd', authors: ['Frank Herbert'] },
  { title: 'Atomic Habits', sort: 'e', authors: ['James Clear'] },
];
const JA: FixtureBook[] = [{ title: 'Dune', sort: 'a', authors: ['Frank Herbert'] }];

async function env() {
  const root = new CalibreRoot();
  const en = root.library('en');
  for (const [i, b] of EN.entries())
    await en.addBook({ timestamp: calibreDate(new Date(BASE + i * 60_000)), ...b });
  const ja = root.library('ja');
  for (const b of JA) await ja.addBook({ timestamp: calibreDate(new Date(BASE)), ...b });
  const e = makeIndexerEnv(root.dir);
  envs.push(e);
  await e.indexer.start({ timer: false });
  enableLibrary(e.db, 'en', 'en');
  enableLibrary(e.db, 'ja', 'ja');
  await e.indexer.tick();
  const rows = e.db
    .prepare(
      `SELECT b.id, b.title, l.folder FROM books b JOIN libraries l ON l.id = b.library_id
       ORDER BY l.folder, b.title_sort`,
    )
    .all() as { id: string; title: string; folder: string }[];
  const en0 = rows.filter((r) => r.folder === 'en');
  const id = (type: string, value: string, bookId: string) =>
    e.db
      .prepare('INSERT INTO book_identifiers (book_id, type, value) VALUES (?, ?, ?)')
      .run(bookId, type, value);
  id('amazon', 'B0055PGUYU', en0[0].id); // The Power of Habit
  id('goodreads', '54493401', en0[1].id); // Project Hail Mary
  return { e, rows, en: en0, ja: rows.filter((r) => r.folder === 'ja') };
}

const tokenStub = (value: string | null = 'secret-token-1234') => {
  let v = value;
  return {
    read: () => v,
    info: () => ({ set: v !== null, hint: v ? v.slice(-4) : null, updatedAt: v ? 1 : null }),
    put: (x: string) => {
      v = bareToken(x);
      return { set: true, hint: v.slice(-4), updatedAt: 2 };
    },
    remove: () => {
      v = null;
    },
  };
};

function service(db: Database.Database, st: Stand, tokens = tokenStub()) {
  const notifications = { notify: vi.fn(), addDigestLine: vi.fn(), poke: vi.fn() };
  const s = new HardcoverSync({
    db,
    tokens,
    notifications,
    fetch: standIn(st),
    log: () => {},
    tickMs: 3_600_000,
    minGapMs: 0,
  });
  s.attachSync(new SyncStore(db));
  services.push(s);
  return { s, notifications };
}

const SHELVES: Shelf[] = [
  // The shelf edition's ASIN: The Power of Habit, read twice.
  {
    id: 1,
    status: 3,
    updated: '2026-11-01T00:00:00Z',
    book: 101,
    title: 'The Power of Habit: Why We Do What We Do in Life and Business',
    authors: ['Charles Duhigg'],
    asin: 'B0055PGUYU',
    reads: [
      ['2019-01-01', '2019-02-01'],
      ['2025-01-01', '2025-02-01'],
    ],
  },
  // Goodreads' mapping: Project Hail Mary.
  {
    id: 2,
    status: 2,
    updated: '2026-11-02T00:00:00Z',
    book: 102,
    title: 'Project Hail Mary',
    authors: ['Andy Weir'],
    goodreads: '54493401',
    reads: [['2026-11-01', null]],
  },
  // The title rules: Dune (two English copies; the Japanese library's Dune never).
  {
    id: 3,
    status: 5,
    updated: '2026-11-03T00:00:00Z',
    book: 103,
    title: 'Dune',
    authors: ['Frank Herbert'],
  },
  // Want to Read, not in the library.
  {
    id: 4,
    status: 1,
    updated: '2026-11-04T00:00:00Z',
    book: 104,
    title: 'The Left Hand of Darkness',
    authors: ['Ursula K. Le Guin'],
    added: '2026-10-10',
  },
  // A title with another author: never matched.
  {
    id: 5,
    status: 4,
    updated: '2026-11-05T00:00:00Z',
    book: 105,
    title: 'Atomic Habits',
    authors: ['Someone Else'],
  },
  // Ignored: never an entry.
  { id: 6, status: 6, updated: '2026-11-06T00:00:00Z', book: 106, title: 'Ignored', authors: [] },
];

const entryRecord = (db: Database.Database, id: string) => {
  const r = db
    .prepare('SELECT data, deleted_at FROM sync_records WHERE kind = ? AND id = ?')
    .get(HARDCOVER_ENTRY_KIND, id) as
    | { data: string | null; deleted_at: number | null }
    | undefined;
  return r && r.deleted_at === null ? (JSON.parse(r.data!) as Record<string, unknown>) : null;
};

describe('the title rules (live cases, 2026-12-08)', () => {
  const book = (id: string, title: string, authors: string[]): HcBook => ({
    id,
    libraryId: 'en',
    title,
    authors,
    createdAt: 0,
    asin: [],
    isbn: [],
    goodreads: [],
  });
  const lib = [
    book('magic', 'The Magic of Manifesting: 15 Advanced Techniques To Attract Your Best Life', [
      'Ryuu Shinohara',
    ]),
    book('entre', 'The Miracle Morning for Entrepreneurs', ['Hal Elrod', 'Cameron Herold']),
    book('f1', 'The Feynman Lectures on Physics, Volume 1', ['Richard P. Feynman']),
    book('f2', 'The Feynman Lectures on Physics, Vol. II: Mainly Electromagnetism and Matter', [
      'Richard P. Feynman',
    ]),
    book('feel', 'Feeling Is the Secret: The Art of Realizing Your Desires', ['Neville Goddard']),
    book('eos', 'The Elements of Style', ['William Strunk Jr.']),
    book('eosi', 'The Elements of Style Illustrated', ['William Strunk Jr.', 'E.B. White']),
    book('five', 'Five Lessons: A Master Class', ['Neville']),
  ];
  const ids = (title: string, authors: string[]) =>
    titleMatches(lib, { title, authors }).books.map((b) => b.id);

  it('never takes a title that only starts another book’s title', () => {
    expect(
      ids('The Magic of Manifesting Love: 15 Advanced Manifestation Techniques', [
        'Ryuu Shinohara',
      ]),
    ).toEqual([]);
    expect(ids('The Miracle Morning', ['Hal Elrod'])).toEqual([]);
    expect(ids('The Feynman Lectures on Physics', ['Richard P. Feynman'])).toEqual([]);
  });

  it('still takes a year or edition words added to the title', () => {
    expect(ids('Feeling Is the Secret 1944', ['Neville Goddard'])).toEqual(['feel']);
    expect(ids('The Elements of Style: With Revisions', ['William Strunk Jr.']).sort()).toEqual([
      'eos',
      'eosi',
    ]);
    expect(ids('Five Lessons', ['Neville Goddard'])).toEqual(['five']);
  });
});

describe('the checks, matching and records', () => {
  it('reads every shelf, matches by ids and titles in English libraries, and tells every device', async () => {
    const { e, en, ja } = await env();
    const st: Stand = { shelves: SHELVES.map((s) => ({ ...s })), asked: [], headers: [] };
    const { s } = service(e.db, st);
    // Off: nothing asked.
    await s.tick();
    expect(st.asked).toHaveLength(0);
    s.saveSettings({ enabled: true });
    await s.check('full');

    const status = s.status();
    expect(status.username).toBe('reader');
    expect(status.entries).toEqual({ read: 1, reading: 1, wish: 1, paused: 1, dnf: 1 });
    expect(status.matched).toBe(3);
    expect(status.unmatched).toBe(2);
    expect(JSON.stringify(status)).not.toContain('secret-token');

    const habit = entryRecord(e.db, '101')!;
    expect(habit).toMatchObject({
      list: 'read',
      books: [en[0].id],
      target: en[0].id,
      date: '2025-02-01',
    });
    expect((habit.reads as unknown[]).length).toBe(2);
    expect(entryRecord(e.db, '102')).toMatchObject({ list: 'reading', books: [en[1].id] });
    const dune = entryRecord(e.db, '103')!;
    expect((dune.books as string[]).sort()).toEqual([en[2].id, en[3].id].sort());
    expect(dune.books).not.toContain(ja[0].id);
    expect(entryRecord(e.db, '105')!.books).toEqual([]);
    expect(entryRecord(e.db, '106')).toBeNull();

    // The Want to Read collection, made once.
    const cid = s.settings().collectionId!;
    const col = e.db
      .prepare("SELECT data FROM sync_records WHERE kind = 'collection' AND id = ?")
      .get(cid) as { data: string };
    expect(JSON.parse(col.data)).toMatchObject({ type: 'smart', query: 'hardcover:wish' });

    // hardcover: in the catalog.
    const auth = { Authorization: `Bearer ${e.token()}` };
    const ids = async (q: string) =>
      (
        ((await request(e.app).get('/api/v1/books').query({ q }).set(auth)).body.books ?? []) as {
          id: string;
        }[]
      )
        .map((b) => b.id)
        .sort();
    expect(await ids('hardcover:read')).toEqual([en[0].id]);
    expect(await ids('hardcover:dnf,reading')).toEqual([en[1].id, en[2].id, en[3].id].sort());
    expect(await ids('hardcover:wish')).toEqual([]);

    // Unmatched: Atomic Habits (another author) has the library's Atomic Habits near.
    const um = s.unmatched();
    expect(um.unmatched.map((x) => x.hcBookId).sort()).toEqual([104, 105]);
    expect(um.unmatched.find((x) => x.hcBookId === 105)!.near[0].id).toBe(en[4].id);

    // A quick check asks what changed since the newest change seen, and removes nothing.
    const before = st.asked.length;
    st.shelves = st.shelves.filter((x) => x.book !== 105);
    st.shelves.find((x) => x.book === 102)!.status = 3;
    st.shelves.find((x) => x.book === 102)!.updated = '2026-12-01T00:00:00Z';
    await s.check('quick');
    const quick = st.asked.slice(before);
    expect(quick).toHaveLength(1);
    expect(quick[0].variables.since).toBe('2026-11-06T00:00:00Z');
    expect(entryRecord(e.db, '102')).toMatchObject({ list: 'read' });
    expect(entryRecord(e.db, '105')).not.toBeNull();
    // A full check removes it.
    await s.check('full');
    expect(entryRecord(e.db, '105')).toBeNull();
  });

  it('applies nothing when a request fails, and a refused token is told once and asked no more', async () => {
    const { e } = await env();
    const many = Array.from({ length: 150 }, (_, i) => ({
      id: 100 + i,
      status: 1,
      updated: `2026-11-01T00:${String(i % 60).padStart(2, '0')}:00Z`,
      book: 1000 + i,
      title: `Book ${i}`,
      authors: ['Nobody'],
    }));
    const st: Stand = { shelves: many, asked: [], headers: [], fail: new Map([[3, 500]]) };
    const { s, notifications } = service(e.db, st);
    s.saveSettings({ enabled: true });
    await s.check('full');
    expect(s.status().error).toMatch(/500/);
    expect(s.status().entries.wish).toBe(0);
    st.fail = new Map();
    await s.check('full');
    expect(s.status().entries.wish).toBe(150);

    st.fail = new Map([[st.asked.length + 1, 401]]);
    await s.check('full');
    expect(s.status().refused).toBe(true);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify.mock.calls[0][0].event).toBe('hardcover_token');
    const asked = st.asked.length;
    await s.tick();
    await s.tick();
    expect(st.asked.length).toBe(asked);
    // Shelves already read stay.
    expect(s.status().entries.wish).toBe(150);
    // A new token clears the refusal and reads again.
    s.setToken('Bearer another-token-9999');
    await s.check('full');
    expect(s.status().refused).toBe(false);
    expect(st.headers.at(-1)!.authorization).toBe('Bearer another-token-9999');
  });

  it("keeps the user's choice and tells a wanted book's arrival once", async () => {
    const { e, en } = await env();
    const st: Stand = { shelves: SHELVES.map((s) => ({ ...s })), asked: [], headers: [] };
    const { s, notifications } = service(e.db, st);
    s.saveSettings({ enabled: true });
    await s.check('full');
    // Link Atomic Habits by hand; Not in my library for the Le Guin.
    s.choose(105, en[4].id);
    s.choose(104, null);
    expect(entryRecord(e.db, '105')).toMatchObject({ books: [en[4].id], how: 'user' });
    expect(s.unmatched().notInLibrary.map((x) => x.hcBookId)).toEqual([104]);
    expect(() => s.choose(999, null)).toThrow();
    s.choose(104, undefined);
    expect(s.unmatched().notInLibrary).toEqual([]);

    // The wanted book arrives in the English library: told once.
    e.db
      .prepare(`UPDATE books SET title = 'The Left Hand of Darkness', created_at = ? WHERE id = ?`)
      .run(Date.now() + 60_000, en[4].id);
    e.db.prepare('DELETE FROM hardcover_choices').run();
    e.db.prepare('UPDATE hardcover_entries SET first_seen_at = 0 WHERE hc_book_id = 104').run();
    const leGuin = e.db.prepare('SELECT id FROM authors WHERE name = ?').get('James Clear') as {
      id: string;
    };
    e.db.prepare('UPDATE authors SET name = ? WHERE id = ?').run('Ursula K. Le Guin', leGuin.id);
    noteCatalogWrite(e.db);
    s.rematch();
    s.rematch();
    const told = notifications.notify.mock.calls.filter(
      (c) => c[0].event === 'hardcover_wanted_arrived',
    );
    expect(told).toHaveLength(1);
    expect(told[0][0].lines[0]).toMatch(/Left Hand of Darkness/);
  });
});

describe('the token store, the routes and the record kinds', () => {
  it('keeps the token encrypted and never sends it back', () => {
    const dir = makeTempDir('hardcover-token-');
    dirs.push(dir);
    const db = new Database(':memory:');
    db.exec(
      'CREATE TABLE hardcover_secrets (name TEXT PRIMARY KEY, ciphertext BLOB NOT NULL, nonce BLOB NOT NULL, tag BLOB NOT NULL, hint TEXT, updated_at INTEGER NOT NULL)',
    );
    const store = new HardcoverTokenStore(db, dir);
    expect(store.read()).toBeNull();
    expect(store.put('Bearer eyJhbGciOi.secret.value-abcd', 5)).toEqual({
      set: true,
      hint: 'abcd',
      updatedAt: 5,
    });
    const raw = db.prepare('SELECT ciphertext FROM hardcover_secrets').get() as {
      ciphertext: Buffer;
    };
    expect(raw.ciphertext.toString('utf8')).not.toContain('secret');
    expect(store.read()).toBe('eyJhbGciOi.secret.value-abcd');
    expect(() => store.put('two words')).toThrow();
    // Another key file: unreadable, asked again.
    fs.writeFileSync(`${dir}/hardcover-secrets.key`, Buffer.alloc(32, 1));
    expect(new HardcoverTokenStore(db, dir).read()).toBeNull();
    expect(new HardcoverTokenStore(db, dir).info().unreadable).toBe(true);
    store.remove();
    expect(store.read()).toBeNull();
    db.close();
  });

  it('serves the status without the token, saves settings and choices; devices cannot write entries', async () => {
    const { e, en, ja } = await env();
    const st: Stand = { shelves: SHELVES.map((s) => ({ ...s })), asked: [], headers: [] };
    const { s } = service(e.db, st, tokenStub(null));
    const app = express();
    app.use(express.json());
    app.use((_req, res, next) => {
      res.locals.auth = { user: listUsers(e.db)[0] };
      next();
    });
    app.use(createHardcoverRouter(s));
    app.use(
      (
        err: { status?: number; code?: string; message: string },
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        void _next;
        res.status(err.status ?? 500).json({ error: { code: err.code, message: err.message } });
      },
    );
    expect((await request(app).post('/hardcover/check-now')).status).toBe(409);
    expect((await request(app).put('/hardcover/settings').send({ enabled: true })).status).toBe(
      200,
    );
    expect((await request(app).post('/hardcover/check-now')).status).toBe(409);
    const put = await request(app).put('/hardcover/token').send({ token: 'tok-secret-5678' });
    expect(put.status).toBe(200);
    expect(JSON.stringify(put.body)).not.toContain('tok-secret');
    expect(put.body.token).toMatchObject({ set: true, hint: '5678' });
    await s.check('full');
    expect((await request(app).get('/hardcover/status')).body.matched).toBe(3);
    expect(
      (
        await request(app)
          .put('/hardcover/settings')
          .send({ libraries: [ja[0].id] })
      ).status,
    ).toBe(400);
    expect((await request(app).put('/hardcover/settings').send({ askAbove: -1 })).status).toBe(400);
    expect((await request(app).put('/hardcover/settings').send({ nope: 1 })).status).toBe(400);
    expect(
      (await request(app).put('/hardcover/choices/105').send({ bookId: en[4].id })).status,
    ).toBe(200);
    expect(
      (await request(app).put('/hardcover/choices/105').send({ bookId: ja[0].id })).status,
    ).toBe(404);
    expect((await request(app).put('/hardcover/choices/abc').send({ bookId: null })).status).toBe(
      400,
    );
    expect(
      (await request(app).get('/hardcover/books').query({ q: 'dune' })).body.books,
    ).toHaveLength(2);
    expect(
      (await request(app).post('/hardcover/reviewed')).body.settings.reviewedAt,
    ).not.toBeNull();
    expect((await request(app).delete('/hardcover/token')).body.token.set).toBe(false);

    // A device can't write a hardcover-entry; it can write hardcover-applied (checked).
    const user = listUsers(e.db)[0];
    const store = new SyncStore(e.db);
    e.db
      .prepare('INSERT INTO devices (id, user_id, created_at) VALUES (?, ?, 0)')
      .run('dev-1', user.id);
    const now = Date.now();
    const w = (kind: string, id: string, data: Record<string, unknown>) =>
      store.writeAs(user.id, 'dev-1', { kind, id, updatedAt: Date.now(), data }, now).status;
    expect(w('hardcover-entry', '101', {})).toBe('rejected');
    const ok = { hcBook: '101', list: 'read', dates: ['2025-02-01'], outcome: 'applied', at: now };
    expect(w('hardcover-applied', en[0].id, ok)).toBe('applied');
    expect(w('hardcover-applied', en[0].id, { ...ok, list: 'wish' })).toBe('rejected');
    expect(w('hardcover-applied', en[0].id, { ...ok, dates: ['yesterday'] })).toBe('rejected');
    expect(w('hardcover-applied', en[0].id, { ...ok, extra: 1 })).toBe('rejected');
  });
});
