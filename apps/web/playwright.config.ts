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

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  workers: 1,
  reporter: process.env.CI ? 'github' : 'list',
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
      timeout: 120_000
    },
    {
      command: `npx vite preview --host 127.0.0.1 --port ${webPort} --strictPort`,
      url: `${webOrigin}/`,
      reuseExistingServer: false,
      timeout: 60_000
    }
  ]
});
