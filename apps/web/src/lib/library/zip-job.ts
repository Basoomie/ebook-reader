/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Follows a file the server is preparing (a ZIP of the selected books, or a metadata file)
 * until its address is ready, then hands the address to the browser's own downloads.
 */

import type { LibraryApi } from './api';
import type { ZipStatus } from './bulk-download';

/** How often the page asks the server how far it is. */
const POLL_MS = 500;

/** Resolves after `ms`, or at once when `signal` aborts. */
export function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

/** A plain link: the server answers with an attachment, so the page stays. */
export function saveLink(href: string) {
  const link = document.createElement('a');
  link.href = href;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export type ReadyFile = Extract<ZipStatus, { state: 'ready' }>;

/** The finished file, or null when `signal` aborted. Throws the server's reason on a failure. */
export async function whenReady(
  api: Pick<LibraryApi, 'zipStatus'>,
  token: string,
  signal: AbortSignal,
  onProgress: (done: number, total: number) => void,
  pollMs = POLL_MS
): Promise<ReadyFile | null> {
  for (;;) {
    await wait(pollMs, signal);
    if (signal.aborted) return null;
    const status = await api.zipStatus(token, { signal });
    if (status.state === 'ready') return status;
    if (status.state !== 'preparing') {
      throw new Error(status.error ?? 'The file could not be prepared.');
    }
    onProgress(status.done, status.total);
  }
}

/** "A, B, C, D, E and 12 more." */
export function listTitles(titles: string[]): string {
  const shown = titles.slice(0, 5).join(', ');
  return titles.length > 5 ? `${shown} and ${titles.length - 5} more.` : `${shown}.`;
}
