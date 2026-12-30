/**
 * Keeps the worker running (1.13.0), from sign-in until sign-out:
 *
 *   Startup shortcut → start-hidden.vbs → node app\launcher.js → node app\main.js run
 *
 * - An update: install-local only copies files. The launcher sees them, lets the worker
 *   finish its job and starts again itself (start-hidden.vbs runs it again on RELAUNCH).
 *   Nobody else ever starts the worker: on 2026-12-28 one that a Claude session had
 *   started ended with the Claude app's own update, and Anki's audio waited two days.
 * - A crash: it is started again, later each time; after `maxCrashes` in a row the launcher
 *   leaves it and says why in the reader.
 * - Restart (Settings > Audiobooks): the server passes it on at the launcher's own check-in,
 *   so it also reaches a worker that is stopped or no longer answers.
 */
import { type ChildProcess, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ServerApi } from './api';
import { configPath, loadSettings, type WorkerSettings } from './config';
import { fileLogger, type Logger } from './log';
import { startedByClaude, takeName } from './single';
import { Tail } from './subplz';

/** start-hidden.vbs starts the launcher again when it ends with this. */
export const RELAUNCH = 75;

/** A worker that ran this long was fine: the next crash counts from one again. */
const STEADY_MS = 10 * 60_000;
const CHECK_IN_SECONDS = 25;

/** Seconds before the next try after the nth crash in a row: 5, 30, 180, then 600. */
export const crashWait = (crashes: number) => Math.min(600, 5 * 6 ** (crashes - 1));

/** What install-local writes last. */
export function installedStamp(appDir: string): string | null {
  try {
    return fs.readFileSync(path.join(appDir, 'installed.txt'), 'utf8');
  } catch {
    return null;
  }
}

/** The line of a crash that says what happened. */
export function crashReason(code: number | null, output: string): string {
  // Lines with a time are the worker's log: older troubles, not why it ended.
  const lines = output.split(/\r?\n/).filter((l) => l.trim() && !/^\d{4}-\d\d-\d\dT/.test(l));
  const line = lines.find((l) => /^\s*(\w*Error|Config problem)\b.*:/.test(l)) ?? lines.at(-1);
  return line?.trim().slice(0, 300) ?? `it ended without a message (exit code ${code ?? 'none'})`;
}

export interface LauncherDeps {
  settings: Pick<WorkerSettings, 'maxCrashes'>;
  api: Pick<ServerApi, 'launcher'>;
  log: Logger;
  /** Starts the worker with a message channel. */
  start: () => ChildProcess;
  /** Changes when a new version was installed. */
  stamp: () => string | null;
  crashWaitMs?: (crashes: number) => number;
  checkInSeconds?: number;
  retryMs?: number;
}

export class Launcher {
  private child: ChildProcess | null = null;
  private startedAt = 0;
  private crashes = 0;
  private error: string | null = null;
  private state: 'running' | 'waiting' | 'stopped' = 'running';
  private retry: NodeJS.Timeout | null = null;
  private restarting = false;
  private updating = false;
  private handled: number | null = null;
  private ended = false;
  private end!: () => void;
  private readonly over = new Promise<void>((resolve) => (this.end = resolve));

  constructor(private readonly d: LauncherDeps) {}

  /** Runs until a new version is installed and the worker has finished its job. */
  async run(): Promise<void> {
    const installed = this.d.stamp();
    this.start();
    const watch = setInterval(() => {
      if (!this.updating && this.d.stamp() !== installed) this.update();
    }, this.d.retryMs ?? 5_000);
    void this.checkIns();
    await this.over;
    clearInterval(watch);
  }

  private start(): void {
    this.retry = null;
    this.state = 'running';
    this.startedAt = Date.now();
    const tail = new Tail(40);
    const child = this.d.start();
    this.child = child;
    child.stderr?.on('data', (c: Buffer) => tail.push(c.toString('utf8')));
    let gone = false;
    const onEnd = (code: number | null) => {
      if (gone) return;
      gone = true;
      this.child = null;
      this.workerEnded(code, tail.text());
    };
    child.on('error', (err) => {
      tail.push(`\n${err.message}\n`);
      if (child.pid === undefined) onEnd(null);
    });
    child.on('close', onEnd);
  }

  private workerEnded(code: number | null, output: string): void {
    if (this.updating) {
      this.finish();
      return;
    }
    if (this.restarting) {
      this.restarting = false;
      this.start();
      return;
    }
    if (Date.now() - this.startedAt > STEADY_MS) this.crashes = 0;
    this.crashes += 1;
    this.error = crashReason(code, output);
    if (this.crashes >= this.d.settings.maxCrashes) {
      this.state = 'stopped';
      this.d.log.error(`The worker ended ${this.crashes} times in a row, left off: ${this.error}`);
      return;
    }
    const ms = (this.d.crashWaitMs ?? ((n) => crashWait(n) * 1000))(this.crashes);
    this.state = 'waiting';
    this.d.log.error(`The worker ended, starting it again in ${ms / 1000} s: ${this.error}`);
    this.retry = setTimeout(() => this.start(), ms);
  }

  private update(): void {
    this.updating = true;
    this.d.log.info('A new version was installed: starting it once the running job is done');
    if (this.child) this.child.send({ finish: true }, () => undefined);
    else this.finish();
  }

  private restart(): void {
    this.d.log.info('Restart asked in the reader');
    this.crashes = 0;
    this.error = null;
    if (this.retry) clearTimeout(this.retry);
    if (this.child) {
      this.restarting = true;
      this.child.kill('SIGKILL');
    } else {
      this.start();
    }
  }

  private finish(): void {
    if (this.retry) clearTimeout(this.retry);
    this.ended = true;
    this.end();
  }

  private async checkIns(): Promise<void> {
    let first = true;
    while (!this.ended) {
      try {
        // A worker that starts, crashes or waits is told soon, not in half a minute.
        const settled = this.state === 'stopped' || Date.now() - this.startedAt > 60_000;
        const answer = await this.d.api.launcher({
          first,
          state: this.state,
          error: this.error,
          workerSeconds: this.child ? (Date.now() - this.startedAt) / 1000 : null,
          handled: this.handled,
          wait: settled ? (this.d.checkInSeconds ?? CHECK_IN_SECONDS) : 2,
        });
        first = false;
        if (!this.ended && answer.restart !== null && answer.restart !== this.handled) {
          this.handled = answer.restart;
          this.restart();
        }
      } catch {
        // The server is away or older than the launcher; the worker logs that by itself.
        await new Promise((r) => setTimeout(r, this.d.retryMs ?? 15_000));
      }
    }
  }
}

async function main(): Promise<void> {
  const settings = loadSettings(configPath());
  const log = fileLogger(settings.logDir, settings.logMaxMB);
  if (startedByClaude()) {
    log.error('Not started: it would end with the Claude app. It starts at sign-in.');
    process.exit(4);
  }
  if (!(await takeName(`launcher-${os.userInfo().username}`, settings.workDir))) {
    log.info('The launcher is already running; this one exits.');
    process.exit(0);
  }
  // The PC's other Windows account runs it: this one takes over when that one signs out.
  while (!(await takeName('launcher', settings.workDir))) {
    await new Promise((r) => setTimeout(r, 30_000));
  }
  const launcher = new Launcher({
    settings,
    api: new ServerApi(settings),
    log,
    start: () =>
      spawn(process.execPath, [path.join(__dirname, 'main.js'), 'run'], {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
      }),
    stamp: () => installedStamp(__dirname),
  });
  await launcher.run();
  process.exit(RELAUNCH);
}

if (require.main === module) {
  void main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
