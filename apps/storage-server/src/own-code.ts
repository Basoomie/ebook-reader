/**
 * The file of one of the server's own worker threads or child programs, and how to start it.
 *
 * Built (`dist/` in the container): the `.js` file beside the caller, run as it is.
 * Run from the TypeScript sources (ts-node in development, vitest in tests): the `.ts` file through
 * ts-node, unless TTSU_BUILT_CODE_DIR names a transpiled copy of `src/` (the tests' `dist-test/`,
 * made once per test run by tests/helpers/test-build.ts): then that copy's `.js` file, which starts
 * about three times faster than through ts-node (0.18 s against 0.62 s a thread, measured
 * 2026-12-14), so the tests that start many of them stay quick.
 */
import path from 'path';
import { Worker, type WorkerOptions } from 'worker_threads';

const SRC_DIR = __dirname;

export interface OwnCode {
  /** The file to start. */
  file: string;
  /** Node options a child program needs to run it (ts-node for a `.ts` file). */
  execArgv: string[];
  /** True when the file is TypeScript and needs ts-node. */
  viaTsNode: boolean;
}

/** `name` (no extension) beside `callerFile` (the caller's `__filename`). */
export function ownCode(callerFile: string, name: string): OwnCode {
  const dir = path.dirname(callerFile);
  if (path.extname(callerFile) !== '.ts') {
    return { file: path.join(dir, `${name}.js`), execArgv: [], viaTsNode: false };
  }
  const built = process.env.TTSU_BUILT_CODE_DIR;
  if (built) {
    return {
      file: path.join(built, path.relative(SRC_DIR, dir), `${name}.js`),
      execArgv: [],
      viaTsNode: false,
    };
  }
  return {
    file: path.join(dir, `${name}.ts`),
    execArgv: ['-r', 'ts-node/register/transpile-only'],
    viaTsNode: true,
  };
}

/** Starts `code` as a worker thread. */
export function startOwnWorker(code: OwnCode, options: WorkerOptions = {}): Worker {
  return code.viaTsNode
    ? new Worker(
        `require('ts-node/register/transpile-only'); require(${JSON.stringify(code.file)});`,
        { ...options, eval: true },
      )
    : new Worker(code.file, options);
}
