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
