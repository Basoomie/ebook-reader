/**
 * Bookmeter links (bookmeter-listings.md): the pick of the listing readers log (store-links.ts:
 * the 登録 count, the most registered of the listings that are the book, the comic and
 * adaptation guards), and the one-time pass over the saved ids (stage4/bookmeter-listing.ts) on a
 * real cleanup.db and fetch queue with a stand-in stage 4: every phase, the proposals that replace
 * only the bookmeter id, never a user field or after an Undo, the spot check's gate before On, the
 * write by its own analysis id, and the polled queries' plans.
 */
import type Database from 'better-sqlite3';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLEANUP_SCHEMA_VERSION, openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import type { BookmeterFacts, Stage4Analysis } from '../src/cleanup/stage4/analysis';
import {
  adaptationListing,
  audioListing,
  listingPageAudio,
} from '../src/cleanup/stage4/bookmeter-rules';
import {
  BL_SEARCH_VERSION,
  BL_RULES_VERSION,
  BookmeterListings,
  refusedWaitMs,
  decideListing,
  dropLeadingTag,
  latinBeforeNumber,
  listingLabel,
  translatedBook,
  emptyBlProgress,
  listingAnalysisId,
  listingBar,
  markPace,
  mergeAnswers,
  pagePace,
  replaceBookmeter,
  storeListSold,
} from '../src/cleanup/stage4/bookmeter-listing';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import {
  BOOKMETER_AUTHOR_LIST_KEY,
  acceptBookmeter,
  authorWalkGoesOn,
  bookListings,
  bookmeterAuthor,
  bookmeterAuthorPage,
  judgeBookmeter,
  parseBookmeterSearch,
  walkPagesLeft,
  type BookmeterBook,
  type BookmeterHit,
} from '../src/cleanup/stage4/store-links';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'lib1';

/** A search answer as Bookmeter's list writes it (with each listing's 登録 count). */
function searchPage(
  items: { id: string; whole: string; authors: string[]; reg?: number | string }[],
): string {
  const cut = (t: string) => ([...t].length > 22 ? [...t].slice(0, 22).join('') + '…' : t);
  return (
    '<ul class="books">' +
    items
      .map(
        (b) =>
          `<li class="group__book"><div class="book__thumbnail"><div class="thumbnail__cover"><a href="/books/${b.id}"><img alt="${b.whole}" class="cover__image" src="x" /></a></div></div>` +
          `<div class="detail__title"><a href="/books/${b.id}">${cut(b.whole)}</a></div>` +
          `<ul class="detail__authors">${b.authors.map((a) => `<li><a href="/a">${a}</a></li>`).join('')}</ul>` +
          `<div class="detail__page">200</div>` +
          (b.reg !== undefined
            ? `<dl class="detail__options"><dt class="options__title">登録</dt><dd class="options__item">${b.reg}</dd></dl>`
            : '') +
          `</li>`,
      )
      .join('') +
    '</ul>'
  );
}

const answer = (s: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(s)),
  encoding: 'br' as const,
});

const LN: BookmeterBook = {
  title: '庶民サンプル 2',
  authors: ['七月隆文'],
  own: ['庶民サンプル 2'],
  chosen: { series: '庶民サンプル', ix: 2, fmt: 'light novel', calTitle: '庶民サンプル 2' },
};

const hit = (id: string, title: string, authors: string[], reg?: number | null): BookmeterHit => ({
  id,
  title,
  listTitle: title,
  authors,
  pages: 200,
  ...(reg !== undefined ? { registrations: reg } : {}),
});

