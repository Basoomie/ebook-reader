/**
 * Manga part C: a converted book identified before it is added (identify-pictures.ts). The pure
 * rules (a library manga series by name, never a text series; stage 4's BOOK☆WALKER pick; the
 * credits that are authors; AniList's Japanese title) and the step through a real fetch queue
 * answered by the test (a record whose cover is the book's first page identifies it; a record
 * with another cover, or none, leaves it waiting for you; an English series folder asks AniList
 * first; a saved web page always waits).
 */
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import type Database from 'better-sqlite3';
import { brotliCompressSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bookNames } from '../src/cleanup/arrivals/identify-names';
import {
  anilistNative,
  anilistSearch,
  authorsOf,
  bookEditions,
  bookTitle,
  coverDistance,
  hashDistance,
  identifyStep,
  libraryIdentity,
  nameKey,
  pickRecord,
  scanHashes,
  storeHashes,
  type IdentifyState,
  type LibraryManga,
  RETRY_MIN_MS,
  oneSpelling,
  identityKeys,
  volumeKey,
} from '../src/cleanup/arrivals/identify-pictures';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { makeZip } from './helpers/epub-fixture';
import { makeTempDir } from './helpers/spawn-server';
import { picture } from './helpers/stage3-fixture';

const answer = (body: Buffer | string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(typeof body === 'string' ? Buffer.from(body) : body),
  encoding: 'br' as const,
});

const UUID = '1b2c3d4e-0000-4000-8000-00000000abcd';
const UUID2 = '1b2c3d4e-0000-4000-8000-00000000ef01';
const bwList = (items: [string, string][]) =>
  items
    .map(
      ([uuid, title]) =>
        `<a href="https://bookwalker.jp/de${uuid}/" class="m-book-item__title" title="${title}">${title}</a>`,
    )
    .join('\n');
const bwDetail = (title: string, credits: [string, string][], image: string) =>
  `<html><head><meta property="og:image" content="https://c.bookwalker.jp/1/t_700x780.jpg">
<script type="application/ld+json">${JSON.stringify({ name: title, image })}</script></head><body>
<dl class="t-c-product-main-data__authors">${credits.map(([role, name]) => `<dt>${role}</dt><dd><a href="https://bookwalker.jp/author/1/">${name}</a></dd>`).join('')}</dl>
</body></html>`;

