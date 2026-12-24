/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { StoredLanguageLook } from '$lib/data/store';
import { BOOK_LOOK_KEYS } from '$lib/reader-language/book-look';
import { BUILT_IN, languageLabel, startingLook } from '$lib/reader-language/language-looks';
import { looksWithoutFonts } from '$lib/reader-language/look-without-font';
import type { ConfirmCopy } from '$lib/confirm/confirm-state';
import { keysWithScope } from '$lib/sync/settings-registry';

/**
 * Copying another device's settings by group (docs/design/reader-languages.md section 17; the
 * user, 2026-12-22: "copy only the english to my ereader and phone without resetting my other
 * settings or japanese settings"). Every per-device setting is in exactly one group.
 */

/** A language's settings that fit the other device's screen: copied only when ticked too. */
export const SCREEN_KEYS = [
  'fontSize',
  'firstDimensionMargin',
  'secondDimensionMaxValue',
  'pageColumns'
] as const;

const THEME_AND_PAGES = ['theme', 'followSystemTheme', 'lightTheme', 'darkTheme', 'viewMode'];
const FONTS = ['fontFamilyGroupOne', 'fontFamilyGroupTwo'];
const LOOKS = 'languageLooks';

/** 'pages': theme, pages or scroll. 'other': everything that isn't the reader's look. */
export type CopyGroupId = `language:${string}` | 'pages' | 'other';

type Stored = Partial<Record<string, string | null>>;
type Looks = Record<string, StoredLanguageLook>;

export interface CopyPlan {
  /** Stored strings to write (null = never set there: this device's starting value). */
  apply: Stored;
  /** Fonts the other device uses that this one doesn't have: the ones here are kept. */
  missingFonts: string[];
  /** A page margin that leaves no room for the text on this screen: the one here is kept. */
  tooWide?: number;
}

export interface CopyGroup {
  id: CopyGroupId;
  label: string;
  /** Whose books it is for; empty for the groups every language shares. */
  language: string;
  /** Whether copying it changes anything here, without and with the screen settings. */
  differs: boolean;
  screenDiffers: boolean;
  missingFonts: string[];
  tooWide?: number;
  /** This device doesn't have the language yet. */
  isNew: boolean;
  /** The language whose settings it uses there instead of its own. */
  uses?: string;
}

/** What this device has: its fonts, its other languages' settings, and what reads the same. */
export interface CopyTarget {
  fonts: string[];
  looks: Looks;
  /** The reader's page on this device; left out, every margin fits. */
  page?: { width: number; height: number };
  same: (key: string, raw: string | null) => boolean;
}

/** The keys of a group kept under their own names (Japanese's are the device's own settings). */
export function groupKeys(id: CopyGroupId): string[] {
  if (id === 'language:ja') return [...BOOK_LOOK_KEYS];
  if (id === 'pages') return THEME_AND_PAGES;
  if (id !== 'other') return [];
  const taken = new Set<string>([...BOOK_LOOK_KEYS, ...THEME_AND_PAGES, LOOKS]);
  return keysWithScope('device').filter((key) => !taken.has(key));
}

export const languageOf = (id: CopyGroupId) => (id.startsWith('language:') ? id.slice(9) : '');
const isScreenKey = (key: string) => (SCREEN_KEYS as readonly string[]).includes(key);

function looksIn(values: Stored): Looks | null {
  if (!(LOOKS in values)) return null;
  try {
    const looks = JSON.parse(values[LOOKS] || '{}');
    return looks && typeof looks === 'object' && !Array.isArray(looks) ? looks : null;
  } catch {
    return null;
  }
}

/** One language's settings here once the other device's are copied. */
function copiedLook(theirs: StoredLanguageLook, here: StoredLanguageLook, screen: boolean) {
  const own = Object.entries({ ...theirs.own }).filter(([key]) => screen || !isScreenKey(key));
  const kept = Object.entries({ ...here.own }).filter(([key]) => !screen && isScreenKey(key));
  const { own: _own, ...rest } = theirs;
  return { ...rest, own: Object.fromEntries([...own, ...kept]) } as StoredLanguageLook;
}

/** What copying `ticked` writes; `screen`: the languages whose screen settings come along. */
export function planCopy(
  values: Stored,
  ticked: readonly CopyGroupId[],
  screen: readonly string[],
  target: Omit<CopyTarget, 'same'>
): CopyPlan {
  const apply: Stored = {};
  const missing = new Set<string>();
  const gone = (font: string) => {
    if (target.fonts.includes(font)) return false;
    missing.add(font);
    return true;
  };

  let tooWide: number | undefined;
  /**
   * The margin is on both sides of the page's first dimension. One made for a computer leaves
   * a phone's page blank, without even a way to open the settings (420 on a 390 px screen,
   * 2026-12-23), so the text keeps at least a third of the page.
   */
  const fits = (margin: number, writing: unknown) => {
    const { page } = target;
    if (!page || margin * 3 <= (writing === 'horizontal-tb' ? page.height : page.width))
      return true;
    tooWide = margin;
    return false;
  };

  for (const id of ticked) {
    for (const key of groupKeys(id)) {
      const raw = values[key];
      if (raw === undefined || (id === 'language:ja' && isScreenKey(key) && !screen.includes('ja')))
        continue;
      if (raw !== null && FONTS.includes(key) && gone(raw)) continue;
      if (raw !== null && key === 'firstDimensionMargin' && !fits(+raw, values.writingMode))
        continue;
      apply[key] = raw;
    }
  }

  const theirs = looksIn(values);
  const languages = ticked.map(languageOf).filter((l) => l && l !== 'ja');
  if (theirs && languages.length) {
    const copied: Looks = {};
    for (const l of languages) {
      const here = target.looks[l] ?? {};
      const look = copiedLook(theirs[l] ?? {}, here, screen.includes(l));
      const { firstDimensionMargin: margin, writingMode } = { ...look.own };
      if (
        screen.includes(l) &&
        typeof margin === 'number' &&
        !fits(margin, writingMode ?? 'horizontal-tb')
      ) {
        delete look.own?.firstDimensionMargin;
        const kept = here.own?.firstDimensionMargin;
        if (look.own && kept !== undefined) look.own.firstDimensionMargin = kept;
      }
      copied[l] = look;
    }
    const looks: Looks = {
      ...target.looks,
      ...(looksWithoutFonts(copied, gone, target.looks) ?? copied)
    };
    // As on a device that never changed English: nothing stored.
    if (looks.en && !Object.keys({ ...looks.en.own }).length) delete looks.en;
    apply[LOOKS] = Object.keys(looks).length ? JSON.stringify(looks) : null;
  }

  return { apply, missingFonts: [...missing], ...(tooWide ? { tooWide } : {}) };
}

