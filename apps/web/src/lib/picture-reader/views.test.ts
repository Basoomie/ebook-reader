/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { PageSpread } from './page-list';
import {
  clampZoom,
  dimOf,
  isWide,
  lookFilter,
  looksLikeStrip,
  nearestZoomStep,
  pairStarts,
  readBookView,
  resolveView,
  screenPages,
  screenTurnCount,
  viewChoiceOf,
  writeBookView,
  zoomStep
} from './views';

function facts(
  count: number,
  over: { text?: number[]; wide?: number[]; spread?: Record<number, PageSpread> } = {}
) {
  return {
    count,
    isText: (n: number) => !!over.text?.includes(n),
    wide: (n: number) => (over.wide?.includes(n) ? true : undefined),
    spread: (n: number) => over.spread?.[n]
  };
}

const screens = (starts: number[]) => {
  const out: number[][] = [];
  for (let n = 0; n < starts.length; n += 1) if (starts[n] === n) out.push(screenPages(starts, n));
  return out;
};

describe('the view a choice gives', () => {
  it('follows the choice, and on Automatic the screen and the book', () => {
    expect(resolveView('single', { width: 1280, height: 800 }, false)).toBe('single');
    expect(resolveView('auto', { width: 1280, height: 800 }, false)).toBe('double');
    expect(resolveView('auto', { width: 375, height: 812 }, false)).toBe('single');
    expect(resolveView('auto', { width: 1280, height: 800 }, true)).toBe('strip');
    expect(resolveView('double', { width: 375, height: 812 }, true)).toBe('double');
    expect(viewChoiceOf('strip')).toBe('strip');
    expect(viewChoiceOf('nonsense')).toBe('auto');
  });

  it('knows a wide picture and a long-strip book', () => {
    expect(isWide({ w: 2000, h: 1400 })).toBe(true);
    expect(isWide({ w: 1400, h: 2000 })).toBe(false);
    expect(isWide({ w: 1000, h: 1000 })).toBe(false);
    expect(isWide(undefined)).toBe(false);
    const long = { w: 800, h: 12000 };
    const page = { w: 1400, h: 2000 };
    expect(looksLikeStrip([long, long, long, page])).toBe(true);
    expect(looksLikeStrip([long, long])).toBe(false);
    expect(looksLikeStrip([page, page, page, long])).toBe(false);
    expect(looksLikeStrip([undefined, null, page])).toBe(false);
  });
});

describe('two pages', () => {
  it('lets the cover stand alone and pairs the rest', () => {
    expect(screens(pairStarts(facts(6), 'rtl', false))).toEqual([[0], [1, 2], [3, 4], [5]]);
  });

  it('pairs from the cover when the pairs are shifted', () => {
    expect(screens(pairStarts(facts(6), 'rtl', true))).toEqual([
      [0, 1],
      [2, 3],
      [4, 5]
    ]);
  });

  it('shows a wide picture alone and goes on pairing after it', () => {
    expect(screens(pairStarts(facts(8, { wide: [3] }), 'rtl', false))).toEqual([
      [0],
      [1, 2],
      [3],
      [4, 5],
      [6, 7]
    ]);
    // The page before a wide one stands alone too when it has no partner.
    expect(screens(pairStarts(facts(6, { wide: [2] }), 'rtl', false))).toEqual([
      [0],
      [1],
      [2],
      [3, 4],
      [5]
    ]);
  });

  it('never pairs a page of words', () => {
    expect(screens(pairStarts(facts(5, { text: [2] }), 'ltr', true))).toEqual([
      [0, 1],
      [2],
      [3, 4]
    ]);
  });

  it('follows the file where it says on which side a page lies', () => {
    // Right-to-left: a spread starts on the right. Page 2 is a left page: it starts no pair.
    const spread: Record<number, PageSpread> = { 1: 'right', 2: 'left', 3: 'left', 4: 'right' };
    expect(screens(pairStarts(facts(6, { spread }), 'rtl', false))).toEqual([
      [0],
      [1, 2],
      [3],
      [4, 5]
    ]);
    // The same file read left-to-right starts its spreads on the left.
    expect(screens(pairStarts(facts(6, { spread }), 'ltr', false))).toEqual([
      [0],
      [1],
      [2],
      [3, 4],
      [5]
    ]);
    // Shifted, the file's sides are not followed: the pairs start at the cover.
    expect(screens(pairStarts(facts(6, { spread }), 'rtl', true))).toEqual([
      [0, 1],
      [2, 3],
      [4, 5]
    ]);
    expect(screens(pairStarts(facts(4, { spread: { 1: 'center' } }), 'rtl', true))).toEqual([
      [0],
      [1],
      [2, 3]
    ]);
  });

  it('gives the screen of any page, also its second', () => {
    const starts = pairStarts(facts(6), 'rtl', false);
    expect(screenPages(starts, 2)).toEqual([1, 2]);
    expect(screenPages(starts, 0)).toEqual([0]);
    expect(screenPages([], 3)).toEqual([3]);
  });

  it('counts the pages of the screen left, and none for a jump', () => {
    const starts = pairStarts(facts(8, { wide: [3] }), 'rtl', false);
    const lengthOf = (first: number) => screenPages(starts, first).length;
    const chars = (p: number) => (p === 1 ? 40 : 0);
    expect(screenTurnCount(1, 3, lengthOf, chars)).toEqual({ pages: 2, chars: 40 });
    expect(screenTurnCount(3, 4, lengthOf, chars)).toEqual({ pages: 1, chars: 0 });
    expect(screenTurnCount(3, 1, lengthOf, chars)).toEqual({ pages: -2, chars: -40 });
    expect(screenTurnCount(0, 4, lengthOf, chars)).toEqual({ pages: 0, chars: 0 });
    // One page at a time is the same count as before the views existed.
    expect(screenTurnCount(5, 6, () => 1, chars)).toEqual({ pages: 1, chars: 0 });
    expect(screenTurnCount(6, 5, () => 1, chars)).toEqual({ pages: -1, chars: -0 });
  });
});

