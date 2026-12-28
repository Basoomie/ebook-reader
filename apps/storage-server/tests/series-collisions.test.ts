import { describe, expect, it } from 'vitest';
import {
  heldNumberCollisions,
  heldRelatives,
  titlePrints,
  type CollideBook,
} from '../src/cleanup/stage4/series-collisions';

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

describe("a series only the new arrivals' four models give (rules 41)", () => {
  const at = (title: string, name: string | null, index: number | null): CollideBook => ({
    uuid: title,
    title,
    now: { name, index },
    proposal: null,
  });
  const fill = (title: string, name: string, index: number, strong = true): CollideBook => ({
    ...at(title, null, null),
    proposal: { id: 1, auto: true, name, index, strong },
  });

  it('never starts a series beside the one its sister volumes are in', () => {
    const library = [
      at('オナマス【分冊版】(5)', 'オナマス', 5),
      at('オナマス【分冊版】(7)', 'オナマス', 7),
    ];
    const book = fill('オナマス【分冊版】(6)', 'オナマス【分冊版】', 6);
    expect(heldRelatives([...library, book]).get(1)).toContain('オナマス');
    // The library's own name for it: joins them.
    expect(heldRelatives([...library, fill(book.title, 'オナマス', 6)]).size).toBe(0);
  });
  it('is written only when the title prints the series and the number', () => {
    const yes: [string, string, number][] = [
      ['ホタルの嫁入り 1', 'ホタルの嫁入り', 1],
      ['BRAIN VALLEY（下）', 'BRAIN VALLEY', 2],
      ['BANANA FISH ♯1', 'BANANA FISH', 1],
      ['神学校-Noli me tangere- 上', '神学校-Noli me tangere-', 1],
      ['チェンソーマン 018巻', 'チェンソーマン', 18],
      ['清浄道論 第三巻', '清浄道論', 3],
      ['異修羅IX 凶夭増殖巣 BOOK☆WALKER限定書き下ろしショートストーリー', '異修羅', 9.1],
      [
        '異世界はスマートフォンとともに。16 ドラマCD付き特装版',
        '異世界はスマートフォンとともに。',
        16,
      ],
    ];
    for (const [t, n, i] of yes) expect([t, titlePrints(t, n, i)]).toEqual([t, true]);
    const no: [string, string, number | null][] = [
      ['一日目', 'Sword Art Online', 2],
      ['PCショートカットキー大全', 'PC仕事術', 1],
      ['四神青龍記', '四神青龍記', 2],
      ['アズールレーン ラフィーと始める指揮官生活', 'アズールレーン', 1],
      ['二宮繁盛記番外編1はじまりの風景', '二宮繁盛記', 1],
      ['BOOK☆WALKER限定特典 冒険者になりたい娘11', '冒険者になりたい娘', 11],
      ['カール教授のビジネス集中講義（4） 立ち読み版', 'カール教授のビジネス集中講義', 4],
      ['ある本', 'ある本', null],
    ];
    for (const [t, n, i] of no) expect([t, titlePrints(t, n, i)]).toEqual([t, false]);
  });
  it('holds a longer or shorter name of a series the library has', () => {
    const library = [at('ある作品 1', 'ある作品', 1)];
    expect(heldRelatives([...library, fill('ある作品 外伝 1', 'ある作品 外伝', 1)]).size).toBe(1);
  });
  it('lets a new series start, a series be joined, and other decisions alone', () => {
    const library = [
      at('むこうぶち 高レート裏麻雀列伝 （7）', 'むこうぶち 高レート裏麻雀列伝', 7),
      at('別の本', null, null),
      at('ようするに、怪異ではない。', 'シリーズ', 1),
    ];
    const ok = [
      fill('ホタルの嫁入り 1', 'ホタルの嫁入り', 1),
      fill('シリーズ日本近現代史 1 幕末・維新', 'シリーズ日本近現代史', 1),
      fill('むこうぶち 高レート裏麻雀列伝 （6）', 'むこうぶち 高レート裏麻雀列伝', 6),
      fill('むこうぶち 1', 'むこうぶち', 1, false),
    ];
    for (const b of ok) expect(heldRelatives([...library, b]).size).toBe(0);
  });
});
