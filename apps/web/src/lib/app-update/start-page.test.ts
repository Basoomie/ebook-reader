/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** The script of app.html, run against a stand-in page of version 1. */
function savedPage(serverVersion: string | undefined) {
  const html = readFileSync(new URL('../../app.html', import.meta.url), 'utf8');
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1].replace('%sveltekit.version%', '1');
  let failed: () => Promise<void> = async () => {};
  const stored = new Map<string, string>();
  const page = { window: {} as { ttsuStarted?: boolean }, reloads: 0, fail: () => failed() };
  new Function('addEventListener', 'window', 'fetch', 'sessionStorage', 'location', script)(
    (_: string, listener: () => Promise<void>) => (failed = listener),
    page.window,
    async () => {
      if (!serverVersion) throw new TypeError('Failed to fetch');
      return { json: async () => ({ version: serverVersion }) };
    },
    {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v)
    },
    { reload: () => (page.reloads += 1) }
  );
  return page;
}

it('a saved page whose start files an update removed gets the new page once', async () => {
  const old = savedPage('2');
  await old.fail();
  await old.fail();
  expect(old.reloads).toBe(1);
});

it('never reloads the newest page, without the server, or once the reader runs', async () => {
  const running = savedPage('2');
  running.window.ttsuStarted = true;
  for (const page of [savedPage('1'), savedPage(undefined), running]) {
    await page.fail();
    expect(page.reloads).toBe(0);
  }
});
