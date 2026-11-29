/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  addItems,
  addRank,
  applyPreset,
  clearRank,
  deleteRank,
  listOf,
  MAX_ITEMS,
  MAX_RANKS,
  moveAcross,
  moveItem,
  moveRank,
  moveWithin,
  newList,
  placeByRating,
  placeOf,
  presetOf,
  recordData,
  renameList,
  renameRank,
  stackedRankName,
  startOver,
  type TierList
} from './tier-lists';
import { coversPerLine, layoutTierImage, MAX_IMAGE_HEIGHT } from './tier-image';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LIST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function make(items = [1, 2, 3, 4].map(id)): TierList {
  return newList(LIST_ID, { items }, 1);
}

describe('tier lists', () => {
  it('starts from a preset with every book on the shelf', () => {
    const list = make();
    expect(list.ranks.map((r) => r.name)).toEqual(['S', 'A', 'B', 'C', 'D']);
    expect(list.shelf).toEqual([1, 2, 3, 4].map(id));
    expect(presetOf(list)).toBe('sabc');
    expect(newList(LIST_ID, { preset: 'banzuke' }, 1).ranks[0].name).toBe('横綱');
    expect(newList(LIST_ID, { preset: 'blank' }, 1).ranks).toHaveLength(3);
  });

  it('switches presets only while the ranks are still a preset', () => {
    let list = moveItem(make(), id(1), 4);
    list = applyPreset(list, 'blank');
    expect(list.ranks.map((r) => r.name)).toEqual(['1', '2', '3']);
    expect(list.shelf[0]).toBe(id(1)); // rank 5 is gone: its book is back on the shelf
    const renamed = renameRank(list, 0, 'God tier');
    expect(applyPreset(renamed, 'sabc')).toBe(renamed);
  });

  it('adds without duplicates and stops at the cap', () => {
    const list = make();
    const again = addItems(list, [id(1), id(5), 'not-an-id']);
    expect(again.added).toBe(1);
    expect(again.list.shelf).toHaveLength(5);
    const many = Array.from({ length: MAX_ITEMS + 10 }, (_, i) => id(100 + i));
    const full = addItems(list, many);
    expect(full.list.shelf).toHaveLength(MAX_ITEMS);
    expect(full.overCap).toBe(14);
  });

  it('moves books between ranks, within a rank and with the keys', () => {
    let list = make();
    list = moveItem(list, id(1), 0);
    list = moveItem(list, id(2), 0, 0);
    expect(list.ranks[0].items).toEqual([id(2), id(1)]);
    list = moveWithin(list, id(2), 1);
    expect(list.ranks[0].items).toEqual([id(1), id(2)]);
    expect(moveWithin(list, id(2), 1)).toBe(list);
    list = moveAcross(list, id(1), 1);
    expect(placeOf(list, id(1))).toEqual({ place: 1, index: 0 });
    list = moveAcross(list, id(1), -1);
    expect(placeOf(list, id(1))?.place).toBe(0);
    expect(moveAcross(list, id(1), -1)).toBe(list);
    // ↓ from the last rank goes to the shelf; ↑ from the shelf to the last rank.
    list = moveItem(list, id(3), 4);
    list = moveAcross(list, id(3), 1);
    expect(placeOf(list, id(3))?.place).toBe('shelf');
    list = moveAcross(list, id(3), -1);
    expect(placeOf(list, id(3))?.place).toBe(4);
    list = moveItem(list, id(3), 'shelf', 0);
    expect(list.shelf[0]).toBe(id(3));
  });

  it('keeps ranks between 1 and 8, and their books on deletion', () => {
    let list = make();
    for (let i = 0; i < 5; i++) list = addRank(list);
    expect(list.ranks).toHaveLength(MAX_RANKS);
    expect(list.ranks.map((r) => r.name).slice(5)).toEqual(['6', '7', '8']);
    list = moveItem(list, id(1), 1);
    list = deleteRank(list, 1);
    expect(list.ranks).toHaveLength(7);
    expect(list.shelf[0]).toBe(id(1));
    list = moveItem(list, id(2), 0);
    list = clearRank(list, 0);
    expect(list.ranks[0].items).toEqual([]);
    list = moveRank(list, 0, 1);
    expect(list.ranks[1].name).toBe('S');
    let one = make();
    while (one.ranks.length > 1) one = deleteRank(one, 0);
    expect(deleteRank(one, 0)).toBe(one);
  });

  it('renames with trimming, length limits and fallbacks', () => {
    let list = renameList(make(), '  Light   novels ');
    expect(list.name).toBe('Light novels');
    list = renameList(list, '   ');
    expect(list.name).toBe('Light novels');
    list = renameRank(list, 0, '一二三四五六七八九十一二三');
    expect(list.ranks[0].name).toBe('一二三四五六七八九十一二');
  });

  it('starts over with ranked books first', () => {
    let list = moveItem(make(), id(3), 0);
    list = moveItem(list, id(4), 1);
    list = startOver(list);
    expect(list.shelf).toEqual([id(3), id(4), id(1), id(2)]);
  });

  it('places shelf books by your Calibre rating', () => {
    const ratings: Record<string, number> = { [id(1)]: 10, [id(2)]: 9, [id(3)]: 1 };
    const { list, placed } = placeByRating(make(), (i) => ratings[i]);
    expect(placed).toBe(3);
    expect(placeOf(list, id(1))?.place).toBe(0); // 5★
    expect(placeOf(list, id(2))?.place).toBe(1); // 4½★ counts as 4★
    expect(placeOf(list, id(3))?.place).toBe(4); // ½★: never past the last rank
    expect(placeOf(list, id(4))?.place).toBe('shelf');
  });

  it('reads stored records back, tolerating damage', () => {
    const list = moveItem(make(), id(1), 0);
    const back = listOf({ id: LIST_ID, deletedAt: null, data: recordData(list) });
    expect(back).toEqual(list);
    expect(listOf({ id: LIST_ID, deletedAt: 5, data: {} })).toBeNull();
    const damaged = listOf({
      id: LIST_ID,
      deletedAt: null,
      data: { name: 'x', ranks: [{ name: '', items: [id(1), id(1), 3] }], shelf: [id(1)] }
    });
    expect(damaged?.ranks[0]).toEqual({ name: '1', items: [id(1)] });
    expect(damaged?.shelf).toEqual([]);
  });

  it('stacks short CJK rank names only', () => {
    expect(stackedRankName('横綱')).toBe(true);
    expect(stackedRankName('神')).toBe(false);
    expect(stackedRankName('S')).toBe(false);
    expect(stackedRankName('God tier')).toBe(false);
  });
});

