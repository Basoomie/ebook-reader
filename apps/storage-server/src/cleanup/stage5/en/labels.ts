/**
 * English books part F (english-library-plan.md part F, answer Q9 (a)): stage 5's vocabulary in
 * its English labels, for English books. The terms are vocab.ts's (the same ids underneath, the
 * same five formats, Q8 (a)); only the label Calibre gets differs. Japanese books keep the
 * Japanese labels: nothing here is used for them.
 */
import type { Format } from '../../stage4/rules-v3';
import { BY_ID, FORMAT_TAGS, type Kind } from '../vocab';

/**
 * The measured tags of "Tags you can pick" (../decide.ts LIST_TAGS_MEASURED; a list tag's id is its
 * label) with the English label an English book gets. A list tag without a line here is never
 * asked about or written for an English book.
 */
export const EN_LIST_LABELS: ReadonlyMap<string, string> = new Map([
  ['ヤンデレ', 'Yandere'],
  ['ツンデレ', 'Tsundere'],
  ['逆ハーレム', 'Reverse harem'],
]);

/** Those English labels, lower-cased (the planner's hold: they are not the paused story tags). */
export const EN_LIST_LABELS_LOWER: ReadonlySet<string> = new Set(
  [...EN_LIST_LABELS.values()].map((l) => l.toLowerCase()),
);

/** The English label Calibre gets for a term (null for an id not in the vocabulary). */
export function enLabel(id: string): string | null {
  return BY_ID.get(id)?.en ?? EN_LIST_LABELS.get(id) ?? null;
}

/** The English label of a format tag. */
export function enFormatLabel(f: Format): string | null {
  return FORMAT_TAGS[f]?.en ?? null;
}

/** tagChange's label list for an English book: every term and format in English. */
export const EN_LABEL_LIST = { label: enLabel, format: enFormatLabel } as const;

/** Every English label, lower-cased, with its kind (the planner's hold, the gate's reading). */
export const EN_LABEL_KINDS: ReadonlyMap<string, Kind> = new Map(
  [...BY_ID.values()].map((t) => [t.en.toLowerCase(), t.kind] as const),
);

/** The term id of an English label (case-insensitive), or null. */
export const EN_LABEL_IDS: ReadonlyMap<string, string> = new Map(
  [...BY_ID.values()].map((t) => [t.en.toLowerCase(), t.id] as const),
);

/** The English format labels, lower-cased. */
export const EN_FORMAT_LABELS: ReadonlySet<string> = new Set(
  Object.values(FORMAT_TAGS).map((t) => t.en.toLowerCase()),
);

/**
 * Move books by language (move-by-language.md, Q5 (a)): the English label of a term whose
 * Japanese label this is (a book moved from a Japanese library carries the labels the Japanese
 * stage 5 wrote), or null when it is no Japanese label or its English label is the same.
 */
export const JA_LABEL_TO_EN: ReadonlyMap<string, string> = new Map(
  [...BY_ID.values()]
    .filter((t) => t.ja !== t.en)
    .map((t) => [t.ja.normalize('NFKC').toLowerCase(), t.en] as const),
);

export function enLabelOfJa(tag: string): string | null {
  return JA_LABEL_TO_EN.get(tag.normalize('NFKC').toLowerCase()) ?? null;
}
