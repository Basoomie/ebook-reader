/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Given a fresh install (empty database, no Calibre folder, no keys) and a new device,
// when the person opens Settings › Setup, then it says the device isn't connected and where to
// connect; once connected, it lists what each feature they use still needs, every stored key
// with its state and a Check, and every link on it opens the exact setting it names.

const here = path.dirname(fileURLToPath(import.meta.url));
const apiUrl = `http://127.0.0.1:${process.env.E2E_API_PORT ?? 3912}`;
const token = () => readFileSync(path.join(here, '.e2e-token'), 'utf8').trim();

async function connect(page: Page) {
  await page.goto('/library');
  await page.getByLabel('Server address').fill(apiUrl);
  await page.getByLabel('Pairing code').fill(token());
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByLabel('Pairing code')).toBeHidden({ timeout: 30_000 });
}

test('a new device: Setup says where to connect', async ({ page }) => {
  await page.goto('/settings?tab=setup');
  const notice = page.getByTestId('setup-not-connected');
  await expect(notice).toBeVisible();
  await notice.getByRole('link', { name: 'Library' }).click();
  await expect(page.getByLabel('Pairing code')).toBeVisible();
});

test('connected to a fresh server: Setup lists what is missing, and every link lands on its setting', async ({
  page
}) => {
  await connect(page);

  // The menu shows that something needs setting up.
  await page.getByTestId('app-menu-button').filter({ visible: true }).first().click();
  await expect(
    page.getByTestId('app-menu-setup-badge').filter({ visible: true }).first()
  ).toHaveText(/^[1-9]\d*$/);
  await page.keyboard.press('Escape');

  await page.goto('/settings?tab=setup');
  await expect(page.getByTestId('setup-features')).toBeVisible();
  await expect(page.getByTestId('setup-summary')).toContainText('not ready');
  // No Calibre folder: the reader has nothing to show, and says which setting is missing.
  await expect(page.getByTestId('setup-feature-libraries-state')).toHaveText('Not ready');
  await expect(page.getByTestId('setup-missing-calibre-dir')).toContainText('CALIBRE_DIR');
  // Every feature's state was read (a rule that fails says “can’t be read”).
  await expect(page.getByTestId('setup-features')).not.toContainText('can’t be read');

  // Every stored key is listed with its state; none is saved on a fresh install.
  const keys = page.locator('[data-testid^="setup-key-"][data-testid$="-state"]');
  expect(await keys.count()).toBe(7);
  for (const text of await keys.allTextContents()) expect(text).not.toMatch(/^Works/);

  // Every link on Setup (with every setting shown) opens the exact control it names.
  await page.getByTestId('setup-show-all').click();
  const hrefs = new Set(
    (
      await page
        .locator('[data-testid="settings-section-setup"] a[href]')
        .evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''))
    ).filter((h) => h.includes('#'))
  );
  expect(hrefs.size).toBeGreaterThan(40);
  test.info().annotations.push({ type: 'links checked', description: String(hrefs.size) });
  let prev = '';
  for (const href of hrefs) {
    await page.goto(href);
    const why = `${href} (after ${prev})`;
    prev = href;
    const id = decodeURIComponent(href.slice(href.indexOf('#') + 1));
    const target = page.locator(`[id="${id}"]`);
    await expect(target, why).toBeVisible({ timeout: 20_000 });
    await expect(target, why).toBeInViewport();
  }
});

test('a link from Setup highlights the setting it opens', async ({ page }) => {
  await connect(page);
  await page.goto('/settings?tab=setup');
  const row = page.getByTestId('setup-key-discordWebhookUrl');
  await expect(row).toBeVisible();
  const link = row.getByRole('link').first();
  const href = (await link.getAttribute('href')) ?? '';
  await link.click();
  const id = href.slice(href.indexOf('#') + 1);
  // A Settings row flashes as a search result does (other pages mark the control they open).
  await expect(page.locator(`[id="${id}"]`)).toHaveClass(/s-flash/);
});
