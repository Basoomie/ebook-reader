import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { isNeighbourKey, isOneSlip, suggestionCandidates } from '../src/catalog/did-you-mean';
import { commonForms, KANJI_GROUPS } from '../src/catalog/kanji-forms';
import { noteCatalogWrite } from '../src/catalog/catalog-version';
import { foldForSearch } from '../src/catalog/fold';
import { copyRealFixture } from './helpers/calibre-fixture';
import { enableLibrary, IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';

/** "Did you mean" (2026-12-24): GET /api/v1/books/suggestion. */

const envs: IndexerEnv[] = [];
afterEach(async () => {
  while (envs.length) await envs.pop()!.close();
});

/** The real fixture with its first books renamed. */
async function libraryWith(titles: string[]) {
  const { root, folder } = copyRealFixture();
  const e = makeIndexerEnv(root);
  envs.push(e);
  await e.indexer.start({ timer: false });
  const libId = enableLibrary(e.db, folder);
  await e.indexer.tick();
  const ids = e.db.prepare('SELECT id FROM books ORDER BY id').pluck().all() as string[];
  expect(ids.length).toBeGreaterThanOrEqual(titles.length);
  titles.forEach((title, i) =>
    e.db
      .prepare('UPDATE books SET title = ?, title_fold = ? WHERE id = ?')
      .run(title, foldForSearch(title), ids[i]),
  );
  noteCatalogWrite(e.db);
  const auth = { Authorization: `Bearer ${e.token()}` };
  const ask = async (q: string, more: Record<string, string> = {}) => {
    const res = await request(e.app)
      .get('/api/v1/books/suggestion')
      .query({ q, ...more })
      .set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.query as string | null;
  };
  const books = async (q: string) =>
    (await request(e.app).get('/api/v1/books').query({ q }).set(auth)).body.books.length as number;
  return { e, libId, ids, ask, books };
}

describe('GET /books/suggestion', () => {
  it('offers the library’s spelling of the same kanji and a word one slip away', async () => {
    const { ask, books } = await libraryWith([
      '凜として弓を引く',
      'Popular Science Monthly',
      'ハーフエルフの冒険',
      '𠮷野家の澤口さん',
    ]);
    for (const [typed, want] of [
      ['凛として弓を引く', '凜として弓を引く'],
      ['title:凛として', 'title:凜として'],
      ['"凛として弓"', '"凜として弓"'],
      ['吉野家の沢口', '𠮷野家の澤口'],
      ['家の沢口', '家の澤口'],
      ['sxience', 'science'],
      ['popular sxience', 'popular science'],
      ['title:sxience', 'title:science'],
      ['ハーフエフル', 'ハーフエルフ'],
    ]) {
      expect(await books(typed), typed).toBe(0);
      expect(await ask(typed), typed).toBe(want);
      expect(await books(want), want).toBeGreaterThan(0);
    }
  });

  it('offers nothing for exact, excluded, tag and pattern terms, or an unknown word', async () => {
    const { ask } = await libraryWith(['Popular Science Monthly', '凜として弓を引く']);
    for (const q of [
      'title:=sxience',
      '-sxience',
      'tag:sxience',
      '/sxience/',
      'sxience /x/',
      'zzzzzzz',
      'sci',
      'chars:<5',
      '弓道',
      '',
    ])
      expect(await ask(q), q).toBeNull();
  });

  it('offers only what the open list has', async () => {
    const { e, ids, libId, ask } = await libraryWith(['Popular Science Monthly']);
    expect(await ask('sxience', { library: libId })).toBe('science');
    expect(await ask('sxience', { library: '00000000-0000-4000-8000-000000000000' })).toBeNull();
    expect(await ask('sxience', { scope: 'title:popular' })).toBe('science');
    expect(await ask('sxience', { scope: 'title:nothinghere' })).toBeNull();
    expect(await ask('sxience status:completed')).toBeNull();
    // The Authors tab lists authors: a book without one shows nothing there.
    expect(await ask('sxience', { tab: 'author' })).toBe('science');
    e.db.prepare('DELETE FROM book_authors WHERE book_id = ?').run(ids[0]);
    expect(await ask('sxience', { tab: 'author' })).toBeNull();
  });

  it('reads the names again when the books change', async () => {
    const { e, ids, ask } = await libraryWith(['Popular Science Monthly']);
    expect(await ask('sxience')).toBe('science');
    e.db.prepare("UPDATE books SET title = 'x', title_fold = 'x' WHERE id = ?").run(ids[0]);
    noteCatalogWrite(e.db);
    expect(await ask('sxience')).toBeNull();
    // A broken search has none either; the list reports its error.
    expect(suggestionCandidates(e.db, { query: 'chars:abc', version: 'v' })).toEqual([]);
  });
});

describe('the rules', () => {
  it('one slip', () => {
    for (const w of ['sxience', 'cience', 'sciience', 'csience', 'scienc', 'sciencee'])
      expect(isOneSlip(w, 'science'), w).toBe(true);
    for (const w of ['science', 'sxiemce', 'scienceee', 'ecnics', 'csiecne'])
      expect(isOneSlip(w, 'science'), w).toBe(false);
    expect(isNeighbourKey('sxience', 'science')).toBe(true);
    expect(isNeighbourKey('spience', 'science')).toBe(false);
  });

  it('every kanji is in one group, as search text has it', () => {
    const all = KANJI_GROUPS.flat();
    expect(new Set(all).size).toBe(all.length);
    for (const g of KANJI_GROUPS) expect(g.length).toBeGreaterThan(1);
    for (const k of all) expect(foldForSearch(k)).toBe(k);
    expect(commonForms('凜と澤と闇')).toBe('凛と沢と闇');
  });
});
