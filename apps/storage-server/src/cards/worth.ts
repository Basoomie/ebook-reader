/**
 * What becomes of each card after the worth check: it stays, it is written again because its idea
 * is worth knowing but the card has a fault that can be mended, or it is left out. A card that was
 * worth keeping is never lost to a failed mending.
 */
import type { Rewrite } from './engine';
import { sizeFaults } from './follow-up';
import type { RefusedCard } from './pipeline';
import type { WorthVerdict } from './specs';
import type { Card, LeftOut } from './types';

export interface Mend extends RefusedCard {
  /** Worth keeping as it is: it stays when the mending fails. */
  worthy: boolean;
  /** How many separate ideas it asks. */
  ideas: number;
}
export interface WorthPlan {
  stay: Card[];
  mend: Mend[];
  out: LeftOut[];
  noVerdict: number;
  /** Cards that teach what another card teaches. */
  repeats: Set<string>;
  /** Cards whose context was beside their point: it is taken off. */
  cleared: number;
}

export function planWorth(
  cards: Card[],
  verdicts: Map<string, WorthVerdict>,
  /** Cards that stay already: a repeat of one of them goes. */
  standing: Card[] = [],
): WorthPlan {
  const stands = new Map(standing.map((c) => [c.id, c]));
  const plan: WorthPlan = {
    stay: [],
    mend: [],
    out: [],
    noVerdict: 0,
    repeats: new Set(),
    cleared: 0,
  };
  const { repeats } = plan;
  for (const card of cards) {
    const v = verdicts.get(card.id);
    const left = (why: string): LeftOut => ({
      step: 'worth',
      why,
      text: card.front,
      back: card.back,
      cites: card.cites,
      chapter: card.chapter,
    });
    if (!v) {
      plan.noVerdict++;
      plan.out.push(left('the worth check gave no verdict'));
      continue;
    }
    // A repeat gives way only to a card that itself stays.
    const twin = v.same_as !== card.id && !repeats.has(v.same_as) ? v.same_as : '';
    if (twin && (stands.has(twin) || verdicts.get(twin)?.keep)) {
      repeats.add(card.id);
      const other = stands.get(twin) ?? cards.find((c) => c.id === twin);
      plan.out.push(left(`another card teaches this idea${other ? `: ${other.front}` : ''}`));
      continue;
    }
    const beside = v.context === 'beside' && !!card.context;
    if (beside) plan.cleared++;
    const c = beside ? { ...card, context: '' } : card;
    const off = [
      v.names
        ? `a source or a name nobody needs (${v.names}): ask the thing itself, the name goes to the references`
        : '',
      v.vague ? `vague words (${v.vague}): say what is meant, or leave them out` : '',
      v.missing ? `missing, to be added when the facts give it: ${v.missing}` : '',
      ...sizeFaults(c),
      v.ideas.length > 1
        ? `it asks ${v.ideas.length} separate ideas (${v.ideas.join('; ')}): one card for each`
        : '',
      v.keep ? '' : [v.gaps, v.stranger && `who is ${v.stranger}?`].filter(Boolean).join('; '),
      // One case's story with a general lesson: the lesson is the card, the case its example.
      !v.keep && v.about === 'episode' && v.learns && !v.obvious && !v.gaps && !v.stranger
        ? `it asks what happened in one case: ask what the case shows in general (${v.learns}), in the book's own words for it and only as far as the facts say it, and keep the case as the example`
        : '',
    ].filter(Boolean);
    const why = `not worth a card: ${v.reason || v.gaps || 'no reason given'}`;
    const mendable = v.keep || (!!v.learns && !v.obvious && v.about !== 'setup');
    if (v.keep && !off.length) plan.stay.push(c);
    else if (mendable && off.length)
      plan.mend.push({
        card: c,
        left: left(why),
        off: off.join('; '),
        worthy: v.keep,
        ideas: Math.max(1, v.ideas.length),
      });
    else plan.out.push(left(why));
  }
  return plan;
}

/** The cards about to be dropped as repeats, each beside the card said to teach the same. */
export function repeatPairs(
  plan: WorthPlan,
  cards: Card[],
  verdicts: Map<string, WorthVerdict>,
  standing: Card[],
): { id: string; card: Card; other: Card }[] {
  const all = new Map([...standing, ...cards].map((c) => [c.id, c]));
  return [...plan.repeats].map((id) => ({
    id,
    card: all.get(id)!,
    other: all.get(verdicts.get(id)!.same_as)!,
  }));
}

/** The cards written in place of a card, and in place of those. */
function writtenFor(id: string, rewrites: Rewrite[]): Set<string> {
  const out = new Set<string>();
  const open = [id];
  for (let x = open.pop(); x !== undefined; x = open.pop())
    for (const r of rewrites)
      if (r.id === x)
        for (const { id: next } of r.became)
          if (next && !out.has(next)) {
            out.add(next);
            open.push(next);
          }
  return out;
}

/**
 * The mended cards in place of the old ones: `good` = the new cards that passed every check,
 * `repeats` = the new cards that turned out to say what another card says.
 */
export function settleMended(
  mend: Mend[],
  rewrites: Rewrite[],
  good: Card[],
  repeats: Set<string>,
): { cards: Card[]; out: LeftOut[]; mended: number } {
  const cards: Card[] = [];
  const out: LeftOut[] = [];
  let mended = 0;
  for (const m of mend) {
    const ids = writtenFor(m.card.id, rewrites);
    const now = good.filter((c) => ids.has(c.id));
    const known = [...ids].filter((id) => repeats.has(id)).length;
    // Split in two and one of them refused: the old card still holds both ideas.
    if (now.length && now.length + known >= (m.worthy ? m.ideas : 1)) {
      mended++;
      cards.push(...now);
    } else if (m.worthy) cards.push(m.card);
    else out.push(m.left);
  }
  return { cards, out, mended };
}
