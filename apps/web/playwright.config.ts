/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { defineConfig, devices } from '@playwright/test';

// The fresh-install browser test (`pnpm e2e` at the repo root): the built reader and the built
// storage server on an empty database, the way a new person meets them. See e2e/first-run.spec.ts.
const apiPort = Number(process.env.E2E_API_PORT ?? 3912);
const webPort = Number(process.env.E2E_WEB_PORT ?? 4912);
const webOrigin = `http://127.0.0.1:${webPort}`;

// Only a hang reaches these limits: the test waits for what it needs and must never fail because
// the PC is busy (the user, 2026-12-14). Every expect waits up to 55 minutes (Playwright's own
// default is 5 s), the whole test up to 2 hours, each server's start up to 55 minutes (a heavy
// test once took over 5 minutes on a busy PC with no bug, 2026-12-21).
const HANG_MS = 55 * 60_000;

export default defineConfig({
  testDir: 'e2e',
  timeout: 2 * 3_600_000,
  expect: { timeout: HANG_MS },
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: webOrigin,
    trace: 'off',
    // A Chromium other than Playwright's own download (e.g. a preinstalled one).
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {}
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node e2e/start-server.mjs',
      url: `http://127.0.0.1:${apiPort}/api/v1/health`,
      env: { E2E_API_PORT: String(apiPort), E2E_WEB_ORIGIN: webOrigin },
      reuseExistingServer: false,
      timeout: HANG_MS
    },
    {
      command: `npx vite preview --host 127.0.0.1 --port ${webPort} --strictPort`,
      url: `${webOrigin}/`,
      reuseExistingServer: false,
      timeout: HANG_MS
    }
  ]
});
