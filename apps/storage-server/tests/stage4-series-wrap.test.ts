/**
 * Stage 4 rules 23 (2026-12-03): a series name wrapped whole in 「」 or 『』 is written without them
 * (Amazon's 「六とん」シリーズ gave 「六とん」 beside 六とん; 196 books in 39 series held such a name).
 */
import { describe, expect, it } from 'vitest';
import {
  chooseSpellings,
  unwrapSeries,
  wrappedSeries,
} from '../src/cleanup/stage4/series-spelling';
import { seriesName, type RefRecord } from '../src/cleanup/stage4/rules-v3';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import {
  proposesAgain,
  type SeriesBook,
  type SeriesChoice,
} from '../src/cleanup/stage4/series-order';
import { commonName } from '../src/cleanup/series-pairs/pairs';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

describe('a series name wrapped whole in 「」 or 『』', () => {
  it('loses the brackets only when they wrap the whole name', () => {
    expect(unwrapSeries('「六とん」')).toBe('六とん');
    expect(unwrapSeries('『英国』')).toBe('英国');
    expect(unwrapSeries(' 「悪魔」 ')).toBe('悪魔');
    // 「X」シリーズ: the brackets don't wrap the whole name.
    expect(unwrapSeries('「館」シリーズ')).toBe('「館」シリーズ');
    expect(unwrapSeries('「火村英生」シリーズ')).toBe('「火村英生」シリーズ');
    expect(unwrapSeries('「物語」シリーズ')).toBe('「物語」シリーズ');
    // Two bracketed parts, a bracket inside, an empty pair, mismatched pairs: as they are.
    expect(unwrapSeries('「A」と「B」')).toBe('「A」と「B」');
    expect(unwrapSeries('『「A」の話』')).toBe('『「A」の話』');
    expect(unwrapSeries('「」')).toBe('「」');
    expect(unwrapSeries('「六とん』')).toBe('「六とん』');
    expect(unwrapSeries('六とん')).toBe('六とん');
    expect(wrappedSeries('「六とん」')).toBe(true);
    expect(wrappedSeries('「館」シリーズ')).toBe(false);
  });

  it("stage 4's Amazon rule writes the name without them", () => {
    expect(seriesName('「六とん」シリーズ', '六とん2')).toBe('六とん');
    expect(seriesName('「悪魔」シリーズ', '悪魔のいる天国')).toBe('悪魔');
    expect(seriesName('「六とん」', '六とん2')).toBe('六とん');
    // The stem doesn't start the title: the whole name stays, its brackets inside it.
    expect(seriesName('「館」シリーズ', '十角館の殺人')).toBe('「館」シリーズ');
  });

  it('the one spelling of a series is the one without them', () => {
    const b = (after: string | null, now: string | null = null) => ({ after, now });
    const map = chooseSpellings([...Array(5).fill(b('「六とん」', '「六とん」')), b('六とん')]);
    expect(map.get([...map.keys()][0])).toBe('六とん');
  });

  it("a series pair's kept name is written without them", () => {
    expect(commonName('「六とん」', '「六とん」シリーズ 外伝').name).toBe('六とん');
  });
});

const book: Stage2Book = {
  calibreId: 1,
  uuid: 'u1',
  title: '六とん3 豚の歌',
  titleSort: null,
  authors: ['作者'],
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
  calibre: { cal_title: book.title },
  file: { opf_title: book.title },
  amazon: { product: { title: book.title }, picked_from_search: false },
  ranobedb: {},
  bookwalker: {},
} as unknown as RefRecord;
const decision = (se: string | null, ix = 3, auto = true): Stage4Decision =>
  ({
    values: { t: book.title, au: ['作者'], il: [], se, ix, fmt: 'light novel', kind: 'full' },
    auto: { t: true, au: true, il: true, se: auto, ix: auto, fmt: true, kind: true },
    numberGuess: null,
    amazonRejected: null,
    kindMarker: null,
    trace: {
      amazonIdentified: true,
      amazonByAsin: true,
      ranobedbIdentified: false,
      amazon: { se },
      cleaned: { file: '', amazon: null, ranobedb: null, bookwalker: null },
      colophonIllustrators: [],
      imprints: [],
    },
  }) as unknown as Stage4Decision;
