// Stage 4 rules 25: a store's series tag after the title (「三毛猫ホームズ」シリーズ) goes with the
// title rules, and a title whose only change is that is written over a title the cleanup wrote.
// The titles are the shapes found in japanese-library on 2026-12-03.
import { describe, expect, it } from 'vitest';
import {
  cleanTitle,
  cleanTitleV3,
  dropSeriesTag,
  stripSeriesTag,
} from '../src/cleanup/title-rules';
import { proposesAgain, type SeriesBook } from '../src/cleanup/stage4/series-order';
import { clean, listNamedAfterBook, type RefRecord } from '../src/cleanup/stage4/rules-v3';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

const CASES: [string, string][] = [
  ['三毛猫ホームズの〈卒業〉 「三毛猫ホームズ」シリーズ', '三毛猫ホームズの〈卒業〉'],
  ['ぼくらの太平洋戦争（角川つばさ文庫） 「ぼくら」シリーズ', 'ぼくらの太平洋戦争'],
  ['ぼくらの（秘）学園祭（角川つばさ文庫） 「ぼくら」シリーズ', 'ぼくらの（秘）学園祭'],
  ['ぼくらの大脱走 「ぼくら」シリーズ', 'ぼくらの大脱走'],
  [
    '涼宮ハルヒ×カクヨムネクスト特別企画 「涼宮ハルヒ」シリーズ',
    '涼宮ハルヒ×カクヨムネクスト特別企画',
  ],
  [
    '五年霊組こわいもの係（1） 友花、死神とクラスメートになる。 「こわいもの係」シリーズ',
    '五年霊組こわいもの係（1） 友花、死神とクラスメートになる。',
  ],
  ['成瀬は天下を取りにいく（新潮文庫） （「成瀬」シリーズ）', '成瀬は天下を取りにいく'],
  ['作品名 『作品』シリーズ', '作品名'],
  // Amazon's half-width brackets (十角館の殺人〈新装改訂版〉 ｢館｣シリーズ (講談社文庫)).
  ['十角館の殺人〈新装改訂版〉 ｢館｣シリーズ (講談社文庫)', '十角館の殺人〈新装改訂版〉'],
];

describe('the series tag after a title', () => {
  it.each(CASES)('%s', (title, want) => {
    expect(cleanTitle(title)).toBe(want);
    expect(cleanTitleV3(title)).toBe(want.normalize('NFKC'));
    expect(clean(title)).toBe(want.normalize('NFKC'));
  });

  it('a title that is only a tag, or names a series inside, stays', () => {
    expect(stripSeriesTag('「館」シリーズ')).toBe('「館」シリーズ');
    expect(cleanTitle('〈物語〉シリーズ セカンドシーズン')).toBe(
      '〈物語〉シリーズ セカンドシーズン',
    );
    expect(cleanTitle('「館」シリーズ全解説')).toBe('「館」シリーズ全解説');
    // Glued to the words before it without a bracket: part of the title.
    expect(stripSeriesTag('名探偵の「事件簿」シリーズ')).toBe('名探偵の「事件簿」シリーズ');
  });

  it('dropSeriesTag takes off only the tag and the imprint before it', () => {
    expect(dropSeriesTag('成瀬は天下を取りにいく（新潮文庫） （「成瀬」シリーズ）')).toBe(
      '成瀬は天下を取りにいく',
    );
    expect(dropSeriesTag('本の題名【特典SS付き】')).toBe('本の題名【特典SS付き】');
  });

  it('the series step proposes again a book whose Calibre title carries a tag', () => {
    const b = { name: '三毛猫ホームズ', index: 27 } as SeriesBook;
    expect(proposesAgain(b, undefined, false, false, TITLE)).toBe(true);
    expect(proposesAgain(b, undefined, false, false, '三毛猫ホームズの世紀末')).toBe(false);
  });
});

