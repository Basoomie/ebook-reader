/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  BehaviorSubject,
  Observable,
  combineLatest,
  distinctUntilChanged,
  map,
  of,
  switchMap
} from 'rxjs';
import * as store from '$lib/data/store';
import { tagLanguage } from './book-language';
import { languageSettings, lookLanguage, usableShowWith } from './language-looks';
import { isThemeLookKey, themeLook, THEME_LOOK_KEYS, type ThemeLookKey } from './theme-look';

/**
 * How the open book looks (reading in several languages, docs/design/reader-languages.md
 * section 12). The reader takes its look settings from here, never from the store: each one
 * passes reads and writes straight to the setting of the open book's language, so another
 * language can have values of its own without the reader's code knowing.
 *
 * Japanese's are the device's own settings, under their own storage keys; the other languages'
 * are language-looks.ts's.
 * The Settings pages and copying between devices still use the store: the device's own values.
 *
 * A theme's font, second font and size (theme-look.ts) are laid over the own values while it
 * is the active theme (and E-ink mode is off): they are read in their place and the own ones are left as they are.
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

/** A language's look settings; one of them as localStorage has it (null: nothing stored). */
export interface LanguageLook {
  language: string;
  settings: BookLook;
  stored: (key: BookLookKey) => string | null;
}

export const JAPANESE_LOOK: LanguageLook = {
  language: 'ja',
  settings: JAPANESE,
  stored: (key) => window.localStorage.getItem(key)
};

const looks = new Map([['ja', JAPANESE_LOOK]]);

/** The look of a language of the list in Settings. */
export function lookOf(language: string): LanguageLook {
  let look = looks.get(language);
  if (!look) {
    const settings = languageSettings(language);
    look = { language, settings, stored: (key) => String(settings[key].getValue()) };
    looks.set(language, look);
  }
  return look;
}

const look$ = new BehaviorSubject<LanguageLook>(JAPANESE_LOOK);

/** The look in use: which language's settings the reader shows and changes. */
export const bookLook$: Observable<LanguageLook> = look$.asObservable();

/** Shows books with this look (nothing happens when it is the one in use). */
export function useLook(look: LanguageLook) {
  if (look$.getValue() !== look) look$.next(look);
}

/**
 * The look for a book in `language` (a language or a tag). One that isn't in the list gets the
 * look of "Books with no known language".
 */
export function lookOfLanguage(language: string | undefined): LanguageLook {
  return lookOf(
    lookLanguage(tagLanguage(language) ?? '') ??
      lookLanguage(store.unknownBookLanguage$.getValue()) ??
      'ja'
  );
}

/** The look for an open book: "Show with" where this device has it, else its own language's. */
export const lookOfBook = (book: { language: string; showWith: string | null }): LanguageLook =>
  lookOfLanguage(usableShowWith(book.showWith) ?? book.language);

/**
 * What the active theme sets for the open book's language (empty: nothing). E-ink mode sets the
 * theme aside, as Settings says: the own values are used.
 */
const activeThemeLook = () =>
  store.einkMode$.getValue()
    ? {}
    : themeLook(store.customThemes$.getValue()[store.theme$.getValue()], look$.getValue().language);

const themeLook$ = combineLatest([look$, store.theme$, store.customThemes$, store.einkMode$]).pipe(
  map(activeThemeLook)
);

/** The active theme's name and what it sets for the open book, or null when it sets nothing. */
export const setByTheme$: Observable<{ theme: string; keys: ThemeLookKey[] } | null> =
  themeLook$.pipe(
    map((set) => {
      const keys = THEME_LOOK_KEYS.filter((key) => set[key] !== undefined);
      return keys.length ? { theme: store.theme$.getValue(), keys } : null;
    })
  );

/**
 * One of the open book's look settings as localStorage keeps it, null when nothing is stored
 * (whispersync reads its copies there). A value the theme sets is given as if it were stored.
 */
export function storedLook(key: BookLookKey): string | null {
  const set = isThemeLookKey(key) ? activeThemeLook()[key] : undefined;
  return set !== undefined ? String(set) : look$.getValue().stored(key);
}

/**
 * A stand-in for the open look's setting: the same emissions, reads and writes. While the
 * theme sets it, it gives the theme's value and a write changes nothing (the user, 2026-12-22:
 * what a theme sets is changed only in the theme).
 */
function follow<K extends BookLookKey>(key: K): BookLook[K] {
  type Value = ReturnType<BookLook[K]['getValue']>;
  type Setting = { next(v: Value): void; getValue(): Value } & Observable<Value>;
  const setting = (look: LanguageLook) => look.settings[key] as unknown as Setting;
  const current = () => setting(look$.getValue());
  const ofTheme = () =>
    (isThemeLookKey(key) ? activeThemeLook()[key] : undefined) as Value | undefined;
  const write = (value: Value) => {
    if (ofTheme() === undefined) current().next(value);
  };
  const own$ = look$.pipe(switchMap(setting));

  return Object.assign(
    isThemeLookKey(key)
      ? themeLook$.pipe(
          map(ofTheme),
          distinctUntilChanged(),
          switchMap((value) => (value === undefined ? own$ : of(value)))
        )
      : own$,
    { getValue: () => ofTheme() ?? current().getValue(), next: write, set: write }
  ) as unknown as BookLook[K];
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
