import path from 'path';
import { defineConfig } from 'vitest/config';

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
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
