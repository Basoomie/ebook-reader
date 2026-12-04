/**
 * Series audit R4 (2026-12-03): one spelling per series as Calibre holds it, the user's spelling
 * first and split-off series in their parent's spelling, also for names the cleanup wrote.
 * Cases from japanese-library (m14, 2026-12-03).
 */
import { describe, expect, it } from 'vitest';
import {
  calibreSpellings,
  heldRespellings,
  respellPrefix,
  seriesKey,
} from '../src/cleanup/stage4/series-spelling';
import { proposesAgain, type SeriesBook } from '../src/cleanup/stage4/series-order';
import { proposeStage4 } from '../src/cleanup/stage4/proposals';
import type { RefRecord } from '../src/cleanup/stage4/rules-v3';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';
import type { Stage2Book } from '../src/cleanup/stage2-snapshot';

const HON = '本好きの下剋上 〜司書になるためには手段を選んでいられません〜';
const HON_SS = '本好きの下剋上~司書になるためには手段を選んでいられません~ 短編集';
const HON_GAI = '本好きの下剋上~司書になるためには手段を選んでいられません~貴族院外伝 一年生';
const HEN_Q = '辺境モブ貴族のウチに嫁いできた悪役令嬢が、めちゃくちゃできる良い嫁なんだが?';
const HEN_U = '辺境モブ貴族のウチに嫁いできた悪役令嬢が、めちゃくちゃできる良い嫁なんだが？';

describe('respellPrefix', () => {
  it("writes the shared part in the parent's spelling", () => {
    expect(respellPrefix(HON_SS, HON)).toBe(`${HON} 短編集`);
    expect(respellPrefix(HON_GAI, HON)).toBe(`${HON}貴族院外伝 一年生`);
    expect(respellPrefix('懲役警察 B Side Diary(合本版)', '懲役警察 B side diary')).toBe(
      '懲役警察 B side diary(合本版)',
    );
  });
  it('another series under a name that starts the same is left alone', () => {
    expect(respellPrefix('ホーンテッド・キャンパス', 'ホーンテッド!')).toBeNull();
    expect(respellPrefix('ゲーマーズ・ハイ', 'ゲーマーズ!')).toBeNull();
    expect(respellPrefix('サイレントウィッチーズ', 'サイレント・ウィッチ')).toBeNull();
  });
  it('a name already in the parent spelling, or the parent itself, gives nothing', () => {
    expect(respellPrefix(`${HON} 短編集`, HON)).toBeNull();
    expect(respellPrefix(HON, HON)).toBeNull();
  });
});

describe('calibreSpellings', () => {
  const counts = new Map<string, number>([
    [HON, 33],
    [HON_SS, 3],
    [HON_GAI, 1],
    [HEN_Q, 1],
    [HEN_U, 2],
    ['LOVE COMMONS', 2],
    ['LOVECOMMONS KAMEARI', 3],
    ['はにとらっ！', 1],
    ['はにとらっ!', 8],
  ]);
  it("the user's spelling, split-off series and the most books' spelling", () => {
    const map = calibreSpellings(counts, [HEN_U]);
    expect(map.get(seriesKey(HEN_Q))).toBe(HEN_U);
    expect(map.get(seriesKey(HON_SS))).toBe(`${HON} 短編集`);
    expect(map.get(seriesKey(HON_GAI))).toBe(`${HON}貴族院外伝 一年生`);
    expect(map.get(seriesKey('はにとらっ！'))).toBe('はにとらっ!');
    // The parent holds fewer books than the split-off series: no change.
    expect(map.has(seriesKey('LOVECOMMONS KAMEARI'))).toBe(false);
    // The parent's own name is not touched.
    expect(map.has(seriesKey(HON))).toBe(false);
  });
  it("the user's spelling wins even where it has fewer books", () => {
    const map = calibreSpellings(
      new Map([
        [HEN_Q, 5],
        [HEN_U, 1],
      ]),
      [HEN_U],
    );
    expect(map.get(seriesKey(HEN_Q))).toBe(HEN_U);
  });
  it('a split-off name the user set is kept', () => {
    const map = calibreSpellings(counts, [HON_SS]);
    expect(map.has(seriesKey(HON_SS))).toBe(false);
  });
});

