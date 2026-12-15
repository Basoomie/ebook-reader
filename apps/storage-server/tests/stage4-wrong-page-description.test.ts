// A description the cleanup wrote from a BOOK☆WALKER page later proven another author's book of
// the same title is replaced automatically by the one of the book's own Amazon record (the user,
// 2026-12-15: "fix the bug automatically"). Measured on the copies of 2026-12-15: 35 books hold
// such a description. The case is 浮雲 (二葉亭四迷), whose page was 林芙美子's 浮雲.
import { describe, expect, it } from 'vitest';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

const WRONG =
  '第二次大戦下、義弟との不倫な関係を逃れ仏印に渡ったゆき子は、農林研究所員富岡と出会う。一見冷酷な富岡は女を引きつける男だった。本国の妻との関係を知りつつ、ゆき子は富岡に溺れる。';
const OWN =
  '人間いかに生くべきかを自問し、明治の激動期を生き急いだ先覚者二葉亭四迷の代表的な長編小説。叔父夫婦の家に下宿し官吏として働いていた主人公・文三が免職となってからの数日を描いた作品。';
const PAGE = 'https://bookwalker.jp/de0a2dec60-e907-4053-8265-e1956caef712/';

const book: Stage2Book = {
  calibreId: 59596,
  uuid: 'u1',
  title: '浮雲',
  titleSort: null,
  authors: ['二葉亭四迷'],
  authorSort: null,
  tags: [],
  hasCover: false,
  path: 'a/b (1)',
  filePath: 'a/b (1)/b.epub',
  lastModified: null,
  identifiers: {},
  publisher: null,
  languages: [],
  illustrators: [],
};
const record = (o: {
  amazonAuthors?: string[];
  /** The page stage 4 holds now (read after the wrong one), in place of an Amazon record. */
  ownPage?: { keywords: string };
  otherAuthor?: { url: string; description: string | null; form?: 'comic' | 'text' } | null;
  amazonTitle?: string;
  textAside?: boolean;
}) =>
  ({
    calibre: { cal_title: '浮雲', cal_authors: '二葉亭四迷' },
    file: { opf_title: '浮雲' },
    amazon: o.ownPage
      ? {}
      : {
          product: {
            title: o.amazonTitle ?? '浮雲 (新潮文庫)',
            authors: (o.amazonAuthors ?? ['二葉亭 四迷']).map((name) => ({ name, role: '著' })),
            description: OWN,
          },
          picked_from_search: false,
        },
    ranobedb: {},
    bookwalker: {
      ...(o.ownPage
        ? { detail: { title: '浮雲', description: OWN, keywords: o.ownPage.keywords } }
        : {}),
      ...(o.otherAuthor === null
        ? {}
        : { other_author: o.otherAuthor ?? { url: PAGE, description: WRONG } }),
      ...(o.textAside ? { text_aside: PAGE } : {}),
    },
  }) as unknown as RefRecord;
const decision = {
  values: { t: '浮雲', au: ['二葉亭四迷'], il: [], se: null, ix: null, fmt: 'novel', kind: 'full' },
  auto: { t: true, au: true, il: true, se: true, ix: true, fmt: true, kind: true },
  numberGuess: null,
  amazonRejected: null,
  kindMarker: null,
  trace: {
    amazonIdentified: true,
    amazonByAsin: true,
    ranobedbIdentified: false,
    amazon: {},
    cleaned: { file: '', amazon: null, ranobedb: null, bookwalker: null },
    colophonIllustrators: [],
    imprints: [],
  },
} as unknown as Stage4Decision;
const run = (r: RefRecord, comments: string, written: string | null = comments) =>
  proposeStage4({
    book,
    extras: { comments, series: null, seriesIndex: null } as never,
    record: r,
    decision,
    bookmeter: null,
    natively: null,
    readings: new Map(),
    cover: null,
    applied: new Map<string, unknown>(written === null ? [] : [['description', written]]),
    sameDistance: 5,
    smallCoverPx: 800,
    ai: null,
    seriesSpelling: new Map(),
  } as Parameters<typeof proposeStage4>[0]).find((p) => p.field === 'description');

