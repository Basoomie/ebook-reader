/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { LocalRecord } from '$lib/sync/sync-db';
import type { SyncEngine } from '$lib/sync/sync-engine';
import { findOnPages } from './page-anki';
import { byPage, searchPageText, textOfPage, type PageText, type PageTextBlock } from './page-text';
import {
  fixesOfPage,
  fixOf,
  linesFor,
  loadFixes,
  overlap,
  PAGE_TEXT_FIX_KIND,
  removeFix,
  saveFix,
  typedLines,
  withFixes,
  type PageTextFix
} from './page-text-fix';

const quad = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];

/** A vertical bubble of two printed lines (the first 100 px long, the second 50). */
const two: PageTextBlock = {
  box: [100, 100, 180, 200],
  vertical: true,
  size: 30,
  lines: [
    { t: '野莱じゃ', q: quad(140, 100, 180, 200) },
    { t: 'ん！', q: quad(100, 100, 140, 150) }
  ]
};
const one: PageTextBlock = {
  box: [300, 50, 340, 120],
  vertical: true,
  size: 30,
  lines: [{ t: 'あれ' }]
};
const page = (n: number, blocks: PageTextBlock[]): PageText => ({ n, w: 800, h: 1200, blocks });
const text = { version: 'v1', text: null, pages: [page(3, [two, one]), page(4, [one])] };
const pictures = new Map([
  [3, { crc32: 111, bytes: 1000 }],
  [4, { crc32: 222, bytes: 2000 }]
]);
const pictureOf = (n: number) => pictures.get(n);

const fix = (over: Partial<PageTextFix> = {}): PageTextFix => ({
  id: 'book:1',
  crc32: 111,
  bytes: 1000,
  box: [100, 100, 180, 200],
  text: '野菜じゃ\nん！',
  was: '野莱じゃん！',
  createdAt: 1,
  updatedAt: 1,
  ...over
});

/** A stand-in engine over a list of records. */
function engineOf(records: LocalRecord[] = []) {
  let clock = 100;
  const engine = {
    records,
    fail: false,
    async getForBook(bookId: string) {
      return records.filter((r) => r.bookId === bookId);
    },
    async put(kind: string, id: string, data: Record<string, unknown>, o: { bookId?: string }) {
      if (engine.fail) return false;
      const at = records.findIndex((r) => r.kind === kind && r.id === id);
      const record: LocalRecord = {
        kind,
        id,
        bookId: o.bookId ?? null,
        deviceId: 'd',
        updatedAt: ++clock,
        deletedAt: null,
        rev: null,
        data
      };
      if (at >= 0) records[at] = record;
      else records.push(record);
      return true;
    },
    async remove(kind: string, id: string) {
      if (engine.fail) return false;
      const found = records.find((r) => r.kind === kind && r.id === id);
      if (found) {
        found.deletedAt = ++clock;
        found.data = {};
      }
      return true;
    }
  };
  return engine as typeof engine & SyncEngine;
}

describe('which bubble a fix belongs to', () => {
  it('measures how much two boxes share', () => {
    expect(overlap([0, 0, 10, 10], [0, 0, 10, 10])).toBe(1);
    expect(overlap([0, 0, 10, 10], [20, 20, 30, 30])).toBe(0);
    expect(overlap([0, 0, 10, 10], [5, 0, 15, 10])).toBeCloseTo(1 / 3);
  });

  it('goes to the bubble its box fits, also when a new reading moved the box a little', () => {
    const moved = [{ box: [104, 97, 183, 204] }, { box: [300, 50, 340, 120] }];
    expect([...fixesOfPage(moved, [fix()]).keys()]).toEqual([0]);
  });

  it('goes to no bubble when none is in its place, and never to two', () => {
    expect(fixesOfPage([{ box: [400, 400, 480, 500] }], [fix()]).size).toBe(0);
    const twice = [{ box: [100, 100, 180, 200] }, { box: [102, 100, 182, 200] }];
    expect([...fixesOfPage(twice, [fix()]).keys()]).toEqual([0]);
  });

  it('takes the newer of two fixes for one bubble', () => {
    const found = fixesOfPage(
      [two],
      [fix({ id: 'a', updatedAt: 5 }), fix({ id: 'b', updatedAt: 9 })]
    );
    expect(found.get(0)?.id).toBe('b');
  });
});

