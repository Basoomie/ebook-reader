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
  pages: number | null = null,
) => listingEdition(b, { title, pages }, stores);

describe('another publisher’s edition', () => {
  it('ミニスカ宇宙海賊 1: KADOKAWA’s file, 朝日ノベルズ’ ISBN', () => {
    const e = judge(
      book({ titles: ['ミニスカ宇宙海賊1'], publishers: ['株式会社ＫＡＤＯＫＡＷＡ'] }),
      'ミニスカ宇宙海賊1 (朝日ノベルズ)',
      { isbn: '9784022738707' },
    );
    expect(e).toContain('朝日新聞出版');
  });

  it('believes the file’s own colophon over Calibre’s publisher (天久鷹央 久遠の檻)', () => {
    const text = '発行者　佐藤隆信　発行所　株式会社新潮社　URL: https://www.shinchosha.co.jp';
    expect(printedHouses(text)).toEqual(['新潮社']);
    const b = book({
      titles: ['久遠の檻 天久鷹央の事件カルテ'],
      publishers: ['実業之日本社'],
      text,
    });
    expect(
      judge(b, '久遠の檻 天久鷹央の事件カルテ (新潮文庫)', { isbn: '9784101802237' }),
    ).toBeNull();
    expect(
      judge({ ...b, text: '' }, '久遠の檻 天久鷹央の事件カルテ (新潮文庫)', {
        isbn: '9784101802237',
      }),
    ).toContain('新潮社');
  });

  it('believes no publisher the file names as the first edition’s (仮面の告白, 新潮文庫)', () => {
    const b = book({
      titles: ['仮面の告白'],
      publishers: ['河出書房'],
      text: 'この作品は昭和二十四年七月河出書房より刊行された。',
    });
    expect(judge(b, '仮面の告白 (新潮文庫)', { isbn: '9784101050010' })).toBeNull();
    expect(judge({ ...b, text: '' }, '仮面の告白 (新潮文庫)', { isbn: '9784101050010' })).toContain(
      '新潮社',
    );
  });

  it('believes no Amazon record of another title (潮騒 on 「潮音 第一巻 (文春e-book)」)', () => {
    const b = book({
      titles: ['潮騒'],
      publishers: ['新潮社'],
      amazonTitle: '潮音　第一巻 (文春e-book)',
    });
    expect(judge(b, '潮騒 (新潮文庫)', { isbn: '9784101050072' })).toBeNull();
  });

  it('says nothing where one publisher sells another’s books (一迅社 under 講談社’s ISBN)', () => {
    const b = book({ titles: ['やがて君になる'], publishers: ['一迅社'] });
    expect(judge(b, 'やがて君になる', { isbn: '9784065000000' })).toBeNull();
  });
});

