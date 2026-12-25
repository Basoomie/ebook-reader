/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { followingFontSize, followingStyle } from './book-text-size';
import formatStyleSheet from './format-style-sheet';

const follows = (ratio: number) => `calc(var(--ttu-text-size, 1rem) * ${ratio})`;

describe('a book’s fixed text sizes', () => {
  it('follow the reader’s size', () => {
    expect(followingFontSize('font-size', 'small')).toBe(follows(0.8125));
    expect(followingFontSize('font-size', '12pt !important')).toBe(`${follows(1)}!important`);
    expect(followingFontSize('font', 'bold 24px/1.5 serif')).toBe(follows(1.5));
    for (const own of ['0.8em', '90%', 'smaller', 'inherit', '0'])
      expect(followingFontSize('font-size', own)).toBeUndefined();
    expect(followingStyle('color:red; font-size:x-small;')).toContain(follows(0.625));
    expect(followingStyle('font-size:small; font-size:1em')).toBeUndefined();
  });

  it('are rewritten in the book’s style sheet', () => {
    const { window } = new JSDOM('');
    const css = formatStyleSheet(
      { styleSheet: '.a {font-size: small} .b {font-size: 12px; font-size: 2em}' } as never,
      '.book-content'
    );
    window.close();
    expect(css).toContain(follows(0.8125));
    expect(css).not.toContain(follows(0.75));
  });
});