describe('manga C: identification rules (pure)', () => {
  it('one spelling per series: the known one wins, width, the minus sign and marks aside (stop 3)', () => {
    const known = new Map<string, string>([[nameKey('とらドラ!'), 'とらドラ!']]);
    expect(oneSpelling(known, 'とらドラ！')).toBe('とらドラ!');
    // The first of the run becomes the known one.
    expect(oneSpelling(known, '捏造トラップ−NTR−')).toBe('捏造トラップ−NTR−');
    expect(oneSpelling(known, '捏造トラップ-NTR')).toBe('捏造トラップ−NTR−');
    expect(nameKey('捏造トラップ−NTR−')).toBe(nameKey('捏造トラップ-NTR'));
    // Another series stays its own.
    expect(oneSpelling(known, 'とらドラ・ポータブル!')).toBe('とらドラ・ポータブル!');
  });

  it('a library manga series under the same name gives its name and people; two series of that name, none', () => {
    const manga = new Map<string, LibraryManga[]>([
      [nameKey('よつばと!'), [{ series: 'よつばと!', authors: ['あずまきよひこ'] }]],
      [
        nameKey('日常'),
        [
          { series: '日常', authors: ['あらゐけいいち'] },
          { series: '日常', authors: ['別の人'] },
        ],
      ],
    ]);
    expect(libraryIdentity(bookNames(['Yotsuba', 'よつばと! 第05巻']), manga)).toMatchObject({
      how: 'library',
      title: 'よつばと! 5',
      authors: ['あずまきよひこ'],
      series: 'よつばと!',
      seriesIndex: 5,
    });
    expect(libraryIdentity(bookNames(['Nichijou', '日常 第08巻']), manga)).toBeNull();
    expect(libraryIdentity(bookNames(['x', 'とらドラ! 第01巻']), manga)).toBeNull();
  });

  it('picks the record with the volume among close titles; reads the author credits', () => {
    const list: [string, string][] = [
      [`https://bookwalker.jp/de${UUID2}/`, 'よつばと！ 13'],
      [`https://bookwalker.jp/de${UUID}/`, 'よつばと！ 14'],
      ['https://bookwalker.jp/series/12/list/', 'よつばと！'],
    ];
    expect(pickRecord('よつばと! 14', list)?.[0]).toBe(`https://bookwalker.jp/de${UUID}/`);
    expect(pickRecord('ニセコイ 3', list)).toBeNull();
    // BOOK☆WALKER's search shows a manga's volumes as one series result: the series is picked,
    // then its list picks the volume.
    const series: [string, string][] = [['https://bookwalker.jp/series/16784/list/', '夏目友人帳']];
    expect(pickRecord('夏目友人帳 9', series)?.[0]).toBe(
      'https://bookwalker.jp/series/16784/list/',
    );
    // Another edition is another book: an ordinary volume never takes the カラー版 (same jacket
    // art), a カラー版 never takes the ordinary one, and a record with a bonus the book lacks waits.
    const editions: [string, string][] = [
      [`https://bookwalker.jp/de${UUID2}/`, 'To LOVEる―とらぶる―ダークネス カラー版 8'],
      [`https://bookwalker.jp/de${UUID}/`, 'To LOVEる―とらぶる―ダークネス 8'],
    ];
    const plain = bookEditions(bookNames(['To LOVEる ダークネス', 'To LOVEる ダークネス 第08巻']));
    const colour = bookEditions(
      bookNames(['To LOVEる ダークネス カラー版', 'To LOVEる ダークネス [第08巻]']),
    );
    expect(plain).toEqual([]);
    expect(colour).toEqual(['カラー']);
    expect(pickRecord('To LOVEる ダークネス 8', editions, true, undefined, plain)?.[0]).toBe(
      editions[1][0],
    );
    expect(pickRecord('To LOVEる ダークネス 8', editions, true, undefined, colour)?.[0]).toBe(
      editions[0][0],
    );
    expect(
      pickRecord(
        'citrus 2',
        [[`https://bookwalker.jp/de${UUID}/`, 'citrus: 2【特典付】']],
        true,
        undefined,
        [],
      ),
    ).toBeNull();
    // A two-digit volume: the series is compared with the title without its number (plan G: the
    // work's own name is found with its number set aside, however the title is given).
    const soul: [string, string][] = [['https://bookwalker.jp/series/9/list/', 'ソウルイーター']];
    expect(pickRecord('ソウルイーター 25', soul)?.[0]).toBe(soul[0][0]);
    expect(pickRecord('ソウルイーター 25', soul, false, 'ソウルイーター')?.[0]).toBe(soul[0][0]);
    expect(
      pickRecord(
        '夏目友人帳 9',
        [
          [`https://bookwalker.jp/de${UUID2}/`, '夏目友人帳　8巻'],
          [`https://bookwalker.jp/de${UUID}/`, '夏目友人帳　9巻'],
        ],
        true,
      )?.[0],
    ).toBe(`https://bookwalker.jp/de${UUID}/`);
    // An English volume folder inside a Japanese one of that volume: the Japanese names.
    expect(
      bookNames([
        'The Promised Neverland',
        '[白井カイウ×出水ぽすか] 約束のネバーランド 第06巻',
        'The Promised Neverland v06b',
      ]),
    ).toMatchObject({
      title: '約束のネバーランド',
      volume: 6,
      japanese: true,
      authors: ['白井カイウ', '出水ぽすか'],
    });
    expect(
      authorsOf([
        { role: '原作', name: '竹宮ゆゆこ' },
        { role: '漫画', name: '絶叫' },
        { role: 'キャラクター原案', name: 'ヤス' },
        { role: '翻訳', name: 'x' },
      ]),
    ).toEqual(['竹宮ゆゆこ', '絶叫']);
    expect(anilistNative('{"data":{"Page":{"media":[{"title":{"native":"とらドラ！"}}]}}}')).toBe(
      'とらドラ！',
    );
    expect(anilistNative('{"data":{"Page":{"media":[]}}}')).toBeNull();
    expect(hashDistance('ffffffffffffffff', 'fffffffffffffff0')).toBe(4);
    // The store's notes on its listing are not the book's title; edition marks are.
    expect(bookTitle('【最終巻】ソウルイーター 25巻')).toBe('ソウルイーター 25巻');
    expect(bookTitle('【最新刊】フェアリーテイル・クロニクル 8')).toBe(
      'フェアリーテイル・クロニクル 8',
    );
    expect(bookTitle('【カラー版】鉄腕アトム　18')).toBe('【カラー版】鉄腕アトム　18');
  });
});

