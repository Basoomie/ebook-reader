/**
 * Stage-4 rules 29 (series audit rows 3 and 11): a book's store ids were held when the sources
 * named its series differently (〈小市民〉シリーズ vs 小市民シリーズ) though they agreed on its
 * volume, and when the file's title ended in 「。」 and the stores' didn't (このすば 3).
 */
import { describe, expect, it } from 'vitest';
import { evidenceStoreIds } from '../src/cleanup/stage4/proposals';
import { sameIdentity, type RefRecord } from '../src/cleanup/stage4/rules-v3';
import type { Stage4Decision } from '../src/cleanup/stage4/stage4-rules';

describe('sameIdentity', () => {
  it('equal titles are the same book', () => {
    expect(sameIdentity('春期限定いちごタルト事件', '春期限定いちごタルト事件')).toBe(true);
  });
  it('a trailing 「。」 on one side is set aside', () => {
    expect(
      sameIdentity(
        'この素晴らしい世界に祝福を! 3 よんでますよ、ダクネスさん。',
        'この素晴らしい世界に祝福を! 3 よんでますよ、ダクネスさん',
      ),
    ).toBe(true);
  });
  it('any other difference is another book', () => {
    expect(sameIdentity('ダクネスさん。', 'めぐみんさん')).toBe(false);
    expect(sameIdentity('作品 2', '作品 3')).toBe(false);
    expect(sameIdentity('。', '')).toBe(false);
    expect(sameIdentity(null, 'x')).toBe(false);
  });
});

const record = {
  amazon: { product: { asin: 'B000000001' } },
  ranobedb: { book: { id: 42 } },
  bookwalker: {},
} as unknown as RefRecord;
const decision = (ix: boolean, volumeSure: boolean, t = true): Stage4Decision =>
  ({
    values: { t: 'x', se: 'S', ix: 2, kind: 'full' },
    auto: { t, au: true, fmt: true, ix },
    trace: {
      amazonIdentified: true,
      ranobedbIdentified: true,
      volumeSure,
      cleaned: { file: 'x', amazon: null, ranobedb: null, bookwalker: null },
    },
  }) as unknown as Stage4Decision;
const ids = (d: Stage4Decision) =>
  Object.fromEntries(
    evidenceStoreIds(d, record, { t: 'x', se: 'S' }, null, null).filter(([, v]) => v != null),
  );

describe('the store-id gate', () => {
  it('a number not confirmed and no agreed volume keeps the ids out (as before)', () => {
    expect(ids(decision(false, false))).toEqual({});
  });
  it('the volume two sources agree on lets the ids in', () => {
    expect(ids(decision(false, true))).toEqual({ amazon_jp: 'B000000001', ranobedb: '42' });
  });
  it('never without a confirmed title', () => {
    expect(ids(decision(false, true, false))).toEqual({});
  });
});

describe('the store-id gate by kind', () => {
  const withKind = (kind: string) => {
    const d = decision(false, true);
    return { ...d, values: { ...d.values, kind } } as unknown as Stage4Decision;
  };
  it('a special edition of the volume takes its ids', () => {
    expect(ids(withKind('special edition'))).toEqual({ amazon_jp: 'B000000001', ranobedb: '42' });
  });
  it('a 合本, a sample or a bonus never takes them by the agreed volume', () => {
    for (const k of ['omnibus', 'sample', 'bonus']) expect(ids(withKind(k))).toEqual({});
  });
});