const TITLE = '三毛猫ホームズの世紀末 「三毛猫ホームズ」シリーズ';
const book: Stage2Book = {
  calibreId: 1,
  uuid: 'u1',
  title: TITLE,
  titleSort: null,
  authors: ['赤川次郎'],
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
const record = {
  calibre: { cal_title: TITLE },
  file: { opf_title: TITLE },
  amazon: { product: { title: TITLE }, picked_from_search: false },
  ranobedb: {},
  bookwalker: {},
} as unknown as RefRecord;
const decision = (t: string, auto = true): Stage4Decision =>
  ({
    values: {
      t,
      au: ['赤川次郎'],
      il: [],
      se: '三毛猫ホームズ',
      ix: 27,
      fmt: 'novel',
      kind: 'full',
    },
    auto: { t: auto, au: true, il: true, se: true, ix: true, fmt: true, kind: true },
    numberGuess: null,
    amazonRejected: null,
    kindMarker: null,
    trace: {
      amazonIdentified: true,
      amazonByAsin: true,
      ranobedbIdentified: false,
      amazon: { se: '三毛猫ホームズ' },
      cleaned: { file: '', amazon: null, ranobedb: null, bookwalker: null },
      colophonIllustrators: [],
      imprints: [],
    },
  }) as unknown as Stage4Decision;
const input = (d: Stage4Decision, applied: Map<string, unknown>) =>
  ({
    book,
    extras: { comments: null, series: '三毛猫ホームズ', seriesIndex: 27 } as never,
    record,
    decision: d,
    bookmeter: null,
    natively: null,
    readings: new Map(),
    cover: null,
    applied,
    sameDistance: 5,
    smallCoverPx: 800,
    ai: null,
    seriesSpelling: new Map(),
  }) as Parameters<typeof proposeStage4>[0];
const titleOf = (ps: ReturnType<typeof proposeStage4>) => ps.find((p) => p.field === 'title');

describe('a title the cleanup wrote with the tag', () => {
  const written = new Map<string, unknown>([['title', TITLE]]);

  it('loses only the tag automatically', () => {
    const p = titleOf(proposeStage4(input(decision('三毛猫ホームズの世紀末'), written)));
    expect(p).toMatchObject({ new: '三毛猫ホームズの世紀末', class: 'auto', reason: null });
  });

  it('also when the decided title was not sure: the change is the rules’ own cleaning', () => {
    const p = titleOf(proposeStage4(input(decision('三毛猫ホームズの世紀末', false), new Map())));
    expect(p).toMatchObject({ class: 'auto' });
  });

  it('a tag the models kept in their title goes too', () => {
    const p = titleOf(proposeStage4(input(decision(TITLE, false), written)));
    // The rules' title is the tagged one here (as for 13536, the models answered with the tag).
    expect(p).toMatchObject({ new: '三毛猫ホームズの世紀末', class: 'auto' });
  });

  it('any other change to a written title stays in review', () => {
    const p = titleOf(proposeStage4(input(decision('三毛猫ホームズの世紀末 27'), written)));
    expect(p).toMatchObject({ class: 'review', reason: 'Would replace a value the cleanup wrote' });
  });
});

// R1 (series audit, 2026-12-03): Amazon's tag forms after a title, bare or in 〈〉, before the
// imprint; the titles are japanese-library records that never matched their book.
describe('R1: a trailing series tag in Amazon record titles', () => {
  const R1: [string, string][] = [
    ['春期限定いちごタルト事件 小市民シリーズ (創元推理文庫)', '春期限定いちごタルト事件'],
    ['倫敦スコーンの謎 〈小市民〉シリーズ (創元推理文庫)', '倫敦スコーンの謎'],
    ['厭魅の如き憑くもの 刀城言耶シリーズ (講談社文庫)', '厭魅の如き憑くもの'],
    [
      '目薬αで殺菌します DISINFECTANT α FOR THE EYES Ｇシリーズ (講談社文庫)',
      '目薬αで殺菌します DISINFECTANT α FOR THE EYES',
    ],
    [
      '無責任カルテット3 邪教殲滅 無責任シリーズ (富士見ファンタジア文庫)',
      '無責任カルテット3 邪教殲滅',
    ],
    ['王とサーカス 太刀洗万智シリーズ (創元推理文庫)', '王とサーカス'],
  ];
  it.each(R1)('%s', (amazon, own) => {
    expect(clean(amazon, [], [own])).toBe(own.normalize('NFKC'));
  });

  it('stays when no other source prints the title without it', () => {
    expect(clean('春期限定いちごタルト事件 小市民シリーズ (創元推理文庫)', [], [])).toBe(
      '春期限定いちごタルト事件 小市民シリーズ',
    );
    expect(
      clean('春期限定いちごタルト事件 小市民シリーズ', [], ['夏期限定トロピカルパフェ事件']),
    ).toBe('春期限定いちごタルト事件 小市民シリーズ');
  });

  it('a title that is a series name, or names one inside, stays', () => {
    expect(
      clean('〈物語〉シリーズ セカンドシーズン', [], ['〈物語〉シリーズ セカンドシーズン']),
    ).toBe('〈物語〉シリーズ セカンドシーズン');
    expect(clean('小市民シリーズ', [], ['小市民'])).toBe('小市民シリーズ');
  });
});

describe('R1: an Amazon series list named after the book itself', () => {
  it("the record title's series tag is the series", () => {
    expect(
      listNamedAfterBook('厭魅の如き憑くもの', '厭魅の如き憑くもの 刀城言耶シリーズ (講談社文庫)'),
    ).toBe('刀城言耶シリーズ');
  });
  it('a list with a name of its own stays', () => {
    expect(
      listNamedAfterBook('｢館｣シリーズ', '黒猫館の殺人〈新装改訂版〉 館シリーズ (講談社文庫)'),
    ).toBe('｢館｣シリーズ');
    expect(
      listNamedAfterBook('小市民シリーズ', '倫敦スコーンの謎 〈小市民〉シリーズ (創元推理文庫)'),
    ).toBe('小市民シリーズ');
  });
  it('only spaces and the last bracket are set aside, never letters', () => {
    expect(
      listNamedAfterBook(
        '厭魅の如き憑くもの',
        '厭魅の如き憑くもの　刀城言耶シリーズ　（講談社文庫）',
      ),
    ).toBe('刀城言耶シリーズ');
    expect(listNamedAfterBook('厭魅', '厭魅 刀城言耶シリーズs (講談社文庫)')).toBe('厭魅');
  });
  it('no tag in the record title: the list name stays', () => {
    expect(listNamedAfterBook('ハリー・ポッター', 'ハリー・ポッター')).toBe('ハリー・ポッター');
    expect(listNamedAfterBook(null, '厭魅の如き憑くもの 刀城言耶シリーズ')).toBeNull();
  });
});