describe('manga C: a store cover against a scan’s first pages', () => {
  it('finds the cover at either end of a scanned jacket and through a store’s band; another cover stays far', async () => {
    const cover = await picture(41, 500, 90); // 500 × 700
    const back = await picture(977, 500, 90);
    const other = await picture(313, 500, 90);
    // A jacket: front cover, spine, back cover side by side on a white scan.
    const jacket = await sharp({
      create: { width: 1160, height: 760, channels: 3, background: '#ffffff' },
    })
      .composite([
        { input: back, left: 30, top: 30 },
        {
          input: await sharp({
            create: { width: 100, height: 700, channels: 3, background: '#404040' },
          })
            .png()
            .toBuffer(),
          left: 530,
          top: 30,
        },
        { input: cover, left: 630, top: 30 },
      ])
      .jpeg()
      .toBuffer();
    // The store's digital cover: the art squeezed beside a coloured band (Shueisha's strip).
    const banded = await sharp({
      create: { width: 600, height: 700, channels: 3, background: '#2080e0' },
    })
      .composite([
        { input: await sharp(cover).resize(492, 700, { fit: 'fill' }).toBuffer(), left: 0, top: 0 },
      ])
      .jpeg()
      .toBuffer();
    const inner = await picture(5, 500, 90); // an inner title page before the jacket
    const scan = await scanHashes([inner, jacket]);
    expect(coverDistance(await storeHashes(banded), scan)).toBeLessThanOrEqual(12);
    expect(coverDistance(await storeHashes(other), scan)).toBeGreaterThan(12);
    // Neither alone: the plain whole-picture hashes miss the jacket's cover.
    expect(
      coverDistance(
        [(await storeHashes(banded))[0]],
        await scanHashes([jacket]).then((h) => [h[0]]),
      ),
    ).toBeGreaterThan(12);
  });

  it('asks AniList with the book’s own title, not a plain folder above it', () => {
    expect(anilistSearch(bookNames(['old', 'NTR Netsuzou Trap']))).toBe('NTR Netsuzou Trap');
    expect(anilistSearch(bookNames(['old', 'Fairy Tail', 'FAIRYTAIL 41ª']))).toBe('FAIRYTAIL');
  });
});

