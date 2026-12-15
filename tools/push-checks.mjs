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
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

function run(label, cmd, args) {
  const t = Date.now();
  console.log(`push-checks: ${label}`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: true });
  console.log(
    `push-checks: ${label}: ${r.status === 0 ? 'ok' : 'FAILED'} in ${((Date.now() - t) / 1000).toFixed(1)} s`
  );
  return r.status === 0;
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
const text = (f) => git(['show', `${HEAD}:${f}`]);
const need = createRequire(path.join(ROOT, 'package.json'));

async function lint(list) {
  const t = Date.now();
  const { ESLint } = need('eslint');
  const eslint = new ESLint({ cwd: ROOT });
  const results = [];
  for (const f of list) {
    const abs = path.join(ROOT, f);
    if (await eslint.isPathIgnored(abs)) continue;
    results.push(...(await eslint.lintText(text(f), { filePath: abs })));
  }
  const errors = results.reduce((n, r) => n + r.errorCount + r.fatalErrorCount, 0);
  const out = await (await eslint.loadFormatter('stylish')).format(results);
  if (out) console.log(out);
  console.log(
    `push-checks: lint (${list.length} files): ${errors ? 'FAILED' : 'ok'} in ${((Date.now() - t) / 1000).toFixed(1)} s`
  );
  return errors === 0;
}

async function formatting(list) {
  const t = Date.now();
  const prettier = need('prettier');
  const ignorePath = ['.gitignore', '.prettierignore'].map((p) => path.join(ROOT, p));
  const bad = [];
  for (const f of list) {
    const abs = path.join(ROOT, f);
    const info = await prettier.getFileInfo(abs, { ignorePath });
    if (info.ignored || !info.inferredParser) continue;
    const options = (await prettier.resolveConfig(abs)) || {};
    if (!(await prettier.check(text(f), { ...options, filepath: abs }))) bad.push(f);
  }
  for (const f of bad) console.log(`[warn] ${f}`);
  console.log(
    `push-checks: formatting (${list.length} files): ${bad.length ? 'FAILED' : 'ok'} in ${((Date.now() - t) / 1000).toFixed(1)} s`
  );
  return bad.length === 0;
}

console.log(
  `push-checks: ${files.length} changed file(s)${everything ? ', including what every check uses: everything' : ''}`
);
let ok = true;

// Lint.
const code = present.filter((f) => LINTED.test(f));
if (code.length) ok = (await lint(code)) && ok;
else console.log('push-checks: lint: no code changed');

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
if (present.length) ok = (await formatting(present)) && ok;
else console.log('push-checks: formatting: no file left to check');

process.exit(ok ? 0 : 1);
