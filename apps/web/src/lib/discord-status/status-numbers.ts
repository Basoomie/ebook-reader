/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The number settings of the Discord status: their limits (the server's own,
 * discord-status/settings.ts there) and, in words, why a typed number can't be saved. A device
 * reports every `updateSeconds`, so it is forgotten after twice that at the earliest: one late
 * report must not take the status away.
 */
import type { DiscordStatusSettings } from './discord-status-api';

export type StatusNumberKey =
  | 'speedAfterMinutes'
  | 'hideAfterPauseMinutes'
  | 'updateSeconds'
  | 'expireSeconds';

export interface StatusNumber {
  id: string;
  key: StatusNumberKey;
  unit: string;
  min: number;
  max: number;
}

export const STATUS_NUMBERS: StatusNumber[] = [
  { id: 'speed-after', key: 'speedAfterMinutes', unit: 'minutes', min: 0, max: 60 },
  { id: 'pause', key: 'hideAfterPauseMinutes', unit: 'minutes', min: 1, max: 60 },
  { id: 'update', key: 'updateSeconds', unit: 'seconds', min: 15, max: 600 },
  { id: 'expire', key: 'expireSeconds', unit: 'seconds', min: 30, max: 3600 }
];

type Numbers = Pick<DiscordStatusSettings, StatusNumberKey>;

/** What can be saved now, with the other settings as they are. */
export function allowedRange(n: StatusNumber, now: Numbers): { min: number; max: number } {
  if (n.key === 'expireSeconds') return { min: Math.max(n.min, now.updateSeconds * 2), max: n.max };
  if (n.key === 'updateSeconds')
    return { min: n.min, max: Math.min(n.max, Math.floor(now.expireSeconds / 2)) };
  return { min: n.min, max: n.max };
}

/** Why the typed number can't be saved, or '' when it can. */
export function whyNotSaved(n: StatusNumber, typed: string, now: Numbers): string {
  const value = Number(typed);
  const { min, max } = allowedRange(n, now);
  if (!typed.trim() || !Number.isInteger(value) || value < n.min || value > n.max)
    return `Not saved: use a whole number from ${min} to ${max}.`;
  if (value < min)
    return `Not saved yet: use at least ${min}, twice “Update every” (${now.updateSeconds}). To keep ${value}, set “Update every” to ${Math.floor(value / 2)} or less.`;
  if (value > max)
    return `Not saved yet: use at most ${max}, half of “Forget a silent device after” (${now.expireSeconds}). To keep ${value}, set that one to ${value * 2} or more.`;
  return '';
}
