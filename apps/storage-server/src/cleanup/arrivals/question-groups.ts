/**
 * The groups of the "which copy?" questions: what the new copy is better at against what yours is,
 * so they can be filtered and answered together (the user, 2026-12-30).
 */
import type { BestCopy } from '../stage3-rules';

export const MEASURE_WORDS: Record<string, string> = {
  text: 'more text',
  images: 'better pictures',
  ruby: 'furigana',
  toc: 'a table of contents',
  cover: 'a bigger cover',
};

export const OTHER_GROUP = { id: 'other', label: 'Other questions' };

/**
 * A question's group. Only the questions this run's comparisons made say which side is the new
 * copy (`newIsA`: stage 3's index puts the new file's negative key first); the rest are "other".
 */
export function questionGroup(kind: string, detailJson: string | null) {
  if (kind !== 'better_copy') return OTHER_GROUP;
  const detail = JSON.parse(detailJson ?? '{}') as {
    newIsA?: boolean;
    pair?: { best?: BestCopy };
  };
  const measures = detail.pair?.best?.measures;
  if (!detail.newIsA || !measures) return OTHER_GROUP;
  const of = (winner: string) =>
    measures
      .filter((m) => m.winner === winner && MEASURE_WORDS[m.name])
      .map((m) => MEASURE_WORDS[m.name])
      .join(', ');
  const parts = [
    of('a') && `New: ${of('a')}`,
    of('b') && `Yours: ${of('b')}`,
    measures.some((m) => m.winner === 'tradeoff' && m.name === 'images') &&
      'Some pictures better in each',
  ].filter(Boolean);
  if (!parts.length) return OTHER_GROUP;
  const label = parts.join(' · ');
  return { id: label, label };
}

/** The groups with their counts, most first, "other" last. */
export function countGroups(groups: { id: string; label: string }[]) {
  const n = new Map<string, { id: string; label: string; n: number }>();
  for (const g of groups) {
    const have = n.get(g.id);
    if (have) have.n++;
    else n.set(g.id, { ...g, n: 1 });
  }
  return [...n.values()].sort(
    (a, b) => Number(a.id === 'other') - Number(b.id === 'other') || b.n - a.n,
  );
}
