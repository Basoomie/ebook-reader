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
  await expect(page.getByLabel('Pairing code')).toBeHidden();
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

  await page.goto('/settings?tab=setup');
  // To do opens first: only what stops a feature in use, one card per thing to set up.
  await expect(page.getByTestId('setup-todo')).toBeVisible();
  // The Setup tab shows that something needs setting up.
  await expect(page.getByTestId('settings-tab-setup-badge').first()).toHaveText(/^[1-9]\d*$/);
  await expect(page.getByTestId('setup-summary')).toContainText('before everything you use works');
  // The badge, the To do count and the heading give the same number.
  const steps = (await page.getByTestId('settings-tab-setup-badge').first().textContent())?.trim();
  await expect(page.getByTestId('setup-tab-todo')).toContainText(`To do ${steps}`);
  await expect(page.getByTestId('setup-summary')).toContainText(`${steps} step`);
  // No Calibre folder: the reader has nothing to show; the card says where to set it, in the
  // words agreed in the mock, with the line to copy.
  const calibre = page.getByTestId('setup-step-calibre');
  await expect(calibre).toContainText('Tell the server where your Calibre libraries are');
  await calibre.getByRole('button', { name: 'Show me how' }).click();
  await expect(page.getByTestId('setup-how-calibre')).toContainText('CALIBRE_DIR=/calibre');
  // Everything AI needs is one card, with its checklist, unlocking every feature that needs it.
  const ai = page.getByTestId('setup-step-ai');
  await expect(ai).toHaveCount(1);
  await expect(ai).toContainText('Book summaries');
  await expect(ai.getByTestId('setup-missing-ai-limit')).toHaveCount(1);
  await expect(page.getByTestId('setup-missing-ai-limit')).toHaveCount(1);
  // Every feature's state was read (a rule that fails says “can’t be read”).
  await expect(page.getByTestId('settings-section-setup')).not.toContainText('can’t be read');
  const links = async () =>
    (
      await page
        .locator('[data-testid="settings-section-setup"] a[href]')
        .evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute('href') ?? ''))
    ).filter((h) => h.includes('#'));
  const hrefs = new Set(await links());

  // Features: every feature, each with its checklist.
  await page.getByTestId('setup-tab-features').click();
  await expect(page.getByTestId('setup-feature-libraries-state')).toHaveText('Needs you');
  await expect(page.getByTestId('setup-feature-cleanup-state')).toHaveText('Not turned on');
  for (const row of await page.locator('[data-testid^="setup-feature-"] > button').all())
    await row.click();
  for (const h of await links()) hrefs.add(h);

  // Every stored key is listed with its state; none is saved on a fresh install.
  await page.getByTestId('setup-tab-keys').click();
  const keys = page.locator('[data-testid^="setup-key-"][data-testid$="-state"]');
  expect(await keys.count()).toBe(7);
  for (const text of await keys.allTextContents()) expect(text).not.toMatch(/^Works/);
  for (const h of await links()) hrefs.add(h);

  // Every link on Setup opens the exact control it names.
  expect(hrefs.size).toBeGreaterThan(15);
  test.info().annotations.push({ type: 'links checked', description: String(hrefs.size) });
  let prev = '';
  for (const href of hrefs) {
    await page.goto(href);
    const why = `${href} (after ${prev})`;
    prev = href;
    const id = decodeURIComponent(href.slice(href.indexOf('#') + 1));
    const target = page.locator(`[id="${id}"]`);
    await expect(target, why).toBeVisible();
    await expect(target, why).toBeInViewport();
  }
});

test('a link from Setup highlights the setting it opens', async ({ page }) => {
  await connect(page);
  await page.goto('/settings?tab=setup');
  await page.getByTestId('setup-tab-keys').click();
  const row = page.getByTestId('setup-key-discordWebhookUrl');
  await expect(row).toBeVisible();
  const link = row.getByRole('link').first();
  const href = (await link.getAttribute('href')) ?? '';
  await link.click();
  const id = href.slice(href.indexOf('#') + 1);
  // A Settings row flashes as a search result does (other pages mark the control they open).
  await expect(page.locator(`[id="${id}"]`)).toHaveClass(/s-flash/);
});

// Given Setup is open with a key saved but never checked, when the person clicks its Open, then
// the keys show; Back returns to the list, and Open works again however often it is clicked.
test('Open on a To do card shows the keys, every time it is clicked', async ({ page }) => {
  await connect(page);
  await page.route('**/api/v1/readiness', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const feature = body.features[0];
    feature.inUse = true;
    feature.ready = false;
    feature.needed = [
      { id: 'abs-check', text: 'Check the key.', href: '/settings?tab=setup#keys' },
      ...feature.needed
    ];
    await route.fulfill({ response, json: body });
  });
  await page.goto('/settings?tab=setup');
  const link = page.getByTestId('setup-todo').locator('a[href$="tab=setup#keys"]').first();
  await link.click();
  await expect(page.getByTestId('setup-keys')).toBeInViewport();
  await page.goBack();
  await expect(page.getByTestId('setup-todo')).toBeVisible();
  await link.click();
  await expect(page.getByTestId('setup-keys')).toBeInViewport();
  // The address already names the keys: the same link must still open them.
  await page.getByTestId('setup-tab-todo').click();
  await link.click();
  await expect(page.getByTestId('setup-keys')).toBeInViewport();
  // Back from a link to another Settings tab shows Setup again.
  await page.goto('/settings?tab=setup');
  await page.getByTestId('setup-tab-keys').click();
  await page.getByTestId('setup-key-discordWebhookUrl').getByRole('link').first().click();
  await expect(page.getByTestId('settings-section-setup')).toBeHidden();
  await page.goBack();
  await expect(page.getByTestId('settings-section-setup')).toBeVisible();
});
