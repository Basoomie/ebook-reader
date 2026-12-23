import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { makeTempDir } from './helpers/spawn-server';

// tools/push-lock.mjs, readLock: every worktree of a PC shares one set of refs, so a session
// waiting for the lock must read it while another session's git is writing a ref of the same name.
// fetchMain: the same for the shared copy of main.
const LOCK_REF = 'refs/push-lock/main';
// A pre-push hook hands its own repository to what it runs: these repositories are the test's.
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
);
const before = process.env.GIT_DIR;
let readLock: (remote: string) => { sha: string; host: string; pid: number; for: string } | null;
let fetchMain: (remote: string) => string;
let remote: string;
let holder: string;
let gitDir: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    env: clean,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

/** Puts a lock held by `host` on the remote, from another clone (another machine). */
function hold(host: string): string {
  const tree = git(holder, 'write-tree');
  const body = `push-lock\n\nhost: ${host}\npid: 7\nfor: abc\nat: 2026-12-22T22:53:00Z\n`;
  const sha = git(holder, 'commit-tree', tree, '-m', body);
  git(holder, 'push', '--quiet', '--force', 'origin', `${sha}:${LOCK_REF}`);
  return sha;
}

beforeAll(async () => {
  const dir = makeTempDir('push-lock');
  remote = path.join(dir, 'remote.git');
  holder = path.join(dir, 'holder');
  const waiting = path.join(dir, 'waiting');
  git(dir, 'init', '--quiet', '--bare', remote);
  git(dir, 'clone', '--quiet', remote, holder);
  git(dir, 'clone', '--quiet', remote, waiting);
  gitDir = path.join(waiting, '.git');
  process.env.GIT_DIR = gitDir;
  const file = path.join(__dirname, '../../../tools/push-lock.mjs');
  ({ readLock, fetchMain } = await import(pathToFileURL(file).href));
});

afterAll(() => {
  if (before === undefined) delete process.env.GIT_DIR;
  else process.env.GIT_DIR = before;
});

it('reads each new holder while another session is writing the shared ref', () => {
  expect(readLock(remote)).toBeNull();
  // What git leaves there while it writes the ref.
  fs.mkdirSync(path.join(gitDir, 'refs/push-lock'), { recursive: true });
  fs.writeFileSync(path.join(gitDir, `${LOCK_REF}.lock`), '');
  for (const host of ['one', 'two']) {
    const sha = hold(host);
    expect(readLock(remote)).toMatchObject({ sha, host, pid: 7, for: 'abc' });
  }
});

it('fetches main while another session is writing the shared ref, and moves it when free', () => {
  const waiting = path.dirname(gitDir);
  const shared = path.join(gitDir, 'refs/remotes/origin/main');
  const push = (name: string) => {
    git(holder, 'commit', '--quiet', '--allow-empty', '-m', name);
    git(holder, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
    return git(holder, 'rev-parse', 'HEAD');
  };
  const one = push('one');
  git(waiting, 'fetch', '--quiet', 'origin');
  const two = push('two');
  fs.writeFileSync(`${shared}.lock`, '');
  expect(fetchMain('origin')).toBe(two);
  expect(git(waiting, 'log', '-1', '--format=%s', two)).toBe('two');
  expect(fs.readFileSync(shared, 'utf8').trim()).toBe(one);
  fs.rmSync(`${shared}.lock`);
  fetchMain('origin');
  expect(fs.readFileSync(shared, 'utf8').trim()).toBe(two);
});

it('stops with the message of any other failure', () => {
  expect(() => fetchMain(remote + '-gone')).toThrow(/does not appear to be a git repository/);
  expect(() => readLock(remote + '-gone')).toThrow(/does not appear to be a git repository/);
});
