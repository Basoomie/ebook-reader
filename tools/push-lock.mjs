// One push to main at a time, for every session on every machine (the user, 2026-12-15: "There
// should never be a race ... eliminate the race entirely"). The lock is a ref on GitHub,
// refs/push-lock/main, taken and given back with compare-and-swap pushes (--force-with-lease):
// two sessions can never both hold it. While it is held, only its holder pushes to main, so main
// cannot move between the holder's checks and its push: the checks are always of exactly what
// lands.
//
// The lock is a tiny commit (empty tree, no parent) whose message says who holds it:
//   host, pid (the process whose end frees it), for (the commit being pushed), at (ISO time).
// It is free when: there is none; or its holder's process is gone (same host); or the commit it
// was for is in main (its push landed); or it is older than LOCK_MAX_HOURS (a crashed holder on
// another machine). A holder gives it back when it is done; a push through the pre-push hook
// leaves it with git's own process, so it is held until that push has landed or failed.
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';

export const LOCK_REF = 'refs/push-lock/main';
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const LOCK_MAX_HOURS = 3;
const POLL_MS = 5_000;

function git(args, opts = {}) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts
  }).trim();
}

/** The lock's commit and what it says, or null when there is none. */
export function readLock(remote, again = true) {
  const line = git(['ls-remote', remote, LOCK_REF]);
  if (!line) return null;
  const sha = line.split(/\s+/)[0];
  // The commit's message is read after fetching it (a few hundred bytes). The holder may release
  // the lock between the two reads (2026-12-23: a waiting push stopped with "couldn't find remote
  // ref"): then it is read again once (none means free; a new holder is read as such).
  try {
    git(['fetch', '--quiet', '--no-tags', remote, `+${LOCK_REF}:${LOCK_REF}`]);
  } catch (e) {
    if (!again) throw e;
    return readLock(remote, false);
  }
  const msg = git(['log', '-1', '--format=%B', sha]);
  const field = (k) => (msg.match(new RegExp(`^${k}: (.*)$`, 'm')) || [])[1] || '';
  return {
    sha,
    host: field('host'),
    pid: Number(field('pid')),
    for: field('for'),
    at: field('at')
  };
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function inMain(remote, sha) {
  if (!sha) return false;
  try {
    git(['fetch', '--quiet', '--no-tags', remote, 'main']);
    git(['merge-base', '--is-ancestor', sha, 'FETCH_HEAD']);
    return true;
  } catch {
    return false;
  }
}

/** Why a held lock no longer counts, or '' while it does. */
export function whyFree(remote, lock) {
  if (!lock) return 'none';
  if (lock.host === os.hostname() && !alive(lock.pid)) return 'its holder is gone';
  if (inMain(remote, lock.for)) return 'its push landed';
  const ageH = (Date.now() - Date.parse(lock.at)) / 3_600_000;
  if (!(ageH < LOCK_MAX_HOURS)) return `older than ${LOCK_MAX_HOURS} hours`;
  return '';
}

/** Moves the lock from `old` (a commit, or '' for none) to `next` ('' to delete). */
function swap(remote, old, next) {
  // The pre-push hook lets a push of only this ref through at once (it is no code).
  const r = spawnSync(
    'git',
    ['push', '--quiet', `--force-with-lease=${LOCK_REF}:${old}`, remote, `${next}:${LOCK_REF}`],
    { encoding: 'utf8' }
  );
  return r.status === 0;
}

/**
 * Takes the lock for `forSha`, held while process `pid` runs; waits while someone else holds it.
 * Returns the lock's commit.
 */
export async function acquire(remote, { forSha, pid, say = console.log }) {
  let lastSaid = 0;
  for (;;) {
    const lock = readLock(remote);
    const free = whyFree(remote, lock);
    if (free) {
      const body = `push-lock\n\nhost: ${os.hostname()}\npid: ${pid}\nfor: ${forSha}\nat: ${new Date().toISOString()}\n`;
      const mine = git(['commit-tree', EMPTY_TREE, '-m', body]);
      if (swap(remote, lock ? lock.sha : '', mine)) return mine;
      // Someone else took it between the look and the swap: look again.
      continue;
    }
    if (Date.now() - lastSaid > 60_000) {
      say(
        `push-lock: waiting for the push to main from ${lock.host} (pid ${lock.pid}, since ${lock.at})`
      );
      lastSaid = Date.now();
    }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/** Gives the lock back if it is still `mine`; changes nothing otherwise. */
export function release(remote, mine) {
  return swap(remote, mine, '');
}

/** Sets who the lock waits for (the git push that will land the commit). */
export function handOver(remote, mine, { forSha, pid }) {
  const body = `push-lock\n\nhost: ${os.hostname()}\npid: ${pid}\nfor: ${forSha}\nat: ${new Date().toISOString()}\n`;
  const next = git(['commit-tree', EMPTY_TREE, '-m', body]);
  return swap(remote, mine, next) ? next : null;
}

/** The lock's commit if this process tree holds it now (the env a holder passes to its push). */
export function heldHere(remote) {
  const want = process.env.TTSU_PUSH_LOCK;
  if (!want) return null;
  const lock = readLock(remote);
  return lock && lock.sha === want ? lock.sha : null;
}
