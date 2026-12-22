/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { wordText, wordsInText } from '$lib/functions/get-word-count';

/**
 * What a book's own text proves about its language (reading in several languages,
 * docs/design/reader-languages.md sections 3 and 11). It never guesses: anything it can't
 * prove is `null`, and the book's tag stands. It knows nothing of the tag or the library.
 */

/** Fewer letters than this prove nothing. */
export const MIN_LETTERS = 5000;
/** At least this share of the letters is Japanese (kana and kanji) in a Japanese book. */
export const JAPANESE_SHARE = 0.5;
/** At least this share of those is kana: Chinese has none, bar a stray の. */
export const MIN_KANA_SHARE = 0.1;
/** Less than this share of the letters is Japanese in an English book. */
export const ENGLISH_MAX_JAPANESE = 0.005;
/** At least this share of an English book's Latin words are among English's commonest. */
export const ENGLISH_COMMON_SHARE = 0.2;

/** English's commonest words (the same list as the server's cleanup/move/language.ts). */
const COMMON_ENGLISH = new Set(
  (
    'the be to of and a in that have i it for not on with he as you do at this but his by from ' +
    'they we say her she or an will my one all would there their what so up out if about who ' +
    'get which go me when make can like time no just him know take people into year your good ' +
    'some could them see other than then now look only come its over think also back after use ' +
    'two how our work first well way even new want because any these give day most us is was ' +
    'are were been has had did said'
  ).split(' ')
);

export interface TextLetters {
  kana: number;
  kanji: number;
  /** Every other letter, whatever its script. */
  other: number;
  /** Words made only of Latin letters. */
  latinWords: number;
  /** Of those, the ones among English's commonest. */
  commonWords: number;
}

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const KANJI = /\p{Script=Han}/gu;
const LETTER = /\p{L}/gu;
const LATIN_WORD = /^[\p{Script=Latin}\p{M}'’ʼ\-‐‑]+$/u;

const count = (text: string, re: RegExp) => {
  let n = 0;
  re.lastIndex = 0;
  while (re.exec(text)) n += 1;
  return n;
};

export function countLetters(text: string): TextLetters {
  const kana = count(text, KANA);
  const kanji = count(text, KANJI);
  let latinWords = 0;
  let commonWords = 0;

  for (const word of wordsInText(text)) {
    if (LATIN_WORD.test(word)) {
      latinWords += 1;
      if (COMMON_ENGLISH.has(word.toLowerCase())) commonWords += 1;
    }
  }

  return {
    kana,
    kanji,
    other: Math.max(0, count(text, LETTER) - kana - kanji),
    latinWords,
    commonWords
  };
}

/** The language these letters prove, or null. */
export function provenLanguage(c: TextLetters): 'ja' | 'en' | null {
  const japanese = c.kana + c.kanji;
  const letters = japanese + c.other;

  if (letters < MIN_LETTERS) return null;
  if (japanese / letters >= JAPANESE_SHARE && c.kana / japanese >= MIN_KANA_SHARE) return 'ja';
  if (
    japanese / letters < ENGLISH_MAX_JAPANESE &&
    c.latinWords > 0 &&
    c.commonWords / c.latinWords >= ENGLISH_COMMON_SHARE
  ) {
    return 'en';
  }
  return null;
}

/** The language the text of an imported book (`generateEpubHtml`'s element) proves, or null. */
export function textLanguage(root: Node): 'ja' | 'en' | null {
  return provenLanguage(countLetters(wordText(root)));
}
