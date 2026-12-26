/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Calibre's trash on /cleanup (disk1-paced-deletes.md): its folders, what is due, the deletion's
 * bar with time left, and disk1's state, in plain words.
 */
import { bytesText, etaText, n } from './cleanup-text';

export type TrashMode = 'off' | 'analyse' | 'on';

export interface TrashFolder {
  folder: string;
  entries: number;
  bytes: number;
  due: number;
  dueBytes: number;
  deleted: number;
  freed: number;
  failed: number;
  oldest: number | null;
  confirmedAt: number | null;
  removedAt: number | null;
}

export type ParityState =
  | { state: 'none' }
  | { state: 'running' | 'paused'; action: string | null; percent: number | null };

export interface DiskView {
  pool: string | null;
  lastSyncSeconds: number | null;
  syncingSeconds: number | null;
  behindSeconds: number | null;
  parity: ParityState;
  error: string | null;
}

export interface TrashStatus {
  mode: TrashMode;
  folder: string | null;
  keepDays: number;
  listedAt: number | null;
  listing: { startedAt: number; entries: number; folder: string | null } | null;
  pause: { reason: string; detail: string | null } | null;
  waiting: string | null;
  folders: TrashFolder[];
  run: {
    since: number | null;
    deleted: number;
    freedBytes: number;
    leftBytes: number;
    etaSeconds: number | null;
  };
  failures: { folder: string; name: string; error: string | null }[];
  disk: DiskView;
}

export const TRASH_MODE_LABELS: Record<TrashMode, string> = {
  off: 'Off',
  analyse: 'Preview',
  on: 'On'
};

export const TRASH_HINTS: Record<TrashMode, string> = {
  off: 'Nothing is read or deleted here. Calibre empties its trash itself after its own days, all at once.',
  analyse:
    'The trash is listed (about once a day) and you see what would be deleted; nothing is deleted.',
  on: 'Books in the trash longer than the days below are deleted for good, a few GB at a time at disk1’s pace.'
};

/** A trash folder's name in plain words. */
export function folderName(folder: string): string {
  if (folder === 'b') return 'Removed books';
  if (folder === 'f') return 'Removed formats';
  return `Renamed aside: ${folder}`;
}

function daysAgo(ms: number, now: number): string {
  const d = Math.floor((now - ms) / 86_400_000);
  return d <= 0 ? 'today' : d === 1 ? '1 day ago' : `${n(d)} days ago`;
}

/** One line per folder: what is in it, what is due, what was deleted. */
export function folderLine(f: TrashFolder, keepDays: number, now = Date.now()): string {
  const parts = [`${folderName(f.folder)}: ${n(f.entries)} (${bytesText(f.bytes)})`];
  if (f.folder.startsWith('old-'))
    parts.push(f.confirmedAt ? 'to delete' : 'kept until you choose to delete it');
  else if (f.due) parts.push(`${n(f.due)} older than ${keepDays} days (${bytesText(f.dueBytes)})`);
  else if (f.oldest !== null) parts.push(`oldest removed ${daysAgo(f.oldest, now)}`);
  if (f.deleted) parts.push(`${n(f.deleted)} deleted (${bytesText(f.freed)} freed)`);
  if (f.failed) parts.push(`${n(f.failed)} could not be deleted`);
  if (f.removedAt) parts.push('folder removed');
  return parts.join(' · ');
}

/**
 * The deletion's bar: freed of (freed + due), with the time left at the measured pace. No bar
 * once nothing is left to delete (a full bar would read as if something were running).
 */
export function trashBar(
  s: TrashStatus | null
): { label: string; fraction: number; eta: string | null } | null {
  if (!s || s.mode !== 'on') return null;
  const total = s.run.freedBytes + s.run.leftBytes;
  if (total <= 0 || s.run.leftBytes <= 0) return null;
  return {
    label: `Deleted ${bytesText(s.run.freedBytes)} of ${bytesText(total)}`,
    fraction: Math.min(1, s.run.freedBytes / total),
    eta: s.run.leftBytes > 0 && s.run.etaSeconds !== null ? etaText(s.run.etaSeconds * 1000) : null
  };
}

function secs(s: number): string {
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 120) return `${Math.round(s)} s`;
  return `${Math.round(s / 60)} min`;
}

/** disk1's state in one line ("disk1: last write took 0.3 s · parity check paused at 0.4 %"). */
export function diskLine(d: DiskView | null | undefined): string | null {
  if (!d) return null;
  if (d.error) return `Disk state: ${d.error}`;
  const parts: string[] = [];
  if (d.syncingSeconds !== null && d.syncingSeconds >= 1)
    parts.push(`writing for ${secs(d.syncingSeconds)}`);
  if (d.lastSyncSeconds !== null) parts.push(`last write took ${secs(d.lastSyncSeconds)}`);
  const p = d.parity;
  if (p.state !== 'none') {
    const pct =
      p.percent !== null
        ? ` at ${p.percent < 1 ? p.percent.toFixed(1) : Math.floor(p.percent)} %`
        : '';
    parts.push(`parity check ${p.state === 'running' ? 'running' : 'paused'}${pct}`);
  }
  return `${d.pool ?? 'Disk'}: ${parts.join(' · ') || 'idle'}`;
}

/** Entries of b/f due now, and their bytes (the question before On). */
export function dueTotal(s: TrashStatus | null): { entries: number; bytes: number } {
  const f = (s?.folders ?? []).filter((x) => !x.folder.startsWith('old-'));
  return {
    entries: f.reduce((a, x) => a + x.due, 0),
    bytes: f.reduce((a, x) => a + x.dueBytes, 0)
  };
}
