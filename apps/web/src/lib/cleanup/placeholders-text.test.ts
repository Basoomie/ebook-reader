/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  epubFollowChange,
  epubFollowState,
  epubFollowStats,
  placeholderChange,
  placeholderStats,
  type EpubFollowItem,
  type EpubFollowStatus,
  type PlaceholderItem,
  type PlaceholderStatus
} from './placeholders-text';

function epub(over: Partial<EpubFollowStatus> = {}): EpubFollowStatus {
  return {
    mode: 'analyse',
    books: 162,
    counts: { due: 1, held: 137, gone: 24 },
    kinds: {},
    quietMinutes: 30,
    list: [],
    listTotal: 138,
    offset: 0,
    ...over
  };
}

function item(over: Partial<PlaceholderItem> = {}): PlaceholderItem {
  return {
    calibreId: 7,
    title: '今日もいい天気 2',
    field: 'title',
    old: 'in',
    new: '今日もいい天気 2',
    state: 'applied',
    detail: null,
    firstPage: false,
    ...over
  };
}

describe('the finished repair of converted books', () => {
  it('draws a put-back value as a change, a cover as where it comes from', () => {
    expect(placeholderChange(item())).toEqual({
      field: 'Title',
      old: 'in',
      now: '今日もいい天気 2',
      text: ''
    });
    expect(placeholderChange(item({ field: 'languages', old: ['eng'], new: [] }))).toEqual({
      field: 'Languages',
      old: 'eng',
      now: '(none)',
      text: ''
    });
    expect(placeholderChange(item({ field: 'cover', firstPage: true })).text).toBe(
      'the converter’s placeholder → the book’s first page'
    );
    expect(placeholderChange(item({ field: 'cover' })).text).toBe(
      'the converter’s placeholder → the earlier cover'
    );
  });

  it('totals what it looked at and put back, leaving out a kind with none', () => {
    const st = {
      looked: 146,
      books: 146,
      changes: {
        'title:applied': 122,
        'cover:applied': 92,
        'languages:applied': 21,
        'title:kept': 3
      }
    } as unknown as PlaceholderStatus;
    expect(placeholderStats(st)).toEqual([
      { n: '146 of 146', label: 'converted books looked at' },
      { n: '122', label: 'titles put back' },
      { n: '21', label: 'languages put back' },
      { n: '92', label: 'covers put back' }
    ]);
  });
});

describe('converted EPUBs follow Calibre', () => {
  it('says where it stands in one line', () => {
    expect(epubFollowState(epub())).toBe('Lists only · 1 EPUB to write');
    expect(epubFollowState(epub({ counts: { due: 3, claimed: 1 } }))).toBe(
      'Lists only · 4 EPUBs to write'
    );
    expect(epubFollowState(epub({ mode: 'on', counts: { embedded: 220, same: 382 } }))).toBe(
      'On · 220 EPUBs written'
    );
    expect(epubFollowState(epub({ mode: 'off' }))).toBe('Off');
    expect(epubFollowState(null)).toBe('');
  });

  it('gives its figures, leaving out what there is none of', () => {
    expect(epubFollowStats(epub())).toEqual([
      { n: '1', label: 'to write' },
      { n: '137', label: 'held until Calibre names every author' },
      { n: '24', label: 'no longer in Calibre' }
    ]);
    expect(
      epubFollowStats(
        epub({ mode: 'on', counts: { same: 382, embedded: 220, held: 54, unreadable: 1 } })
      )
    ).toEqual([
      { n: '602', label: 'hold Calibre’s values' },
      { n: '0', label: 'to write' },
      { n: '54', label: 'held until Calibre names every author' },
      { n: '1', label: 'could not be read' },
      { n: '0', label: 'no longer in Calibre' }
    ]);
  });

  it('draws one EPUB as a change of the title inside the file', () => {
    const one: EpubFollowItem = {
      calibreId: 9,
      kind: 'placeholder',
      state: 'due',
      reason: 'first',
      fields: ['title', 'languages'],
      fileTitle: 'in',
      title: '今日もいい天気 2',
      detail: null,
      tries: 0
    };
    expect(epubFollowChange(one)).toEqual({
      field: 'Title, language',
      old: 'in',
      now: '今日もいい天気 2',
      text: '',
      source: 'to write'
    });
    expect(
      epubFollowChange({
        ...one,
        reason: 'changed',
        fields: ['cover'],
        fileTitle: 'A',
        title: 'A',
        state: 'held',
        detail: 'Calibre names no author'
      })
    ).toEqual({
      field: 'Cover',
      old: null,
      now: null,
      text: 'Calibre’s values are written into the file',
      source: 'changed in Calibre · held (Calibre names no author)'
    });
  });
});
