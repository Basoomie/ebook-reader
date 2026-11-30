/**
 * Recently viewed (2026-11-24): the "recently-viewed" sync kind.
 */
import { randomUUID } from 'crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { fnv1a64 } from '../src/sync/kinds';
import { makeTestApp } from './helpers/test-app';

async function setup() {
  const t = makeTestApp();
  const auth = { Authorization: `Bearer ${t.newUserToken('d')}` };
  const deviceId = randomUUID();
  const reg = await request(t.app).post('/api/v1/devices/register').set(auth).send({ deviceId });
  expect(reg.status).toBe(200);
  const push = async (changes: unknown[]) =>
    (await request(t.app).post('/api/v1/sync').set(auth).send({ changes })).body.results as {
      status: string;
      reason?: string;
    }[];
  const stored = (id: string) => {
    if (!t.database.ok) throw new Error('no db');
    return t.database.db
      .prepare(
        `SELECT data, deleted_at FROM sync_records WHERE kind = 'recently-viewed' AND id = ?`,
      )
      .get(id) as { data: string; deleted_at: number | null } | undefined;
  };
  return { push, stored, deviceId };
}

describe('recently-viewed kind', () => {
  it('stores a view per book and refuses bad ones', async () => {
    const { push, stored, deviceId } = await setup();
    const now = Date.now();
    const change = (id: string, data: unknown) => ({
      kind: 'recently-viewed',
      id,
      updatedAt: now,
      data,
    });
    const bookId = randomUUID();
    const results = await push([
      change(bookId, { viewedAt: now }),
      change('not-a-book', { viewedAt: now }),
      change(`local:${deviceId}:12`, { viewedAt: now }),
      change(randomUUID(), { viewedAt: 'now' }),
      change(randomUUID(), { viewedAt: -1 }),
      change(randomUUID(), { viewedAt: now, title: '化物語' }),
      change(randomUUID(), null),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      'applied',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(JSON.parse(stored(bookId)!.data)).toEqual({ viewedAt: now });
  });

  it('keeps nothing once a book is removed, and a later view brings it back', async () => {
    const { push, stored } = await setup();
    const bookId = randomUUID();
    const now = Date.now();
    await push([{ kind: 'recently-viewed', id: bookId, updatedAt: now, data: { viewedAt: now } }]);
    const del = await push([
      { kind: 'recently-viewed', id: bookId, updatedAt: now + 1, deletedAt: now + 1 },
    ]);
    expect(del[0].status).toBe('applied');
    const row = stored(bookId)!;
    expect(row.deleted_at).not.toBeNull();
    expect(JSON.parse(row.data)).toEqual({});
    const again = await push([
      { kind: 'recently-viewed', id: bookId, updatedAt: now + 2, data: { viewedAt: now + 2 } },
    ]);
    expect(again[0].status).toBe('applied');
    expect(stored(bookId)!.deleted_at).toBeNull();
  });
});

describe('recently-viewed kind: series, authors and tags (part 2)', () => {
  it('hashes like the web app', () => {
    // The web app's fnv1a64 test vectors (lib/search-history/search-history.test.ts).
    expect(fnv1a64('')).toBe('cbf29ce484222325');
    expect(fnv1a64('a')).toBe('af63dc4c8601ec8c');
    expect(fnv1a64('foobar')).toBe('85944171f73967e8');
  });

  it('stores a viewed group under the id of its kind, library and name', async () => {
    const { push, stored } = await setup();
    const now = Date.now();
    const idOf = (by: string, library: string, name: string) =>
      `g:${fnv1a64(`${by}\u0000${library}\u0000${name}`)}`;
    const change = (id: string, data: unknown) => ({
      kind: 'recently-viewed',
      id,
      updatedAt: now,
      data,
    });
    const good = { viewedAt: now, by: 'series', name: '月と灯台', library: '' };
    const series = idOf('series', '', '月と灯台');
    const results = await push([
      change(series, good),
      // The id must match the data.
      change(idOf('series', 'lib', '月と灯台'), good),
      change(idOf('shelf', '', 'x'), { ...good, by: 'shelf', name: 'x' }),
      change(idOf('tag', '', ''), { ...good, by: 'tag', name: '' }),
      change(idOf('tag', '', 'SF'), { viewedAt: now, by: 'tag', name: 'SF' }),
      change(idOf('tag', '', 'SF'), { ...good, by: 'tag', name: 'SF', title: 'x' }),
      change('g:nothex', good),
    ]);
    expect(results.map((r) => r.status)).toEqual([
      'applied',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(JSON.parse(stored(series)!.data)).toEqual(good);
    const del = await push([
      { kind: 'recently-viewed', id: series, updatedAt: now + 1, deletedAt: now + 1 },
    ]);
    expect(del[0].status).toBe('applied');
    expect(JSON.parse(stored(series)!.data)).toEqual({});
  });
});
