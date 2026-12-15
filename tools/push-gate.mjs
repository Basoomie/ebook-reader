// The push gate (.husky/pre-push passes git's lines on stdin and the remote's name). The user,
// 2026-12-15: no push with no defect may ever be refused; no race; checks of what is pushed.
//
// - A push to main holds the push lock (tools/push-lock.mjs) from before its checks until it has
//   landed, so main cannot move in between: the checks are of exactly what lands, and no other
//   push can make it fail. A push that lacks commits main already has is stopped before any
//   check, in seconds (tools/push-main.mjs merges them first, under the lock, and never is).
// - Lint and formatting read each pushed file's text from the pushed commit, never the file on
//   disk (whose line endings follow this PC's git setting). Types and tests run on the files on
//   disk, so first git must find them equal to the pushed commit (git compares content, line
//   endings aside); a push whose disk differs stops in seconds and says which files. (A clean
//   checkout per push was tried: virus scanners read each of its 2,435 new files, and lint took
//   over 10 minutes.)
// - What runs: tools/push-checks.mjs (lint and formatting of the pushed files, the types of each
//   app they change) and tools/related-tests.mjs (the tests the pushed files can affect; the
//   server's on a push to main).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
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

function fail(msg) {
  console.error(`pre-push: ${msg}. Fix it first; never push with --no-verify.`);
  finish(1);
}
function finish(code) {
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
const top = git(['rev-parse', '--show-toplevel']);
// Types and tests read the disk: it must hold exactly the pushed commit (line endings aside).
const differ = git(['diff', '--name-only', head]);
if (differ)
  fail(
    `the files on disk differ from the commit being pushed (${head.slice(0, 8)}): commit them or set them aside, then push again:\n${differ}`
  );
console.log(`pre-push: checking ${head.slice(0, 8)}`);
const run = (script, args) =>
  spawnSync(process.execPath, [path.join(TOOLS, script), ...args], {
    cwd: top,
    stdio: 'inherit',
    env: {
      ...process.env,
      PNPM: process.env.PNPM || 'pnpm',
      TTSU_CHECK_ROOT: top,
      TTSU_PUSH_HEAD: head
    }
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
