/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { librarySize, librarySizeRows, loadingSizeRows } from './library-sizes';

const GB = 1024 ** 3;
const library = { copiedAt: 1, behind: false };

describe('Library sizes', () => {
  it('lists every library, largest first, the ones not read yet last', () => {
    expect(
      librarySizeRows([
        { ...library, id: 'n', name: 'new', books: null, bytes: null },
        { ...library, id: 'e', name: 'english', books: 1, bytes: 2.13 * GB },
        { ...library, id: 'j', name: 'japanese', books: 55899, bytes: 396.15 * GB, behind: true },
        { ...library, id: 'z', name: 'empty', books: 0, bytes: 0 }
      ])
    ).toEqual([
      {
        id: 'j',
        name: 'japanese',
        size: '396 GB',
        detail: '55,899 books · Calibre has newer changes'
      },
      { id: 'e', name: 'english', size: '2.1 GB', detail: '1 book' },
      { id: 'z', name: 'empty', size: '0 KB', detail: '0 books' },
      { id: 'n', name: 'new', size: '', detail: 'Not read from Calibre yet' }
    ]);
  });

  it('loads in the order shown last, a new library at the end', () => {
    const libraries = ['new', 'english', 'manga'].map((id) => ({ id, name: id }));
    expect(loadingSizeRows(libraries, ['manga', 'gone', 'english']).map((r) => r.id)).toEqual([
      'manga',
      'english',
      'new'
    ]);
  });

  it('drops the decimals from 100 GB', () => {
    expect(librarySize(99.94 * GB)).toBe('99.9 GB');
    expect(librarySize(99.96 * GB)).toBe('100 GB');
  });
});
