import { describe, expect, it } from 'vitest';
import { bwProofHold } from '../src/cleanup/stage4/bw-proof';
import { comicOfTitleListed, decideStage4 } from '../src/cleanup/stage4/stage4-rules';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';

const AOZORA =
  '青空文庫作成ファイル： このファイルは、インターネットの図書館、青空文庫（http://www.aozora.gr.jp/）で作られました。';

function rec(p: {
  url?: string;
  keywords?: string;
  creators?: string[];
  colophon?: string;
  amazon?: { name: string; role: string }[];
}): RefRecord {
  return {
    calibre: { cal_title: 'x' },
    file: {
      creators: (p.creators ?? []).map((name) => ({ name, role: 'aut' })),
      colophon_text: p.colophon ?? '',
      front_text: '',
    },
    amazon: p.amazon ? { product: { title: 'x', authors: p.amazon } } : null,
    bookwalker: p.url ? { detail: { url: p.url, title: 'x', keywords: p.keywords ?? '' } } : {},
  } as RefRecord;
}

// Real stored pages (japanese-library, read 2026-12-22).
const ID = 'fd7a90b8-f35e-4e9c-9a68-490babd17526';
const URL = `https://bookwalker.jp/de${ID}/`;

describe("rules 39: a BOOK☆WALKER id only when its page is the book's edition", () => {
  it('holds an id whose page was never read (8番出口: a listing id, the page "not found")', () => {
    expect(
      bwProofHold(rec({}), 'de2827d5-6b17-4e77-a54a-38922442f692', {
        authors: [],
        illustrators: null,
      }),
    ).toBe('no page');
    expect(bwProofHold(rec({ url: URL }), 'another-id', { authors: [], illustrators: null })).toBe(
      'no page',
    );
  });

  it("holds 新潮文庫's page on a 青空文庫 file (ヰタ・セクスアリス)", () => {
    const r = rec({
      url: URL,
      keywords:
        'ヰタ・セクスアリス（新潮文庫）,イタセクスアリスシンチョウブンコ,森鴎外,新潮文庫,文芸・小説,電子書籍',
      creators: ['森 鴎外'],
      colophon: AOZORA,
    });
    expect(bwProofHold(r, ID, { authors: ['森 鴎外'], illustrators: null })).toBe('aozora file');
  });

  it('holds a page crediting a translator the file never names (父と子, グーテンベルク21)', () => {
    const r = rec({
      url: URL,
      keywords: '父と子,チチトコ,ツルゲーネフ,工藤精一郎,新潮文庫,文芸・小説,電子書籍',
      creators: ['ツルゲーネフ'],
      colophon: '本デジタルブックに関するお問い合わせは、グーテンベルク21社にお願い致します。',
      amazon: [
        { name: 'ツルゲーネフ', role: '著' },
        { name: '工藤 精一郎', role: '翻訳' },
      ],
    });
    expect(bwProofHold(r, ID, { authors: ['ツルゲーネフ'], illustrators: null })).toBe(
      'other credits',
    );
  });

  it("keeps a light novel's page whose illustrator the book credits", () => {
    const kw =
      '二度転生した少年はＳランク冒険者として平穏に過ごす２,ニドテンセイ,十一屋翠,福きつね,アース・スターノベル,新文芸,電子書籍';
    const r = rec({ url: URL, keywords: kw, creators: ['十一屋 翠'] });
    // Calibre's #illustrator credits the artist.
    expect(bwProofHold(r, ID, { authors: ['十一屋 翠'], illustrators: ['福きつね'] })).toBeNull();
    // Or Amazon's picture credit does.
    const r2 = rec({
      url: URL,
      keywords: kw,
      creators: ['十一屋 翠'],
      amazon: [{ name: '福きつね', role: 'イラスト' }],
    });
    expect(bwProofHold(r2, ID, { authors: ['十一屋 翠'], illustrators: null })).toBeNull();
    // Nobody credits the artist and the file never names them: not proven.
    expect(bwProofHold(r, ID, { authors: ['十一屋 翠'], illustrators: null })).toBe(
      'other credits',
    );
    // The file's own colophon naming the artist is enough.
    const r3 = rec({
      url: URL,
      keywords: kw,
      creators: ['十一屋 翠'],
      colophon: 'イラスト 福きつね',
    });
    expect(bwProofHold(r3, ID, { authors: ['十一屋 翠'], illustrators: null })).toBeNull();
  });

  it("keeps a 青空文庫 file's own 青空文庫 page", () => {
    const r = rec({
      url: URL,
      keywords: '夢十夜,ユメジュウヤ,夏目漱石,青空文庫,文芸・小説,電子書籍',
      creators: ['夏目 漱石'],
      colophon: AOZORA,
    });
    expect(bwProofHold(r, ID, { authors: ['夏目 漱石'], illustrators: null })).toBeNull();
  });
});

