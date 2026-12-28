/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { editionParts, missingEditions, type EditionsAnswer } from './editions';

const links = {
  book: (id: string) => `/b/${id}`,
  series: (name: string, lib: string) => `/s/${lib}/${name}`
};

describe('the editions switch', () => {
  it('shows nothing for a book with no other edition', () => {
    const a: EditionsAnswer = { kind: 'ja', books: [], manga: [], novels: [], missing: [] };
    expect(editionParts(a, links)).toEqual([]);
    expect(editionParts(null, links)).toEqual([]);
    // The server's answer while editions are off.
    const off = { kind: null, books: [], manga: [], novels: [], missing: [] };
    expect(editionParts(off, links)).toEqual([]);
    expect(missingEditions(off, [])).toEqual([]);
  });

  it('orders 日本語, English, Manga, with every copy of an edition as a choice', () => {
    const a: EditionsAnswer = {
      kind: 'eng',
      books: [
        { id: 'j1', title: '水属性の魔法使い 1', libraryId: 'ja', lang: 'ja' },
        { id: 'j2', title: '水属性の魔法使いⅠ', libraryId: 'ja', lang: 'jpn' },
        { id: 'e2', title: 'The Water Magician 1 (copy)', libraryId: 'en', lang: 'en' }
      ],
      manga: [{ name: '水属性の魔法使い', libraryId: 'mg' }],
      novels: [],
      missing: []
    };
    const parts = editionParts(a, links);
    expect(parts.map((p) => [p.label, p.current, p.targets.length])).toEqual([
      ['日本語', false, 2],
      ['English', true, 0],
      ['Manga', false, 1]
    ]);
    expect(parts[2].targets[0].href).toBe('/s/mg/水属性の魔法使い');
  });

  it('a manga links to the novel series in each language', () => {
    const a: EditionsAnswer = {
      kind: 'manga',
      books: [],
      manga: [],
      novels: [
        { name: '水属性の魔法使い', libraryId: 'ja', lang: 'ja' },
        { name: 'The Water Magician', libraryId: 'en', lang: 'en' }
      ],
      missing: []
    };
    expect(editionParts(a, links).map((p) => p.label)).toEqual(['日本語', 'English', 'Manga']);
  });

  it('names a missing edition only when no library holds that language', () => {
    const a: EditionsAnswer = {
      kind: 'ja',
      books: [],
      manga: [{ name: 'X', libraryId: 'mg' }],
      novels: [],
      missing: [
        { lang: 'en', title: 'X Vol. 1' },
        { lang: 'ja', title: 'X 1' }
      ]
    };
    expect(missingEditions(a, editionParts(a, links))).toEqual([
      { label: 'English', title: 'X Vol. 1' }
    ]);
  });
});