describe('another edition by its words', () => {
  it('邪魔 新装版: the first edition’s ids are not added', () => {
    const b = book({ titles: ['邪魔（上） 新装版'], publishers: ['講談社'] });
    const e = judge(b, '邪魔(上) (講談社文庫 お 84-3)', { isbn: '9784062739672' });
    expect(e).toContain('another edition');
  });

  it('keeps the edition the file says it was made from (女体リコール 〈新装版〉)', () => {
    const b = book({
      titles: ['女体リコール<新装版>'],
      publishers: ['徳間書店'],
      text: '電子書籍化にあたり徳間文庫『女体リコール』（2004年8月刊）を底本としています。',
    });
    expect(judge(b, '女体リコール (徳間文庫)', { isbn: '9784198921064' })).toBeNull();
    // 空色勾玉 〈新装版〉 was made from the 新装版.
    const sora = book({
      titles: ['空色勾玉〈新装版〉'],
      publishers: ['徳間書店'],
      text: '電子書籍化にあたり、徳間文庫『空色勾玉〈新装版〉』（2024年11月刊）を底本としています。',
    });
    expect(judge(sora, '空色勾玉 (徳間文庫)', { isbn: '9784198931667' })).not.toBeNull();
  });

  it('words on the listing alone prove nothing (パン屋再襲撃 is made from the 新装版)', () => {
    const b = book({
      titles: ['パン屋再襲撃'],
      publishers: ['文藝春秋'],
      amazonTitle: 'パン屋再襲撃 (文春文庫)',
    });
    expect(judge(b, '新装版 パン屋再襲撃 (文春文庫)', { isbn: '9784167502119' })).toBeNull();
    // With another imprint beside them they do (三国志（三）, 吉川英治歴史時代文庫).
    const s = book({
      titles: ['三国志（三）'],
      publishers: ['講談社'],
      amazonTitle: '三国志（三） (吉川英治歴史時代文庫)',
    });
    expect(
      judge(s, '新装版 三国志(三) (講談社文庫 よ 1-25)', { isbn: '9784062761888' }),
    ).not.toBeNull();
  });

  it('a revised edition never takes the earlier edition’s listing (［増補版］神道は…)', () => {
    const b = book({ titles: ['神道はなぜ教えがないのか', '［増補版］神道はなぜ教えがないのか'] });
    expect(judge(b, '神道はなぜ教えがないのか (ベスト新書 395)')).toContain('増補版');
  });

  it('a comic of another edition, cut into other volumes or not', () => {
    const c = book({ titles: ['新装版 クローズ 1'], comic: true, pictures: 262 });
    expect(judge(c, 'クロ-ズ (1) (少年チャンピオン・コミックス)', {}, 194)).toContain(
      'other volumes',
    );
    const k = book({ titles: ['［新装版］崑崙の珠（1）'], comic: true, pictures: 192 });
    const e = judge(k, '崑崙の珠 1 (プリンセスコミックス)', {}, 192);
    expect(e).not.toBeNull();
  });
});

describe('collected editions, previews and free texts', () => {
  it('a 合本版 never takes one volume’s listing', () => {
    const t = '【合本版1-3巻】レベル無限の契約者～神剣とスキルで世界最強～';
    const l = 'レベル無限の契約者~神剣とスキルで世界最強~';
    expect(judge(book({ titles: [t] }), l, { isbn: '9784864725484' })).toContain('one volume');
    // とある英雄達の最終兵器: the listing names the 合本版's own BOOK☆WALKER id.
    const bookwalker = '60ff5a38-156c-4b1f-a940-0bf311333334';
    expect(
      judge(book({ titles: [t], identifiers: { bookwalker } }), l, {
        isbn: '9784864725484',
        bookwalker,
      }),
    ).toBeNull();
  });

  it('上下合本版: neither the whole work’s one-volume listing nor one part’s', () => {
    const b = book({ titles: ['白鳥異伝 【上下合本版】'], publishers: ['徳間書店'] });
    const e = judge(b, '白鳥異伝', { isbn: '9784198605407' });
    expect(e).toContain('collected edition');
    expect(judge(b, '白鳥異伝 上 (徳間文庫)', { isbn: '9784198605407' })).not.toBeNull();
    expect(judge(b, '白鳥異伝(上)', { isbn: '9784198605407' })).not.toBeNull();
  });

  it('nor another 合本版’s (【合本版 1-3】 → 【全7巻 合本版】)', () => {
    const b = book({ titles: ['侍女なのに【合本版 1-3】'] });
    expect(judge(b, '侍女なのに【全7巻 合本版】')).toContain('other volumes');
    expect(judge(b, '侍女なのに【合本版 1-3】')).toBeNull();
  });

  it('a free preview is the book only when the file is one', () => {
    const l = '竜と魔法の空戦記【無料Prelude版】 (GCノベルズ)';
    expect(judge(book({ titles: ['竜と魔法の空戦記'] }), l)).toContain('preview');
    expect(judge(book({ titles: ['竜と魔法の空戦記', l] }), l)).toBeNull();
  });

  it('a 青空文庫 text takes no print ISBN (植物記)', () => {
    const b = book({
      titles: ['植物記'],
      text: '青空文庫作成ファイル：このファイルは、青空文庫（http://www.aozora.gr.jp/）で作られました。',
    });
    expect(judge(b, '植物記 (ちくま学芸文庫 マ 29-2)', { isbn: '9784480091956' })).toContain(
      '青空文庫',
    );
    expect(judge(b, '高瀬舟 (岩波文庫)')).toContain('青空文庫');
    // A publisher's file made from that text keeps the publisher's own listing.
    const own = { ...b, text: `${b.text} 発行所 株式会社岩波書店` };
    expect(judge(own, '高瀬舟 (岩波文庫)')).toBeNull();
    expect(judge(b, '植物記')).toBeNull();
  });

  it('a book that only names 青空文庫 is none of its texts', () => {
    const typed = book({
      titles: ['箱はマのつく水の底！'],
      text: '底本：「宝はマのつく土の中！」角川ビーンズ文庫\n青空文庫ファイル：\nこのファイルはインターネットの図書館、青空文庫（http://www.aozora.gr.jp/）のテキスト形式で作られました。',
    });
    expect(
      judge(typed, '箱はマのつく水の底! (角川ビーンズ文庫)', { isbn: '9784044452162' }),
    ).toBeNull();
    const cites = book({
      titles: ['本当は怖い世界の童謡'],
      text: '参考 http://www.aozora.gr.jp/cards/001529/files/546_21324.html\n発行所　株式会社G.B.',
    });
    expect(judge(cites, '本当は怖い世界の童謡', { isbn: '9784901841962' })).toBeNull();
  });

  it('holds nothing where the file prints the listing’s ISBN', () => {
    const b = book({
      titles: ['邪魔（上） 新装版'],
      text: 'ISBN978-4-06-273967-2',
    });
    expect(judge(b, '邪魔(上) (講談社文庫 お 84-3)', { isbn: '9784062739672' })).toBeNull();
  });
});

