/**
 * The user's tags on the free sites (stage5/site-tags/): the pages as the sites give them, which
 * book a work is, and what counts for a novel and a manga. No tag is named in the code: the ones
 * here are the test's own.
 */
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { FetchQueue, type RequestSpec } from '../src/cleanup/stage4/queue';
import { SiteTags, type LookedBook } from '../src/cleanup/stage5/site-tags';
import { bookKeys, otherAuthor, sameAuthor, workKeys } from '../src/cleanup/stage5/site-tags/match';
import {
  mangaUpdatesVotes,
  parseAniListTag,
  parseKakuyomuTag,
  parseKakuyomuWork,
  parseMangaUpdatesSearch,
  parseMangaUpdatesSeries,
} from '../src/cleanup/stage5/site-tags/parse';
import { changeTagList, DEFAULT_TAG_LIST, tagsFor } from '../src/cleanup/stage5/tag-list';
import { makeTempDir } from './helpers/spawn-server';

const card = (id: string, title: string, author: string) =>
  `<h3 class="widget-workCard-title"><a href="/works/${id}" class="widget-workCard-titleLabel bookWalker-work-title">${title}</a> <span><a href="/users/x" class="widget-workCard-authorLabel">${author}</a></span></h3>`;
const tagPage = (total: number, cards: string[]) => `<p>${total}作品</p>${cards.join('')}`;
const storyPage = (id: string, names: { account: string; as?: string }) =>
  `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: {
      pageProps: {
        __APOLLO_STATE__: {
          [`Work:${id}`]: { author: { __ref: 'U:1' }, alternateAuthorName: names.as ?? null },
          'U:1': { activityName: names.account, name: 'acc' },
        },
      },
    },
  })}</script>`;
const media = (id: number, format: string, native: string, rank: number, staff: string[] = []) => ({
  id,
  format,
  title: { native, romaji: `R${id}` },
  synonyms: [],
  tags: [{ name: 'Yandere', rank }],
  staff: { edges: staff.map((n) => ({ node: { name: { native: n } } })) },
});
const aniPage = (list: unknown[], more = false) =>
  JSON.stringify({ data: { Page: { pageInfo: { hasNextPage: more }, media: list } } });

describe('the pages', () => {
  it('Kakuyomu: the stories, the count of pages, and every name of an author', () => {
    expect(
      parseKakuyomuTag(tagPage(120, [card('11', '【書籍化】A &amp; B', '作者')]), 1),
    ).toMatchObject({
      works: [{ id: '11', titles: ['【書籍化】A & B'], authors: ['作者'] }],
      pages: 3,
      more: true,
    });
    // An error page is not "no story has the tag".
    expect(parseKakuyomuTag('<html>busy</html>', 1)).toBeNull();
    expect(parseKakuyomuWork(storyPage('11', { account: 'あ', as: '井' }), '11')?.authors).toEqual([
      'あ',
      '井',
      'acc',
    ]);
    expect(parseKakuyomuWork('<html></html>', '11')).toBeNull();
  });

  it('AniList: the works with the rank of the tag asked', () => {
    const p = parseAniListTag(aniPage([media(1, 'NOVEL', '題', 70)], true), 'yandere')!;
    expect(p).toMatchObject({ works: [{ id: '1', kind: 'novel', score: 70 }], more: true });
    expect(parseAniListTag('{"errors":[]}', 'Yandere')).toBeNull();
  });

  it('MangaUpdates: a tag as the word itself or whose trait it is, by votes for less against', () => {
    const s = parseMangaUpdatesSeries(
      JSON.stringify({
        title: 'X',
        associated: [{ title: '題' }],
        categories: [
          { category: 'Yandere Character/s', votes_plus: 5, votes_minus: 2 },
          { category: 'Yandere Female Lead', votes_plus: 4, votes_minus: 0 },
          { category: 'Yandere Parody', votes_plus: 50, votes_minus: 0 },
        ],
      }),
    )!;
    expect(s.titles).toEqual(['X', '題']);
    expect(mangaUpdatesVotes(s.categories, ['Yandere'])).toBe(4);
    expect(mangaUpdatesVotes(s.categories, ['Tsundere'])).toBeNull();
    expect(parseMangaUpdatesSearch('nope')).toBeNull();
  });
});

