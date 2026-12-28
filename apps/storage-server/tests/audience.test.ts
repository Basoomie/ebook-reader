/**
 * Whom a book is for (src/audience/): the rules on the clue mixes found in the library, and the
 * whole way from the cleanup's saved records through the worker thread to the search, the Filters
 * panel's numbers and your own corrections.
 */
import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import type Database from 'better-sqlite3';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKED_LIST } from '../src/audience/checked-list';
import { createAudienceRouter } from '../src/audience/routes';
import {
  audiences,
  type AudienceBook,
  type AudienceValue,
  type WorkFacts,
} from '../src/audience/rules';
import { Audience } from '../src/audience/service';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { calibreDate, CalibreRoot, type FixtureBook } from './helpers/calibre-fixture';
import { enableLibrary, makeIndexerEnv, type IndexerEnv } from './helpers/indexer-env';

const book = (id: string, over: Partial<AudienceBook> = {}): AudienceBook => ({
  id,
  series: null,
  seriesName: null,
  title: `${id}の物語です`,
  publisher: null,
  english: false,
  tags: ['ライトノベル'],
  authors: [`${id}著者`],
  bookwalker: 'de1',
  online: null,
  stage5: null,
  page: null,
  ...over,
});
const on = (...tags: string[]) => ({
  page: { tags },
  online: { url: 'https://bookwalker.jp/de1/' },
});
const amazon = (...categories: string[]) => ({
  stage5: { categories, any: 1 as const, authors: [] },
});
const imprints = { novels: new Map([['電撃文庫', 1]]), manga: new Map<string, number>() };
/** BOOK☆WALKER's shelf "male" counts only with a male lead. */
const MEN = { tags: ['ライトノベル', '男性主人公'], ...on('男性向け') };
const judge = (books: AudienceBook[], works = new Map<string, WorkFacts>()) =>
  Object.fromEntries(audiences(books, works, imprints));

describe('the rules', () => {
  it('reads the shelf, and leaves novels and nonfiction without an audience', () => {
    expect(
      judge([
        book('m', MEN),
        book('heroine', { ...MEN, tags: [...MEN.tags, '女性主人公'] }),
        book('f', on('女性向け')),
        book('none'),
        book('novel', { tags: ['小説'], ...on('女性向け') }),
        book('bl', { tags: ['小説', 'ボーイズラブ'] }),
      ]),
    ).toEqual({ m: 1, heroine: 4, f: 2, none: 4, bl: 2 });
  });

  it('answers not known when two sources disagree', () => {
    const manga = { tags: ['マンガ'] };
    expect(
      judge([
        book('agree', { ...manga, ...on('少女マンガ'), ...amazon('女性マンガ') }),
        book('differ', { ...manga, ...on('少年マンガ'), ...amazon('少女マンガ') }),
      ]),
    ).toEqual({ agree: 2, differ: 4 });
  });

  it('a series fills its own gaps only when its known volumes agree', () => {
    const s = (id: string, series: string, over = {}) =>
      book(id, { series, seriesName: series, ...over });
    expect(
      judge([
        s('a1', 'A', on('女性向け')),
        s('a2', 'A'),
        s('b1', 'B', { tags: ['マンガ'], ...on('少女マンガ') }),
        s('b2', 'B', { tags: ['マンガ'], ...on('少年マンガ') }),
        s('b3', 'B', { tags: ['マンガ'] }),
      ]),
    ).toMatchObject({ a2: 2, b3: 4 });
  });

  it('a volume without a series asks the same title, in a series or not', () => {
    const vol = (id: string, over = {}) =>
      book(id, { title: `異世界の料理人 ${id}`, authors: ['江口'], ...over });
    expect(
      judge([
        vol('1', { series: 'S', seriesName: 'S', ...on('女性向け') }),
        vol('2'),
        vol('3', { authors: ['別の人'] }),
      ]),
    ).toEqual({ 1: 2, 2: 2, 3: 4 });
  });
});

const PAGE = (...tags: string[]) =>
  brotliCompressSync(
    `<title>x</title><section class="t-c-detail-about-genre">${tags
      .map((t) => `<a href="https://bookwalker.jp/tag/1/">${t}</a>`)
      .join('')}</section>`,
  );
