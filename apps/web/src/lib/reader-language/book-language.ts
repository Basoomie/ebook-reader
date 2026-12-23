/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { normalizeLangCode, shortLangCode } from '$lib/library/languages';

/**
 * Which language a book is in (docs/design/reader-languages.md sections 3 and 14). The first
 * that answers wins: the user's mark; the tag, unless the text clearly contradicts it; the text alone; the
 * setting "Books with no known language". The Calibre library a book is in is never looked at
 * (the user, 2026-12-22), and nothing is guessed.
 */

export type LanguageSource = 'mark' | 'calibre' | 'file' | 'text' | 'setting';

export interface BookLanguage {
  /** Primary subtag, two letters when the language has them ('ja', 'en', 'grc'). */
  language: string;
  from: LanguageSource;
  /** The tag the text overruled, and whose it was. */
  overruled?: { language: string; from: 'calibre' | 'file' };
}

export interface LanguageFacts {
  /** The language the user marked the book with (language-mark.ts). */
  mark?: string | null;
  /** Calibre's languages of the book; [] when it has none, undefined when not known here. */
  calibre?: readonly string[];
  /** The EPUB's own tag; empty or undefined without one. */
  file?: string;
  /** What the text proves (text-language.ts). */
  text: 'ja' | 'en' | null;
  /** The setting "Books with no known language". */
  unknown: string;
}

/** ISO 639-2's codes that name no language: undetermined, uncoded, several, no text. */
const NO_LANGUAGE = new Set(['und', 'mis', 'mul', 'zxx']);

/** A tag's language ('en-GB', 'eng' → 'en'); null when it names none. */
export function tagLanguage(tag: string | null | undefined): string | null {
  const code = normalizeLangCode(tag ?? '');
  return code && !NO_LANGUAGE.has(code) ? shortLangCode(code) : null;
}

function firstLanguage(tags: readonly string[]): string | null {
  for (const tag of tags) {
    const language = tagLanguage(tag);
    if (language) return language;
  }
  return null;
}

export function decideLanguage(facts: LanguageFacts): BookLanguage {
  // Never overruled: the user said so.
  if (facts.mark) return { language: facts.mark, from: 'mark' };
  // The file's own tag speaks only for a book whose Calibre record isn't known.
  const from = facts.calibre ? 'calibre' : 'file';
  const tag = facts.calibre ? firstLanguage(facts.calibre) : tagLanguage(facts.file);

  if (tag && (!facts.text || facts.text === tag)) return { language: tag, from };
  if (facts.text) {
    return {
      language: facts.text,
      from: 'text',
      ...(tag ? { overruled: { language: tag, from } } : {})
    };
  }
  return { language: tagLanguage(facts.unknown) ?? 'ja', from: 'setting' };
}

/** The page's `lang`: the file's own tag while it says that language (en-GB), else the language. */
export function pageLang(language: string, fileTag: string | undefined): string {
  return fileTag && tagLanguage(fileTag) === language ? fileTag : language;
}
