/**
 * The storage server's code, transpiled once for the tests that start it as a program.
 *
 * Starting `src/index.ts` with ts-node transpiled every server file on every start: measured
 * on this PC on 2026-12-14 (commit 88747ba0), 21 s to "running on port" through ts-node and
 * 9.4 s from the same code transpiled beforehand, past the tests' 20 s limit. This writes the
 * same transpile ts-node made (TypeScript's transpileModule with the package's tsconfig, as
 * ts-node's transpile-only mode does) to `dist-test/`, one file per source file, and redoes
 * only the files whose source changed since the last run.
 *
 * `dist-test/` sits directly under the package root, like `src/` and `dist/`, so the code finds
 * `package.json` and `vendor/` the same way it does in the container. Running as JavaScript, the
 * server starts its own worker programs from `dist-test/` without ts-node, as `dist/` does.
 */
import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';

export const SERVER_DIR = path.resolve(__dirname, '..', '..');
export const TEST_BUILD_DIR = path.join(SERVER_DIR, 'dist-test');
const LOCK = `${TEST_BUILD_DIR}.lock`;
const MANIFEST = path.join(TEST_BUILD_DIR, '.manifest.json');
/** Bump when the way files are written changes, so every file is written again. */
const BUILD_FORMAT = 1;
/**
 * How long a live builder may hold the lock before it counts as hung: half an hour, far past any
 * build on a loaded PC (a dead holder's lock is taken over at once).
 */
const LOCK_WAIT_MS = 30 * 60_000;

type Ts = typeof import('typescript');

let built = false;

function listSources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) listSources(p, out);
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Errors from touching the lock while another process creates or removes it: Windows answers
 * EPERM (or EACCES/EBUSY) while a deleted file is still being closed, and the file can vanish
 * between a failed claim and the read of its holder (ENOENT). Each means "try again".
 */
const LOCK_IN_FLUX = new Set(['EEXIST', 'ENOENT', 'EPERM', 'EACCES', 'EBUSY']);

function lockHolder(): number | null {
  try {
    return Number(fs.readFileSync(LOCK, 'utf8') || 0);
  } catch (err) {
    if (LOCK_IN_FLUX.has((err as NodeJS.ErrnoException).code ?? '')) return null;
    throw err;
  }
}

/** One builder at a time (parallel test runs in this checkout share the folder). */
function withLock<T>(fn: () => T): T {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
      break;
    } catch (err) {
      if (!LOCK_IN_FLUX.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
      const holder = lockHolder();
      if (holder && !pidAlive(holder)) {
        try {
          fs.rmSync(LOCK, { force: true });
        } catch (rmErr) {
          if (!LOCK_IN_FLUX.has((rmErr as NodeJS.ErrnoException).code ?? '')) throw rmErr;
        }
        continue;
      }
      // eslint-disable-next-line no-restricted-syntax -- half an hour of a live holder: a hang, never a slow PC
      if (Date.now() > deadline) throw new Error(`${LOCK} is held by process ${holder}`);
      sleep(holder === null ? 10 : 100);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(LOCK, { force: true });
  }
}

function writeAtomic(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function build(): void {
  const ts = createRequire(path.join(SERVER_DIR, 'package.json'))('typescript') as Ts;
  const parsed = ts.getParsedCommandLineOfConfigFile(
    path.join(SERVER_DIR, 'tsconfig.json'),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (d) => {
        throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
      },
    },
  );
  if (!parsed) throw new Error('tsconfig.json could not be read');
  const options = parsed.options;
  const salt = JSON.stringify([BUILD_FORMAT, ts.version, options]);
  let manifest: Record<string, string> = {};
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as Record<string, string>;
  } catch {
    manifest = {};
  }
  const srcDir = path.join(SERVER_DIR, 'src');
  const next: Record<string, string> = {};
  for (const file of listSources(srcDir)) {
    const source = fs.readFileSync(file, 'utf8');
    const rel = path.relative(srcDir, file).replace(/\.ts$/, '.js');
    const hash = crypto.createHash('sha1').update(salt).update(source).digest('hex');
    next[rel] = hash;
    const out = path.join(TEST_BUILD_DIR, rel);
    if (manifest[rel] === hash && fs.existsSync(out)) continue;
    const { outputText } = ts.transpileModule(source, { compilerOptions: options, fileName: file });
    writeAtomic(out, outputText);
  }
  for (const rel of Object.keys(manifest)) {
    if (!(rel in next)) fs.rmSync(path.join(TEST_BUILD_DIR, rel), { force: true });
  }
  writeAtomic(MANIFEST, JSON.stringify(next));
}

/** Brings `dist-test/` up to date with `src/` (once per process) and returns it. */
export function ensureTestBuild(): string {
  if (!built) {
    fs.mkdirSync(TEST_BUILD_DIR, { recursive: true });
    withLock(build);
    built = true;
  }
  return TEST_BUILD_DIR;
}

/** The file of a server entry point (`index`, `cli`) in the test build, for `node <file>`. */
export function serverEntry(name: 'index' | 'cli'): string {
  return path.join(ensureTestBuild(), `${name}.js`);
}