describe('which book a work is', () => {
  it('the series, or the title without its volume', () => {
    expect(
      bookKeys({ title: 'とても長い題名の物語 3巻', series: null, authors: [] }).story,
    ).toContain('とても長い題名の物語');
    // A name too short to say which story it is.
    expect(bookKeys({ title: '恋', series: null, authors: [] })).toEqual({
      catalog: [],
      story: [],
    });
  });
  it('a catalog title also counts without its subtitle between waves', () => {
    const { catalog } = bookKeys({
      title: '私たちの文化祭は始まらない',
      series: '週に一度クラスメイトを買う話',
      authors: [],
    });
    expect(workKeys('週に一度クラスメイトを買う話 ～ふたりの時間～')).toContain(catalog[1]);
    // Too short before the wave to say which work it is.
    expect(workKeys('恋人 ～ふたりの時間～')).toHaveLength(1);
  });
  it('an author in another script proves nothing; all others is another work', () => {
    expect(sameAuthor(['赤金 武蔵'], ['赤金武蔵@書籍化'])).toBe(true);
    expect(otherAuthor(['甲野'], ['乙山'])).toBe(true);
    expect(otherAuthor(['甲野'], ['Otsuyama'])).toBe(false);
    expect(otherAuthor(['甲野'], [])).toBe(false);
  });
});

