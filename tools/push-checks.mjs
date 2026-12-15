#!/usr/bin/env node
// The push gate's lint, types and formatting, for what a push changes (the user, 2026-12-14:
// tests and checks run only when affected code is changed). Called by .husky/pre-push with the
// pushed ranges (base..head). Every check gives the same answer for the files it looks at as the
// whole-repository one; what it leaves out is what the push cannot change:
// - Lint and formatting: the pushed files that still exist (a rule's or ignore list's own change
//   checks everything).
// - Types: per app, the whole app (a change in one file can break another), only when the push
//   changes a file of that app or what every app uses. The apps import none of each other's code
//   (the server uses built bundles in its vendor/ folder, which are its own files).
// Usage: node tools/push-checks.mjs <base..head> [...]   (PNPM: how to run pnpm, default pnpm)
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// TTSU_CHECK_ROOT: the push gate's clean checkout of the pushed commit (tools/push-gate.mjs).
const ROOT =
  process.env.TTSU_CHECK_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PNPM = process.env.PNPM || 'pnpm';

/** What every app's checks use: a change here checks everything. */
const EVERYTHING =
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig[^/]*\.json|eslint\.config\.js|\.prettierrc[^/]*|\.prettierignore|prettier\.config\.[^/]+)$/;
const LINTED = /\.(js|cjs|mjs|ts|svelte)$/;

function changed(ranges) {
  const all = new Set();
  for (const range of ranges) {
    const out = execFileSync('git', ['diff', '--name-only', '--no-renames', range], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    });
    for (const f of out.split('\n')) if (f.trim()) all.add(f.trim());
  }
  return [...all].sort();
}

function run(label, cmd, args) {
  const t = Date.now();
  console.log(`push-checks: ${label}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: true });
  console.log(
    `push-checks: ${label}: ${r.status === 0 ? 'ok' : 'FAILED'} in ${((Date.now() - t) / 1000).toFixed(1)} s`
  );
  return r.status === 0;
}

/** Runs a file-list command in chunks (a Windows command line holds about 8,000 characters). */
function inChunks(label, cmd, pre, files) {
  let ok = true;
  for (let i = 0; i < files.length; i += 60) {
    const part = files.slice(i, i + 60).map((f) => JSON.stringify(f));
    ok =
      run(`${label} (${Math.min(i + 60, files.length)} of ${files.length})`, cmd, [
        ...pre,
        ...part
      ]) && ok;
  }
  return ok;
}

const ranges = process.argv.slice(2).filter((a) => a.includes('..'));
const files = changed(ranges);
const present = files.filter((f) => fs.existsSync(path.join(ROOT, f)));
const everything = files.some((f) => EVERYTHING.test(f));
const node = JSON.stringify(process.execPath);
const eslint = JSON.stringify(path.join(ROOT, 'node_modules/eslint/bin/eslint.js'));
const prettier = JSON.stringify(path.join(ROOT, 'node_modules/prettier/bin/prettier.cjs'));

console.log(
  `push-checks: ${files.length} changed file(s)${everything ? ', including what every check uses: everything' : ''}`
);
let ok = true;

// Lint.
if (everything) ok = run('lint (everything)', node, [eslint, '.']) && ok;
else {
  const lint = present.filter((f) => LINTED.test(f));
  if (lint.length) ok = inChunks('lint', node, [eslint, '--no-warn-ignored', '--'], lint) && ok;
  else console.log('push-checks: lint: no code changed');
}

// Types, per app.
const apps = [
  ['web', 'apps/web/', ['-C', 'apps/web', 'check']],
  ['server', 'apps/storage-server/', ['-C', 'apps/storage-server', 'check']]
];
for (const [name, dir, args] of apps) {
  if (everything || files.some((f) => f.startsWith(dir)))
    ok = run(`types (${name})`, PNPM, args) && ok;
  else console.log(`push-checks: types (${name}): nothing of it changed`);
}

// Formatting.
if (everything) ok = run('formatting (everything)', node, [prettier, '--check', '.']) && ok;
else if (present.length)
  ok = inChunks('formatting', node, [prettier, '--check', '--ignore-unknown', '--'], present) && ok;
else console.log('push-checks: formatting: no file left to check');

process.exit(ok ? 0 : 1);
