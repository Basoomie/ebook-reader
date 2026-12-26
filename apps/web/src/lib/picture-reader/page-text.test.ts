/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  byPage,
  drawnRect,
  hitSnippet,
  isPageText,
  layBlock,
  pageTextChars,
  pageTextMinSizeOf,
  pageTextModeOf,
  searchPageText,
  textLength,
  textOfPage,
  wordPageText,
  type PageText
} from './page-text';

// A bubble of two vertical lines, shaped like the job's result (the server's test holds real pages).
const bubble = {
  box: [617, 118, 673, 263],
  vertical: true,
  size: 21,
  lines: [
    {
      t: 'あの子誰？',
      q: [
        [650, 120],
        [671, 120],
        [671, 222],
        [650, 222]
      ]
    },
    {
      t: 'めっちゃ可愛い．．．',
      q: [
        [620, 119],
        [642, 119],
        [642, 262],
        [620, 262]
      ]
    }
  ]
};
const page: PageText = {
  n: 19,
  w: 844,
  h: 1200,
  blocks: [
    bubble,
    { box: [10, 10, 210, 40], vertical: false, size: 0, lines: [{ t: 'ＹＯＵＮＧ animal' }] }
  ]
};

describe('a bubble laid over its picture', () => {
  it('puts each line on its printed line, inside the bubble', () => {
    const laid = layBlock(bubble);
    expect(laid).toMatchObject({ left: 617, top: 118, width: 56, height: 145, vertical: true });
    expect(laid.lines.map((l) => l.text)).toEqual(['あの子誰？', 'めっちゃ可愛い．．．']);
    // The first line is the right one (vertical text reads right to left).
    expect(laid.lines[0].left).toBeGreaterThan(laid.lines[1].left);
    for (const line of laid.lines) {
      expect(line.left).toBeGreaterThanOrEqual(0);
      expect(line.left + line.width).toBeLessThanOrEqual(laid.width);
      expect(line.top + line.height).toBeLessThanOrEqual(laid.height);
    }
  });

  it('never sets a line longer than its printed line, nor larger than the print', () => {
    const laid = layBlock(bubble);
    for (const line of laid.lines) {
      expect(line.size).toBeLessThanOrEqual(21);
      expect(line.size * textLength(line.text, true)).toBeLessThanOrEqual(line.height + 0.001);
    }
    // Five characters on a 102 px line: the print's own size fits.
    expect(laid.lines[0].size).toBeCloseTo(102 / 5, 5);
  });

  it('uses the block’s box for a line without a place of its own (a scan’s line)', () => {
    const laid = layBlock(page.blocks[1]);
    expect(laid.lines[0]).toMatchObject({ left: 0, top: 0, width: 200, height: 30 });
    expect(laid.lines[0].size).toBeLessThanOrEqual(30 * 1.2);
    expect(laid.lines[0].size * textLength('ＹＯＵＮＧ animal', false)).toBeLessThanOrEqual(
      200.001
    );
  });
});

describe('where a picture is drawn in its element', () => {
  const natural = { width: 800, height: 1200 };

  it('follows object-fit: contain and its position', () => {
    expect(drawnRect({ width: 1000, height: 600 }, natural, 'contain', '50% 50%')).toEqual({
      left: 300,
      top: 0,
      width: 400,
      height: 600
    });
    expect(drawnRect({ width: 1000, height: 600 }, natural, 'contain', '0% 50%').left).toBe(0);
    expect(drawnRect({ width: 1000, height: 600 }, natural, 'contain', '100% 50%').left).toBe(600);
  });

  it('follows object-fit: cover for a wide page shown half by half', () => {
    // A two-page picture 1600x1200 in a 400x600 element showing its right half.
    const right = drawnRect(
      { width: 400, height: 600 },
      { width: 1600, height: 1200 },
      'cover',
      '100% 50%'
    );
    expect(right).toEqual({ left: -400, top: 0, width: 800, height: 600 });
    const left = drawnRect(
      { width: 400, height: 600 },
      { width: 1600, height: 1200 },
      'cover',
      '0% 50%'
    );
    expect(Math.abs(left.left)).toBe(0);
  });

  it('fills the element when the picture is sized by the element itself', () => {
    expect(drawnRect({ width: 400, height: 600 }, natural, 'fill', '50% 50%')).toEqual({
      left: 0,
      top: 0,
      width: 400,
      height: 600
    });
  });
});

