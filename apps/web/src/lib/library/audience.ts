/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Whom a book is for (2026-12-28; design: the approved prototype, .claude/rules/
 * library-features.md): the Library's Audience filter and the 対象 row of the book page. The
 * server works the answer out (its audience/rules.ts) and yours wins over it; BL and TL are the
 * book's genre, listed here because they are the finer split of 女性向け. Pure code.
 */

import { foldForSearch } from './query/fold';
import { TAG_TERMS, termOfLabel, type TagTerm } from './tag-terms';

/** 1 male readers, 2 female readers, 3 both, 4 not known. */
export type AudienceValue = 1 | 2 | 3 | 4;

/** The words of an `audience:` term. */
export const AUDIENCE_WORDS = ['male', 'female', 'bl', 'tl', 'unknown'] as const;
export type AudienceWord = (typeof AUDIENCE_WORDS)[number];

/** A row of the Filters panel's Audience section, in its order. */
export interface AudienceTerm {
  id: `audience-${AudienceWord}`;
  kind: 'audience';
  word: AudienceWord;
  ja: string;
  en: string;
}

export const AUDIENCE_TERMS: readonly AudienceTerm[] = [
  { id: 'audience-male', kind: 'audience', word: 'male', ja: '男性向け', en: 'For male readers' },
  {
    id: 'audience-female',
    kind: 'audience',
    word: 'female',
    ja: '女性向け',
    en: 'For female readers'
  },
  { id: 'audience-bl', kind: 'audience', word: 'bl', ja: 'BL', en: 'Boys’ love' },
  { id: 'audience-tl', kind: 'audience', word: 'tl', ja: 'TL', en: 'Teens’ love' },
  { id: 'audience-unknown', kind: 'audience', word: 'unknown', ja: '不明', en: 'Not known' }
];

const BY_NAME: ReadonlyMap<string, AudienceWord> = new Map(
  AUDIENCE_TERMS.flatMap((t): [string, AudienceWord][] => [
    [t.word, t.word],
    [foldForSearch(t.ja), t.word]
  ])
);

/** The word a typed value means (`female`, 女性向け, ＢＬ), or undefined. */
export function audienceWord(typed: string): AudienceWord | undefined {
  return BY_NAME.get(foldForSearch(typed));
}

const genre = (ja: string) => TAG_TERMS.find((t) => t.ja === ja) as TagTerm;
/** BL and TL as stage 5's genres. */
export const AUDIENCE_GENRES: Readonly<Partial<Record<AudienceWord, TagTerm>>> = {
  bl: genre('ボーイズラブ'),
  tl: genre('ティーンズラブ')
};

/** Whether an answer is one of the words male, female, unknown. */
export function answerIs(value: number | null | undefined, word: AudienceWord): boolean {
  switch (word) {
    case 'male':
      return value === 1 || value === 3;
    case 'female':
      return value === 2 || value === 3;
    case 'unknown':
      return value === 4;
    default:
      return false;
  }
}

/** The names on the book page and in its Change window. */
export const AUDIENCE_NAMES: Readonly<Record<AudienceValue, string>> = {
  1: '男性向け',
  2: '女性向け',
  3: '男女向け',
  4: '不明'
};
export const AUDIENCE_NAMES_EN: Readonly<Record<AudienceValue, string>> = {
  1: 'For male readers',
  2: 'For female readers',
  3: 'For both',
  4: 'Not known'
};

/** The book page's row: "女性向け · BL". */
export function audienceText(value: AudienceValue, tags: readonly string[], en = false): string {
  const love = AUDIENCE_TERMS.filter((t) => {
    const g = AUDIENCE_GENRES[t.word];
    return g && tags.some((t) => termOfLabel(t)?.term === g);
  }).map((t) => t.ja);
  return [(en ? AUDIENCE_NAMES_EN : AUDIENCE_NAMES)[value], ...love].join(' · ');
}

/** GET /audience/:bookId (the server's audience/service.ts). */
export interface BookAudience {
  value: AudienceValue;
  auto: AudienceValue;
  /** You set it. */
  mine: boolean;
  /** Every volume "the whole series" covers, this book among them. */
  volumes: { value: AudienceValue; mine: boolean }[];
}

/** Whether saving would change a book (null: back to the automatic answer). */
export function changesAudience(
  now: BookAudience,
  value: AudienceValue | null,
  series: boolean
): boolean {
  const books = series ? now.volumes : [now];
  return value === null ? books.some((b) => b.mine) : books.some((b) => b.value !== value);
}
