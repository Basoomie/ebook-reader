/**
 * Series audit R2 (2026-12-03): rule B reads a children's edition from the book's own Amazon record
 * (by its saved ASIN), joins an edition series it made before, and numbers by the edition list's
 * place. Cases from japanese-library (m17, 2026-12-03).
 */
import { describe, expect, it } from 'vitest';
import { EditionTally, ownEditionOf, type EditionBook } from '../src/cleanup/rdb-series/rules';

describe('ownEditionOf', () => {
  it("reads the imprint bracket and the edition list's place", () => {
    expect(
      ownEditionOf({
        title: '【TOジュニア文庫】本好きの下剋上　第二部　神殿の巫女見習い１',
        searched: false,
        series: '全24冊中7番目の本   【TOジュニア文庫】本好きの下剋上',
      }),
    ).toEqual({ imprint: 'TOジュニア文庫', place: 7 });
  });
  it('takes the bracket that ends with the imprint, not 「つばさ文庫版」', () => {
    expect(
      ownEditionOf({
        title: '鹿の王　４ 鹿の王（つばさ文庫版） (角川つばさ文庫)',
        searched: false,
        series: '全4冊中4番目の本   鹿の王',
      }),
    ).toEqual({ imprint: '角川つばさ文庫', place: null });
  });
  it('a search pick, or a record naming no children imprint, gives nothing', () => {
    expect(
      ownEditionOf({
        title: '【TOジュニア文庫】本好きの下剋上　第一部　兵士の娘　短編集',
        searched: true,
      }),
    ).toBeNull();
    expect(
      ownEditionOf({ title: '本好きの下剋上 第一部 (TOブックスラノベ)', searched: false }),
    ).toBeNull();
    expect(ownEditionOf(null)).toBeNull();
  });
});

const tally = (books: EditionBook[]) => {
  const t = new EditionTally();
  for (const b of books) t.add(b);
  return t.decide();
};
const jr = (place: number) => ({ imprint: 'TOジュニア文庫', place });

describe('rule B with the book’s own record', () => {
  it("joins the edition series made before, numbered by the edition list's place", () => {
    const d = tally([
      {
        uuid: 'a',
        title: '本好きの下剋上 第一部 兵士の娘1',
        series: '本好きの下剋上',
        index: 1,
        label: null,
        own: jr(1),
      },
      {
        uuid: 'b',
        title: '本好きの下剋上 第二部 神殿の巫女見習い1',
        series: '本好きの下剋上',
        index: 7,
        label: null,
        own: jr(7),
      },
      {
        uuid: 'c',
        title: '本好きの下剋上 第一部 兵士の娘 短編集',
        series: '本好きの下剋上',
        index: 1,
        label: 'TOジュニア文庫',
        own: null,
      },
      {
        uuid: 'd',
        title: '【合本版 第一部】本好きの下剋上（全3巻）',
        series: '本好きの下剋上',
        index: 3.9,
        label: null,
      },
      {
        uuid: 'e',
        title: '本好きの下剋上 第一部 兵士の娘3',
        series: '本好きの下剋上(TOジュニア文庫)',
        index: 3,
        label: 'TOジュニア文庫',
      },
    ]);
    expect(d.get('a')).toMatchObject({
      outcome: 'edition',
      name: '本好きの下剋上(TOジュニア文庫)',
      index: 1,
    });
    expect(d.get('b')).toMatchObject({
      outcome: 'edition',
      name: '本好きの下剋上(TOジュニア文庫)',
      index: 7,
    });
    expect(d.get('c')).toMatchObject({ outcome: 'review', why: 'A side book of the edition' });
    expect(d.has('d')).toBe(false);
  });
  it("a side book naming its part follows the part's last volume of the edition (row 13)", () => {
    // 本好き junior: 第一部 1-6 on 1-6 and 第二部 1 on 7 in the edition's series; the junior 第一部
    // 短編集 (「第一部」と「第二部」の間の物語) left under 本好きの下剋上 beside the regular 合本.
    const name = '本好きの下剋上(TOジュニア文庫)';
    const edition = (skip: number[] = []): EditionBook[] => [
      ...[1, 2, 3, 4, 5, 6]
        .filter((n) => !skip.includes(n))
        .map((n) => ({
          uuid: `v${n}`,
          title: `本好きの下剋上 第一部 兵士の娘${n}`,
          series: name,
          index: n,
          label: null,
        })),
      {
        uuid: 'v7',
        title: '本好きの下剋上 第二部 神殿の巫女見習い1',
        series: name,
        index: 7,
        label: null,
      },
      {
        uuid: 'side',
        title: '本好きの下剋上 第一部 兵士の娘 短編集',
        series: '本好きの下剋上',
        index: 1,
        label: 'TOジュニア文庫',
      },
      {
        uuid: 'omnibus',
        title: '【合本版 第一部】本好きの下剋上（全3巻） 本好きの下剋上（合本版）',
        series: '本好きの下剋上',
        index: 3.9,
        label: null,
      },
    ];
    expect(tally(edition()).get('side')).toMatchObject({
      outcome: 'edition',
      name,
      index: 6.5,
      why: 'Another edition: TOジュニア文庫, a side book after the last volume of 第1部',
    });
    expect(tally(edition()).has('omnibus')).toBe(false);
    // The part's last volume missing from the library: not known where the part ends.
    expect(tally(edition([6])).get('side')).toMatchObject({
      outcome: 'review',
      why: 'A side book of the edition',
    });
    // 6.5 already held in the edition: review.
    const held = edition();
    held.push({
      uuid: 'x',
      title: '本好きの下剋上 第一部 番外',
      series: name,
      index: 6.5,
      label: null,
    });
    expect(tally(held).get('side')).toMatchObject({ outcome: 'review' });
  });
  it('a series first published by a children imprint stays as it is', () => {
    const d = tally([
      {
        uuid: 'a',
        title: '夜カフェ 1',
        series: '夜カフェ',
        index: 1,
        label: null,
        own: { imprint: '青い鳥文庫', place: 1 },
      },
      {
        uuid: 'b',
        title: '夜カフェ 2',
        series: '夜カフェ',
        index: 2,
        label: null,
        own: { imprint: '青い鳥文庫', place: 2 },
      },
      { uuid: 'c', title: '夜カフェ 3', series: '夜カフェ', index: 3, label: null },
    ]);
    expect(d.size).toBe(0);
  });
  it('the children copy beside the main volume on one number moves to its edition', () => {
    const d = tally([
      {
        uuid: 'a',
        title: '最弱テイマーはゴミ拾いの旅を始めました。1',
        series: '最弱テイマーはゴミ拾いの旅を始めました。',
        index: 1,
        label: null,
        own: jr(1),
      },
      {
        uuid: 'b',
        title: '最弱テイマーはゴミ拾いの旅を始めました。',
        series: '最弱テイマーはゴミ拾いの旅を始めました。',
        index: 1,
        label: null,
      },
      {
        uuid: 'c',
        title: '最弱テイマーはゴミ拾いの旅を始めました。2',
        series: '最弱テイマーはゴミ拾いの旅を始めました。',
        index: 2,
        label: null,
      },
    ]);
    expect(d.get('a')).toMatchObject({
      outcome: 'edition',
      name: '最弱テイマーはゴミ拾いの旅を始めました。(TOジュニア文庫)',
      index: 1,
    });
    expect(d.has('b')).toBe(false);
  });
});
