#!/usr/bin/env node
// The push gate's lint, types and formatting, for what a push changes (the user, 2026-12-14:
// tests and checks run only when affected code is changed). Called by .husky/pre-push with the
// pushed ranges (base..head). Every check gives the same answer for the files it looks at as the
// whole-repository one; what it leaves out is what the push cannot change:
// - Lint and formatting: the pushed files that still exist, read from the pushed commit itself
//   (never the files on disk, whose line endings follow this PC's git setting); a rule's or
//   ignore list's own change checks every file.
// - Types: per app, the whole app (a change in one file can break another), only when the push
//   changes a file of that app or what every app uses. The apps import none of each other's code
//   (the server uses built bundles in its vendor/ folder, which are its own files).
// Usage: node tools/push-checks.mjs <base..head> [...]   (PNPM: how to run pnpm, default pnpm)
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

// TTSU_CHECK_ROOT: the checkout being pushed (the push gate runs main's copy of this script).
const ROOT =
  process.env.TTSU_CHECK_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PNPM = process.env.PNPM || 'pnpm';
const git = (args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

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

/**
 * Runs one check program alongside the others (each types check is one program on one core),
 * its output kept and printed in one piece when it ends, so the checks' outputs never mix.
 */
function run(label, cmd, args) {
  const t = Date.now();
  console.log(`push-checks: ${label} (started)`);
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: ROOT, shell: true });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (out += d));
    child.on('close', (code) => {
      console.log(`push-checks: ${label}`);
      if (out) process.stdout.write(out.endsWith('\n') ? out : `${out}\n`);
      console.log(
        `push-checks: ${label}: ${code === 0 ? 'ok' : 'FAILED'} in ${((Date.now() - t) / 1000).toFixed(1)} s`
      );
      resolve(code === 0);
    });
  });
}

const ranges = process.argv.slice(2).filter((a) => a.includes('..'));
// The pushed commit: every range ends at it (TTSU_PUSH_HEAD from the gate, else the last range's).
const HEAD =
  process.env.TTSU_PUSH_HEAD || (ranges.length ? ranges[ranges.length - 1].split('..')[1] : 'HEAD');
const files = changed(ranges);
const inCommit = new Set(git(['ls-tree', '-r', '--name-only', HEAD]).split('\n').filter(Boolean));
const everything = files.some((f) => EVERYTHING.test(f));
// Every file of the commit when a shared rule changed, else the pushed files still in it.
const present = everything ? [...inCommit].sort() : files.filter((f) => inCommit.has(f));
// Every checked file's text from the pushed commit, read in one `git cat-file --batch` by the
// object ids `git ls-tree` gives (one `git show` per file cost about 0.15 s each, and a batch by
// path about 17 ms each: over 10 minutes, then 40 s, for a push that checks everything).
const texts = (() => {
  const ids = new Map();
  for (const line of git(['ls-tree', '-r', '-z', HEAD]).split('\0')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const [, type, id] = line.slice(0, tab).split(' ');
    if (type === 'blob') ids.set(line.slice(tab + 1), id);
  }
  const want = [...new Set(present)];
  for (const f of want)
    if (!ids.has(f)) throw new Error(`push-checks: ${f} is not a file in ${HEAD}`);
  const out = execFileSync('git', ['cat-file', '--batch'], {
    cwd: ROOT,
    input: want.map((f) => `${ids.get(f)}\n`).join(''),
    maxBuffer: 4 * 1024 * 1024 * 1024
  });
  const map = new Map();
  let at = 0;
  for (const f of want) {
    const nl = out.indexOf(10, at);
    const size = Number(out.toString('utf8', at, nl).split(' ')[2]);
    map.set(f, out.toString('utf8', nl + 1, nl + 1 + size));
    at = nl + 1 + size + 1;
  }
  return map;
})();
const text = (f) => texts.get(f);
const need = createRequire(path.join(ROOT, 'package.json'));

/**
 * Lint and formatting run in parts on a few threads (push-checks-worker.mjs), the same checks
 * file by file: on one thread they took about 9 minutes for a push that checks everything
 * (about 0.15 s a file for lint with types, 0.1 s for formatting; 2026-12-15). At most THREADS
 * at once (with the two types programs, well under the PC's cores).
 */
const THREADS = 6;
/**
 * Lint parts: one app's files together (each part builds that app's types once), 400 at most;
 * the other apps' files, when fewer than LINT_SMALL, share one part (a part costs about 25 s to
 * start).
 */
const LINT_SMALL = 100;
/** The two big apps always get parts of their own (a push of one file of each lints both at once). */
const BIG_APPS = ['apps/web/', 'apps/storage-server/'];
const LINT_PART = 400;
const FORMAT_PARTS = 4;

