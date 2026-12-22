/**
 * A card's whole-library look that leaves nothing to write and nothing waiting stands in for its
 * spot check (More direct links 2026-12-21; the five other repair cards 2026-12-22): a look
 * that lists nothing draws no spot check, and On was refused without a passed one, so after a
 * rules change such a card's daily pass could only list.
 *
 * Not an empty look: a look still going, one made under earlier rules, one whose spot check was
 * drawn, one that listed a change, and one that found a change it could not list because the
 * book waits behind another open change (`held`; Series from RanobeDB also `noepub`, a book
 * waiting for an EPUB). Those waiting changes were decided by the rules and read by nobody, so
 * they are listed, and spot-checked, by a look after what they wait for is gone: an empty look
 * never approves them unread (the user's task, 2026-12-22).
 */
export interface LookProgress {
  phase: string;
  rules?: number | null;
  propose: { proposed: number; held?: number; noepub?: number };
}

export function isEmptyLook(p: LookProgress, rulesVersion: number, spotSize: number): boolean {
  return (
    p.phase === 'done' &&
    p.rules === rulesVersion &&
    spotSize === 0 &&
    p.propose.proposed === 0 &&
    (p.propose.held ?? 0) === 0 &&
    (p.propose.noepub ?? 0) === 0
  );
}