describe('the fixed text on the printed lines', () => {
  it('keeps the lines as typed when there are as many as printed', () => {
    expect(linesFor(two, '野菜じゃ\nん！')).toEqual(['野菜じゃ', 'ん！']);
    expect(linesFor(two, ' 野菜 \n\n じゃん！ ')).toEqual(['野菜', 'じゃん！']);
  });

  it('spreads other text over the lines by their printed length, in whole characters', () => {
    expect(linesFor(two, '野菜じゃん！')).toEqual(['野菜じゃ', 'ん！']);
    expect(linesFor(two, 'あ\nい\nう')).toEqual(['あい', 'う']);
    expect(linesFor(two, 'あ').join('')).toBe('あ');
  });

  it('puts everything on the one line of a one-line bubble', () => {
    expect(linesFor(one, 'あ\nれ？')).toEqual(['あれ？']);
  });

  it('reads typed text as lines without empty ones', () => {
    expect(typedLines(' a \r\n\n b ')).toEqual(['a', 'b']);
  });
});

describe('the text with the fixes laid in', () => {
  it('changes only the fixed bubble, and leaves the kept text as it was', () => {
    const before = JSON.stringify(text);
    const laid = withFixes(text, [fix()], pictureOf);
    const pages = byPage(laid.text);
    expect(textOfPage(pages.get(3))).toEqual(['野菜じゃん！', 'あれ']);
    expect(textOfPage(pages.get(4))).toEqual(['あれ']);
    expect(pages.get(3)?.blocks[0].lines.map((l) => l.q)).toEqual(two.lines.map((l) => l.q));
    expect([...(laid.fixed.get(3)?.keys() ?? [])]).toEqual([0]);
    expect(JSON.stringify(text)).toBe(before);
  });

  it('gives the same object back when no fix applies', () => {
    expect(withFixes(text, [], pictureOf).text).toBe(text);
    expect(withFixes(text, [fix({ crc32: 999 })], pictureOf).text).toBe(text);
    expect(withFixes(null, [fix()], pictureOf).text).toBeNull();
  });

  it('stays on its bubble when the pages are read again and numbered anew', () => {
    const again = {
      version: 'v2',
      text: null,
      pages: [
        page(7, [
          one,
          { ...two, box: [103, 99, 181, 203], lines: [{ t: '野莱' }, { t: 'じゃん！' }] }
        ])
      ]
    };
    const laid = withFixes(again, [fix()], (n) =>
      n === 7 ? { crc32: 111, bytes: 1000 } : undefined
    );
    expect(textOfPage(byPage(laid.text).get(7))).toEqual(['あれ', '野菜じゃん！']);
  });

  it('is on every page that shows the same picture', () => {
    const both = { ...text, pages: [page(1, [two]), page(2, [two])] };
    const laid = withFixes(both, [fix()], () => ({ crc32: 111, bytes: 1000 }));
    expect(laid.text?.pages.map((p) => textOfPage(p)[0])).toEqual(['野菜じゃん！', '野菜じゃん！']);
  });

  it('is what search and the card’s sentence find', () => {
    const laid = withFixes(text, [fix()], pictureOf).text;
    expect(searchPageText(laid, '野菜').map((h) => h.n)).toEqual([3]);
    expect(searchPageText(laid, '野莱')).toEqual([]);
    expect(findOnPages(laid, '野菜じゃん！', 3, 0)?.page).toBe(3);
  });
});

