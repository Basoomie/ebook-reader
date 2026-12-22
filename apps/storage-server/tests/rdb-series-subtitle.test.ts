/**
 * Series from RanobeDB, rules 2 (2026-12-21): a number in the subtitle every entry of a series
 * carries is no volume's (魔王と聖女が導く冒険者ライフ ―魔法適性0だけど…― was written as volume 0),
 * and a book without an EPUB is matched to no entry (its form is not known).
 */
import { describe, expect, it } from 'vitest';
import { noRanobedbBook } from '../src/cleanup/rdb-series/pass';
import {
  RdbTally,
  decide,
  seriesSubtitle,
  withoutSeriesSubtitle,
  type RdbBook,
  type RdbList,
} from '../src/cleanup/rdb-series/rules';

const S = '魔王と聖女が導く冒険者ライフ';
const SUB = '―魔法適性0だけど極大魔力に覚醒しました―';
const list: RdbList = {
  sid: '11169',
  title: S,
  books: [
    { id: '29912', title: `${S} ${SUB}`, sort: 1 },
    { id: '30899', title: `${S}2 ${SUB}`, sort: 2 },
  ],
};
const hit = (bid: string) => ({ sid: '11169', bid, group: 'g' });
const v2: RdbBook = {
  uuid: 'v2',
  title: `${S}2 ${SUB}`,
  series: S,
  index: 2,
  hit: hit('30899'),
  authors: ['A'],
};
/** Volume 1 as the card wrote it on 2026-12-02: number 0, read from the subtitle. */
const v1: RdbBook = {
  uuid: 'v1',
  title: `${S} ${SUB}`,
  series: S,
  index: 0,
  hit: hit('29912'),
  authors: ['A'],
  wrote: { name: S, index: 0, fromName: null, fromIndex: null },
};
/** A second copy of volume 1 with no series (its 0 written full width). */
const copy: RdbBook = {
  uuid: 'copy',
  title: `${S} ―魔法適性０だけど極大魔力に覚醒しました―`,
  series: null,
  index: null,
  hit: hit('29912'),
  authors: ['A'],
};
const run = (books: RdbBook[], who: RdbBook, l = list) => {
  const t = new RdbTally();
  for (const b of books) t.add(b);
  return decide(who, t.library(), l);
};
const listOf = (...titles: string[]): RdbList => ({
  sid: 's',
  title: 'x',
  books: titles.map((title, i) => ({ id: String(i), title, sort: i + 1 })),
});

describe('the subtitle every entry of a series carries', () => {
  it('is found from its opening mark on, only when it holds a number', () => {
    expect(seriesSubtitle(list)).toBe(SUB);
    // A volume's own number or word before the shared words is not the subtitle's.
    expect(
      seriesSubtitle(
        listOf(
          'Only Sense Online 9 ―オンリーセンス・オンライン―',
          'Only Sense Online 19 ―オンリーセンス・オンライン―',
        ),
      ),
    ).toBeNull();
    expect(seriesSubtitle(listOf('ようこそ 2年生編1', 'ようこそ 3年生編1'))).toBeNull();
    expect(seriesSubtitle(listOf('X 1', 'X 11'))).toBeNull();
    expect(seriesSubtitle(listOf(`${S} ${SUB}`))).toBeNull();
    // One entry without it: no subtitle of the series.
    expect(seriesSubtitle(listOf(`${S} ${SUB}`, `${S}2 ${SUB}`, `${S} 外伝`))).toBeNull();
  });
  it('is set aside from a title whatever its spaces and width; other titles stay', () => {
    expect(withoutSeriesSubtitle(copy.title, SUB)).toBe(S);
    expect(withoutSeriesSubtitle(v2.title, SUB)).toBe(`${S}2`);
    expect(withoutSeriesSubtitle(`${S} 外伝`, SUB)).toBe(`${S} 外伝`);
    expect(withoutSeriesSubtitle(SUB, SUB)).toBe(SUB);
  });
});

describe('a number in the series’ subtitle is no volume’s', () => {
  it('the card’s own write of it goes to the book’s list place', () => {
    expect(run([v1, v2], v1)).toMatchObject({ outcome: 'onename', name: S, index: 1 });
  });
  it('volume 2 stays as it is', () => {
    expect(run([v1, v2], v2).outcome).toBe('same');
  });
  it('a copy with no series is never offered the subtitle’s number', () => {
    // While volume 1 sits on 0 the series' numbers don't follow the list: review, on 1.
    expect(run([v1, v2, copy], copy)).toMatchObject({ outcome: 'review', index: 1 });
    // Once volume 1 is on 1 it joins there.
    const fixed = { ...v1, index: 1, wrote: { ...v1.wrote!, index: 1 } };
    expect(run([fixed, v2, copy], copy)).toMatchObject({ outcome: 'join', name: S, index: 1 });
  });
  it('a 0 the card did not write, or that Calibre no longer holds as written, is left', () => {
    expect(run([{ ...v1, wrote: null }, v2], { ...v1, wrote: null }).outcome).toBe('same');
    const moved = { ...v1, index: 3 };
    expect(run([moved, v2], moved).outcome).toBe('same');
  });
  it('is left where no other book of the series sits on its list place, or one holds the place', () => {
    expect(run([v1], v1).outcome).toBe('same');
    const off = { ...v2, index: 5 };
    expect(run([v1, off], v1).outcome).toBe('same');
    const other: RdbBook = { uuid: 'o', title: `${S} 別の本`, series: S, index: 1, hit: null };
    expect(run([v1, v2, other], v1).outcome).toBe('same');
  });
});

describe('a book without an EPUB (rules 2)', () => {
  it('is matched to no entry: nothing says yet whether it is the novel or its manga', () => {
    // 薬屋のひとりごと(12), a ZIP of the manga with no format tag: it had matched the novel's volume 12.
    expect(noRanobedbBook(false, { tags: ['TMW-collection-7'], filePath: null })).toBe('no-epub');
    expect(noRanobedbBook(false, { tags: [], filePath: '' })).toBe('no-epub');
  });
  it('a book with an EPUB is matched as before; a manga or picture book is a comic as before', () => {
    expect(noRanobedbBook(false, { tags: ['ライトノベル'], filePath: 'a/b.epub' })).toBeNull();
    expect(noRanobedbBook(false, { tags: [], filePath: 'a/b.epub' })).toBeNull();
    expect(noRanobedbBook(true, { tags: [], filePath: 'a/b.epub' })).toBe('comic');
    expect(noRanobedbBook(false, { tags: ['マンガ'], filePath: 'a/b.epub' })).toBe('comic');
    expect(noRanobedbBook(false, { tags: ['画像のみ'], filePath: null })).toBe('comic');
  });
  it('a book the reader’s copy does not show is matched as before', () => {
    expect(noRanobedbBook(false, null)).toBeNull();
  });
});
