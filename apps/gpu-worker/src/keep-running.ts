/**
 * The worker stays up (1.13.0). A sign-in shortcut alone left it dead for 2.5 days after
 * the program that had started it was updated and took it along (2026-12-28). So:
 *   - a Windows task per account starts it every minute; while one runs, the new start
 *     exits without a word (the lock file);
 *   - a lock left by a worker that is gone is taken over and said in the log;
 *   - after an install the running worker exits between jobs, and the task starts the new
 *     one: nobody stops or starts it by hand.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** Runs a Windows command; null when it can't be run at all. */
export type Run = (file: string, args: string[]) => { code: number; out: string } | null;

export const runCommand: Run = (file, args) => {
  const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  if (r.error || r.status === null) return null;
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

/** One task per Windows account: task names are shared by the whole PC. */
export const taskName = (user = os.userInfo().username) => `ttsu GPU worker (${user})`;

export function keepRunning(
  target: string,
  on: boolean,
  run: Run = runCommand,
): { ok: boolean; message: string } {
  const name = taskName();
  const script = path.join(target, 'start-hidden.vbs');
  const r = run(
    'schtasks',
    on
      ? [
          '/Create',
          '/F',
          '/SC',
          'MINUTE',
          '/MO',
          '1',
          '/TN',
          name,
          '/TR',
          `wscript.exe "${script}"`,
        ]
      : ['/Delete', '/F', '/TN', name],
  );
  if (r?.code !== 0) {
    return { ok: false, message: `Windows task "${name}": ${r?.out || 'schtasks did not run'}` };
  }
  return {
    ok: true,
    message: on
      ? `Windows task "${name}" starts the worker every minute while none runs.`
      : `Windows task "${name}" removed: the worker is no longer started by itself.`,
  };
}

export const keptRunning = (run: Run = runCommand) =>
  run('schtasks', ['/Query', '/TN', taskName()])?.code === 0;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether the process in the lock is a worker. Windows gives a dead worker's number to
 * other programs, which would keep every new worker out.
 */
export function holdsLock(pid: number, run: Run = runCommand): boolean {
  if (!alive(pid)) return false;
  if (process.platform !== 'win32') return true;
  const r = run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']);
  // No answer: better no second worker.
  return r?.code !== 0 || r.out.toLowerCase().includes('"node.exe"');
}

/**
 * Takes the lock. `holder`: the pid of the worker that has it (then nothing was taken).
 * `died`: the lock a worker left behind without stopping.
 */
export function takeLock(
  file: string,
  holds: (pid: number) => boolean = holdsLock,
): { holder: number | null; died: { pid: number; since: Date } | null } {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let died: { pid: number; since: Date } | null = null;
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const pid = Number(fs.readFileSync(file, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        if (holds(pid)) return { holder: pid, died: null };
        died = { pid, since: fs.statSync(file).mtime };
      }
      fs.rmSync(file, { force: true });
    }
  }
  return { holder: null, died };
}

/** What install-local writes last: a new value means a new version is in place. */
export function installedStamp(appDir: string): string | null {
  try {
    return fs.readFileSync(path.join(appDir, 'installed.txt'), 'utf8');
  } catch {
    return null;
  }
}