function inThread(kind, list) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./push-checks-worker.mjs', import.meta.url), {
      workerData: { kind, root: ROOT, files: list.map((f) => [f, text(f)]) }
    });
    w.once('message', resolve);
    w.once('error', reject);
    w.once(
      'exit',
      (code) => code && reject(new Error(`push-checks: a ${kind} part stopped (${code})`))
    );
  });
}

/** Runs the parts, at most THREADS at once, biggest first; answers in the parts' order. */
async function pool(parts) {
  const order = parts.map((p, i) => [p, i]).sort((x, y) => y[0].list.length - x[0].list.length);
  const out = new Array(parts.length);
  let next = 0;
  const one = async () => {
    while (next < order.length) {
      const [p, i] = order[next++];
      out[i] = await inThread(p.kind, p.list);
    }
  };
  await Promise.all(Array.from({ length: Math.min(THREADS, order.length) }, one));
  return out;
}

function lintParts(list) {
  const byApp = new Map();
  for (const f of list) {
    const app = f.match(/^apps\/[^/]+\//)?.[0] ?? '';
    if (!byApp.has(app)) byApp.set(app, []);
    byApp.get(app).push(f);
  }
  const small = [];
  for (const [app, files] of byApp)
    if (files.length < LINT_SMALL && !BIG_APPS.includes(app)) {
      small.push(...files);
      byApp.delete(app);
    }
  if (small.length) byApp.set('small', small);
  const parts = [];
  for (const files of byApp.values()) {
    const n = Math.ceil(files.length / LINT_PART);
    const size = Math.ceil(files.length / n);
    for (let i = 0; i < files.length; i += size) parts.push(files.slice(i, i + size));
  }
  return parts;
}

function formatParts(list) {
  const size = Math.ceil(list.length / FORMAT_PARTS);
  const parts = [];
  for (let i = 0; i < list.length; i += size) parts.push(list.slice(i, i + size));
  return parts;
}

async function lintAndFormatting(code, all) {
  const t = Date.now();
  const lp = code.length ? lintParts(code).map((list) => ({ kind: 'lint', list })) : [];
  const fp = all.length ? formatParts(all).map((list) => ({ kind: 'format', list })) : [];
  const answers = await pool([...lp, ...fp]);
  const secs = () => ((Date.now() - t) / 1000).toFixed(1);
  let ok = true;
  if (code.length) {
    const results = answers.slice(0, lp.length).flatMap((a) => a.results);
    const errors = results.reduce((n, r) => n + r.errorCount + r.fatalErrorCount, 0);
    const { ESLint } = need('eslint');
    const out = await (await new ESLint({ cwd: ROOT }).loadFormatter('stylish')).format(results);
    if (out) console.log(out);
    console.log(
      `push-checks: lint (${code.length} files): ${errors ? 'FAILED' : 'ok'} in ${secs()} s`
    );
    ok = errors === 0;
  } else console.log('push-checks: lint: no code changed');
  if (all.length) {
    const bad = answers.slice(lp.length).flatMap((a) => a.bad);
    for (const f of bad) console.log(`[warn] ${f}`);
    console.log(
      `push-checks: formatting (${all.length} files): ${bad.length ? 'FAILED' : 'ok'} in ${secs()} s`
    );
    ok = bad.length === 0 && ok;
  } else console.log('push-checks: formatting: no file left to check');
  return ok;
}

console.log(
  `push-checks: ${files.length} changed file(s)${everything ? ', including what every check uses: everything' : ''}`
);
let ok = true;

const code = present.filter((f) => LINTED.test(f));

// Lint reads the web app's types settings, which extend a file only `svelte-kit sync` makes (the
// first half of the web's `check`). A new worktree doesn't have it yet, and lint, started next to
// that check, could read it too early and refuse the push (2026-12-26): there, make it first.
const WEB_TYPES = path.join(ROOT, 'apps/web/.svelte-kit/tsconfig.json');
if (code.some((f) => f.startsWith('apps/web/')) && !fs.existsSync(WEB_TYPES))
  ok = await run('new worktree, svelte-kit sync', PNPM, [
    '-C',
    'apps/web',
    'exec',
    'svelte-kit',
    'sync'
  ]);

// Types, per app: started first, each its own program, running while lint and formatting go.
const apps = [
  ['web', 'apps/web/', ['-C', 'apps/web', 'check']],
  ['server', 'apps/storage-server/', ['-C', 'apps/storage-server', 'check']]
];
const types = [];
for (const [name, dir, args] of apps) {
  if (everything || files.some((f) => f.startsWith(dir)))
    types.push(run(`types (${name})`, PNPM, args));
  else console.log(`push-checks: types (${name}): nothing of it changed`);
}

// Lint and formatting, in parts on a few threads.
ok = (await lintAndFormatting(code, present)) && ok;

for (const passed of await Promise.all(types)) ok = passed && ok;

process.exit(ok ? 0 : 1);
