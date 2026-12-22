/**
 * Store ids on several books (shared-store-ids.md): the rules, the record readers, the fetch
 * sites, and the pass end to end on a cleanup.db and a stand-in for the reader's index.
 */
import Database from 'better-sqlite3';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { stage3PairAnswer, type Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import {
  lookupRequest,
  parseBookmeterBook,
  parseGoogleBooksPage,
  parseNdlSearch,
} from '../src/cleanup/shared-ids/records';
import {
  bookKey,
  decideByKind,
  decideGroup,
  isPart,
  matchKeys,
  otherVolume,
  recordKeys,
  sameAsRecord,
  sameBook,
  type SidBook,
} from '../src/cleanup/shared-ids/rules';
import {
  SID_RULES_VERSION,
  SharedIdsPass,
  idsWithout,
  sidSpotShares,
} from '../src/cleanup/shared-ids/pass';
import { allowedUrl } from '../../cleanup-fetch/src/hosts';
import { makeTempDir } from './helpers/spawn-server';

const none = () => null;
const book = (over: Partial<SidBook> & { uuid: string }): SidBook => ({
  calibreId: 1,
  titles: [over.uuid],
  series: null,
  index: null,
  evidence: {},
  printedIsbns: [],
  ...over,
});

describe('shared ids: which books are one book', () => {
  it('reads editions, marks and volume forms as one title', () => {
    expect(bookKey('スパイ教室04 特装版 《夢語》のティア')).toBe(
      bookKey('スパイ教室04 《夢語》のティア'),
    );
    expect(bookKey('ミニスカ宇宙海賊 08')).toBe(bookKey('ミニスカ宇宙海賊8'));
    expect(bookKey('中央諸国編Ⅰ')).toBe(bookKey('中央諸国編1'));
  });

  it('compares two titles with their readings: 「斬（ざん）」 and its copy are one book', () => {
    const a = book({ uuid: 'a', titles: ['斬（ざん）'] });
    const b = book({ uuid: 'b', titles: ['斬（ざん）'] });
    expect(sameBook(a, b, none)).toBe(true);
    // A record without the reading still matches the book with it, and the other way.
    const w = book({ uuid: 'w', titles: ['ワールドエンドの探索指南3'] });
    expect(sameAsRecord(matchKeys(w), recordKeys(['ワールドエンドの探索指南(あるきかた) 3']))).toBe(
      true,
    );
    expect(bookKey('ゲーム世界転生〈ダン活〉 Lv.04')).toBe(bookKey('ゲーム世界転生〈ダン活〉04'));
  });

  it('one series and one number is one book; two numbers are two', () => {
    const a = book({ uuid: 'a', titles: ['生徒会の六花'], series: '生徒会の一存', index: 6 });
    const b = book({
      uuid: 'b',
      titles: ['生徒会の六花 碧陽学園生徒会議事録6'],
      series: '生徒会の一存',
      index: 6,
    });
    const c = book({ uuid: 'c', titles: ['生徒会の六花'], series: '生徒会の一存', index: 7 });
    expect(sameBook(a, b, () => 'different')).toBe(true);
    expect(sameBook(a, c, none)).toBe(false);
  });

  it("reads stage 3's answers; its never-the-same from a title word alone says nothing", () => {
    expect(stage3PairAnswer({ class: 'duplicate', rule: 'both_ways' })).toBe('same');
    expect(stage3PairAnswer({ class: 'keep_both', rule: 'spread_keep_both' })).toBe('same');
    expect(stage3PairAnswer({ class: 'different', rule: 'different' })).toBe('different');
    expect(stage3PairAnswer({ class: 'never', rule: 'omnibus' })).toBe('different');
    // ふつつかな悪女ではございますが 2 and its copy: one title names its short story (2026-11-29).
    expect(stage3PairAnswer({ class: 'never', rule: 'bonus' })).toBeNull();
    expect(stage3PairAnswer({ class: 'never', rule: 'sample' })).toBeNull();
    const t = 'ふつつかな悪女ではございますが: 2 雛宮蝶鼠とりかえ伝';
    const a = book({ uuid: 'a', titles: [t], series: 'ふつつかな悪女ではございますが', index: 2 });
    const b = book({ uuid: 'b', titles: [t] });
    expect(sameBook(a, b, () => stage3PairAnswer({ class: 'never', rule: 'bonus' }))).toBe(true);
  });

  it('an omnibus is never one of its volumes', () => {
    const a = book({ uuid: 'a', titles: ['ゴエティア・ショック 上・下 合冊版'] });
    const b = book({
      uuid: 'b',
      titles: ['ゴエティア・ショック 上・下 合冊版'.replace(' 合冊版', '')],
    });
    expect(sameBook(a, b, () => 'same')).toBe(false);
  });
});

describe('shared ids: a record and the books', () => {
  it('matches a record by title, by series and number, and by a title that goes on', () => {
    const v22 = book({
      uuid: 'v22',
      titles: ['魔法科高校の劣等生(22) 動乱の序章編〈下〉'],
      series: '魔法科高校の劣等生',
      index: 22,
    });
    const rec = recordKeys(['魔法科高校の劣等生 22']);
    expect(sameAsRecord(matchKeys(v22), rec)).toBe(true);
    const v7 = book({ uuid: 'v7', titles: ['魔法使いで引きこもり？7 ～モフモフと守る小さな命～'] });
    expect(sameAsRecord(matchKeys(v7), recordKeys(['魔法使いで引きこもり? 7']))).toBe(true);
    // 7 never starts 70.
    const v70 = book({ uuid: 'v70', titles: ['魔法使いで引きこもり？70'] });
    expect(sameAsRecord(matchKeys(v70), recordKeys(['魔法使いで引きこもり? 7']))).toBe(false);
    // A record without a volume never starts every volume.
    const v2 = book({ uuid: 'v2', titles: ['特級ギルドへようこそ！2〜看板娘〜'] });
    expect(sameAsRecord(matchKeys(v2), recordKeys(['特級ギルドへようこそ!']))).toBe(false);
  });

  it('reads a volume Google prints twice once: 「… 10 10」 is volume 10, never 1010', () => {
    const vol = (n: number) =>
      book({
        uuid: `v${n}`,
        titles: [`ラーメン大好き小泉さん【秋田書店版】 ${n}`],
        series: 'ラーメン大好き小泉さん',
        index: n,
      });
    const rec = ['ラーメン大好き小泉さん 10 10'];
    expect(sameAsRecord(matchKeys(vol(10)), recordKeys(rec))).toBe(true);
    expect(sameAsRecord(matchKeys(vol(2)), recordKeys(rec))).toBe(false);
    expect(otherVolume(matchKeys(vol(2)), recordKeys(rec))).toBe(true);
    // Volume 10 keeps its own Google id; volumes 2 and 7 lose it.
    expect(
      decideGroup('google', 'iErp0AEACAAJ', [vol(10), vol(7), vol(2)], none, rec, null, false),
    ).toMatchObject({ kind: 'settled', how: 'record', keep: ['v10'], lose: ['v7', 'v2'] });
    // None of the holders is volume 12: all lose it, as before.
    expect(
      decideGroup(
        'google',
        '2T7p0AEACAAJ',
        [vol(3), vol(6), vol(9)],
        none,
        ['ラーメン大好き小泉さん 12 12'],
        null,
        false,
      ),
    ).toMatchObject({ kind: 'settled', how: 'elsewhere', keep: [] });
    // 「… 1 1」 is read as volume 1 and, as before, as written: a volume 11 that matched it still
    // does, and with both holding the id nothing is settled (listed).
    const rec1 = ['ラーメン大好き小泉さん 1 1'];
    expect(sameAsRecord(matchKeys(vol(1)), recordKeys(rec1))).toBe(true);
    expect(sameAsRecord(matchKeys(vol(11)), recordKeys(rec1))).toBe(true);
    expect(decideGroup('google', 'G', [vol(1), vol(11)], none, rec1, null, false)).toMatchObject({
      kind: 'review',
    });
    // A number the title itself ends with is no doubled volume.
    expect(recordKeys(['No.6 6'])).toEqual(new Set([bookKey('No.6 6')]));
    expect(recordKeys(['魔法科高校の劣等生 22'])).toEqual(
      new Set([bookKey('魔法科高校の劣等生 22')]),
    );
  });

  it('tells another volume of the same title', () => {
    const rec = recordKeys(['落第騎士の英雄譚(キャバルリィ)19 画集&タペストリー付き特装版 19']);
    const v4 = book({ uuid: 'v4', titles: ['落第騎士の英雄譚＜キャバルリィ＞4【電子特装版】'] });
    expect(otherVolume(matchKeys(v4), rec)).toBe(true);
    const v1 = book({
      uuid: 'v1',
      titles: ['探偵はもう、死んでいる。'],
      series: '探偵はもう、死んでいる。',
      index: 1,
    });
    expect(otherVolume(matchKeys(v1), recordKeys(['探偵はもう、死んでいる。3']))).toBe(true);
    // 1 and 19 share a first digit: still two volumes.
    const v1b = book({ uuid: 'v1b', titles: ['X物語1'] });
    expect(otherVolume(matchKeys(v1b), recordKeys(['X物語19']))).toBe(true);
    expect(otherVolume(matchKeys(v1b), recordKeys(['Y物語19']))).toBe(false);
  });

  const vols = (n: number[]) =>
    n.map((i) =>
      book({
        uuid: `v${i}`,
        calibreId: i,
        titles: [`探偵はもう、死んでいる。${i === 1 ? '' : i}`],
        series: '探偵はもう、死んでいる。',
        index: i,
      }),
    );

  it('the book a record is keeps the value; the others lose it', () => {
    const d = decideGroup('isbn', '9784000000001', vols([1, 3]), none, [
      '探偵はもう、死んでいる。 3',
    ]);
    expect(d).toMatchObject({ kind: 'settled', how: 'record', keep: ['v3'], lose: ['v1'] });
  });

  it('a record of a volume none of them is: every holder loses it', () => {
    const d = decideGroup(
      'google',
      'G',
      vols([1, 2, 4]),
      none,
      ['探偵はもう、死んでいる。3'],
      null,
      false,
    );
    expect(d).toMatchObject({ kind: 'settled', how: 'elsewhere', keep: [] });
    expect((d as { lose: string[] }).lose.sort()).toEqual(['v1', 'v2', 'v4']);
  });

  it("Google's title without a volume is never proof among volumes of one title", () => {
    const g = [
      book({
        uuid: 'a',
        titles: ['特級ギルドへようこそ！〜看板娘の愛されエルフ〜'],
        series: '特級ギルドへようこそ!',
        index: 1,
      }),
      book({
        uuid: 'b',
        titles: ['特級ギルドへようこそ！2〜看板娘の愛されエルフ〜'],
        series: '特級ギルドへようこそ!',
        index: 2,
      }),
    ];
    const rec = [
      '特級ギルドへようこそ!: 看板娘の愛されエルフ',
      '特級ギルドへようこそ! 看板娘の愛されエルフ',
    ];
    expect(decideGroup('google', 'G', g, none, rec, null, false)).toMatchObject({
      kind: 'review',
      why: 'Its record names no volume',
    });
    // NDL's printed title without a volume is the book printed without one.
    expect(decideGroup('isbn', '9784000000002', g, none, rec, null, true)).toMatchObject({
      kind: 'settled',
      keep: ['a'],
    });
  });

  it("上/中/下 inside a word is no volume: Google's page of vol 2 without its number (2026-11-29)", () => {
    const sub = '～人類初の魔王候補、眷属少女と王座を目指して成り上がる～';
    const g = [
      book({
        uuid: 'v1',
        titles: [`魔王学園の反逆者 ${sub}`],
        series: '魔王学園の反逆者',
        index: 1,
      }),
      book({
        uuid: 'v2',
        titles: [`魔王学園の反逆者2 ${sub}【電子特別版】`],
        series: '魔王学園の反逆者',
        index: 2,
      }),
    ];
    const rec = [
      '魔王学園の反逆者',
      '魔王学園の反逆者: 人類初の魔王候補、眷属少女と王座を目指して成り上がる',
      '魔王学園の反逆者 人類初の魔王候補、眷属少女と王座を目指して成り上がる',
    ];
    expect(decideGroup('google', 'seI6zQEACAAJ', g, none, rec, null, false)).toMatchObject({
      kind: 'review',
      why: 'Its record names no volume',
    });
    // 下巻 closing the title is a volume.
    const t = [
      book({
        uuid: 'm',
        titles: ['『三国志』東夷伝 解釈論文集 中巻'],
        series: '『三国志』東夷伝',
        index: 2,
      }),
      book({
        uuid: 'l',
        titles: ['『三国志』東夷伝 解釈論文集 下巻'],
        series: '『三国志』東夷伝',
        index: 3,
      }),
    ];
    expect(
      decideGroup('google', 'QF', t, none, ['『三国志』東夷伝: 解釈論文集. 下巻'], null, false),
    ).toMatchObject({ kind: 'settled', keep: ['l'] });
  });

  it('rules 2: a title stored as character codes is the title it spells', () => {
    // manga-library 203 あの頃の青い星1 and its twin 1851 (the proof run of 2026-12-13: the record
    // 「あの頃の青い星1」 took the Amazon id off the twin).
    const plain = book({
      uuid: 'p',
      titles: ['あの頃の青い星1'],
      series: 'あの頃の青い星',
      index: 1,
    });
    const coded = book({
      uuid: 'c',
      titles: ['&#12354;&#12398;&#38915;&#12398;&#38738;&#12356;&#26143;1'],
    });
    expect(bookKey(coded.titles[0])).toBe(bookKey(plain.titles[0]));
    expect(bookKey('&#x30B7;&#x30E5;&#x30E1;&#x30FC;&#x30EB;')).toBe(bookKey('シュメール'));
    expect(
      decideGroup('amazon_jp', 'B07R1TZVZK', [plain, coded], none, ['あの頃の青い星1']),
    ).toEqual({
      kind: 'same',
    });
  });

  it('rules 2: a shorter copy under the same title, series and number never loses the id: listed', () => {
    // japanese-library 22181 and 67029, 狼と香辛料XXI Spring LogIV, 113,705 and 72,025 characters.
    const full = book({
      uuid: 'f',
      titles: ['狼と香辛料XXI Spring LogIV'],
      series: '狼と香辛料',
      index: 21,
      chars: 113705,
      evidence: { bookwalker: ['bw21'] },
    });
    const short = book({ ...full, uuid: 's', chars: 72025, evidence: {} });
    expect(decideGroup('bookwalker', 'bw21', [full, short], none)).toMatchObject({
      kind: 'review',
      why: 'Two copies under one title and number, far apart in length, hold it',
    });
    // Another title on that number (another edition's split) is decided as before.
    const other = book({ ...short, uuid: 'o', titles: ['狼と香辛料 Spring Log 合本'] });
    expect(decideGroup('bookwalker', 'bw21', [full, other], none).kind).not.toBe('same');
  });

  it("a book's own evidence settles it before any record; two owners are review", () => {
    const a = book({ uuid: 'a', titles: ['A'], evidence: { bookwalker: ['bw1'] } });
    const b = book({ uuid: 'b', titles: ['B'] });
    expect(decideGroup('bookwalker', 'bw1', [a, b], none)).toMatchObject({
      kind: 'settled',
      how: 'evidence',
      keep: ['a'],
      lose: ['b'],
    });
    const c = book({ uuid: 'c', titles: ['C'], evidence: { bookwalker: ['bw1'] } });
    expect(decideGroup('bookwalker', 'bw1', [a, c], none).kind).toBe('review');
    expect(decideGroup('honto', 'h1', [b, c], none)).toMatchObject({ kind: 'review' });
    expect(decideGroup('isbn', '9784000000003', [b, c], none)).toEqual({ kind: 'lookup' });
    // A printed ISBN is the book's own (10 and 13 digits alike).
    const p = book({ uuid: 'p', titles: ['P'], printedIsbns: ['9784040744759'] });
    expect(decideGroup('isbn', '4040744757', [p, b], none)).toMatchObject({ keep: ['p'] });
  });

  it('a record of several volumes never takes the value off every holder', () => {
    expect(
      decideGroup('isbn', '9784000000004', vols([1, 2]), none, [
        '探偵はもう、死んでいる。 3-5巻セット',
      ]).kind,
    ).toBe('review');
  });
});

describe('shared ids: the records', () => {
  it('reads NDL Search: the title with its volume, the subtitle forms', () => {
    const rss = (items: string, total = 1) =>
      `<rss version="2.0"><channel><openSearch:totalResults>${total}</openSearch:totalResults>${items}</channel></rss>`;
    expect(
      parseNdlSearch(
        rss(
          '<item><title>ソード・オラトリア : ダンジョンに出会いを求めるのは間違っているだろうか外伝</title><dcndl:volume>13</dcndl:volume></item>',
        ),
      ),
    ).toEqual([
      'ソード・オラトリア : ダンジョンに出会いを求めるのは間違っているだろうか外伝 13',
      'ソード・オラトリア 13',
      'ダンジョンに出会いを求めるのは間違っているだろうか外伝 13',
      'ソード・オラトリア 13 ダンジョンに出会いを求めるのは間違っているだろうか外伝',
    ]);
    expect(parseNdlSearch(rss('<item><title>わたしを変えた夏</title></item>'))).toEqual([
      'わたしを変えた夏',
    ]);
    expect(parseNdlSearch(rss('', 0))).toEqual([]);
    expect(parseNdlSearch('<html>maintenance</html>')).toBeNull();
  });

  it("reads Google Books' page: og:title and the title with its subtitle", () => {
    const page =
      '<html><head><title>特級ギルドへようこそ!: 看板娘の愛されエルフ - 阿井りいあ - Google ブックス</title>' +
      '<meta property="og:title" content="特級ギルドへようこそ!"></head></html>';
    expect(parseGoogleBooksPage(page)).toEqual([
      '特級ギルドへようこそ!',
      '特級ギルドへようこそ!: 看板娘の愛されエルフ',
      '特級ギルドへようこそ! 看板娘の愛されエルフ',
    ]);
    expect(parseGoogleBooksPage('<html></html>')).toBeNull();
  });

  it('looks each key up at its own site, allowed by the fetcher', () => {
    const n = lookupRequest('isbn', '4040744757', -3)!;
    expect(n).toMatchObject({ site: 'ndlsearch', key: 'isbn:9784040744759' });
    const g = lookupRequest('google', 'SPqXzQEACAAJ', -3)!;
    expect(g.url).toBe('https://books.google.co.jp/books?id=SPqXzQEACAAJ&hl=ja');
    const a = lookupRequest('amazon_jp', 'B0ABCDEFGH', -3)!;
    expect(a).toMatchObject({ site: 'amazon-dp', key: 'B0ABCDEFGH' });
    for (const r of [n, g, a]) expect(allowedUrl(r.url)).not.toBeNull();
    expect(allowedUrl('https://books.google.co.jp/elsewhere')).toBeNull();
    expect(lookupRequest('honto', 'x', -3)).toBeNull();
  });
});

describe('shared ids: 合本s, parts and bonus shorts (2026-12-04)', () => {
  const vol = book({ uuid: 'v', titles: ['引きこもり令嬢は話のわかる聖獣番1'], chars: 120_000 });
  const omni = book({
    uuid: 'o',
    titles: ['【合本版】引きこもり令嬢は話のわかる聖獣番 全3巻'],
    chars: 360_000,
  });

  it('reads 分冊版 and 単話 titles as parts', () => {
    expect(isPart('デッキひとつで異世界探訪1 分冊版 第3話')).toBe(true);
    expect(isPart('ある話【第2話】')).toBe(true);
    expect(isPart('デッキひとつで異世界探訪1')).toBe(false);
  });

  it("a 合本 never keeps volume 1's id: the id's own record decides", () => {
    expect(decideGroup('bookmeter', '1', [vol, omni], none)).toEqual({ kind: 'lookup' });
    const d = decideGroup('bookmeter', '1', [vol, omni], none, [
      '引きこもり令嬢は話のわかる聖獣番1',
    ]);
    expect(d).toMatchObject({ kind: 'settled', keep: ['v'], lose: ['o'], how: 'record' });
  });

  it("a 合本's own page stays with the 合本", () => {
    const d = decideGroup('amazon_jp', 'B0BWJYR815', [vol, omni], none, [
      '【合本版】引きこもり令嬢は話のわかる聖獣番 全3巻',
    ]);
    expect(d).toMatchObject({ kind: 'settled', keep: ['o'], lose: ['v'] });
  });

  it("a part never keeps the volume's ISBN", () => {
    const part = book({
      uuid: 'p',
      titles: ['デッキひとつで異世界探訪1 分冊版 第1話'],
      chars: 30_000,
    });
    const whole = book({ uuid: 'w', titles: ['デッキひとつで異世界探訪1'], chars: 120_000 });
    const d = decideGroup('isbn', '9784000000000', [whole, part], none, [
      'デッキひとつで異世界探訪 1',
    ]);
    expect(d).toMatchObject({ kind: 'settled', keep: ['w'], lose: ['p'] });
  });

  it("reads 読書メーター's 「N巻」 as volume N", () => {
    const v4 = book({
      uuid: 'v4',
      titles: ['俺は星間国家の悪徳領主！④'],
      index: 4,
      series: '俺は星間国家の悪徳領主!',
      chars: 141_215,
    });
    const ss = book({
      uuid: 'ss',
      titles: ['安士の逃亡生活'],
      index: 4.1,
      series: '俺は星間国家の悪徳領主!',
      chars: 2_624,
    });
    expect(sameAsRecord(matchKeys(v4), recordKeys(['俺は星間国家の悪徳領主! 4巻']))).toBe(true);
    expect(decideByKind('bookmeter', [[v4], [ss]], ['俺は星間国家の悪徳領主! 4巻'])).toMatchObject({
      keep: ['v4'],
      lose: ['ss'],
    });
    expect(decideByKind('bookmeter', [[v4], [ss]], ['俺は星間国家の悪徳領主! 5巻'])).toBeNull();
  });

  it('a record of another volume, or Google without a volume, never settles the keeper', () => {
    // Google's 引きこもり令嬢 4 on volume 1 and the 合本 1-2: left to the rules below.
    expect(
      decideByKind('google', [[vol], [omni]], ['引きこもり令嬢は話のわかる聖獣番 4'], false),
    ).toBeNull();
    const v2 = book({
      uuid: 'v2',
      titles: ['あの頃イイ感じだった女子たちと同じクラスになりました2'],
      chars: 119_000,
    });
    const ss = book({
      uuid: 'ss',
      titles: [
        'あの頃イイ感じだった女子たちと同じクラスになりました2 BOOK☆WALKER限定書き下ろしショートストーリー',
      ],
      chars: 1_476,
    });
    expect(
      decideByKind(
        'google',
        [[v2], [ss]],
        ['あの頃イイ感じだった女子たちと同じクラスになりました'],
        false,
      ),
    ).toBeNull();
    expect(
      decideByKind(
        'google',
        [[v2], [ss]],
        ['あの頃イイ感じだった女子たちと同じクラスになりました 2'],
        false,
      ),
    ).toMatchObject({ keep: ['v2'], lose: ['ss'] });
  });

  it("a key whose record can't be read leaves a 合本 pair as it was", () => {
    expect(decideByKind('honto', [[vol], [omni]], null)).toBeNull();
  });

  it("a bonus short never keeps the volume's id; a record naming the short leaves it alone", () => {
    const v = book({ uuid: 'v', titles: ['悪徳領主4'], chars: 140_000 });
    const ss = book({ uuid: 's', titles: ['悪徳領主4 特典SS'], chars: 2_000 });
    expect(decideByKind('natively', [[v], [ss]], null)).toMatchObject({
      kind: 'settled',
      keep: ['v'],
      lose: ['s'],
      how: 'evidence',
    });
    expect(decideByKind('bookmeter', [[v], [ss]], ['悪徳領主4'])).toMatchObject({ keep: ['v'] });
    expect(decideByKind('bookmeter', [[v], [ss]], ['悪徳領主4 特典ショートストーリー'])).toBeNull();
    // Two long books are no bonus pair.
    const v2 = book({ uuid: 'w', titles: ['悪徳領主4'], chars: 100_000 });
    expect(decideByKind('natively', [[v], [v2]], null)).toBeNull();
  });

  it("reads 読書メーター's and BOOK☆WALKER's pages", () => {
    expect(
      parseBookmeterBook(
        '<title>『化物語(上) (講談社BOX)』｜感想・レビュー - 読書メーター</title>',
      ),
    ).toEqual(['化物語(上) (講談社BOX)']);
    expect(parseBookmeterBook('<html></html>')).toBeNull();
    const b = lookupRequest('bookmeter', '580220', -3)!;
    expect(b).toMatchObject({ site: 'bookmeter', key: 'book:580220' });
    const w = lookupRequest('bookwalker', '1234abcd-1234-1234-1234-1234567890ab', -3)!;
    expect(w.site).toBe('bookwalker');
    for (const r of [b, w]) expect(allowedUrl(r.url)).not.toBeNull();
    expect(lookupRequest('bookmeter', 'x/../y', -3)).toBeNull();
  });
});

describe('shared ids: small parts', () => {
  it('takes off only a key still holding the value', () => {
    expect(idsWithout({ isbn: '1', google: 'g', x: 'y' }, { isbn: '1', google: 'other' })).toEqual({
      ids: { google: 'g', x: 'y' },
      removed: { isbn: '1' },
    });
  });

  it('draws the spot check across the slots, each at least once', () => {
    const s = sidSpotShares(
      { 'isbn:record': 300, 'google:elsewhere': 60, 'store:evidence': 2 },
      50,
    );
    expect(Object.values(s).reduce((a, b) => a + b, 0)).toBe(50);
    expect(s['store:evidence']).toBeGreaterThanOrEqual(1);
    expect(sidSpotShares({ a: 3, b: 0 }, 50)).toEqual({ a: 3, b: 0 });
  });
});

// ------------------------------------------------------------------ the pass

const LIB = 'L';
const answer = (s: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(s)),
  encoding: 'br' as const,
});

