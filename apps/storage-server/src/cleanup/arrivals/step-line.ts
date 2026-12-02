/**
 * The new arrivals run's line on its card (RunProgress.waiting), set only through these helpers
 * (a test reads the arrivals' code for any other write: run-stall-alert.md):
 *
 * - `showStep`: work going on, with its count on the bar (counts[phase], total > 0). A step
 *   with no count can't show that it stopped (run 34, 2026-12-01: an hour in a step whose count
 *   never moved, with nothing to say so).
 * - `waitFor`: a wait the run records with its reason (another library's job, a batch, a stage
 *   set Off, …). The stall alert leaves a recorded wait alone; anything else that doesn't move
 *   for the set minutes has stalled.
 */
import type { WaitReason } from '../../progress/types';

/** What these helpers need of RunProgress (run.ts). */
export interface StepLineProgress {
  phase: string;
  counts: Partial<Record<string, { done: number; total: number }>>;
  waiting: string | null;
  wait?: { reason: WaitReason; since: number } | null;
}

/** Tests: called for a step shown without a count (total 0). */
let stepWithoutCount: ((phase: string, text: string) => void) | null = null;

export function onStepWithoutCount(fn: ((phase: string, text: string) => void) | null): void {
  stepWithoutCount = fn;
}

/** Work going on: its line. The bar's count for the phase must be set first (total > 0). */
export function showStep(p: StepLineProgress, text: string): void {
  p.waiting = text;
  p.wait = null;
  if (!((p.counts[p.phase]?.total ?? 0) > 0)) stepWithoutCount?.(p.phase, text);
}

/** A wait the run records, with its reason (kept since it began while the reason is the same). */
export function waitFor(p: StepLineProgress, reason: WaitReason, text: string): void {
  p.waiting = text;
  if (p.wait?.reason !== reason) p.wait = { reason, since: Date.now() };
}

export interface SavedStep {
  waiting: string | null;
  wait: StepLineProgress['wait'];
}

/** The line and its wait as they are (put back after a passing wait: restoreStep). */
export function saveStep(p: StepLineProgress): SavedStep {
  return { waiting: p.waiting, wait: p.wait ?? null };
}

export function restoreStep(p: StepLineProgress, s: SavedStep): void {
  p.waiting = s.waiting;
  p.wait = s.wait;
}

/** Neither (a new phase begins). */
export function clearStep(p: StepLineProgress): void {
  p.waiting = null;
  p.wait = null;
}