describe('Bookmeter links: the pick', () => {
  it("reads each listing's 登録 count from the search list (commas too)", () => {
    const hits = parseBookmeterSearch(
      searchPage([
        { id: '1', whole: 'A', authors: ['x'], reg: '1,234' },
        { id: '2', whole: 'B', authors: ['x'] },
      ]),
    );
    expect(hits.map((h) => h.registrations)).toEqual([1234, null]);
  });

  it('takes the most registered listing that is the book, the first on a tie or without counts', () => {
    const kindle = hit('6542818', '庶民サンプル 2 (Kindle版)', ['七月 隆文'], 18);
    const paper = hit('7000001', '庶民サンプル 2 (星海社FICTIONS)', ['七月 隆文'], 444);
    const other = hit('9', '庶民サンプル 3', ['七月 隆文'], 9000);
    expect(acceptBookmeter([kindle, other, paper], LN).hit?.id).toBe('7000001');
    expect(acceptBookmeter([kindle, other, paper], LN).reason).toMatch(/most registered of 2/);
    expect(
      acceptBookmeter(
        [
          { ...kindle, registrations: 5 },
          { ...paper, registrations: 5 },
        ],
        LN,
      ).hit?.id,
    ).toBe('6542818');
    // Results stored before the counts: Bookmeter's order, as before.
    const old = (h: BookmeterHit) => ({ ...h, registrations: undefined });
    expect(acceptBookmeter([old(kindle), old(paper)], LN).hit?.id).toBe('6542818');
  });

  it('sets aside a comic edition of a text book in the first tier too (not for manga, not when the title says マンガ)', () => {
    const book: BookmeterBook = {
      title: 'ゴールデンキッズ 2',
      authors: ['作者'],
      chosen: { series: null, ix: 2, fmt: 'novel', calTitle: 'ゴールデンキッズ 2' },
    };
    const comic = hit('1', 'ゴールデンキッズ 2 (愛蔵版コミックス)', ['作者'], 300);
    const novel = hit('2', 'ゴールデンキッズ 2 (文庫)', ['作者'], 10);
    expect(acceptBookmeter([comic, novel], book).hit?.id).toBe('2');
    expect(acceptBookmeter([comic], book)).toEqual({
      hit: null,
      reason: 'only a comic edition (a comic label the book does not have)',
    });
    expect(
      acceptBookmeter([comic, novel], { ...book, chosen: { ...book.chosen!, fmt: 'manga' } }).hit
        ?.id,
    ).toBe('1');
    const eromanga: BookmeterBook = {
      title: 'エロマンガ先生 3',
      authors: ['伏見つかさ'],
      chosen: { series: 'エロマンガ先生', ix: 3, fmt: 'light novel', calTitle: 'エロマンガ先生 3' },
    };
    expect(
      acceptBookmeter([hit('5', 'エロマンガ先生 3 (電撃文庫)', ['伏見 つかさ'], 900)], eromanga).hit
        ?.id,
    ).toBe('5');
  });

  it("sets aside a manga adaptation credited (原作) to the book's author, never a novelization by the book's own author", () => {
    expect(adaptationListing(['むらさきゆきや'], ['福田 直叶,(原作)むらさき ゆきや'])).toBe(true);
    expect(adaptationListing(['むらさきゆきや'], ['むらさき ゆきや'])).toBe(false);
    expect(adaptationListing(['昼熊'], ['昼熊,(原作)暁 なつめ'])).toBe(false);
    expect(adaptationListing(['むらさきゆきや'], ['むらさき ゆきや 原作'])).toBe(false); // nobody else
    const book: BookmeterBook = {
      title: '異世界魔王と召喚少女の奴隷魔術 3',
      authors: ['むらさきゆきや'],
      chosen: {
        series: '異世界魔王と召喚少女の奴隷魔術',
        ix: 3,
        fmt: 'light novel',
        calTitle: '異世界魔王と召喚少女の奴隷魔術3',
      },
    };
    const manga = hit(
      '13876810',
      '異世界魔王と召喚少女の奴隷魔術（３）',
      ['福田 直叶,(原作)むらさき ゆきや'],
      50,
    );
    const novel = hit(
      '8000',
      '異世界魔王と召喚少女の奴隷魔術 3 (講談社ラノベ文庫)',
      ['むらさき ゆきや'],
      20,
    );
    expect(acceptBookmeter([manga, novel], book).hit?.id).toBe('8000');
    expect(acceptBookmeter([manga], book).reason).toMatch(/adaptation/);
  });

  it('a kanji number in brackets is the digit only with the saved imprint or the same subtitle', () => {
    const au = ['吉川 英治'];
    // 三国志（二） of 吉川英治歴史時代文庫 (8 volumes): its own edition's 「(2)」, not 新装版's
    // 「(二)」 (5 volumes), which the shared check takes as written.
    const sangoku: BookmeterBook = { title: '三国志（二）', authors: ['吉川英治'] };
    const kindle = hit('5658956', '三国志（二） (吉川英治歴史時代文庫)', ['吉川英治'], 33);
    const own = hit('566607', '三国志 (2) (吉川英治歴史時代文庫 34)', au, 3025);
    const other = hit('576875', '新装版 三国志(二) (講談社文庫 よ 1-24)', au, 387);
    const vol3 = hit('566608', '三国志(3)(吉川英治歴史時代文庫 35)', au, 9000);
    expect(decideListing('5658956', [kindle, other, own, vol3], sangoku)).toMatchObject({
      state: 'change',
      pick: { id: '566607' },
    });
    expect(listingLabel('三国志 (2) (吉川英治歴史時代文庫 34)')).toBe('吉川英治歴史時代文庫');
    expect(listingLabel('私本太平記(一) (吉川英治歴史・時代文庫 63)')).toBe('吉川英治歴史時代文庫');
    expect(listingLabel('天と地と 4 (角川文庫 緑 273-13)')).toBe('角川文庫');
    expect(listingLabel('三国志（二）')).toBe('');
    // Another imprint and no subtitle: two editions may cut the work differently. Nothing changes.
    const kaze: BookmeterBook = {
      title: '風と共に去りぬ（一）',
      authors: ['マーガレット・ミッチェル'],
    };
    const iwanami = hit(
      '9683749',
      '風と共に去りぬ（一） (岩波文庫)',
      ['マーガレット・ミッチェル'],
      433,
    );
    const shincho = hit('1', '風と共に去りぬ (1) (新潮文庫)', ['マーガレット・ミッチェル'], 2050);
    expect(decideListing('9683749', [iwanami, shincho], kaze).state).toBe('keep');
    // The same subtitle after the number: the same volume under another imprint.
    const ryoma: BookmeterBook = { title: '龍馬（四） 薩長篇', authors: ['津本陽'] };
    const kadokawa = hit('366234', '龍馬 四、薩長篇 (角川文庫)', ['津本 陽'], 17);
    const shueisha = hit('468442', '龍馬 4 薩長篇 (集英社文庫)', ['津本 陽'], 39);
    const vol5 = hit('2', '龍馬 5 流星篇 (集英社文庫)', ['津本 陽'], 420);
    expect(decideListing('366234', [kadokawa, shueisha, vol5], ryoma)).toMatchObject({
      state: 'change',
      pick: { id: '468442' },
    });
  });

  it('never moves a book to a listing another, different book of the library holds', () => {
    // 三国志 02 桃園の巻 of ゴマブックス' 11 digital parts: 「三国志 (2)」 of the 8-volume 文庫 prints
    // the same number, and the library's own 三国志（二） holds it.
    const au = ['吉川 英治'];
    const goma: BookmeterBook = { title: '三国志 02 桃園の巻', authors: ['吉川英治'] };
    const own = hit('11087638', '三国志 02 桃園の巻', au, 4);
    const bunko = hit('566607', '三国志 (2) (吉川英治歴史時代文庫 34)', au, 3025);
    expect(decideListing('11087638', [own, bunko], goma)).toMatchObject({
      state: 'change',
      pick: { id: '566607' },
    });
    const held = (id: string): boolean => id === '566607';
    expect(decideListing('11087638', [own, bunko], goma, { held })).toMatchObject({
      state: 'keep',
      pick: { id: '11087638' },
    });
    // Held only: nothing else is picked in its place, and the saved listing is never set aside.
    const other = hit('9', '三国志 02 桃園の巻 (ゴマブックス)', au, 40);
    expect(decideListing('11087638', [own, bunko, other], goma, { held })).toMatchObject({
      state: 'keep',
      pick: { id: '11087638' },
    });
    expect(decideListing('566607', [own, bunko], goma, { held: () => true }).state).toBe('keep');
  });

  it("reads the edition from Calibre's title too, and never moves a comic to another cut", () => {
    // manga-library's look of 2026-12-22. Stage 4's decided title had dropped 完全版.
    const moon: BookmeterBook = {
      title: '美少女戦士セーラームーン（4）',
      authors: ['武内直子'],
      chosen: {
        series: null,
        ix: 4,
        fmt: 'manga',
        calTitle: '美少女戦士セーラームーン 完全版（4）',
        opfTitle: null,
      },
    };
    const kanzen = hit(
      '14151195',
      '美少女戦士セーラームーン　完全版（４） (なかよしコミックス)',
      ['武内直子'],
      12,
    );
    const shinso = hit(
      '528239',
      '美少女戦士セーラームーン新装版(4) (KCデラックス)',
      ['武内 直子'],
      389,
    );
    expect(decideListing('14151195', [kanzen, shinso], moon, { mangaTag: true })).toMatchObject({
      state: 'keep',
    });
    expect(decideListing('14151195', [kanzen, shinso], { ...moon, chosen: undefined }).state).toBe(
      'change',
    );
    // 愛蔵版 is no revised edition, but a comic's 愛蔵版 is cut into other volumes (7 against 14).
    const eva: BookmeterBook = {
      title: '新世紀エヴァンゲリオン（6）',
      authors: ['貞本義行'],
      chosen: {
        series: null,
        ix: 6,
        fmt: 'image-only',
        calTitle: '【愛蔵版】新世紀エヴァンゲリオン（6）〈電子特別版〉',
        opfTitle: null,
      },
    };
    const aizo = hit(
      '16414056',
      '【愛蔵版】新世紀エヴァンゲリオン (6) ([バラエティ])',
      ['貞本 義行'],
      91,
    );
    const plain6 = hit(
      '570987',
      '新世紀エヴァンゲリオン (6) (カドカワコミックス・エース)',
      ['貞本 義行'],
      1927,
    );
    expect(decideListing('16414056', [aizo, plain6], eva).state).toBe('change');
    expect(decideListing('16414056', [aizo, plain6], eva, { mangaTag: true }).state).toBe('keep');
    // The other way too: the ordinary volume never moves to the 愛蔵版's listing.
    const eva6: BookmeterBook = { title: '新世紀エヴァンゲリオン（6）', authors: ['貞本義行'] };
    const big = { ...aizo, registrations: 5000 };
    expect(decideListing('570987', [big, plain6], eva6, { mangaTag: true }).state).toBe('keep');
    // The same volume under another label is still judged by registrations.
    const kindle6 = hit(
      '9',
      '新世紀エヴァンゲリオン（６） (角川コミックス・エース)',
      ['貞本 義行'],
      3,
    );
    expect(decideListing('9', [kindle6, plain6], eva6, { mangaTag: true })).toMatchObject({
      state: 'change',
      pick: { id: '570987' },
    });
  });

  it('keeps a revised edition on its own listing, and puts one back that was moved off it', () => {
    const au = ['綾辻 行人'];
    const book: BookmeterBook = { title: '緋色の囁き 〈新装改訂版〉', authors: ['綾辻行人'] };
    const own = hit('16879111', '緋色の囁き 〈新装改訂版〉 (講談社文庫 あ 52-30)', au, 1305);
    const first = hit('579011', '緋色の囁き (講談社文庫 あ 52-6)', au, 4166);
    // On its own listing: the first edition's 4,166 registrations do not move it.
    expect(decideListing('16879111', [own, first], book)).toMatchObject({
      state: 'keep',
      pick: { id: '16879111' },
    });
    // Moved off it before the rule: back to the edition's own.
    expect(decideListing('579011', [own, first], book)).toMatchObject({
      state: 'change',
      pick: { id: '16879111' },
    });
    // Among the edition's own listings the most registered one.
    const kindle = hit('17000000', '緋色の囁き 〈新装改訂版〉 (講談社文庫)', au, 12);
    expect(decideListing('17000000', [kindle, own, first], book)).toMatchObject({
      state: 'change',
      pick: { id: '16879111' },
    });
    // No listing names the edition: the saved one stays, whatever the counts.
    expect(
      decideListing('17000001', [hit('17000001', '緋色の囁き', au, 3), first], book).state,
    ).toBe('keep');
    // 改訂版 is not 新装改訂版, and a 新装版 is the same text in another dress (decision 1).
    const kaitei = hit('17000002', '緋色の囁き 改訂版', au, 9000);
    expect(decideListing('16879111', [own, kaitei], book).state).toBe('keep');
    // Put back only on a listing a store sells: one a reader made (its store list names no
    // store) is passed over for the edition's next listing, and with none the book stays; a
    // list nobody read proves nothing. A book already on its own listing is never asked about.
    const sold = (map: Record<string, boolean | null>) => (id: string) => map[id] ?? null;
    expect(
      decideListing('579011', [own, first], book, { sold: sold({ 16879111: true }) }),
    ).toMatchObject({
      state: 'change',
      pick: { id: '16879111' },
    });
    for (const s of [false, null])
      expect(
        decideListing('579011', [own, first], book, { sold: sold({ 16879111: s }) }),
      ).toMatchObject({
        state: 'keep',
        pick: { id: '579011' },
      });
    expect(
      decideListing('579011', [own, kindle, first], book, {
        sold: sold({ 16879111: false, 17000000: true }),
      }),
    ).toMatchObject({ state: 'change', pick: { id: '17000000' } });
    expect(decideListing('16879111', [own, first], book, { sold: () => false }).state).toBe('keep');
    expect(storeListSold('{"resources":[]}')).toBe(false);
    expect(storeListSold('{"resources":[{"id":1,"alphabet_name":"amazon"}]}')).toBe(true);
    expect(storeListSold('<html>busy</html>')).toBeNull();
    const plain: BookmeterBook = { title: '緋色の囁き 新装版', authors: ['綾辻行人'] };
    const dress = hit('17000003', '緋色の囁き 新装版 (講談社文庫)', au, 20);
    expect(decideListing('17000003', [dress, first], plain)).toMatchObject({
      state: 'change',
      pick: { id: '579011' },
    });
  });

  it('never moves a link to another publisher’s edition: the next listing of its own, else its own', () => {
    // japanese-library 63087, 2026-12-24: 角川文庫's Kindle edition, offered 講談社's hardcover.
    const book: BookmeterBook = { title: '青春の源流　（一）　源流篇', authors: ['森村誠一'] };
    const au = ['森村 誠一'];
    const own = hit('10988536', '青春の源流　（一）　源流篇 (角川文庫)', au, 3);
    const hard = hit('257515', '青春の源流〈1〉源流篇', au, 20);
    const print = hit('1', '青春の源流 (1) 源流篇 (角川文庫)', au, 7);
    const by =
      (m: Record<string, boolean | null>) =>
      (p: { id: string }): boolean | null =>
        m[p.id] ?? null;
    const all = [own, hard, print];
    expect(decideListing('10988536', all, book)).toMatchObject({ pick: { id: '257515' } });
    expect(
      decideListing('10988536', [own, hard], book, { publisher: by({ 257515: false }) }),
    ).toMatchObject({
      state: 'keep',
      pick: { id: '10988536' },
      otherPublisher: { id: '257515' },
    });
    expect(
      decideListing('10988536', all, book, { publisher: by({ 257515: false, 1: true }) }),
    ).toMatchObject({ state: 'change', pick: { id: '1' }, otherPublisher: { id: '257515' } });
    // A page not read yet decides nothing: the link stays.
    expect(decideListing('10988536', all, book, { publisher: by({ 1: true }) })).toMatchObject({
      state: 'keep',
      pick: { id: '10988536' },
    });
    // Already on its publisher's most registered listing: never asked.
    expect(
      decideListing('257515', all, book, {
        publisher: () => {
          throw new Error('asked');
        },
      }).state,
    ).toBe('keep');
  });

  it('takes the print listing behind a store’s tag before the title (【小説2巻】), never another volume’s', () => {
    // japanese-library 7030, 2026-12-21: off its audiobook listing to a reader-made duplicate of
    // 13 registrations, because the print listing readers log reads as another title.
    const au = ['香月美夜'];
    const name = '本好きの下剋上～司書になるためには手段を選んでいられません～';
    const book: BookmeterBook = { title: `${name}第一部「兵士の娘Ⅱ」`, authors: au };
    const audio = hit('14069082', `[2巻] ${name}第一部「兵士の娘2」: TO Books.`, ['香月 美夜'], 42);
    const dup = hit('12775413', `${name}第一部「兵士の娘II」`, ['香月 美夜'], 13);
    const print = hit('9024998', `【小説2巻】${name}第一部「兵士の娘2」`, au, 3847);
    const vol3 = hit('9500000', `【小説3巻】${name}第一部「兵士の娘3」`, au, 3600);
    const part2 = hit('9600000', `【小説5巻】${name}第二部「神殿の巫女見習い2」`, au, 3500);
    const junior = hit('14216035', '【TOジュニア文庫】本好きの下剋上　第一部　兵士の娘２', au, 130);
    const all = [vol3, print, part2, junior, audio, dup];
    expect(dropLeadingTag(print.title)).toBe(`${name.normalize('NFKC')}第一部「兵士の娘2」`);
    expect(dropLeadingTag(junior.title)).toBe(junior.title);
    expect(dropLeadingTag('【推しの子】 1 (ヤングジャンプコミックス)')).toBe(
      '【推しの子】 1 (ヤングジャンプコミックス)',
    );
    // Saved on the audiobook's listing, and saved on the duplicate: both go to the print listing.
    expect(decideListing('14069082', all, book)).toMatchObject({
      state: 'change',
      pick: { id: '9024998' },
    });
    expect(decideListing('12775413', all, book)).toMatchObject({
      state: 'change',
      pick: { id: '9024998' },
    });
    // The junior edition keeps its own listing (another title), whatever the counts.
    const jr: BookmeterBook = { title: '本好きの下剋上 第一部 兵士の娘2', authors: au };
    expect(decideListing('14216035', all, jr)).toMatchObject({ state: 'keep' });
    // A comic of the same name never takes the novel's print listing.
    const comicSaved = hit('7000000', `${name}第一部「兵士の娘Ⅱ」 (コロナ・コミックス)`, au, 90);
    expect(decideListing('7000000', [print, comicSaved], book, { mangaTag: true })).toMatchObject({
      state: 'keep',
    });
    // Never a first match: nothing of the book is known, so the tagged listing is not taken.
    expect(decideListing('1', [print], book)).toMatchObject({ pick: null });
  });

  it('decides a saved id: change to more registrations, keep on a tie, adaptation, unseen', () => {
    const kindle = hit('6542818', '庶民サンプル 2 (Kindle版)', ['七月 隆文'], 18);
    const paper = hit('7000001', '庶民サンプル 2', ['七月 隆文'], 444);
    expect(decideListing('6542818', [kindle, paper], LN)).toMatchObject({
      state: 'change',
      saved: { id: '6542818', registrations: 18 },
      pick: { id: '7000001', registrations: 444 },
      listings: 2,
    });
    expect(decideListing('7000001', [kindle, paper], LN).state).toBe('keep');
    expect(decideListing('6542818', [kindle, { ...paper, registrations: 18 }], LN).state).toBe(
      'keep',
    );
    // The saved listing is in none of the answers, or its count is not shown: nothing changes.
    expect(decideListing('555', [kindle, paper], LN).state).toBe('unseen');
    expect(decideListing('6542818', [{ ...kindle, registrations: null }, paper], LN).state).toBe(
      'unseen',
    );
    // Saved to a manga adaptation: the novel's own listing, whatever the counts.
    const book: BookmeterBook = { ...LN, authors: ['むらさきゆきや'] };
    const manga = hit('1', '庶民サンプル 2', ['福田 直叶,(原作)むらさき ゆきや'], 900);
    const novel = hit('2', '庶民サンプル 2', ['むらさき ゆきや'], 3);
    expect(decideListing('1', [manga, novel], book)).toMatchObject({
      state: 'change',
      savedGuard: 'adaptation',
      pick: { id: '2' },
    });
    expect(decideListing('1', [manga], book)).toMatchObject({ state: 'adaptation', pick: null });
  });

  it('never moves a comic to the text book’s listing', () => {
    // manga-library's first look, 2026-12-21: 13 of 143 changes moved a comic to the work it is
    // drawn from. 破戒 (95): stage 4 decided the file a picture book, Calibre tags it マンガ.
    const hakai: BookmeterBook = {
      title: '破戒 (まんがで読破)',
      authors: ['島崎藤村'],
      chosen: { series: null, ix: null, fmt: 'image-only', calTitle: '破戒 (まんがで読破)' },
    };
    const own = hit('495867', '破戒 (まんがで読破)', ['島崎藤村'], 729);
    const bunko = hit('567240', '破戒 (新潮文庫)', ['島崎藤村'], 5719);
    expect(decideListing('495867', [bunko, own], hakai, { mangaTag: true })).toMatchObject({
      state: 'keep',
    });
    // Without the tag the file is a picture book and nothing says it is a comic: as before.
    expect(decideListing('495867', [bunko, own], hakai)).toMatchObject({
      state: 'change',
      pick: { id: '567240' },
    });
    // こころ (109): the novel's listing names no imprint at all.
    const kokoro: BookmeterBook = {
      title: 'こころ',
      authors: ['バラエティ・アートワークス', '夏目漱石'],
      chosen: { series: null, ix: null, fmt: 'manga', calTitle: 'こころ' },
    };
    const comic = hit('551849', 'こころ (まんがで読破)', ['夏目漱石'], 811);
    const novel = hit('578337', 'こころ', ['夏目漱石'], 35565);
    expect(decideListing('551849', [novel, comic], kokoro)).toMatchObject({ state: 'keep' });
    // 羅生門 (110): a store's format word is no imprint; the comic's other listing is taken.
    const rashomon: BookmeterBook = {
      title: '羅生門',
      authors: ['バラエティ・アートワークス', '芥川龍之介'],
      chosen: { series: null, ix: null, fmt: 'manga', calTitle: '羅生門 (まんがで読破)' },
    };
    const reissue = hit('23293990', '羅生門(まんがで読破)', ['芥川龍之介,Teamバンミカス'], 4);
    const kindle = hit('11175142', '羅生門（kindle）', ['芥川 龍之介'], 702);
    const first = hit('555001', '羅生門 (まんがで読破)', ['芥川 龍之介'], 408);
    expect(decideListing('23293990', [kindle, first, reissue], rashomon)).toMatchObject({
      state: 'change',
      pick: { id: '555001' },
    });
    // An art book filed under a comics label (516, tagged 画像のみ) still moves to its own
    // listing, which names no imprint.
    const artBook: BookmeterBook = {
      title: '三嶋くろね画集 Cheers! この素晴らしい世界に祝福を!',
      authors: ['暁なつめ'],
      chosen: { series: null, ix: null, fmt: 'manga', calTitle: '三嶋くろね画集 Cheers！' },
    };
    const store = hit(
      '18000001',
      '三嶋くろね画集 Cheers！　この素晴らしい世界に祝福を！ (カドカワデジタルコミックス)',
      ['三嶋 くろね,暁 なつめ'],
      0,
    );
    const book = hit(
      '11259200',
      '三嶋くろね画集 Cheers! この素晴らしい世界に祝福を!',
      ['三嶋 くろね,暁 なつめ'],
      59,
    );
    expect(decideListing('18000001', [book, store], artBook, { pictureTag: true })).toMatchObject({
      state: 'change',
      pick: { id: '11259200' },
    });
    // A comic's listing under an imprint that only lacks the word コミックス is still taken.
    const medalist: BookmeterBook = {
      title: 'メダリスト（8）',
      authors: ['つるまいかだ'],
      chosen: { series: 'メダリスト', ix: 8, fmt: 'manga', calTitle: 'メダリスト（8）' },
    };
    const digital = hit(
      '21224868',
      'メダリスト（８） (アフタヌーンコミックス)',
      ['つるまいかだ'],
      21,
    );
    const print = hit('21224867', 'メダリスト(8) (アフタヌーンKC)', ['つるまいかだ'], 1135);
    expect(decideListing('21224868', [print, digital], medalist)).toMatchObject({
      state: 'change',
      pick: { id: '21224867' },
    });
  });

  it('leaves a comic’s saved listing under a 文庫 imprint unless another credits its artist', () => {
    // 新ルパン三世 1 (6033): 双葉文庫 is the comic's own edition (50 registered); the card moved
    // it to another publisher's edition with 22 because 文庫 reads as a novel's imprint.
    const lupin: BookmeterBook = {
      title: '新ルパン三世 : 1',
      authors: ['モンキー・パンチ'],
      chosen: { series: '新ルパン三世', ix: 1, fmt: 'manga', calTitle: '新ルパン三世 ： 1' },
    };
    const futaba = hit(
      '192673',
      '新ルパン三世 1 (双葉文庫 も 3-19 名作シリーズ)',
      ['モンキー パンチ'],
      50,
    );
    const chuko = hit(
      '54498',
      '新ルパン三世 (1) (中公文庫―コミック版 (Cも1-1))',
      ['モンキー・パンチ'],
      22,
    );
    expect(decideListing('192673', [futaba, chuko], lupin)).toMatchObject({
      state: 'keep',
      savedGuard: 'novel',
    });
    // 寝取り魔法使いの冒険 1 (2843): the saved listing is the novel's, and the comic's own
    // listing credits the artist the novel's does not: moved, whatever the counts.
    const netori: BookmeterBook = {
      title: '寝取り魔法使いの冒険 1',
      authors: ['まじかり', '糸杉柾宏'],
      chosen: {
        series: '寝取り魔法使いの冒険',
        ix: 1,
        fmt: 'manga',
        calTitle: '寝取り魔法使いの冒険 1',
      },
    };
    const lightNovel = hit('18178327', '寝取り魔法使いの冒険(1) (オシリス文庫)', ['まじかり'], 9);
    const redComics = hit(
      '21728791',
      '寝取り魔法使いの冒険　１ (チャンピオンREDコミックス)',
      ['糸杉柾宏,まじかり,まくわうに'],
      2,
    );
    expect(decideListing('18178327', [lightNovel, redComics], netori)).toMatchObject({
      state: 'change',
      savedGuard: 'novel',
      pick: { id: '21728791' },
    });
  });

  it('never takes the manga version of a classic (まんがで読破) as the novel’s listing', () => {
    // japanese-library 64664, 2026-12-20: the link was to move to the manga version (255 against 154).
    const book: BookmeterBook = {
      title: '夜間飛行',
      authors: ['サン=テグジュペリ'],
      chosen: { series: null, ix: null, fmt: 'novel', calTitle: '夜間飛行' },
    };
    const novel = hit('7897035', '夜間飛行 (光文社古典新訳文庫)', ['サン＝テグジュペリ'], 154);
    const manga = hit('48983', '夜間飛行 (まんがで読破)', ['サン=テグジュペリ'], 255);
    expect(decideListing('7897035', [manga, novel], book)).toMatchObject({ state: 'keep' });
    expect(acceptBookmeter([manga, novel], book).hit?.id).toBe('7897035');
    // The manga version itself keeps its listing.
    expect(
      acceptBookmeter([manga, novel], {
        ...book,
        title: '夜間飛行 (まんがで読破)',
        chosen: { ...book.chosen!, fmt: 'manga', calTitle: '夜間飛行 (まんがで読破)' },
      }).hit?.id,
    ).toBe('48983');
  });

  it('moves a link off a saved audiobook listing to the book’s own, never to another audiobook’s', () => {
    // japanese-library 57050 and 79405, 2026-12-20: right before the audiobook guard, kept by it.
    const kijin: BookmeterBook = {
      title: '鬼人幻燈抄 ： 3 江戸編 残雪酔夢',
      authors: ['中西モトオ'],
      chosen: {
        series: '鬼人幻燈抄',
        ix: 3,
        fmt: 'novel',
        calTitle: '鬼人幻燈抄 ： 3 江戸編 残雪酔夢',
      },
    };
    const audio = hit('19822183', '[3巻]鬼人幻燈抄 ： 3 江戸編　残雪酔夢', ['中西 モトオ'], 3);
    const print = hit(
      '19304651',
      '鬼人幻燈抄(三)-江戸編 残雪酔夢 (双葉文庫)',
      ['中西 モトオ'],
      180,
    );
    const other = hit('1', '[3巻] 鬼人幻燈抄 ： 3 江戸編 残雪酔夢: 双葉社.', ['中西 モトオ'], 999);
    expect(decideListing('19822183', [audio, other, print], kijin)).toMatchObject({
      state: 'change',
      pick: { id: '19304651' },
      savedGuard: 'audio',
    });
    const joka: BookmeterBook = {
      title: '異世界に落とされた... 浄化は基本！2',
      authors: ['ほのぼのる500'],
      chosen: {
        series: '異世界に落とされた...浄化は基本!',
        ix: 2,
        fmt: 'light novel',
        calTitle: '異世界に落とされた... 浄化は基本！2',
      },
    };
    expect(
      decideListing(
        '23407001',
        [
          hit('23407001', '[2巻]異世界に落とされた…浄化は基本！2', ['ほのぼのる500'], 1),
          hit('15849792', '異世界に落とされた……浄化は基本! 2', ['ほのぼのる500'], 83),
        ],
        joka,
      ),
    ).toMatchObject({ state: 'change', pick: { id: '15849792' }, savedGuard: 'audio' });
  });

  it('never moves a translated book’s link to another imprint’s listing', () => {
    // japanese-library 64664, 2026-12-20: 光文社古典新訳文庫 (二木麻里 訳) → PHP研究所's 夜間飛行.
    const book: BookmeterBook = {
      title: '夜間飛行',
      authors: ['サン=テグジュペリ'],
      chosen: { series: null, ix: null, fmt: 'novel', calTitle: '夜間飛行' },
    };
    expect(translatedBook(book)).toBe(true);
    expect(translatedBook({ authors: ['中西モトオ'] })).toBe(false);
    const own = hit('7897035', '夜間飛行 (光文社古典新訳文庫)', ['サン＝テグジュペリ'], 154);
    const php = hit('121869', '夜間飛行', ['サン・テグジュペリ'], 161);
    const manga = hit('48983', '夜間飛行 (まんがで読破)', ['サン=テグジュペリ'], 255);
    expect(decideListing('7897035', [manga, php, own], book)).toMatchObject({ state: 'keep' });
    // The same imprint's other listing, and a saved listing naming no imprint, move as before.
    const hal: BookmeterBook = {
      title: '一千億の針',
      authors: ['ハル・クレメント'],
      chosen: { series: null, ix: null, fmt: 'novel', calTitle: '一千億の針' },
    };
    expect(
      decideListing(
        'a',
        [
          hit('a', '一千億の針 (創元SF文庫 ク 2-4)', ['ハル・クレメント'], 48),
          hit('b', '一千億の針【新版】 (創元SF文庫)', ['ハル・クレメント'], 101),
        ],
        { ...hal, own: ['一千億の針', '一千億の針【新版】'] },
      ),
    ).toMatchObject({ state: 'change', pick: { id: 'b' } });
    const brown: BookmeterBook = {
      title: '73光年の妖怪',
      authors: ['フレドリック・ブラウン'],
      chosen: { series: null, ix: null, fmt: 'novel', calTitle: '73光年の妖怪' },
    };
    expect(
      decideListing(
        'a',
        [
          hit('a', '73光年の妖怪', ['フレドリック・ブラウン'], 6),
          hit('b', '73光年の妖怪 (1963年) (創元推理文庫)', ['フレドリック・ブラウン'], 69),
        ],
        { ...brown, own: ['73光年の妖怪', '73光年の妖怪 (1963年)'] },
      ),
    ).toMatchObject({ state: 'change', pick: { id: 'b' } });
  });

  it('never moves a link to a listing with Latin words between the title and the number', () => {
    // japanese-library 79762, 2026-12-20: the e-book's volume 2 and the retitled print edition's.
    expect(
      latinBeforeNumber(
        '私の推しは悪役令嬢。-Revolution-(2) (一迅社ノベルス)',
        '私の推しは悪役令嬢。2',
      ),
    ).toBe(true);
    expect(latinBeforeNumber('機動戦士ガンダム THE ORIGIN (1)', '機動戦士ガンダムⅠ')).toBe(true);
    // After the number, a volume word, the book's own words, a katakana reading: not this.
    expect(
      latinBeforeNumber(
        '半分の月がのぼる空2 waiting for the half-moon (電撃文庫 は 2-17)',
        '半分の月がのぼる空2',
      ),
    ).toBe(false);
    expect(latinBeforeNumber('六本木夜間診療所 Vol.2', '六本木夜間診療所2')).toBe(false);
    expect(
      latinBeforeNumber(
        'ルゥとよゐこの悪党稼業Folder.3 (HJ文庫 ふ 5-1-3)',
        'ルゥとよゐこの悪党稼業 Folder.3',
      ),
    ).toBe(false);
    expect(
      latinBeforeNumber(
        'とある魔術の禁書目録(インデックス) (9) (電撃文庫)',
        'とある魔術の禁書目録(9)',
      ),
    ).toBe(false);
    expect(latinBeforeNumber('C3 -シーキューブ- (3)', 'C3 -シーキューブ- III')).toBe(false);
    const book: BookmeterBook = {
      title: '私の推しは悪役令嬢。2',
      authors: ['いのり。'],
      chosen: {
        series: '私の推しは悪役令嬢。',
        ix: 2,
        fmt: 'light novel',
        calTitle: '私の推しは悪役令嬢。2',
      },
    };
    const own = hit('23067912', '私の推しは悪役令嬢。2', ['いのり。'], 3);
    const print = hit(
      '19617515',
      '私の推しは悪役令嬢。-Revolution-(2) (一迅社ノベルス)',
      ['いのり。,花ヶ田'],
      56,
    );
    expect(decideListing('23067912', [print, own], book)).toMatchObject({ state: 'keep' });
    // A link already on such a listing is left as it is.
    expect(decideListing('19617515', [print, own], book).state).not.toBe('change');
  });

  it('never takes an audiobook’s listing (「[9巻] …: TO Books.」) as a book’s', () => {
    // japanese-library 78914, 2026-12-20: Audible Studios' product, 37 registrations against 12.
    const book: BookmeterBook = {
      title: '本好きの下剋上 第三部 領主の養女II',
      authors: ['香月美夜'],
      chosen: {
        series: '本好きの下剋上',
        ix: 9,
        fmt: 'light novel',
        calTitle: '本好きの下剋上 第三部 領主の養女II',
      },
    };
    const kindle = hit('12775261', '本好きの下剋上 第三部「領主の養女II」', ['香月 美夜'], 12);
    const audio = hit(
      '16049169',
      '[9巻] 本好きの下剋上 第三部「領主の養女2」: TO Books.',
      ['香月 美夜'],
      37,
    );
    expect(decideListing('12775261', [audio, kindle], book)).toMatchObject({ state: 'keep' });
    // Saved to the audiobook's listing: the book's own when one is known, else listed, not changed.
    expect(decideListing('16049169', [audio, kindle], book)).toMatchObject({
      state: 'change',
      savedGuard: 'audio',
      pick: { id: '12775261' },
    });
    expect(decideListing('16049169', [audio], book)).toMatchObject({
      state: 'adaptation',
      savedGuard: 'audio',
      pick: null,
    });
    const plain: BookmeterBook = {
      title: '鬼人幻燈抄 2 江戸編 幸福の庭',
      authors: ['中西モトオ'],
      chosen: {
        series: '鬼人幻燈抄',
        ix: 2,
        fmt: 'novel',
        calTitle: '鬼人幻燈抄 2 江戸編 幸福の庭',
      },
    };
    const audio2 = hit('19823407', '[2巻]鬼人幻燈抄 2 江戸編 幸福の庭', ['中西 モトオ'], 4);
    expect(acceptBookmeter([audio2], plain)).toEqual({
      hit: null,
      reason: 'only an audiobook’s listing (titled 「[N巻] …」)',
    });
    // The reading log matches what the user logged, whatever its form.
    expect(judgeBookmeter([audio2], { ...plain, anyForm: true }).guard[0]).toBeNull();
    expect(judgeBookmeter([audio2], plain).guard[0]).toBe('audio');
  });

  it('reads a 「[N巻] …」 listing’s own page: KADOKAWA’s own e-book listing is no audiobook’s', () => {
    // 2026-12-22: 21572285 「[7巻] 狼と香辛料VII Side Colors」 and 11778989 「[3巻] 職業、商人 3」 say
    // 形式：ライトノベル, 出版社：KADOKAWA on their own pages; Audible's say 形式：その他, 出版社：Audible
    // Studios (19622339, 19827188). Snippets as the pages print them.
    const page = (form: string, pub: string) =>
      `<div class="current-book-detail"><p class="current-book-detail__binding-name">形式：${form}</p>` +
      `<p class="current-book-detail__publisher">出版社：${pub}</p></div>`;
    expect(listingPageAudio(page('ライトノベル', 'KADOKAWA'))).toBe(false);
    expect(listingPageAudio(page('Kindle版', '双葉社'))).toBeNull();
    // Korean imports titled 「[N巻] …」 (The Book Company) stay held.
    expect(listingPageAudio(page('単行本（ソフトカバー）', 'The Book Company'))).toBeNull();
    expect(listingPageAudio(page('その他', 'Audible Studios'))).toBe(true);
    expect(listingPageAudio(page('ライトノベル', 'Audible Studios'))).toBe(true);
    // A page that does not say, or says only その他 without Audible: not proven either way.
    expect(listingPageAudio(page('その他', 'KADOKAWA'))).toBeNull();
    expect(listingPageAudio('<html><title>読書メーター</title></html>')).toBeNull();

    const book: BookmeterBook = {
      title: '狼と香辛料VII Side Colors',
      authors: ['支倉凍砂'],
      chosen: {
        series: '狼と香辛料',
        ix: 7,
        fmt: 'light novel',
        calTitle: '狼と香辛料VII Side Colors',
      },
    };
    const kadokawa = hit(
      '21572285',
      '[7巻] 狼と香辛料VII Side Colors: (KADOKAWA)',
      ['支倉 凍砂'],
      3,
    );
    const audible = hit('9', '[7巻] 狼と香辛料VII Side Colors: KADOKAWA', ['支倉 凍砂'], 50);
    const pages: Record<string, boolean | null> = { '21572285': false, '9': true };
    const audio = (id: string) => pages[id] ?? null;
    // Titled so, it is an audiobook's until its page says otherwise (as before the page check).
    expect(audioListing(kadokawa)).toBe(true);
    expect(audioListing(kadokawa, () => null)).toBe(true);
    expect(audioListing(kadokawa, audio)).toBe(false);
    expect(audioListing(audible, audio)).toBe(true);
    expect(audioListing(hit('2', '狼と香辛料VII', ['支倉 凍砂'], 1), () => true)).toBe(false);
    // The only listing found: listed as an audiobook's before, kept once its page is read.
    expect(decideListing('21572285', [kadokawa], book)).toMatchObject({
      state: 'adaptation',
      savedGuard: 'audio',
    });
    expect(decideListing('21572285', [kadokawa], book, { audio: () => null })).toMatchObject({
      state: 'adaptation',
      savedGuard: 'audio',
    });
    expect(decideListing('21572285', [kadokawa], book, { audio })).toMatchObject({
      state: 'keep',
      savedGuard: null,
    });
    // Audible's own listing stays one whatever its count, page read or not.
    expect(decideListing('21572285', [kadokawa, audible], book, { audio })).toMatchObject({
      state: 'keep',
    });
    // The same-book step takes it once its page is read, never Audible's.
    expect(
      bookListings(
        [kadokawa, audible],
        { ...book, listingAudio: audio },
        undefined,
        '21572285',
      ).map((l) => l.hit.id),
    ).not.toContain('9');
    // The print listing readers log still wins on its count, as for any listing of the book.
    const print = hit('574269', '狼と香辛料VII Side Colors (電撃文庫)', ['支倉 凍砂'], 2000);
    expect(decideListing('21572285', [kadokawa, print], book, { audio })).toMatchObject({
      state: 'change',
      pick: { id: '574269' },
      savedGuard: null,
    });
  });

  it("merges the answers in order, each listing once, with the latest answer's count", () => {
    const a = hit('1', 'x', ['a'], 5);
    const b = hit('2', 'y', ['a'], null);
    const m = mergeAnswers([
      [a, b],
      [hit('2', 'y', ['a'], 70), hit('1', 'x', ['a'], 6)],
    ]);
    expect(m.map((h) => [h.id, h.registrations])).toEqual([
      ['1', 6],
      ['2', 70],
    ]);
  });

  it('replaces only the bookmeter id; every other id stays as it is', () => {
    const ids = { isbn: '9784061234567', amazon_jp: 'B0X', bookmeter: '1', rakuten: 'rk/abc' };
    expect(replaceBookmeter(ids, '2')).toEqual({ ...ids, bookmeter: '2' });
  });

  it("reads an author's listings page by page, keyed by the first author (the keyword is ignored by Bookmeter)", () => {
    expect(bookmeterAuthor(['七月 隆文', 'x'])).toBe('七月隆文');
    expect(bookmeterAuthor([])).toBeNull();
    expect(bookmeterAuthor(['Unknown'])).toBeNull();
    expect(bookmeterAuthorPage('七月隆文', 2)).toEqual({
      key: `${BOOKMETER_AUTHOR_LIST_KEY}七月隆文\n2`,
      url: expect.stringMatching(
        /author=%E4%B8%83%E6%9C%88%E9%9A%86%E6%96%87&keyword=&partial=true&sort=recommended&type=japanese&page=2$/,
      ),
      accept: 'text/html, */*; q=0.01',
    });
    const page = (n: number, last: number | null) =>
      Array.from({ length: n }, (_, i) => hit(String(i), 'x', ['a'], i === n - 1 ? last : 900));
    // Goes on while the page is full, under the limit, and its last count beats the stop.
    expect(authorWalkGoesOn(page(20, 31), 1, 30, 8)).toBe(true);
    expect(authorWalkGoesOn(page(20, 30), 1, 30, 8)).toBe(false);
    expect(authorWalkGoesOn(page(19, 900), 1, 0, 8)).toBe(false);
    expect(authorWalkGoesOn(page(20, 900), 8, 0, 8)).toBe(false);
    expect(authorWalkGoesOn(page(20, null), 1, 30, 8)).toBe(true);
  });

  it('takes another listing of the same book once its own listing is known, never as a first match', () => {
    const book: BookmeterBook = {
      title: '狼と香辛料II',
      authors: ['支倉凍砂'],
      own: ['狼と香辛料II'],
      chosen: { series: '狼と香辛料', ix: 2, fmt: 'light novel', calTitle: '狼と香辛料II' },
    };
    const kindle = hit('8229663', '狼と香辛料II (電撃文庫)', ['支倉 凍砂'], 194);
    const paper = hit('577843', '狼と香辛料 (2) (電撃文庫)', ['支倉 凍砂'], 4150);
    const vol3 = hit('577844', '狼と香辛料 (3) (電撃文庫)', ['支倉 凍砂'], 3737);
    const comic = hit('572959', '狼と香辛料(2) (電撃コミックス)', ['小梅 けいと,文倉 十'], 565);
    expect(acceptBookmeter([kindle, vol3, comic, paper], book)).toMatchObject({
      hit: { id: '577843' },
      reason: 'another listing of the same book (as-written); the most registered of 2 listings',
    });
    // The paperback alone is no first match (the checks don't take it).
    expect(acceptBookmeter([paper, vol3], book).hit).toBeNull();
    expect(bookListings([paper, vol3], book).map((l) => l.hit.id)).toEqual([]);
    // The saved listing makes the book's own listing known (the AI check's ids too).
    expect(bookListings([paper, vol3], book, undefined, '8229663').map((l) => l.hit.id)).toEqual(
      [],
    );
    expect(
      bookListings([kindle, paper, vol3], book, undefined, '8229663').map((l) => [l.hit.id, l.via]),
    ).toEqual([
      ['8229663', 1],
      ['577843', 'as-written'],
    ]);
    expect(decideListing('8229663', [kindle, paper, vol3, comic], book)).toMatchObject({
      state: 'change',
      pick: { id: '577843', registrations: 4150 },
      via: 'as-written',
    });
  });

  it('times the search from the authors left at the pace since every book was queued', () => {
    const p = emptyBlProgress(1, LIB);
    p.phaseStartedAt = 0;
    p.search = { looked: 10, asked: 10, answered: 0, enqueued: false, failed: 0, since: null };
    p.books = 10;
    expect(listingBar(p, 1000, { open: 0, written: 0, toWrite: 0, pace: null })).toMatchObject({
      done: 10,
      total: 10,
      leftMs: null,
    });
    p.search = {
      looked: 400,
      asked: 400,
      answered: 250,
      enqueued: true,
      failed: 0,
      authors: 350,
      walked: 200,
      since: { at: 1000, answered: 0 },
    };
    // 200 walks ended in 400 s since queuing: 150 open take 300 s.
    expect(listingBar(p, 401_000, { open: 150, written: 0, toWrite: 0, pace: null })).toMatchObject(
      { done: 200, total: 350, leftMs: 300_000 },
    );
  });

  it('estimates a walk’s pages left from how fast the counts fall', () => {
    // Page 1: 1,000 → 500 over 19 listings; the stop 125 is two halvings (38 listings) on: 2 pages.
    expect(walkPagesLeft(1000, 500, 1, 125, 8)).toBe(2);
    expect(walkPagesLeft(1000, 500, 1, 499, 8)).toBe(1);
    expect(walkPagesLeft(1000, 500, 1, 500, 8)).toBe(0);
    expect(walkPagesLeft(1000, 999, 1, 1, 8)).toBe(7); // to the cap
    expect(walkPagesLeft(null, 500, 1, 125, 8)).toBe(7);
    expect(walkPagesLeft(1000, 500, 1, 0, 8)).toBe(7); // no stop: to the cap
    expect(walkPagesLeft(1000, 500, 8, 125, 8)).toBe(0);
  });

  it('times the walks by pages over the last hour once they are estimated', () => {
    const p = emptyBlProgress(1, LIB);
    p.phaseStartedAt = 0;
    p.search = {
      looked: 400,
      asked: 400,
      answered: 0,
      enqueued: true,
      failed: 0,
      authors: 350,
      walked: 300,
      pages: 0,
      since: { at: 0, answered: 0 },
    };
    const min = 60_000;
    for (let t = 0; t <= 90 * min; t += min) {
      p.search.pages = t / min; // 1 page a minute
      markPace(p, t);
    }
    // Only a little over the last hour is kept.
    expect(90 * min - p.search.paceMarks![0][0]).toBeLessThanOrEqual(65 * min);
    expect(pagePace(p.search.paceMarks!, p.search.pages!, 90 * min)).toBeCloseTo(min);
    // 50 walks open with 120 pages left: 2 hours, whatever the walks' pace since queuing.
    expect(
      listingBar(p, 90 * min, { open: 50, pagesLeft: 120, written: 0, toWrite: 0, pace: null })
        .leftMs,
    ).toBeCloseTo(120 * min, -3);
  });
});

