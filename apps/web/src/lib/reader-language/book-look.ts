/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { BehaviorSubject, Observable, map, switchMap } from 'rxjs';
import * as store from '$lib/data/store';

/**
 * How the open book looks (reading in several languages, docs/design/reader-languages.md
 * section 12). The reader takes its look settings from here, never from the store: each one
 * passes reads and writes straight to the setting of the open book's language, so another
 * language can have values of its own without the reader's code knowing.
 *
 * Only Japanese is registered: every book gets today's settings, under today's storage keys.
 * The Settings pages, theme fonts and copying between devices still use the store.
 */
const JAPANESE = {
  fontFamilyGroupOne: store.fontFamilyGroupOne$,
  fontFamilyGroupTwo: store.fontFamilyGroupTwo$,
  fontSize: store.fontSize$,
  lineHeight: store.lineHeight$,
  textIndentation: store.textIndentation$,
  textMarginMode: store.textMarginMode$,
  textMarginValue: store.textMarginValue$,
  firstDimensionMargin: store.firstDimensionMargin$,
  secondDimensionMaxValue: store.secondDimensionMaxValue$,
  pageColumns: store.pageColumns$,
  writingMode: store.writingMode$,
  hideFurigana: store.hideFurigana$,
  furiganaStyle: store.furiganaStyle$,
  enableVerticalFontKerning: store.enableVerticalFontKerning$,
  enableFontVPAL: store.enableFontVPAL$,
  verticalTextOrientation: store.verticalTextOrientation$,
  prioritizeReaderStyles: store.prioritizeReaderStyles$,
  enableTextJustification: store.enableTextJustification$,
  enableTextWrapPretty: store.enableTextWrapPretty$
};

export type BookLook = typeof JAPANESE;
export type BookLookKey = keyof BookLook;

export const BOOK_LOOK_KEYS = Object.keys(JAPANESE) as BookLookKey[];

/** The look of each language with settings of its own; the storage key of one of its settings. */
export interface LanguageLook {
  settings: BookLook;
  storageKey: (key: BookLookKey) => string;
}

export const JAPANESE_LOOK: LanguageLook = { settings: JAPANESE, storageKey: (key) => key };

const looks: Readonly<Record<string, LanguageLook>> = { ja: JAPANESE_LOOK };

const look$ = new BehaviorSubject<LanguageLook>(JAPANESE_LOOK);

/** Shows books with this look (nothing happens when it is the one in use). */
export function useLook(look: LanguageLook) {
  if (look$.getValue() !== look) look$.next(look);
}

/** The look for a book in `language` (its EPUB tag). A language without its own gets Japanese's. */
export function lookOfLanguage(language: string | undefined): LanguageLook {
  return looks[(language ?? '').split(/[-_]/)[0].toLowerCase()] ?? JAPANESE_LOOK;
}

/** Where the open book's look keeps a setting in localStorage (whispersync reads it there). */
export function lookStorageKey(key: BookLookKey): string {
  return look$.getValue().storageKey(key);
}

/** A stand-in for the open look's setting: the same emissions, reads and writes. */
function follow<K extends BookLookKey>(key: K): BookLook[K] {
  type Value = ReturnType<BookLook[K]['getValue']>;
  type Setting = { next(v: Value): void; getValue(): Value } & Observable<Value>;
  const setting = (look: LanguageLook) => look.settings[key] as unknown as Setting;
  const current = () => setting(look$.getValue());

  return Object.assign(look$.pipe(switchMap(setting)), {
    getValue: () => current().getValue(),
    next: (value: Value) => current().next(value),
    set: (value: Value) => current().next(value)
  }) as unknown as BookLook[K];
}

export const fontFamilyGroupOne$ = follow('fontFamilyGroupOne');
export const fontFamilyGroupTwo$ = follow('fontFamilyGroupTwo');
export const fontSize$ = follow('fontSize');
export const lineHeight$ = follow('lineHeight');
export const textIndentation$ = follow('textIndentation');
export const textMarginMode$ = follow('textMarginMode');
export const textMarginValue$ = follow('textMarginValue');
export const firstDimensionMargin$ = follow('firstDimensionMargin');
export const secondDimensionMaxValue$ = follow('secondDimensionMaxValue');
export const pageColumns$ = follow('pageColumns');
export const writingMode$ = follow('writingMode');
export const hideFurigana$ = follow('hideFurigana');
export const furiganaStyle$ = follow('furiganaStyle');
export const enableVerticalFontKerning$ = follow('enableVerticalFontKerning');
export const enableFontVPAL$ = follow('enableFontVPAL');
export const verticalTextOrientation$ = follow('verticalTextOrientation');
export const prioritizeReaderStyles$ = follow('prioritizeReaderStyles');
export const enableTextJustification$ = follow('enableTextJustification');
export const enableTextWrapPretty$ = follow('enableTextWrapPretty');

export const verticalMode$ = writingMode$.pipe(map((mode) => mode === 'vertical-rl'));
