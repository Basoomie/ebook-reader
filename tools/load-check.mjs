#!/usr/bin/env node
// Runs the named test files while every core of the PC is kept busy, and fails if any test fails.
//
// A test must fail only when there is a bug, never because the PC is busy (the user, 2026-12-14:
// "tests shouldnt rely on how much im using my pc"). This is the check for that: a test that
// passes here does not depend on how much else the PC is doing.
//
// Usage (from the repo root):
//   node tools/load-check.mjs server tests/a.test.ts tests/b.test.ts
//   node tools/load-check.mjs web tests/sync-two-devices.test.ts
// Options: --burners <n> (default: one per logical core)
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPS = { server: 'apps/storage-server', web: 'apps/web' };

const args = process.argv.slice(2);
let burners = os.availableParallelism();
const rest = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--burners') burners = Number(args[++i]);
  else rest.push(args[i]);
}
const [app, ...files] = rest;
if (!APPS[app] || files.length === 0 || !(burners >= 0)) {
  console.error('usage: node tools/load-check.mjs <server|web> <test files...> [--burners n]');
  process.exit(2);
}

// Each burner spins one core at normal priority, like another program the user is running.
const BURN = `const { parentPort } = require('node:worker_threads');
let stop = false; parentPort.on('message', () => { stop = true; });
(function spin() { const until = Date.now() + 50; while (Date.now() < until) {} if (!stop) setImmediate(spin); else process.exit(0); })();`;
const workers = Array.from({ length: burners }, () => new Worker(BURN, { eval: true }));

const cwd = path.join(ROOT, APPS[app]);
const runner = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
console.log(`load-check: ${burners} cores kept busy; ${files.length} file(s) in ${APPS[app]}`);
const started = Date.now();
const child = spawn(process.execPath, [runner, 'run', ...files], { cwd, stdio: 'inherit' });
// The PC is never kept busy past an hour (2026-12-15: a test that outlived its hang limit kept 20
// cores busy for 8.7 hours): past it the run is stopped and counts as failed.
const LIMIT_MS = 60 * 60 * 1000;
const limit = setTimeout(() => {
  console.log('load-check: still running after an hour: stopped (FAIL)');
  for (const w of workers) w.postMessage('stop');
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f']);
    else child.kill('SIGKILL');
  } catch {}
  setTimeout(() => process.exit(1), 2000);
}, LIMIT_MS);
child.on('exit', (code) => {
  clearTimeout(limit);
  for (const w of workers) w.postMessage('stop');
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(
    `load-check: ${code === 0 ? 'PASS' : 'FAIL'} (exit ${code}) in ${secs} s, ${burners} cores busy`
  );
  setTimeout(() => process.exit(code ?? 1), 200);
});
