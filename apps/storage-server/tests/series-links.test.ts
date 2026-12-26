/**
 * Store links in a series (series-store-links.md): the small rules and the pass end to end on a
 * cleanup.db, a stand-in for the reader's index and the real fetch queue.
 */
import Database from 'better-sqlite3';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import type { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import type { LinkFacts } from '../src/cleanup/stage4/link-rules';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import {
  SL_NEW_KEY,
  SL_RULES_VERSION,
  SeriesLinksPass,
  cleanIsbn,
  idsWith,
  otherTranslation,
} from '../src/cleanup/series-links/pass';
import {
  nativelyOtherAuthor,
  nativelyPageIds,
  nativelyPageNames,
  otherSubtitle,
  pickNativelyItem,
  pictureBookOfText,
  untaggedOtherForm,
} from '../src/cleanup/series-links/natively-series';
import { makeTempDir } from './helpers/spawn-server';

describe('store links in a series: small parts', () => {
  it('adds only keys the book has none of', () => {
    expect(idsWith({ isbn: '1', bookmeter: 'b' }, { isbn: '2', amazon_jp: 'A' })).toEqual({
      ids: { isbn: '1', bookmeter: 'b', amazon_jp: 'A' },
      added: { amazon_jp: 'A' },
    });
  });
  it('reads a 13-digit ISBN, else none', () => {
    expect(cleanIsbn('978-4-00-000002-4')).toBe('9784000000024');
    expect(cleanIsbn('4000000027')).toBe('9784000000024');
    expect(cleanIsbn('12345')).toBeNull();
    expect(cleanIsbn(undefined)).toBeNull();
  });
  it('by its number alone a volume never takes a page with another subtitle', () => {
    // japanese-library 23315, 23312, 23302, 29897, 2026-12-20 (the pages read on Natively).
    const kaze = [
      { id: 'bd428f39f1', num: 1, title: '風の大陸<第1部 邂逅編>' },
      { id: '4a1dac60be', num: 2, title: '風の大陸<第2部>精霊の歌' },
      { id: 'c93a57f7cd', num: 3, title: '風の大陸<第3部>風雲の都市' },
    ];
    const pick = (title: string, index: number) =>
      pickNativelyItem(kaze, { title, series: '風の大陸', index })?.id ?? null;
    expect(pick('風の大陸 氷の島1 黄金の夜叉', 1)).toBeNull();
    expect(pick('風の大陸 氷の島3 雨の魔女', 3)).toBeNull();
    expect(pick('風の大陸第二部 精霊の歌', 2)).toBe('4a1dac60be');
    // One side without a subtitle, or the subtitle before the series name: as before.
    expect(
      pickNativelyItem([{ id: 'ce0a51aa48', num: 2, title: '大暴力。―未来放浪ガルディーン<2>' }], {
        title: '未来放浪ガルディーン② 大暴力。',
        series: '未来放浪ガルディーン',
        index: 2,
      })?.id,
    ).toBe('ce0a51aa48');
    expect(otherSubtitle('7', '7another side the moon-first quarter')).toBe(false);
    expect(
      otherSubtitle(
        '2 ─勇者四人に巻き込まれたユニークチート─',
        ' 2 -勇者四人に巻き込まれたユニークチート-',
      ),
    ).toBe(false);
  });

  it('by its number alone a side book never takes a main volume’s Natively page', () => {
    // japanese-library 42017, 2026-12-20: Calibre holds the side story on number 4.
    const items = [
      { id: 'aaaa000003', num: 3, title: 'ソードアート・オンライン3 フェアリィ・ダンス' },
      { id: '4c13cc9ea5', num: 4, title: 'ソードアート・オンライン4 フェアリィ・ダンス' },
    ];
    const series = 'ソードアート・オンライン';
    expect(
      pickNativelyItem(items, { title: 'ソードアート・オンラインDL版外伝4', series, index: 4 }),
    ).toBeNull();
    // The volume itself, by its title or by its number under another subtitle.
    expect(
      pickNativelyItem(items, {
        title: 'ソードアート・オンライン4 フェアリィ・ダンス',
        series,
        index: 4,
      })?.id,
    ).toBe('4c13cc9ea5');
    expect(
      pickNativelyItem(items, { title: 'ソードアート・オンライン 4', series, index: 4 })?.id,
    ).toBe('4c13cc9ea5');
    // A side book's own entry, both sides naming it.
    expect(
      pickNativelyItem([{ id: 'bbbb000001', num: 1, title: 'X物語 外伝1 遠い日' }], {
        title: 'X物語外伝 1',
        series: 'X物語',
        index: 1,
      })?.id,
    ).toBe('bbbb000001');
  });
  it('a book holding another translation’s Amazon page gets nothing from its listing’s store list', () => {
    // japanese-library 58689: グーテンベルク21's 北垣信行訳 holding 光文社古典新訳文庫's page.
    const facts = (own: string[], authors: string[], roles: string[]) => ({
      amazon: {
        id: 'B009KZ46GA',
        title: 'カラマーゾフの兄弟１ (光文社古典新訳文庫)',
        authors: ['ドストエフスキー', '亀山 郁夫'],
        roles,
        breadcrumbs: [],
      },
      own,
      calibre: { title: 'カラマーゾフの兄弟 1', authors, series: null, index: null, ids: {} },
    });
    const kitagaki = ['カラマーゾフの兄弟 １', 'ドストエフスキー作／北垣信行訳 二〇〇六年'];
    expect(otherTranslation(facts(kitagaki, ['ドストエフスキー'], ['著', '翻訳']))).toBe(
      '亀山 郁夫',
    );
    // The file, or Calibre, names the page's translator: the book's own page.
    expect(
      otherTranslation(
        facts(['ドストエフスキー　亀山郁夫／訳'], ['ドストエフスキー'], ['著', '翻訳']),
      ),
    ).toBeNull();
    expect(
      otherTranslation(facts(kitagaki, ['ドストエフスキー', '亀山郁夫'], ['著', '翻訳'])),
    ).toBeNull();
    // A page crediting no translator, or a file naming no translation: nothing is known.
    expect(otherTranslation(facts(kitagaki, ['ドストエフスキー'], ['著', '著']))).toBeNull();
    expect(
      otherTranslation(facts(['カラマーゾフの兄弟 １'], ['ドストエフスキー'], ['著', '翻訳'])),
    ).toBeNull();
    expect(otherTranslation(null)).toBeNull();
  });
  it('by its number alone a book never takes the page of an edition cut into other volumes', () => {
    // manga-library 8042, 7920 and 6996, 2026-12-21 (the pages read on Natively).
    const pick = (itemTitle: string, title: string, series: string, index: number) =>
      pickNativelyItem([{ id: 'cccc000001', num: index, title: itemTitle }], {
        title,
        series,
        index,
      });
    const moon = '美少女戦士セーラームーン';
    expect(pick(`${moon}新装版 7`, `${moon} 7`, moon, 7)).toBeNull();
    expect(
      pick('ドラえもん(3) 藤子・F・不二雄大全集', 'ドラえもん（3）', 'ドラえもん', 3),
    ).toBeNull();
    const eighth = '世界八番目の不思議';
    expect(pick(`${eighth} 1`, `${eighth}【分冊版】 1`, eighth, 1)).toBeNull();
    // Both name the edition (the title or Calibre's series), or neither does: picked as before.
    expect(pick(`${moon}新装版 7`, `${moon} 新装版 7`, moon, 7)?.id).toBe('cccc000001');
    expect(pick(`${moon}新装版 7`, `${moon} 7`, `${moon} 新装版`, 7)?.id).toBe('cccc000001');
    expect(pick(`${moon} 7`, `${moon}（7）`, moon, 7)?.id).toBe('cccc000001');
    // An edition of the same volumes says nothing.
    expect(pick('犬になったら(9)', '犬になったら（9）【特装版】', '犬になったら', 9)?.id).toBe(
      'cccc000001',
    );
  });

  it('a Natively page proves a volume only by an ISBN or Amazon id the book holds', () => {
    const page = (isbn13: string | null, amazon: string[]) =>
      [
        isbn13
          ? `<div class="book-meta-label">ISBN13:</div><div class="book-meta-value">${isbn13}</div>`
          : '',
        ...amazon.map(
          (a) =>
            `<a class="where-to-find-url" href="https://www.amazon.co.jp/dp/${a}/ref=nosim?tag=x">Amazon</a>`,
        ),
        // The series' blurb names volume 1's Amazon page: not this book's.
        '\\"sourceUrl\\":\\"https://www.amazon.co.jp/dp/B0SERIES01/ref=nosim\\"',
      ].join('');
    const ids = nativelyPageIds(page('9784575721546', ['4575721549', 'B009DYOHBM']));
    expect(ids).toEqual({ isbns: ['9784575721546'], amazon: ['4575721549', 'B009DYOHBM'] });
    // The book's ISBN (also written as ISBN-10 or with dashes), or any Amazon id it holds.
    expect(nativelyPageNames({ isbn: '9784575721546' }, ids)).toBe(true);
    expect(nativelyPageNames({ isbn: '978-4-575-72154-6' }, ids)).toBe(true);
    expect(nativelyPageNames({ 'mobi-asin': 'B009DYOHBM' }, ids)).toBe(true);
    // Another edition's ISBN, an id the page names only in the series' blurb, or no id at all.
    expect(nativelyPageNames({ isbn: '9784575933406', amazon_jp: 'B0SERIES01' }, ids)).toBe(false);
    expect(nativelyPageNames({ bookmeter: '123', google: 'abc' }, ids)).toBe(false);
    // A page that lists only a print book's Amazon link names that book's ISBN.
    expect(
      nativelyPageNames({ isbn: '9784063348422' }, nativelyPageIds(page(null, ['4063348423']))),
    ).toBe(true);
  });

  it('a book with no format tag never takes the other form’s Natively page', () => {
    // manga-library 7883 さくら荘のペットな彼女3: a scan of the manga, no tag, the light novel's page.
    expect(untaggedOtherForm([], 0, 'text')).toBe(true);
    expect(untaggedOtherForm(['コメディ'], 1200, 'text')).toBe(true);
    expect(untaggedOtherForm([], 150_000, 'comic')).toBe(true);
    // The same form, an unknown type or count, a tagged book (the kind rule's) and scans: not judged.
    expect(untaggedOtherForm([], 0, 'comic')).toBe(false);
    expect(untaggedOtherForm([], 150_000, 'text')).toBe(false);
    expect(untaggedOtherForm([], 0, null)).toBe(false);
    expect(untaggedOtherForm([], null, 'text')).toBe(false);
    expect(untaggedOtherForm(['マンガ'], 0, 'text')).toBe(false);
    expect(untaggedOtherForm(['画像のみ'], 0, 'text')).toBe(false);
  });

  it('a picture book never takes a text book’s Natively page that lacks one of its authors', () => {
    // manga-library 4310 ありふれた職業で世界最強 1: the manga, tagged 画像のみ, the light novel's page.
    const manga = ['RoGa', '白米良', 'たかやKi'];
    expect(pictureBookOfText(['画像のみ'], manga, ['白米良'], 'text')).toBe(true);
    // A scan of the text book itself (manga-library 26, a children's book), under any spelling.
    expect(pictureBookOfText(['画像のみ'], ['宮下恵茉'], ['宮下 恵茉'], 'text')).toBe(false);
    // A manga's entry, an entry naming nobody, Latin against Japanese, or a tagged book: not judged.
    expect(pictureBookOfText(['画像のみ'], manga, ['白米良'], 'comic')).toBe(false);
    expect(pictureBookOfText(['画像のみ'], manga, [], 'text')).toBe(false);
    expect(pictureBookOfText(['画像のみ'], ['奥田英朗'], ['Hideo Okuda'], 'text')).toBe(false);
    expect(pictureBookOfText(['画像のみ', 'マンガ'], manga, ['白米良'], 'text')).toBe(false);
    expect(pictureBookOfText([], manga, ['白米良'], 'text')).toBe(false);
  });

  it('a Natively entry of another author is not the book’s', () => {
    // japanese-library 38042: 吉川英治's 三国志 08 against 宮城谷昌光's 三国志 第八巻.
    expect(nativelyOtherAuthor(['吉川英治'], ['宮城谷昌光'])).toBe(true);
    expect(nativelyOtherAuthor(['川原礫'], ['川原 礫'])).toBe(false);
    expect(nativelyOtherAuthor(['四葉夕卜'], ['四葉 夕ト'])).toBe(false);
    // Nothing to compare, an unknown author, or Natively's Latin spelling: no proof.
    expect(nativelyOtherAuthor(['吉川英治'], [])).toBe(false);
    expect(nativelyOtherAuthor(['Unknown'], ['二月 公'])).toBe(false);
    expect(nativelyOtherAuthor(['奥田英朗'], ['Hideo Okuda'])).toBe(false);
  });
});

const LIB = 'L';
const answer = (s: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(s)),
  encoding: 'br' as const,
});
const A = (n: number) => `B0AAAAAAA${n}`;
/** Natively's pages as the site writes them (cut down from 薬屋のひとりごと's, 2026-11-30). */
const NAT_BOOK_PAGE =
  '<div class="series"><span>volume <!-- -->1<!-- --> of</span> <a href="/series/abcdef0123/">X物語</a></div>';
