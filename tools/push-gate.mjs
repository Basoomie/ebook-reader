// The push gate (.husky/pre-push passes git's lines on stdin and the remote's name). The user,
// 2026-12-15: no push with no defect may ever be refused; no race; checks of what is pushed.
//
// - A push to main holds the push lock (tools/push-lock.mjs) from before its checks until it has
//   landed, so main cannot move in between: the checks are of exactly what lands, and no other
//   push can make it fail. A push that lacks commits main already has is stopped before any
//   check, in seconds (tools/push-main.mjs merges them first, under the lock, and never is).
// - Every check runs in a clean checkout of the pushed commit (plain LF line endings whatever
//   core.autocrlf says, no uncommitted change), never in the files on disk.
// - What runs: tools/push-checks.mjs (lint and formatting of the pushed files, the types of each
//   app they change) and tools/related-tests.mjs (the tests the pushed files can affect; the
//   server's on a push to main).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquire, heldHere, release } from './push-lock.mjs';

// The gate's own folder: the main checkout's tools (the hook runs this copy for every session,
// so a branch made before a change to the gate is checked by the gate main has now).
const TOOLS = path.dirname(fileURLToPath(import.meta.url));

const ZERO = '0'.repeat(40);
const remote = process.argv[2] || 'origin';
const git = (args, opts = {}) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts
  }).trim();

const lines = fs
  .readFileSync(0, 'utf8')
  .split('\n')
  .map((l) => l.trim().split(/\s+/))
  .filter((p) => p.length === 4);
const pushes = lines.map(([, localSha, remoteRef, remoteSha]) => ({
  localSha,
  remoteRef,
  remoteSha
}));

if (pushes.every((p) => p.remoteRef.startsWith('refs/push-lock/'))) process.exit(0);

let lock = null; // a lock this process took (and gives back if the push does not go ahead)
let checkout = null;
const links = [];

function fail(msg) {
  console.error(`pre-push: ${msg}. Fix it first; never push with --no-verify.`);
  finish(1);
}
function finish(code) {
  cleanCheckout();
  if (code !== 0 && lock) release(remote, lock);
  process.exit(code);
}
process.on('SIGINT', () => finish(130));
process.on('SIGTERM', () => finish(143));

/** The git process running this push (the lock is held while it runs). */
function gitPid() {
  try {
    const table =
      process.platform === 'win32'
        ? execFileSync(
            'powershell',
            [
              '-NoProfile',
              '-Command',
              'Get-CimInstance Win32_Process | % { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'
            ],
            { encoding: 'utf8' }
          )
        : execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8' });
    const procs = new Map();
    for (const l of table.split('\n')) {
      const [pid, ppid, ...name] = l.trim().split(/\s+/);
      if (pid) procs.set(Number(pid), { ppid: Number(ppid), name: name.join(' ') });
    }
    for (let pid = process.ppid, i = 0; pid && i < 10; i++) {
      const p = procs.get(pid);
      if (!p) break;
      if (/^git(\.exe)?$/i.test(path.basename(p.name))) return pid;
      pid = p.ppid;
    }
  } catch {
    // Fall back to the hook's own parent: still alive until the push ends.
  }
  return process.ppid;
}

function cleanCheckout() {
  if (!checkout) return;
  for (const l of links.splice(0)) {
    try {
      fs.unlinkSync(l); // the link only, never the folder it points to
    } catch {}
  }
  try {
    git(['worktree', 'remove', '--force', checkout]);
  } catch {
    try {
      fs.rmSync(checkout, { recursive: true, force: true });
      git(['worktree', 'prune']);
    } catch {}
  }
  checkout = null;
}

function makeCheckout(sha) {
  const top = git(['rev-parse', '--show-toplevel']);
  const common = path.resolve(top, git(['rev-parse', '--git-common-dir']));
  const scratch = path.resolve(common, '..', '..', '.tmp-e2e');
  const base = fs.existsSync(scratch)
    ? path.join(scratch, 'push-gate')
    : path.join(os.tmpdir(), 'ttsu-push-gate');
  fs.mkdirSync(base, { recursive: true });
  checkout = path.join(base, `${sha.slice(0, 10)}-${process.pid}`);
  git([
    '-c',
    'core.autocrlf=false',
    '-c',
    'core.eol=lf',
    'worktree',
    'add',
    '--detach',
    '--quiet',
    checkout,
    sha
  ]);
  // The installed packages, through links (nothing is installed or copied).
  const dirs = ['.', ...fs.readdirSync(path.join(top, 'apps')).map((a) => `apps/${a}`)];
  for (const d of dirs) {
    const from = path.join(top, d, 'node_modules');
    const to = path.join(checkout, d, 'node_modules');
    if (fs.existsSync(from) && fs.existsSync(path.dirname(to)) && !fs.existsSync(to)) {
      fs.symlinkSync(from, to, 'junction');
      links.push(to);
    }
  }
  return checkout;
}

const ranges = [];
let toMain = null;
for (const p of pushes) {
  if (p.localSha === ZERO || p.remoteRef.startsWith('refs/push-lock/')) continue;
  if (p.remoteRef === 'refs/heads/main') toMain = p;
  else {
    let base = p.remoteSha;
    if (base === ZERO) {
      try {
        base = git(['merge-base', p.localSha, `${remote}/main`]);
      } catch {
        base = '';
      }
    }
    if (base) ranges.push(`${base}..${p.localSha}`);
  }
}

if (toMain) {
  lock = heldHere(remote); // tools/push-main.mjs holds it and gives it back itself
  const ownLock = !lock;
  if (ownLock) {
    lock = await acquire(remote, { forSha: toMain.localSha, pid: gitPid() });
  }
  git(['fetch', '--quiet', '--no-tags', remote, 'main']);
  const main = git(['rev-parse', 'FETCH_HEAD']);
  try {
    git(['merge-base', '--is-ancestor', main, toMain.localSha]);
  } catch {
    if (!ownLock) lock = null; // push-main gives back its own lock
    fail(
      `main has commits this push lacks (main is ${main.slice(0, 8)}): run "node tools/push-main.mjs", which merges them and pushes under the push lock`
    );
  }
  if (!ownLock) lock = null;
  // Main cannot move now: compare with it as it is.
  ranges.push(`${main}..${toMain.localSha}`);
}

if (!ranges.length) {
  console.log('pre-push: nothing pushed that has code (a branch deleted): no checks, no tests');
  finish(0);
}

const head = toMain ? toMain.localSha : ranges[ranges.length - 1].split('..')[1];
const dir = makeCheckout(head);
console.log(`pre-push: checking ${head.slice(0, 8)} in a clean checkout (${dir})`);
const run = (script, args) =>
  spawnSync(process.execPath, [path.join(TOOLS, script), ...args], {
    cwd: dir,
    stdio: 'inherit',
    env: { ...process.env, PNPM: process.env.PNPM || 'pnpm', TTSU_CHECK_ROOT: dir }
  }).status === 0;

if (!run('push-checks.mjs', ranges)) fail('lint, types or formatting');
if (!run('related-tests.mjs', [...(toMain ? ['--server'] : []), ...ranges]))
  fail(
    toMain
      ? 'the tests related to this push (web and server)'
      : 'the web tests related to this push'
  );
// A push to main keeps the lock: it is held by git's own process until the push lands or fails.
lock = null;
finish(0);
