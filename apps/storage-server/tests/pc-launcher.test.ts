/**
 * The launcher (gpu-worker/src/launcher.ts) with real worker processes, and what the server
 * makes of its check-ins: the PC off, or the PC on and its worker gone; Restart.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { crashReason, Launcher } from '../../gpu-worker/src/launcher';
import { memoryLogger } from '../../gpu-worker/src/log';
import { startedByClaude, takeName } from '../../gpu-worker/src/single';
import type { AudioScanService } from '../src/audio/scan-service';
import type { IndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';
import { HITSUJI, HITSUJI_FOLDER, jobEnv } from './helpers/worker-env';
import { until } from './helpers/wait';

const envs: IndexerEnv[] = [];
const services: AudioScanService[] = [];
const dirs: string[] = [];
const stops: (() => void)[] = [];
afterEach(async () => {
  while (stops.length) stops.pop()!();
  while (services.length) await services.pop()!.stop();
  while (envs.length) await envs.pop()!.close();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const STAYS = 'setInterval(() => {}, 1000)';
/** Ends like the real one when told that a new version is there. */
const FINISHES = `${STAYS}; process.on('message', (m) => m.finish && process.exit(0))`;
const CRASHES = "throw new TypeError('no such thing')";
/** Answers nothing, not even that. */
const HANGS = 'for (;;) {}';

function launch(scripts: string[], maxCrashes = 3) {
  const sent: Record<string, unknown>[] = [];
  const pids: number[] = [];
  const t = { stamp: 'v1', restart: null as number | null, sent, pids, over: false };
  const launcher = new Launcher({
    settings: { maxCrashes },
    api: {
      launcher: async (input) => {
        sent.push(input);
        await new Promise((r) => setTimeout(r, 20));
        return { restart: t.restart };
      },
    },
    log: memoryLogger(),
    start: () => {
      const child = spawn(
        process.execPath,
        ['-e', scripts[Math.min(pids.length, scripts.length - 1)]],
        { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true },
      );
      pids.push(child.pid!);
      stops.push(() => child.kill('SIGKILL'));
      return child;
    },
    stamp: () => t.stamp,
    crashWaitMs: () => 30,
    retryMs: 20,
  });
  const done = launcher.run().then(() => (t.over = true));
  stops.push(() => (t.stamp = 'end'));
  return { t, done, last: () => sent.at(-1) };
}

describe('the launcher', () => {
  it('starts a crashed worker again, gives up after some, and Restart tries anew', async () => {
    const { t, last } = launch([CRASHES, CRASHES, CRASHES, STAYS]);
    await until('the launcher gave up', () => last()?.state === 'stopped');
    expect(t.pids).toHaveLength(3);
    expect(last()).toMatchObject({ error: 'TypeError: no such thing', workerSeconds: null });
    t.restart = 7;
    await until('the restarted worker', () => last()?.handled === 7 && last()?.state === 'running');
    expect(t.pids).toHaveLength(4);
    expect(last()).toMatchObject({ error: null });
  });

  it('restarts a worker that hangs, once per Restart', async () => {
    const { t, last } = launch([HANGS, STAYS]);
    await until('the first worker', () => t.pids.length === 1);
    t.restart = 9;
    await until('the second worker', () => t.pids.length === 2 && last()?.handled === 9);
    const n = t.sent.length;
    await until('more check-ins', () => t.sent.length > n + 5);
    expect(t.pids).toHaveLength(2);
    expect(() => process.kill(t.pids[0], 0)).toThrow();
  });

  it('after an install lets the worker finish, then ends to start as the new version', async () => {
    const { t, done } = launch([FINISHES]);
    await until('check-ins', () => t.sent.length > 3);
    expect(t.over).toBe(false);
    t.stamp = 'v2';
    await done;
    expect(t.pids).toHaveLength(1);
  });

  it('picks the line that says why', () => {
    expect(crashReason(1, 'x.js:1\n\nError: it broke\n    at y\n\nNode.js v24')).toBe(
      'Error: it broke',
    );
    expect(crashReason(3, '')).toContain('exit code 3');
    // An older line of its log is not why it ended.
    expect(crashReason(1, '2026-12-30T19:48:16.675Z ERROR no model\n')).toContain('exit code 1');
  });

  it('runs once, and never from a Claude session', async () => {
    const dir = makeTempDir('single');
    dirs.push(dir);
    expect(await takeName('worker', path.join(dir, 'work'))).toBe(true);
    expect(await takeName('worker', path.join(dir, 'work'))).toBe(false);
    expect(await takeName('launcher', path.join(dir, 'work'))).toBe(true);
    expect(startedByClaude({ CLAUDECODE: '1' })).toBe(true);
    expect(startedByClaude({})).toBe(false);
  });
});

describe('what the server makes of it', () => {
  async function env() {
    const t = await jobEnv({ envs, services });
    const checkIn = async (body: Record<string, unknown> = {}) =>
      (
        await request(t.app)
          .post('/api/v1/worker/launcher')
          .set(t.worker)
          .send({ state: 'running', workerSeconds: 0, ...body })
          .expect(200)
      ).body;
    const restart = () => request(t.app).post('/api/v1/gpu-worker/restart').set(t.auth).send({});
    return { ...t, checkIn, restart };
  }

  it('tells the PC off from its worker starting, stopped or silent', async () => {
    const t = await env();
    expect(await t.status()).toMatchObject({ online: false, away: 'never', launcher: 'none' });
    await t.checkIn({ first: true });
    expect(await t.status()).toMatchObject({ online: false, away: 'starting', launcher: 'on' });
    await t.heartbeat();
    expect(await t.status()).toMatchObject({ online: true, away: null });
    await t.checkIn({ state: 'stopped', workerSeconds: null, error: 'Error: x' });
    expect(await t.status()).toMatchObject({
      online: false,
      away: 'stopped',
      workerError: 'Error: x',
    });
    await t.checkIn();
    await t.heartbeat();
    t.tick(200_000);
    await t.checkIn({ workerSeconds: 200 });
    expect(await t.status()).toMatchObject({ online: false, away: 'silent' });
    t.tick(200_000);
    expect(await t.status()).toMatchObject({ online: false, away: 'off', launcher: 'off' });
  });

  it('a PC from before the launcher reads as it did', async () => {
    const t = await env();
    await t.heartbeat();
    expect(await t.status()).toMatchObject({ online: true, away: null, launcher: 'none' });
    t.tick(200_000);
    expect(await t.status()).toMatchObject({ online: false, away: 'off', launcher: 'none' });
    expect((await t.restart()).status).toBe(409);
  });

  it('passes Restart on once; the job it interrupts keeps its tries', async () => {
    const t = await env();
    await t.linkAudio(HITSUJI, HITSUJI_FOLDER);
    await t.queue(HITSUJI);
    await t.checkIn({ first: true });
    await t.heartbeat();
    const job = await t.claim();
    const waiting = t.checkIn({ wait: 30 });
    await new Promise((r) => setTimeout(r, 50));
    expect((await t.restart()).status).toBe(202);
    const { restart } = await waiting;
    expect(restart).toEqual(expect.any(Number));
    expect(await t.status()).toMatchObject({ online: false, away: 'starting' });
    expect((await t.checkIn({ handled: restart })).restart).toBeNull();
    await t.heartbeat();
    expect(await t.status()).toMatchObject({ online: true });
    expect(await t.latest(HITSUJI)).toMatchObject({ id: job.id, state: 'queued', attempts: 0 });
  });
});