const natItem = (n: number, id: string, title: string) =>
  `<div class="item-meta-content"><div class="item-type-notice">(<!-- -->Book<!-- --> #<!-- -->${n}<!-- -->)</div><a class="title" title="${title}" target="" href="/book/${id}/">${title}</a></div>`;
const NAT_SERIES_PAGE = [
  natItem(1, 'aaaa000001', 'X物語 1'),
  natItem(2, 'aaaa000002', 'X物語 2'),
  natItem(3, 'aaaa000003', 'X物語 3'),
].join('');
/** The manga's series page: each entry with its credits and media type (Natively's own markup). */
const natMangaItem = (n: number, id: string, title: string) =>
  natItem(n, id, title).replace(
    '</a></div>',
    '</a><div class="author-display" title="作者, 漫画家">作者</div><div class="media-type">Manga</div></div>',
  );
const NAT_MANGA_SERIES_PAGE = [
  natMangaItem(1, 'aaaa000001', 'X物語 1'),
  natMangaItem(2, 'aaaa000002', 'X物語 2'),
  natMangaItem(3, 'aaaa000003', 'X物語 3'),
].join('');
/** The series page served (a test may serve the manga's). */
let natSeriesPage = NAT_SERIES_PAGE;
/** What a volume's own Natively page adds to NAT_BOOK_PAGE: its Amazon links (by Natively id). */
const NAT_PAGE_AMAZON: Record<string, string> = { aaaa000003: `B0AAAAAAA3` };
/** Volumes whose own Natively page answers 404. */
const NAT_PAGE_GONE = new Set<string>();
const natBookPage = (url: string) => {
  const id = /\/book\/([0-9a-f]+)\//.exec(url)?.[1] ?? '';
  const asin = NAT_PAGE_AMAZON[id];
  return (
    NAT_BOOK_PAGE +
    (asin
      ? `<a class="where-to-find-url" href="https://www.amazon.co.jp/dp/${asin}/ref=nosim?tag=x">Amazon</a>`
      : '')
  );
};