describe('manga C: identification through the fetch queue', () => {
  let dir: string;
  let db: Database.Database;
  let q: FetchQueue;
  let epub: string;
  let page: Buffer;
  let other: Buffer;
  let clock = 1_000_000;
  const tick = () => (clock += 60_000);

  beforeEach(async () => {
    dir = makeTempDir('mc-identify-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    page = await picture(41, 600, 80);
    other = await picture(977, 600, 80);
    // A converted book: calibre's comic output names its pages in order.
    epub = path.join(dir, 'book.epub');
    fs.writeFileSync(
      epub,
      makeZip([
        { name: 'mimetype', data: 'application/epub+zip' },
        { name: 'images/0 - p1.jpg', data: page },
        { name: 'images/1 - p2.jpg', data: await picture(42, 600, 80) },
      ]),
    );
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The fetcher: answers every open request from `pages` (by URL). */
  const fetchAll = (pages: (url: string, body: string | null) => Buffer | string | null) => {
    for (let i = 0; i < 20; i++) {
      const got = q.claim(tick(), 0, '1.7.0').requests;
      if (!got.length) return;
      for (const c of got) {
        const b = pages(c.url, c.body);
        q.report(c.id, c.leaseToken, b === null ? answer('', 404) : answer(b), clock);
      }
    }
  };
  const run = async (
    names: IdentifyState['names'],
    pages: Parameters<typeof fetchAll>[0],
    webpage = false,
  ) => {
    let st: IdentifyState = { names, step: 'start' };
    const deps = {
      db,
      queue: q,
      manga: () => new Map<string, LibraryManga[]>(),
      coverMaxBits: 12,
      anilist: () => true,
      libraryId: 'lib',
    };
    for (let i = 0; i < 10 && st.step !== 'decided'; i++) {
      st = await identifyStep(deps, 7, epub, st, webpage);
      fetchAll(pages);
    }
    return st;
  };
  const jpeg = (b: Buffer) => sharp(b).resize(300).jpeg({ quality: 70 }).toBuffer();

  it('plan H: NDL’s print records of the volume are named; without a cover none identifies the book', async () => {
    const ndl = (items: [string, string, string][]) =>
      `<rss><channel>${items
        .map(
          ([title, vol, isbn]) =>
            `<item><title>${title}</title><dcndl:volume>${vol}</dcndl:volume><dc:creator>あずま, きよひこ, 1968-</dc:creator><dc:identifier xsi:type="dcndl:ISBN">${isbn}</dc:identifier></item>`,
        )
        .join('')}</channel></rss>`;
    const asked: string[] = [];
    const st = await run(bookNames(['Yotsuba', 'よつばと! 第01巻']), (url) => {
      asked.push(url);
      if (url.includes('/api/opensearch'))
        return ndl([
          ['よつばと!', '1', '9784840224581'],
          ['よつばと!', '2', '9784840226776'],
          ['あずまんが大王', '1', '9784840225007'],
        ]);
      return url.includes('bookwalker.jp/search/') ? '<html></html>' : null;
    });
    // NDL refuses its thumbnails (403, live 2026-12-01): none is asked.
    expect(asked.some((u) => u.includes('/thumbnail/'))).toBe(false);
    expect(st.identity).toBeNull();
    expect(st.held).toBe(
      'No store record has its title and volume (NDL Search: print record of this volume (ISBN 9784840224581), but no cover to compare with its first page)',
    );
  });

  it('plan H: no print record of the volume: it waits, the reason said', async () => {
    const st = await run(bookNames(['Yotsuba', 'よつばと! 第01巻']), (url) =>
      url.includes('/api/opensearch')
        ? `<rss><channel><item><title>よつばと!</title><dcndl:volume>2</dcndl:volume><dc:identifier xsi:type="dcndl:ISBN">9784840226776</dc:identifier></item></channel></rss>`
        : '<html></html>',
    );
    expect(st.identity).toBeNull();
    expect(st.held).toBe(
      'No store record has its title and volume (NDL Search: no print record of this volume)',
    );
  });

  it('plan H: queued NDL cover requests are given up, nothing else of the site', () => {
    const cover = q.enqueue(
      {
        site: 'ndlsearch',
        key: 'https://ndlsearch.ndl.go.jp/thumbnail/9784840224581.jpg',
        url: 'https://ndlsearch.ndl.go.jp/thumbnail/9784840224581.jpg',
        priority: -1,
      },
      { libraryId: 'lib', uuid: 'unit:1', step: 'convert-identify' },
    ).id;
    const search = q.enqueue(
      {
        site: 'ndlsearch',
        key: 'isbn:9784840224581',
        url: 'https://ndlsearch.ndl.go.jp/api/opensearch?isbn=9784840224581',
        priority: -1,
      },
      { libraryId: 'lib', uuid: 'unit:1', step: 'convert-identify' },
    ).id;
    expect(
      q.giveUpQueuedUrls('ndlsearch', 'https://ndlsearch.ndl.go.jp/thumbnail/', 'NDL refuses'),
    ).toBe(1);
    expect(q.requestState(cover)).toBe('failed');
    expect(q.requestState(search)).toBe('queued');
  });

  it('a record whose cover is the book’s first page identifies it (title, people, BOOK☆WALKER id)', async () => {
    const cover = await jpeg(page);
    const st = await run(bookNames(['Yotsuba', 'よつばと! 第14巻']), (url) =>
      url.includes('/search/')
        ? bwList([[UUID, 'よつばと！ 14']])
        : url.includes('/de')
          ? bwDetail(
              'よつばと！ 14',
              [['著者', 'あずまきよひこ']],
              'https://rimg.bookwalker.jp/1/c.jpg',
            )
          : url.includes('rimg')
            ? cover
            : null,
    );
    expect(st.step).toBe('decided');
    expect(st.held).toBeNull();
    expect(st.identity).toMatchObject({
      how: 'bookwalker',
      title: 'よつばと！ 14',
      authors: ['あずまきよひこ'],
      seriesIndex: 14,
      identifiers: { bookwalker: UUID },
    });
    expect(st.identity!.record!.distance).toBeLessThanOrEqual(12);
  });

  it('a request that failed never decides the book: it is asked again and the book waits (stop 2)', async () => {
    const cover = await jpeg(page);
    const pages = (url: string) =>
      url.includes('/search/')
        ? bwList([[UUID, 'よつばと！ 14']])
        : url.includes('/de')
          ? bwDetail(
              'よつばと！ 14',
              [['著者', 'あずまきよひこ']],
              'https://rimg.bookwalker.jp/1/c.jpg',
            )
          : url.includes('rimg')
            ? cover
            : null;
    const deps = {
      db,
      queue: q,
      manga: () => new Map<string, LibraryManga[]>(),
      coverMaxBits: 12,
      anilist: () => true,
      libraryId: 'lib',
    };
    let st: IdentifyState = { names: bookNames(['Yotsuba', 'よつばと! 第14巻']), step: 'start' };
    // Up to the cover's request; the fetcher gives up on it (network errors, or a refused host).
    for (let i = 0; i < 6 && st.step !== 'image'; i++) {
      st = await identifyStep(deps, 7, epub, st, false);
      fetchAll(pages);
    }
    expect(st.step).toBe('image');
    const cid = st.req!.image!;
    // The product picture (rimg), never the og:image thumbnail on c.bookwalker.jp.
    const row = db.prepare('SELECT url FROM fetch_requests WHERE id = ?').get(cid) as {
      url: string;
    };
    expect(row.url).toBe('https://rimg.bookwalker.jp/1/c.jpg');
    db.prepare("UPDATE fetch_requests SET state = 'failed' WHERE id = ?").run(cid);
    st = await identifyStep(deps, 7, epub, st, false);
    expect(st.step).toBe('image');
    expect(st.held).toBeUndefined();
    expect(st.tries).toEqual({ [cid]: 1 });
    const again = db.prepare('SELECT state, next_at FROM fetch_requests WHERE id = ?').get(cid) as {
      state: string;
      next_at: number;
    };
    expect(again.state).toBe('queued');
    expect(again.next_at).toBeGreaterThan(Date.now() + RETRY_MIN_MS - 60_000);
    // Answered later: identified as if nothing had happened.
    db.prepare('UPDATE fetch_requests SET next_at = 0 WHERE id = ?').run(cid);
    fetchAll(pages);
    st = await identifyStep(deps, 7, epub, st, false);
    expect(st.step).toBe('decided');
    expect(st.held).toBeNull();
    expect(st.identity).toMatchObject({ how: 'bookwalker', identifiers: { bookwalker: UUID } });
  });

  it('a series result is followed to its list, where the volume is picked', async () => {
    const cover = await jpeg(page);
    const urls: string[] = [];
    const st = await run(bookNames(['Natsume', '夏目友人帳 第09巻']), (url) => {
      urls.push(url);
      if (url.includes('/search/'))
        return `<a href="https://bookwalker.jp/series/16784/list/" class="m-book-item__title" title="夏目友人帳">夏目友人帳</a>`;
      if (url.includes('/series/'))
        return bwList([
          [UUID2, '夏目友人帳　8巻'],
          [UUID, '夏目友人帳　9巻'],
        ]);
      if (url.includes('/de'))
        return bwDetail(
          '夏目友人帳　9巻',
          [['著者', '緑川ゆき']],
          'https://rimg.bookwalker.jp/9/c.jpg',
        );
      return url.includes('rimg') ? cover : null;
    });
    expect(urls[1]).toBe('https://bookwalker.jp/series/16784/list/');
    expect(st.identity).toMatchObject({
      title: '夏目友人帳　9巻',
      authors: ['緑川ゆき'],
      identifiers: { bookwalker: UUID },
    });
  });

  it('a record with another cover, or no record, leaves the book waiting for you', async () => {
    const wrong = await jpeg(other);
    const a = await run(bookNames(['Yotsuba', 'よつばと! 第14巻']), (url) =>
      url.includes('/search/')
        ? bwList([[UUID, 'よつばと！ 14']])
        : url.includes('/de')
          ? bwDetail('よつばと！ 14', [], 'https://rimg.bookwalker.jp/1/c.jpg')
          : url.includes('rimg')
            ? wrong
            : null,
    );
    expect(a.identity).toBeNull();
    expect(a.held).toMatch(/cover is not its first page/);
    const b = await run(bookNames(['x', 'ないタイトル 第1巻']), (url) =>
      url.includes('/search/') ? bwList([]) : null,
    );
    expect(b.held).toMatch(/No store record/);
  });

  it('an English series folder asks AniList for its Japanese title first; a saved web page waits', async () => {
    const cover = await jpeg(page);
    const urls: string[] = [];
    const st = await run(
      bookNames(['Toradora', 'Toradora Manga v05']),
      (url, body) => {
        urls.push(url);
        if (url.includes('anilist')) {
          expect(JSON.parse(body!).variables.s).toBe('Toradora');
          return '{"data":{"Page":{"media":[{"title":{"native":"とらドラ！"}}]}}}';
        }
        if (url.includes('/search/')) return bwList([[UUID, 'とらドラ！ 5']]);
        if (url.includes('/de'))
          return bwDetail(
            'とらドラ！ 5',
            [
              ['原作', '竹宮ゆゆこ'],
              ['漫画', '絶叫'],
            ],
            'https://rimg.bookwalker.jp/5/c.jpg',
          );
        return cover;
      },
      true,
    );
    expect(urls[0]).toContain('graphql.anilist.co');
    expect(decodeURIComponent(urls[1])).toContain('とらドラ！ 5');
    expect(st.identity).toMatchObject({ authors: ['竹宮ゆゆこ', '絶叫'], series: 'とらドラ！' });
    expect(st.held).toBe('webpage');
  });

  it('plan 2 P: its own name finds nothing, so the English series folder’s Japanese title is searched', async () => {
    const cover = await jpeg(page);
    const urls: string[] = [];
    const st = await run(bookNames(['To Love Ru', 'とらぶる 第01巻']), (url, body) => {
      urls.push(decodeURIComponent(url));
      if (url.includes('anilist')) {
        expect(JSON.parse(body!).variables.s).toBe('To Love Ru');
        return '{"data":{"Page":{"media":[{"title":{"native":"To LOVEる -とらぶる-"}}]}}}';
      }
      if (url.includes('/search/'))
        return decodeURIComponent(url).includes('To LOVEる')
          ? bwList([[UUID, 'To LOVEる -とらぶる- 1']])
          : bwList([]);
      if (url.includes('/de'))
        return bwDetail(
          'To LOVEる -とらぶる- 1',
          [['漫画', '矢吹健太朗']],
          'https://rimg.bookwalker.jp/1/c.jpg',
        );
      return url.includes('rimg') ? cover : null;
    });
    expect(urls[0]).toContain('とらぶる 1');
    expect(urls[1]).toContain('graphql.anilist.co');
    expect(st.identity).toMatchObject({ series: 'To LOVEる -とらぶる-', seriesIndex: 1 });
    // Nothing found either way: the first reason stays, AniList asked once.
    const none: string[] = [];
    const b = await run(bookNames(['One Week Friends', '一週間フレンス 1']), (url) => {
      none.push(url);
      if (url.includes('anilist')) return '{"data":{"Page":{"media":[]}}}';
      return url.includes('/search/') ? bwList([]) : null;
    });
    expect(none.filter((u) => u.includes('anilist'))).toHaveLength(1);
    // A record of another series whose cover is not the book's: the folder's name is asked too.
    const wrong = await jpeg(other);
    const seen: string[] = [];
    const c = await run(bookNames(['To Love Ru', 'とらぶる 第03巻']), (url) => {
      seen.push(decodeURIComponent(url));
      if (url.includes('anilist'))
        return '{"data":{"Page":{"media":[{"title":{"native":"To LOVEる -とらぶる-"}}]}}}';
      if (url.includes('/search/'))
        return decodeURIComponent(url).includes('To LOVEる')
          ? bwList([[UUID, 'To LOVEる -とらぶる- 3']])
          : bwList([[UUID2, 'とらぶる 3']]);
      if (url.includes(UUID2))
        return bwDetail('とらぶる 3', [], 'https://rimg.bookwalker.jp/2/c.jpg');
      if (url.includes('/de'))
        return bwDetail('To LOVEる -とらぶる- 3', [], 'https://rimg.bookwalker.jp/3/c.jpg');
      if (url.includes('rimg.bookwalker.jp/2/')) return wrong;
      return url.includes('rimg') ? cover : null;
    });
    expect(c.identity).toMatchObject({ series: 'To LOVEる -とらぶる-', seriesIndex: 3 });
    expect(b.held).toMatch(/No store record has its title and volume/);
  });
});

describe('manga C held books, plan B: the edition is part of the volume', () => {
  it('a colour edition and the ordinary one are two volumes; bonus words and モノクロ版 are not', () => {
    const id = (title: string, series: string) =>
      identityKeys({ how: 'bookwalker', title, authors: [], series, seriesIndex: 1 })[0];
    const colour = id(
      'To LOVEる—とらぶる—ダークネス カラー版 1',
      'To LOVEる—とらぶる—ダークネス カラー版',
    );
    const mono = id('To LOVEる—とらぶる—ダークネス モノクロ版 1', 'To LOVEる—とらぶる—ダークネス');
    expect(colour).not.toBe(mono);
    // The library's ordinary copy, titled plainly, meets the モノクロ版 record and a bonus edition.
    const library = volumeKey(
      'To LOVEる—とらぶる—ダークネス',
      1,
      'To LOVEる—とらぶる—ダークネス 1',
    );
    expect(mono).toBe(library);
    expect(
      id('To LOVEる—とらぶる—ダークネス 1【電子限定特典付き】', 'To LOVEる—とらぶる—ダークネス'),
    ).toBe(library);
    // A colour copy meets the library's colour copy, the edition named in its title only.
    expect(
      volumeKey('To LOVEる—とらぶる—ダークネス', 1, 'To LOVEる—とらぶる—ダークネス カラー版 1'),
    ).toBe(volumeKey('To LOVEる—とらぶる—ダークネス カラー版', 1, ''));
  });
});
