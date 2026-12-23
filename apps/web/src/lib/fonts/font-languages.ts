/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { GoogleFontFamily } from '$lib/library/api';
import { shortLangCode } from '$lib/library/languages';

/**
 * Which Google fonts have a language's letters, and a sample of the language to show them with
 * (2026-12-23). Google lists a font's letters by writing system, so a language goes by the one
 * it is written in, which the browser knows for every language.
 */

/** Google's names for the letters of a writing system; a font needs one of them. */
const LETTERS: Record<string, string[]> = {
  Jpan: ['japanese'],
  Kore: ['korean'],
  Hans: ['chinese-simplified', 'chinese-traditional', 'chinese-hongkong'],
  Hant: ['chinese-traditional', 'chinese-hongkong'],
  Armn: ['armenian'],
  Beng: ['bengali'],
  Cans: ['canadian-aboriginal'],
  Deva: ['devanagari'],
  Ethi: ['ethiopic'],
  Geor: ['georgian'],
  Gujr: ['gujarati'],
  Guru: ['gurmukhi'],
  Khmr: ['khmer'],
  Knda: ['kannada'],
  Laoo: ['lao'],
  Mlym: ['malayalam'],
  Mymr: ['myanmar'],
  Orya: ['oriya'],
  Sinh: ['sinhala'],
  Taml: ['tamil'],
  Telu: ['telugu'],
  Thai: ['thai'],
  Tibt: ['tibetan'],
  Yiii: ['yi']
};

/** Languages the plain Latin letters (Google's "latin": those up to ÿ, and œ) are enough for. */
const PLAIN_LATIN = new Set(
  'af br ca co da de en es eu fi fo fr fy ga gd gl id is it lb ms nb nl nn no oc pt rm sq sv sw'.split(
    ' '
  )
);

/** Languages the plain Cyrillic letters are enough for; the others' letters are "cyrillic-ext". */
const PLAIN_CYRILLIC = new Set(['be', 'bg', 'mk', 'ru', 'sr', 'uk']);

function lettersOf(language: string): string[] {
  const code = shortLangCode(language);
  if (code === 'vi') return ['vietnamese'];
  if (code === 'grc') return ['greek-ext'];
  let script = 'Latn';
  try {
    script = new Intl.Locale(code).maximize().script ?? script;
  } catch {
    // No such language to the browser: Latin letters.
  }
  if (script === 'Latn') return [PLAIN_LATIN.has(code) ? 'latin' : 'latin-ext'];
  if (script === 'Cyrl') return [PLAIN_CYRILLIC.has(code) ? 'cyrillic' : 'cyrillic-ext'];
  if (script === 'Grek') return ['greek'];
  return LETTERS[script] ?? [script.toLowerCase()];
}

/** The fonts with the language's letters, the most used first. */
export function fontsFor(
  language: string,
  families: readonly GoogleFontFamily[]
): GoogleFontFamily[] {
  const letters = lettersOf(language);
  const place = (f: GoogleFontFamily) => f.popularity ?? Infinity;
  return families
    .filter((f) => (f.subsets ?? ['japanese']).some((s) => letters.includes(s)))
    .sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
}

/** A few words in the language: its own name and a date, which browsers know in most. */
export function sampleOf(language: string): string {
  const code = shortLangCode(language);
  if (code === 'ja') return '吾輩は猫である。';
  if (code === 'en') return 'The quick brown fox jumps over the lazy dog.';
  try {
    const name = new Intl.DisplayNames([code], { type: 'language', fallback: 'none' }).of(code);
    if (!Intl.DateTimeFormat.supportedLocalesOf(code).length) return name ?? 'Aa Bb Cc Dd Ee';
    const date = new Intl.DateTimeFormat(code, { dateStyle: 'full', timeZone: 'UTC' });
    return `${name ? `${name}: ` : ''}${date.format(Date.UTC(2026, 9, 14))}`;
  } catch {
    return 'Aa Bb Cc Dd Ee';
  }
}
