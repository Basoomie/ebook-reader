/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** The words of "Look for tags in my books" (Library cleanup › Settings; drawing 4, 2026-12-29). */
import { eta, n, type ProgressBar } from './cleanup-text';
import type { TagLookJob, TagLookStatus } from './cleanup-api';

const WORKING = new Set(['queued', 'choose', 'sites', 'ai', 'write', 'stopping']);
export const lookWorking = (job: TagLookJob | null | undefined): boolean =>
  !!job && WORKING.has(job.state);

const books = (count: number) => `${n(count)} ${count === 1 ? 'book' : 'books'}`;

/** An amount of money: "$0.52"; a part of a cent is never shown as nothing. */
export const money = (usd: number): string =>
  usd > 0 && usd < 0.01 ? 'less than $0.01' : `$${usd.toFixed(2)}`;

/** "about $0.52", "less than $0.01", "free". */
export const aboutMoney = (usd: number): string =>
  usd <= 0 ? 'free' : usd < 0.01 ? money(usd) : `about ${money(usd)}`;

/** The window's button. */
export const startText = (usd: number): string => `Find and write the tags for ${aboutMoney(usd)}`;

/** The bar of a look under way, in the cleanup's "Where it stands". */
export function lookBar(job: TagLookJob, now = Date.now()): ProgressBar {
  const what = `Looking for ${job.tags.join(', ')}`;
  const count = `${n(job.done)} of ${books(job.total)}`;
  const part =
    job.state === 'ai'
      ? count
      : job.state === 'write'
        ? `writing ${count}`
        : job.state === 'sites'
          ? 'reading the free sites'
          : job.state === 'stopping'
            ? 'stopping'
            : job.state === 'queued'
              ? 'waiting to start'
              : 'going through your libraries';
  return {
    label: `${what} · ${part}`,
    fraction: job.total > 0 ? Math.min(1, job.done / job.total) : 0,
    eta: job.state === 'stopping' ? null : eta(job.done, job.total, job.partAt, 0, now)
  };
}

/** What a look waits for. */
export const lookWait = (s: TagLookStatus): string =>
  s.job?.note ?? (s.job?.state === 'write' ? (s.wait ?? '') : '');

/**
 * What the last look left to say. A look that wrote has its lines in "Changes made"; one that
 * wrote nothing, left books out or stopped by itself has only this.
 */
export function lookEnd(job: TagLookJob | null): string {
  if (!job || lookWorking(job)) return '';
  const what = `The last look for ${job.tags.join(', ')}`;
  if (job.state === 'stopped' && job.note) return `${what} stopped: ${job.note}`;
  if (job.state === 'stopped') return '';
  const left = job.skipped
    ? `${books(job.skipped)} could not get a tag${job.reasons.length ? ` (${job.reasons.join('; ')})` : ''}.`
    : '';
  if (job.written === 0) return `${what} found no book to give a tag.${left ? ` ${left}` : ''}`;
  return left ? `${what}: ${left}` : '';
}