const url = (title: string) => `https://bookwalker.jp/de-${title}/`;

describe('extra answers', () => {
  it('are asked for only where nothing speaks about a light novel or its series', () => {
    const s = (id: string, series: string, over = {}) =>
      book(id, { series, seriesName: series, ...over });
    const noClue = new Set<string>();
    audiences(
      [
        s('a1', 'A'),
        s('a2', 'A'),
        s('known', 'B', on('女性向け')),
        s('b2', 'B'),
        s('c1', 'C', on('女性向け')),
        s('c2', 'C', MEN),
        s('mixed series', 'C'),
        book('sources differ', { ...on('女性向け'), ...amazon('少年マンガ') }),
        book('children', on('こども')),
        book('manga', { tags: ['マンガ'] }),
        book('novel', { tags: ['小説'] }),
        book('english', { english: true }),
      ],
      new Map(),
      imprints,
      noClue,
    );
    expect([...noClue]).toEqual(['a1', 'a2']);
  });

  it('the shipped list is whole: 1,883 for men, 534 for women', () => {
    const count = (v: number) => [...CHECKED_LIST.values()].filter((x) => x === v).length;
    expect([count(1), count(2), CHECKED_LIST.size]).toEqual([1883, 534, 2417]);
    for (const id of CHECKED_LIST.keys())
      expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  });
});

