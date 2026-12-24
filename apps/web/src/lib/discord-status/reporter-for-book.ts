/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { randomId } from '$lib/functions/secure-context';
import { NowReadingReporter, type NowReadingDeps } from './now-reading';
import { discordStatusOn$ } from './settings';

type BookDeps = Pick<NowReadingDeps, 'book' | 'send'>;

/** The reporter of one open book, for both readers. The sync code loads at the first report. */
export function reporterForBook(
  localId: number,
  title: string,
  warn: (message: string) => void
): NowReadingReporter {
  let made: BookDeps | null = null;
  const load = async () =>
    (made ??= (await import('$lib/sync/sync-service')).nowReadingDeps(localId, title));
  return new NowReadingReporter({
    on: () => discordStatusOn$.getValue(),
    book: async () => (await load()).book(),
    // At once when it can be: a page that is closing runs nothing that waits.
    send: (report) => (made ? made.send(report) : load().then((deps) => deps.send(report))),
    now: () => Date.now(),
    visit: randomId(),
    warn
  });
}
