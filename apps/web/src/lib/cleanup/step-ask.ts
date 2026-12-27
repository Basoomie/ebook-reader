/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The question before an action of a step's panel (the cleanup pages' redesign, 2026-12-27:
 * in the approved prototype every acting button asks first). Switching to On keeps each step's
 * own question with its numbers; these are the plain ones: a switch to Off or Preview, "Run it
 * again", a tool.
 */
import { confirmDestructive } from '$lib/confirm/confirm';
import { MODE_WORD, STEP, STEP_AGAIN, STEP_SWITCH } from './run-steps';

/** "Switch to Preview?" with the step's own sentence for that choice. */
export function askSwitch(
  step: string,
  mode: 'off' | 'analyse' | 'on',
  what?: string
): Promise<boolean> {
  const word = MODE_WORD[mode] ?? mode;
  const text = what ?? STEP_SWITCH[step]?.[mode === 'off' ? 0 : mode === 'analyse' ? 1 : 2] ?? '';
  return confirmDestructive({
    title: `Switch to ${word}?`,
    message: [`${STEP[step]?.n ?? step}: ${text}`],
    confirmLabel: `Switch to ${word}`,
    irreversible: false,
    danger: false
  });
}

/** A tool's question: its title, what it does, and a button that repeats the title. */
export function askTool(title: string, what: string, confirmLabel = title): Promise<boolean> {
  return confirmDestructive({
    title: `${title.replace(/[.…]+$/, '')}?`,
    message: [what],
    confirmLabel,
    irreversible: false,
    danger: false
  });
}

/** "Run again over every book?" with what it costs for this step. */
export function askAgain(step: string, what?: string): Promise<boolean> {
  const [title, cost] = STEP_AGAIN[step] ?? ['Run again over every book', ''];
  return askTool(title, what ?? cost);
}
