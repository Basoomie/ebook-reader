/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { doneText, openingPage, stillText, undoneText } from './tag-rename';
import type { TagRename, TagRenameJob } from './types';

const job = (over: Partial<TagRenameJob>): TagRenameJob => ({
  id: 1,
  state: 'done',
  pairs: [{ from: 'ハーレム', to: 'ハーレムもの' }],
  total: 2725,
  done: 2725,
  renamed: 2725,
  left: 0,
  undone: 0,
  undoTotal: 0,
  error: null,
  reasons: [],
  ...over
});
const state = (books: number, j: TagRenameJob | null): TagRename => ({
  pairs: books ? [{ from: 'ハーレム', to: 'ハーレムもの' }] : [],
  libraries: [],
  books,
  tooLong: 0,
  key: 'k',
  job: j,
  wait: null
});

describe('the pages of a renamed tag', () => {
  it('opens on the books, the running rename, its result, or the form', () => {
    const names = ['ハーレムもの', 'Harem'];
    expect(openingPage(null, names)).toBe('edit');
    expect(openingPage(state(2725, null), names)).toBe('saved');
    expect(openingPage(state(9, job({ state: 'stopping' })), names)).toBe('run');
    expect(openingPage(state(0, job({})), names)).toBe('done');
    expect(openingPage(state(2725, job({ state: 'undone', renamed: 0 })), names)).toBe('saved');
    // Renamed once more since: that earlier rename is not what this tag is about.
    expect(openingPage(state(2725, job({})), ['ハレム', 'Harem'])).toBe('saved');
  });

  it('says what the drawing says', () => {
    expect(stillText(state(2725, null))).toBe('2,725 books in Calibre still have ハーレム.');
    expect(stillText(state(1, null))).toBe('1 book in Calibre still has ハーレム.');
    expect(doneText(state(0, job({})))).toBe('Renamed on 2,725 books.');
    expect(doneText(state(2385, job({ state: 'stopped', renamed: 340 })))).toBe(
      'Stopped. Renamed on 340 books, 2,385 still have ハーレム.'
    );
    expect(undoneText(state(340, job({ state: 'undone', undone: 340 })))).toBe(
      'Undone: the 340 books have ハーレム again.'
    );
  });
});
