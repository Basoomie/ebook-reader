/**
 * The health answerer (2026-12-24): Docker's check is answered by a thread of its own, so a
 * server that is starting or busy is not called unhealthy (and restarted by the NAS's autoheal),
 * while one whose main thread stopped moving, or whose database can't be opened, still is.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  databaseUnavailable,
  lastLifeMs,
  logLinesAreLife,
  startHealthAnswerer,
  startStep,
  startUpDone,
  type HealthAnswerer,
} from '../src/health/answerer';
import { healthAnswer, monotonicMs, readHealthEnv, START_STEPS } from '../src/health/state';

const HOUR_MS = 3600_000;
const base = { nowMs: 1_000_000, lifeMs: 1_000_000, running: true, step: 0, dbFailed: false };

describe('healthAnswer', () => {
  it('is healthy while the main thread showed life within the limit', () => {
    expect(healthAnswer({ ...base, lifeMs: 400_001, stallMs: 600_000 })).toEqual({
      status: 200,
      body: { ok: true, state: 'running', busySeconds: 600 },
    });
  });

  it('is unhealthy once the main thread has not moved for the limit', () => {
    const a = healthAnswer({ ...base, lifeMs: 400_000, stallMs: 600_000 });
    expect(a.status).toBe(503);
    expect(a.body).toMatchObject({ ok: false, problem: 'the main thread has not moved for 600 s' });
  });

  it('names the start-up step, and a slow step is healthy within the limit', () => {
    const a = healthAnswer({ ...base, running: false, step: 3, lifeMs: 934_000, stallMs: 600_000 });
    expect(a).toEqual({
      status: 200,
      body: { ok: true, state: 'starting', busySeconds: 66, step: 'opening cleanup.db' },
    });
  });

  it('is unhealthy when the database is unavailable, however lively', () => {
    const a = healthAnswer({ ...base, dbFailed: true, stallMs: 600_000 });
    expect(a.status).toBe(503);
    expect(a.body.problem).toBe('the database is unavailable');
  });
});

describe('readHealthEnv', () => {
  it('is off without HEALTH_PORT and starts with working limits', () => {
    expect(readHealthEnv({})).toEqual({
      port: null,
      stallMs: 600_000,
      busyLogMs: 5000,
      warnings: [],
    });
    expect(readHealthEnv({ HEALTH_PORT: '0' }).port).toBeNull();
  });

  it('reads the port and the limits, and warns about values it can not use', () => {
    const ok = readHealthEnv({
      HEALTH_PORT: '3002',
      HEALTH_STALL_SECONDS: '900',
      HEALTH_BUSY_LOG_SECONDS: '10',
    });
    expect(ok).toEqual({ port: 3002, stallMs: 900_000, busyLogMs: 10_000, warnings: [] });
    const bad = readHealthEnv({ HEALTH_PORT: 'x', HEALTH_STALL_SECONDS: '5' });
    expect(bad.port).toBeNull();
    expect(bad.stallMs).toBe(600_000);
    expect(bad.warnings).toHaveLength(2);
  });
});

describe('the answerer', () => {
  let answerer: HealthAnswerer | null = null;
  afterEach(async () => {
    await answerer?.stop();
    answerer = null;
  });

  /**
   * Asks the answerer from another program while this thread waits for it, which is exactly a
   * main thread that can't answer: `waitMs` passes there before it asks.
   */
  function askWhileBlocked(port: number, waitMs = 0): { status: number; body: any } {
    const script =
      `setTimeout(() => require('http').get('http://127.0.0.1:${port}/health', (r) => {` +
      `let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => ` +
      `process.stdout.write(JSON.stringify({ status: r.statusCode, body: JSON.parse(b) }))); }), ${waitMs});`;
    return JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
  }

  const start = (stallMs: number) => {
    answerer = startHealthAnswerer({
      port: 0,
      stallMs,
      busyLogMs: HOUR_MS,
      workerLog: false,
      log: () => {},
      logError: () => {},
    });
    return answerer.ready;
  };

  it('answers while the main thread is held, in start-up and after it', async () => {
    const port = await start(HOUR_MS);
    startStep('opening cleanup.db');
    const starting = askWhileBlocked(port);
    expect(starting.status).toBe(200);
    expect(starting.body).toMatchObject({
      ok: true,
      state: 'starting',
      step: 'opening cleanup.db',
    });
    startUpDone();
    expect(askWhileBlocked(port)).toMatchObject({ status: 200, body: { state: 'running' } });
  });

  it('says unhealthy when the main thread has not moved for the limit', async () => {
    const port = await start(50);
    startUpDone();
    // This thread is held for the whole wait, so by the time it is asked the limit has passed.
    const held = askWhileBlocked(port, 300);
    expect(held.status).toBe(503);
    expect(held.body.ok).toBe(false);
  });

  it('takes a line logged during start-up as a sign of life, and none after it', async () => {
    await start(HOUR_MS);
    const lines: unknown[][] = [];
    const target = {
      log: (...args: unknown[]) => void lines.push(args),
      info() {},
      warn() {},
      error() {},
    };
    logLinesAreLife(target);
    // Nothing else moves the sign of life here: this thread doesn't turn its event loop.
    const clockMovesPast = (ms: bigint) => {
      while (monotonicMs() <= ms) continue;
    };
    const before = lastLifeMs()!;
    clockMovesPast(before);
    target.log('cleanup.db: applied migration 1 (first)');
    const during = lastLifeMs()!;
    expect(during > before).toBe(true);
    startUpDone();
    const done = lastLifeMs()!;
    clockMovesPast(done);
    target.log('a line while serving');
    expect(lastLifeMs()).toBe(done);
    expect(lines).toEqual([['cleanup.db: applied migration 1 (first)'], ['a line while serving']]);
  });

  it('says unhealthy when the database could not be opened', async () => {
    const port = await start(HOUR_MS);
    databaseUnavailable();
    expect(askWhileBlocked(port)).toMatchObject({
      status: 503,
      body: { problem: 'the database is unavailable' },
    });
  });
});

describe('the server and its image', () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  it('starts the answerer before anything else is loaded and names every step once', () => {
    const index = read('src/index.ts');
    const firstImport = /^import .*$/m.exec(index)![0];
    expect(firstImport).toBe("import './health/start';");
    const named = [...index.matchAll(/^startStep\('([^']+)'\);$/gm)].map((m) => m[1]);
    // The first step is the one the answerer starts in.
    expect(named).toEqual(START_STEPS.slice(1));
    expect(index).toMatch(/app\.listen\(config\.port, \(\) => \{\r?\n {2}startUpDone\(\);/);
  });

  it("the image's check asks the answerer on the port the image sets", () => {
    const dockerfile = read('Dockerfile');
    expect(dockerfile).toMatch(/^ENV HEALTH_PORT=3002$/m);
    expect(dockerfile).toMatch(
      /CMD wget -q -O \/dev\/null "http:\/\/127\.0\.0\.1:\$\{HEALTH_PORT\}\/health"/,
    );
  });
});
