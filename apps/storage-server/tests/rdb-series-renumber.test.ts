import { describe, expect, it } from 'vitest';
import {
  buildIndex,
  decide,
  matchTitle,
  RdbTally,
  type RdbBook,
  type RdbList,
} from '../src/cleanup/rdb-series/rules';

const S = '鹿の王';
const shika: RdbList = {
  sid: '17057',
  title: S,
  books: [
    { id: '43237', title: `${S} 上 ─生き残った者─`, sort: 1 },
    { id: '43238', title: `${S} 下 ──還って行く者──`, sort: 2 },
    { id: '43239', title: `${S} 水底の橋`, sort: 3 },
    { id: '43240', title: `${S} 外伝 短編集`, sort: 4 },
  ],
};
const idx = buildIndex([shika]);
const mk = (u: string, t: string, i: number | null): RdbBook => ({
  uuid: u,
  title: t,
  series: S,
  index: i,
  hit: matchTitle(idx, t),
});
const run = (books: RdbBook[], who: RdbBook) => {
  const t = new RdbTally();
  for (const b of books) t.add(b);
  return decide(who, t.library(), shika);
};
const jo = mk('a', `${S} 上 ─生き残った者─`, 1);
const ge = mk('b', `${S} 下 ──還って行く者──`, 2);

describe('rule A: a second count inside the list', () => {
  const M = 'マージナル・オペレーション';
  const entries = [
    `${M} 01`,
    `${M} 02`,
    `${M} 06`,
    `${M} [F]`,
    `${M}改 01`,
    `${M}改 02`,
    `${M}改 06`,
  ];
  const list: RdbList = {
    sid: '15251',
    title: M,
    books: entries.map((title, i) => ({ id: String(i + 1), title, sort: i + 1 })),
  };
  const index = buildIndex([list]);
  const book = (title: string, series: string | null, i: number | null): RdbBook => ({
    uuid: title,
    title,
    series,
    index: i,
    hit: matchTitle(index, title),
  });
  const join = (title: string) => {
    const who = book(title, null, null);
    const t = new RdbTally();
    for (const b of [book(`${M} 01`, M, 1), who]) t.add(b);
    return decide(who, t.library(), list);
  };
  it('改 06, the sixth of 改, never joins on 6', () => {
    expect(join(`${M}改 06`)).toMatchObject({ outcome: 'review', index: 6 });
  });
  it('the series’ own volume joins at the number it prints', () => {
    expect(join(`${M} 02`)).toMatchObject({ outcome: 'join', index: 2 });
  });
});

describe('rule A: a number left from books no longer in the series', () => {
  it('水底の橋 on 5 goes to its list place 3', () => {
    const m = mk('c', `${S} 水底の橋`, 5);
    expect(run([jo, ge, m], m)).toMatchObject({ outcome: 'onename', name: S, index: 3 });
  });
  it('stays where a book holds a number between (4 is held)', () => {
    const m = mk('c', `${S} 水底の橋`, 5);
    expect(run([jo, ge, m, mk('d', `${S} 別の本`, 4)], m).outcome).toBe('same');
  });
  it('stays where another book is off its list place', () => {
    const m = mk('c', `${S} 水底の橋`, 5);
    expect(run([jo, mk('b', `${S} 下 ──還って行く者──`, 7), m], m).outcome).toBe('same');
  });
  it('a side book on N.5 is never renumbered', () => {
    const side = mk('e', `${S} 外伝 短編集`, 2.5);
    expect(run([jo, ge, side], side).outcome).toBe('same');
  });
});
