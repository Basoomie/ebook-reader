import path from 'path';
import { pathToFileURL } from 'url';
import { defineConfig } from 'vitest/config';

const tool = (file: string) => pathToFileURL(path.join(__dirname, '../../tools', file)).href;

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // One temp folder per run, deleted at the end (the tests' temp folders used to pile up).
    globalSetup: ['../../tools/vitest-temp-dir.mjs', './tests/helpers/test-build-setup.ts'],
    // The server's own worker threads and child programs run from that once-built copy, not
    // through ts-node (src/own-code.ts).
    env: { TTSU_BUILT_CODE_DIR: path.join(__dirname, 'dist-test') },
    // Only a hang reaches these: a test waits for what it needs, never a fixed time, and must not
    // fail because the PC is busy (tests/helpers/wait.ts; the user, 2026-12-14).
    testTimeout: 3_600_000,
    hookTimeout: 3_600_000,
    // Vitest's own 60 s limit on its workers' calls to it, raised to an hour (tools/vitest-rpc-limit.mjs),
    // and a free port asked for again when Windows trips over another program's (vitest-free-port.mjs).
    poolOptions: {
      forks: {
        execArgv: [
          '--import',
          tool('vitest-rpc-limit.mjs'),
          '--import',
          tool('vitest-free-port.mjs'),
        ],
      },
    },
  },
});
