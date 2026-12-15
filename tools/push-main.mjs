#!/usr/bin/env node
// Pushes this branch to main with no race (the user, 2026-12-15): takes the push lock
// (tools/push-lock.mjs; waits while another push to main holds it), merges main's newest commits
// into this branch (a conflict stops here and says which files), then pushes, so the gate checks
// exactly what lands and nothing can land in between. Gives the lock back at the end.
// Usage: node tools/push-main.mjs [more refspecs, e.g. HEAD:refs/heads/my-branch]
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { acquire, release } from './push-lock.mjs';

const remote = 'origin';
const git = (args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

if (git(['status', '--porcelain', '--untracked-files=no'])) {
  console.error('push-main: commit or set aside your changes first (the push is of commits only)');
  process.exit(1);
}
const lock = await acquire(remote, { forSha: git(['rev-parse', 'HEAD']), pid: process.pid });
let code = 1;
// The merge commit's message check runs commitlint through npx, which on Windows finds it only
// when npm runs scripts through Git's sh (as a commit from a Git Bash shell does).
const GIT_SH = 'C:/Program Files/Git/bin/sh.exe';
const SCRIPT_SHELL =
  process.platform === 'win32' && !process.env.npm_config_script_shell && fs.existsSync(GIT_SH)
    ? { npm_config_script_shell: GIT_SH }
    : {};

try {
  git(['fetch', '--quiet', '--no-tags', remote, 'main']);
  const main = git(['rev-parse', 'FETCH_HEAD']);
  try {
    git(['merge-base', '--is-ancestor', main, 'HEAD']);
  } catch {
    console.log(`push-main: merging main (${main.slice(0, 8)}) into this branch first`);
    const m = spawnSync('git', ['merge', '--no-edit', main], {
      encoding: 'utf8',
      stdio: 'inherit',
      env: { ...process.env, ...SCRIPT_SHELL }
    });
    if (m.status !== 0) {
      const conflicts = git(['diff', '--name-only', '--diff-filter=U']);
      spawnSync('git', ['merge', '--abort']);
      throw new Error(`main does not merge cleanly; resolve these by hand:\n${conflicts}`);
    }
  }
  const p = spawnSync('git', ['push', remote, 'HEAD:main', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, TTSU_PUSH_LOCK: lock }
  });
  code = p.status ?? 1;
} catch (e) {
  console.error(`push-main: ${e.message}`);
} finally {
  release(remote, lock);
}
process.exit(code);