/** A language's settings as books get them: what was never changed is the starting value. */
const effective = (look: StoredLanguageLook | undefined) =>
  look && JSON.stringify(look.same ?? { ...startingLook(), ...look.own });

function differs({ apply }: CopyPlan, language: string, target: CopyTarget): boolean {
  return Object.entries(apply).some(([key, raw]) =>
    key === LOOKS && language
      ? effective(looksIn(apply)?.[language]) !==
        effective(target.looks[language] ?? (language === 'en' ? {} : undefined))
      : !target.same(key, raw ?? null)
  );
}

/**
 * The groups the other device has something for. A device that hasn't been used since languages
 * came (no `languageLooks` from it) has only Japanese's.
 */
export function copyGroups(values: Stored, target: CopyTarget, everything: boolean): CopyGroup[] {
  const looks = looksIn(values);
  const languages = ['ja', ...(looks ? new Set(['en', ...Object.keys(looks)]) : [])];
  const ids: [CopyGroupId, string][] = [
    ...languages.map((l): [CopyGroupId, string] => [`language:${l}`, languageLabel(l)]),
    ['pages', 'Theme'],
    ...(everything ? [['other', 'All other settings'] as [CopyGroupId, string]] : [])
  ];
  return ids
    .filter(([id]) => languageOf(id) !== 'ja' || BOOK_LOOK_KEYS.some((key) => key in values))
    .filter(([id]) => languageOf(id) || groupKeys(id).some((key) => key in values))
    .map(([id, label]) => {
      const language = languageOf(id);
      const plain = planCopy(values, [id], [], target);
      const withScreen = planCopy(values, [id], language ? [language] : [], target);
      const plainDiffers = differs(plain, language, target);
      return {
        id,
        label,
        language,
        differs: plainDiffers,
        screenDiffers: !!language && screenDiffers(plain, withScreen, language, target),
        missingFonts: plain.missingFonts,
        tooWide: withScreen.tooWide,
        isNew: !!language && !BUILT_IN.includes(language) && !target.looks[language],
        uses: BUILT_IN.includes(language) ? undefined : looks?.[language]?.same
      };
    });
}

/** Whether the screen settings themselves differ, whatever the rest does. */
function screenDiffers(
  plain: CopyPlan,
  withScreen: CopyPlan,
  language: string,
  target: CopyTarget
): boolean {
  if (language === 'ja')
    return SCREEN_KEYS.some(
      (key) => key in withScreen.apply && !target.same(key, withScreen.apply[key] ?? null)
    );
  return (
    effective(looksIn(plain.apply)?.[language]) !== effective(looksIn(withScreen.apply)?.[language])
  );
}

const listed = (words: string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** What is copied, in the button and the question: "English and the theme", "everything". */
export function namesOf(groups: readonly CopyGroup[], everything = false): string {
  if (everything) return 'everything';
  const name = { pages: 'the theme', other: 'all other settings' } as Record<string, string>;
  return listed(groups.map((g) => name[g.id] ?? g.label));
}

/** The question before a copy: what is replaced, and what stays. */
export function copyQuestion(
  device: string,
  names: string,
  groups: readonly CopyGroup[],
  screen: readonly string[]
): ConfirmCopy {
  const languages = groups.filter((g) => g.language);
  const has = (id: CopyGroupId) => groups.some((g) => g.id === id);
  return {
    title: `Copy ${names} from ${device}?`,
    message: [
      ...languages.map((g) =>
        g.isNew
          ? `${g.label} is added to this device’s languages.`
          : `The settings of ${g.label} books on this device are replaced${
              !g.screenDiffers
                ? '.'
                : screen.includes(g.language)
                  ? ', with their size, margins, text limit and columns.'
                  : '. Their size, margins, text limit and columns stay as they are here.'
            }`
      ),
      ...(has('pages') ? ['The theme and “pages or scroll” are replaced.'] : []),
      ...(has('other')
        ? [
            'All other settings of this device are replaced: how the reader behaves, E-ink and Zen mode, the reading tracker, Library and Home, sync and Anki connection settings, and whispersync’s. Not the AnkiConnect key: enter it again in Settings › Anki, and in whispersync’s Anki settings if you use them.'
          ]
        : []),
      'Nothing else changes.'
    ],
    irreversible: true,
    confirmLabel: `Copy ${names}`
  };
}