describe("rules 39: a picture file on a light novel's Amazon record", () => {
  // 今日から俺はロリのヒモ! (japanese-library 5989): 184 pictures, no text, the novel's record.
  const loli = (comic: boolean): RefRecord =>
    ({
      calibre: { cal_title: '今日から俺はロリのヒモ!', cal_authors: 'Unknown' },
      file: { opf_title: '今日から俺はロリのヒモ!', chars: 2, images: 184, creators: [] },
      amazon: {
        picked_from_search: true,
        product: {
          asin: 'B01KSTEVAW',
          title: '今日から俺はロリのヒモ！ (MF文庫J)',
          authors: [
            { name: '暁雪', role: '著' },
            { name: 'へんりいだ', role: 'イラスト' },
          ],
          breadcrumbs: ['Kindleストア', 'Kindle本', 'ライトノベル'],
        },
        search_candidates: [
          ['B01KSTEVAW', '今日から俺はロリのヒモ！ (MF文庫J)'],
          ...(comic ? [['B08NXBVF7P', '今日から俺はロリのヒモ! コミック 全4巻セット']] : []),
        ],
      },
      bookwalker: {},
    }) as unknown as RefRecord;

  it('reads a comic of the same work in the search results', () => {
    expect(comicOfTitleListed(loli(true), '今日から俺はロリのヒモ！ (MF文庫J)')).toBe(true);
    expect(comicOfTitleListed(loli(false), '今日から俺はロリのヒモ！ (MF文庫J)')).toBe(false);
    const bw = {
      ...loli(false),
      bookwalker: {
        search_candidates: [['u', '今日から俺はロリのヒモ！（ヤングチャンピオン烈コミックス）']],
      },
    } as unknown as RefRecord;
    expect(comicOfTitleListed(bw, '今日から俺はロリのヒモ！ (MF文庫J)')).toBe(true);
    // Another work's comic says nothing.
    const other = {
      ...loli(false),
      amazon: {
        ...loli(false).amazon,
        search_candidates: [['a', 'ロリのヒモ外伝 (MFコミックス)']],
      },
    } as unknown as RefRecord;
    expect(comicOfTitleListed(other, '今日から俺はロリのヒモ！ (MF文庫J)')).toBe(false);
  });

  it('marks the book where a comic is listed; the decision itself stays as it was', () => {
    const held = decideStage4(loli(true));
    expect(held.values.fmt).toBe('image-only');
    // Unchanged, so the models' answers combine with the rules as before (a rules format made
    // unsure let both models' 「light novel」 become automatic on the manga).
    expect(held.auto.fmt).toBe(true);
    expect(held.trace.comicListed).toBe(true);
    const plain = decideStage4(loli(false));
    expect(plain.values.fmt).toBe('image-only');
    expect(plain.auto.fmt).toBe(true);
    expect(plain.trace.comicListed).toBeUndefined();
  });
});
