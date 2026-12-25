/** One step's questions, asked side by side through the shared AI layer. */
import type { AiStageSpec } from '../ai/types';
import { ask, type EngineDeps } from '../summaries/engine';
import type { ModelRole } from '../summaries/specs';

export type Progress = (step: string, done: number, total: number) => void;
export type Refusals = { stage: string; model: string }[];

/** Asks every part side by side; `each` gets an answered part, a refusal is recorded. */
export async function askAll<E>(
  d: EngineDeps,
  spec: AiStageSpec<E, ModelRole>,
  role: ModelRole,
  parts: { key: string; evidence: E }[],
  refusals: Refusals,
  step: string,
  progress: Progress,
  each: (answer: Record<string, unknown>) => void,
): Promise<void> {
  let done = 0;
  if (parts.length) progress(step, 0, parts.length);
  await Promise.all(
    parts.map(async (p) => {
      const a = await ask(d, spec, role, p.key, p.evidence);
      progress(step, ++done, parts.length);
      if (a.state === 'blocked') refusals.push({ stage: spec.stage, model: a.model });
      else if (a.state === 'answered' && a.answer) each(a.answer);
    }),
  );
}
