/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { writable } from 'svelte/store';
import { getLibraryStore } from '$lib/library/library-db';
import { libraryRequestTimeoutSeconds$ } from '$lib/library/settings';
import { SetupApi, type Readiness } from './setup-api';

/**
 * How many features you switched on are not ready (Settings › Setup), for the badge on the
 * menu's Settings item and the Setup tab. null: not known (no library server, or it didn't
 * answer): no badge, never a guess.
 */
export const setupNotReady$ = writable<number | null>(null);

/** Read again at most this often by the menu (Setup itself reads it every time it opens). */
const REFRESH_MS = 5 * 60_000;
let lastAt = 0;
let running: Promise<void> | null = null;

export function noteReadiness(r: Readiness | null): void {
  lastAt = Date.now();
  setupNotReady$.set(r ? r.notReady : null);
}

/** The Setup API for the connected library server, or null when none is connected. */
export async function setupApi(): Promise<SetupApi | null> {
  const connection = await getLibraryStore().getConnection();
  if (!connection) return null;
  const timeout = Math.max(0, Number(libraryRequestTimeoutSeconds$.getValue()) || 0);
  return new SetupApi(connection.serverUrl, connection.token, timeout);
}

/** Reads the count for the badge, unless it was read in the last few minutes. */
export function refreshSetupBadge(force = false): Promise<void> {
  if (!force && Date.now() - lastAt < REFRESH_MS) return Promise.resolve();
  running ??= (async () => {
    try {
      const api = await setupApi();
      noteReadiness(api ? await api.get() : null);
    } catch {
      // An older server without /readiness, or one that is down: no badge.
      noteReadiness(null);
    } finally {
      running = null;
    }
  })();
  return running;
}
