import { ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { serverEntry } from './test-build';
import { until } from './wait';

const SERVER_DIR = path.resolve(__dirname, '..', '..');

export interface SpawnedServer {
  baseUrl: string;
  dataDir: string;
  dbDir: string;
  output: () => string;
  /** Why the server is gone (it exited), or null while it runs. */
  gone: () => string | null;
  stop: () => Promise<void>;
}

export function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ttsu-${prefix}-`));
}

/**
 * A free port outside the range the system hands out by itself (49152 and up; Linux: 32768 and
 * up). The server listens on every address, and Windows still gives its port to a stand-in that
 * listens on 127.0.0.1 with port 0, which then answers in the server's place (2026-12-28).
 */
export async function freePort(): Promise<number> {
  const free = (port: number, host: string) =>
    new Promise<boolean>((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(port, host, () => srv.close(() => resolve(true)));
    });
  for (let i = 0; i < 100; i += 1) {
    const port = 20_000 + Math.floor(Math.random() * 12_000);
    if ((await free(port, '127.0.0.1')) && (await free(port, '0.0.0.0'))) return port;
  }
  throw new Error('no free port between 20000 and 32000');
}

function startProcess(env: Record<string, string | undefined>): ChildProcess {
  return spawn(process.execPath, [serverEntry('index')], {
    cwd: SERVER_DIR,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Starts the server's entry point (src/index.ts, transpiled once: test-build.ts) as the container does (env-configured, real listen).
 * Used by the legacy characterization suite so it exercises the real entry point,
 * before and after any internal refactor.
 */
export async function spawnServer(env: Record<string, string | undefined>): Promise<SpawnedServer> {
  const port = await freePort();
  const dataDir = env.DATA_DIR ?? makeTempDir('data');
  const dbDir = env.DB_DIR ?? makeTempDir('db');
  const child = startProcess({ PORT: String(port), DATA_DIR: dataDir, DB_DIR: dbDir, ...env });

  let out = '';
  child.stdout!.on('data', (d) => (out += d.toString()));
  child.stderr!.on('data', (d) => (out += d.toString()));

  const gone = () =>
    child.exitCode !== null || child.signalCode !== null
      ? `the server exited (code ${child.exitCode ?? child.signalCode}):\n${out}`
      : null;
  await until('the server to start', () => out.includes('running on port'), { gone });

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dataDir,
    dbDir,
    output: () => out,
    gone,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once('exit', () => resolve());
        child.kill();
      }),
  };
}

/** Runs the server's entry point and waits for it to exit (for startup-failure tests). */
export async function runUntilExit(
  env: Record<string, string | undefined>,
): Promise<{ code: number | null; output: string }> {
  const child = startProcess(env);
  let out = '';
  child.stdout!.on('data', (d) => (out += d.toString()));
  child.stderr!.on('data', (d) => (out += d.toString()));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  try {
    await until('the server to exit', () => child.exitCode !== null || child.signalCode !== null);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  return { code: await exited, output: out };
}