describe('a new book’s first lookup through stage 4', () => {
  const LIB = 'L';
  const STORES = { isbn: '9784022738707', honto: '03307890' };
  const HIT = {
    id: '55',
    title: 'ミニスカ宇宙海賊1 (朝日ノベルズ)',
    authors: ['笹本 祐一'],
    pages: 317,
  };
  const run = (o: { publisher: string; isbn?: string; reask?: object }) => {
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
            hits: [HIT],
            accepted: { id: '55', reason: 'the title and an author agree' },
            stores: STORES,
            ...(o.reask
              ? { reask: { at: 0, oneOff: false, phase: 'done', applied: true, ...o.reask } }
              : {}),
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
    const held = a.heldElsewhere(LIB, 'u');
    const out = {
      ids: p!.proposals.find((x) => x.field === 'identifiers')?.new ?? null,
      // What every card asks before it adds an id.
      refused: [
        held('bookmeter', '55'),
        held('isbn', STORES.isbn),
        held('honto', STORES.honto),
        held('honto', '99'),
      ],
      review: a['reaskUnproven'](LIB, b, {
        bookmeter: {
          reask: {
            at: 0,
            oneOff: false,
            phase: 'done',
            hits: [HIT],
            accepted: { id: '55', reason: 'r' },
            stores: {},
          },
        },
        amazon: {},
        ranobedb: {},
        bookwalker: {},
      } as never),
    };
    db.close();
    return out;
  };

  it('ミニスカ宇宙海賊 1: neither 朝日ノベルズ’ link nor its store ids, and no card adds them', () => {
    const r = run({ publisher: '株式会社KADOKAWA' });
    expect(r.ids).toBeNull();
    expect(r.refused).toEqual([true, true, true, false]);
  });

  it('gives 朝日新聞出版’s own file everything, as before', () => {
    const r = run({ publisher: '朝日新聞出版' });
    expect(r.ids).toEqual({ bookmeter: '55', ...STORES });
    expect(r.refused).toEqual([false, false, false, false]);
  });

  it('a match asked again follows the same rule, unless a review marked it right', () => {
    expect(run({ publisher: '株式会社KADOKAWA', reask: {} }).ids).toBeNull();
    const reviewed = { right: true, why: 'read', at: 0 };
    expect(run({ publisher: '株式会社KADOKAWA', reask: { reviewed } }).ids).toEqual({
      bookmeter: '55',
      ...STORES,
    });
    // By title and author alone it would be proven; its label is another publisher's.
    expect(run({ publisher: '株式会社KADOKAWA' }).review).toBe(true);
    expect(run({ publisher: '朝日新聞出版' }).review).toBe(false);
  });
});
