/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { get } from 'svelte/store';
import { describe, expect, it, vi } from 'vitest';
import { createStaleBuild, isModuleLoadError } from './stale-build';

const chromeError = new TypeError(
  'Failed to fetch dynamically imported module: http://192.168.1.5:3080/_app/immutable/chunks/pE9qlSxM.js'
);

describe('isModuleLoadError', () => {
  it("knows each browser's message", () => {
    expect(isModuleLoadError(chromeError)).toBe(true);
    expect(isModuleLoadError(new TypeError('error loading dynamically imported module: x'))).toBe(
      true
    );
    expect(isModuleLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isModuleLoadError(new Error('Unable to preload CSS for /_app/x.css'))).toBe(true);
  });

  it('leaves other errors alone', () => {
    expect(isModuleLoadError(new Error('AnkiConnect: collection is not available'))).toBe(false);
    expect(isModuleLoadError(undefined)).toBe(false);
  });
});

describe('createStaleBuild', () => {
  it('shows the notice when the server has another version', async () => {
    const checker = createStaleBuild({ pageVersion: '1', serverVersion: async () => '2' });
    expect(await checker.check(chromeError)).toBe(true);
    expect(get(checker.stale)).toBe(true);
  });

  it('is no update when the server has the same version (a network failure)', async () => {
    const checker = createStaleBuild({ pageVersion: '1', serverVersion: async () => '1' });
    expect(await checker.check(chromeError)).toBe(false);
    expect(get(checker.stale)).toBe(false);
  });

  it('is no update when the server cannot be reached', async () => {
    const checker = createStaleBuild({
      pageVersion: '1',
      serverVersion: async () => {
        throw new TypeError('Failed to fetch');
      }
    });
    expect(await checker.check(chromeError)).toBe(false);
    expect(get(checker.stale)).toBe(false);
  });

  it('asks the server only for failed loads, and once it knows, not again', async () => {
    const serverVersion = vi.fn(async () => '2');
    const checker = createStaleBuild({ pageVersion: '1', serverVersion });
    expect(await checker.check(new Error('something else'))).toBe(false);
    expect(serverVersion).not.toHaveBeenCalled();
    await checker.check(chromeError);
    await checker.check(chromeError);
    expect(serverVersion).toHaveBeenCalledTimes(1);
  });

  it('stays hidden after ✕ but still answers true', async () => {
    const checker = createStaleBuild({ pageVersion: '1', serverVersion: async () => '2' });
    checker.dismiss();
    expect(await checker.check(chromeError)).toBe(true);
    expect(get(checker.stale)).toBe(false);
  });
});
