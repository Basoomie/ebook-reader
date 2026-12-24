/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { expect, it } from 'vitest';
import { NO_COVER_RULES } from '$lib/library/cover-blur';
import type { BookState } from '$lib/sync/book-state';
import { titleHidden } from './title-hidden';

type Input = Parameters<typeof titleHidden>[0];
const book = {
  id: 'b1',
  title: '本',
  tags: ['官能'],
  authors: [{ name: '著者' }],
  series: { name: 'シリーズ' }
};
const hidden = (over: Partial<Input> = {}) =>
  titleHidden({
    book,
    state: undefined,
    rules: NO_COVER_RULES,
    fallback: 'rules',
    collections: [],
    items: new Map(),
    onDevice: true,
    audioOnDevice: false,
    ...over
  });
const rules = (over: Partial<Input['rules']>) => ({ rules: { ...NO_COVER_RULES, ...over } });
const blur = (value: string) => ({ state: { blur: value } as unknown as BookState });
const collection = (over: object) =>
  [{ id: 'c1', name: 'c', type: 'manual', ...over }] as unknown as Input['collections'];

it('hides a title by every kind of cover rule, even where this device shows every cover', () => {
  expect(hidden()).toBe(false);
  for (const rule of [
    rules({ tags: new Set(['官能']) }),
    rules({ authors: new Set(['著者']) }),
    rules({ series: new Set(['シリーズ']) }),
    {
      ...rules({ collections: new Set(['c1']) }),
      collections: collection({}),
      items: new Map([['c1', [{ bookId: 'b1' }]]]) as unknown as Input['items']
    },
    {
      ...rules({ collections: new Set(['c1']) }),
      collections: collection({ type: 'smart', query: 'tag:官能' })
    }
  ]) {
    expect(hidden(rule)).toBe(true);
    expect(hidden({ ...rule, fallback: 'none' })).toBe(true);
    expect(hidden({ ...rule, ...blur('never') })).toBe(false);
  }
});

it('follows the book’s own mark first, then "blur all"', () => {
  expect(hidden(blur('always'))).toBe(true);
  expect(hidden({ ...blur('always'), fallback: 'none' })).toBe(true);
  expect(hidden({ fallback: 'all' })).toBe(true);
  expect(hidden({ ...blur('never'), fallback: 'all' })).toBe(false);
});