describe('a page’s text and the search', () => {
  const text = { pages: [{ ...page, n: 3 }, page] };

  it('gives the bubbles in reading order and counts their characters', () => {
    expect(textOfPage(page)).toEqual(['あの子誰？めっちゃ可愛い．．．', 'ＹＯＵＮＧ animal']);
    expect(pageTextChars(page)).toBe(15 + 11);
    expect(textOfPage(undefined)).toEqual([]);
    expect(byPage(text).get(19)).toBe(page);
  });

  it('finds words inside a bubble, pages in order, whatever the width, case or kana', () => {
    const hits = searchPageText(text, 'めっちゃ');
    expect(hits.map((h) => h.n)).toEqual([3, 19]);
    expect(hits[0].text.slice(hits[0].start, hits[0].end)).toBe('めっちゃ');
    expect(searchPageText(text, 'メッチャ')).toHaveLength(2);
    const latin = searchPageText(text, 'young ANIMAL');
    expect(latin).toHaveLength(2);
    expect(latin[0].text.slice(latin[0].start, latin[0].end)).toBe('ＹＯＵＮＧ animal');
    expect(searchPageText(text, '   ')).toEqual([]);
    expect(searchPageText(text, 'ない言葉')).toEqual([]);
    expect(searchPageText(null, 'あ')).toEqual([]);
    expect(searchPageText(text, 'あ', 1)).toHaveLength(1);
  });
});

describe('what a device may hold', () => {
  it('reads the two settings whatever was stored', () => {
    expect(pageTextModeOf('always')).toBe('always');
    expect(pageTextModeOf('nonsense')).toBe('hover');
    expect(pageTextMinSizeOf('14')).toBe(14);
    expect(pageTextMinSizeOf(-3)).toBe(0);
    expect(pageTextMinSizeOf(999)).toBe(40);
    expect(pageTextMinSizeOf('x')).toBe(0);
  });

  it('tells an answer of the server from anything else', () => {
    expect(isPageText({ version: 'a', text: null, pages: [] })).toBe(true);
    expect(isPageText({ blocks: [] })).toBe(false);
    expect(isPageText(new Blob())).toBe(false);
    expect(isPageText(undefined)).toBe(false);
  });
});

describe('pages of words in the search', () => {
  it('reads a page of words as its paragraphs, without the readings over the kanji', () => {
    const page = wordPageText(7, [
      { kind: 'text', runs: ['あとがき'] },
      { kind: 'picture' },
      { kind: 'text', runs: [{ rb: '漢字', rt: 'かんじ' }, 'を読む'] },
      { kind: 'text', runs: ['  '] }
    ]);
    expect(page.n).toBe(7);
    expect(page.blocks.map((b) => b.lines.map((l) => l.t).join(''))).toEqual([
      'あとがき',
      '漢字を読む'
    ]);
    const hits = searchPageText({ pages: [page] }, 'かんじ');
    expect(hits).toEqual([]);
    expect(searchPageText({ pages: [page] }, '漢字を').map((h) => [h.n, h.block])).toEqual([
      [7, 1]
    ]);
  });

  it('shows a long paragraph cut around the match, and a short text whole', () => {
    expect(hitSnippet({ text: 'あいうえお', start: 1, end: 3 })).toEqual({
      before: 'あ',
      match: 'いう',
      after: 'えお'
    });
    const text = 'あ'.repeat(100) + '見つけた' + 'い'.repeat(100);
    const cut = hitSnippet({ text, start: 100, end: 104 });
    expect(cut.match).toBe('見つけた');
    expect(cut.before).toBe('…' + 'あ'.repeat(30));
    expect(cut.after).toBe('い'.repeat(30) + '…');
  });
});
