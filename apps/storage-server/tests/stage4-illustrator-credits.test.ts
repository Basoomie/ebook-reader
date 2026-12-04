/**
 * Rules 27 (2026-12-03, `.tmp-e2e/s4rules/report.md`): a manga's illustrator only from a record
 * crediting that person with the book's pictures, illustrators the cleanup wrote that the book's
 * own credits prove wrong taken off, design-only credits never an illustrator; GA文庫's
 * キャラクター原案 on a novel unchanged.
 */
import { describe, expect, it } from 'vitest';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import { decideStage4, type Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import {
  creditedAsNone,
  designOnly,
  illustratorBacked,
} from '../src/cleanup/stage4/illustrator-credits';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

type Credit = { role: string; name: string };

const rec = (o: {
  title: string;
  kind: 'manga' | 'novel';
  amazon: Credit[];
  bw?: Credit[];
}): RefRecord =>
  ({
    calibre: { cal_title: o.title, cal_authors: '', cal_tags: '', has_cover: 1 },
    file: {
      opf_title: o.title,
      creators: [],
      chars: o.kind === 'manga' ? 0 : 120000,
      images: o.kind === 'manga' ? 180 : 3,
      front_text: '',
      colophon_text: '',
    },
    amazon: {
      product: {
        title: o.title,
        asin: 'B07AAAAAAA',
        authors: o.amazon,
        series: '',
        breadcrumbs:
          o.kind === 'manga'
            ? ['Kindleストア', 'Kindle本', 'マンガ', '青年マンガ']
            : ['Kindleストア', 'Kindle本', 'ライトノベル'],
        rank_categories: [],
      },
      picked_from_search: false,
    },
    ranobedb: {},
    bookwalker: o.bw
      ? { detail: { title: o.title, keywords: '', credits: o.bw } }
      : { detail: null },
    ndl: null,
  }) as unknown as RefRecord;

const book = (o: Partial<Stage2Book> & { title: string }): Stage2Book => ({
  calibreId: 1,
  uuid: 'u1',
  titleSort: null,
  authors: [],
  authorSort: null,
  tags: [],
  hasCover: true,
  path: 'a/b (1)',
  filePath: 'a/b (1)/b.epub',
  lastModified: null,
  identifiers: {},
  publisher: null,
  languages: [],
  illustrators: [],
  ...o,
});

const propose = (
  b: Stage2Book,
  r: RefRecord,
  d: Stage4Decision,
  applied: [string, unknown][] = [],
) =>
  proposeStage4({
    book: b,
    extras: { series: null, seriesIndex: null, comments: null } as never,
    record: r,
    decision: d,
    bookmeter: null,
    natively: null,
    readings: new Map(),
    cover: null,
    applied: new Map(applied),
    sameDistance: 5,
    smallCoverPx: 800,
    ai: { asked: false } as never,
  });
const fieldOf = (ps: ReturnType<typeof propose>, f: string) => ps.find((p) => p.field === f);
/** The decided format as stage 4 confirms it (the rules' own: Amazon's menu path). */
const sure = (d: Stage4Decision, fmt: 'manga' | 'novel') => {
  d.values.fmt = fmt;
  d.auto.fmt = true;
  return d;
};

describe('the helpers', () => {
  const bw: Credit[] = [
    { role: '漫画', name: '糸杉柾宏' },
    { role: '原作', name: 'まじかり' },
    { role: 'キャラクター原案', name: 'まくわうに' },
  ];
  it("キャラクター原案 on a manga's own page is credited as neither", () => {
    expect(creditedAsNone('まくわうに', bw)).toBe(true);
    expect(creditedAsNone('糸杉柾宏', bw)).toBe(false);
    // A page with no manga author role is no manga's page (GA文庫's novel: 著 and キャラクター原案).
    expect(
      creditedAsNone('かれい', [
        { role: '著', name: '白鳥士郎' },
        { role: 'キャラクター原案', name: 'かれい' },
      ]),
    ).toBe(false);
  });
  it('design roles alone are no illustrator; イラスト／メカデザイン is', () => {
    const e: Credit[] = [
      { role: 'イラスト／メカデザイン', name: 'みことあけみ' },
      { role: 'メカデザイン', name: '汐山このむ' },
      { role: 'キャラクターデザイン', name: 'X' },
    ];
    expect(designOnly('汐山このむ', e)).toBe(true);
    expect(designOnly('みことあけみ', e)).toBe(false);
    expect(designOnly('X', e)).toBe(false);
  });
  it("a record backs an illustrator only by crediting the book's pictures", () => {
    const r = rec({
      title: '氷結令嬢 1',
      kind: 'manga',
      amazon: [
        { name: '作画者', role: '著' },
        { name: 'Bcoca', role: 'イラスト' },
      ],
    });
    const d = sure(decideStage4(r), 'manga');
    d.trace.amazonIdentified = true;
    expect(illustratorBacked('Bcoca', r, d, 'manga')).toBe(true);
    expect(illustratorBacked('作画者', r, d, 'manga')).toBe(false);
  });
});

describe('a manga: illustrators the cleanup wrote that its credits prove wrong', () => {
  it("寝取り魔法使いの冒険: the novel's キャラクター原案 taken off, also over the written value", () => {
    const title = '寝取り魔法使いの冒険 2';
    const r = rec({
      title,
      kind: 'manga',
      amazon: [
        { name: '糸杉柾宏', role: '著' },
        { name: 'まじかり', role: '著' },
      ],
      bw: [
        { role: '漫画', name: '糸杉柾宏' },
        { role: '原作', name: 'まじかり' },
        { role: 'キャラクター原案', name: 'まくわうに' },
      ],
    });
    const d = sure(decideStage4(r), 'manga');
    const b = book({ title, authors: ['糸杉柾宏', 'まじかり'], illustrators: ['まくわうに'] });
    const il = fieldOf(propose(b, r, d, [['illustrator', ['まくわうに']]]), 'illustrator');
    expect(il).toMatchObject({ class: 'auto', new: [], source: 'manga-credits' });
    // Not written by the cleanup: never removed by this rule (absence still holds it).
    const own = fieldOf(propose(b, r, d), 'illustrator');
    expect(own?.source).not.toBe('manga-credits');
    expect(own?.class).not.toBe('auto');
  });

  it("the manga's artist written as its illustrator moves to the authors", () => {
    const title = '結婚予定日 1';
    const r = rec({
      title,
      kind: 'manga',
      amazon: [
        { name: '原作者', role: '著' },
        { name: 'ムノ', role: '著' },
      ],
    });
    const d = sure(decideStage4(r), 'manga');
    d.values.au = ['原作者', 'ムノ'];
    d.auto.au = true;
    d.values.il = [];
    const b = book({ title, authors: ['原作者'], illustrators: ['ムノ'] });
    const ps = propose(b, r, d, [
      ['authors', ['原作者']],
      ['illustrator', ['ムノ']],
    ]);
    expect(fieldOf(ps, 'authors')).toMatchObject({ class: 'auto', new: ['原作者', 'ムノ'] });
    expect(fieldOf(ps, 'illustrator')).toMatchObject({
      class: 'auto',
      new: [],
      source: 'manga-credits',
    });
  });

  it("寝取り: the book's own page decides over an Amazon record of the source novel", () => {
    const title = '寝取り魔法使いの冒険 3';
    const r = rec({
      title,
      kind: 'manga',
      amazon: [
        { name: 'まじかり', role: '著' },
        { name: 'まくわうに', role: 'イラスト' },
      ],
      bw: [
        { role: '漫画', name: '糸杉柾宏' },
        { role: '原作', name: 'まじかり' },
        { role: 'キャラクター原案', name: 'まくわうに' },
      ],
    });
    const d = sure(decideStage4(r), 'manga');
    d.trace.amazonIdentified = true;
    const b = book({ title, authors: ['まじかり', '糸杉柾宏'], illustrators: ['まくわうに'] });
    const il = fieldOf(propose(b, r, d, [['illustrator', ['まくわうに']]]), 'illustrator');
    expect(il).toMatchObject({ class: 'auto', new: [], source: 'manga-credits' });
  });

  it('artists the stores credit イラスト together (「涼香、トモセシュンサク、ほか」) stay', () => {
    const title = 'デジタルMOEOH';
    const credit = [{ name: '涼香、トモセシュンサク、ほか', role: 'イラストレーター' }];
    const r = rec({ title, kind: 'manga', amazon: [], bw: credit });
    const d = sure(decideStage4(r), 'manga');
    d.values.au = ['涼香', 'トモセシュンサク'];
    d.values.il = [];
    const b = book({
      title,
      authors: ['涼香', 'トモセシュンサク'],
      illustrators: ['涼香', 'トモセシュンサク'],
    });
    const il = fieldOf(
      propose(b, r, d, [['illustrator', ['涼香', 'トモセシュンサク']]]),
      'illustrator',
    );
    expect(il?.source).not.toBe('manga-credits');
  });

  it('no record crediting the person as an author: kept (創作合同誌)', () => {
    const title = '創作合同誌 Vol.0';
    const r = rec({ title, kind: 'manga', amazon: [] });
    r.amazon = null;
    const d = sure(decideStage4(r), 'manga');
    d.values.au = ['海村佳世', '碧海飛魚'];
    d.values.il = [];
    const b = book({ title, authors: ['海村佳世', '碧海飛魚'], illustrators: ['碧海飛魚'] });
    const il = fieldOf(propose(b, r, d, [['illustrator', ['碧海飛魚']]]), 'illustrator');
    expect(il?.source).not.toBe('manga-credits');
  });

  it("くちびるピアニシモ: an author credited 「絵」 on the book's page stays its illustrator", () => {
    const title = 'くちびるピアニシモ 8';
    const r = rec({
      title,
      kind: 'manga',
      amazon: [
        { name: '南部くまこ', role: '著' },
        { name: '圭島ユウ', role: '著' },
      ],
      bw: [
        { role: '作', name: '南部くまこ' },
        { role: '絵', name: '圭島ユウ' },
      ],
    });
    const d = sure(decideStage4(r), 'manga');
    d.values.au = ['南部くまこ', '圭島ユウ'];
    d.values.il = [];
    const b = book({ title, authors: ['南部くまこ', '圭島ユウ'], illustrators: ['圭島ユウ'] });
    const il = fieldOf(propose(b, r, d, [['illustrator', ['圭島ユウ']]]), 'illustrator');
    expect(il?.source).not.toBe('manga-credits');
    expect(il?.class).not.toBe('auto');
  });

  it("いけちゃんとぼく: a bare 著者 on the book's page doesn't overrule Amazon's イラスト", () => {
    const title = 'いけちゃんとぼく';
    const r = rec({
      title,
      kind: 'manga',
      amazon: [{ name: '西原 理恵子', role: '著, イラスト' }],
      bw: [{ role: '著者', name: '西原理恵子' }],
    });
    const d = sure(decideStage4(r), 'manga');
    d.trace.amazonIdentified = true;
    d.values.au = ['西原理恵子'];
    d.values.il = [];
    const b = book({ title, authors: ['西原理恵子'], illustrators: ['西原理恵子'] });
    const il = fieldOf(propose(b, r, d, [['illustrator', ['西原理恵子']]]), 'illustrator');
    expect(il?.source).not.toBe('manga-credits');
    expect(illustratorBacked('西原理恵子', r, d, 'manga')).toBe(true);
  });

  it('an author move that reorders or drops Calibre authors stays in review', () => {
    const title = '結婚予定日 2';
    const r = rec({ title, kind: 'manga', amazon: [{ name: 'ムノ', role: '著' }] });
    const d = sure(decideStage4(r), 'manga');
    d.values.au = ['ムノ', '原作者'];
    d.auto.au = true;
    d.values.il = [];
    const b = book({ title, authors: ['原作者'], illustrators: ['ムノ'] });
    const ps = propose(b, r, d, [
      ['authors', ['原作者']],
      ['illustrator', ['ムノ']],
    ]);
    expect(fieldOf(ps, 'authors')?.class).toBe('review');
    // The artist is no author after the write: the illustrator stays.
    expect(fieldOf(ps, 'illustrator')?.source).not.toBe('manga-credits');
  });
});

describe("a manga: an added illustrator needs a record crediting the book's pictures", () => {
  it("真早: the models' illustrator with no record behind it goes to review", () => {
    const title = 'エロティカル・ウィザード 4';
    const r = rec({ title, kind: 'manga', amazon: [{ name: '白津川心太', role: '著' }] });
    const d = sure(decideStage4(r), 'manga');
    d.values.il = ['真早'];
    d.auto.il = true;
    const il = fieldOf(propose(book({ title, authors: ['白津川心太'] }), r, d), 'illustrator');
    expect(il).toMatchObject({ class: 'review' });
    expect(il?.reason).toContain('真早');
  });
  it('氷結令嬢: credited イラスト by the store, written as before', () => {
    const title = '氷結令嬢 2';
    const r = rec({
      title,
      kind: 'manga',
      amazon: [
        { name: '作画者', role: '著' },
        { name: 'Bcoca', role: 'イラスト' },
      ],
    });
    const d = sure(decideStage4(r), 'manga');
    d.trace.amazonIdentified = true;
    d.values.il = ['Bcoca'];
    d.auto.il = true;
    const il = fieldOf(propose(book({ title, authors: ['作画者'] }), r, d), 'illustrator');
    expect(il).toMatchObject({ class: 'auto', new: ['Bcoca'] });
  });
});

describe('novels', () => {
  it('エイルン: メカデザイン people are not added as illustrators', () => {
    const title = 'エイルン・ラストコード 1';
    const r = rec({
      title,
      kind: 'novel',
      amazon: [{ name: '東龍乃助', role: '著' }],
      bw: [
        { role: '著者', name: '東龍乃助' },
        { role: 'イラスト／メカデザイン', name: 'みことあけみ' },
        { role: 'メカデザイン', name: '汐山このむ' },
        { role: 'メカデザイン', name: '貞松龍壱' },
      ],
    });
    const d = sure(decideStage4(r), 'novel');
    d.values.il = ['みことあけみ', '汐山このむ', '貞松龍壱'];
    d.auto.il = true;
    const il = fieldOf(propose(book({ title, authors: ['東龍乃助'] }), r, d), 'illustrator');
    expect(il).toMatchObject({ new: ['みことあけみ'] });
  });
  it("GA文庫's キャラクター原案 stays the novel's illustrator", () => {
    const title = 'のうりん 1';
    const r = rec({
      title,
      kind: 'novel',
      amazon: [{ name: '白鳥士郎', role: '著' }],
      bw: [
        { role: '著', name: '白鳥士郎' },
        { role: 'キャラクター原案', name: '切符' },
      ],
    });
    const d = sure(decideStage4(r), 'novel');
    d.values.il = ['切符'];
    d.auto.il = true;
    const il = fieldOf(propose(book({ title, authors: ['白鳥士郎'] }), r, d), 'illustrator');
    expect(il).toMatchObject({ class: 'auto', new: ['切符'] });
  });
});
