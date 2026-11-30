/**
 * Store links in a series, Natively part: reading Natively's book and series pages, and the rule
 * that picks the volume that is the book.
 */
import { describe, expect, it } from 'vitest';
import {
  nativelySeriesOf,
  parseNativelySeries,
  pickNativelyItem,
} from '../src/cleanup/series-links/natively-series';

// Cut from Natively's own pages for 薬屋のひとりごと (2026-11-30).
const BOOK_PAGE =
  '<div class="author"><a href="/author/x/">日向 夏</a></div><div class="series"><span>volume <!-- -->2<!-- --> of</span> <a href="/series/77078e9a0a/">薬屋のひとりごと</a></div><a href="/series/14d778cb0f/">The Apothecary Diaries (Light Novel)</a>';
const item = (n: number, id: string, title: string) =>
  `<div class="item-meta-content"><div class="item-type-notice">(<!-- -->Book<!-- --> #<!-- -->${n}<!-- -->)</div><a class="title" title="${title}" target="" href="/book/${id}/">${title}</a><div class="ratings-display"></div></div>`;
const SERIES_PAGE = [
  item(1, '58b185c486', '薬屋のひとりごと 1'),
  item(2, '04738a9ced', '薬屋のひとりごと 2'),
  item(7, '57c1955169', '薬屋のひとりごと 7'),
  item(7, '57c1955170', '薬屋のひとりごと 7 特装版'),
].join('');

describe('Natively series pages', () => {
  it("reads the book's own series, not the related ones", () => {
    expect(nativelySeriesOf(BOOK_PAGE)).toBe('77078e9a0a');
    expect(nativelySeriesOf('<div class="x"></div>')).toBeNull();
  });
  it('reads each volume with its place, id and title', () => {
    expect(parseNativelySeries(SERIES_PAGE).slice(0, 2)).toEqual([
      { id: '58b185c486', num: 1, title: '薬屋のひとりごと 1' },
      { id: '04738a9ced', num: 2, title: '薬屋のひとりごと 2' },
    ]);
  });
  it('picks the one volume on the number whose title is the book or prints the number', () => {
    const items = parseNativelySeries(SERIES_PAGE);
    // Volume 1's Calibre title has no number: the page's title prints 1 after the series name.
    expect(
      pickNativelyItem(items, { title: '薬屋のひとりごと', series: '薬屋のひとりごと', index: 1 })
        ?.id,
    ).toBe('58b185c486');
    expect(
      pickNativelyItem(items, { title: '薬屋のひとりごと 2', series: '薬屋のひとりごと', index: 2 })
        ?.id,
    ).toBe('04738a9ced');
  });
  it('never picks when two volumes share the number, none is on it, or the title is another', () => {
    const items = parseNativelySeries(SERIES_PAGE);
    expect(
      pickNativelyItem(items, {
        title: '薬屋のひとりごと 7',
        series: '薬屋のひとりごと',
        index: 7,
      }),
    ).toBeNull();
    expect(
      pickNativelyItem(items, {
        title: '薬屋のひとりごと 3',
        series: '薬屋のひとりごと',
        index: 3,
      }),
    ).toBeNull();
    expect(pickNativelyItem(items, { title: '別の本', series: '別の本', index: 2 })).toBeNull();
    expect(
      pickNativelyItem(items, { title: '薬屋のひとりごと 2', series: null, index: null }),
    ).toBeNull();
  });
});