interface Book {
  uuid: string;
  id: number;
  title: string;
  authors: string[];
  ids: Record<string, string>;
  fmt?: string;
  /** Stage 4's stored search (its request id) and the hits it stored. */
  search: number | null;
  hits: BookmeterHit[];
}

describe('Bookmeter links: the pass', () => {
  let dir: string;
  let db: Database.Database;
  let q: FetchQueue;
  let books: Map<string, Book>;
  let planned: string[];
  let stamp: number;
  let clock = Date.now();
  const tick = () => (clock += 1000);

  const facts = (uuid: string): BookmeterFacts | null => {
    const b = books.get(uuid);
    if (!b) return null;
    return {
      book: {
        calibreId: b.id,
        uuid,
        title: b.title,
        authors: b.authors,
        identifiers: b.ids,
        publisher: '講談社',
      } as never,
      input: {
        title: b.title,
        authors: b.authors,
        own: [b.title],
        chosen: {
          series: null,
          ix: null,
          fmt: b.fmt ?? 'light novel',
          calTitle: b.title,
          opfTitle: b.title,
        },
      },
      kind: 'full',
      queryTitle: b.title,
      bookmeter: { hits: b.hits, accepted: { id: b.ids.bookmeter, reason: 'x' } },
      searchRequest: b.search,
      storeTitles: [],
      asin: null,
    };
  };

  const standIn = (): Stage4Analysis =>
    ({
      loadSnapshot: () => undefined,
      snapshotStamp: () => stamp,
      bookmeterSaved: () =>
        [...books.values()]
          .filter((b) => b.ids.bookmeter)
          .map((b) => ({ uuid: b.uuid, calibreId: b.id, saved: b.ids.bookmeter }))
          .sort((a, b) => (a.uuid < b.uuid ? -1 : 1)),
      bookmeterFacts: (_lib: string, uuid: string) => facts(uuid),
      // No choices on the list of two editions (Ids on several books).
      chosenAway: () => () => false,
      // No listing held by another book of the library.
      heldElsewhere: () => () => false,
      snapshotBook: (_lib: string, uuid: string) => {
        const b = books.get(uuid);
        return b
          ? { calibreId: b.id, uuid, title: b.title, authors: b.authors, identifiers: b.ids }
          : null;
      },
    }) as unknown as Stage4Analysis;

  const pass = (scoped = false) =>
    new BookmeterListings({
      scoped,
      db,
      analysis: standIn(),
      queue: q,
      batches: {
        plan: async (_lib: string, o: { analysisId?: string }) => {
          const n = db
            .prepare(
              `UPDATE proposed_changes SET state = 'applied' WHERE analysis_id = ? AND state = 'proposed'`,
            )
            .run(o.analysisId).changes;
          if (!n) return { batch: null, reason: 'Nothing left to write' };
          planned.push(String(o.analysisId));
          return { batch: { id: 'b1' }, reason: null };
        },
      } as never,
      targetLibrary: () => LIB,
      stage4Done: () => true,
      writeWait: () => null,
      referenceFile: () => null,
    });

  const store = (key: string, body: string) => {
    const r = q.enqueue({ site: 'bookmeter', key, url: `https://bookmeter.com/x?${key}` }, null);
    for (;;) {
      const c = q.claim(tick()).requests.find((x) => x.id === r.id);
      if (!c) break;
      q.report(c.id, c.leaseToken, answer(body), clock);
    }
    return r.id;
  };

  /** The fetcher: answers every queued Bookmeter request by its address. */
  const fetchAll = (by: (url: string) => string) => {
    for (let i = 0; i < 50; i++) {
      const got = q.claim(tick()).requests;
      if (!got.length) return;
      for (const c of got) q.report(c.id, c.leaseToken, answer(by(c.url)), clock);
    }
  };

  const runUntil = async (p: BookmeterListings, stop: (phase: string) => boolean) => {
    for (let i = 0; i < 500; i++) {
      if (stop(p.state().progress.phase)) return;
      const r = await p.step();
      if (r === 'idle' || r === 'wait') return;
    }
  };

  const add = (
    b: Omit<Book, 'search' | 'hits'>,
    stored: Parameters<typeof searchPage>[0] | null,
  ) => {
    const page = stored ? searchPage(stored) : null;
    const search = page ? store(`search-jp:${b.title}`, page) : null;
    books.set(b.uuid, { ...b, search, hits: page ? parseBookmeterSearch(page) : [] });
    db.prepare(
      `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, pending, updated_at)
       VALUES (?, ?, ?, 'a1', 0, 'proposed', 0, 0)`,
    ).run(LIB, b.uuid, b.id);
  };

  const rows = () =>
    db
      .prepare('SELECT calibre_uuid AS u, state FROM bookmeter_listing_books ORDER BY calibre_uuid')
      .all() as { u: string; state: string }[];
  const proposals = () =>
    db
      .prepare(
        'SELECT calibre_uuid AS u, old_json, new_json, state, analysis_id FROM proposed_changes ORDER BY calibre_uuid',
      )
      .all() as {
      u: string;
      old_json: string;
      new_json: string;
      state: string;
      analysis_id: string;
    }[];

  /** Each author's listings on Bookmeter, most registered first; served 20 a page. */
  const live: Record<string, Parameters<typeof searchPage>[0]> = {};
  const asked: string[] = [];
  /** Each listing's store list, by its id (a listing not named here is sold by one store). */
  const storeLists: Record<string, string> = {};
  /** Each listing's own page: the publisher it names, by its id (講談社 when not named here). */
  const publishers: Record<string, string> = {};
  const byUrl = (url: string) => {
    const own = /books\/(\d+)$/.exec(url);
    if (own) {
      asked.push(`page:${own[1]}`);
      return `<div class="current-book-detail__publisher">出版社：${publishers[own[1]] ?? '講談社'}</div>`;
    }
    const list = /books\/(\d+)\/external_book_stores/.exec(url);
    if (list) return storeLists[list[1]] ?? '{"resources":[{"id":1,"alphabet_name":"amazon"}]}';
    const au = decodeURIComponent(/author=([^&]*)/.exec(url)?.[1] ?? '');
    const page = Number(/page=(\d+)/.exec(url)?.[1] ?? 1);
    asked.push(`${au}#${page}`);
    return searchPage((live[au] ?? []).slice((page - 1) * 20, page * 20));
  };

  beforeEach(() => {
    dir = makeTempDir('bm-listing-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    const s = getSettings(db).fetch;
    updateSettings(db, {
      fetch: {
        ...s,
        sites: { ...s.sites, bookmeter: { enabled: true, intervalSeconds: 0.25, inFlight: 4 } },
      },
    });
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    books = new Map();
    planned = [];
    stamp = 1;
    for (const k of Object.keys(live)) delete live[k];
    for (const k of Object.keys(storeLists)) delete storeLists[k];
    for (const k of Object.keys(publishers)) delete publishers[k];
    asked.length = 0;
    const au = ['七月 隆文'];
    // a: saved the Kindle listing; only the author's listings show the paperback (page 2).
    add(
      {
        uuid: 'a',
        id: 1,
        title: '庶民サンプル 2',
        authors: ['七月隆文'],
        ids: { bookmeter: '6542818', isbn: '978', amazon_jp: 'B0A' },
      },
      [{ id: '6542818', whole: '庶民サンプル 2 (Kindle版)', authors: au, reg: 18 }],
    );
    live['七月隆文'] = [
      ...Array.from({ length: 20 }, (_, i) => ({
        id: `90${i}`,
        whole: `ぼくは明日、昨日のきみとデートする ${i + 1}`,
        authors: au,
        reg: 9000 - i,
      })),
      { id: '7000001', whole: '庶民サンプル 2 (星海社FICTIONS)', authors: au, reg: 444 },
      { id: '6826860', whole: '庶民サンプル 7', authors: au, reg: 444 },
      // Under every saved count from here: never read (page 3).
      ...Array.from({ length: 18 }, (_, i) => ({
        id: `80${i}`,
        whole: `他の本 ${i}`,
        authors: au,
        reg: 3,
      })),
      { id: '6542818', whole: '庶民サンプル 2 (Kindle版)', authors: au, reg: 2 },
    ];
    // b: already the most registered listing.
    add(
      {
        uuid: 'b',
        id: 2,
        title: '庶民サンプル 7',
        authors: ['七月隆文'],
        ids: { bookmeter: '6826860' },
      },
      [
        { id: '6826860', whole: '庶民サンプル 7', authors: au, reg: 444 },
        { id: '7', whole: '庶民サンプル 7 (Kindle版)', authors: au, reg: 4 },
      ],
    );
    // c: saved to the manga adaptation; the new search finds the novel.
    add(
      {
        uuid: 'c',
        id: 3,
        title: '異世界魔王と召喚少女の奴隷魔術 3',
        authors: ['むらさきゆきや'],
        ids: { bookmeter: '13876810' },
      },
      [
        {
          id: '13876810',
          whole: '異世界魔王と召喚少女の奴隷魔術 3',
          authors: ['福田 直叶,(原作)むらさき ゆきや'],
          reg: 50,
        },
      ],
    );
    live['むらさきゆきや'] = [
      {
        id: '8000',
        whole: '異世界魔王と召喚少女の奴隷魔術 3 (講談社ラノベ文庫)',
        authors: ['むらさき ゆきや'],
        reg: 20,
      },
    ];
    // d: a manga adaptation and no novel anywhere: listed, never changed.
    add(
      {
        uuid: 'd',
        id: 4,
        title: 'ビーストテイマー 9',
        authors: ['作者'],
        ids: { bookmeter: '99' },
      },
      [{ id: '99', whole: 'ビーストテイマー 9', authors: ['漫画家,(原作)作者'], reg: 5 }],
    );
  });

  afterEach(() => db.close());

  it('is cleanup.db v35 or later with its tables, Off by default', async () => {
    expect(CLEANUP_SCHEMA_VERSION).toBeGreaterThanOrEqual(35);
    const p = pass();
    expect(p.state().mode).toBe('off');
    expect(await p.step()).toBe('idle');
  });

  /** The pass and the fetcher in turn until the spot check (or nothing moves). */
  const drive = async (p: BookmeterListings) => {
    for (let i = 0; i < 20 && p.state().progress.phase === 'search'; i++) {
      await runUntil(p, (ph) => ph === 'spot');
      fetchAll(byUrl);
    }
    await runUntil(p, (ph) => ph === 'spot');
  };

  it("reads each author's listings page by page down to the saved counts, decides each book from them, and replaces only the bookmeter id", async () => {
    const p = pass();
    p.setMode('analyse');
    await runUntil(p, () => false);
    expect(p.state().progress.phase).toBe('search');
    // One walk per first author (a and b share 七月隆文).
    expect(p.openSearches(LIB)).toBe(3);
    expect(rows().every((r) => r.state === 'search')).toBe(true);
    await drive(p);
    expect(p.openSearches(LIB)).toBe(0);
    // 七月隆文: page 2's last listing (3) is under the lowest saved count (18): no page 3.
    expect(asked.filter((x) => !x.startsWith('page:')).sort()).toEqual(
      ['七月隆文#1', '七月隆文#2', '作者#1', 'むらさきゆきや#1'].sort(),
    );
    expect(p.state().progress.search).toMatchObject({ authors: 3, walked: 3, pages: 4 });
    expect(rows()).toEqual([
      { u: 'a', state: 'change' },
      { u: 'b', state: 'keep' },
      { u: 'c', state: 'change' },
      { u: 'd', state: 'adaptation' },
    ]);
    const pr = proposals();
    expect(pr.map((x) => x.u)).toEqual(['a', 'c']);
    expect(pr.every((x) => x.analysis_id === listingAnalysisId(1))).toBe(true);
    expect(JSON.parse(pr[0].old_json)).toEqual({
      bookmeter: '6542818',
      isbn: '978',
      amazon_jp: 'B0A',
    });
    expect(JSON.parse(pr[0].new_json)).toEqual({
      bookmeter: '7000001',
      isbn: '978',
      amazon_jp: 'B0A',
    });
    expect(JSON.parse(pr[1].new_json)).toEqual({ bookmeter: '8000' });
    const list = p.listBooks(LIB, 1, 'change', 0, 20);
    expect(list.total).toBe(2);
    expect(list.items[0]).toMatchObject({
      saved: { id: '6542818', registrations: 18, url: 'https://bookmeter.com/books/6542818' },
      pick: { id: '7000001', registrations: 444 },
    });
  });

  it("reads the saved listing's count from the earlier run's own search when no other answer shows it", async () => {
    // e: matched by More Bookmeter coverage; stage 4's search never showed the saved listing, the
    // earlier run's author-field search (key by the decided title) did.
    add(
      {
        uuid: 'e',
        id: 5,
        title: '庶民サンプル 5',
        authors: ['七月隆文'],
        ids: { bookmeter: '555' },
      },
      [],
    );
    store(
      'search-jp-au:七月隆文\n庶民サンプル 5',
      searchPage([
        { id: '555', whole: '庶民サンプル 5 (Kindle版)', authors: ['七月 隆文'], reg: 6 },
      ]),
    );
    live['七月隆文'].splice(20, 0, {
      id: '7000005',
      whole: '庶民サンプル 5 (星海社FICTIONS)',
      authors: ['七月 隆文'],
      reg: 300,
    });
    const p = pass();
    p.setMode('analyse');
    await drive(p);
    expect(rows().find((r) => r.u === 'e')?.state).toBe('change');
    expect(p.listBooks(LIB, 1, 'change', 0, 20).items.find((x) => x.uuid === 'e')).toMatchObject({
      saved: { id: '555', registrations: 6 },
      pick: { id: '7000005', registrations: 300 },
    });
  });

  it('never looks at the user’s identifiers; looks at a saved id the AI check chose like the others', async () => {
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, since, source) VALUES (?, 'a', 'identifiers', 0, 'edit')`,
    ).run(LIB);
    db.prepare(
      `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, state, source, hit_json, updated_at)
       VALUES (?, 'c', 3, 'ready', 'ai', '{"id":"13876810"}', 0)`,
    ).run(LIB);
    const p = pass();
    p.setMode('analyse');
    await runUntil(p, () => false);
    expect(p.openSearches(LIB)).toBe(3);
    expect(rows().filter((r) => r.state !== 'search')).toEqual([{ u: 'a', state: 'yours' }]);
    await drive(p);
    expect(rows().find((r) => r.u === 'c')?.state).toBe('change');
  });

  it('holds a book with another open change, skips one whose saved id changed, and never proposes again after an Undo', async () => {
    const p = pass();
    p.setMode('analyse');
    await drive(p);
    db.prepare(`DELETE FROM proposed_changes`).run();
    db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, 1, 'a', 'identifiers', '{}', '{}', 'x', 'auto', 'proposed', 'other', 0, 0)`,
    ).run(LIB);
    expect(p.proposeOne(LIB, 1, 'a')).toBe('held');
    db.prepare(`DELETE FROM proposed_changes WHERE analysis_id = 'other'`).run();
    books.get('a')!.ids = { ...books.get('a')!.ids, bookmeter: '1' };
    expect(p.proposeOne(LIB, 1, 'a')).toBe('gone');
    books.get('a')!.ids = { ...books.get('a')!.ids, bookmeter: '6542818', honto: '5' };
    // 2026-12-23: a listing a written repair took off the book is never proposed again (another
    // card's applied change, or a repair's Undo, does not count).
    const repairRow = (aid: string, state: string) =>
      db
        .prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, created_at, updated_at)
           VALUES (2, ?, 1, 'a', 'identifiers', '{"bookmeter":"7000001"}', '{}', 'data-repair', 'auto', ?, ?, 0, 0)`,
        )
        .run(LIB, state, aid);
    repairRow('data-repair:1', 'applied');
    expect(p.proposeOne(LIB, 1, 'a')).toBe('gone');
    db.prepare(`DELETE FROM proposed_changes`).run();
    repairRow('data-repair:1', 'undone');
    repairRow('series-links:1', 'applied');
    expect(p.proposeOne(LIB, 1, 'a')).toBe('proposed');
    db.prepare(`DELETE FROM proposed_changes`).run();
    expect(p.proposeOne(LIB, 1, 'a')).toBe('proposed');
    // Made from Calibre's identifiers now: the id added meanwhile stays.
    expect(JSON.parse(proposals()[0].new_json)).toMatchObject({ bookmeter: '7000001', honto: '5' });
    db.prepare(`UPDATE proposed_changes SET state = 'undone'`).run();
    expect(p.proposeOne(LIB, 1, 'a')).toBe('written');
    expect(p.proposeOne(LIB, 2, 'a')).toBe('written');
  });

  // 2026-12-22: a look that leaves nothing to write and nothing waiting stands in for the spot check.
  const yoursIds = (u: string) =>
    db
      .prepare(
        `INSERT INTO user_fields (library_id, calibre_uuid, field, since, source) VALUES (?, ?, 'identifiers', 0, 'edit')`,
      )
      .run(LIB, u);
  const openOther = (u: string) =>
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 1, ?, 'identifiers', '{}', '{}', 'x', 'auto', 'proposed', 'other', 0, 0)`,
      )
      .run(LIB, u);
  const ours = () =>
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE analysis_id LIKE 'bookmeter-listing:%'`,
        )
        .get() as { n: number }
    ).n;
  const lookToEnd = async (p: BookmeterListings) => {
    await drive(p);
    await runUntil(p, (ph) => ph === 'done');
  };

  it('a look that lists nothing can be switched On and approves the rules; nothing is written by it', async () => {
    yoursIds('a');
    yoursIds('c');
    const p = pass();
    p.setMode('analyse');
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    await lookToEnd(p);
    expect(p.state().progress).toMatchObject({ phase: 'done', propose: { proposed: 0, held: 0 } });
    expect(p.emptyLook()).toBe(true);
    expect(p.status(LIB)).toMatchObject({ emptyLook: true, spotPassed: false });
    expect(p.approvedRules()).toBeNull();
    p.setMode('on');
    expect(p.approvedRules()).toBe(BL_RULES_VERSION);
    expect(ours()).toBe(0);
    expect(planned).toEqual([]);
    expect(pass(true).emptyLook()).toBe(false);
    // An On card after a rules change: its next look that lists nothing approves them.
    db.prepare(`UPDATE bookmeter_listing_state SET approved_rules = 1`).run();
    p.again();
    expect(p.emptyLook()).toBe(false);
    await lookToEnd(p);
    expect(p.state().mode).toBe('on');
    expect(p.approvedRules()).toBe(BL_RULES_VERSION);
    expect(ours()).toBe(0);
  });

  it('a look whose only change waits behind another open change is no empty look', async () => {
    yoursIds('c');
    openOther('a');
    const p = pass();
    p.setMode('analyse');
    await lookToEnd(p);
    expect(p.state().progress).toMatchObject({ phase: 'done', propose: { proposed: 0, held: 1 } });
    expect(p.emptyLook()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/spot check/);
    db.prepare(`UPDATE bookmeter_listing_state SET mode = 'on', approved_rules = 1`).run();
    p.again();
    await lookToEnd(p);
    expect(p.approvedRules()).toBe(1);
    expect(ours()).toBe(0);
  });

  it('allows On only with every book of the spot check right, then writes by its own analysis id', async () => {
    const p = pass();
    p.setMode('analyse');
    await drive(p);
    await p.step();
    expect(() => p.setMode('on')).toThrow(/spot check/);
    const spot = p.listSpot(LIB, 1);
    expect(spot.map((s) => s.uuid).sort()).toEqual(['a', 'c']);
    for (const s of spot) p.setVerdict(s.uuid, 'right');
    p.setVerdict(spot[0].uuid, 'wrong');
    expect(() => p.setMode('on')).toThrow(/spot check/);
    p.setVerdict(spot[0].uuid, 'right');
    p.setMode('on');
    for (let i = 0; i < 50 && p.state().progress.phase !== 'done'; i++) await p.step();
    expect(planned).toEqual([listingAnalysisId(1)]);
    expect(proposals().every((x) => x.state === 'applied')).toBe(true);
    expect(() => p.setVerdict(spot[0].uuid, 'wrong')).toThrow(/closed/);
  });

  it('drops the changes of books removed from Calibre before each batch (never pausing stage 4 on them)', async () => {
    const p = pass();
    p.setMode('analyse');
    await drive(p);
    await p.step();
    for (const s of p.listSpot(LIB, 1)) p.setVerdict(s.uuid, 'right');
    // Removed before On (the rebuild finds it gone): its Preview proposal goes too.
    const c = books.get('c')!;
    books.delete('c');
    p.setMode('on');
    for (let i = 0; i < 50 && !p.state().progress.write.rebuilt; i++) await p.step();
    expect(proposals().map((x) => x.u)).toEqual(['a']);
    expect(p.state().progress.propose).toMatchObject({ proposed: 1, removed: 1, gone: 0 });
    // Removed after the rebuild, while the write waits: dropped before the batch is planned.
    books.set('c', c);
    expect(p.proposeOne(LIB, 1, 'c')).toBe('proposed');
    books.delete('a');
    for (let i = 0; i < 50 && p.state().progress.phase !== 'done'; i++) await p.step();
    expect(planned).toEqual([listingAnalysisId(1)]);
    expect(proposals().map((x) => [x.u, x.state])).toEqual([['c', 'applied']]);
    // Counted from the database as it is now, each book once ('c' is back in Calibre).
    expect(p.state().progress.propose).toMatchObject({ proposed: 1, removed: 1, gone: 0, held: 0 });
  });

  it('takes the card counts from the database once for a run rebuilt before (never twice)', async () => {
    const p = pass();
    p.setMode('analyse');
    await drive(p);
    await p.step();
    for (const s of p.listSpot(LIB, 1)) p.setVerdict(s.uuid, 'right');
    p.setMode('on');
    for (let i = 0; i < 50 && !p.state().progress.write.rebuilt; i++) await p.step();
    // As the old code left it: a book gone from Calibre counted as "saved link changed", its
    // Preview proposal still open, the counts never taken from the database.
    db.prepare(
      `UPDATE bookmeter_listing_state SET progress_json = json_set(json_remove(progress_json, '$.write.recounted'), '$.propose.gone', 1, '$.propose.proposed', 1)`,
    ).run();
    books.delete('c');
    for (let i = 0; i < 50 && p.state().progress.phase !== 'done'; i++) await p.step();
    expect(p.state().progress.propose).toMatchObject({ proposed: 1, removed: 1, gone: 0 });
  });

  it("never decides a book from a refused page: asks it again until the author's walk is read", async () => {
    const s0 = getSettings(db).fetch;
    updateSettings(db, { fetch: { ...s0, maxAttempts: 1 } });
    const p = pass();
    p.setMode('analyse');
    await runUntil(p, () => false);
    // Bookmeter refuses every page (busy); the queue backs the site off after each refusal, so
    // the fetcher's clock moves on an hour between claims.
    const refused = new Set<number>();
    for (let i = 0; i < 50 && refused.size < 3; i++) {
      clock += 3600_000;
      for (const c of q.claim(clock).requests) {
        q.report(c.id, c.leaseToken, answer('busy', 503), clock);
        refused.add(c.id);
      }
    }
    expect(refused.size).toBe(3);
    await runUntil(p, () => false);
    expect(p.state().progress.phase).toBe('search');
    expect(rows().every((r) => r.state === 'search')).toBe(true);
    expect(p.state().progress.search).toMatchObject({ failed: 3, answered: 0 });
    expect(p.refusedOpen(LIB)).toBe(3);
    expect(p.openSearches(LIB)).toBe(3);
    // Put back in line with a wait (10 minutes the first time).
    const due = db
      .prepare(`SELECT state, next_at FROM fetch_requests WHERE key LIKE 'author-list:%'`)
      .all() as { state: string; next_at: number }[];
    expect(due.every((r) => r.state === 'queued' && r.next_at > Date.now() + 9 * 60_000)).toBe(
      true,
    );
    expect(refusedWaitMs(1)).toBe(600_000);
    expect(refusedWaitMs(3)).toBe(2_400_000);
    expect(refusedWaitMs(20)).toBe(7_200_000);
    // The wait is over and Bookmeter answers: decided as usual.
    db.prepare(`UPDATE fetch_requests SET next_at = 0 WHERE key LIKE 'author-list:%'`).run();
    clock += 3600_000;
    await drive(p);
    expect(rows()).toEqual([
      { u: 'a', state: 'change' },
      { u: 'b', state: 'keep' },
      { u: 'c', state: 'change' },
      { u: 'd', state: 'adaptation' },
    ]);
    expect(p.refusedOpen(LIB)).toBe(0);
  });

  it('ends a walk Bookmeter answers "not found" for, deciding its books from what was read', async () => {
    const p = pass();
    p.setMode('analyse');
    await runUntil(p, () => false);
    for (let i = 0; i < 50; i++) {
      const got = q.claim(tick()).requests;
      if (!got.length) break;
      for (const c of got)
        q.report(
          c.id,
          c.leaseToken,
          c.url.includes(encodeURIComponent('七月隆文')) ? answer('', 404) : answer(byUrl(c.url)),
          clock,
        );
    }
    await drive(p);
    // a's stored search shows only its saved listing: kept; b too.
    expect(rows()).toEqual([
      { u: 'a', state: 'keep' },
      { u: 'b', state: 'keep' },
      { u: 'c', state: 'change' },
      { u: 'd', state: 'adaptation' },
    ]);
    expect(proposals().map((x) => x.u)).toEqual(['c']);
  });

  it('starts a run made under the old search rules again, by itself', async () => {
    const p = pass();
    p.setMode('analyse');
    await runUntil(p, () => false);
    const st = p.state().progress;
    db.prepare('UPDATE bookmeter_listing_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify({ ...st, searchVersion: 2 }),
      LIB,
    );
    expect(await p.step()).toBe('more');
    expect(p.state().progress).toMatchObject({
      run: 2,
      searchVersion: BL_SEARCH_VERSION,
      phase: 'search',
    });
    expect(BL_SEARCH_VERSION).toBe(3);
    expect(p.state().mode).toBe('analyse');
    await runUntil(p, () => false);
    expect(p.openSearches(LIB)).toBe(3);
  });

  it('puts a revised edition back on its own listing only when that listing’s store list proves it', async () => {
    // Books the card had moved to the earlier edition's listing. e: its own listing is one a
    // reader made (新版 放浪記, 2026-12-22); f: a store sells it; g: nobody read its store list;
    // h: it names another Kindle id than the book's; i: another ISBN than the book's, the one
    // the book got from the listing it leaves (総理の夫 新版); j: another ISBN from nowhere (the
    // book holds 改訂第２版's).
    const dp = (id: string) =>
      `{"resources":[{"id":1,"alphabet_name":"amazon","url":"https://www.amazon.co.jp/dp/${id}/ref=x"}]}`;
    const shelf = (
      uuid: string,
      id: number,
      title: string,
      ids: Record<string, string>,
      lists: { own?: string; plain?: string },
    ) => {
      const author = `著者${uuid}`;
      const [plain, own] = [`${id}001`, `${id}002`];
      const hits = [
        { id: plain, whole: title.replace(/^新版 /, ''), authors: [author], reg: 1751 },
        { id: own, whole: title, authors: [author], reg: 26 },
      ];
      add({ uuid, id, title, authors: [author], ids: { bookmeter: plain, ...ids } }, hits);
      live[author] = hits;
      if (lists.own) store(`stores:${own}`, lists.own);
      if (lists.plain) store(`stores:${plain}`, lists.plain);
    };
    shelf('e', 5, '新版 放浪記', {}, { own: '{"resources":[]}' });
    shelf('f', 6, '新版 ことわざの論理', { amazon_jp: 'B00PMD1IM4' }, { own: dp('4487805031') });
    shelf('g', 7, '新版 天命の暗号', {}, {});
    shelf('h', 8, '新版 エルフ', { amazon_jp: 'B0G4XSTYGG' }, { own: dp('B0H35Q2DZW') });
    shelf(
      'i',
      9,
      '新版 総理の夫',
      { isbn: '9784408553184' },
      { own: dp('4408556289'), plain: dp('4408553182') },
    );
    shelf(
      'j',
      10,
      '新版 中学理科',
      { isbn: '9784046076267' },
      { own: dp('4046047755'), plain: dp('4046012345') },
    );
    const states = () =>
      Object.fromEntries(
        rows()
          .filter((r) => r.u >= 'e')
          .map((r) => [r.u, r.state]),
      );
    const p = pass();
    p.setMode('analyse');
    await drive(p);
    expect(states()).toEqual({
      e: 'keep',
      f: 'change',
      g: 'keep',
      h: 'keep',
      i: 'change',
      j: 'keep',
    });
    expect(JSON.parse(proposals().find((x) => x.u === 'f')!.new_json)).toEqual({
      bookmeter: '6002',
      amazon_jp: 'B00PMD1IM4',
    });
    // g's list was asked for, by the shared key and Bookmeter's own address; nobody waited.
    expect(
      db
        .prepare(`SELECT url FROM fetch_requests WHERE site = 'bookmeter' AND key = 'stores:7002'`)
        .get(),
    ).toEqual({ url: 'https://bookmeter.com/api/v1/books/7002/external_book_stores.json' });
    // Answered since: the next look puts g back; the others stay as they were decided.
    fetchAll(byUrl);
    p.again();
    await drive(p);
    expect(states()).toEqual({
      e: 'keep',
      f: 'change',
      g: 'change',
      h: 'keep',
      i: 'change',
      j: 'keep',
    });
  });

  it('leaves a book on its own publisher’s listing, and waits for the listings’ pages before deciding', async () => {
    // a: the paperback is another publisher's edition; the author has nothing else for the book.
    publishers['6542818'] = 'KADOKAWA';
    publishers['7000001'] = '講談社';
    const p = pass();
    p.setMode('analyse');
    // The author's pages read, the listings' own pages not yet: the book stays open.
    for (let i = 0; i < 20 && !asked.includes('七月隆文#2'); i++) {
      await runUntil(p, (ph) => ph !== 'search');
      if (!asked.includes('七月隆文#2')) fetchAll(byUrl);
    }
    await drive(p);
    expect(asked).toEqual(expect.arrayContaining(['page:6542818', 'page:7000001']));
    expect(rows().find((r) => r.u === 'a')?.state).toBe('keep');
    expect(proposals().map((r) => r.u)).not.toContain('a');
    const d = JSON.parse(
      (
        db
          .prepare(
            `SELECT decision_json AS d FROM bookmeter_listing_books WHERE calibre_uuid = 'a'`,
          )
          .get() as { d: string }
      ).d,
    );
    expect(d.otherPublisher).toMatchObject({ id: '7000001' });
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM bookmeter_listing_waiters').get() as { n: number }).n,
    ).toBe(0);
  });

  it('asks a refused page again and decides the book only from its answer', async () => {
    const p = pass();
    p.setMode('analyse');
    let refused = 0;
    for (let i = 0; i < 40 && p.state().progress.phase === 'search'; i++) {
      await runUntil(p, (ph) => ph !== 'search');
      for (let k = 0; k < 20; k++) {
        const got = q.claim(tick()).requests;
        if (!got.length) break;
        for (const c of got) {
          if (/books\/7000001$/.test(c.url) && refused === 0) {
            refused++;
            db.prepare(
              `UPDATE fetch_requests SET state = 'failed', lease_token = NULL WHERE id = ?`,
            ).run(c.id);
            db.prepare('UPDATE bookmeter_listing_waiters SET ready = 1 WHERE request_id = ?').run(
              c.id,
            );
          } else q.report(c.id, c.leaseToken, answer(byUrl(c.url)), clock);
        }
      }
      if (refused === 1) {
        await runUntil(p, (ph) => ph !== 'search');
        expect(rows().find((r) => r.u === 'a')?.state).toBe('search');
        db.prepare(`UPDATE fetch_requests SET next_at = 0 WHERE state = 'queued'`).run();
        refused++;
      }
    }
    expect(refused).toBe(2);
    expect(rows().find((r) => r.u === 'a')?.state).toBe('change');
  });

  it('looks again from the start: a new run, its unwritten proposals gone, written ones kept', async () => {
    const p = pass();
    p.setMode('analyse');
    await drive(p);
    db.prepare(`UPDATE proposed_changes SET state = 'applied' WHERE calibre_uuid = 'a'`).run();
    p.again();
    expect(p.state().progress.run).toBe(2);
    expect(proposals().map((x) => x.u)).toEqual(['a']);
    expect(rows()).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM bookmeter_author_walks').get()).toEqual({ n: 0 });
  });

  it('reads its polled counts, its waiters and the walks by index', () => {
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((r) => r.detail)
        .join(' | ');
    expect(
      plan(
        `SELECT state, COUNT(*) AS n FROM bookmeter_listing_books INDEXED BY bookmeter_listing_books_state WHERE library_id = 'x' GROUP BY state`,
      ),
    ).toMatch(/COVERING INDEX bookmeter_listing_books_state/);
    expect(
      plan(
        `SELECT w.request_id FROM bookmeter_listing_waiters w JOIN fetch_requests r ON r.id = w.request_id WHERE w.ready = 1 AND w.library_id = 'x' LIMIT 100`,
      ),
    ).toMatch(/bookmeter_listing_waiters_ready/);
    expect(
      plan(
        `SELECT COUNT(*) AS n FROM bookmeter_author_walks INDEXED BY bookmeter_author_walks_state WHERE library_id = 'x' AND state IN ('wait', 'walk')`,
      ),
    ).toMatch(/COVERING INDEX bookmeter_author_walks_state/);
    expect(
      plan(
        `SELECT b.calibre_uuid FROM bookmeter_author_walks w INDEXED BY bookmeter_author_walks_state
         JOIN bookmeter_listing_books b INDEXED BY bookmeter_listing_books_author
           ON b.library_id = w.library_id AND b.author = w.author AND b.state = 'search'
         WHERE w.library_id = 'x' AND w.state = 'done' LIMIT 50`,
      ),
    ).toMatch(/bookmeter_listing_books_author/);
  });

  // ------------------------------------------------------------ one pipeline P3: the daily pass

  /**
   * Bookmeter lists volume 3's paperback on the author's second page. (An author's pages are
   * read once and kept: the listing is there before any pass reads them.)
   */
  const listE = () =>
    live['七月隆文'].splice(22, 0, {
      id: '7000003',
      whole: '庶民サンプル 3 (星海社FICTIONS)',
      authors: ['七月 隆文'],
      reg: 300,
    });
  /** A new volume by 七月隆文, saved to its little-logged Kindle listing. */
  const addE = () => {
    add(
      {
        uuid: 'e',
        id: 5,
        title: '庶民サンプル 3',
        authors: ['七月隆文'],
        ids: { bookmeter: '333', isbn: '979' },
      },
      [{ id: '333', whole: '庶民サンプル 3 (Kindle版)', authors: ['七月 隆文'], reg: 5 }],
    );
    stamp++;
  };
  /** The daily pass and the fetcher in turn until the pass has nothing left to do. */
  const driveDaily = async (p: BookmeterListings) => {
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 500; j++) {
        const r = await p.step();
        if (r === 'idle' || r === 'wait') break;
      }
      const before = asked.length;
      fetchAll(byUrl);
      if (asked.length === before && (await p.step()) === 'idle') return;
    }
  };
  const decisions = (key: string) =>
    db
      .prepare(
        'SELECT calibre_uuid AS u, state, decision_json AS d FROM bookmeter_listing_books WHERE library_id = ? ORDER BY calibre_uuid',
      )
      .all(key) as { u: string; state: string; d: string | null }[];
  const queue = () =>
    db
      .prepare(
        'SELECT calibre_uuid AS u, state, saved_id AS s FROM bookmeter_listing_queue ORDER BY calibre_uuid',
      )
      .all() as { u: string; state: string; s: string | null }[];

  it('the daily pass follows the card: nothing while it is Off', async () => {
    addE();
    const daily = pass(true);
    expect(daily.noteRun(['e'])).toBe(1);
    expect(await daily.step()).toBe('idle');
    expect(decisions(`${LIB}#new`)).toEqual([]);
  });

  it('the daily pass takes in the books the card never looked at, decides them as the card’s whole-library run does, and only lists while the rules are not approved', async () => {
    listE();
    const card = pass();
    card.setMode('analyse');
    await drive(card);
    addE();
    const daily = pass(true);
    // No run handed a book over: the backlog starts the pass by itself.
    expect(daily.backlog(LIB)).toEqual(['e']);
    await driveDaily(daily);
    expect(daily.state().progress.phase).toBe('done');
    // Its own book and the other books of that author (their saved listings set where the
    // author's walk stops); nothing of the other authors.
    const mine = decisions(`${LIB}#new`);
    expect(mine.map((r) => [r.u, r.state])).toEqual([
      ['a', 'change'],
      ['b', 'keep'],
      ['e', 'change'],
    ]);
    // A change is proposed for its own book only, under its own analysis; the card's stay.
    const pr = proposals();
    expect(pr.map((x) => [x.u, x.analysis_id, x.state])).toEqual([
      ['a', listingAnalysisId(1), 'proposed'],
      ['c', listingAnalysisId(1), 'proposed'],
      ['e', 'bookmeter-listing:new:1', 'proposed'],
    ]);
    expect(JSON.parse(pr[2].new_json)).toEqual({ bookmeter: '7000003', isbn: '979' });
    expect(planned).toEqual([]);
    expect(queue()).toEqual([{ u: 'e', state: 'looked', s: '333' }]);
    expect(daily.daily()).toMatchObject({ run: 1, phase: 'done', books: 1, listed: 1, written: 0 });
    // Looked at: no backlog, and no new pass by itself.
    expect(daily.backlog(LIB)).toEqual([]);
    expect(await pass(true).step()).toBe('idle');
    // The card's whole-library run decides every one of those books the same way.
    card.again();
    await drive(card);
    const whole = new Map(decisions(LIB).map((r) => [r.u, r]));
    for (const r of mine) expect(whole.get(r.u), r.u).toEqual(r);
    // ... and withdrew the daily pass's open change (its own run proposes it now).
    expect(proposals().map((x) => [x.u, x.analysis_id])).toEqual([
      ['a', listingAnalysisId(2)],
      ['c', listingAnalysisId(2)],
      ['e', listingAnalysisId(2)],
    ]);
  });

  it('the daily pass writes only while the card is On under the rules its spot check passed', async () => {
    listE();
    const card = pass();
    card.setMode('analyse');
    await drive(card);
    await card.step();
    for (const sp of card.listSpot(LIB, 1)) card.setVerdict(sp.uuid, 'right');
    card.setMode('on');
    expect(card.approvedRules()).toBe(BL_RULES_VERSION);
    await runUntil(card, (ph) => ph === 'done');
    await runUntil(card, (ph) => ph === 'done');
    expect(planned).toEqual([listingAnalysisId(1)]);
    // A deploy with other rules: the approval is of another version, so the pass only lists.
    db.prepare('UPDATE bookmeter_listing_state SET approved_rules = ? WHERE library_id = ?').run(
      BL_RULES_VERSION - 1,
      LIB,
    );
    addE();
    const daily = pass(true);
    expect(daily.noteRun(['e', 'zz-no-such-book'])).toBe(2);
    await driveDaily(daily);
    expect(planned).toEqual([listingAnalysisId(1)]);
    expect(daily.daily()).toMatchObject({ books: 2, listed: 1, written: 0 });
    // Approved again: the listed change is made again and written, by itself.
    db.prepare('UPDATE bookmeter_listing_state SET approved_rules = ? WHERE library_id = ?').run(
      BL_RULES_VERSION,
      LIB,
    );
    await driveDaily(daily);
    await driveDaily(daily);
    expect(planned).toEqual([listingAnalysisId(1), 'bookmeter-listing:new:2']);
    expect(daily.daily()).toMatchObject({ listed: 0, written: 1 });
    expect(daily.state().progress.phase).toBe('done');
    expect(queue().every((r) => r.state === 'looked')).toBe(true);
  });
});
