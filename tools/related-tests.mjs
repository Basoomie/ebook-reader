// The push gate's tests (the user, 2026-12-14: "the whole suite should only run if the change
// affects the whole suite"; "Yes, related tests only"; "tests should be compact and only run when
// affected code is changed"). Runs, per app, only the tests that can reach a changed file:
//
// - the tests whose code loads it (vitest related), and changed test files themselves;
// - code a test reaches without loading it: a worker thread or child program the server starts by
//   file (src/own-code.ts), a fixture a test runs as a program, a helper program (apps/gpu-worker,
//   apps/cleanup-apply, ...), the server bundles of the web app's code (vendor/);
// - the tests that start the whole server (web two-device tests, the server's start-up tests),
//   for a change to its start-up, database, sync and routes, or to the feature in the test's file
//   name (src/fonts/ -> fonts-two-devices);
// - the whole suite only when the push changes what every test of the app uses (dependencies,
//   configs, the shared test setup).
//
//   node tools/related-tests.mjs [--server] [--list] <base>..<head> ...  (the files changed between;
//     a script whose change is only comments or spacing counts as unchanged)
//   git diff --name-only A B | node tools/related-tests.mjs [--server] [--list] -
//
// Web tests always; the server's only with --server (pushes to main). --list prints what would
// run and runs nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

// TTSU_CHECK_ROOT: the push gate's clean checkout of the pushed commit (tools/push-gate.mjs).
const ROOT =
  process.env.TTSU_CHECK_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const rest = args.filter((a) => !a.startsWith('--'));
const withServer = flags.has('--server');
const listOnly = flags.has('--list');

/** The files a range changes; a script whose change is only comments or spacing is left out. */
function changedIn(base, head) {
  const names = execFileSync('git', ['diff', '--name-only', base, head], {
    cwd: ROOT,
    encoding: 'utf8'
  })
    .split(/\r?\n/)
    .filter(Boolean);
  return names.filter((f) => !/\.[cm]?[jt]sx?$/.test(f) || !sameTokens(base, head, f));
}

/** True when the file's code is the same in both versions, comments and spacing aside. */
function sameTokens(base, head, file) {
  const show = (rev) => {
    try {
      return execFileSync('git', ['show', `${rev}:${file}`], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 64 * 1024 * 1024
      });
    } catch {
      return null; // added or deleted: a real change
    }
  };
  const a = show(base);
  const b = show(head);
  if (a === null || b === null) return false;
  try {
    const ts = require(path.join(ROOT, 'node_modules', 'typescript'));
    const tokens = (text) => {
      const scanner = ts.createScanner(
        ts.ScriptTarget.Latest,
        true,
        ts.LanguageVariant.Standard,
        text
      );
      const out = [];
      for (let k = scanner.scan(); k !== ts.SyntaxKind.EndOfFileToken; k = scanner.scan())
        out.push(k + ':' + scanner.getTokenText());
      return out.join('\n');
    };
    return tokens(a) === tokens(b);
  } catch {
    return false; // can't tell: counted as changed
  }
}

let changed;
if (rest[0] === '-') changed = fs.readFileSync(0, 'utf8').split(/\r?\n/);
else if (rest.length && rest.every((r) => /^[^.\s]+\.\.[^.\s]+$/.test(r)))
  changed = rest.flatMap((r) => changedIn(...r.split('..')));
else if (rest.length === 2) changed = changedIn(rest[0], rest[1]);
else {
  console.error(
    'usage: related-tests.mjs [--server] [--list] <base> <head> | <base>..<head>... | -'
  );
  process.exit(2);
}
const files = [...new Set(changed.map((f) => f.trim().replace(/\\/g, '/')).filter(Boolean))];

const SERVER = 'apps/storage-server';
const CODE = /\.(?:[cm]?[jt]sx?|svelte)$/;
/** Programs the server's suite tests by starting them, not by loading their code. */
const HELPERS = [
  'apps/gpu-worker',
  'apps/cleanup-apply',
  'apps/cleanup-link',
  'apps/cleanup-fetch',
  'tools/push-lock.mjs'
];
const EVERYTHING =
  /(?:^|\/)(?:package\.json|package-lock\.json|vitest\.config\.[cm]?[jt]s|tsconfig\.json|svelte\.config\.js|vite\.config\.[jt]s)$/;
/** What every test of both apps uses: dependencies, the temp folders, the server's test build. */
const ROOT_EVERYTHING =
  /^(?:pnpm-lock\.yaml|package\.json|tools\/vitest-temp-dir\.mjs|apps\/storage-server\/tests\/helpers\/test-build(?:-setup)?\.ts)$/;
/** Server code every test that starts the whole server goes through. */
const SERVER_CORE =
  /^apps\/storage-server\/src\/(?:index\.ts|app\.ts|config\.ts|own-code\.ts|snapshot\.ts|version\.ts|db\/|sync\/|api\/)/;

const read = (file) => fs.readFileSync(file, 'utf8');
const testsOf = (dir) =>
  fs
    .readdirSync(path.join(dir, 'tests'))
    .filter((f) => f.endsWith('.test.ts'))
    .map((f) => 'tests/' + f);