const book: Stage2Book = {
  calibreId: 1,
  uuid: 'u1',
  title: '本好きの下剋上 短編集1',
  titleSort: null,
  authors: ['香月美夜'],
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
const decision = (se: string | null): Stage4Decision =>
  ({
    values: {
      t: book.title,
      au: ['香月美夜'],
      il: [],
      se,
      ix: 1,
      fmt: 'light novel',
      kind: 'full',
    },
    auto: { t: true, au: true, il: true, se: true, ix: true, fmt: true, kind: true },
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
  se: string | null,
  name: string,
  split: Map<string, string>,
  ai: Parameters<typeof proposeStage4>[0]['ai'] = null,
) => ({
  book,
  extras: { comments: null, series: name, seriesIndex: 1 } as never,
  record,
  decision: decision(se),
  bookmeter: null,
  natively: null,
  readings: new Map(),
  cover: null,
  applied: new Map<string, unknown>([['series', { name, index: 1 }]]),
  appliedRdb: new Set(['series']),
  sameDistance: 5,
  smallCoverPx: 800,
  ai,
  calibreSplit: split,
});
const seriesOf = (ps: ReturnType<typeof proposeStage4>) => ps.find((p) => p.field === 'series');

describe('the spelling-only change for a name the cleanup wrote', () => {
  const split = calibreSpellings(
    new Map([
      [HON, 33],
      [HON_SS, 3],
    ]),
    [],
  );
  it("a series Series from RanobeDB wrote takes its parent's spelling, number kept", () => {
    expect(seriesOf(proposeStage4(input(HON_SS, HON_SS, split)))).toMatchObject({
      class: 'auto',
      source: 'spelling',
      new: { name: `${HON} 短編集`, index: 1 },
    });
  });
  it('also when stage 4 decides no series today', () => {
    expect(seriesOf(proposeStage4(input(null, HON_SS, split)))).toMatchObject({
      class: 'auto',
      new: { name: `${HON} 短編集`, index: 1 },
    });
  });
  it('never over a value the user set', () => {
    const user = { value: { name: HON_SS }, source: 'user', flagged: false, reason: null };
    expect(
      seriesOf(proposeStage4(input(HON_SS, HON_SS, split, { asked: true, se: user } as never))),
    ).toBeUndefined();
  });
  it('a written name already the one spelling: nothing', () => {
    expect(seriesOf(proposeStage4(input(HON, HON, split)))).toBeUndefined();
  });
});

describe('a decision that only respells the name, the number a guess', () => {
  // The rehearsal of 2026-12-03: この素晴らしい世界に祝福を！エクストラ 1 and 8 were held as best guesses
  // while their series-mates took the parent's spelling (one series under two spellings).
  const KONO = 'この素晴らしい世界に祝福を!';
  const EX_FW = 'この素晴らしい世界に祝福を！エクストラ';
  const EX = 'この素晴らしい世界に祝福を!エクストラ';
  const split = calibreSpellings(
    new Map([
      [KONO, 22],
      [EX_FW, 8],
    ]),
    [],
  );
  const guessed = (index: number) => ({
    ...input(EX_FW, EX_FW, split),
    applied: new Map<string, unknown>(),
    appliedRdb: new Set<string>(),
    extras: { comments: null, series: EX_FW, seriesIndex: 8 } as never,
    seriesOrder: {
      uuid: 'u1',
      index,
      from: 'first publication date',
      guess: true,
      reason: 'a guess',
    },
  });
  it('the number kept as Calibre has it: the spelling written automatically', () => {
    expect(seriesOf(proposeStage4(guessed(8)))).toMatchObject({
      class: 'auto',
      source: 'spelling',
      new: { name: EX, index: 8 },
    });
  });
  it('a guessed number that differs stays in review', () => {
    expect(seriesOf(proposeStage4(guessed(9)))).toMatchObject({
      class: 'review',
      new: { name: EX, index: 9 },
    });
  });
});

describe('R4: a series is respelled together or not at all', () => {
  const ANO = 'フルメタル・パニック! アナザー';
  const ANO_U = 'フルメタル・パニック！ アナザー';
  const auto = (id: number) => ({ id, auto: true, name: ANO_U });
  it('holds the respellings while a book of the series keeps the old spelling in review', () => {
    const h = heldRespellings([
      { now: ANO, proposal: auto(1), title: 'アナザー1' },
      { now: ANO, proposal: auto(2), title: 'アナザー2' },
      { now: ANO, proposal: { id: 3, auto: false, name: ANO_U }, title: 'アナザー13' },
    ]);
    expect(h.ids).toEqual([1, 2]);
    expect(h.reason).toContain('アナザー13');
  });
  it('and while a book of it has no proposal', () => {
    expect(
      heldRespellings([
        { now: ANO, proposal: auto(1), title: 'a' },
        { now: ANO, proposal: null, title: 'b' },
      ]).ids,
    ).toEqual([1]);
  });
  it('respells when every book goes, or when Calibre is split already the same', () => {
    expect(
      heldRespellings([
        { now: ANO, proposal: auto(1), title: 'a' },
        { now: ANO, proposal: auto(2), title: 'b' },
      ]).ids,
    ).toEqual([]);
    // The user's ！ on one book: Calibre holds two spellings now, the others join it.
    expect(
      heldRespellings([
        { now: ANO_U, proposal: null, title: 'a' },
        { now: ANO, proposal: auto(2), title: 'b' },
        { now: ANO, proposal: auto(3), title: 'c' },
      ]).ids,
    ).toEqual([]);
  });
  it('a number change in review under the same spelling holds nothing', () => {
    expect(
      heldRespellings([
        { now: ANO, proposal: { id: 1, auto: false, name: ANO }, title: 'a' },
        { now: ANO, proposal: null, title: 'b' },
      ]).ids,
    ).toEqual([]);
  });
});

describe("R4: the series step proposes again a book under another spelling than the series'", () => {
  const b = {
    uuid: 'u',
    calibreId: 1,
    name: HON_SS,
    index: 3,
    title: 't',
  } as unknown as SeriesBook;
  it('a new arrival under the old spelling', () => {
    expect(proposesAgain(b, undefined, false, false, null, `${HON} 短編集`)).toBe(true);
    expect(proposesAgain(b, undefined, false, false, null, HON_SS)).toBe(false);
    expect(proposesAgain(b, undefined, false, false, null, null)).toBe(false);
  });
});