describe('zoom', () => {
  it('stays between whole page and five times', () => {
    expect(clampZoom(0.3)).toBe(1);
    expect(clampZoom(9)).toBe(5);
    expect(clampZoom(Number.NaN)).toBe(1);
  });

  it('steps up and down from any zoom', () => {
    expect(zoomStep(1, 1)).toBe(1.5);
    expect(zoomStep(1.7, 1)).toBe(2);
    expect(zoomStep(5, 1)).toBe(5);
    expect(zoomStep(1.7, -1)).toBe(1.5);
    expect(zoomStep(1, -1)).toBe(1);
    expect(nearestZoomStep(1.2)).toBe(1);
    expect(nearestZoomStep(2.6)).toBe(3);
  });
});

describe('the look', () => {
  it('is no filter at all when nothing is switched on', () => {
    expect(lookFilter({ invert: false, greyscale: false, dim: 0, blurred: false })).toBe('');
  });

  it('joins what is switched on', () => {
    expect(lookFilter({ invert: true, greyscale: true, dim: 30, blurred: false })).toBe(
      'invert(1) grayscale(1) brightness(0.7)'
    );
    expect(lookFilter({ invert: false, greyscale: false, dim: 0, blurred: true })).toBe(
      'blur(28px)'
    );
    expect(dimOf(200)).toBe(80);
    expect(dimOf('x')).toBe(0);
  });
});

describe('a book’s own view on this device', () => {
  function storage() {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v)
    };
  }

  it('is kept per book and forgotten when emptied', () => {
    const s = storage();
    expect(readBookView(s, 'a')).toEqual({});
    writeBookView(s, 'a', { view: 'strip', direction: 'ltr', split: true, shift: false });
    writeBookView(s, 'b', { shift: true });
    expect(readBookView(s, 'a')).toEqual({ view: 'strip', direction: 'ltr', split: true });
    expect(readBookView(s, 'b')).toEqual({ shift: true });
    writeBookView(s, 'a', {});
    expect(readBookView(s, 'a')).toEqual({});
    expect(readBookView(s, 'b')).toEqual({ shift: true });
  });

  it('reads nothing from a broken store and keeps the newest 500 books', () => {
    const s = storage();
    s.setItem('pictureBookViews', '{not json');
    expect(readBookView(s, 'a')).toEqual({});
    for (let n = 0; n < 505; n += 1) writeBookView(s, `book-${n}`, { shift: true }, n);
    expect(readBookView(s, 'book-0')).toEqual({});
    expect(readBookView(s, 'book-504')).toEqual({ shift: true });
    expect(Object.keys(JSON.parse(s.getItem('pictureBookViews') ?? '{}'))).toHaveLength(500);
  });
});
