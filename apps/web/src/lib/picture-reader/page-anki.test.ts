/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  bubbleText,
  cropOf,
  findOnPages,
  pageFileName,
  pageSentence,
  pictureCut,
  withPictureSwapped
} from './page-anki';
import type { PageText } from './page-text';

const bubble = (...lines: string[]) => ({
  box: [0, 0, 10, 10],
  vertical: true,
  size: 20,
  lines: lines.map((t) => ({ t }))
});
const page = (n: number, ...blocks: ReturnType<typeof bubble>[]): PageText => ({
  n,
  w: 800,
  h: 1200,
  blocks
});
const text = {
  pages: [
    page(3, bubble('あの子誰？', 'めっちゃ可愛い')),
    page(19, bubble('あれって１年の…'), bubble('やっぱお前も', 'そっちじゃん')),
    page(40, bubble('やっぱお前も', 'そっちじゃん'))
  ]
};

describe('a sentence of a picture book', () => {
  it('is a bubble’s text on its page, the looked-up word in bold', () => {
    const s = pageSentence(bubbleText(text.pages[1], 1), 19, 5, 'お前');
    expect(s).toMatchObject({ text: 'やっぱお前もそっちじゃん', page: 19, position: 19, at: 5 });
    expect(s.html).toBe('やっぱ<b>お前</b>もそっちじゃん');
    expect(pageSentence('a <b> & c', 0, 0).html).toBe('a &lt;b&gt; &amp; c');
    expect(bubbleText(text.pages[0], 7)).toBe('');
  });

  it('finds a card’s own sentence on the pages, nearest the page being read', () => {
    expect(findOnPages(text, 'やっぱお前もそっちじゃん', 20, 1)?.page).toBe(19);
    expect(findOnPages(text, 'やっぱお前もそっちじゃん', 39, 1)?.page).toBe(40);
    // A part of a bubble, whatever the width or the kana form.
    expect(findOnPages(text, 'メッチャ可愛い', 0, 1)?.page).toBe(3);
    expect(findOnPages(text, 'あれって1年の', 0, 1)?.page).toBe(19);
    // A sentence a dictionary took across two bubbles: the longest bubble inside it.
    expect(findOnPages(text, 'あれって１年の…やっぱお前もそっちじゃん', 0, 1)?.page).toBe(19);
    // The card's words stay the card's.
    expect(findOnPages(text, 'メッチャ可愛い', 0, 1)?.text).toBe('メッチャ可愛い');
    expect(findOnPages(text, 'どこにもない文', 0, 1)).toBeNull();
    expect(findOnPages(text, 'あ', 0, 1)).toBeNull();
    expect(findOnPages(null, 'あの子誰？', 0, 1)).toBeNull();
  });
});

describe('the page’s picture for a card', () => {
  it('keeps a frame inside the picture; a frame of everything or of nothing is the whole page', () => {
    expect(cropOf({ x: 0.2, y: 0.1, w: 0.5, h: 0.4 })).toEqual({ x: 0.2, y: 0.1, w: 0.5, h: 0.4 });
    const edge = cropOf({ x: 0.8, y: 0.9, w: 0.5, h: 0.5 });
    expect(edge?.w).toBeCloseTo(0.2, 9);
    expect(edge?.h).toBeCloseTo(0.1, 9);
    expect(cropOf({ x: 0, y: 0, w: 1, h: 1 })).toBeNull();
    expect(cropOf({ x: 0.5, y: 0.5, w: 0.001, h: 0.4 })).toBeNull();
    expect(cropOf(null)).toBeNull();
  });

  it('scales the longest side down, never up', () => {
    const natural = { width: 1600, height: 2400 };
    expect(pictureCut(natural, null, 1200)).toEqual({
      sx: 0,
      sy: 0,
      sw: 1600,
      sh: 2400,
      width: 800,
      height: 1200
    });
    expect(pictureCut(natural, null, 5000)).toMatchObject({ width: 1600, height: 2400 });
    expect(pictureCut(natural, { x: 0.5, y: 0.25, w: 0.5, h: 0.25 }, 1200)).toEqual({
      sx: 800,
      sy: 600,
      sw: 800,
      sh: 600,
      width: 800,
      height: 600
    });
  });

  it('puts a framed part in the place of the picture a tap wrote, losing nothing else', () => {
    const old = '<img src="ttsu-page-ab-5.jpg">';
    const next = '<img src="ttsu-page-ab-5-x.jpg">';
    expect(withPictureSwapped(`before ${old} after`, old, next)).toBe(`before ${next} after`);
    expect(withPictureSwapped('changed in Anki', old, next)).toBe(`changed in Anki${next}`);
    expect(withPictureSwapped('', old, next)).toBe(next);
  });

  it('names one file per book, page and frame', () => {
    expect(pageFileName('ab-12/..', 4, null)).toBe('ttsu-page-ab-12-5.jpg');
    const framed = pageFileName('ab', 4, { x: 0.5, y: 0.25, w: 0.5, h: 0.25 });
    expect(framed).toMatch(/^ttsu-page-ab-5-[0-9a-z_]+\.jpg$/);
    expect(framed).not.toBe(pageFileName('ab', 4, { x: 0.5, y: 0.25, w: 0.4, h: 0.25 }));
  });
});
