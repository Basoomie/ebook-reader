/** 1.13.0: the worker comes back after any death, and a new install needs no hand. */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  holdsLock,
  installedStamp,
  keepRunning,
  takeLock,
  taskName,
} from '../../gpu-worker/src/keep-running';
import { makeTempDir } from './helpers/spawn-server';

const made: string[] = [];
const tmp = () => {
  const dir = makeTempDir();
  made.push(dir);
  return dir;
};
afterEach(() => {
  while (made.length) fs.rmSync(made.pop()!, { recursive: true, force: true });
});

describe('the worker stays up', () => {
  it('takes over the lock of a worker that died, and leaves a running one alone', () => {
    const lock = path.join(tmp(), 'worker.lock');
    fs.writeFileSync(lock, '4242');
    expect(takeLock(lock, () => true)).toEqual({ holder: 4242, died: null });
    expect(fs.readFileSync(lock, 'utf8')).toBe('4242');
    expect(takeLock(lock, () => false)).toMatchObject({ holder: null, died: { pid: 4242 } });
    expect(fs.readFileSync(lock, 'utf8')).toBe(String(process.pid));
  });

  it("isn't kept out by another program that got the dead worker's number", () => {
    if (process.platform !== 'win32') return;
    const answer = (name: string) => () => ({ code: 0, out: `"${name}","1","Console","1","1 K"` });
    expect(holdsLock(process.ppid, answer('chrome.exe'))).toBe(false);
    expect(holdsLock(process.ppid, answer('node.exe'))).toBe(true);
    expect(holdsLock(process.ppid, () => null)).toBe(true);
  });

  it('makes and removes a task per account that starts it every minute', () => {
    const calls: string[][] = [];
    const run = (file: string, args: string[]) => {
      calls.push([file, ...args]);
      return { code: 0, out: '' };
    };
    expect(keepRunning('C:\\ttsu-worker', true, run).ok).toBe(true);
    keepRunning('C:\\ttsu-worker', false, run);
    const script = path.join('C:\\ttsu-worker', 'start-hidden.vbs');
    expect(calls).toEqual([
      [
        'schtasks',
        '/Create',
        '/F',
        '/SC',
        'MINUTE',
        '/MO',
        '1',
        '/TN',
        taskName(),
        '/TR',
        `wscript.exe "${script}"`,
      ],
      ['schtasks', '/Delete', '/F', '/TN', taskName()],
    ]);
    expect(taskName()).toContain(os.userInfo().username);
    expect(keepRunning('x', true, () => ({ code: 1, out: 'Access is denied.' }))).toMatchObject({
      ok: false,
      message: expect.stringContaining('Access is denied.'),
    });
  });

  it('sees a new install', () => {
    const app = tmp();
    expect(installedStamp(app)).toBeNull();
    fs.writeFileSync(path.join(app, 'installed.txt'), 'a');
    expect(installedStamp(app)).toBe('a');
  });
});