describe('saving a fix', () => {
  const picture = { crc32: 111, bytes: 1000 };

  it('saves the text with the bubble’s picture, box and reading, and loads it again', async () => {
    const engine = engineOf();
    expect(await saveFix(engine, 'book', picture, two, undefined, '野菜じゃ\nん！', 50)).toBe(
      'saved'
    );
    const [saved] = await loadFixes(engine, 'book');
    expect(saved).toMatchObject({
      crc32: 111,
      bytes: 1000,
      box: [100, 100, 180, 200],
      text: '野菜じゃ\nん！',
      was: '野莱じゃん！',
      createdAt: 50
    });
    expect(saved.id.startsWith('book:')).toBe(true);
    expect(engine.records[0].kind).toBe(PAGE_TEXT_FIX_KIND);
  });

  it('changes the same record when the bubble is corrected again', async () => {
    const engine = engineOf();
    await saveFix(engine, 'book', picture, two, undefined, '野菜じゃん', 50);
    const [first] = await loadFixes(engine, 'book');
    expect(await saveFix(engine, 'book', picture, two, first, '野菜じゃん！', 60)).toBe('saved');
    const all = await loadFixes(engine, 'book');
    expect(all.map((f) => [f.id, f.text, f.createdAt])).toEqual([[first.id, '野菜じゃん！', 50]]);
    expect(await saveFix(engine, 'book', picture, two, all[0], ' 野菜じゃん！ ')).toBe('same');
  });

  it('saves nothing for the reading itself, and takes a fix away when the reading is typed back', async () => {
    const engine = engineOf();
    expect(await saveFix(engine, 'book', picture, two, undefined, '野莱じゃ\nん！')).toBe('same');
    expect(await saveFix(engine, 'book', picture, two, undefined, '野莱じゃん！')).toBe('same');
    expect(engine.records).toEqual([]);
    await saveFix(engine, 'book', picture, two, undefined, '野菜じゃん！');
    const [held] = await loadFixes(engine, 'book');
    expect(await saveFix(engine, 'book', picture, two, held, '野莱じゃん！')).toBe('removed');
    expect(await loadFixes(engine, 'book')).toEqual([]);
  });

  it('refuses empty and too long text, and says when it could not save', async () => {
    const engine = engineOf();
    expect(await saveFix(engine, 'book', picture, two, undefined, ' \n ')).toBe('empty');
    expect(await saveFix(engine, 'book', picture, two, undefined, 'あ'.repeat(2001))).toBe('long');
    engine.fail = true;
    expect(await saveFix(engine, 'book', picture, two, undefined, '野菜')).toBe('failed');
    expect(engine.records).toEqual([]);
  });

  it('takes a fix away', async () => {
    const engine = engineOf();
    await saveFix(engine, 'book', picture, two, undefined, '野菜じゃん！');
    const [held] = await loadFixes(engine, 'book');
    expect(await removeFix(engine, held)).toBe('removed');
    expect(await loadFixes(engine, 'book')).toEqual([]);
  });

  it('reads only whole, live records', () => {
    const record = (
      data: Record<string, unknown>,
      deletedAt: number | null = null
    ): LocalRecord => ({
      kind: PAGE_TEXT_FIX_KIND,
      id: 'book:1',
      bookId: 'book',
      deviceId: 'd',
      updatedAt: 9,
      deletedAt,
      rev: 1,
      data
    });
    const good = { crc32: 1, bytes: 2, box: [0, 0, 1, 1], text: 'あ', was: 'お', createdAt: 3 };
    expect(fixOf(record(good))).toMatchObject({ id: 'book:1', text: 'あ', updatedAt: 9 });
    expect(fixOf(record(good, 10))).toBeNull();
    expect(fixOf(record({ ...good, box: [0, 0, 1] }))).toBeNull();
    expect(fixOf(record({ ...good, text: ' ' }))).toBeNull();
    expect(fixOf({ ...record(good), kind: 'bookmark' })).toBeNull();
  });
});
