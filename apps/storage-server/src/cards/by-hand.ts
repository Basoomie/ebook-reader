/**
 * A rehearsal without a paid model (docs/design/anki-cards.md "The rehearsal on an unseen
 * chapter"): each question the pipeline asks becomes a file, and the answer is read from the file
 * beside it, written by whoever stands in for the model. Every other step is the app's own.
 *
 *   <schema>.<model>.<hash>.txt        the instruction, the answer's shape, the material
 *   <schema>.<model>.<hash>.out.json   the answer; one that isn't JSON is set aside (.bad) and waited for again
 *
 * Only for a test copy of its own: its stored answers are not the model's.
 */
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';
import type { CallInput, CallResult, ProviderClient } from '../ai/providers';

const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const noBatches = async (): Promise<never> => {
  throw new Error('no batches by hand');
};

export function questionFile(folder: string, input: CallInput): string {
  const hash = createHash('sha1')
    .update(JSON.stringify([input.model, input.system, input.user]))
    .digest('hex')
    .slice(0, 8);
  return path.join(folder, `${input.schema?.name ?? 'text'}.${input.model}.${hash}`);
}

/** The answer in the file, or null while there is none that can be read. */
function answerIn(file: string): { text: string; json: unknown } | null {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  try {
    return { text, json: JSON.parse(text) };
  } catch {
    renameSync(file, `${file}.bad`);
    return null;
  }
}

export function byHand(
  folder: string,
  models: string[],
  o: { everyMs?: number } = {},
): (provider: ProviderClient['provider']) => ProviderClient {
  mkdirSync(folder, { recursive: true });
  return (provider) => ({
    provider,
    listModels: async () => models,
    call: async (input): Promise<CallResult> => {
      const base = questionFile(folder, input);
      const answer = `${base}.out.json`;
      if (!existsSync(`${base}.txt`))
        writeFileSync(
          `${base}.txt`,
          `${input.system}\n\nAnswer with JSON only, in this shape:\n${JSON.stringify(input.schema?.schema ?? {})}\n\n=====\n\n${input.user}\n`,
        );
      for (;;) {
        const got = answerIn(answer);
        if (got) return { kind: 'answered', ...got, usage: NO_USAGE };
        await new Promise((r) => setTimeout(r, o.everyMs ?? 1000));
      }
    },
    submitBatch: noBatches,
    batchStatus: noBatches,
    batchResults: noBatches,
    cancelBatch: async () => {},
  });
}
