/**
 * The Library's Overview tab (docs/design/library-overview.md): GET /overview on the shared
 * fixture (the web app's offline Library runs the same file through the same code), a collection's
 * own books, the cache, and the added: search term.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { computeOverview } from '../src/catalog/overview';
import { zonedDayStart } from '../src/catalog/search-sql';
import { listUsers } from '../src/db/users';
import { makeTestApp } from './helpers/test-app';

interface FixtureBook {
  id: string;
  library: string;
  series: string | null;
  index: number | null;
  chars: number | null;
  level: number | null;
  added: string;
  tags: string[];
  authors: string[];
}

const FIXTURE = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'fixtures', 'library-overview.json'), 'utf8'),
) as {
  books: FixtureBook[];
  states: Record<
    string,
    {
      status: string | null;
      readThroughs: { finished: boolean; finishedOn: string | null; startedOn: string | null }[];
    }
  >;
  expect: { all: Record<string, unknown>; byLibrary: Record<string, Record<string, unknown>> };
};

function setup() {
  const t = makeTestApp();
  if (!t.database.ok) throw new Error('no database');
  const db = t.database.db as Database.Database;
  const token = t.newUserToken();
  const userId = listUsers(db)[0].id;
  let rev = 1;
  const record = (kind: string, id: string, bookId: string | null, data: object) =>
    db
      .prepare(
        `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, deleted_at, rev, data, received_at)
         VALUES (?, ?, ?, ?, 'dev', ?, NULL, ?, ?, ?)`,
      )
      .run(userId, kind, id, bookId, 1, rev++, JSON.stringify(data), 1);

  for (const lib of ['L', 'M']) {
    db.prepare(
      `INSERT INTO libraries (id, folder, name, language, enabled, discovered_at, updated_at)
       VALUES (?, ?, ?, 'ja', 1, 0, 0)`,
    ).run(lib, lib, lib);
  }
  const ids = new Map<string, string>();
  const idOf = (table: string, name: string) => {
    db.prepare(`INSERT OR IGNORE INTO ${table} (name, name_fold) VALUES (?, ?)`).run(
      name,
      name.normalize('NFKC').toLowerCase(),
    );
    return (db.prepare(`SELECT id FROM ${table} WHERE name = ?`).get(name) as { id: number }).id;
  };
  for (const b of FIXTURE.books) {
    const id = randomUUID();
    ids.set(b.id, id);
    db.prepare(
      `INSERT INTO books (id, library_id, title, series_id, series_index, char_count, natively_level,
                          added_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
    ).run(
      id,
      b.library,
      b.id,
      b.series ? idOf('series', b.series) : null,
      b.index,
      b.chars,
      b.level,
      Date.parse(`${b.added}T08:00:00Z`),
    );
    db.prepare(
      `INSERT INTO book_sources (id, book_id, kind, library_id, calibre_uuid, created_at, updated_at)
       VALUES (?, ?, 'calibre', ?, ?, 0, 0)`,
    ).run(randomUUID(), id, b.library, randomUUID());
    for (const tag of b.tags) {
      db.prepare('INSERT INTO book_tags (book_id, tag_id) VALUES (?, ?)').run(
        id,
        idOf('tags', tag),
      );
    }
    b.authors.forEach((a, i) =>
      db
        .prepare('INSERT INTO book_authors (book_id, author_id, position) VALUES (?, ?, ?)')
        .run(id, idOf('authors', a), i),
    );
  }
  for (const [name, s] of Object.entries(FIXTURE.states)) {
    const id = ids.get(name)!;
    if (s.status) record('book-status', id, id, { status: s.status, auto: false });
    s.readThroughs.forEach((rt, i) =>
      record('read-through', `${id}:${i + 1}`, id, { number: i + 1, origin: 'reader', ...rt }),
    );
  }
  return { app: t.app, db, token, userId, ids, record };
}

describe('library overview', () => {
  let env: ReturnType<typeof setup>;
  beforeAll(() => {
    env = setup();
  });

  it('GET /overview answers the shared fixture, every library and each one', async () => {
    const res = await request(env.app)
      .get('/api/v1/overview')
      .set('Authorization', `Bearer ${env.token}`)
      .expect(200);
    // The fixture's months end in 2026-11; the route counts up to today.
    const { months: _months, ...all } = FIXTURE.expect.all;
    expect(res.body.all).toMatchObject(all);
    for (const [lib, expected] of Object.entries(FIXTURE.expect.byLibrary)) {
      expect(res.body.byLibrary[lib]).toMatchObject(expected);
    }
    expect(res.body.all.nextWaiting).toBeTypeOf('number');
    expect(res.body.countedAt).toBeTypeOf('number');
    // The popup's books: each bar's finished books by id.
    expect(res.body.all.levels[3].finishedIds).toEqual([env.ids.get('b1')]);
    expect(res.body.all.finishedDays[env.ids.get('b1')!]).toBe('2026-11-10');
    expect(typeof res.body.timeZone).toBe('string');
  });

  it('counts the months as the fixture says on its own day', () => {
    const answer = computeOverview(env.db, {
      userId: env.userId,
      levelBooks: 20,
      now: Date.parse('2026-11-20T12:00:00Z'),
      timeZone: 'UTC',
      bookIds: null,
    });
    expect(answer.all.months).toMatchObject(FIXTURE.expect.all.months);
  });

  it('a collection counts its own books only', async () => {
    const res = await request(env.app)
      .get('/api/v1/overview')
      .query({ scope: 'tag:ファンタジー' })
      .set('Authorization', `Bearer ${env.token}`)
      .expect(200);
    expect(res.body.all.books).toBe(3);
    expect(res.body.all.genres[0]).toMatchObject({ label: 'ファンタジー', books: 3 });
  });

  it('a new status is counted at once (the cache follows your records)', async () => {
    const b6 = env.ids.get('b6')!;
    env.record('book-status', b6, b6, { status: 'completed', auto: false });
    const res = await request(env.app)
      .get('/api/v1/overview')
      .set('Authorization', `Bearer ${env.token}`)
      .expect(200);
    expect(res.body.all.finished).toBe(3);
  });

  it('added: finds the books of a month, also through a range and comparisons', async () => {
    const titles = async (q: string) =>
      (
        await request(env.app)
          .get('/api/v1/books')
          .query({ q, limit: 50 })
          .set('Authorization', `Bearer ${env.token}`)
          .expect(200)
      ).body.books
        .map((b: { title: string }) => b.title)
        .sort();
    expect(await titles('added:2026-11')).toEqual(['b1', 'b2', 'b5']);
    expect(await titles('added:2026-09..2026-10')).toEqual(['b3', 'b6', 'b7']);
    expect(await titles('added:<2026')).toEqual(['b4']);
    expect(await titles('-added:2026')).toEqual(['b4']);
  });

  it('a day starts at midnight of its time zone', () => {
    expect(zonedDayStart('2026-11-01', 'UTC')).toBe(Date.parse('2026-11-01T00:00:00Z'));
    expect(zonedDayStart('2026-11-01', 'America/Denver')).toBe(Date.parse('2026-11-01T06:00:00Z'));
    // After the clock change (2026-11-01 02:00 MDT → 01:00 MST).
    expect(zonedDayStart('2026-11-02', 'America/Denver')).toBe(Date.parse('2026-11-02T07:00:00Z'));
    expect(zonedDayStart('2026-11-01', 'Asia/Tokyo')).toBe(Date.parse('2026-10-31T15:00:00Z'));
  });
});
