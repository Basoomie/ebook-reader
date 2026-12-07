/**
 * Stage-4 rules 34 (2026-12-06, the no-regression check): a book on its own place in Amazon's list
 * that RanobeDB lists as a series of its own makes Amazon's list order the series (左遷先は女性都市！TB,
 * Amazon's 4 of 6, a one-book RanobeDB series; RanobeDB's main list skips it and puts MI, Amazon's 5,
 * on 4). Fixture: the series step's inputs on a live copy with rule A's three put-backs simulated
 * (TB back on 4, ダイブ！～潜水系～ on 1, クールな公爵様のゆゆしき恋情 外伝 on 2.5; sdc-series-replay).
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  AMAZON_PLACE_SURE,
  orderSeries,
  type SeriesBook,
} from '../src/cleanup/stage4/series-order';

const FX = join(__dirname, 'fixtures', 'series-rules34.json');
const fx = existsSync(FX)
  ? (JSON.parse(readFileSync(FX, 'utf8')) as Record<string, SeriesBook[]>)
  : {};
const choose = (series: string) => {
  const books = fx[series];
  const byUuid = new Map(orderSeries(books).map((x) => [x.uuid, x]));
  return (id: number) => {
    const b = books.find((x) => x.calibreId === id)!;
    const c = byUuid.get(b.uuid);
    return { index: c ? c.index : b.index, from: c?.from ?? null, review: c?.review ?? null };
  };
};

describe('左遷先は女性都市！: TB on 4 and MI on 5, as Amazon numbers them', () => {
  it('TB and MI on their Amazon places, automatic', () => {
    const c = choose('左遷先は女性都市!');
    expect(c(11790)).toMatchObject({ index: 4, from: AMAZON_PLACE_SURE, review: null });
    expect(c(14551)).toMatchObject({ index: 5, from: AMAZON_PLACE_SURE, review: null });
  });
  it('1, R and H keep 1-3', () => {
    const c = choose('左遷先は女性都市!');
    expect(c(9473).index).toBe(1);
    expect(c(5751).index).toBe(2);
    expect(c(12119).index).toBe(3);
  });
});

describe('the other two put-backs', () => {
  it('ダイブ: nothing automatic (Calibre keeps 1 and 2)', () => {
    const c = choose('ダイブ');
    expect(c(62155).review).not.toBeNull();
    expect(c(62153).review).not.toBeNull();
  });
  it('クールな公爵様のゆゆしき恋情: 1, 2 and the 外伝 on 2.5', () => {
    const c = choose('クールな公爵様のゆゆしき恋情');
    expect(c(54527).index).toBe(1);
    expect(c(54531).index).toBe(2);
    expect(c(54529).index).toBe(2.5);
  });
});
