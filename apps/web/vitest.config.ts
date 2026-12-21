/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { defineConfig } from 'vitest/config';
import { sveltekit } from '@sveltejs/kit/vite';

const RPC_LIMIT = new URL('../../tools/vitest-rpc-limit.mjs', import.meta.url).href;

export default defineConfig({
  plugins: [sveltekit()],
  test: {
    // Tests install their own DOM through $lib/server/epub/node-dom, so they run the
    // exact Node code path a server-side job would use.
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    // One temp folder per run, deleted at the end (the tests' temp folders used to pile up).
    // The storage server, transpiled once before any test file starts it (the two-devices tests),
    // so test files never build it in parallel inside their own time limits.
    globalSetup: [
      '../../tools/vitest-temp-dir.mjs',
      '../storage-server/tests/helpers/test-build-setup.ts'
    ],
    // Only a hang reaches these: a test waits for what it needs, never a fixed time, and must not
    // fail because the PC is busy (storage-server tests/helpers/wait.ts; the user, 2026-12-14).
    testTimeout: 3_600_000,
    hookTimeout: 3_600_000,
    // Vitest's own 60 s limit on its workers' calls to it, raised to an hour (tools/vitest-rpc-limit.mjs).
    poolOptions: { forks: { execArgv: ['--import', RPC_LIMIT] } }
  }
});
