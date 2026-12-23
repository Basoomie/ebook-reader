/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { markDivParagraphs, ownParagraphRules } from './own-paragraphs';

const marked = (html: string) => {
  const { body } = new JSDOM(html).window.document;
  markDivParagraphs(body);
  return [...body.querySelectorAll('.ttu-div-paragraph')].map((e) => e.textContent);
};

describe('paragraphs of a book in another language', () => {
  it('are found in divs only where the book has more text there than in p', () => {
    expect(marked('<div><div>Chapter</div><div>One <b>two</b></div><div> </div></div>')).toEqual([
      'Chapter',
      'One two'
    ]);
    expect(marked('<div>Caption</div><p>A long paragraph of text.</p>')).toEqual([]);
  });

  it('have rules only under their own class, every one of them', () => {
    const css = ownParagraphRules(
      'body {text-align: center} .t, h1 {text-align: center; margin-top: 2em} .b {text-align: justify}',
      '.book-content'
    );
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].flatMap((m) => m[1].split(','));
    expect(selectors.length).toBeGreaterThan(8);
    for (const s of selectors) expect(s.trim()).toMatch(/^\.book-content(\.ttu-own-paragraphs){4}/);
    expect(css).not.toMatch(/ body/);
    expect(css).toMatch(/\.t[\s\S]*?h1[\s\S]*?text-align:center;[^}]*margin-top:2em/);
    expect(css).toMatch(/\.b[^}]*text-align:var\(--ttu-own-align\)/);
  });

  it('use the language’s font where the book names only fonts of its own', () => {
    const css = ownParagraphRules(
      '.own {font-family: "Garamond X"} .sans {font-family: Arial, sans-serif} .code {font-family: Courier, monospace}',
      '.book-content'
    );
    expect(css).toMatch(/\.own\{font-family:inherit/);
    expect(css).not.toMatch(/\.(sans|code)\{/);
  });
});
