/**
 * The Filters panel's numbers (GET /facets, src/catalog/facets.ts): each equals what the list
 * itself counts for the search a tick would write, on every tab and with every kind of pick.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { noteCatalogWrite } from '../src/catalog/catalog-version';
import { TAG_TERMS } from '../src/catalog/tag-terms';
import { calibreDate, CalibreRoot, FixtureBook } from './helpers/calibre-fixture';
import { enableLibrary, IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';

const BASE = Date.UTC(2026, 0, 1);
const JA: FixtureBook[] = [
  {
    title: 'J1',
    authors: ['Aoi'],
    tags: ['ファンタジー', 'ライトノベル'],
    series: { name: 'S1', index: 1 },
  },
  {
    title: 'J2',
    authors: ['Aoi'],
    tags: ['ファンタジー', '異世界', '恋愛', 'ライトノベル'],
    series: { name: 'S1', index: 2 },
  },
  { title: 'J3', authors: ['Beni', 'Aoi'], tags: ['商売・経営', '小説', '恋愛'] },
  {
    title: 'J4',
    authors: ['Beni'],
    tags: ['ミステリー・サスペンス', '恋愛', 'マンガ'],
    series: { name: 'S2', index: 1 },
  },
  { title: 'J5', authors: ['Beni'], tags: ['マンガ'], series: { name: 'S2', index: 2 } },
];
const EN: FixtureBook[] = [
  { title: 'E1', authors: ['Ann'], tags: ['Fantasy', 'Novel'], series: { name: 'S1', index: 1 } },
  // A guarded label: "Business" here isn't the story tag 商売・経営.
  { title: 'E2', authors: ['Ann'], tags: ['Business', 'Nonfiction'] },
  { title: 'E3', authors: ['Ann', 'Cid'], tags: ['Business', 'Novel', 'Romance'] },
  // Another spelling of a label, which tag:=Romance finds too.
  { title: 'E4', authors: ['Cid'], tags: ['ROMANCE', 'Fantasy', 'ファンタジー', 'Novel'] },
];

let e: IndexerEnv;
let jaId: string;
let enId: string;

beforeAll(async () => {
  const root = new CalibreRoot();
  let i = 0;
  for (const [name, books] of [
    ['ja', JA],
    ['en', EN],
  ] as const) {
    const lib = root.library(name);
    for (const b of books) {
      await lib.addBook({ timestamp: calibreDate(new Date(BASE + i++ * 60_000)), ...b });
    }
  }
  e = makeIndexerEnv(root.dir);
  await e.indexer.start({ timer: false });
  jaId = enableLibrary(e.db, 'ja', 'ja');
  enId = enableLibrary(e.db, 'en', 'en');
  await e.indexer.tick();
});
afterAll(() => e.close());

const get = async (path: string, query: Record<string, string>) => {
  const res = await request(e.app)
    .get(`/api/v1${path}`)
    .query(query)
    .set({ Authorization: `Bearer ${e.token()}` });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

const quoted = (label: string) => (/[\s,]/.test(label) ? `"${label}"` : label);

/** The list's own count for a search. */
async function listed(q: string, filter: Record<string, string>, tab?: string): Promise<number> {
  const query = { ...filter, ...(q ? { q } : {}) };
  if (!tab) return (await get('/books/count', query)).count;
  return (await get('/groups', { ...query, by: tab, limit: '1' })).total;
}

/** Nothing of the kind is picked: a tag's number is the list's with that tag added. */
async function checkOpen(q: string, filter: Record<string, string>, kinds: string[], tab?: string) {
  const { counts, lang, total } = await get('/facets', {
    ...filter,
    ...(q ? { q } : {}),
    ...(tab ? { tab } : {}),
  });
  expect(total, `total of "${q}"`).toBe(await listed(q, filter, tab));
  for (const t of TAG_TERMS.filter((x) => kinds.includes(x.kind))) {
    if (counts[t.id] === 0 && !['romance', 'fantasy'].includes(t.en.toLowerCase())) {
      // Tags nobody has: a few are enough.
      if (t.en.length % 5) continue;
    }
    const expected = await listed(
      `${q} tag:=${quoted(t[lang as 'ja' | 'en'])}`.trim(),
      filter,
      tab,
    );
    expect(counts[t.id], `${t.en} in "${q}" ${tab ?? 'all'}`).toBe(expected);
  }
}

const EVERY = ['format', 'genre', 'subject', 'story', 'adaptation'];

describe('GET /facets', () => {
  it('equals the list with the tag added, in every library and with typed filters', async () => {
    await checkOpen('', {}, EVERY);
    await checkOpen('', { library: jaId }, EVERY);
    await checkOpen('', { library: enId }, EVERY);
    await checkOpen('author:Aoi', {}, EVERY);
    await checkOpen('tag:=ライトノベル', {}, ['genre', 'story']);
    await checkOpen('-tag:=恋愛', {}, ['format', 'story']);
  });

  it('counts series and authors on their tabs, as the tab does', async () => {
    await checkOpen('', {}, EVERY, 'series');
    await checkOpen('author:Aoi', {}, EVERY, 'author');
    await checkOpen('author:Aoi', { library: jaId }, ['genre'], 'series');
  });

  it('counts inside an open group and a scope', async () => {
    await checkOpen('', { by: 'series', group: 'S1' }, EVERY);
    await checkOpen('', { scope: 'author:Beni' }, ['genre', 'format']);
  });

  it('shows English labels only in a library that uses them', async () => {
    expect((await get('/facets', {})).lang).toBe('ja');
    expect((await get('/facets', { library: enId })).lang).toBe('en');
  });

  it('counts picks: any does not narrow its kind, all does, left out shows what it hides', async () => {
    const id = (en: string) => TAG_TERMS.find((t) => t.en === en)!.id;
    const count = async (q: string, en: string) => (await get('/facets', { q })).counts[id(en)];
    // Any: a second genre shows its own books.
    expect(await count('tag:=ファンタジー', 'Mystery & suspense')).toBe(
      await listed('tag:=ミステリー・サスペンス', {}),
    );
    expect(await count('tag:=ファンタジー', 'Fantasy')).toBe(await listed('tag:=ファンタジー', {}));
    // All: only the books that have both.
    expect(await count('tag:=ファンタジー tag:=恋愛', 'Fantasy')).toBe(
      await listed('tag:=ファンタジー tag:=恋愛', {}),
    );
    // Left out: the books this hides from the list.
    const hidden =
      (await listed('tag:=ファンタジー', {})) - (await listed('tag:=ファンタジー -tag:=恋愛', {}));
    expect(hidden).toBeGreaterThan(0);
    expect(await count('tag:=ファンタジー -tag:=恋愛', 'Romance')).toBe(hidden);
  });

  it('follows a change of the books', async () => {
    const before = (await get('/facets', {})).totals;
    const fantasy = TAG_TERMS.find((t) => t.en === 'Fantasy')!.id;
    e.db
      .prepare(
        "UPDATE book_sources SET missing_at = 1 WHERE book_id = (SELECT id FROM books WHERE title = 'J1')",
      )
      .run();
    noteCatalogWrite(e.db);
    expect((await get('/facets', {})).totals[fantasy]).toBe(before[fantasy] - 1);
  });
});
