/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * "Jobs outside the daily run" on the cleanup page: where each job stands, in the few words at
 * the right of its row (the prototype's `v.work ? "working · N %" : v.state`). Pure: each job's
 * own status in, text out; the same words its panel shows under "Where it stands".
 */
import { LibraryApiError } from '$lib/library/api';
import type { OcrBulkStatus } from '$lib/ocr/ocr-text';
import { n } from './cleanup-text';
import { barFraction, formatsState, type FormatsStatus } from './formats-text';
import { seriesPairsState, type SeriesPairsStatus } from './series-pairs-text';

const working = (fraction: number) => `working · ${Math.floor(fraction * 100)} %`;

/** "Series under two names": its error, "Off", "Done · 369 pairs looked at" or "working · 40 %". */
export function seriesPairsJob(s: SeriesPairsStatus): string {
  const p = s.progress;
  if (p.error) return p.error;
  if (s.mode !== 'off' && p.phase !== 'done' && s.bar && s.bar.total > 0)
    return working(Math.min(1, s.bar.done / s.bar.total));
  return seriesPairsState(s);
}

/**
 * "Books without an EPUB": its error, "paused", "working · 40 %" while a phase works (the bars
 * stay filled once it is Off or done, and waiting for the user's check is not working), else its
 * panel's line ("Done · 669 books written", "Off").
 */
export function formatsJob(s: FormatsStatus): string {
  const p = s.progress;
  if (p.error) return p.error;
  if (s.mode !== 'off' && s.pausedReason) return 'paused';
  const bar = s.bars.find((b) => b.phase === p.phase);
  if (s.mode !== 'off' && p.phase !== 'done' && p.phase !== 'spot' && bar)
    return working(barFraction(bar));
  return formatsState(s);
}

/** The near copies of "Books without an EPUB" that wait for the user (tile, tag and panel). */
export function formatsWaiting(s: FormatsStatus): number {
  return Object.entries(s.counts?.proposals ?? {})
    .filter(([k]) => k.startsWith('fold:review:proposed'))
    .reduce((a, [, v]) => a + v, 0);
}

/**
 * The server answered that reading the text of pages is off there (503 `ocr_off`: work on the PC
 * is not set up on it): the job's row reads "Off" and its panel says so.
 */
export function isOcrOff(err: unknown): boolean {
  return err instanceof LibraryApiError && err.code === 'ocr_off';
}
export const OCR_OFF = 'Off';
/** What the panel says then (the words of Settings › Setup for the same thing). */
export const OCR_OFF_WHY =
  'Reading the text of pages is off on this server: work on the PC is off (no audiobooks folder).';
/** Where that is set: Settings › Audiobooks, the audiobooks folder. */
export const OCR_OFF_HREF = '/settings?tab=audiobooks#s-audio-folder';

/** "Text from the pages": the switch's word and its main figure, "Off · 65 books to read". */
export function ocrState(s: OcrBulkStatus): string {
  return [
    s.mode !== 'on' ? 'Off' : s.paused ? 'Paused' : 'On',
    s.mode === 'on' && s.counts.done > 0 ? `${n(s.counts.done)} read` : '',
    s.counts.toRead > 0
      ? `${n(s.counts.toRead)} ${s.counts.toRead === 1 ? 'book' : 'books'} to read`
      : 'nothing to read'
  ]
    .filter(Boolean)
    .join(' · ');
}
