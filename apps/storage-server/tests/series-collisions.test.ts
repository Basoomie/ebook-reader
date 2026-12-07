import { describe, expect, it } from 'vitest';
import { heldNumberCollisions, type CollideBook } from '../src/cleanup/stage4/series-collisions';

const S = '優等生がアダルトグッズを買いに来た';
const book = (
  uuid: string,
  title: string,
  now: [string | null, number | null],
  proposal?: [number, boolean, string | null, number | null],
): CollideBook => ({
  uuid,
  title,
  now: { name: now[0], index: now[1] },
  proposal: proposal
    ? { id: proposal[0], auto: proposal[1], name: proposal[2], index: proposal[3] }
    : null,
});

describe('rules 34: an automatic series change never lands on a number another book keeps', () => {
  it('優等生 2 is held while 「1 下」 keeps 2 (its own change in review)', () => {
    const h = heldNumberCollisions([
      book('a', `${S} 1 上`, [S, 1]),
      book('b', `${S} 1 下`, [S, 2], [11, false, S, 1]),
      book('c', `${S} 2`, [null, null], [12, true, S, 2]),
    ]);
    expect([...h.keys()]).toEqual([12]);
    expect(h.get(12)).toContain(`${S} 1 下`);
  });

  it('goes on when the book on that number moves away automatically', () => {
    const h = heldNumberCollisions([
      book('b', `${S} 1 下`, [S, 2], [11, true, S, 3]),
      book('c', `${S} 2`, [null, null], [12, true, S, 2]),
    ]);
    expect(h.size).toBe(0);
  });

  it('a held change reaches the next one: a renumbering in a row is held together', () => {
    // B 2 -> 3 meets C on 3 (kept), so B stays on 2, and A 1 -> 2 meets it.
    const h = heldNumberCollisions([
      book('a', 'A', ['X', 1], [1, true, 'X', 2]),
      book('b', 'B', ['X', 2], [2, true, 'X', 3]),
      book('c', 'C', ['X', 3]),
    ]);
    expect([...h.keys()].sort()).toEqual([1, 2]);
  });

  it('two automatic changes onto one number are both held', () => {
    const h = heldNumberCollisions([
      book('a', 'A', [null, null], [1, true, 'X', 4]),
      book('b', 'B', [null, null], [2, true, 'X', 4]),
    ]);
    expect([...h.keys()].sort()).toEqual([1, 2]);
  });

  it('a respelling in place, and books already sharing a number in Calibre, are left alone', () => {
    const h = heldNumberCollisions([
      book('a', 'A', ['干物妹!うまるちゃんN', 1], [1, true, '干物妹！うまるちゃんN', 1]),
      book('b', 'copy 1', ['Y', 1], [2, true, 'Y', 1]),
      book('c', 'copy 2', ['Y', 1]),
    ]);
    expect(h.size).toBe(0);
  });

  it('a book with no number and another series name are not the same place', () => {
    const h = heldNumberCollisions([
      book('a', 'A', ['X', null], [1, true, 'X', 2]),
      book('b', 'B', ['Z', 2]),
      book('c', 'C', ['X', null]),
    ]);
    expect(h.size).toBe(0);
  });
});
