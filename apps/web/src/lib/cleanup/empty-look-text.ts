/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The repair cards' line for a whole-library look that listed nothing to write but found changes
 * waiting behind another open change (or, Series from RanobeDB, for an EPUB): such a look does
 * not stand in for the spot check, so On stays off until a look lists them (2026-12-22).
 */
export function waitingLookLine(p: {
  phase: string;
  propose: { proposed: number; held?: number; noepub?: number };
}): string {
  if (p.phase !== 'done' || p.propose.proposed > 0) return '';
  const waiting = (p.propose.held ?? 0) + (p.propose.noepub ?? 0);
  if (waiting === 0) return '';
  return 'On needs a look that lists the changes that wait: run “Run again over every book” once what they wait for is written, then do your check of it.';
}
