import { describe, expect, it } from 'vitest';
import { askAll } from '../src/cards/ask-all';
import type { EngineDeps } from '../src/summaries/engine';
import { SUPPORT_SPEC } from '../src/cards/specs';

/** A runner whose every question ends in `state`, as after a provider's last failed try. */
const deps = (state: string): EngineDeps =>
  ({
    runId: 'r',
    runner: {
      putItems: () => {},
      enqueue: () => {},
      answerOf: () => ({
        state,
        model: 'gpt-6-luna',
        answer: state === 'answered' ? { ok: 1 } : null,
      }),
    },
    pump: { isStopped: false, tick: async () => {} },
  }) as unknown as EngineDeps;

describe('one step asked side by side', () => {
  it('a question the provider never answered stops the step instead of being skipped', async () => {
    const got: unknown[] = [];
    const run = (state: string) =>
      askAll(
        deps(state),
        SUPPORT_SPEC,
        'luna',
        [{ key: 'k', evidence: {} as never }],
        [],
        's',
        () => {},
        (a) => got.push(a),
      );
    await expect(run('failed')).rejects.toThrow('the question failed');
    await run('answered');
    await run('invalid');
    expect(got).toEqual([{ ok: 1 }]);
  });
});
