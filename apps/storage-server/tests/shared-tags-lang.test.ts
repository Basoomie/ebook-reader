/**
 * One tag across languages, and lang: (2026-12-07; the web app's lib/library/tag-terms.ts and
 * languages.ts). Stage 5's Japanese and English labels of a term are one tag in the reader (the
 * guard keeps an English label that means something else on its book apart); lang: filters by the
 * book's languages.
 */
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { listUsers } from '../src/db/users';
import { calibreDate, CalibreRoot, FixtureBook } from './helpers/calibre-fixture';
import { enableLibrary, IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';

const envs: IndexerEnv[] = [];
afterEach(async () => {
  while (envs.length) await envs.pop()!.close();
});

const BASE = Date.UTC(2026, 0, 1);

const JA: (FixtureBook & { langs: string[] })[] = [
  { title: 'J1', authors: ['Aoi'], tags: ['ファンタジー', 'ライトノベル'], langs: ['jpn'] },
  { title: 'J2', authors: ['Aoi'], tags: ['ファンタジー', '異世界'], langs: ['jpn', 'eng'] },
  { title: 'J3', authors: ['Aoi'], tags: ['商売・経営', '小説'], langs: [] },
];
const EN: (FixtureBook & { langs: string[] })[] = [
  { title: 'E1', authors: ['Ann'], tags: ['Fantasy', 'Novel'], langs: ['eng'] },
  // An import's own "Business" on a business book: not the story tag 商売・経営 (the guard).
  { title: 'E2', authors: ['Ann'], tags: ['Business', 'Nonfiction'], langs: ['eng'] },
  { title: 'E3', authors: ['Ann'], tags: ['Business', 'Novel'], langs: ['fra'] },
  // Both labels of one term on one book: counted once.
  { title: 'E4', authors: ['Ann'], tags: ['Fantasy', 'ファンタジー', 'Novel'], langs: ['eng'] },
];

interface Card {
  name: string | null;
  bookCount: number;
  plain?: boolean;
}

async function env() {
  const root = new CalibreRoot();
  const ja = root.library('ja');
  const en = root.library('en');
  let i = 0;
  for (const b of JA) {
    await ja.addBook({ timestamp: calibreDate(new Date(BASE + i++ * 60_000)), ...b });
  }
  for (const b of EN) {
    await en.addBook({ timestamp: calibreDate(new Date(BASE + i++ * 60_000)), ...b });
  }
  const e = makeIndexerEnv(root.dir);
  envs.push(e);
  await e.indexer.start({ timer: false });
  const jaId = enableLibrary(e.db, 'ja', 'ja');
  const enId = enableLibrary(e.db, 'en', 'en');
  await e.indexer.tick();
  for (const b of [...JA, ...EN]) {
    e.db
      .prepare('UPDATE books SET languages = ? WHERE title = ?')
      .run(JSON.stringify(b.langs), b.title);
  }
  const user = listUsers(e.db)[0];
  const auth = { Authorization: `Bearer ${e.token()}` };
  const titles = new Map(
    (e.db.prepare('SELECT id, title FROM books').all() as { id: string; title: string }[]).map(
      (r) => [r.id, r.title],
    ),
  );
  let rev = 1;
  const setting = (key: string, value: string) =>
    e.db
      .prepare(
        `INSERT OR REPLACE INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, deleted_at, rev, data, received_at)
         VALUES (?, 'setting', ?, NULL, 'dev', ?, NULL, ?, ?, ?)`,
      )
      .run(user.id, `global:${key}`, BASE + rev, rev++, JSON.stringify({ value }), BASE);
  const get = async (path: string, query: Record<string, string>) => {
    const res = await request(e.app).get(`/api/v1${path}`).query(query).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const tags = async (query: Record<string, string> = {}) =>
    ((await get('/groups', { by: 'tag', ...query })).groups as Card[]).map((g) =>
      g.plain ? `${g.name} (plain) ${g.bookCount}` : `${g.name} ${g.bookCount}`,
    );
  const books = async (query: Record<string, string>) =>
    ((await get('/books', { limit: '200', ...query })).books as { id: string }[])
      .map((b) => titles.get(b.id))
      .sort();
  return { e, jaId, enId, setting, get, tags, books };
}

const sorted = (list: string[]) => [...list].sort();

describe('one tag across languages', () => {
  it('lists one-language libraries exactly as their own tags', async () => {
    const c = await env();
    expect(sorted(await c.tags({ library: c.jaId }))).toEqual(
      sorted(['ファンタジー 2', 'ライトノベル 1', '異世界 1', '商売・経営 1', '小説 1']),
    );
  });

  it('shows both labels of a term in a mixed view, the guarded label apart', async () => {
    const c = await env();
    expect(sorted(await c.tags())).toEqual(
      sorted([
        'ファンタジー · Fantasy 4',
        'Novel · 小説 4',
        'ライトノベル · Light novel 1',
        '異世界 · Isekai 1',
        '商売・経営 · Business 2',
        'Nonfiction · ノンフィクション 1',
        'Business (plain) 1',
      ]),
    );
  });

  it('follows the setting: the label most books carry, or both only where both are used', async () => {
    const c = await env();
    c.setting('tagLabelsMixed', 'most');
    expect(await c.tags()).toContain('ファンタジー 4');
    expect(await c.tags()).toContain('Novel 4');
    c.setting('tagLabelsMixed', 'used');
    const used = await c.tags();
    expect(used).toContain('ファンタジー · Fantasy 4');
    expect(used).toContain('異世界 1');
  });

  it('shows the asked language under lang:', async () => {
    const c = await env();
    const names = await c.tags({ q: 'lang:en' });
    expect(names).toContain('Fantasy 4');
  });

  it("opens a term's books by either label and a guarded label's own group", async () => {
    const c = await env();
    const all = ['E1', 'E4', 'J1', 'J2'];
    expect(await c.books({ by: 'tag', group: 'Fantasy' })).toEqual(all);
    expect(await c.books({ by: 'tag', group: 'ファンタジー' })).toEqual(all);
    expect(await c.books({ by: 'tag', group: 'ファンタジー · Fantasy' })).toEqual(all);
    expect(await c.books({ by: 'tag', group: 'Business' })).toEqual(['E3', 'J3']);
    expect(await c.books({ by: 'tag', group: 'Business', plain: '1' })).toEqual(['E2']);
  });

  it('finds a term through either label in tag:, never a guarded label', async () => {
    const c = await env();
    expect(await c.books({ q: 'tag:fantasy' })).toEqual(['E1', 'E4', 'J1', 'J2']);
    expect(await c.books({ q: 'tag:=ファンタジー' })).toEqual(['E1', 'E4', 'J1', 'J2']);
    expect(await c.books({ q: 'tag:商売' })).toEqual(['E3', 'J3']);
    // The book's own tag name still matches, as before.
    expect(await c.books({ q: 'tag:=Business' })).toEqual(['E2', 'E3', 'J3']);
    expect(await c.books({ q: '-tag:fantasy' })).toEqual(['E2', 'E3', 'J3']);
  });

  it('suggests a term once, by the label most of its books carry', async () => {
    const c = await env();
    const { names } = await c.get('/names', { field: 'tag', text: 'fan' });
    expect(names[0]).toEqual({ name: 'ファンタジー', count: 4, detail: 'Fantasy' });
  });

  it('counts the Overview by term (both labels)', async () => {
    const c = await env();
    const body = await c.get('/overview', {});
    const all = body.all ?? body.overview?.all ?? body;
    const formats = all.textFormats.map((f: { label: string; books: number }) => [
      f.label,
      f.books,
    ]);
    expect(formats).toContainEqual(['Novel · 小説', 4]);
    const genres = all.genres.map((g: { label: string; books: number }) => [g.label, g.books]);
    expect(genres).toContainEqual(['ファンタジー · Fantasy', 4]);
    const en = (body.byLibrary ?? body.overview.byLibrary)[c.enId];
    // english-library's formats (no longer "no format" for every book).
    expect(en.textFormats.map((f: { label: string; books: number }) => [f.label, f.books])).toEqual(
      [
        ['Novel · 小説', 3],
        ['Nonfiction · ノンフィクション', 1],
      ],
    );
  });
});

describe('lang:', () => {
  it('filters by the book languages, either code, any of, only, none', async () => {
    const c = await env();
    expect(await c.books({ q: 'lang:ja' })).toEqual(['J1', 'J2']);
    expect(await c.books({ q: 'lang:jpn' })).toEqual(['J1', 'J2']);
    expect(await c.books({ q: 'lang:=ja' })).toEqual(['J1']);
    expect(await c.books({ q: 'lang:fr,ja' })).toEqual(['E3', 'J1', 'J2']);
    expect(await c.books({ q: 'lang:fre' })).toEqual(['E3']);
    expect(await c.books({ q: 'lang:none' })).toEqual(['J3']);
    expect(await c.books({ q: '-lang:en' })).toEqual(['E3', 'J1', 'J3']);
  });

  it('sends each book its languages in lists', async () => {
    const c = await env();
    const { books } = await c.get('/books', { q: 'lang:=ja' });
    expect(books[0].languages).toEqual(['jpn']);
  });
});
