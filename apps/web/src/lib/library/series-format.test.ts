/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it, vi } from 'vitest';
import { allSeriesVolumes, sameFormatVolumes, seriesFormat } from './series-format';
import type { CatalogBook } from './types';
// Whole series as the live library had them on 2026-12-28, with the facts the rule reads.
import real from './series-format.fixture.json?raw';

type Volume = { title: string; index: number; tags: string[]; charCount: number | null };
const SERIES = JSON.parse(real) as Record<string, Volume[]>;
const tagged = (tag: string) => (b: Volume) => b.tags.includes(tag);
const row = (series: string, own: (b: Volume) => boolean) =>
  sameFormatVolumes(SERIES[series].find(own)!, SERIES[series]);

describe('the Series row on real series', () => {
  it('KonoSuba: every novel on a novel, every manga on a manga', () => {
    const all = SERIES['この素晴らしい世界に祝福を!'];
    const novels = row('この素晴らしい世界に祝福を!', tagged('ライトノベル'));
    const manga = row('この素晴らしい世界に祝福を!', tagged('マンガ'));
    expect(novels).toEqual(all.filter(tagged('ライトノベル')));
    expect(manga).toEqual(all.filter(tagged('マンガ')));
    expect(novels.length).toBeGreaterThan(1);
    expect(manga.length).toBeGreaterThan(1);
    expect(novels.length + manga.length).toBe(all.length);
  });

  it('manga without a format tag go with the manga', () => {
    const name = 'さくら荘のペットな彼女';
    const untagged = SERIES[name].filter((b) => !b.tags.length);
    expect(untagged).toHaveLength(6);
    expect(row(name, tagged('ライトノベル'))).toEqual(SERIES[name].filter(tagged('ライトノベル')));
    expect(row(name, tagged('マンガ'))).toHaveLength(7);
    expect(row(name, (b) => !b.tags.length)).toHaveLength(7);
    const dungeon = row('異世界迷宮でハーレムを', tagged('ライトノベル'));
    expect(dungeon.some((b) => b.title === '異世界迷宮でハーレムを(11)')).toBe(false);
  });

  it('a novel without text or tag stays when the series has no manga', () => {
    expect(row('カルネアデス', tagged('ライトノベル'))).toEqual(SERIES['カルネアデス']);
  });

  it('image-only volumes (here a scanned novel) are never left out', () => {
    const name = 'ヴァイオレット・エヴァーガーデン';
    const novels = row(name, tagged('ライトノベル'));
    expect(novels.filter(tagged('画像のみ'))).toHaveLength(3);
    expect(novels.some(tagged('マンガ'))).toBe(false);
    expect(row(name, tagged('画像のみ'))).toEqual(SERIES[name]);
  });

  it('light novel and novel tags in one series are one format', () => {
    for (const name of ['魔女の旅々', 'Unnamed Memory']) {
      expect(row(name, tagged('ライトノベル'))).toEqual(SERIES[name]);
      expect(row(name, tagged('小説'))).toEqual(SERIES[name]);
    }
    expect(row('Fate/Zero', tagged('小説')).some(tagged('ライトノベル'))).toBe(true);
    expect(row('Fate/Zero', tagged('小説')).some(tagged('マンガ'))).toBe(false);
  });
});

describe('seriesFormat', () => {
  it('reads English labels, estimated counts and unknown counts', () => {
    expect(seriesFormat({ tags: ['Manga'], charCount: 0 }, false)).toBe('manga');
    expect(seriesFormat({ tags: ['Light novel'], charCount: 0 }, true)).toBe('text');
    expect(seriesFormat({ tags: [], charCount: 30000, charCountEstimated: true }, true)).toBe(
      'manga'
    );
    expect(seriesFormat({ tags: [], charCount: 30000 }, true)).toBe('text');
    expect(seriesFormat({ tags: [], charCount: null }, true)).toBeNull();
  });
});

describe('allSeriesVolumes', () => {
  it('reads every page', async () => {
    const book = (id: string) => ({ id }) as CatalogBook;
    const books = vi
      .fn()
      .mockResolvedValueOnce({ books: [book('a'), book('b')], nextCursor: 'n' })
      .mockResolvedValueOnce({ books: [book('c')], nextCursor: null });
    expect((await allSeriesVolumes({ books }, 'S')).map((b) => b.id)).toEqual(['a', 'b', 'c']);
    expect(books.mock.calls[1][0]).toMatchObject({ cursor: 'n', limit: 200 });
  });
});
