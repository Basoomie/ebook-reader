/**
 * The user's own tags as terms of the reader (2026-12-28; src/catalog/user-terms.ts): a tag added
 * to "Tags you can pick" with a Japanese and an English name is one tag in the Library under both
 * names; removed, its names are two plain tags again and the vocabulary's rows are as before.
 * The tags here are made up: nothing in the code names a tag of the user's.
 */
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { changeTagList } from '../src/cleanup/stage5/tag-list';
import { TAG_TERMS, TERM_INDEX, applyUserTerms } from '../src/catalog/tag-terms';
import { termGidOf, termOfGid } from '../src/catalog/tag-groups';
import { syncUserTerms, userTermsOf } from '../src/catalog/user-terms';
import { calibreDate, CalibreRoot, FixtureBook } from './helpers/calibre-fixture';
import { enableLibrary, IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';

const envs: IndexerEnv[] = [];
afterEach(async () => {
  while (envs.length) {
    const e = envs.pop()!;
    applyUserTerms(e.db, []);
    await e.close();
  }
});

const BASE = Date.UTC(2026, 0, 1);
const JA: FixtureBook[] = [
  { title: 'J1', authors: ['Aoi'], tags: ['双子', 'ファンタジー', 'ライトノベル'] },
  { title: 'J2', authors: ['Aoi'], tags: ['双子', '小説'] },
];
const EN: FixtureBook[] = [
  { title: 'E1', authors: ['Ann'], tags: ['Twins', 'Fantasy', 'Novel'] },
  // An import's own "Twins" on a nonfiction book: the guard keeps it apart, as for the vocabulary.
  { title: 'E2', authors: ['Ann'], tags: ['Twins', 'Nonfiction'] },
];
const TWINS = { id: 'zz-two', group: 'tag', ja: '双子', en: 'Twins' };

const rowsOf = (db: IndexerEnv['db']) =>
  db
    .prepare(
      'SELECT label, label_fold, term, lang, kind, guard, raises FROM term_labels ORDER BY rowid',
    )
    .raw()
    .all() as string[][];

async function env() {
  const root = new CalibreRoot();
  const ja = root.library('ja');
  const en = root.library('en');
  let i = 0;
  for (const b of JA)
    await ja.addBook({ timestamp: calibreDate(new Date(BASE + i++ * 60_000)), ...b });
  for (const b of EN)
    await en.addBook({ timestamp: calibreDate(new Date(BASE + i++ * 60_000)), ...b });
  const e = makeIndexerEnv(root.dir);
  envs.push(e);
  await e.indexer.start({ timer: false });
  enableLibrary(e.db, 'ja', 'ja');
  enableLibrary(e.db, 'en', 'en');
  await e.indexer.tick();
  const auth = { Authorization: `Bearer ${e.token()}` };
  const get = async (route: string, query: Record<string, string>) => {
    const res = await request(e.app).get(`/api/v1${route}`).query(query).set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const tags = async () =>
    (
      (await get('/groups', { by: 'tag' })).groups as {
        name: string | null;
        bookCount: number;
        plain?: boolean;
      }[]
    )
      .map((g) => (g.plain ? `${g.name} (plain) ${g.bookCount}` : `${g.name} ${g.bookCount}`))
      .sort();
  const books = async (q: string) =>
    ((await get('/books', { limit: '50', q })).books as { title: string }[])
      .map((b) => b.title)
      .sort();
  return { e, get, tags, books };
}

describe('the tags you added, as one tag across languages', () => {
  it('pairs the two names while the tag is on the list, and not after', async () => {
    const c = await env();
    const builtIn = rowsOf(c.e.db);
    const terms = TAG_TERMS.length;
    const fantasyGid = termGidOf(TAG_TERMS.find((t) => t.id === 'fantasy')!);
    const plain = await c.tags();
    expect(plain).toContain('双子 2');
    expect(plain).toContain('Twins 2');
    expect(await c.books('tag:=双子')).toEqual(['J1', 'J2']);
    const facetsBefore = await c.get('/facets', {});

    // On the list: two rows more, after the vocabulary's, and one group for both names.
    expect(applyUserTerms(c.e.db, [TWINS])).toBe(true);
    expect(rowsOf(c.e.db)).toEqual([
      ...builtIn,
      ['双子', '双子', 'user:zz-two', 'ja', 'story', null, null],
      ['Twins', 'twins', 'user:zz-two', 'en', 'story', 'nf', null],
    ]);
    expect(TAG_TERMS).toHaveLength(terms + 1);
    expect(TERM_INDEX.get('user:zz-two')).toBe(terms);
    expect(termOfGid(-(terms + 1))?.id).toBe('user:zz-two');
    expect(termGidOf(TAG_TERMS.find((t) => t.id === 'fantasy')!)).toBe(fantasyGid);
    const paired = await c.tags();
    expect(paired).toContain('双子 · Twins 3');
    expect(paired).toContain('Twins (plain) 1');
    expect(paired).not.toContain('双子 2');
    expect(paired.filter((g) => !/双子|Twins/.test(g))).toEqual(
      plain.filter((g) => !/双子|Twins/.test(g)),
    );
    // Either name finds the term's books (never the guarded one through the other name).
    expect(await c.books('tag:=双子')).toEqual(['E1', 'J1', 'J2']);
    expect(await c.books('tag:twins')).toEqual(['E1', 'E2', 'J1', 'J2']);
    // The Filters panel counts it as one row (the search worker has the term too).
    const facets = await c.get('/facets', {});
    expect(facets.counts['user:zz-two']).toBe(3);
    expect(facets.totals['user:zz-two']).toBe(3);
    expect(facets.counts.fantasy).toBe(facetsBefore.counts.fantasy);
    // The same list again: nothing is written.
    expect(applyUserTerms(c.e.db, [TWINS])).toBe(false);

    // Off the list: two plain tags again, the vocabulary's rows exactly as before.
    expect(applyUserTerms(c.e.db, [])).toBe(true);
    expect(rowsOf(c.e.db)).toEqual(builtIn);
    expect(TAG_TERMS).toHaveLength(terms);
    expect(await c.tags()).toEqual(plain);
    expect(await c.books('tag:=双子')).toEqual(['J1', 'J2']);
    expect(await c.get('/facets', {})).toEqual(facetsBefore);
  });

  it('follows the cleanup setting, at the start and after a change', async () => {
    const c = await env();
    const builtIn = rowsOf(c.e.db);
    const state = initCleanupDatabase(makeTempDir('user-terms'));
    if (!state.ok) throw new Error(state.error);
    const cleanup = state.db;
    try {
      // A fresh list: the vocabulary alone, nothing written.
      expect(userTermsOf(cleanup)).toEqual([]);
      expect(syncUserTerms(c.e.db, cleanup)).toBe(false);
      expect(rowsOf(c.e.db)).toEqual(builtIn);

      const s = getSettings(cleanup);
      const added = changeTagList(s.tagList, s.customTags, {
        group: 'tag',
        add: '双子',
        en: 'Twins',
      });
      updateSettings(cleanup, { tagList: added.tagList, customTags: added.customTags });
      expect(userTermsOf(cleanup)).toEqual([
        expect.objectContaining({ group: 'tag', ja: '双子', en: 'Twins' }),
      ]);
      expect(syncUserTerms(c.e.db, cleanup)).toBe(true);
      expect(await c.tags()).toContain('双子 · Twins 3');

      // A program that was never given the list (the CLI) leaves the user's rows alone.
      const withTerm = rowsOf(c.e.db);
      expect(withTerm).toHaveLength(builtIn.length + 2);
      vi.resetModules();
      const fresh = await import('../src/catalog/tag-terms');
      expect(fresh.syncTermLabels(c.e.db)).toBe(false);
      c.e.db.prepare("DELETE FROM term_labels WHERE label = 'Fantasy'").run();
      expect(fresh.syncTermLabels(c.e.db)).toBe(true);
      expect(rowsOf(c.e.db)).toEqual(withTerm);

      // No cleanup database: the vocabulary alone.
      expect(syncUserTerms(c.e.db, null)).toBe(true);
      expect(rowsOf(c.e.db)).toEqual(builtIn);
      expect(await c.tags()).toContain('双子 2');
    } finally {
      cleanup.close();
    }
  });
});