describe('the lists, through the fetch queue', () => {
  let db: ReturnType<typeof open>;
  let queue: FetchQueue;
  let sites: SiteTags;
  let specs: Map<number, RequestSpec>;
  let gone: Set<number>;
  let bodies: Map<number, string>;
  const open = () => {
    const s = initCleanupDatabase(makeTempDir('site-tags'));
    if (!s.ok) throw new Error(s.error);
    return s.db;
  };
  const list = changeTagList(DEFAULT_TAG_LIST, [], {
    group: 'tag',
    add: 'ヤンデレ',
    en: 'Yandere',
  }).tagList;
  const tags = tagsFor(list, 'ja');
  let now = 1_000_000;

  beforeEach(() => {
    db = open();
    specs = new Map();
    gone = new Set();
    bodies = new Map();
    queue = new FetchQueue(db, path.join(makeTempDir('cache'), 'c'), () => getSettings(db).fetch);
    const enqueue = queue.enqueue.bind(queue);
    queue.enqueue = (spec, waiter, at) => {
      const r = enqueue(spec, waiter, at);
      specs.set(r.id, spec);
      return r;
    };
    queue.requestState = (id) => (gone.has(id) ? 'gone' : bodies.has(id) ? 'done' : 'queued');
    queue.readAnswer = (id) => (bodies.has(id) ? Buffer.from(bodies.get(id)!) : null);
    queue.requeue = (id) => void bodies.delete(id);
    sites = new SiteTags(db, queue);
  });
  /** Answers what was asked for, by site. */
  const reply = (by: (s: RequestSpec) => string | null) => {
    for (const [id, s] of specs)
      if (!bodies.has(id)) {
        const b = by(s);
        if (b !== null) bodies.set(id, b);
      }
  };
  const book = (o: Partial<LookedBook> & { key: string; title: string }): LookedBook => ({
    kind: 'novel',
    series: null,
    authors: ['甲野'],
    ...o,
  });

  const kaku = (s: RequestSpec) =>
    s.url.includes('/tags/')
      ? tagPage(2, [
          card('11', '閉じ込められた長い物語', '甲野'),
          card('12', '別の人の長い長い物語', '筆名'),
        ])
      : s.url.endsWith('/12')
        ? storyPage('12', { account: '筆名', as: '甲野' })
        : storyPage('11', { account: '甲野' });
  const ani = () =>
    aniPage([
      media(1, 'NOVEL', '高い題名', 60),
      media(2, 'NOVEL', '低い題名', 59),
      media(3, 'MANGA', '漫画の題', 90),
      media(4, 'MANGA', '一方の題', 90),
      media(5, 'NOVEL', '他人の題', 90, ['乙山']),
    ]);
  const mu = (s: RequestSpec) => {
    const j = (title: string, categories: unknown[]) =>
      JSON.stringify({ title: 'T', associated: [{ title }], categories });
    if (s.url.endsWith('/search')) {
      const q = (JSON.parse(s.body!) as { search: string }).search;
      const id = q === '漫画の題' ? 31 : q === '一方の題' ? 41 : 0;
      return JSON.stringify({
        results: id ? [{ record: { series_id: id, title: 'T' }, hit_title: q }] : [],
      });
    }
    return s.url.endsWith('/31')
      ? j('漫画の題', [{ category: 'Yandere Character/s', votes_plus: 0, votes_minus: 0 }])
      : j('一方の題', []);
  };
  const all = (s: RequestSpec) =>
    s.site === 'kakuyomu' ? kaku(s) : s.site === 'anilist' ? ani() : mu(s);

  it('a novel by one site, a manga only where both catalogs say so', async () => {
    expect(sites.step(list, tags, 0, now).ready).toBe(false);
    reply(all);
    expect(sites.step(list, tags, 0, now)).toMatchObject({ ready: true });
    const books = [
      book({ key: 'k1', title: '閉じ込められた長い物語 2' }),
      book({ key: 'k1-other', title: '閉じ込められた長い物語', authors: ['乙山'] }),
      book({ key: 'k2', title: '別の人の長い長い物語（上）' }),
      book({ key: 'hi', title: '第一巻', series: '高い題名' }),
      book({ key: 'lo', title: '低い題名 1' }),
      book({ key: 'wrong-form', title: '高い題名', kind: 'manga' }),
      book({ key: 'both', title: '漫画の題 4', kind: 'manga' }),
      book({ key: 'one', title: '一方の題 1', kind: 'manga' }),
      book({ key: 'namesake', title: '他人の題' }),
    ];
    let r = await sites.find(list, tags, books, 0, now);
    expect(r.open.size).toBeGreaterThan(0);
    // Only the books with a page still asked for are looked at again.
    expect([...r.again].sort()).toEqual(['both', 'k1-other', 'k2', 'one']);
    for (let i = 0; i < 5 && r.open.size; i++) {
      reply(all);
      r = await sites.find(list, tags, books, 0, now);
    }
    expect(Object.fromEntries([...r.found].map(([k, m]) => [k, m.get('ヤンデレ')]))).toEqual({
      k1: ['kakuyomu'],
      k2: ['kakuyomu'],
      hi: ['anilist'],
      both: ['anilist+mangaupdates'],
    });
    expect(r.again.size).toBe(0);
  });

  it('a page that is not the one expected is asked again, and a list is read again when old', () => {
    sites.step(list, tags, 0, now);
    reply((s) => (s.site === 'kakuyomu' ? '<html>busy</html>' : all(s)));
    expect(sites.step(list, tags, 0, now)).toMatchObject({ ready: false, sites: ['kakuyomu'] });
    reply(all);
    expect(sites.step(list, tags, 0, now).ready).toBe(true);
    const asked = specs.size;
    expect(sites.step(list, tags, 0, now + 1000).ready).toBe(true);
    expect(specs.size).toBe(asked);
    // Old: read again, and used meanwhile.
    now += 40 * 86_400_000;
    expect(sites.step(list, tags, 0, now).ready).toBe(true);
    expect(specs.size).toBeGreaterThan(asked);
  });
});
