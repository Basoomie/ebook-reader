/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  clampSetting,
  entryOf,
  groupByDay,
  groupEntryId,
  groupRecordData,
  kindOf,
  ofKinds,
  viewedEmptyText,
  viewedGroup,
  keepMode,
  kept,
  trimIds,
  type ViewedEntry
} from './recently-viewed';
import { ViewTimer } from './view-timer';
import { lookupViewed, viewedGroupHref } from './lookup';
import type { GroupListQuery } from '$lib/library/api';
import type { CatalogBook, CatalogGroup, CatalogGroupPage } from '$lib/library/types';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 10, 24, 15, 0).getTime();
const e = (id: string, viewedAt: number): ViewedEntry => ({ id, viewedAt, group: null });

describe('recently viewed rules', () => {
  it('reads records, leaving out deleted and broken ones', () => {
    expect(entryOf({ id: 'a', deletedAt: null, data: { viewedAt: 5 } })).toEqual(e('a', 5));
    expect(entryOf({ id: 'a', deletedAt: 9, data: {} })).toBeNull();
    expect(entryOf({ id: 'a', deletedAt: null, data: { viewedAt: 'x' } })).toBeNull();
  });

  const list = [e('old', NOW - 40 * DAY), e('new', NOW - 1000), e('mid', NOW - 10 * DAY)];

  it('keeps the last N books, newest first', () => {
    const keep = { mode: 'books' as const, books: 2, days: 30 };
    expect(kept(list, keep, NOW).map((x) => x.id)).toEqual(['new', 'mid']);
    expect(trimIds(list, keep, NOW)).toEqual(['old']);
  });

  it('keeps the last N days', () => {
    const keep = { mode: 'days' as const, books: 1, days: 30 };
    expect(trimIds(list, keep, NOW)).toEqual(['old']);
    // Time alone ages an entry.
    expect(trimIds(list, keep, NOW + 25 * DAY).sort()).toEqual(['mid', 'old']);
  });

  it('keeps everything', () => {
    expect(trimIds(list, { mode: 'all', books: 1, days: 1 }, NOW + 1000 * DAY)).toEqual([]);
  });

  it('reads series, author and tag records, checking the id against the data', () => {
    const series = { by: 'series' as const, name: '月と灯台', library: 'lib1' };
    const id = groupEntryId(series);
    expect(id).toMatch(/^g:[0-9a-f]{16}$/);
    // The same page is always the same record; another library or kind is another.
    expect(groupEntryId({ ...series })).toBe(id);
    expect(groupEntryId({ ...series, library: '' })).not.toBe(id);
    expect(groupEntryId({ ...series, by: 'tag' })).not.toBe(id);
    const read = entryOf({ id, deletedAt: null, data: groupRecordData(series, 7) });
    expect(read).toEqual({ id, viewedAt: 7, group: series });
    expect(kindOf(read as ViewedEntry)).toBe('series');
    // Data that doesn't match its id, or a broken kind or name, is left out.
    const other = groupRecordData({ ...series, name: 'x' }, 7);
    expect(entryOf({ id, deletedAt: null, data: other })).toBeNull();
    expect(
      entryOf({ id, deletedAt: null, data: { ...groupRecordData(series, 7), by: 'shelf' } })
    ).toBeNull();
    expect(entryOf({ id, deletedAt: null, data: { viewedAt: 7 } })).toBeNull();
  });

  it('remembers only real groups (not No series)', () => {
    expect(viewedGroup('series', null, '')).toBeNull();
    expect(viewedGroup('series', '', '')).toBeNull();
    expect(viewedGroup('shelf', 'x', '')).toBeNull();
    expect(viewedGroup('series', 'x'.repeat(1001), '')).toBeNull();
    expect(viewedGroup('author', 'A', undefined)).toEqual({ by: 'author', name: 'A', library: '' });
  });

  it('shows only the kinds switched on; one limit counts every kind', () => {
    const tag = { by: 'tag' as const, name: 'SF', library: '' };
    const t: ViewedEntry = { id: groupEntryId(tag), viewedAt: NOW, group: tag };
    const mixed = [t, e('b', NOW - 1)];
    const kinds = { book: true, series: true, author: true, tag: false };
    expect(ofKinds(mixed, kinds).map((x) => x.id)).toEqual(['b']);
    // The tag still holds its place under the limit while hidden.
    expect(trimIds([...mixed, e('c', NOW - 2)], { mode: 'books', books: 2, days: 1 }, NOW)).toEqual(
      ['c']
    );
  });

  it('reads bad settings as the defaults', () => {
    expect(keepMode('weird')).toBe('books');
    expect(keepMode('days')).toBe('days');
    expect(clampSetting('x', 1, 10, 5)).toBe(5);
    expect(clampSetting(50, 1, 10, 5)).toBe(10);
    expect(clampSetting(2.7, 1, 10, 5)).toBe(2);
  });

  it('groups by day: Today, Yesterday, then dates', () => {
    const items = [
      e('a', NOW - 1000),
      e('b', NOW - 2000),
      e('c', NOW - DAY),
      e('d', NOW - 3 * DAY),
      e('f', new Date(2025, 0, 2).getTime())
    ];
    const days = groupByDay(items, (x) => x.viewedAt, NOW);
    expect(days.map((d) => [d.label, d.items.length])).toEqual([
      ['Today', 2],
      ['Yesterday', 1],
      ['Saturday, November 21', 1],
      ['Thursday, January 2, 2025', 1]
    ]);
  });
});

