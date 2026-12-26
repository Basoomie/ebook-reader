/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The cleanup quarantine on /cleanup (quarantine-trim.md): what it holds, what is due, why the
 * rest stays, and the deletion's bar with time left, in plain words.
 */
import { bytesText, etaText, n } from './cleanup-text';
import type { DiskView, TrashMode } from './trash-text';

export interface QuarantineStatus {
  mode: TrashMode;
  keepDays: number;
  listedAt: number | null;
  listing: { startedAt: number; folders: number } | null;
  pause: { reason: string; detail: string | null } | null;
  waiting: string | null;
  folders: number;
  bytes: number;
  due: { folders: number; bytes: number };
  kept: { reason: string; words: string; folders: number; bytes: number }[];
  nextDueAt: number | null;
  deleted: { folders: number; freedBytes: number };
  run: {
    since: number | null;
    deleted: number;
    freedBytes: number;
    leftBytes: number;
    etaSeconds: number | null;
  };
  failures: { name: string; error: string | null }[];
  disk: DiskView;
}

export const QUARANTINE_HINTS: Record<TrashMode, string> = {
  off: 'Nothing is read or deleted here. Every batch keeps its folder in the quarantine for good.',
  analyse:
    'The quarantine is listed (about once a day) and you see what would be deleted; nothing is deleted.',
  on: 'Folders of batches finished longer ago than the days below are deleted for good, a few GB at a time at disk1’s pace.'
};

/** What the quarantine holds now, in one line. */
export function holdsLine(s: QuarantineStatus): string {
  return `${n(s.folders)} batch folders (${bytesText(s.bytes)})`;
}

/** What is due now, or when the next folder will be. */
export function dueLine(s: QuarantineStatus, now = Date.now()): string {
  if (s.due.folders > 0)
    return `${n(s.due.folders)} from batches finished more than ${s.keepDays} days ago (${bytesText(s.due.bytes)})`;
  if (s.nextDueAt !== null) {
    const d = Math.max(0, Math.ceil((s.nextDueAt - now) / 86_400_000));
    return `None due yet: the next one in ${d <= 1 ? '1 day' : `${n(d)} days`}`;
  }
  return 'None due';
}

/** Why the other folders stay, one line each. */
export function keptLines(s: QuarantineStatus): string[] {
  return s.kept.map((k) => `${n(k.folders)} kept (${bytesText(k.bytes)}): ${k.words}`);
}

/**
 * The deletion's bar: freed of (freed + due), with the time left at the measured pace. No bar
 * once nothing is left to delete (a full bar would read as if something were running).
 */
export function quarantineBar(
  s: QuarantineStatus | null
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