describe('a description written from another author’s BOOK☆WALKER page', () => {
  it('is replaced automatically by the book’s own Amazon description', () => {
    const p = run(record({}), WRONG);
    expect(p).toMatchObject({ old: WRONG, new: OWN, class: 'auto', reason: null });
    expect(p?.evidence).toMatchObject({ wrongPage: PAGE });
  });

  it('also on a book marked as one whose page was set aside', () => {
    expect(run(record({ textAside: true }), WRONG)).toMatchObject({ new: OWN, class: 'auto' });
  });

  it('stays in review when the page was not proven another author’s', () => {
    expect(run(record({ otherAuthor: null }), WRONG)).toMatchObject({
      class: 'review',
      reason: 'Would replace a value the cleanup wrote',
    });
  });

  it('stays in review when Calibre’s description is not that page’s text', () => {
    const mine = '明治の青年文三の物語。言文一致で書かれた日本近代小説の始まりとされる作品である。';
    expect(run(record({}), mine)).toMatchObject({
      class: 'review',
      reason: 'Would replace a value the cleanup wrote',
    });
  });

  it('is not offered at all when the Amazon record names another author too', () => {
    // ギフテッド (鈴木涼美): its Amazon record is 藤野恵美's book of the same title.
    expect(run(record({ amazonAuthors: ['林 芙美子'] }), WRONG)).toBeUndefined();
    expect(run(record({ amazonAuthors: ['林 芙美子'] }), '', null)).toBeUndefined();
  });

  it('is replaced by the text of the book’s own BOOK☆WALKER page, read since', () => {
    // 父と子 (ツルゲーネフ): the page stage 4 holds now is the book's, its keywords name the author.
    const p = run(record({ ownPage: { keywords: '浮雲,ウキグモ,二葉亭四迷,新潮文庫' } }), WRONG);
    expect(p).toMatchObject({ new: OWN, class: 'auto', source: 'bookwalker' });
    expect(run(record({ ownPage: { keywords: '浮雲,ウキグモ,新潮文庫' } }), WRONG)).toMatchObject({
      class: 'review',
    });
  });

  it('a page without a description proves nothing', () => {
    expect(run(record({ otherAuthor: { url: PAGE, description: null } }), WRONG)).toMatchObject({
      class: 'review',
    });
  });

  it('the manga’s page on the novel: replaced only by a record of the novel', () => {
    const comic = { url: PAGE, description: WRONG, form: 'comic' as const };
    // The Amazon record is the novel's (a 文庫 label).
    expect(run(record({ otherAuthor: comic }), WRONG)).toMatchObject({ new: OWN, class: 'auto' });
    // The Amazon record is the manga's too: its text is the other form's again, not offered.
    expect(
      run(record({ otherAuthor: comic, amazonTitle: '浮雲 (ビッグコミックス)' }), WRONG),
    ).toBeUndefined();
    // A record whose form its title doesn't say: left to the user.
    expect(run(record({ otherAuthor: comic, amazonTitle: '浮雲' }), WRONG)).toMatchObject({
      class: 'review',
    });
    // The page stage 4 holds now must be filed as the novel.
    expect(
      run(
        record({
          otherAuthor: comic,
          ownPage: { keywords: '浮雲,ウキグモ,二葉亭四迷,新潮文庫,文芸・小説,電子書籍' },
        }),
        WRONG,
      ),
    ).toMatchObject({ class: 'auto' });
    expect(
      run(
        record({
          otherAuthor: comic,
          ownPage: { keywords: '浮雲,ウキグモ,二葉亭四迷,ビッグコミックス,マンガ,電子書籍' },
        }),
        WRONG,
      ),
    ).toMatchObject({ class: 'review' });
  });
});
