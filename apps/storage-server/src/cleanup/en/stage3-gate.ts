/**
 * English books part C: stage 3's labeled pairs for an English library.
 *
 * english-library is filled by the import, so its books have no Calibre id when they are
 * labeled: a pair names its two files by their SHA-256 (as the English stage-2 labels do), and
 * is found in the library through the import's record of the file it added. The file sits
 * beside the English book labels: `<reference-sample>/english/pairs.json`.
 *
 * What a label expects (part B's relations):
 *   copy        the same book, the same text: one copy goes ("remove");
 *   collection  a collection against a book it holds, or two collections: both stay ("stay":
 *               no action, or review);
 *   edition     another edition of the same book: as its `expected` says.
 * A pair is "as labeled" when stage 3's class gives that outcome; a "stay" pair that stage 3
 * would remove is a wrong removal.
 */
import path from 'path';
import { readChecked } from '../measuring';

export type EnPairRelation = 'copy' | 'edition' | 'collection';
export type EnPairOutcome = 'remove' | 'review' | 'none';

export interface EnPairLabel {
  /** The labels' own names of the two books ("B005 B006"). */
  key: string;
  relation: EnPairRelation;
  /** 'remove' = one copy goes; 'stay' = both stay (no action or review). */
  expected: 'remove' | 'stay';
  aSha256: string;
  bSha256: string;
  half: 'build' | 'held' | 'across';
  note?: string;
}

/** The English pairs file beside the Japanese labels (`…/reference-sample/english/pairs.json`). */
export function englishPairsFile(japaneseLabelsFile: string | null): string | null {
  return japaneseLabelsFile
    ? path.join(path.dirname(japaneseLabelsFile), 'english', 'pairs.json')
    : null;
}

export function loadEnPairs(file: string): {
  pairs: EnPairLabel[] | null;
  error: string | null;
  missing?: boolean;
} {
  try {
    const raw = JSON.parse(readChecked(file)) as { pairs?: unknown };
    if (!Array.isArray(raw.pairs)) return { pairs: null, error: `${file} has no "pairs" list` };
    return { pairs: raw.pairs as EnPairLabel[], error: null };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return {
      pairs: null,
      missing: code === 'ENOENT',
      error:
        code === 'ENOENT' ? `Not found: ${file}` : `Can't read ${file}: ${(err as Error).message}`,
    };
  }
}

/** What stage 3 does with a pair of a class (as its gate compares classes: by outcome). */
export function outcomeOf(cls: string | null): EnPairOutcome {
  return cls === 'duplicate' || cls === 'superset'
    ? 'remove'
    : cls === 'review'
      ? 'review'
      : 'none';
}

/** Is this outcome what the label expects? */
export function asLabeled(label: Pick<EnPairLabel, 'expected'>, got: EnPairOutcome): boolean {
  return label.expected === 'remove' ? got === 'remove' : got !== 'remove';
}
