/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Shared harness for tests that run the real storage server as a separate
 * process (exactly as in the container) and sync "devices" against it: each
 * Device is a SyncEngine with its own IndexedDB (fake-indexeddb, imported by
 * the test), its own token, a network switch and its own clock.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SyncApi } from '$lib/sync/sync-api';
import { openSyncDb } from '$lib/sync/sync-db';
import { SyncEngine } from '$lib/sync/sync-engine';
import { serverEntry } from '../../../storage-server/tests/helpers/test-build';
import { until } from '../../../storage-server/tests/helpers/wait';

const SERVER_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../storage-server'
);
/** The fixture scripts in the server's tests/helpers run through ts-node. */
const TS_NODE = ['-r', 'ts-node/register/transpile-only'];

export function tempDir(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ttsu-web-${prefix}-`));
}

/**
 * A free port outside the range the system hands out by itself (49152 and up; Linux: 32768 and
 * up). The server listens on every address, and Windows still gives its port to a stand-in that
 * listens on 127.0.0.1 with port 0, which then answers in the server's place (2026-12-28).
 */
async function freePort(): Promise<number> {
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

export function runServerScript(args: string[], env: Record<string, string> = {}) {
  return runNode([...TS_NODE, ...args], env);
}

function runNode(args: string[], env: Record<string, string>) {
  const res = spawnSync(process.execPath, args, {
    cwd: SERVER_DIR,
    env: { ...process.env, ...env },
    encoding: 'utf8'
  });
  if (res.status !== 0) throw new Error(`${args.join(' ')} failed:\n${res.stdout}${res.stderr}`);
  return res.stdout;
}

/**
 * The storage server as a child process (src/index.ts, transpiled once per run by the server's
 * tests/helpers/test-build.ts, and run like the container runs dist/index.js).
 */
/**
 * Node's fetch, retried once when it reused a keep-alive connection the server had already
 * closed ("other side closed"), as browsers do. The test process blocks in `spawnSync` while the
 * server's command line runs (`TestServer.cli`, 5+ s under load), past the server's 5 s
 * keep-alive timeout, so Node never saw the close before reusing the socket (measured: a 6 s
 * block before a sync reproduces "fetch failed" every time).
 */
async function fetchLikeABrowser(input: Parameters<typeof fetch>[0], init?: RequestInit) {
  try {
    return await fetch(input, init);
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code !== 'UND_ERR_SOCKET' || cause.message !== 'other side closed') throw error;
    return fetch(input, init);
  }
}

export class TestServer {
  private child: ChildProcess | null = null;
  readonly dataDir = tempDir('data');
  readonly dbDir = tempDir('db');
  port = 0;

  /** Extra environment for the server (e.g. CALIBRE_DIR for the WP5 migration test). */
  constructor(private readonly extraEnv: Record<string, string> = {}) {}

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }

  async start() {
    if (!this.port) this.port = await freePort();
    const child = spawn(process.execPath, [serverEntry('index')], {
      cwd: SERVER_DIR,
      env: {
        ...process.env,
        AUTH_TOKEN: 'legacy',
        PORT: String(this.port),
        DATA_DIR: this.dataDir,
        DB_DIR: this.dbDir,
        CORS_ORIGIN: '*',
        SYNC_MAX_CLOCK_SKEW_SECONDS: '60',
        ...this.extraEnv
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.child = child;
    let out = '';
    child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (out += d.toString()));
    await until('the server to start', () => out.includes('running on port'), {
      gone: () =>
        child.exitCode !== null || child.signalCode !== null
          ? `the server exited (code ${child.exitCode ?? child.signalCode}):\n${out}`
          : null
    });
  }

  async stop() {
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.kill();
    });
  }

  cli(...args: string[]) {
    return runNode([serverEntry('cli'), ...args], {
      DB_DIR: this.dbDir,
      DATA_DIR: this.dataDir
    });
  }

  /** Database files (the main file plus WAL), for snapshot/restore. */
  dbFiles() {
    return ['ttsu.db', 'ttsu.db-wal', 'ttsu.db-shm'].map((f) => path.join(this.dbDir, f));
  }
}

let dbRun = 0;

/** One device: its own local database, token, network switch and clock. */
export class Device {
  online = true;
  clockSkewMs = 0;
  /** When set, the next push reaches the server but its answer is lost. */
  dropNextPushResponse = false;
  engine!: SyncEngine;
  api!: SyncApi;

  constructor(
    readonly name: string,
    private readonly token: string,
    private readonly server: TestServer
  ) {}

  async open() {
    dbRun += 1;
    const dbName = `two-devices-${this.name}-${dbRun}`;
    this.engine = await SyncEngine.open({
      openDb: () => openSyncDb(dbName),
      now: () => Date.now() + this.clockSkewMs,
      warn: () => {}
    });
    this.connect();
  }

  /** (Re)creates the transport, e.g. after the server restarted. */
  connect() {
    const fetchImpl: typeof fetch = async (input, init) => {
      if (!this.online) throw new TypeError('Failed to fetch (offline)');
      const response = await fetchLikeABrowser(input, init);
      if (this.dropNextPushResponse && init?.method === 'POST' && String(input).endsWith('/sync')) {
        this.dropNextPushResponse = false;
        await response.arrayBuffer();
        throw new TypeError('Failed to fetch (connection reset)');
      }
      return response;
    };
    this.api = new SyncApi(this.server.url, this.token, 10, fetchImpl);
  }

  sync() {
    return this.engine.sync(this.api);
  }

  /** The value a setting record holds on this device (undefined = deleted or absent). */
  async setting(id: string) {
    const record = await this.engine.get('setting', id);
    return record && record.deletedAt === null ? record.data.value : undefined;
  }
}

/**
 * Waits until an edit `later` makes now is stamped after every edit `earlier` has made so far.
 * Each device stamps an edit with its clock plus its estimate of the server's offset, which is
 * off by up to half a round trip (long on a busy PC); waiting for the difference of the two
 * devices' estimates, not a fixed time, keeps the order however busy the PC is.
 */
export async function afterLastEditOf(earlier: Device, later: Device) {
  const e = earlier.clockSkewMs + (await earlier.engine.getMeta()).clockOffsetMs;
  const l = later.clockSkewMs + (await later.engine.getMeta()).clockOffsetMs;
  // +2: stamps are rounded, and a timer may fire up to 1 ms early.
  await new Promise((r) => setTimeout(r, Math.max(0, e - l) + 2));
}

/**
 * Seeds the server's database with one catalog book and `count` device tokens. With
 * `catalog`, the book is visible in catalog lists and searches (WP7a).
 */
export function seedServer(
  server: TestServer,
  count: number,
  options: { catalog?: boolean } = {}
): { bookId: string; tokens: string[] } {
  const output = runServerScript([
    path.join('tests', 'helpers', 'seed-sync-fixture.ts'),
    server.dbDir,
    String(count),
    ...(options.catalog ? ['catalog'] : [])
  ]);
  const seedLine = output.split(/\r?\n/).find((line) => line.startsWith('SEED '));
  if (!seedLine) throw new Error(`seed script printed no result:\n${output}`);
  return JSON.parse(seedLine.slice(5)) as { bookId: string; tokens: string[] };
}
