/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { readingSpeed, totalsOf, type StatEntry } from '$lib/stats/aggregate';
import { addDays } from '$lib/stats/periods';

/**
 * The Overview's "At your pace" line (docs/design/library-overview.md): your reading of the last
 * `days` days, from the Stats page's own totals (tracked time and characters; a manual
 * completion adds no time, so it never raises the speed).
 */
export interface ReadingPace {
  /** Characters an hour (the Stats page's speed). */
  charsPerHour: number;
  /** Reading time a day, averaged over the whole window. */
  secondsPerDay: number;
  /** Characters a day at that speed and time. */
  charsPerDay: number;
}

export function readingPace(
  entries: readonly StatEntry[],
  days: number,
  today: string
): ReadingPace | null {
  const from = addDays(today, -(days - 1));
  const totals = totalsOf(entries, (e) => e.day >= from && e.day <= today);
  if (totals.speedSeconds <= 0 || totals.speedChars <= 0) return null;
  return {
    charsPerHour: readingSpeed(totals),
    secondsPerDay: totals.speedSeconds / days,
    charsPerDay: totals.speedChars / days
  };
}

/** How long a number of characters takes at a pace, in plain words ("about 1,270 years"). */
export function timeToRead(chars: number, pace: ReadingPace): string {
  const days = chars / pace.charsPerDay;
  const years = days / 365;
  if (years >= 1.5) return `about ${Math.round(years).toLocaleString('en-US')} years`;
  if (years >= 0.95) return 'about a year';
  const months = Math.round(days / 30);
  if (months >= 2) return `about ${months} months`;
  const d = Math.max(1, Math.round(days));
  return d === 1 ? 'about a day' : `about ${d} days`;
}
