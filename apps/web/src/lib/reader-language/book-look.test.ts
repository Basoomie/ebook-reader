/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { readFileSync } from 'node:fs';
import { BehaviorSubject, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as store from '$lib/data/store';
import * as bookLook from './book-look';

type Setting = {
  getValue(): unknown;
  next(v: unknown): void;
  set(v: unknown): void;
} & Observable<unknown>;
const { BOOK_LOOK_KEYS, JAPANESE_LOOK, lookOfLanguage, useLook } = bookLook;
const ofStore = (key: string) => (store as never as Record<string, Setting>)[`${key}$`];
const ofBook = (key: string) => (bookLook as never as Record<string, Setting>)[`${key}$`];
/** Another value of the setting's own type. */
const other = (v: unknown) =>
  typeof v === 'number' ? v + 3 : typeof v === 'boolean' ? !v : `${v}-other`;

afterEach(() => useLook(JAPANESE_LOOK));

describe('the open book’s look', () => {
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
  });

  it('is the language’s own, or that of books with no known language', () => {
    const looks = (tags: (string | undefined)[]) => tags.map((t) => lookOfLanguage(t).language);
    for (const tag of ['ja', 'ja-JP', 'JA', 'jpn', 'zh', '', undefined]) {
      expect(lookOfLanguage(tag)).toBe(JAPANESE_LOOK);
    }
    expect(looks(['en', 'en-US', 'eng'])).toEqual(['en', 'en', 'en']);
    store.unknownBookLanguage$.next('en');
    expect(looks(['ja', 'zh', undefined])).toEqual(['ja', 'en', 'en']);
    store.unknownBookLanguage$.next('ja');
  });
});

describe('a look of another language', () => {
  it('is followed at once, and its changes leave Japanese alone', () => {
    const size = new BehaviorSubject(18);
    const seen: unknown[] = [];
    const sub = bookLook.fontSize$.subscribe((v) => seen.push(v));
    const japanese = store.fontSize$.getValue();

    useLook({
      language: 'en',
      settings: { ...JAPANESE_LOOK.settings, fontSize: size as never },
      stored: () => null
    });
    bookLook.fontSize$.next(19);

    expect(seen).toEqual([japanese, 18, 19]);
    expect(store.fontSize$.getValue()).toBe(japanese);

    store.fontSize$.next(japanese + 1);
    expect(seen).toEqual([japanese, 18, 19]);
    store.fontSize$.next(japanese);
    sub.unsubscribe();
  });
});

describe('a theme with a font or a size', () => {
  const theme = (set: object) => set as never;

  afterEach(() => {
    store.theme$.next('light-theme');
    store.customThemes$.next({});
    vi.unstubAllGlobals();
  });

  it('is laid over the own values while it is on, and never written into them', () => {
    const own = store.fontSize$.getValue();
    const font = store.fontFamilyGroupOne$.getValue();
    const second = store.fontFamilyGroupTwo$.getValue();
    const seen: unknown[] = [];
    const set: unknown[] = [];
    const subs = [
      bookLook.fontSize$.subscribe((v) => seen.push(v)),
      bookLook.setByTheme$.subscribe((v) => set.push(v))
    ];
    store.customThemes$.next({
      night: theme({ fontFamilyGroupOne: 'Klee One', fontSize: 31 }),
      plain: theme({}),
      english: theme({ languages: { en: { fontSize: 44 } } })
    });
    store.theme$.next('plain');
    store.theme$.next('english');
    expect(seen).toEqual([own]);

    store.theme$.next('night');
    expect(bookLook.fontSize$.getValue()).toBe(31);
    expect(bookLook.fontFamilyGroupOne$.getValue()).toBe('Klee One');
    expect(bookLook.fontFamilyGroupTwo$.getValue()).toBe(second);
    expect(set.at(-1)).toEqual({ theme: 'night', keys: ['fontFamilyGroupOne', 'fontSize'] });

    // Changed only in the theme (decision D).
    bookLook.fontSize$.next(50);
    expect(bookLook.fontSize$.getValue()).toBe(31);
    expect(store.fontSize$.getValue()).toBe(own);
    expect(store.fontFamilyGroupOne$.getValue()).toBe(font);
    store.customThemes$.next({ night: theme({ fontSize: 33 }) });
    expect(bookLook.fontFamilyGroupOne$.getValue()).toBe(font);

    // E-ink mode sets the theme aside.
    store.einkMode$.next(true);
    expect(set.at(-1)).toBeNull();
    store.einkMode$.next(false);

    store.theme$.next('light-theme');
    expect(seen).toEqual([own, 31, 33, own, 33, own]);
    expect(set.at(-1)).toBeNull();
    subs.forEach((sub) => sub.unsubscribe());
  });

  it('whispersync reads the theme’s value where it is set, else what is stored', () => {
    const stored: Record<string, string> = { fontSize: '22', lineHeight: '1.8' };
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => stored[key] ?? null } });
    store.customThemes$.next({ night: theme({ fontSize: 31 }) });
    expect(bookLook.storedLook('fontSize')).toBe('22');
    store.theme$.next('night');
    expect(bookLook.storedLook('fontSize')).toBe('31');
    expect(bookLook.storedLook('lineHeight')).toBe('1.8');
    expect(bookLook.storedLook('fontFamilyGroupOne')).toBeNull();
  });
});

describe('the reader’s code', () => {
  const FILES = [
    'src/routes/b/text-reader.svelte',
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