/** Relative imports of a source file, as repo paths (best effort: import/export from, require). */
function importsOf(file) {
  const out = [];
  const text = read(path.join(ROOT, file));
  for (const m of text.matchAll(/(?:from\s+|require\(\s*|import\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const base = path.posix.join(path.posix.dirname(file), m[1]);
    for (const c of [base, base + '.ts', base + '.js', base + '/index.ts'])
      if (fs.existsSync(path.join(ROOT, c)) && fs.statSync(path.join(ROOT, c)).isFile()) {
        out.push(c);
        break;
      }
  }
  return out;
}

/** Every file a start file reaches through relative imports. */
function reach(start) {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length)
    for (const f of importsOf(queue.shift())) if (!seen.has(f)) (seen.add(f), queue.push(f));
  return seen;
}

/**
 * The server's worker threads and child programs, which it starts by file (ownCode(__filename,
 * 'name')): a change to anything a worker reaches counts as a change to the file that starts it,
 * whose tests vitest finds.
 */
function workerStarters() {
  const starters = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const f = dir + '/' + e.name;
      if (e.isDirectory()) walk(f);
      else if (f.endsWith('.ts')) {
        for (const m of read(path.join(ROOT, f)).matchAll(/ownCode\(__filename,\s*'([^']+)'\)/g))
          starters.push({
            starter: f,
            worker: path.posix.join(path.posix.dirname(f), m[1] + '.ts')
          });
      }
    }
  };
  walk(SERVER + '/src');
  return starters;
}

/** Tests whose own text names one of `words`. */
const naming = (dir, tests, words) =>
  tests.filter((t) => {
    const text = read(path.join(dir, t));
    return words.some((w) => text.includes(w));
  });

const APPS = [
  { name: 'web', dir: 'apps/web', on: true },
  { name: 'server', dir: SERVER, on: withServer }
];

const serverChanged = files.filter((f) => f.startsWith(SERVER + '/src/'));
let failed = false;
for (const app of APPS) {
  if (!app.on) continue;
  const dir = path.join(ROOT, app.dir);
  const own = files
    .filter((f) => f.startsWith(app.dir + '/'))
    .map((f) => f.slice(app.dir.length + 1));
  const whole = files.some((f) => ROOT_EVERYTHING.test(f)) || own.some((f) => EVERYTHING.test(f));
  const tests = testsOf(dir);
  let related = own.filter((f) => CODE.test(f) && fs.existsSync(path.join(dir, f)));
  // A fixture a test runs as a program or reads as data: the tests that name its folder or file.
  const fixtures = own.filter((f) => f.startsWith('tests/fixtures/'));
  if (fixtures.length) {
    const words = fixtures.flatMap((f) => {
      const parts = f.split('/');
      return parts.length > 3 ? ['fixtures/' + parts[2], parts[2] + '/'] : [path.posix.basename(f)];
    });
    related = related.filter((f) => !f.startsWith('tests/fixtures/'));
    related.push(...naming(dir, tests, words));
  }
  // The tests that start the whole server: for its core, or for the feature folder they name.
  const startsServer = naming(dir, tests, ['sync-harness', 'spawnServer', 'runUntilExit']);
  for (const f of serverChanged) {
    const feature = f
      .slice((SERVER + '/src/').length)
      .split('/')[0]
      .replace(/\.ts$/, '');
    if (SERVER_CORE.test(f)) related.push(...startsServer);
    else related.push(...startsServer.filter((t) => path.posix.basename(t).includes(feature)));
  }
  if (app.name === 'server') {
    // The command line, started as a program: the tests that start it.
    if (serverChanged.includes(SERVER + '/src/cli.ts'))
      related.push(...naming(dir, tests, ["serverEntry('cli')"]));
    // A change a worker thread or child program reaches: the file that starts it.
    for (const { starter, worker } of workerStarters()) {
      if (!fs.existsSync(path.join(ROOT, worker))) continue;
      const reached = reach(worker);
      if (serverChanged.some((f) => reached.has(f))) related.push(starter.slice(SERVER.length + 1));
    }
    // A helper program's change: the server tests that name its folder (or file).
    const helpers = HELPERS.filter((h) => files.some((f) => f === h || f.startsWith(h + '/')));
    if (helpers.length)
      related.push(
        ...naming(
          dir,
          tests,
          helpers.map((h) => h.split('/')[1])
        )
      );
    // The bundles the server loads from the web app's code have their own tests there.
    if (files.some((f) => f.startsWith(SERVER + '/vendor/')))
      related.push(...naming(dir, tests, ['vendor/']));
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
      : `tests related to ${related.length} file(s)`;
  console.log(`related-tests: ${app.name}: ${what}`);
  if (listOnly) {
    // What vitest is given: it runs these test files and every test that loads one of the others.
    if (cmd[0] !== 'run') for (const f of related) console.log('  ' + f);
    continue;
  }
  const r = spawnSync(process.execPath, [vitest, ...cmd], { cwd: dir, stdio: 'inherit' });
  if (r.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