describe('the view timer', () => {
  function setup(visible = true) {
    let now = 0;
    let shown = visible;
    const timers = new Map<number, { at: number; fn: () => void }>();
    let next = 1;
    const recorded: string[] = [];
    const timer = new ViewTimer({
      now: () => now,
      setTimeout: (fn, ms) => {
        timers.set(next, { at: now + ms, fn });
        return next++;
      },
      clearTimeout: (h) => timers.delete(h as number),
      visible: () => shown,
      record: (id) => recorded.push(id)
    });
    const advance = (ms: number) => {
      now += ms;
      for (const [h, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(h);
          t.fn();
        }
      }
    };
    const setVisible = (v: boolean) => {
      shown = v;
      timer.visibilityChanged();
    };
    return { timer, advance, setVisible, recorded };
  }

  it('records after the time, once', () => {
    const { timer, advance, recorded } = setup();
    timer.start('a', 3);
    advance(2999);
    expect(recorded).toEqual([]);
    advance(1);
    expect(recorded).toEqual(['a']);
    timer.start('a', 3);
    advance(5000);
    expect(recorded).toEqual(['a']);
  });

  it('records at once with 0 seconds', () => {
    const { timer, recorded } = setup();
    timer.start('a', 0);
    expect(recorded).toEqual(['a']);
  });

  it('records nothing when the page is left early or another book opens', () => {
    const { timer, advance, recorded } = setup();
    timer.start('a', 3);
    advance(2000);
    timer.start('b', 3);
    advance(2000);
    timer.stop();
    advance(5000);
    expect(recorded).toEqual([]);
  });

  it('counts only visible time', () => {
    const { timer, advance, setVisible, recorded } = setup(false);
    timer.start('a', 3);
    advance(10_000);
    expect(recorded).toEqual([]);
    setVisible(true);
    advance(2000);
    setVisible(false);
    advance(10_000);
    expect(recorded).toEqual([]);
    setVisible(true);
    advance(1000);
    expect(recorded).toEqual(['a']);
  });
});

describe('the cards of viewed entries', () => {
  const book = (id: string) => ({ id, title: id }) as unknown as CatalogBook;
  const group = (by: 'series' | 'author' | 'tag', name: string) =>
    ({ by, name, bookCount: 1 }) as unknown as CatalogGroup;
  const g = (by: 'series' | 'author' | 'tag', name: string, library = ''): ViewedEntry => {
    const vg = { by, name, library };
    return { id: groupEntryId(vg), viewedAt: 1, group: vg };
  };

  it('keeps the entries order, asks once per kind and library, leaves out what is gone', async () => {
    const asked: GroupListQuery[] = [];
    const source = {
      lookup: async (ids: readonly string[]) => ({
        books: ids.filter((id) => id !== 'gone').map(book)
      }),
      groups: async (q: GroupListQuery): Promise<CatalogGroupPage> => {
        asked.push(q);
        return {
          groups: (q.names ?? []).filter((n) => n !== 'Old').map((n) => group(q.by, n)),
          nextCursor: null
        };
      }
    };
    const list = [
      e('b1', 9),
      g('series', 'Alpha'),
      e('gone', 8),
      g('author', 'Amy', 'lib1'),
      g('series', 'Old'),
      g('series', 'Beta')
    ];
    const items = await lookupViewed(source, list);
    expect(items.map((i) => (i.book ? i.book.id : i.group.name))).toEqual([
      'b1',
      'Alpha',
      'Amy',
      'Beta'
    ]);
    expect(asked.map((q) => [q.by, q.library, q.names])).toEqual([
      ['series', undefined, ['Alpha', 'Old', 'Beta']],
      ['author', 'lib1', ['Amy']]
    ]);
  });

  it('splits long name lists into requests that fit an address', async () => {
    const asked: number[] = [];
    const source = {
      lookup: async () => ({ books: [] }),
      groups: async (q: GroupListQuery): Promise<CatalogGroupPage> => {
        asked.push(q.names!.length);
        return { groups: [], nextCursor: null };
      }
    };
    await lookupViewed(
      source,
      Array.from({ length: 250 }, (_, i) => g('tag', `t${i}`))
    );
    expect(asked).toEqual([100, 100, 50]);
    asked.length = 0;
    // A long kanji name is 9 address characters each.
    await lookupViewed(
      source,
      Array.from({ length: 10 }, (_, i) => g('series', `${'漢'.repeat(100)}${i}`))
    );
    expect(asked.length).toBeGreaterThan(1);
    expect(asked.reduce((a, b) => a + b, 0)).toBe(10);
  });

  it('links a group to its Library page, with the library always given', () => {
    expect(viewedGroupHref('', { by: 'author', name: 'A B', library: '' })).toBe(
      '/library?tab=authors&group=A+B&lib='
    );
    expect(viewedGroupHref('/x', { by: 'tag', name: 'SF', library: 'l1' })).toBe(
      '/x/library?tab=tags&group=SF&lib=l1'
    );
  });

  it('names the kinds switched on in the empty text', () => {
    const k = (book: boolean, series: boolean, author: boolean, tag: boolean) => ({
      book,
      series,
      author,
      tag
    });
    expect(viewedEmptyText(k(true, false, false, false))).toBe(
      'Books whose details you open show up here.'
    );
    expect(viewedEmptyText(k(true, true, false, true))).toBe(
      'Books, series and tags you open show up here.'
    );
    expect(viewedEmptyText(k(false, false, true, false))).toBe('Authors you open show up here.');
    expect(viewedEmptyText(k(false, false, false, false))).toMatch(/^Nothing is remembered/);
  });
});
