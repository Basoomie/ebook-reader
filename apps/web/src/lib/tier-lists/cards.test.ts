/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { cardKey, cardTitle, seriesCards } from './cards';

describe('tier list cards', () => {
  const book = (id: string, series: string | null, index: number | null) => ({
    id,
    title: `title ${id}`,
    series: series ? { name: series, index } : null
  });

  it('keys books, and series in a series list', () => {
    expect(cardKey('book', book('a', 'S', 1))).toBe('b:a');
    expect(cardKey('series', book('a', 'S', 1))).toBe('s:S');
    expect(cardKey('series', book('b', null, null))).toBe('b:b');
    expect(cardTitle('series', book('a', 'S', 1))).toBe('S');
    expect(cardTitle('book', book('a', 'S', 1))).toBe('title a');
  });

  it('collapses books into one card per series, its lowest volume, in first-seen order', () => {
    const books = [
      book('v3', 'S', 3),
      book('x', null, null),
      book('v1', 'S', 1),
      book('t2', 'T', 2)
    ];
    const cards = books.map((b) => ({ id: b.id, key: cardKey('series', b), title: '', thumb: '' }));
    expect(seriesCards(books, cards).map((c) => c.id)).toEqual(['v1', 'x', 't2']);
  });
});
