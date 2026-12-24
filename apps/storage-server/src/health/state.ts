/**
 * What the health answerer (answerer.ts) and the server's main thread share, and the answer
 * itself (2026-12-24, decisions.md "autoheal's restarts of ttsu-storage").
 *
 * The main thread writes three things into shared memory: when it last showed life (a turn of
 * its event loop, or a start-up step beginning), whether it is still starting, and whether the
 * database could not be opened. The answerer's thread only reads them.
 */

/** The start-up steps the main thread names (index.ts), in the order they run. */
export const START_STEPS = [
  'loading the program',
  'reading the settings',
  'opening ttsu.db',
  'opening cleanup.db',
  'setting up notifications and snapshots',
  'setting up the library cleanup',
  'setting up the library services and the indexer',
  'setting up audiobooks',
  'building the routes',
  'starting the services',
  'opening the port',
] as const;
export type StartStep = (typeof START_STEPS)[number];

/** One BigInt64 (the last sign of life, ms on the process's monotonic clock), then three Int32. */
export const SHARED_BYTES = 8 + 3 * 4;
export const I_RUNNING = 0;
export const I_STEP = 1;
export const I_DB_FAILED = 2;

export interface SharedViews {
  life: BigInt64Array;
  flags: Int32Array;
}

export function viewsOf(buffer: SharedArrayBuffer): SharedViews {
  return { life: new BigInt64Array(buffer, 0, 1), flags: new Int32Array(buffer, 8, 3) };
}

/** Milliseconds on a clock every thread of the process shares and no clock change moves. */
export function monotonicMs(): bigint {
  return process.hrtime.bigint() / 1_000_000n;
}

export interface HealthAnswer {
  status: 200 | 503;
  body: {
    ok: boolean;
    /** Still starting, or serving. */
    state: 'starting' | 'running';
    /** Seconds since the main thread last showed life. */
    busySeconds: number;
    /** While starting: the step it is in. */
    step?: string;
    /** Why it is not ok. */
    problem?: string;
  };
}

/**
 * Healthy while the database is open and the main thread showed life within `stallMs`: a server
 * that is slow to start or too busy to answer is left alone, one that stopped moving is not.
 */
export function healthAnswer(input: {
  nowMs: number;
  lifeMs: number;
  running: boolean;
  step: number;
  dbFailed: boolean;
  stallMs: number;
}): HealthAnswer {
  const busyMs = Math.max(0, input.nowMs - input.lifeMs);
  const body: HealthAnswer['body'] = {
    ok: true,
    state: input.running ? 'running' : 'starting',
    busySeconds: Math.round(busyMs / 1000),
  };
  if (!input.running) body.step = START_STEPS[input.step] ?? START_STEPS[0];
  if (input.dbFailed) {
    return { status: 503, body: { ...body, ok: false, problem: 'the database is unavailable' } };
  }
  if (busyMs >= input.stallMs) {
    return {
      status: 503,
      body: {
        ...body,
        ok: false,
        problem: `the main thread has not moved for ${body.busySeconds} s`,
      },
    };
  }
  return { status: 200, body };
}

export const DEFAULT_HEALTH_STALL_SECONDS = 600;
export const DEFAULT_HEALTH_BUSY_LOG_SECONDS = 5;

export interface HealthEnv {
  /** The answerer's port; null = no answerer (HEALTH_PORT unset or 0). */
  port: number | null;
  stallMs: number;
  busyLogMs: number;
  warnings: string[];
}

/**
 * HEALTH_PORT (unset or 0: no answerer; the image sets 3002), HEALTH_STALL_SECONDS (how long the
 * main thread may show no life before the answer is "unhealthy"; default 600, 30-86400) and
 * HEALTH_BUSY_LOG_SECONDS (a busy stretch this long is logged; default 5, 1-3600).
 */
export function readHealthEnv(env: NodeJS.ProcessEnv = process.env): HealthEnv {
  const warnings: string[] = [];
  const num = (name: string, fallback: number, min: number, max: number): number => {
    const raw = (env[name] ?? '').trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < min || n > max) {
      warnings.push(`${name}=${raw} is not a number from ${min} to ${max}; using ${fallback}`);
      return fallback;
    }
    return n;
  };
  const rawPort = (env.HEALTH_PORT ?? '').trim();
  let port: number | null = null;
  if (rawPort && rawPort !== '0') {
    const n = Number(rawPort);
    if (Number.isInteger(n) && n >= 1 && n <= 65535) port = n;
    else warnings.push(`HEALTH_PORT=${rawPort} is not a port; the health answerer is off`);
  }
  return {
    port,
    stallMs: num('HEALTH_STALL_SECONDS', DEFAULT_HEALTH_STALL_SECONDS, 30, 86400) * 1000,
    busyLogMs: num('HEALTH_BUSY_LOG_SECONDS', DEFAULT_HEALTH_BUSY_LOG_SECONDS, 1, 3600) * 1000,
    warnings,
  };
}
