import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';
import { makeTempDir } from './helpers/spawn-server';
import {
  listingEdition,
  printedHouses,
  type ListingEditionBook,
} from '../src/cleanup/stage4/listing-edition';
import type { StoreIds } from '../src/cleanup/stage4/store-links';

// Real books, listings and store ids (japanese-library and manga-library, 2026-12-23).
const book = (p: Partial<ListingEditionBook> & { titles: string[] }): ListingEditionBook => ({
  authors: [],
  publishers: [],
  amazonTitle: null,
  identifiers: {},
  comic: false,
  text: '',
  pictures: null,
  ...p,
});
const judge = (
  b: ListingEditionBook,
  title: string,
  stores: StoreIds = {},
  more: { pages?: number; isbnCredits?: string[] } = {},
) =>
  listingEdition(
    b,
    { title, pages: more.pages ?? null, isbnCredits: more.isbnCredits ?? null },
    stores,
  );
const NONE = { link: null, ids: null };

describe('another publisher’s edition: the link stays, its store ids are not added', () => {
  it('ミニスカ宇宙海賊 1: KADOKAWA’s file, 朝日ノベルズ’ ISBN', () => {
    const e = judge(
      book({ titles: ['ミニスカ宇宙海賊1'], publishers: ['株式会社ＫＡＤＯＫＡＷＡ'] }),
      'ミニスカ宇宙海賊1 (朝日ノベルズ)',
      { isbn: '9784022738707' },
    );
    expect(e.link).toBeNull();
    expect(e.ids).toContain('朝日新聞出版');
  });

  it('believes the file’s own colophon over Calibre’s publisher (天久鷹央 久遠の檻)', () => {
    const text = '発行者　佐藤隆信　発行所　株式会社新潮社　URL: https://www.shinchosha.co.jp';
    expect(printedHouses(text)).toEqual(['新潮社']);
    const b = book({
      titles: ['久遠の檻 天久鷹央の事件カルテ'],
      publishers: ['実業之日本社'],
      text,
    });
    expect(judge(b, '久遠の檻 天久鷹央の事件カルテ (新潮文庫)', { isbn: '9784101802237' })).toEqual(
      NONE,
    );
    expect(
      judge({ ...b, text: '' }, '久遠の檻 天久鷹央の事件カルテ (新潮文庫)', {
        isbn: '9784101802237',
      }).ids,
    ).toContain('新潮社');
  });

  it('believes no Amazon record of another title (潮騒 on 「潮音 第一巻 (文春e-book)」)', () => {
    const b = book({
      titles: ['潮騒'],
      publishers: ['新潮社'],
      amazonTitle: '潮音　第一巻 (文春e-book)',
    });
    expect(judge(b, '潮騒 (新潮文庫)', { isbn: '9784101050072' })).toEqual(NONE);
  });

  it('says nothing where one publisher sells another’s books (一迅社 under 講談社’s ISBN)', () => {
    const b = book({ titles: ['やがて君になる'], publishers: ['一迅社'] });
    expect(judge(b, 'やがて君になる', { isbn: '9784065000000' })).toEqual(NONE);
  });

  it('drops the link too when the ISBN is another translator’s text (東方見聞録)', () => {
    const b = book({
      titles: ['東方見聞録'],
      authors: ['マルコ・ポーロ', '長澤和俊'],
      text: '角川ソフィア文庫『東方見聞録』 発行 株式会社KADOKAWA',
    });
    const credits = ['Polo, Marco, 1254-1323?', '青木, 富太郎, 1908-1988'];
    const e = judge(
      b,
      '東方見聞録 (世界探検全集)',
      { isbn: '9784309711812' },
      { isbnCredits: credits },
    );
    expect(e.link).toContain('another translator');
    // The same translator under another publisher: the link stays.
    const same = judge(
      { ...b, authors: ['マルコ・ポーロ', '青木富太郎'] },
      '東方見聞録 (世界探検全集)',
      { isbn: '9784309711812' },
      { isbnCredits: credits },
    );
    expect(same.link).toBeNull();
    expect(same.ids).toContain('河出書房新社');
  });

  it('knows a translator in old and new kanji, and past an afterword', () => {
    // O嬢の物語: 澁澤龍彦 in both editions, 渋沢, 竜彦 in openBD's record.
    const o = judge(
      book({
        titles: ['O嬢の物語'],
        authors: ['ポーリーヌ・レアージュ', '澁澤龍彦'],
        text: '発行所　株式会社角川書店　http://www.kadokawa.co.jp/',
      }),
      'O嬢の物語 (河出文庫 レ 1-1)',
      { isbn: '9784309461052' },
      { isbnCredits: ['Réage, Pauline, 1907-1998', '渋沢, 竜彦, 1928-1987'] },
    );
    expect(o.link).toBeNull();
    expect(o.ids).toContain('河出書房新社');
    // 未来のイヴ: 高野優's translation, whose afterword names 斎藤磯雄's.
    const eve = judge(
      book({
        titles: ['未来のイヴ'],
        authors: ['ヴィリエ・ド・リラダン'],
        publishers: ['光文社'],
        text: '渡辺一夫、齋藤磯雄両氏による既訳を原作と対照させながら読むといい。\nヴィリエ・ド・リラダン／高野優［訳］\n',
      }),
      '未来のイヴ (創元ライブラリ)',
      { isbn: '9784488070045' },
      { isbnCredits: ["Villiers de L'Isle-Adam, Auguste, 1838-1889", '斎藤, 磯雄, 1912-1985'] },
    );
    expect(eve.link).toContain('another translator');
  });
});

