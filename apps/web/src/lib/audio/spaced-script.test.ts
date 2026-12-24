/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { BLOCK_BREAK } from '$lib/components/book-reader/book-search';
import { spacedDialogue, spacedRanges } from './spaced-script';

const cut = (text: string, max = 400) => {
  const d = [...text.replace(/\n/g, BLOCK_BREAK)];
  return spacedRanges(d, max).map((r) => d.slice(r.start, r.end).join('').trim());
};
const speech = (text: string) => {
  const d = [...text.replace(/\n/g, BLOCK_BREAK)];
  return spacedDialogue(d).map((r) => d.slice(r.start, r.end).join(''));
};

describe('sentences in a language with spaces', () => {
  it.each([
    ['Mr. Smith left. He was late.', ['Mr. Smith left.', 'He was late.']],
    ['“Are you coming?” she asked. “No!”', ['“Are you coming?” she asked.', '“No!”']],
    ['Well… maybe. Really?! Yes.', ['Well… maybe.', 'Really?!', 'Yes.']],
    ['It cost 3.50 at J. R. Hill.', ['It cost 3.50 at J. R. Hill.']],
    ['Chapter One\nIt began', ['Chapter One', 'It began']]
  ])('%s', (text, expected) => {
    expect(cut(text)).toEqual(expected);
  });

  it('cuts a long one after a comma, else between words, and loses nothing', () => {
    expect(cut('one two three, four five six seven', 24)).toEqual([
      'one two three,',
      'four five six seven'
    ]);
    const long = 'word '.repeat(300).trim();
    const parts = cut(long, 100);
    expect(parts.every((p) => p.length <= 100)).toBe(true);
    expect(parts.join(' ')).toBe(long);
  });
});

describe('dialogue in a language with spaces', () => {
  it.each([
    ['“Come in,” he said. “Sit down.”', ['“Come in,”', '“Sit down.”']],
    ['He said, “Go.”', ['“Go.”']],
    ['She sang the song “Yesterday” for him.', []],
    ['He read the “Times.”', []],
    ['“I began,\n“and I went on.”', ['“I began,', '“and I went on.”']],
    ['"Yes," he said.', ['"Yes,"']],
    ['‘I don’t know,’ she said. It’s the boys’ dog.', ['‘I don’t know,’']],
    ['It’s ‘art’ to him.', []]
  ])('%s', (text, expected) => {
    expect(speech(text)).toEqual(expected);
  });
});
