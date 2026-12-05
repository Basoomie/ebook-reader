/**
 * English books part C: what stage 3 (same text) takes from a library's language.
 *
 * Japanese is today's code and constants, only named here (the same functions, the same
 * values): its keys, facts and results are as before. A word library (English) is compared by
 * its words (en/shingles.ts, read by the reader processes started with the words bundle), so
 * every length in text units is in words there, and its edition kinds are read with the English
 * words (en/kinds.ts). The pair rules, the limits (same text both ways, one copy holds the
 * other, the review floor, the extra text inside the chapters) and the best-copy order are
 * stage 3's own for every language.
 */
import { editionKindEn } from './en/kinds';
import { editionKind, type KindResult } from './stage3-kinds';
import type { DuplicateSettings } from './stage3-rules';

export interface Stage3Lang {
  code: string;
  /** What one unit of the compared text is (the page's words for a length). */
  unit: 'characters' | 'words';
  /** Extra text: runs shorter than this are typesetting noise (units). */
  minRun: number;
  /** Matched units needed on both sides of a run for it to count as inside the chapters. */
  minContext: number;
  /** An omnibus by its text holds at least two books of this length (units). */
  minOmnibusUnits: number;
  /** Fewer units than this with pictures: an image-only book. */
  imageOnlyMax(d: DuplicateSettings): number;
  /** A file's edition kind from its titles. */
  kind(titles: (string | null | undefined)[]): KindResult;
  /** Added to stage 3's rules key ('' for Japanese: the key as it was). */
  rulesKey: string;
  /**
   * How the gate's labels name a book: by its Calibre id (the Japanese labels, made in the
   * library), or by its file's SHA-256 (the English ones, made before the import: en/stage3-gate).
   */
  labels: 'calibre-id' | 'sha256';
  /**
   * The duplicate settings the pair rules use in this library (Japanese: the settings as they
   * are, the same object; English: "same text" both ways from `bothWaysWords`).
   */
  pairSettings(d: DuplicateSettings): DuplicateSettings;
  /** classifyPair's language options (none for Japanese). */
  pairOptions: { holderWithoutOwnText?: boolean };
  /**
   * The name of the source file the import added a book from counts among its titles for its
   * edition kind (English: a preview known only by its source name, "sample file …"; never for
   * Japanese: TMW's katakana names made full books bonus stories, 2026-11-29).
   */
  sourceNameKind: boolean;
}

export const JA_STAGE3: Stage3Lang = {
  code: 'ja',
  unit: 'characters',
  minRun: 100,
  minContext: 500,
  minOmnibusUnits: 10_000,
  imageOnlyMax: (d) => d.imageOnlyMaxChars,
  kind: editionKind,
  rulesKey: '',
  labels: 'calibre-id',
  pairSettings: (d) => d,
  pairOptions: {},
  sourceNameKind: false,
};

/**
 * The English rules' version (in the rules key of English libraries only):
 *   1 (2026-12-04): 8-word shingles, the English kind words.
 *   2 (2026-12-04, the user's answers at stop 1): same text both ways from `bothWaysWords`
 *     (0.95); a copy with no text of its own is held by the other (no spread review); the
 *     import's source name counts for the edition kind.
 */
export const STAGE3_RULES_VERSION_EN = 2;

/**
 * English: the same limits in words. A run of 100 characters is about 20 English words and 500
 * about 100 (4.7 letters a word in part B's sample); 10,000 characters of a real book about
 * 2,000 words.
 */
export const EN_STAGE3: Stage3Lang = {
  code: 'en',
  unit: 'words',
  minRun: 20,
  minContext: 100,
  minOmnibusUnits: 2_000,
  imageOnlyMax: (d) => d.imageOnlyMaxWords,
  kind: editionKindEn,
  rulesKey: `en${STAGE3_RULES_VERSION_EN}`,
  labels: 'sha256',
  pairSettings: (d) => ({ ...d, bothWays: d.bothWaysWords }),
  pairOptions: { holderWithoutOwnText: true },
  sourceNameKind: true,
};

/** The stage-3 language rules of a rule set's code (Japanese for any other code, as before). */
export function stage3LangOf(code: string | null | undefined): Stage3Lang {
  return code === 'en' ? EN_STAGE3 : JA_STAGE3;
}