describe('another edition by its words', () => {
  it('邪魔 新装版: the first edition’s ids are not added', () => {
    const b = book({ titles: ['邪魔（上） 新装版'], publishers: ['講談社'] });
    const e = judge(b, '邪魔(上) (講談社文庫 お 84-3)', { isbn: '9784062739672' });
    expect(e.link).toBeNull();
    expect(e.ids).toContain('another edition');
  });

  it('keeps the edition the file says it was made from (女体リコール 〈新装版〉)', () => {
    const b = book({
      titles: ['女体リコール<新装版>'],
      publishers: ['徳間書店'],
      text: '電子書籍化にあたり徳間文庫『女体リコール』（2004年8月刊）を底本としています。',
    });
    expect(judge(b, '女体リコール (徳間文庫)', { isbn: '9784198921064' })).toEqual(NONE);
    // 空色勾玉 〈新装版〉 was made from the 新装版.
    const sora = book({
      titles: ['空色勾玉〈新装版〉'],
      publishers: ['徳間書店'],
      text: '電子書籍化にあたり、徳間文庫『空色勾玉〈新装版〉』（2024年11月刊）を底本としています。',
    });
    expect(judge(sora, '空色勾玉 (徳間文庫)', { isbn: '9784198931667' }).ids).not.toBeNull();
  });

  it('words on the listing alone prove nothing (パン屋再襲撃 is made from the 新装版)', () => {
    const b = book({
      titles: ['パン屋再襲撃'],
      publishers: ['文藝春秋'],
      amazonTitle: 'パン屋再襲撃 (文春文庫)',
    });
    expect(judge(b, '新装版 パン屋再襲撃 (文春文庫)', { isbn: '9784167502119' })).toEqual(NONE);
    // With another imprint beside them they do (三国志（三）, 吉川英治歴史時代文庫).
    const s = book({
      titles: ['三国志（三）'],
      publishers: ['講談社'],
      amazonTitle: '三国志（三） (吉川英治歴史時代文庫)',
    });
    expect(
      judge(s, '新装版 三国志(三) (講談社文庫 よ 1-25)', { isbn: '9784062761888' }).ids,
    ).not.toBeNull();
  });

  it('a revised edition never takes the earlier edition’s listing (［増補版］神道は…)', () => {
    const b = book({ titles: ['神道はなぜ教えがないのか', '［増補版］神道はなぜ教えがないのか'] });
    expect(judge(b, '神道はなぜ教えがないのか (ベスト新書 395)').link).toContain('増補版');
  });

  it('a comic cut into other volumes loses the link, the same cut keeps it', () => {
    const c = book({ titles: ['新装版 クローズ 1'], comic: true, pictures: 262 });
    expect(
      judge(c, 'クロ-ズ (1) (少年チャンピオン・コミックス)', {}, { pages: 194 }).link,
    ).toContain('other volumes');
    const k = book({ titles: ['［新装版］崑崙の珠（1）'], comic: true, pictures: 192 });
    const e = judge(k, '崑崙の珠 1 (プリンセスコミックス)', {}, { pages: 192 });
    expect(e.link).toBeNull();
    expect(e.ids).not.toBeNull();
  });
});

