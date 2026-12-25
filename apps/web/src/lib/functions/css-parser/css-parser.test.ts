/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import parseCss from './css-parser';
import stringifyCss from './css-stringify';
import formatStyleSheet from '../book-data-loader/format-style-sheet';
import { ownParagraphRules } from '$lib/reader-language/own-paragraphs';

const read = (css: string) => stringifyCss(parseCss(css));

describe('a book’s style sheet', () => {
  it('that is fine is read whole', () => {
    expect(
      read(
        `@charset "utf-8"; /* a } */ p, .b > i { color : red; ; *zoom:1 }
        @media print { p { margin: 0 } } .c[title="a,}"]{background:url(x.png)} @font-face{src:url(a)}`
      )
    ).toBe(
      '@charset "utf-8";p,.b > i{color:red;*zoom:1;}@media print{p{margin:0;}}.c[title="a,}"]{background:url(x.png);}@font-face{src:url(a);}'
    );
  });

  it.each([
    ['an extra } (a browser drops the next rule)', '.a{x:1}} .n{z:3} .b{y:2}', '.a{x:1;}.b{y:2;}'],
    [
      'an extra } at the end of a file',
      '.a{x:1}} @charset "utf-8"; .b{y:2}',
      '.a{x:1;}@charset "utf-8";.b{y:2;}'
    ],
    ['a missing colon', '.a{x:1;color red;y:2} .b{y:2}', '.a{x:1;y:2;}.b{y:2;}'],
    ['a name no property has', '.a{x:1;$761: ?;y:2} .b{y:2}', '.a{x:1;y:2;}.b{y:2;}'],
    ['a comment after a stray ;', '.a{; /* no colon */ x:1} .b{y:2}', '.a{x:1;}.b{y:2;}'],
    ['a rule inside a rule', '.a{x:1; .n{z:3} y:2} .b{y:2}', '.a{x:1;y:2;}.b{y:2;}'],
    ['no selector', '.a{x:1} {z:3} .b{y:2}', '.a{x:1;}.b{y:2;}'],
    ['an unnamed animation', '@keyframes "k"{from{x:1}} .b{y:2}', '.b{y:2;}'],
    [
      'a broken rule in @media',
      '@media print{.a{x 1;y:2} {z:3}} .b{y:2}',
      '@media print{.a{y:2;}}.b{y:2;}'
    ],
    ['a rule never closed', '.a{x:1} .b{y:2', '.a{x:1;}.b{y:2;}'],
    ['a quote never closed', '.a{x:1} .b{y:2;z:"3', '.a{x:1;}.b{y:2;}'],
    ['a comment never closed', '.a{x:1} /* .b{y:2}', '.a{x:1;}'],
    ['text after the last rule', '.a{x:1} -->', '.a{x:1;}']
  ])('with %s keeps the rest', (_, css, kept) => {
    expect(read(css)).toBe(kept);
  });

  it('is shown in the reader without its broken part', () => {
    const css = formatStyleSheet(
      { styleSheet: '.a{color:red}} .b{color:blue} .c{color:green}' } as never,
      '.book'
    );
    expect(css).toContain('.book .a{color:red;}');
    expect(css).toContain('.book .c{color:green;}');
  });

  it('read once gives the reader the same rules as read for each use', () => {
    const styleSheet =
      'p{text-align:center;margin:1em;line-height:2;font-size:12pt} body{x:1} .b{text-align:left;-epub-writing-mode:vertical-rl;font-family:x}';
    const tree = parseCss(styleSheet);
    const book = { styleSheet } as never;
    expect(formatStyleSheet(book, '.book', tree)).toBe(formatStyleSheet(book, '.book'));
    expect(ownParagraphRules(styleSheet, '.book', tree)).toBe(
      ownParagraphRules(styleSheet, '.book')
    );
    expect(tree).toEqual(parseCss(styleSheet));
  });
});
