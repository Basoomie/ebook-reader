/**
 * The product's own time limits, raised for tests (the user, 2026-12-14: a test fails only for a
 * bug, never because the PC is busy).
 *
 * A test server takes its settings from the product's defaults (src/config.ts), whose time limits
 * are sized for the NAS: 5 s for a regex search, 30 s for a clip, 120 s for a count. On a loaded
 * PC those can run out with no bug (a search's limit includes its worker starting). `hangLimits`
 * gives every time limit in a settings object an hour, so only a hang reaches one. A test that
 * expects a limit to run out sets it itself, or holds the timer (helpers/timers.ts).
 * `shortLimits` lists any left; tests/test-limits.test.ts fails on one.
 */

/** A setting that is a time limit: its name says timeout or stall. */
const LIMIT = /([tT]imeout|[sS]tall)(Seconds|Ms|Minutes)?$|^(timeout|stall)/;

const HOUR: Record<string, number> = { Minutes: 60, Ms: 3_600_000, Seconds: 3600, '': 3600 };

function unit(key: string): string {
  const m = /(Minutes|Ms|Seconds)$/.exec(key);
  return m ? m[1] : '';
}

/** A copy of `config` (nested objects too) with every time limit at least an hour. */
export function hangLimits<T>(config: T): T {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    if (typeof value === 'number' && LIMIT.test(key) && value > 0) {
      out[key] = Math.max(value, HOUR[unit(key)]);
    } else out[key] = hangLimits(value);
  }
  return out as T;
}

/** The time limits under an hour in `config`, as paths ("audio.clip.timeoutSeconds"). */
export function shortLimits(config: unknown, at = ''): string[] {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return [];
  const found: string[] = [];
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    const path = at ? `${at}.${key}` : key;
    if (typeof value === 'number' && LIMIT.test(key) && value > 0) {
      if (value < HOUR[unit(key)]) found.push(path);
    } else found.push(...shortLimits(value, path));
  }
  return found;
}
