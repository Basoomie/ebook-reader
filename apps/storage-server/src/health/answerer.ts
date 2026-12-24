/**
 * The health answerer: "is the server alive?", answered by a thread of its own (2026-12-24,
 * decisions.md "autoheal's restarts of ttsu-storage").
 *
 * Why: the NAS's `autoheal` restarts a container Docker calls unhealthy (three checks in a row
 * not answered within 5 s). Only the main thread answered `/api/v1/health`, and it can't while it
 * starts up (on 2026-12-24, under the nightly backup's load, the port opened 66 s after the
 * container was made; the check's start period is 20 s) or while a long step holds it. So a
 * server that was only slow got restarted, 46 times in five days, some of them in a row for an
 * hour: each restart starts the slow start-up again.
 *
 * The Docker check asks this answerer instead (the image sets HEALTH_PORT). It says healthy while
 * the database is open and the main thread showed life within HEALTH_STALL_SECONDS: a turn of its
 * event loop, or a start-up step beginning (index.ts names them with `startStep`). A main thread
 * that really stopped moving is still called unhealthy, and restarted. `/api/v1/health` on the
 * main port is unchanged: the apps ask it to see whether the Library answers right now.
 *
 * Nothing here can stop the server: an answerer that can't start is logged and left off.
 */
import type { Worker } from 'worker_threads';
import { ownCode, startOwnWorker } from '../own-code';
import type { AnswererData } from './answerer-worker';
import {
  I_DB_FAILED,
  I_RUNNING,
  I_STEP,
  monotonicMs,
  readHealthEnv,
  SHARED_BYTES,
  START_STEPS,
  viewsOf,
  type SharedViews,
  type StartStep,
} from './state';

const WORKER = ownCode(__filename, 'answerer-worker');
/** How often the main thread shows life. */
const BEAT_MS = 1000;

export interface AnswererOptions {
  port: number;
  /** 127.0.0.1: Docker's check runs inside the container. */
  host?: string;
  stallMs: number;
  busyLogMs: number;
  log?: (message: string) => void;
  logError?: (message: string) => void;
  /** False in tests: the thread writes no lines. */
  workerLog?: boolean;
}

export interface HealthAnswerer {
  /** The port it answers on, once it does. */
  ready: Promise<number>;
  stop(): Promise<void>;
}

let views: SharedViews | null = null;

/** A sign of life from the main thread. */
function beat(): void {
  if (views) Atomics.store(views.life, 0, monotonicMs());
}

/**
 * While the server starts, every line it logs is a sign of life: a long step that reports its
 * parts (each applied migration) has the whole HEALTH_STALL_SECONDS for each of them.
 */
export function logLinesAreLife(target: Pick<Console, 'log' | 'info' | 'warn' | 'error'>): void {
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = target[level];
    target[level] = (...args: unknown[]) => {
      if (views && Atomics.load(views.flags, I_RUNNING) === 0) beat();
      original.apply(target, args);
    };
  }
}

/** The last sign of life (ms on the process's monotonic clock); null without an answerer. */
export function lastLifeMs(): bigint | null {
  return views ? Atomics.load(views.life, 0) : null;
}

/** Start-up moved on to `step` (a sign of life; the answer and the busy lines name it). */
export function startStep(step: StartStep): void {
  if (!views) return;
  Atomics.store(views.flags, I_STEP, START_STEPS.indexOf(step));
  beat();
}

/** The port is open: from now on only turns of the event loop count as life. */
export function startUpDone(): void {
  if (!views) return;
  Atomics.store(views.flags, I_RUNNING, 1);
  beat();
}

/** The database could not be opened: unhealthy, as `/api/v1/health` says too. */
export function databaseUnavailable(): void {
  if (views) Atomics.store(views.flags, I_DB_FAILED, 1);
}

export function startHealthAnswerer(opts: AnswererOptions): HealthAnswerer {
  const log = opts.log ?? console.log;
  const logError = opts.logError ?? console.error;
  const buffer = new SharedArrayBuffer(SHARED_BYTES);
  const mine = viewsOf(buffer);
  views = mine;
  beat();

  const answerer: AnswererData = {
    buffer,
    port: opts.port,
    host: opts.host ?? '127.0.0.1',
    stallMs: opts.stallMs,
    busyLogMs: opts.busyLogMs,
    log: opts.workerLog ?? true,
  };
  let worker: Worker | null = null;
  let stopped = false;
  const ready = new Promise<number>((resolve, reject) => {
    try {
      worker = startOwnWorker(WORKER, { workerData: { answerer } });
    } catch (err) {
      reject(err as Error);
      return;
    }
    worker.unref();
    worker.on('message', (m: { kind: string; port?: number; message?: string }) => {
      if (m.kind === 'listening') resolve(m.port ?? 0);
      else if (m.kind === 'error') reject(new Error(m.message));
    });
    worker.once('error', reject);
    worker.once('exit', (code) => {
      if (!stopped) reject(new Error(`its thread stopped (exit code ${code})`));
    });
  });
  ready.catch((err: Error) =>
    logError(`Error: the health answerer is off (port ${opts.port}): ${err.message}`),
  );

  // The main thread's own turns; a stretch without one is logged when it ends (the thread writes
  // the lines while it lasts).
  let last = monotonicMs();
  const timer = setInterval(() => {
    const now = monotonicMs();
    const gap = Number(now - last);
    last = now;
    Atomics.store(mine.life, 0, now);
    if (gap >= opts.busyLogMs && Atomics.load(mine.flags, I_RUNNING) === 1) {
      log(`Health: the main thread was busy for ${Math.round(gap / 1000)} s`);
    }
  }, BEAT_MS);
  timer.unref();

  return {
    ready,
    async stop() {
      stopped = true;
      clearInterval(timer);
      if (views === mine) views = null;
      await worker?.terminate().catch(() => {});
    },
  };
}

/** Starts the answerer when HEALTH_PORT names a port (the image sets it). */
export function startHealthAnswererFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): HealthAnswerer | null {
  const config = readHealthEnv(env);
  for (const warning of config.warnings) console.warn(`Warning: ${warning}`);
  if (config.port === null) return null;
  logLinesAreLife(console);
  return startHealthAnswerer({
    port: config.port,
    stallMs: config.stallMs,
    busyLogMs: config.busyLogMs,
  });
}
