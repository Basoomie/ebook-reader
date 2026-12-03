/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import { countWords, countWordsInText, wordText } from './get-word-count';

function html(markup: string) {
  const div = document.createElement('div');
  div.innerHTML = markup;
  return div;
}

describe('countWordsInText (Q14a: runs of letters and digits)', () => {
  it.each([
    ['', 0],
    ['   ', 0],
    ['Hello world', 2],
    ["Don't stop", 2],
    ['Don’t stop', 2],
    ['a well-known fact', 3],
    ['e‐mail', 1],
    ['In 1990 she was 25.', 5],
    ['the 1990s', 2],
    ['3.14', 2],
    ['wait—what', 2],
    ['wait – what', 2],
    ['and/or', 2],
    ['— — —', 0],
    ['“Quoted,” he said.', 3],
    ["rock 'n' roll", 3],
    ['café naïve résumé', 3],
    ['café', 1],
    ['-dash- at ends-', 3],
    ["'tis o'clock", 2],
    ['Chapter 1: The Start', 4]
  ])('%j → %i', (text, n) => {
    expect(countWordsInText(text)).toBe(n);
  });
});

describe('countWords over imported HTML', () => {
  it('breaks at blocks and line breaks, not inside inline markup', () => {
    expect(countWords(html('<p>end</p><p>Start</p>'))).toBe(2);
    expect(countWords(html('<p>line<br>two</p>'))).toBe(2);
    expect(countWords(html('<p><span class="drop">T</span>his is it</p>'))).toBe(3);
    expect(countWords(html('<p>one <em>two</em> three</p>'))).toBe(3);
    expect(countWords(html('<div><h1>Title</h1>Text here</div>'))).toBe(3);
  });

  it('leaves out furigana and hidden text, as the character count does', () => {
    expect(countWords(html('<p><ruby>word<rt>reading</rt></ruby> next</p>'))).toBe(2);
    expect(countWords(html('<p>seen <span aria-hidden="true">hidden</span></p>'))).toBe(1);
    expect(countWords(html('<p>seen <span hidden>gone</span></p>'))).toBe(1);
  });

  it('an image separates words', () => {
    expect(countWords(html('<p>a<img src="x.png">b</p>'))).toBe(2);
    expect(wordText(html('<p>a<img src="x.png">b</p>'))).toBe('\na\n\nb\n');
  });
});