describe('from the saved records to the library', () => {
  // title, series, its page's shelf
  const BOOKS: [string, string | null, string | null, string[]][] = [
    ['M1', 'Men', '男性向け', ['ライトノベル', '男性主人公']],
    ['F1', 'Women', '女性向け', ['ライトノベル']],
    ['F2', 'Women', null, ['ライトノベル']],
    ['F3 manga', 'Women', '女性向け', ['マンガ']],
    ['L1', null, '女性向け', ['ライトノベル', 'ボーイズラブ']],
    ['U1', null, null, ['ライトノベル']],
    ['N1', null, '女性向け', ['小説']],
  ];
  let e: IndexerEnv;
  let cleanup: Database.Database;
  let service: Audience;
  let app: express.Express;
  let cache: string;
  let root: CalibreRoot;
  let lib: ReturnType<CalibreRoot['library']>;

  const fixture = (
    title: string,
    series: string | null,
    tags: string[],
    i: number,
  ): FixtureBook => ({
    title,
    authors: [`${title} author`],
    tags,
    timestamp: calibreDate(new Date(Date.UTC(2026, 0, 1 + i))),
    ...(series ? { series: { name: series, index: i + 1 } } : {}),
  });
  /** What stages 4 and 5 leave for a book: its record, and its store page in the cache. */
  const saveRecord = (title: string, shelf: string | null) => {
    const { uuid, library } = e.db
      .prepare(
        `SELECT s.calibre_uuid AS uuid, s.library_id AS library FROM book_sources s
           JOIN books b ON b.id = s.book_id WHERE b.title = ?`,
      )
      .get(title) as { uuid: string; library: string };
    cleanup
      .prepare(
        "INSERT INTO evidence_records (library_id, calibre_uuid, kind, version, data, created_at) VALUES (?, ?, 'online', 1, ?, 0)",
      )
      .run(
        library,
        uuid,
        gzipSync(JSON.stringify({ bookwalker: { detail: { url: url(title) } } })),
      );
    e.db
      .prepare("INSERT INTO book_identifiers (book_id, type, value) VALUES (?, 'bookwalker', ?)")
      .run(idOf(title), `de-${title}`);
    if (!shelf) return;
    const file = `${encodeURIComponent(title)}.br`;
    fs.writeFileSync(path.join(cache, file), PAGE(shelf));
    insertRow(cleanup, 'fetch_requests', {
      site: 'bookwalker',
      key: url(title),
      state: 'done',
      cache_file: file,
      finished_at: 1,
    });
  };
  const idOf = (title: string) =>
    e.db.prepare('SELECT id FROM books WHERE title = ?').pluck().get(title) as string;
  const get = async (p: string, query: Record<string, string>) => {
    const res = await request(e.app)
      .get(`/api/v1${p}`)
      .query(query)
      .set({ Authorization: `Bearer ${e.token()}` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  const titles = async (q: string): Promise<string[]> =>
    (await get('/books', { q })).books.map((b: { title: string }) => b.title).sort();
  const put = (title: string, value: AudienceValue | null, series: boolean) =>
    request(app)
      .put(`/audience/${idOf(title)}`)
      .send({ value, series });

  beforeAll(async () => {
    root = new CalibreRoot();
    lib = root.library('ja');
    let i = 0;
    for (const [title, series, , tags] of BOOKS)
      await lib.addBook(fixture(title, series, tags, i++));
    e = makeIndexerEnv(root.dir);
    await e.indexer.start({ timer: false });
    enableLibrary(e.db, 'ja', 'ja');
    await e.indexer.tick();
    const state = initCleanupDatabase(e.config.dbDir, { mainDb: e.db });
    if (!state.ok) throw new Error(state.error);
    cleanup = state.db;
    cache = path.join(e.config.dbDir, 'pages');
    fs.mkdirSync(cache);
    service = new Audience({ db: e.db, cleanup, cache, log: () => {} });
    app = express().use(express.json(), createAudienceRouter(service));
  });
  afterAll(async () => {
    service.stop();
    cleanup.close();
    await e.close();
  });

  it('shows no Audience rows until store pages were read', async () => {
    await service.run();
    expect((await get('/facets', {})).counts['audience-male']).toBeUndefined();
  });

  it('works every book out in the worker and finds it by audience:', async () => {
    for (const [title, , shelf] of BOOKS) saveRecord(title, shelf);
    await service.run();
    expect(await titles('audience:male')).toEqual(['M1']);
    expect(await titles('audience:female')).toEqual(['F1', 'F2', 'F3 manga', 'L1']);
    expect(await titles('audience:bl')).toEqual(['L1']);
    expect(await titles('audience:unknown,male')).toEqual(['M1', 'U1']);
    expect(await titles('audience:female -audience:bl')).toEqual(['F1', 'F2', 'F3 manga']);
    expect(await titles('-audience:male')).toEqual(['F1', 'F2', 'F3 manga', 'L1', 'N1', 'U1']);
    const books = (await get('/books', {})).books as { title: string; audience: number | null }[];
    expect(books.find((b) => b.title === 'N1')!.audience).toBeNull();
  });

  it('counts in the panel what the list counts, on every tab and beside other picks', async () => {
    for (const tab of ['', 'series', 'author'])
      for (const q of ['', 'tag:=ライトノベル', 'audience:female', '-audience:bl', 'author:F']) {
        const { counts } = await get('/facets', { ...(q && { q }), ...(tab && { tab }) });
        for (const word of ['male', 'female', 'bl', 'tl', 'unknown']) {
          // Within the picked kind the numbers have their own rule (facets.test.ts).
          if (q.includes('audience:') && q !== 'audience:female') continue;
          const rest = q === 'audience:female' ? '' : q;
          const search = `${rest} audience:${word}`.trim();
          const listed = tab
            ? (await get('/groups', { q: search, by: tab, limit: '1' })).total
            : (await get('/books/count', { q: search })).count;
          expect(counts[`audience-${word}`], `${word} ${tab} "${q}"`).toBe(listed);
        }
      }
  });

  it('a correction for the series covers its volumes of the same format, and new ones', async () => {
    const before = (await request(app).get(`/audience/${idOf('F1')}`)).body.audience;
    expect(before).toEqual({
      value: 2,
      auto: 2,
      mine: false,
      volumes: [
        { value: 2, mine: false },
        { value: 2, mine: false },
      ],
    });
    expect((await put('F1', 3, true)).body.saved).toBe(2);
    expect(await titles('audience:male')).toEqual(['F1', 'F2', 'M1']);
    expect((await get('/facets', {})).counts['audience-male']).toBe(3);

    await lib.addBook(fixture('F4', 'Women', ['ライトノベル'], 20));
    await e.indexer.tick();
    await service.run();
    expect(await titles('audience:male')).toEqual(['F1', 'F2', 'F4', 'M1']);
  });

  it('one volume back to automatic stays so while its series keeps yours', async () => {
    expect((await put('F2', null, false)).body.audience).toMatchObject({ value: 2, mine: false });
    await service.run();
    expect(await titles('audience:male')).toEqual(['F1', 'F4', 'M1']);
    // The whole series back: nothing of yours is left, and nothing returns.
    await put('F1', null, true);
    await service.run();
    expect(await titles('audience:male')).toEqual(['M1']);
    expect(e.db.prepare('SELECT COUNT(*) FROM book_audience WHERE mine > 0').pluck().get()).toBe(0);
  });

  it('fills a book without any clue from the list, until the rules or you say otherwise', async () => {
    const uuid = (title: string) =>
      e.db
        .prepare("SELECT calibre_uuid FROM book_sources WHERE book_id = ? AND kind = 'calibre'")
        .pluck()
        .get(idOf(title)) as string;
    await lib.addBook(fixture('U2', 'Quiet', ['ライトノベル'], 21));
    await lib.addBook(fixture('U3', 'Quiet', ['ライトノベル'], 22));
    await e.indexer.tick();
    const log: string[] = [];
    // M1 has a value of its own: its listed one is never used.
    const list = new Map([
      [uuid('U2'), 1 as const],
      [uuid('M1'), 2 as const],
    ]);
    const listed = new Audience({ db: e.db, cleanup, cache, list, log: (l) => log.push(l) });
    await listed.run();
    expect(await titles('audience:male')).toEqual(['M1', 'U2']);
    expect(await titles('audience:unknown')).toEqual(['U1', 'U3']); // no clue for its series

    // A lookup's answer sits beside the list's, and counts where the list has none.
    expect([...listed.noClue()!].sort()).toEqual(['U1', 'U2', 'U3'].map(idOf).sort());
    await listed.addLookedUp(
      ['U1', 'U2'].map((t) => ({ bookId: idOf(t), value: 2 as const, note: '{}' })),
    );
    // Another Calibre uuid (moved to another library) keeps the answer.
    const old = uuid('U2');
    e.db.prepare('UPDATE book_sources SET calibre_uuid = ? WHERE calibre_uuid = ?').run('new', old);
    await listed.run();
    e.db.prepare('UPDATE book_sources SET calibre_uuid = ? WHERE calibre_uuid = ?').run(old, 'new');
    expect(await titles('audience:male')).toEqual(['M1', 'U2']);
    expect(await titles('audience:female')).toContain('U1');

    await put('U2', 4, false);
    await listed.run();
    expect(await titles('audience:unknown')).toEqual(['U2', 'U3']);
    await put('U2', null, true);

    log.length = 0;
    saveRecord('U3', '女性向け');
    await listed.run();
    expect(await titles('audience:female')).toEqual(expect.arrayContaining(['U2', 'U3']));
    expect(await titles('audience:male')).toEqual(['M1']);
    expect(log.join()).toContain(`otherwise than the extra answer: ${idOf('U2')}`);
  });

  it('refuses what is no audience, and a book without one', async () => {
    expect((await put('F1', 7 as AudienceValue, false)).status).toBe(400);
    expect((await put('N1', 1, false)).status).toBe(404);
    const res = await request(e.app)
      .get('/api/v1/books')
      .query({ q: 'audience:boys' })
      .set({ Authorization: `Bearer ${e.token()}` });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('Use male, female, bl, tl or unknown.');
  });
});

/** A row with only the columns given; the rest of the required ones get an empty value. */
function insertRow(db: Database.Database, table: string, row: Record<string, unknown>): void {
  const all = db.pragma(`table_info(${table})`) as {
    name: string;
    type: string;
    notnull: number;
    dflt_value: unknown;
    pk: number;
  }[];
  const full = { ...row };
  for (const c of all)
    if (c.notnull && c.dflt_value === null && !c.pk && !(c.name in full))
      full[c.name] = /INT|REAL/.test(c.type) ? 0 : '';
  const names = Object.keys(full);
  db.prepare(
    `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map((n) => `@${n}`).join(', ')})`,
  ).run(full);
}
