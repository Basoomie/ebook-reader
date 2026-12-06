/**
 * Stage-4 rules 33 (2026-12-06, the no-regression check of the series audit): Amazon's list place
 * where Amazon's list orders the series against RanobeDB's, two volumes on theirs beside it, is
 * automatic (無責任シリーズ 外伝 and キッズ, counted straight through as Amazon numbers them), and a
 * work's own count inside a series follows the series list (NEXT BOX GTAきみとあさまで I-IV).
 * Fixture: the two series' inputs to the series step, from a live copy (sdc-series-replay).
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  AMAZON_PLACE_SURE,
  orderSeries,
  SUBWORK_PLACE,
  subWorkPrefix,
  type SeriesBook,
} from '../src/cleanup/stage4/series-order';

const NB = 'GENESISシリーズ 境界線上のホライゾン NEXT BOX';

describe('the words before a sub-work count', () => {
  it('reads the work before its own count', () => {
    expect(subWorkPrefix(`${NB} GTAきみとあさまでIII`, NB)).toBe(
      subWorkPrefix(`${NB} GTAきみとあさまでI`, NB),
    );
    expect(subWorkPrefix(`${NB} GTAきみとあさまでIII`, NB)).not.toBeNull();
  });
  it('a number right after the name is the series volume, no sub-work', () => {
    expect(subWorkPrefix('闇の皇太子19 光と闇のロマンス', '闇の皇太子')).toBeNull();
    expect(subWorkPrefix(`${NB} 序章編`, NB)).toBeNull();
    expect(subWorkPrefix(`${NB} GTA喧嘩と花火`, NB)).toBeNull();
  });
});

const FX = join(__dirname, 'fixtures', 'series-rules33.json');
const fx = existsSync(FX)
  ? (JSON.parse(readFileSync(FX, 'utf8')) as Record<string, SeriesBook[]>)
  : {};
const choose = (series: string) => {
  const books = fx[series];
  const byUuid = new Map(orderSeries(books).map((x) => [x.uuid, x]));
  return (id: number) => {
    const b = books.find((x) => x.calibreId === id)!;
    const c = byUuid.get(b.uuid);
    return { index: c ? c.index : b.index, from: c?.from ?? null, guess: !!c?.guess };
  };
};

describe('NEXT BOX: GTAきみとあさまで I-IV on their list places, not 1-4', () => {
  it('I-IV go to 9-12, Amazon list places beside 序章編 and HDDD on theirs', () => {
    const c = choose(NB);
    expect(c(73906)).toMatchObject({ index: 9, from: SUBWORK_PLACE });
    expect(c(73904)).toMatchObject({ index: 10, from: SUBWORK_PLACE });
    expect(c(73903)).toMatchObject({ index: 11, from: SUBWORK_PLACE });
    expect(c(73905)).toMatchObject({ index: 12, from: SUBWORK_PLACE });
  });
  it('序章編 and HDDD keep 1-4', () => {
    const c = choose(NB);
    expect(c(73914).index).toBe(1);
    expect(c(73911).index).toBe(2);
    expect(c(73913).index).toBe(3);
    expect(c(73912).index).toBe(4);
  });
});

describe('無責任シリーズ: Amazon list places, counted straight through', () => {
  it('main volumes on their printed numbers, 外伝 and キッズ after them, automatic', () => {
    const c = choose('無責任シリーズ');
    expect(c(18677)).toMatchObject({ index: 4, from: AMAZON_PLACE_SURE }); // 4 (Calibre 5)
    expect(c(18682)).toMatchObject({ index: 9, from: AMAZON_PLACE_SURE }); // 9 (Calibre 11)
    expect(c(18678)).toMatchObject({ index: 10, from: AMAZON_PLACE_SURE }); // 外伝1 (Calibre 4)
    expect(c(18660)).toMatchObject({ index: 15, from: AMAZON_PLACE_SURE }); // 外伝6
    expect(c(18691)).toMatchObject({ index: 17, from: AMAZON_PLACE_SURE }); // キッズ2 (Calibre 2)
    expect(c(18688)).toMatchObject({ index: 35, from: AMAZON_PLACE_SURE }); // 三国志10 (Calibre 10)
  });
});

describe('a place in another Amazon list is no automatic number', () => {
  it('パパのいうことを聞きなさい！ after 1 is on 1 only in the after list: not a sure place', () => {
    const c = choose('パパのいうことを聞きなさい!');
    expect(c(67650).from).not.toBe(AMAZON_PLACE_SURE);
    expect(c(67650).from).not.toBe(SUBWORK_PLACE);
    expect(c(65963).index).toBe(1); // volume 1 keeps 1
  });
});