describe('shared ids: the pass', () => {
  let dir: string;
  let db: Database.Database;
  let main: Database.Database;
  let q: FetchQueue;
  let clock = 1_000_000;
  const tick = () => (clock += 60_000);
  const planned: string[] = [];

  // Books: X 1, X 2, X 3 of one series, X 3's copy (same number), and Y.
  const BOOKS: (SidBook & { ids: Record<string, string> })[] = [
    {
      ...book({ uuid: 'x1', calibreId: 1, titles: ['X物語'], series: 'X物語', index: 1 }),
      ids: { isbn: '9784000000017', google: 'GGGG11AAAA', bookwalker: 'BW' },
    },
    {
      ...book({
        uuid: 'x2',
        calibreId: 2,
        titles: ['X物語2'],
        series: 'X物語',
        index: 2,
        evidence: { bookwalker: ['BW'] },
      }),
      ids: { isbn: '9784000000017', google: 'GGGG11AAAA', bookwalker: 'BW' },
    },
    {
      ...book({ uuid: 'x3', calibreId: 3, titles: ['X物語3'], series: 'X物語', index: 3 }),
      ids: { google: 'GGGG11AAAA', isbn: '9784000000024' },
    },
    {
      ...book({ uuid: 'x3c', calibreId: 4, titles: ['X物語3 特装版'], series: 'X物語', index: 3 }),
      ids: { isbn: '9784000000024' },
    },
    {
      ...book({ uuid: 'y', calibreId: 5, titles: ['Y'] }),
      ids: { honto: 'H', isbn: '9784000000031' },
    },
    {
      ...book({ uuid: 'z', calibreId: 6, titles: ['Z'] }),
      ids: { honto: 'H', isbn: '9784000000031' },
    },
  ];

  // Stage 3's answers as the pass reads them (a test may change them between two phases).
  let pairs: (a: string, b: string) => 'same' | 'different' | null = none;
  const analysis = {
    loadSnapshot: () => ({}),
    prepareSharedIds: async () => undefined,
    forgetTextPairs: () => undefined,
    textPair: () => pairs,
    sidBook: (_l: string, u: string) => BOOKS.find((b) => b.uuid === u) ?? null,
    sidElsewhere: () => () => [],
    snapshotBook: (_l: string, u: string) => {
      const b = BOOKS.find((x) => x.uuid === u);
      return b
        ? { uuid: b.uuid, calibreId: b.calibreId, title: b.titles[0], identifiers: b.ids }
        : null;
    },
    calibreExtras: (_l: string, id: number) => {
      const b = BOOKS.find((x) => x.calibreId === id);
      return b?.series ? { series: b.series, seriesIndex: b.index } : null;
    },
  } as unknown as Stage4Analysis;

  beforeEach(() => {
    dir = makeTempDir('shared-ids-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    main = new Database(':memory:');
    main.exec(`
      CREATE TABLE book_sources (book_id INTEGER, kind TEXT, library_id TEXT, calibre_uuid TEXT, missing_at INTEGER);
      CREATE TABLE book_identifiers (book_id INTEGER, type TEXT, value TEXT);
      CREATE INDEX book_identifiers_type_value ON book_identifiers (type, value);
      CREATE INDEX book_sources_book ON book_sources (book_id);
      CREATE UNIQUE INDEX book_sources_calibre ON book_sources (library_id, calibre_uuid);
    `);
    BOOKS.forEach((b, i) => {
      main
        .prepare(`INSERT INTO book_sources VALUES (?, 'calibre', ?, ?, NULL)`)
        .run(i + 1, LIB, b.uuid);
      for (const [k, v] of Object.entries(b.ids))
        main.prepare('INSERT INTO book_identifiers VALUES (?, ?, ?)').run(i + 1, k, v);
    });
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    planned.length = 0;
    pairs = none;
  });
  afterEach(() => {
    db.close();
    main.close();
  });

  const makePass = (scoped = false) =>
    new SharedIdsPass({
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
      stage4Done: () => true,
      writeWait: () => null,
    });

  const NDL = (title: string, vol: string) =>
    `<rss version="2.0"><channel><openSearch:totalResults>1</openSearch:totalResults><item><title>${title}</title><dcndl:volume>${vol}</dcndl:volume></item></channel></rss>`;

  /** The fetcher (1.5.0): answers every claimed request by its address. */
  const fetchAll = (by: (url: string) => string) => {
    for (let i = 0; i < 50; i++) {
      const got = q.claim(tick(), 0, '1.5.0').requests;
      if (!got.length) return;
      for (const c of got) q.report(c.id, c.leaseToken, answer(by(c.url)), clock);
    }
  };

  const run = async (p: SharedIdsPass, until: (phase: string) => boolean) => {
    for (let i = 0; i < 500; i++) {
      if (until(p.state().progress.phase)) return;
      const r = await p.step();
      if (r === 'idle') return;
      if (r === 'wait')
        fetchAll((url) =>
          url.includes('isbn=9784000000017')
            ? NDL('X物語', '2')
            : '<html><title>X物語5 - a - Google ブックス</title><meta property="og:title" content="X物語5"></html>',
        );
    }
  };

  it('finds, decides, looks up, proposes, checks and writes', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    const groups = db
      .prepare('SELECT key, value, outcome, how, why FROM shared_ids_groups ORDER BY key, value')
      .all();
    expect(groups).toEqual([
      { key: 'bookwalker', value: 'BW', outcome: 'settled', how: 'evidence', why: null },
      { key: 'google', value: 'GGGG11AAAA', outcome: 'settled', how: 'elsewhere', why: null },
      {
        key: 'honto',
        value: 'H',
        outcome: 'review',
        how: null,
        why: 'No record shows whose it is',
      },
      { key: 'isbn', value: '9784000000017', outcome: 'settled', how: 'record', why: null },
      // X 3 and its copy: one book (one number).
      { key: 'isbn', value: '9784000000024', outcome: 'same', how: null, why: null },
      // Y and Z: looked up, the record never answered with a title (the stand-in's page).
      {
        key: 'isbn',
        value: '9784000000031',
        outcome: 'review',
        how: null,
        why: 'Its record could not be read',
      },
    ]);
    const props = db
      .prepare(
        `SELECT calibre_uuid, old_json, new_json FROM proposed_changes WHERE analysis_id = 'shared-ids:1' ORDER BY calibre_uuid`,
      )
      .all() as { calibre_uuid: string; old_json: string; new_json: string }[];
    expect(props.map((r) => [r.calibre_uuid, JSON.parse(r.new_json)])).toEqual([
      ['x1', {}],
      ['x2', { isbn: '9784000000017', bookwalker: 'BW' }],
      ['x3', { isbn: '9784000000024' }],
    ]);
    expect(p.status()).toMatchObject({ spot: { size: 5, open: 5 } });
    // A look that listed removals is no empty look, before its spot check or after its write.
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    for (const s of p.listSpot()) p.setVerdict(s.uuid, s.key, 'right');
    p.setMode('on');
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress.phase).toBe('done');
    expect(planned).toEqual(['shared-ids:1']);
    expect(p.emptyLook()).toBe(false);
  });

  it('a look that lists nothing stands in for the spot check: On is allowed and approves the rules', async () => {
    // Every holder's store links are the user's: the look decides them and proposes nothing.
    for (const b of BOOKS)
      db.prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, ?, 'identifiers', 'edit', 1)`,
      ).run(LIB, b.uuid);
    const open = () =>
      (db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get() as { n: number }).n;
    const p = makePass();
    p.setMode('analyse');
    // Nothing looked at yet, then a look still running: no empty look.
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    await run(p, (ph) => ph === 'decide');
    expect(p.emptyLook()).toBe(false);
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress).toMatchObject({ phase: 'done', rules: SID_RULES_VERSION });
    expect(p.state().progress.propose.proposed).toBe(0);
    expect(p.status()).toMatchObject({ emptyLook: true, spotPassed: false, spot: { size: 0 } });
    expect(p.approvedRules()).not.toBe(SID_RULES_VERSION);
    p.setMode('on');
    expect(p.state().mode).toBe('on');
    expect(p.approvedRules()).toBe(SID_RULES_VERSION);
    // The daily pass is never an empty look of its own.
    expect(makePass(true).emptyLook()).toBe(false);
    // An On card after a rules change: its next look that lists nothing approves them by itself.
    db.prepare(`UPDATE shared_ids_state SET approved_rules = '1' WHERE library_id = ?`).run(LIB);
    expect(p.approvedRules()).not.toBe(SID_RULES_VERSION);
    p.again();
    expect(p.emptyLook()).toBe(false);
    await run(p, (ph) => ph === 'done');
    expect(p.state()).toMatchObject({ mode: 'on', progress: { phase: 'done' } });
    expect(p.approvedRules()).toBe(SID_RULES_VERSION);
    // A look made under earlier rules is no empty look.
    const st = p.state().progress;
    db.prepare('UPDATE shared_ids_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify({ ...st, rules: SID_RULES_VERSION - 1 }),
      LIB,
    );
    expect(p.emptyLook()).toBe(false);
    // Nothing was proposed or written by any of it.
    expect(open()).toBe(0);
    expect(planned).toEqual([]);
  });

  it('a look whose removals all wait behind another open change is no empty look (2026-12-22)', async () => {
    for (const b of BOOKS)
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 0, ?, 'identifiers', '{}', '{}', 'test', '{}', 'auto', NULL, 'proposed', 'other:1', 1, 1)`,
      ).run(LIB, b.uuid);
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'done');
    expect(p.state().progress.propose.proposed).toBe(0);
    expect(p.state().progress.propose.held).toBeGreaterThan(0);
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    db.prepare(
      `UPDATE shared_ids_state SET mode = 'on', approved_rules = '1' WHERE library_id = ?`,
    ).run(LIB);
    p.again();
    await run(p, (ph) => ph === 'done');
    expect(p.approvedRules()).not.toBe(SID_RULES_VERSION);
  });

  it('the daily pass decides a run’s books’ ids as the whole-library run does, lists them, and writes only under approved rules (one pipeline P1)', async () => {
    const byUrl = (url: string) =>
      url.includes('isbn=9784000000017')
        ? NDL('X物語', '2')
        : '<html><title>X物語5 - a - Google ブックス</title><meta property="og:title" content="X物語5"></html>';
    const groupsOf = (key: string) =>
      db
        .prepare(
          'SELECT key, value, holders_json, outcome, how, why, keep_json FROM shared_ids_groups WHERE library_id = ? ORDER BY key, value',
        )
        .all(key) as { key: string; value: string }[];
    const removalsOf = (key: string) =>
      db
        .prepare(
          'SELECT calibre_uuid, key, value, how FROM shared_ids_removals WHERE library_id = ? ORDER BY calibre_uuid, key',
        )
        .all(key) as { calibre_uuid: string; key: string; value: string }[];
    const daily = makePass(true);
    const forRun = async (run: number, uuids: string[], write: boolean) => {
      for (let i = 0; i < 500; i++) {
        const why = await daily.forRun(run, uuids, write);
        if (why === null) return;
        if (why !== 'more') fetchAll(byUrl);
      }
      throw new Error('the daily pass never finished');
    };
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    const whole = groupsOf(LIB);
    const wholeRemovals = removalsOf(LIB);
    const wholeNew = db
      .prepare(
        `SELECT calibre_uuid, new_json FROM proposed_changes WHERE analysis_id = 'shared-ids:1' ORDER BY calibre_uuid`,
      )
      .all();
    // Run 7 brought x2 (its ISBN, Google id and BOOK☆WALKER id are on x1 too, the Google id on x3
    // as well): exactly the values x2 holds, each with every holder and the card's own decision.
    const mine = new Set(['isbn|9784000000017', 'google|GGGG11AAAA', 'bookwalker|BW']);
    expect(p.approvedRules()).toBe(null);
    // While the card's own run has a change of a book open, the daily pass holds its own.
    await forRun(6, ['x2'], false);
    expect(daily.daily()).toMatchObject({ run: 6, listed: 0, written: 0 });
    db.prepare(`DELETE FROM proposed_changes WHERE analysis_id = 'shared-ids:1'`).run();
    await forRun(7, ['x2'], false);
    expect(groupsOf(LIB + '#new')).toEqual(whole.filter((g) => mine.has(`${g.key}|${g.value}`)));
    expect(removalsOf(LIB + '#new')).toEqual(
      wholeRemovals.filter((r) => mine.has(`${r.key}|${r.value}`)),
    );
    // The books that lose a value are not only the run's own: x1 and x3 held x2's ids.
    expect(
      db
        .prepare(
          `SELECT calibre_uuid, new_json FROM proposed_changes WHERE analysis_id = 'shared-ids:new:7' ORDER BY calibre_uuid`,
        )
        .all(),
    ).toEqual(wholeNew);
    expect(groupsOf(LIB)).toEqual(whole);
    expect(p.state().progress.phase).toBe('spot');
    expect(daily.daily()).toMatchObject({ run: 7, phase: 'done', books: 1, listed: 3, written: 0 });
    expect(planned).toEqual([]);
    // The spot check passed and the card On: today's rules are approved; the card writes its own.
    for (const s of p.listSpot()) p.setVerdict(s.uuid, s.key, 'right');
    p.setMode('on');
    expect(p.approvedRules()).toBe(SID_RULES_VERSION);
    db.prepare(`UPDATE shared_ids_state SET mode = 'off' WHERE library_id = ?`).run(LIB);
    // The next run under approved rules: what was listed is decided again and written.
    await forRun(8, [], true);
    expect(planned).toEqual(['shared-ids:new:8']);
    expect(daily.daily()).toMatchObject({ run: 8, phase: 'done', listed: 0, written: 3 });
    expect(() => daily.setMode('on')).toThrow(/daily pass/);
    expect(() => daily.again()).toThrow(/daily pass/);
  });

  it('decides every value again before writing: one decided otherwise now is listed, not written', async () => {
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    for (const s of p.listSpot()) p.setVerdict(s.uuid, s.key, 'right');
    // Stage 3 measured X 1 and X 2 again after the spot check: one text (2026-11-29, the
    // Haruhi copies re-measured by a manga part D1 deploy under a finished Preview).
    pairs = (a, b) => ([a, b].sort().join() === 'x1,x2' ? 'same' : null);
    p.setMode('on');
    await run(p, (ph) => ph === 'done');
    const groups = db
      .prepare('SELECT key, value, outcome, how, why FROM shared_ids_groups ORDER BY key, value')
      .all() as { key: string; value: string; outcome: string; why: string | null }[];
    const changed = 'Its decision changed after the spot check: look again from the start';
    expect(groups.find((g) => g.key === 'bookwalker')).toMatchObject({
      outcome: 'review',
      why: changed,
    });
    expect(groups.find((g) => g.value === '9784000000017')).toMatchObject({
      outcome: 'review',
      why: changed,
    });
    // Unchanged: still every holder's loss.
    expect(groups.find((g) => g.key === 'google')).toMatchObject({
      outcome: 'settled',
      how: 'elsewhere',
    });
    const written = db
      .prepare(
        `SELECT calibre_uuid, new_json FROM proposed_changes WHERE analysis_id = 'shared-ids:1' AND state = 'applied' ORDER BY calibre_uuid`,
      )
      .all() as { calibre_uuid: string; new_json: string }[];
    expect(written.map((r) => [r.calibre_uuid, JSON.parse(r.new_json)])).toEqual([
      ['x1', { isbn: '9784000000017', bookwalker: 'BW' }],
      ['x2', { isbn: '9784000000017', bookwalker: 'BW' }],
      ['x3', { isbn: '9784000000024' }],
    ]);
    expect(p.state().progress.write.changed).toBe(2);
  });

  it('never touches a book whose store links are yours, nor one you undid', async () => {
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, source, since) VALUES (?, 'x1', 'identifiers', 'edit', 1)`,
    ).run(LIB);
    const p = makePass();
    p.setMode('analyse');
    await run(p, (ph) => ph === 'spot' && p.state().progress.spot.drawnAt !== null);
    const who = (
      db
        .prepare(`SELECT calibre_uuid FROM proposed_changes WHERE analysis_id = 'shared-ids:1'`)
        .all() as {
        calibre_uuid: string;
      }[]
    ).map((r) => r.calibre_uuid);
    expect(who).not.toContain('x1');
    expect(p.state().progress.propose.yours).toBe(1);
    // x2's change undone by the user: the next run never proposes it again.
    db.prepare(`UPDATE proposed_changes SET state = 'undone' WHERE calibre_uuid = 'x2'`).run();
    p.again();
    await run(p, (ph) => ph === 'spot' || ph === 'done');
    expect(
      db
        .prepare(
          `SELECT 1 FROM proposed_changes WHERE analysis_id = 'shared-ids:2' AND calibre_uuid = 'x2'`,
        )
        .get(),
    ).toBeUndefined();
    expect(p.state().progress.propose.undone).toBe(1);
  });

  it('puts a lookup the site kept refusing back in line, never deciding it from no record', async () => {
    const p = makePass();
    p.setMode('analyse');
    for (let i = 0; i < 100 && p.state().progress.phase !== 'lookup'; i++) await p.step();
    await p.step();
    // NDL refused every try: the queue gave the request up.
    const g = db
      .prepare(
        `SELECT request_id FROM shared_ids_groups WHERE key = 'isbn' AND value = '9784000000017'`,
      )
      .get() as { request_id: number };
    db.prepare(`UPDATE fetch_requests SET state = 'failed' WHERE id = ?`).run(g.request_id);
    await p.step();
    const after = db
      .prepare(
        `SELECT g.outcome, g.tries, r.state, r.next_at FROM shared_ids_groups g JOIN fetch_requests r ON r.id = g.request_id
         WHERE g.key = 'isbn' AND g.value = '9784000000017'`,
      )
      .get() as { outcome: string; tries: number; state: string; next_at: number };
    expect(after).toMatchObject({ outcome: 'lookup', tries: 1, state: 'queued' });
    expect(after.next_at).toBeGreaterThan(Date.now() + 9 * 60_000);
  });

  it('asks NDL Search and Google Books only of a 1.5.0 fetcher', () => {
    q.enqueue(lookupRequest('isbn', '9784000000017', -3)!, null);
    expect(q.claim(tick(), 0, '1.4.0').requests).toEqual([]);
    expect(q.claim(tick(), 0, '1.5.0').requests.map((r) => r.site)).toEqual(['ndlsearch']);
  });
});
