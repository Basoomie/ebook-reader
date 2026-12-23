/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { readFileSync } from 'node:fs';
import { BehaviorSubject, type Observable } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import * as store from '$lib/data/store';
import * as bookLook from './book-look';

type Setting = {
  getValue(): unknown;
  next(v: unknown): void;
  set(v: unknown): void;
} & Observable<unknown>;
const { BOOK_LOOK_KEYS, JAPANESE_LOOK, lookOfLanguage, lookStorageKey, useLook } = bookLook;
const ofStore = (key: string) => (store as never as Record<string, Setting>)[`${key}$`];
const ofBook = (key: string) => (bookLook as never as Record<string, Setting>)[`${key}$`];
/** Another value of the setting's own type. */
const other = (v: unknown) =>
  typeof v === 'number' ? v + 3 : typeof v === 'boolean' ? !v : `${v}-other`;

afterEach(() => useLook(JAPANESE_LOOK));

describe('the open book’s look, with Japanese only', () => {
  it.each(BOOK_LOOK_KEYS)('%s is today’s setting: values, emissions, writes', (key) => {
    const before = ofStore(key).getValue();
    const seen: unknown[] = [];
    const sub = ofBook(key).subscribe((v) => seen.push(v));

    expect(ofBook(key).getValue()).toBe(before);
    expect(seen).toEqual([before]);

    ofBook(key).next(other(before));
    expect(ofStore(key).getValue()).toBe(other(before));
    ofBook(key).set(before);
    expect(ofStore(key).getValue()).toBe(before);
    ofStore(key).next(other(before));
    expect(seen).toEqual([before, other(before), before, other(before)]);
    ofStore(key).next(before);
    sub.unsubscribe();
    expect(lookStorageKey(key)).toBe(key);
  });

  it('gives every language Japanese’s look', () => {
    for (const tag of ['ja', 'ja-JP', 'JA', 'en', 'en-US', 'zh', '', undefined]) {
      expect(lookOfLanguage(tag)).toBe(JAPANESE_LOOK);
    }
  });
});

describe('a look of another language', () => {
  it('is followed at once, and its changes leave Japanese alone', () => {
    const size = new BehaviorSubject(18);
    const seen: unknown[] = [];
    const sub = bookLook.fontSize$.subscribe((v) => seen.push(v));
    const japanese = store.fontSize$.getValue();

    useLook({
      settings: { ...JAPANESE_LOOK.settings, fontSize: size as never },
      storageKey: (key) => `en.${key}`
    });
    bookLook.fontSize$.next(19);

    expect(seen).toEqual([japanese, 18, 19]);
    expect(store.fontSize$.getValue()).toBe(japanese);
    expect(lookStorageKey('fontSize')).toBe('en.fontSize');

    store.fontSize$.next(japanese + 1);
    expect(seen).toEqual([japanese, 18, 19]);
    store.fontSize$.next(japanese);
    sub.unsubscribe();
  });
});

describe('the reader’s code', () => {
  const FILES = [
    'src/routes/b/+page.svelte',
    'src/lib/components/book-reader/appearance-panel.svelte',
    'src/lib/components/book-reader/book-reader-paginated/book-reader-paginated.svelte',
    'src/lib/components/book-reader/pacer/pacer-panel.svelte',
    'src/lib/components/book-reader/read-aloud/read-aloud-panel.svelte',
    'src/lib/data/bug-report-browser.ts',
    'src/lib/whispersync/components/AudioBookMenu.svelte',
    'src/lib/whispersync/components/Subtitles.svelte'
  ];

  it.each(FILES)('%s takes no look setting from the store or by its own storage key', (file) => {
    const code = readFileSync(file, 'utf8');
    const fromStore = [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\$lib\/data\/store'/g)]
      .flatMap((m) => m[1].split(','))
      .map((s) => s.trim());
    const own = [...BOOK_LOOK_KEYS, 'verticalMode'];

    expect(fromStore.filter((name) => own.includes(name.replace(/\$$/, '') as never))).toEqual([]);
    expect(own.filter((key) => code.includes(`getItem('${key}')`))).toEqual([]);
  });
});