describe('collected editions, previews and free texts', () => {
  it('a 合本版 never takes one volume’s listing', () => {
    const t = '【合本版1-3巻】レベル無限の契約者～神剣とスキルで世界最強～';
    const l = 'レベル無限の契約者~神剣とスキルで世界最強~';
    expect(judge(book({ titles: [t] }), l, { isbn: '9784864725484' }).link).toContain('one volume');
    // とある英雄達の最終兵器: the listing names the 合本版's own BOOK☆WALKER id.
    const bookwalker = '60ff5a38-156c-4b1f-a940-0bf311333334';
    expect(
      judge(book({ titles: [t], identifiers: { bookwalker } }), l, {
        isbn: '9784864725484',
        bookwalker,
      }),
    ).toEqual(NONE);
  });

  it('上下合本版: the whole work’s one-volume listing keeps the link, one part’s does not', () => {
    const b = book({ titles: ['白鳥異伝 【上下合本版】'], publishers: ['徳間書店'] });
    const e = judge(b, '白鳥異伝', { isbn: '9784198605407' });
    expect(e.link).toBeNull();
    expect(e.ids).toContain('whole work');
    expect(judge(b, '白鳥異伝 上 (徳間文庫)', { isbn: '9784198605407' }).link).not.toBeNull();
    expect(judge(b, '白鳥異伝(上)', { isbn: '9784198605407' }).link).not.toBeNull();
  });

  it('nor another 合本版’s (【合本版 1-3】 → 【全7巻 合本版】)', () => {
    const b = book({ titles: ['侍女なのに【合本版 1-3】'] });
    expect(judge(b, '侍女なのに【全7巻 合本版】').link).toContain('other volumes');
    expect(judge(b, '侍女なのに【合本版 1-3】')).toEqual(NONE);
  });

  it('a free preview is the book only when the file is one', () => {
    const l = '竜と魔法の空戦記【無料Prelude版】 (GCノベルズ)';
    expect(judge(book({ titles: ['竜と魔法の空戦記'] }), l).link).toContain('preview');
    expect(judge(book({ titles: ['竜と魔法の空戦記', l] }), l)).toEqual(NONE);
  });

  it('a 青空文庫 text takes no print ISBN (植物記)', () => {
    const b = book({
      titles: ['植物記'],
      text: '青空文庫作成ファイル：このファイルは、青空文庫（http://www.aozora.gr.jp/）で作られました。',
    });
    expect(judge(b, '植物記 (ちくま学芸文庫 マ 29-2)', { isbn: '9784480091956' }).ids).toContain(
      '青空文庫',
    );
    expect(judge(b, '植物記')).toEqual(NONE);
  });

  it('holds nothing where the file prints the listing’s ISBN', () => {
    const b = book({
      titles: ['邪魔（上） 新装版'],
      text: 'ISBN978-4-06-273967-2',
    });
    expect(judge(b, '邪魔(上) (講談社文庫 お 84-3)', { isbn: '9784062739672' })).toEqual(NONE);
  });
});