const input = (
  d: Stage4Decision,
  extras: { series: string | null; seriesIndex: number | null },
  more: Record<string, unknown> = {},
) =>
  ({
    book,
    extras: { comments: null, ...extras } as never,
    record,
    decision: d,
    bookmeter: null,
    natively: null,
    readings: new Map(),
    cover: null,
    applied: new Map(),
    sameDistance: 5,
    smallCoverPx: 800,
    ai: null,
    seriesSpelling: new Map(),
    ...more,
  }) as Parameters<typeof proposeStage4>[0];
const seriesOf = (ps: ReturnType<typeof proposeStage4>) => ps.find((p) => p.field === 'series');

describe('series proposals without the wrapping 「」/『』', () => {
  it('a decided wrapped name is written without them', () => {
    expect(
      seriesOf(proposeStage4(input(decision('「六とん」'), { series: null, seriesIndex: null }))),
    ).toMatchObject({ class: 'auto', new: { name: '六とん', index: 3 } });
  });

  it('a wrapped name the cleanup wrote loses them, its number kept, as a spelling change', () => {
    const p = seriesOf(
      proposeStage4(
        input(
          decision('「六とん」'),
          { series: '「六とん」', seriesIndex: 3 },
          { applied: new Map<string, unknown>([['series', { name: '「六とん」', index: 3 }]]) },
        ),
      ),
    );
    expect(p).toMatchObject({
      class: 'auto',
      source: 'spelling',
      old: { name: '「六とん」', index: 3 },
      new: { name: '六とん', index: 3 },
    });
  });

  it("Calibre's own wrapped name loses them whatever the decision's confirmation", () => {
    const p = seriesOf(
      proposeStage4(input(decision('六とん', 3, false), { series: '「六とん」', seriesIndex: 3 })),
    );
    expect(p).toMatchObject({
      class: 'auto',
      source: 'spelling',
      new: { name: '六とん', index: 3 },
    });
  });

  it('a number change carries the name without them', () => {
    const p = seriesOf(
      proposeStage4(input(decision('「六とん」', 4), { series: '「六とん」', seriesIndex: 3 })),
    );
    expect(p?.new).toEqual({ name: '六とん', index: 4 });
  });

  it('「X」シリーズ stays as it is', () => {
    expect(
      seriesOf(
        proposeStage4(
          input(decision('「館」シリーズ'), { series: '「館」シリーズ', seriesIndex: 3 }),
        ),
      ),
    ).toBeUndefined();
  });

  it('never changes a value the user set', () => {
    const user = { value: { name: '「六とん」' }, source: 'user', flagged: false, reason: null };
    const p = seriesOf(
      proposeStage4(
        input(
          decision('「六とん」'),
          { series: null, seriesIndex: null },
          { ai: { asked: true, se: user } },
        ),
      ),
    );
    expect(p?.new).toMatchObject({ name: '「六とん」' });
  });
});

describe('the series step proposes a wrapped name again (rules 24)', () => {
  const book = (name: string, index: number | null) =>
    ({ uuid: 'u', calibreId: 1, name, index }) as unknown as SeriesBook;
  const choice = (index: number | null, more: Partial<SeriesChoice> = {}) =>
    ({ uuid: 'u', index, ...more }) as SeriesChoice;

  it('a book whose series name is wrapped whole, with or without a choice', () => {
    expect(proposesAgain(book('「三毛猫ホームズ」', 26), undefined, false, false)).toBe(true);
    expect(proposesAgain(book('『銃口』', 1), choice(1), false, false)).toBe(true);
  });

  it('nothing else changes', () => {
    expect(proposesAgain(book('三毛猫ホームズ', 26), undefined, false, true)).toBe(false);
    expect(proposesAgain(book('三毛猫ホームズ', 26), choice(26), false, false)).toBe(false);
    expect(proposesAgain(book('「館」シリーズ', 2), choice(2), false, false)).toBe(false);
    expect(proposesAgain(book('三毛猫ホームズ', 26), choice(27), false, false)).toBe(true);
    expect(proposesAgain(book('三毛猫ホームズ', 26), choice(26), false, true)).toBe(true);
    expect(
      proposesAgain(book('三毛猫ホームズ', 26), choice(26, { guess: true }), true, false),
    ).toBe(true);
    expect(
      proposesAgain(book('三毛猫ホームズ', 26), choice(26, { guess: true }), false, false),
    ).toBe(false);
  });
});
