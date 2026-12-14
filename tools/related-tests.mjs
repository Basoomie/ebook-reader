// The push gate's tests (the user, 2026-12-14: "the whole suite should only run if the change
// affects the whole suite"; "Yes, related tests only"). Runs, per app, only the tests whose code
// loads a changed file (vitest related), plus changed test files themselves.
//
//   node tools/related-tests.mjs [--server] [--list] <base> <head>     (the files changed between)
//   git diff --name-only A B | node tools/related-tests.mjs [--server] [--list] -
//
// Web tests always; the server's only with --server (pushes to main). --list prints what would
// run and runs nothing. A change to what every test of an app uses (its package.json, lockfile,
// vitest or ts config, the shared test setup) runs that app's whole suite.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const rest = args.filter((a) => !a.startsWith('--'));
const withServer = flags.has('--server');
const listOnly = flags.has('--list');

let changed;
if (rest[0] === '-') changed = fs.readFileSync(0, 'utf8');
else if (rest.length === 2)
  changed = execFileSync('git', ['diff', '--name-only', rest[0], rest[1]], {
    cwd: ROOT,
    encoding: 'utf8'
  });
else {
  console.error('usage: related-tests.mjs [--server] [--list] <base> <head> | -');
  process.exit(2);
}
const files = [
  ...new Set(
    changed
      .split(/\r?\n/)
      .map((f) => f.trim().replace(/\\/g, '/'))
      .filter(Boolean)
  )
];

/** Programs the server's suite tests by starting them, not by loading their code. */
const HELPERS = [
  'apps/gpu-worker',
  'apps/cleanup-apply',
  'apps/cleanup-link',
  'apps/cleanup-fetch'
];
const EVERYTHING =
  /(?:^|\/)(?:package\.json|package-lock\.json|vitest\.config\.[cm]?[jt]s|tsconfig\.json|svelte\.config\.js|vite\.config\.[jt]s)$/;
const ROOT_EVERYTHING = /^(?:pnpm-lock\.yaml|package\.json|tools\/vitest-temp-dir\.mjs)$/;

const APPS = [
  { name: 'web', dir: 'apps/web', on: true },
  { name: 'server', dir: 'apps/storage-server', on: withServer }
];

let failed = false;
for (const app of APPS) {
  if (!app.on) continue;
  const dir = path.join(ROOT, app.dir);
  const own = files
    .filter((f) => f.startsWith(app.dir + '/'))
    .map((f) => f.slice(app.dir.length + 1));
  const whole = files.some((f) => ROOT_EVERYTHING.test(f)) || own.some((f) => EVERYTHING.test(f));
  let related = own.filter(
    (f) => /\.(?:[cm]?[jt]sx?|svelte)$/.test(f) && fs.existsSync(path.join(dir, f))
  );
  if (app.name === 'server') {
    // A helper program's change: the server tests that name its folder.
    const helpers = HELPERS.filter((h) => files.some((f) => f.startsWith(h + '/')));
    if (helpers.length) {
      const tests = fs.readdirSync(path.join(dir, 'tests')).filter((f) => f.endsWith('.test.ts'));
      for (const t of tests) {
        const text = fs.readFileSync(path.join(dir, 'tests', t), 'utf8');
        if (helpers.some((h) => text.includes(h.split('/')[1]))) related.push('tests/' + t);
      }
    }
    // The bundles the server loads from the web app's code have their own tests there.
    if (files.some((f) => f.startsWith('apps/storage-server/vendor/'))) {
      for (const t of fs.readdirSync(path.join(dir, 'tests')).filter((f) => f.endsWith('.test.ts')))
        if (/vendor\//.test(fs.readFileSync(path.join(dir, 'tests', t), 'utf8')))
          related.push('tests/' + t);
    }
  }
  related = [...new Set(related)];
  const vitest = path.join(dir, 'node_modules', 'vitest', 'vitest.mjs');
  let cmd;
  if (whole || related.length > 150) cmd = ['run'];
  else if (related.length) cmd = ['related', '--run', '--passWithNoTests', ...related];
  else {
    console.log(`related-tests: ${app.name}: no changed files, nothing to run`);
    continue;
  }
  const what =
    cmd[0] === 'run'
      ? 'the whole suite (the change touches what every test uses)'
      : `tests related to ${related.length} changed file(s)`;
  console.log(`related-tests: ${app.name}: ${what}`);
  if (listOnly) {
    for (const f of related) console.log('  ' + f);
    continue;
  }
  const r = spawnSync(process.execPath, [vitest, ...cmd], { cwd: dir, stdio: 'inherit' });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
