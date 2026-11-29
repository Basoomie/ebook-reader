/**
 * Tier lists (2026-11-28): the "tier-list" sync kind.
 */
import { randomUUID } from 'crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeTestApp } from './helpers/test-app';

async function setup() {
  const t = makeTestApp();
  const auth = { Authorization: `Bearer ${t.newUserToken('d')}` };
  const reg = await request(t.app)
    .post('/api/v1/devices/register')
    .set(auth)
    .send({ deviceId: randomUUID() });
  expect(reg.status).toBe(200);
  const push = async (changes: unknown[]) =>
    (await request(t.app).post('/api/v1/sync').set(auth).send({ changes })).body.results as {
      status: string;
      reason?: string;
    }[];
  const stored = (id: string) => {
    if (!t.database.ok) throw new Error('no db');
    return t.database.db
      .prepare(`SELECT data, deleted_at FROM sync_records WHERE kind = 'tier-list' AND id = ?`)
      .get(id) as { data: string; deleted_at: number | null } | undefined;
  };
  return { push, stored };
}

function list(over: Record<string, unknown> = {}) {
  return {
    name: 'My tier list',
    subtitle: '',
    unit: 'book',
    ranks: [
      { name: 'S', items: [randomUUID()] },
      { name: '横綱', items: [] },
    ],
    shelf: [randomUUID()],
    updatedAt: 1,
    ...over,
  };
}

describe('tier-list kind', () => {
  it('stores a valid list and refuses bad ones', async () => {
    const { push, stored } = await setup();
    const dup = randomUUID();
    const ids = Array.from({ length: 501 }, () => randomUUID());
    const cases: [string, unknown][] = [
      [randomUUID(), list()],
      ['not-a-uuid', list()],
      [randomUUID(), list({ name: '  ' })],
      [randomUUID(), list({ name: 'x'.repeat(81) })],
      [randomUUID(), list({ unit: 'author' })],
      [randomUUID(), list({ ranks: [] })],
      [randomUUID(), list({ ranks: Array.from({ length: 9 }, () => ({ name: 'A', items: [] })) })],
      [randomUUID(), list({ ranks: [{ name: '1234567890123', items: [] }] })],
      [randomUUID(), list({ ranks: [{ name: 'S', items: ['book'] }] })],
      [randomUUID(), list({ ranks: [{ name: 'S', items: [dup] }], shelf: [dup] })],
      [randomUUID(), list({ ranks: [{ name: 'S', items: ids }] })],
      [randomUUID(), list({ extra: 1 })],
      [randomUUID(), list({ updatedAt: 'now' })],
    ];
    const results = await push(
      cases.map(([id, data]) => ({ kind: 'tier-list', id, updatedAt: 1, data })),
    );
    expect(results.map((r) => r.status)).toEqual([
      'applied',
      ...Array(cases.length - 1).fill('rejected'),
    ]);
    const saved = JSON.parse(stored(cases[0][0])!.data);
    expect(saved.ranks).toHaveLength(2);
    expect(saved.unit).toBe('book');
  });

  it('accepts 8 ranks and 500 books, a 12-character rank name and series lists', async () => {
    const { push } = await setup();
    const ids = Array.from({ length: 500 }, () => randomUUID());
    const ranks = Array.from({ length: 8 }, (_, i) => ({
      name: i === 0 ? '123456789012' : String(i),
      items: ids.slice(i * 50, i * 50 + 50),
    }));
    const results = await push([
      {
        kind: 'tier-list',
        id: randomUUID(),
        updatedAt: 1,
        data: list({ ranks, shelf: ids.slice(400), unit: 'series', subtitle: 'Light novels' }),
      },
    ]);
    expect(results[0].status).toBe('applied');
  });

  it('keeps nothing once deleted', async () => {
    const { push, stored } = await setup();
    const id = randomUUID();
    await push([{ kind: 'tier-list', id, updatedAt: 1, data: list() }]);
    const del = await push([{ kind: 'tier-list', id, updatedAt: 2, deletedAt: 2 }]);
    expect(del[0].status).toBe('applied');
    expect(JSON.parse(stored(id)!.data)).toEqual({});
  });
});