describe('tier image layout', () => {
  const content = (counts: number[]) => ({
    name: 'List',
    subtitle: '',
    count: '',
    date: '',
    ranks: counts.map((n, r) => ({
      name: String(r),
      items: Array.from({ length: n }, () => ({ title: 't', coverUrl: null }))
    }))
  });

  it('wraps covers and leaves empty ranks out unless asked', () => {
    const per = coversPerLine();
    expect(per).toBe(12);
    const layout = layoutTierImage(content([per + 1, 0, 2]), {
      keepEmpty: false,
      showTitles: false
    });
    expect(layout.bands.map((b) => b.rank)).toEqual([0, 2]);
    const first = layout.bands[0];
    expect(first.covers[per].y).toBeGreaterThan(first.covers[0].y);
    expect(first.covers[per].x).toBe(first.covers[0].x);
    expect(layout.bands[1].h).toBeLessThan(first.h);
    const kept = layoutTierImage(content([1, 0, 2]), { keepEmpty: true, showTitles: false });
    expect(kept.bands).toHaveLength(3);
    const titled = layoutTierImage(content([1]), { keepEmpty: false, showTitles: true });
    expect(titled.bands[0].h).toBeGreaterThanOrEqual(kept.bands[0].h);
  });

  it('scales a very long list to stay drawable', () => {
    const fits = layoutTierImage(content([500]), { keepEmpty: false, showTitles: true });
    expect(fits.scale).toBe(1);
    const huge = layoutTierImage(content([5000]), { keepEmpty: false, showTitles: true });
    expect(huge.height * huge.scale).toBeLessThanOrEqual(MAX_IMAGE_HEIGHT);
  });
});
