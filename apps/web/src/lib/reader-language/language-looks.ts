/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { distinctUntilChanged, map, type Observable } from 'rxjs';
import { FuriganaStyle } from '$lib/data/furigana-style';
import { LocalFont } from '$lib/data/fonts';
import { languageLooks$, type StoredLanguageLook } from '$lib/data/store';
import { localStorage } from '$lib/data/window/local-storage';
import { languageChoices, languageName, normalizeLangCode } from '$lib/library/languages';
import type { BookLook, BookLookKey } from './book-look';

/**
 * The look settings of every language but Japanese (docs/design/reader-languages.md section
 * 14). Japanese keeps the device's own settings under their own keys. The others are in the one
 * per-device setting `languageLooks`, which holds only what was changed; the rest are the
 * starting values here.
 */

export type LookValues = { [K in BookLookKey]: ReturnType<BookLook[K]['getValue']> };

/** The languages every device has; the others are added by the user. */
const BUILT_IN = ['ja', 'en'];

/** Written right to left: the reader can't turn their pages the right way yet. */
const RIGHT_TO_LEFT = new Set(['ar', 'dv', 'fa', 'he', 'ks', 'ps', 'sd', 'ug', 'ur', 'yi']);

const onPhone = () => typeof screen !== 'undefined' && Math.min(screen.width, screen.height) < 600;

/** What a language starts with: English's look (the user, 2026-12-22: "B, Source Serif"). */
export function startingLook(phone = onPhone()): LookValues {
  return {
    fontFamilyGroupOne: LocalFont.SOURCESERIF,
    fontFamilyGroupTwo: LocalFont.SANSSERIF,
    fontSize: phone ? 18 : 20,
    lineHeight: 1.5,
    textIndentation: 1.75,
    textMarginMode: 'auto',
    textMarginValue: 0,
    firstDimensionMargin: phone ? 20 : 40,
    secondDimensionMaxValue: phone ? 0 : 640,
    pageColumns: 0,
    writingMode: 'horizontal-tb',
    hideFurigana: false,
    furiganaStyle: FuriganaStyle.Partial,
    enableVerticalFontKerning: false,
    enableFontVPAL: false,
    verticalTextOrientation: 'mixed',
    prioritizeReaderStyles: false,
    enableTextJustification: false,
    enableTextWrapPretty: false
  };
}

export interface ListedLanguage {
  id: string;
  label: string;
  /** Uses this language's settings instead of its own. */
  same?: string;
}

export function languageLabel(language: string): string {
  return languageName(normalizeLangCode(language) ?? language);
}

/** The languages in Settings, Reader, Languages, in order. */
export function listedLanguages(
  looks: Record<string, StoredLanguageLook> = languageLooks$.getValue()
): ListedLanguage[] {
  const added = Object.keys(looks).filter((id) => !BUILT_IN.includes(id));
  return [...BUILT_IN, ...added].map((id) => ({
    id,
    label: languageLabel(id),
    ...(looks[id]?.same && !BUILT_IN.includes(id) ? { same: looks[id].same } : {})
  }));
}

/** The languages that can still be added, by name. */
export function addableLanguages(looks: Record<string, StoredLanguageLook>) {
  const listed = new Set(listedLanguages(looks).map(({ id }) => id));
  return languageChoices().filter(({ id }) => !listed.has(id) && !RIGHT_TO_LEFT.has(id));
}

/** The language whose settings books in `language` use; null when it isn't in the list. */
export function lookLanguage(
  language: string,
  looks: Record<string, StoredLanguageLook> = languageLooks$.getValue()
): string | null {
  const entry = listedLanguages(looks).find(({ id }) => id === language);
  if (!entry) return null;
  // Only a built-in language's settings can be shared, so this never goes round.
  return entry.same && BUILT_IN.includes(entry.same) ? entry.same : entry.id;
}

/** The setting as stored now: another tab may have written it since this one read it. */
function stored(): Record<string, StoredLanguageLook> {
  try {
    const looks = JSON.parse(localStorage.getItem('languageLooks') || 'null');
    if (looks && typeof looks === 'object' && !Array.isArray(looks)) return looks;
  } catch {
    // Unreadable: what this tab has.
  }
  return languageLooks$.getValue();
}

export function changeLanguage(language: string, look: StoredLanguageLook | null) {
  const { [language]: _old, ...looks } = stored();
  languageLooks$.next(look ? { ...looks, [language]: look } : looks);
}

/** One value, the starting one when nothing usable is stored. */
function valueOf<K extends BookLookKey>(language: string, key: K): LookValues[K] {
  const own = languageLooks$.getValue()[language]?.own?.[key];
  const start = startingLook()[key];
  return typeof own === typeof start ? (own as LookValues[K]) : start;
}

function setting<K extends BookLookKey>(language: string, key: K): BookLook[K] {
  const getValue = () => valueOf(language, key);
  const next = (value: LookValues[K]) => {
    if (value === undefined || value === getValue()) return;
    const entry = stored()[language];
    changeLanguage(language, { ...entry, own: { ...entry?.own, [key]: value } });
  };
  return Object.assign(languageLooks$.pipe(map(getValue), distinctUntilChanged()), {
    getValue,
    next,
    set: next
  }) as Observable<unknown> as BookLook[K];
}

/** A language's settings, each to be read, watched and written like the store's own. */
export function languageSettings(language: string): BookLook {
  return Object.fromEntries(
    (Object.keys(startingLook()) as BookLookKey[]).map((key) => [key, setting(language, key)])
  ) as unknown as BookLook;
}