describe('a new book’s first lookup through stage 4', () => {
  const LIB = 'L';
  const STORES = { isbn: '9784022738707', honto: '03307890' };
  const run = (o: { publisher: string; isbn?: string; reask?: boolean }) => {
    const s = initCleanupDatabase(makeTempDir('listing-edition'));
    if (!s.ok) throw new Error(s.error);
    const db = s.db;
    const put = db.prepare(
      'INSERT INTO evidence_records (library_id, calibre_uuid, kind, version, data, created_at) VALUES (?, ?, ?, 1, ?, 0)',
    );
    const title = 'ミニスカ宇宙海賊1';
    put.run(
      LIB,
      'u',
      'reffile',
      gzipSync(
        JSON.stringify({ file: { opf_title: title, creators: [], chars: 100000, images: 0 } }),
      ),
    );
    put.run(
      LIB,
      'u',
      'online',
      gzipSync(
        JSON.stringify({
          amazon: {},
          ranobedb: {},
          bookwalker: {},
          bookmeter: {
            hits: [
              {
                id: '55',
                title: 'ミニスカ宇宙海賊1 (朝日ノベルズ)',
                authors: ['笹本 祐一'],
                pages: 317,
              },
            ],
            accepted: { id: '55', reason: 'the title and an author agree' },
            stores: STORES,
            ...(o.reask ? { reask: { at: 0, oneOff: false, phase: 'done', applied: true } } : {}),
          },
          cover: null,
          requests: {},
          open: [],
        }),
      ),
    );
    const a = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: null as never,
      calibreDir: '',
      cacheDir: '',
      dbDir: null,
      queue: null as never,
    });
    const b: Stage2Book = {
      calibreId: 1,
      uuid: 'u',
      title,
      titleSort: title,
      authors: ['笹本祐一'],
      authorSort: null,
      tags: [],
      hasCover: true,
      path: 'x',
      filePath: 'x.epub',
      lastModified: null,
      identifiers: o.isbn ? { isbn: o.isbn } : {},
      publisher: o.publisher,
      languages: ['jpn'],
      illustrators: [],
    };
    // The book as the snapshot of Calibre gives it.
    Object.assign(a, { byUuid: new Map([['u', b]]), loadSnapshot: () => ({ books: new Map() }) });
    const p = a.proposalsFor({ libraryId: LIB } as never, 'u', getSettings(db), null);
    const ids = p!.proposals.find((x) => x.field === 'identifiers')!;
    const held = a.heldElsewhere(LIB, 'u');
    const out = {
      ids: ids.new,
      evidence: ids.evidence as { heldListing?: { ids: Record<string, string> } },
      refused: [held('isbn', STORES.isbn), held('honto', STORES.honto), held('isbn', '9784041')],
    };
    db.close();
    return out;
  };

  it('gives KADOKAWA’s file the link and not 朝日ノベルズ’ ids, and no other card adds them', () => {
    const r = run({ publisher: '株式会社KADOKAWA' });
    expect(r.ids).toEqual({ bookmeter: '55' });
    expect(r.evidence.heldListing?.ids).toEqual(STORES);
    expect(r.refused).toEqual([true, true, false]);
  });

  it('gives 朝日新聞出版’s own file everything, as before', () => {
    const r = run({ publisher: '朝日新聞出版' });
    expect(r.ids).toEqual({ bookmeter: '55', ...STORES });
    expect(r.evidence.heldListing).toBeUndefined();
    expect(r.refused).toEqual([false, false, false]);
  });

  it('leaves a match asked again, proven or reviewed, alone', () => {
    const r = run({ publisher: '株式会社KADOKAWA', reask: true });
    expect(r.ids).toEqual({ bookmeter: '55', ...STORES });
  });
});
