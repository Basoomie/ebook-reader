/**
 * Waiting in tests without depending on how busy the PC is.
 *
 * A test must fail only when there is a bug, never because the PC is busy (the user, 2026-12-14).
 * So a test never sleeps a fixed time and never gives a step a short deadline: it waits for the
 * thing itself. `until` gives up only when what it waits for clearly never comes: the program it
 * watches has exited, or nothing happened for HANG_MS, far past what any step takes on a loaded PC
 * (the slowest measured, 20 storage servers starting at once with every core busy: 39.7 s; a
 * heavy test once took over 5 minutes on a busy PC with no bug, 2026-12-21, so both are near an hour).
 */
import fs from 'fs';

/** How long a wait lasts before it is a hang, not a slow PC. Below the tests' own limit. */
export const HANG_MS = 55 * 60_000;
/** The tests' own limit (vitest testTimeout / hookTimeout): only ever reached by a hang. */
export const TEST_HANG_MS = 3_600_000;

export interface UntilOptions {
  /** Fail at once, with this reason, when it returns a string (e.g. the program exited). */
  gone?: () => string | null | undefined;
  /** Milliseconds between looks (default 20). */
  every?: number;
}

/**
 * Resolves with the first truthy value of `look`. Throws when `opts.gone` reports a reason, or
 * after HANG_MS ("<what> never happened"). `what` says what was awaited, for that message.
 */
export async function until<T>(
  what: string,
  look: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  opts: UntilOptions = {},
): Promise<T> {
  const giveUpAt = Date.now() + HANG_MS;
  for (;;) {
    const value = await look();
    if (value) return value;
    const reason = opts.gone?.();
    if (reason) throw new Error(`${what}: ${reason}`);
    // eslint-disable-next-line no-restricted-syntax -- gives up only after HANG_MS: a hang, never a slow PC
    if (Date.now() > giveUpAt) throw new Error(`${what} never happened (${HANG_MS / 1000} s)`);
    await new Promise((r) => setTimeout(r, opts.every ?? 20));
  }
}

/** Waits until `file` exists (a fake program's "I got here" mark). */
export function untilFile(file: string, opts?: UntilOptions): Promise<true> {
  return until(`${file} to appear`, () => fs.existsSync(file), opts);
}
