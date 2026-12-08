import { describe, expect, it } from 'vitest';
import { EditionTally, type EditionBook } from '../src/cleanup/rdb-series/rules';

const S = '鹿の王';
const bk = (
  id: number,
  title: string,
  index: number | null,
  label: string,
  listed: boolean,
): EditionBook => ({
  uuid: `u${id}`,
  title,
  series: S,
  index,
  label,
  id,
  listed,
});
const run = (books: EditionBook[], held: [number, number][]) => {
  const t = new EditionTally();
  for (const x of books) t.add(x);
  return t.decide((h, b) => held.some(([x, y]) => x === h && y === b));
};

describe('rule B: an edition RanobeDB does not list', () => {
  const hard = [bk(1, `${S} 上`, 1, '角川書店', true), bk(2, `${S} 下`, 2, '角川書店', true)];
  const bunko = [1, 2, 3, 4].map((n) => bk(10 + n, `${S} ${n}`, n + 2, '角川文庫', false));
  const held: [number, number][] = [
    [1, 11],
    [1, 12],
    [2, 13],
    [2, 14],
  ];

  it('角川文庫 1-4, held by the hardcover, go to 「鹿の王(角川文庫)」 on their own numbers', () => {
    const d = run([...hard, ...bunko], held);
    for (const n of [1, 2, 3, 4]) {
      expect(d.get(`u${10 + n}`)).toMatchObject({
        outcome: 'edition',
        name: `${S}(角川文庫)`,
        index: n,
      });
    }
    expect(d.has('u1')).toBe(false);
  });

  it('a volume held by the same imprint’s omnibus N.9 stays (幼女無双 2.9 holds 1)', () => {
    const d = run(
      [bk(1, 'X 2.9', 2.9, '一二三書房', true), bk(2, 'X 1', 1, '一二三書房', false)],
      [[1, 2]],
    );
    expect(d.has('u2')).toBe(false);
  });

  it('no stage-3 measure, nothing moves', () => {
    expect(run([...hard, ...bunko], []).size).toBe(0);
  });

  it('two imprints among the moving books: review', () => {
    const mixed = [...bunko.slice(0, 3), bk(14, `${S} 4`, 6, '講談社文庫', false)];
    const d = run([...hard, ...mixed], held);
    expect(d.get('u11')?.outcome).toBe('review');
  });
});

describe('rule B: a part’s omnibus goes after the part’s last volume', () => {
  const H = '本好きの下剋上 〜司書になるためには手段を選んでいられません〜';
  const v = (id: number, part: string, n: number, idx: number): EditionBook => ({
    uuid: `v${id}`,
    title: `${H} 第${part}部 領主の養女${n}`,
    series: H,
    index: idx,
    label: null,
    id,
    listed: true,
  });
  const third = [1, 2, 3, 4, 5].map((n) => v(n, '三', n, 7 + n));
  const om = {
    uuid: 'om',
    title: '【合本版 第三部】本好きの下剋上（全5巻） 本好きの下剋上（合本版）',
  };
  const run = (books: EditionBook[], o = om) => {
    const t = new EditionTally();
    for (const b of books) t.add(b);
    t.addOmnibus(o);
    return t.decide();
  };
  it('第三部 (全5巻) beside 8-12 goes on 12.9', () => {
    expect(run(third).get('om')).toMatchObject({ outcome: 'join', name: H, index: 12.9 });
  });
  it('stays when the series holds another count of the part', () => {
    expect(run(third.slice(0, 4)).has('om')).toBe(false);
  });
  it('stays when the part’s volumes are not on consecutive numbers', () => {
    expect(run([...third.slice(0, 4), v(5, '三', 5, 14)]).has('om')).toBe(false);
  });
  it('stays when its title names another work', () => {
    expect(run(third, { uuid: 'om', title: '【合本版 第三部】別の作品（全5巻）' }).has('om')).toBe(
      false,
    );
  });
});
