/**
 * Seeing a wait happen without depending on the PC's speed (the user, 2026-12-14: a test fails
 * only for a bug, never because the PC is busy).
 *
 * `watchWaits` records the delay of every timer the code under test sets.
 * - The waits it is told to `skip` fire at once (the test needn't spend the time) and, with
 *   `clockMoves`, move `Date.now()` on by that much: the code measures a long wait while the PC
 *   does none. So "a wait happened", "it was this long" and "a wait isn't counted as work" become
 *   exact checks.
 * - The waits it is told to `hold` (a time limit, say) don't run until the test calls
 *   `fireHeld()`: "the limit ran out" happens exactly when the test says.
 */
import { vi } from 'vitest';

export interface WatchedWaits {
  /** Every timer delay set while watching, in order. */
  delays: number[];
  /** The skipped waits that fired. */
  fired: number;
  /** How far the clock has moved on (clockMoves only). */
  moved: number;
  /** Held waits not yet fired or cleared. */
  held: () => number;
  /** Fires every held wait now. */
  fireHeld: () => void;
  stop: () => void;
}

export function watchWaits(opts: {
  /** Which delays fire at once. */
  skip?: (ms: number) => boolean;
  /** Which delays wait for `fireHeld()`. */
  hold?: (ms: number) => boolean;
  /** How far `Date.now()` moves on when a skipped wait of `ms` fires (default: not at all). */
  clockMoves?: (ms: number) => number;
  /** Hold `Date.now()` still apart from those moves. */
  frozen?: boolean;
}): WatchedWaits {
  const realNow = Date.now.bind(Date);
  const realTimeout = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const start = realNow();
  const held = new Map<unknown, () => void>();
  const w: WatchedWaits = {
    delays: [],
    fired: 0,
    moved: 0,
    held: () => held.size,
    fireHeld: () => {
      const due = [...held.values()];
      held.clear();
      for (const fn of due) fn();
    },
    stop: () => undefined,
  };
  const clock = vi
    .spyOn(Date, 'now')
    .mockImplementation(() => (opts.frozen ? start : realNow()) + w.moved);
  const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
    fn: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    const delay = ms ?? 0;
    w.delays.push(delay);
    if (opts.hold?.(delay)) {
      const handle = realTimeout(() => undefined, 0);
      held.set(handle, () => fn(...args));
      return handle;
    }
    if (!opts.skip?.(delay)) return realTimeout(fn, ms, ...args);
    return realTimeout(() => {
      w.fired += 1;
      w.moved += opts.clockMoves?.(delay) ?? 0;
      fn(...args);
    }, 0);
  }) as typeof setTimeout);
  const clears = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
    handle?: Parameters<typeof clearTimeout>[0],
  ) => {
    held.delete(handle);
    realClear(handle);
  }) as typeof clearTimeout);
  w.stop = () => {
    clears.mockRestore();
    timers.mockRestore();
    clock.mockRestore();
  };
  return w;
}
