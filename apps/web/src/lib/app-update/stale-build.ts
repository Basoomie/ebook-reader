/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writable, type Readable } from 'svelte/store';

/**
 * A page left open across a deploy (plain http: no service worker keeps the old
 * files). Every build gives the app's code files new names and the server keeps
 * only the newest, so the first part of the app such a page loads later fails with
 * "Failed to fetch dynamically imported module". The same message comes when the
 * server can't be reached, so a failed load counts as an update only when the
 * server's version.json names another version than this page's.
 *
 * Imported statically (never lazily): it must work when lazy loading doesn't.
 */

export interface StaleBuildEnv {
  /** This page's version (`version` from `$app/environment`). */
  pageVersion: string;
  /** The server's current version, or undefined when it can't be read. */
  serverVersion: () => Promise<string | undefined>;
}

/** The browsers' messages for a code file that couldn't be loaded. */
const MODULE_LOAD_MESSAGES = [
  'failed to fetch dynamically imported module', // Chrome, Edge
  'error loading dynamically imported module', // Firefox
  'importing a module script failed', // Safari
  'unable to preload css' // Vite's preload of a lazy part's styles
];

export function isModuleLoadError(error: unknown): boolean {
  const message = String((error as Error | undefined)?.message ?? error ?? '').toLowerCase();
  return MODULE_LOAD_MESSAGES.some((text) => message.includes(text));
}

export interface StaleBuild {
  /** True while the "Reload" notice should show. */
  stale: Readable<boolean>;
  /**
   * For a caught error: true when it is a failed load and the server has a newer
   * version (the notice then shows). Never throws.
   */
  check: (error: unknown) => Promise<boolean>;
  dismiss: () => void;
}

export function createStaleBuild(env: StaleBuildEnv): StaleBuild {
  const stale = writable(false);
  let known = false;
  let dismissed = false;
  let asking: Promise<boolean> | undefined;

  async function ask(): Promise<boolean> {
    try {
      const serverVersion = await env.serverVersion();
      return !!serverVersion && serverVersion !== env.pageVersion;
    } catch {
      return false;
    }
  }

  async function check(error: unknown): Promise<boolean> {
    if (!isModuleLoadError(error)) return false;
    if (known) return true;

    asking ??= ask().finally(() => (asking = undefined));
    const isStale = await asking;
    if (isStale) {
      known = true;
      if (!dismissed) stale.set(true);
    }
    return isStale;
  }

  function dismiss() {
    dismissed = true;
    stale.set(false);
  }

  return { stale: { subscribe: stale.subscribe }, check, dismiss };
}

let shared: StaleBuild | undefined;

/** The page's one checker; reads `<base>/_app/version.json` past every cache. */
export function staleBuild(pageVersion: string, base = ''): StaleBuild {
  shared ??= createStaleBuild({
    pageVersion,
    serverVersion: async () => {
      const response = await fetch(`${base}/_app/version.json`, { cache: 'no-store' });
      if (!response.ok) return undefined;
      const value = ((await response.json()) as { version?: unknown } | null)?.version;
      return typeof value === 'string' ? value : undefined;
    }
  });
  return shared;
}

/** Failed loads nobody caught (Vite's preload event, unhandled rejections). */
export function watchStaleBuild(checker: StaleBuild): () => void {
  const onPreloadError = (event: Event) => {
    void checker.check((event as Event & { payload?: unknown }).payload);
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    void checker.check(event.reason);
  };
  // The reader has started: from here this notice asks, not app.html's reload.
  (window as { ttsuStarted?: boolean }).ttsuStarted = true;
  window.addEventListener('vite:preloadError', onPreloadError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('vite:preloadError', onPreloadError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