describe('store links in a series: the pass', () => {
  let dir: string;
  let db: Database.Database;
  let main: Database.Database;
  let q: FetchQueue;
  let clock = 1_000_000;
  const tick = () => (clock += 60_000);
  const planned: string[] = [];

  // One series of three: X 1 and X 3 have an ISBN and an Amazon id; X 2 has neither, a
  // 読書メーター id, and stage 4 never asked Amazon (BOOK☆WALKER stood in). Y 1-2: a series where
  // the ISBN X 2's listing names is already Y 2's, and Y 1 is yours.
  type B = {
    uuid: string;
    id: number;
    sid: number;
    title: string;
    index: number;
    ids: Record<string, string>;
    standin: boolean;
  };
  const BOOKS: B[] = [
    {
      uuid: 'x1',
      id: 1,
      sid: 1,
      title: 'X物語1',
      index: 1,
      ids: { isbn: '9784000000017', amazon_jp: A(1), bookmeter: 'm1', honto: '111' },
      standin: false,
    },
    {
      uuid: 'x2',
      id: 2,
      sid: 1,
      title: 'X物語2',
      index: 2,
      ids: { bookmeter: 'm2' },
      standin: true,
    },
    {
      uuid: 'x3',
      id: 3,
      sid: 1,
      title: 'X物語3',
      index: 3,
      ids: { isbn: '9784000000031', amazon_jp: A(3) },
      standin: false,
    },
    {
      uuid: 'y1',
      id: 4,
      sid: 2,
      title: 'Y物語1',
      index: 1,
      ids: { bookmeter: 'm4' },
      standin: false,
    },
    {
      uuid: 'y2',
      id: 5,
      sid: 2,
      title: 'Y物語2',
      index: 2,
      ids: { isbn: '9784000000055', bookmeter: 'm5' },
      standin: false,
    },
  ];
  const facts = (b: B): LinkFacts => ({
    uuid: b.uuid,
    calibreId: b.id,
    decided: { t: b.title, au: ['作者'], se: b.title.slice(0, 3), ix: b.index, fmt: 'light novel' },
    calibre: {
      title: b.title,
      authors: ['作者'],
      series: b.title.slice(0, 3),
      index: b.index,
      ids: { ...b.ids },
    },
    opfTitle: null,
    own: [b.title],
    amazonRejected: null,
    amazon: null,
    amazonList: [],
    ranobedb: null,
    ranobedbList: [],
    bookwalker: null,
    bookwalkerList: [],
  });
  /** Format tags by book (the kind of edition is judged only for a tagged, counted book). */
  const TAGS: Record<string, string[]> = {};
  const holders = (k: string, v: string) => BOOKS.filter((b) => b.ids[k] === v).map((b) => b.uuid);
  const analysis = {
    loadSnapshot: () => ({}),
    prepareSharedIds: async () => undefined,
    loadOnline: (_l: string, u: string) => {
      const b = BOOKS.find((x) => x.uuid === u)!;
      return {
        query: { title: b.title, author: '作者', text_book: true },
        amazon: b.standin ? { standin: 'bookwalker' } : { asked: true },
      };
    },
    heldElsewhere: (_l: string, u: string) => (k: string, v: string) =>
      holders(k, v).some((x) => x !== u),
    holdersOf: (_l: string, k: string, v: string) => holders(k, v),
    linkFacts: (_l: string, u: string) => facts(BOOKS.find((b) => b.uuid === u)!),
    snapshotBook: (_l: string, u: string) => {
      const b = BOOKS.find((x) => x.uuid === u);
      return b
        ? {
            uuid: b.uuid,
            calibreId: b.id,
            title: b.title,
            authors: ['作者'],
            identifiers: { ...b.ids },
            tags: TAGS[b.uuid] ?? [],
          }
        : null;
    },
    nativelyId: (asin: string | null) => (asin === A(2) ? 'nat2' : null),
    calibreExtras: (_l: string, id: number) => {
      const b = BOOKS.find((x) => x.id === id);
      return b ? { series: b.title.slice(0, 3), seriesIndex: b.index } : null;
    },
  } as unknown as Stage4Analysis;

  beforeEach(() => {
    dir = makeTempDir('series-links-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    main = new Database(':memory:');
    main.exec(`
      CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE books (id TEXT PRIMARY KEY, series_id INTEGER, char_count INTEGER);
      CREATE INDEX books_series ON books (series_id);
      CREATE TABLE book_sources (book_id TEXT, kind TEXT, library_id TEXT, calibre_uuid TEXT, calibre_id INTEGER, missing_at INTEGER);
      CREATE INDEX book_sources_book ON book_sources (book_id);
      CREATE TABLE book_identifiers (book_id TEXT, type TEXT, value TEXT, PRIMARY KEY (book_id, type));
    `);
    main.prepare(`INSERT INTO series VALUES (1, 'X物語'), (2, 'Y物語')`).run();
    for (const b of BOOKS) {
      main.prepare('INSERT INTO books VALUES (?, ?, NULL)').run(`b${b.id}`, b.sid);
      main
        .prepare(`INSERT INTO book_sources VALUES (?, 'calibre', ?, ?, ?, NULL)`)
        .run(`b${b.id}`, LIB, b.uuid, b.id);
      for (const [k, v] of Object.entries(b.ids))
        main.prepare('INSERT INTO book_identifiers VALUES (?, ?, ?)').run(`b${b.id}`, k, v);
    }
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'y1', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    planned.length = 0;
  });
  afterEach(() => {
    db.close();
    main.close();
  });

  const makePass = (scoped = false, stage4Done = true) =>
    new SeriesLinksPass({
      scoped,
      db,
      main,
      analysis,
      queue: q,
      batches: {
        plan: async (_lib: string, o: { analysisId: string }) => {
          const n = (
            db
              .prepare(
                `SELECT COUNT(*) AS n FROM proposed_changes WHERE analysis_id = ? AND state = 'proposed'`,
              )
              .get(o.analysisId) as { n: number }
          ).n;
          if (!n) return { batch: null, reason: 'Nothing left to write' };
          db.prepare(`UPDATE proposed_changes SET state = 'applied' WHERE analysis_id = ?`).run(
            o.analysisId,
          );
          planned.push(o.analysisId);
          return { batch: { id: 'b1' }, reason: null };
        },
      } as never,
      libraryId: LIB,
      stage4Done: () => stage4Done,
      writeWait: () => null,
    });

  /** openBD's titles by ISBN (the ISBN guard); an ISBN not here: openBD has no record. */
  const OPENBD: Record<string, string> = { '9784000000024': 'X物語. 2' };
  /** The fetcher: 読書メーター's store lists, Amazon's search pages, Natively and openBD. */
  const fetchAll = () => {
    for (let i = 0; i < 50; i++) {
      const got = q.claim(tick(), 0, '1.8.0').requests;
      if (!got.length) return;
      for (const c of got) {
        const isbns = /isbn=([^&]*)/.exec(c.body ?? '')?.[1].split(',') ?? [];
        const body = c.url.includes('api.openbd.jp')
          ? JSON.stringify(
              isbns.map((x) => (OPENBD[x] ? { summary: { isbn: x, title: OPENBD[x] } } : null)),
            )
          : c.url.includes('learnnatively.com/book/')
            ? natBookPage(c.url)
            : c.url.includes('learnnatively.com/series/')
              ? natSeriesPage
              : c.url.includes('amazon')
                ? [1, 2, 3, 9]
                    .map(
                      (n) =>
                        `<div data-asin="${A(n)}" data-component-type="s-search-result"><h2><span>${n === 9 ? 'X物語 コミック 2' : `X物語${n}`}</span></h2></div>`,
                    )
                    .join('')
                : JSON.stringify({
                    resources: [
                      {
                        url: `https://www.kinokuniya.co.jp/f/dsg-01-${c.url.includes('m2') ? '9784000000024' : '9784000000055'}`,
                      },
                      // Every store the listing names, also one no series-mate has (never added).
                      { url: 'https://honto.jp/ebook/pd_222.html' },
                      { url: 'https://unext.jp/book/title/BSD0001' },
                      // m7's listing is another edition: it names a BOOK☆WALKER id of its own.
                      ...(c.url.includes('m7')
                        ? [
                            {
                              url: `https://bookwalker.jp/de${'1'.repeat(8)}-1111-1111-1111-${'1'.repeat(12)}/`,
                            },
                          ]
                        : []),
                    ],
                  });
        const gone = NAT_PAGE_GONE.has(/\/book\/([0-9a-f]+)\//.exec(c.url)?.[1] ?? '');
        q.report(c.id, c.leaseToken, gone ? { ...answer(''), status: 404 } : answer(body), clock);
      }
    }
  };
  const run = async (p: SeriesLinksPass, until: (phase: string) => boolean) => {
    for (let i = 0; i < 500; i++) {
      if (until(p.state().progress.phase)) return;
      const r = await p.step();
      if (r === 'idle') return;
      if (r === 'wait') fetchAll();
    }
  };

  it('finds the ISBN and the Amazon id, proposes them added, checks and writes', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    const rows = db
      .prepare(
        'SELECT calibre_uuid, part, state, value, natively, why FROM series_links_books ORDER BY calibre_uuid, part',
      )
      .all();
    expect(rows).toEqual([
      // X 2: its listing names 9784000000024; Amazon's one Kindle result "X物語2" beside the
      // series-mates' saved ids (the comic is another title, ids held elsewhere never candidates).
      {
        calibre_uuid: 'x2',
        part: 'amazon',
        state: 'found',
        value: A(2),
        natively: 'nat2',
        why: null,
      },
      {
        calibre_uuid: 'x2',
        part: 'isbn',
        state: 'found',
        // The store list part: every kind its series-mates have (ISBN, honto), not U-NEXT.
        value: JSON.stringify({ isbn: '9784000000024', honto: '222' }),
        natively: null,
        why: null,
      },
    ]);
    // Y 1 is yours: never looked at.
    const props = db
      .prepare(
        `SELECT calibre_uuid, new_json, evidence_json FROM proposed_changes WHERE analysis_id = 'series-links:1'`,
      )
      .all() as { calibre_uuid: string; new_json: string; evidence_json: string }[];
    expect(
      props.map((r) => [r.calibre_uuid, JSON.parse(r.new_json), JSON.parse(r.evidence_json)]),
    ).toEqual([
      [
        'x2',
        {
          bookmeter: 'm2',
          isbn: '9784000000024',
          honto: '222',
          amazon_jp: A(2),
          natively: 'nat2',
        },
        { added: { amazon_jp: A(2), natively: 'nat2', isbn: '9784000000024', honto: '222' } },
      ],
    ]);
    expect(p.status().spot).toMatchObject({ size: 2, open: 2, passed: false });
    expect(() => p.setMode('on')).toThrow(/spot check/);
    for (const s of p.listSpot()) p.setVerdict(s.uuid, s.part, 'right');
    p.setMode('on');
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress.phase).toBe('done');
    expect(planned).toEqual(['series-links:1']);
  });

  // One pipeline P2: the daily pass (the series of a new-arrivals run's books).
  const daily = async (d: SeriesLinksPass, runId: number, uuids: string[], write: boolean) => {
    for (let i = 0; i < 500; i++) {
      const r = await d.forRun(runId, uuids, write);
      if (r === null) return;
      if (r !== 'more') fetchAll();
    }
    throw new Error('the daily pass never ended');
  };
  const X2 = {
    bookmeter: 'm2',
    isbn: '9784000000024',
    honto: '222',
    amazon_jp: A(2),
    natively: 'nat2',
  };

  it('daily pass: reads the whole series of the run’s book and lists what the card would, in its own rows', async () => {
    const d = makePass(true);
    expect(await d.step()).toBe('idle'); // nothing without a run
    // X 1 arrived: its series-mate X 2 lacks what the series has.
    await daily(d, 5, ['x1'], false);
    const props = () =>
      db
        .prepare(
          `SELECT calibre_uuid AS u, new_json, state, analysis_id FROM proposed_changes ORDER BY id`,
        )
        .all() as { u: string; new_json: string; state: string; analysis_id: string }[];
    expect(props().map((r) => [r.u, JSON.parse(r.new_json), r.state, r.analysis_id])).toEqual([
      ['x2', X2, 'proposed', 'series-links:new:5'],
    ]);
    expect(db.prepare('SELECT DISTINCT library_id AS k FROM series_links_books').all()).toEqual([
      { k: `${LIB}${SL_NEW_KEY}` },
    ]);
    expect(d.daily()).toMatchObject({ run: 5, phase: 'done', books: 1, listed: 1, written: 0 });
    expect(planned).toEqual([]);
    // The card itself is untouched, and its own run gives the book the same.
    const card = makePass();
    expect(card.state().mode).toBe('off');
    card.setMode('analyse');
    await run(card, (ph) => ph === 'spot' && card.state().progress.spot.drawnAt !== null);
    // The card's new run withdrew the daily pass's open change and made its own.
    expect(props().map((r) => [r.u, JSON.parse(r.new_json), r.analysis_id])).toEqual([
      ['x2', X2, 'series-links:1'],
    ]);
  });

  it('daily pass: writes only when told to; the rules are approved only by On after the spot check', async () => {
    const d = makePass(true);
    expect(() => d.setMode('on')).toThrow(/card/);
    expect(() => d.again()).toThrow(/new-arrivals/);
    await daily(d, 6, ['x2'], true);
    expect(planned).toEqual(['series-links:new:6']);
    expect(d.daily()).toMatchObject({ run: 6, listed: 0, written: 1 });
    const card = makePass();
    expect(card.approvedRules()).toBeNull();
    expect(card.status().rules).toEqual({ version: SL_RULES_VERSION, approved: null });
  });

  // The cleanup pages' audit, 2026-12-25: the look waited for stage 4 and its card could not say so.
  it('its status says whether the look waits for stage 4', () => {
    expect(makePass().status().stage4Done).toBe(true);
    expect(makePass(false, false).status().stage4Done).toBe(false);
  });

  // 2026-12-22: a look that leaves nothing to write and nothing waiting stands in for the spot check.
  const openOther = (uuid: string, field = 'identifiers') =>
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 0, ?, ?, '{}', '{}', 'test', '{}', 'auto', NULL, 'proposed', 'other:1', 1, 1)`,
      )
      .run(LIB, uuid, field);
  const ours = () =>
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE analysis_id LIKE 'series-links:%'`,
        )
        .get() as { n: number }
    ).n;

  it('a look that lists nothing can be switched On and approves the rules; nothing is written by it', async () => {
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'x2', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    const p = makePass();
    p.setMode('analyse');
    expect(p.emptyLook()).toBe(false); // not looked yet
    expect(() => p.setMode('on')).toThrow(/spot check/);
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress.propose).toMatchObject({ proposed: 0, held: 0 });
    expect(p.emptyLook()).toBe(true);
    expect(p.status()).toMatchObject({ emptyLook: true, spot: { size: 0, passed: false } });
    expect(p.approvedRules()).toBeNull();
    p.setMode('on');
    expect(p.approvedRules()).toBe(SL_RULES_VERSION);
    expect(ours()).toBe(0);
    expect(planned).toEqual([]);
    expect(makePass(true).emptyLook()).toBe(false);
    // The daily pass under those rules writes what the rules give a book, and only that.
    db.prepare(`DELETE FROM user_fields WHERE calibre_uuid = 'x2'`).run();
    const d = makePass(true);
    await daily(d, 7, ['x1'], true);
    expect(planned).toEqual(['series-links:new:7']);
    expect(
      (
        db.prepare(`SELECT calibre_uuid AS u, new_json FROM proposed_changes`).all() as {
          u: string;
          new_json: string;
        }[]
      ).map((r) => [r.u, JSON.parse(r.new_json)]),
    ).toEqual([['x2', X2]]);
    // An On card after a rules change: its next look that lists nothing approves them.
    db.prepare(`UPDATE series_links_state SET approved_rules = 1`).run();
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'x2', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    p.again();
    expect(p.emptyLook()).toBe(false);
    await run(p, (ph) => ph === 'done');
    expect(p.state().mode).toBe('on');
    expect(p.approvedRules()).toBe(SL_RULES_VERSION);
  });

  it('a look whose only change waits behind another open change is no empty look', async () => {
    openOther('x2');
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress.propose).toMatchObject({ proposed: 0, held: 1 });
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    expect(p.approvedRules()).toBeNull();
    // An On card's look with a waiting change approves nothing either.
    db.prepare(`UPDATE series_links_state SET mode = 'on', approved_rules = 1`).run();
    p.again();
    await run(p, (ph) => ph === 'done');
    expect(p.approvedRules()).toBe(1);
    expect(ours()).toBe(0);
  });

  it('a look that listed links is never an empty look, before or after its write', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    expect(p.emptyLook()).toBe(false);
    for (const s of p.listSpot()) p.setVerdict(s.uuid, s.part, 'right');
    p.setMode('on');
    await run(p, (ph) => ph === 'done');
    expect(p.emptyLook()).toBe(false);
  });

  it('never adds an ISBN another book holds', async () => {
    // Y 2 is not yours but has the ISBN; a third Y book without one gets the list naming Y 2's.
    BOOKS.push({
      uuid: 'y3',
      id: 6,
      sid: 2,
      title: 'Y物語3',
      index: 3,
      ids: { bookmeter: 'm6' },
      standin: false,
    });
    main.prepare('INSERT INTO books VALUES (?, ?, NULL)').run('b6', 2);
    main.prepare(`INSERT INTO book_sources VALUES ('b6', 'calibre', ?, 'y3', 6, NULL)`).run(LIB);
    main.prepare(`INSERT INTO book_identifiers VALUES ('b6', 'bookmeter', 'm6')`).run();
    try {
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' || ph === 'done');
      expect(
        db
          .prepare(`SELECT state, value, why FROM series_links_books WHERE calibre_uuid = 'y3'`)
          .get(),
      ).toEqual({ state: 'none', value: null, why: 'Another book holds its ISBN' });
    } finally {
      BOOKS.pop();
    }
  });

  it('adds nothing from a listing that names another BOOK☆WALKER id than the book holds', async () => {
    // japanese-library 9588, 2026-12-20: the book holds the 単行本版's id, its listing is the 文庫's.
    BOOKS.push({
      uuid: 'y7',
      id: 7,
      sid: 2,
      title: 'Y物語3',
      index: 3,
      ids: { bookmeter: 'm7', bookwalker: `${'2'.repeat(8)}-2222-2222-2222-${'2'.repeat(12)}` },
      standin: false,
    });
    main.prepare('INSERT INTO books VALUES (?, ?, NULL)').run('b7', 2);
    main.prepare(`INSERT INTO book_sources VALUES ('b7', 'calibre', ?, 'y7', 7, NULL)`).run(LIB);
    main.prepare(`INSERT INTO book_identifiers VALUES ('b7', 'bookmeter', 'm7')`).run();
    try {
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' || ph === 'done');
      expect(
        db
          .prepare(`SELECT state, value, why FROM series_links_books WHERE calibre_uuid = 'y7'`)
          .get(),
      ).toEqual({
        state: 'none',
        value: null,
        why: 'Its 読書メーター listing names another BOOK☆WALKER id than the book holds',
      });
    } finally {
      BOOKS.pop();
    }
  });

  it('never adds an ISBN whose openBD record is another volume of the series', async () => {
    // X 2's listing names 9784000000024; openBD says that ISBN is X物語 3.
    OPENBD['9784000000024'] = 'X物語. 3';
    try {
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' || ph === 'done');
      expect(
        db
          .prepare(
            `SELECT state, value, why FROM series_links_books WHERE calibre_uuid = 'x2' AND part = 'isbn'`,
          )
          .get(),
      ).toEqual({
        state: 'found',
        // The other kinds of its own listing stay; only the ISBN is left out.
        value: JSON.stringify({ honto: '222' }),
        why: "Its listing's ISBN is volume 3 (openBD)",
      });
      // Asked once; the record is kept for every pass.
      expect(db.prepare(`SELECT isbn, found, title FROM openbd_records`).all()).toEqual([
        { isbn: '9784000000024', found: 1, title: 'X物語. 3' },
      ]);
    } finally {
      OPENBD['9784000000024'] = 'X物語. 2';
    }
  });

  it('Natively from the series page a series-mate names; two disagreeing sources give neither', async () => {
    // X 1 has a Natively id whose stored page names the series abcdef0123.
    BOOKS[0].ids.natively = 'aaaa000001';
    main.prepare(`INSERT INTO book_identifiers VALUES ('b1', 'natively', 'aaaa000001')`).run();
    try {
      q.enqueue(
        { site: 'natively', key: 'aaaa000001', url: 'https://learnnatively.com/book/aaaa000001/' },
        null,
        clock,
      );
      fetchAll();
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      expect(p.state().progress.select.natively).toBe(2);
      expect(
        db
          .prepare(
            `SELECT calibre_uuid, state, value, why FROM series_links_books WHERE part = 'natively' ORDER BY calibre_uuid`,
          )
          .all(),
      ).toEqual([
        // X 2 holds no ISBN or Amazon id: its volume's page proves nothing, the link is listed.
        {
          calibre_uuid: 'x2',
          state: 'none',
          value: 'aaaa000002',
          why: 'Its Natively page names no ISBN or Amazon id the book holds',
        },
        // X 3: its volume's own page names the Amazon id X 3 holds.
        { calibre_uuid: 'x3', state: 'found', value: 'aaaa000003', why: null },
      ]);
      // Each picked volume's own page was asked once.
      expect(
        (
          db
            .prepare(
              `SELECT key FROM fetch_requests WHERE site = 'natively' AND key IN ('aaaa000002', 'aaaa000003') AND state = 'done' ORDER BY key`,
            )
            .all() as { key: string }[]
        ).map((r) => r.key),
      ).toEqual(['aaaa000002', 'aaaa000003']);
      const props = Object.fromEntries(
        (
          db
            .prepare(
              `SELECT calibre_uuid, new_json FROM proposed_changes WHERE analysis_id = 'series-links:1'`,
            )
            .all() as { calibre_uuid: string; new_json: string }[]
        ).map((r) => [r.calibre_uuid, JSON.parse(r.new_json)]),
      );
      // X 2: the series page says aaaa000002 (not proven), its new Amazon id says nat2: neither
      // is added.
      expect(props.x2.natively).toBeUndefined();
      expect(props.x2.amazon_jp).toBe(A(2));
      // X 3: the series page's volume 3.
      expect(props.x3.natively).toBe('aaaa000003');
    } finally {
      delete BOOKS[0].ids.natively;
    }
  });

  it('a volume whose own Natively page never answers is not added', async () => {
    BOOKS[0].ids.natively = 'aaaa000001';
    main.prepare(`INSERT INTO book_identifiers VALUES ('b1', 'natively', 'aaaa000001')`).run();
    NAT_PAGE_GONE.add('aaaa000003');
    try {
      q.enqueue(
        { site: 'natively', key: 'aaaa000001', url: 'https://learnnatively.com/book/aaaa000001/' },
        null,
        clock,
      );
      fetchAll();
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
      expect(
        db
          .prepare(
            `SELECT state, value, why FROM series_links_books WHERE part = 'natively' AND calibre_uuid = 'x3'`,
          )
          .get(),
      ).toEqual({ state: 'none', value: 'aaaa000003', why: 'The site never answered' });
      const x3 = db
        .prepare(
          `SELECT new_json FROM proposed_changes WHERE analysis_id = 'series-links:1' AND calibre_uuid = 'x3'`,
        )
        .get() as { new_json: string } | undefined;
      expect(x3 ? JSON.parse(x3.new_json).natively : undefined).toBeUndefined();
    } finally {
      NAT_PAGE_GONE.delete('aaaa000003');
      delete BOOKS[0].ids.natively;
    }
  });

  it('never takes a Natively entry of the other kind of edition (a novel and the manga’s series page)', async () => {
    // X 1-3 are light novels (counted); X 1's Natively id is the manga's, whose stored page names
    // the manga's series: its entries are Manga, crediting someone the novels don't (第七王子).
    BOOKS[0].ids.natively = 'aaaa000001';
    main.prepare(`INSERT INTO book_identifiers VALUES ('b1', 'natively', 'aaaa000001')`).run();
    for (const u of ['x1', 'x2', 'x3']) TAGS[u] = ['ライトノベル'];
    main.prepare(`UPDATE books SET char_count = 90000 WHERE id IN ('b1', 'b2', 'b3')`).run();
    natSeriesPage = NAT_MANGA_SERIES_PAGE;
    try {
      q.enqueue(
        { site: 'natively', key: 'aaaa000001', url: 'https://learnnatively.com/book/aaaa000001/' },
        null,
        clock,
      );
      fetchAll();
      const p = makePass();
      p.setMode('analyse');
      await run(p, (ph) => ph === 'spot' || ph === 'done');
      expect(
        db
          .prepare(
            `SELECT calibre_uuid, state, why FROM series_links_books WHERE part = 'natively' ORDER BY calibre_uuid`,
          )
          .all(),
      ).toEqual([
        {
          calibre_uuid: 'x2',
          state: 'none',
          why: 'The Natively series lists only the other kind of edition',
        },
        {
          calibre_uuid: 'x3',
          state: 'none',
          why: 'The Natively series lists only the other kind of edition',
        },
      ]);
      expect(
        db
          .prepare(`SELECT natively_id, type, source FROM natively_kinds ORDER BY natively_id`)
          .all(),
      ).toEqual([
        { natively_id: 'aaaa000001', type: 'Manga', source: 'series' },
        { natively_id: 'aaaa000002', type: 'Manga', source: 'series' },
        { natively_id: 'aaaa000003', type: 'Manga', source: 'series' },
      ]);
    } finally {
      delete BOOKS[0].ids.natively;
      for (const u of ['x1', 'x2', 'x3']) delete TAGS[u];
      natSeriesPage = NAT_SERIES_PAGE;
    }
  });
});
