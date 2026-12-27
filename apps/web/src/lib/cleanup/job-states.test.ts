/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { OcrBulkStatus } from '$lib/ocr/ocr-text';
import type { FormatsStatus } from './formats-text';
import { LibraryApiError } from '$lib/library/api';
import { formatsJob, formatsWaiting, isOcrOff, ocrState, seriesPairsJob } from './job-states';
import type { SeriesPairsStatus } from './series-pairs-text';

const pairs = (over: object) =>
  ({
    mode: 'on',
    progress: { phase: 'signals', error: null },
    bar: null,
    ...over
  }) as unknown as SeriesPairsStatus;
const formats = (over: object) =>
  ({
    mode: 'on',
    pausedReason: null,
    progress: { phase: 'read', error: null },
    bars: [],
    counts: { proposals: {} },
    ...over
  }) as unknown as FormatsStatus;

describe('the jobs outside the daily run, as their rows say them', () => {
  it('counts the near copies that wait for the user from every key of that kind', () => {
    const s = formats({
      counts: {
        proposals: {
          'fold:review:proposed': 3,
          'fold:review:proposed:x': 2,
          'fold:auto:proposed': 9
        }
      }
    });
    expect(formatsWaiting(s)).toBe(5);
    expect(formatsWaiting(formats({ counts: undefined }))).toBe(0);
  });

  it('says an error before anything else', () => {
    expect(seriesPairsJob(pairs({ progress: { phase: 'signals', error: 'It broke' } }))).toBe(
      'It broke'
    );
    expect(formatsJob(formats({ progress: { phase: 'read', error: 'It broke' } }))).toBe(
      'It broke'
    );
  });

  it('says how far a working job is, rounded down', () => {
    expect(seriesPairsJob(pairs({ bar: { done: 2, total: 3 } }))).toBe('working · 66 %');
  });

  it('never says a job that is Off works', () => {
    expect(seriesPairsJob(pairs({ mode: 'off', bar: { done: 2, total: 3 } }))).not.toContain(
      'working'
    );
  });

  it('says a pause of the books without an EPUB, but not while it is Off', () => {
    expect(formatsJob(formats({ pausedReason: 'Calibre is away' }))).toBe('paused');
    expect(
      formatsJob(formats({ mode: 'off', pausedReason: 'Calibre is away', counts: undefined }))
    ).not.toBe('paused');
  });

  it('gives the reading of pages its switch and what is left', () => {
    const s = (over: object) =>
      ({
        mode: 'off',
        paused: false,
        counts: { done: 0, toRead: 65 },
        ...over
      }) as unknown as OcrBulkStatus;
    expect(ocrState(s({}))).toBe('Off · 65 books to read');
    expect(ocrState(s({ mode: 'on', counts: { done: 3, toRead: 1 } }))).toBe(
      'On · 3 read · 1 book to read'
    );
    expect(ocrState(s({ mode: 'on', paused: true, counts: { done: 0, toRead: 0 } }))).toBe(
      'Paused · nothing to read'
    );
  });
});

describe('“Text from the pages” on a server that reads no pages', () => {
  it('knows the server’s refusal from any other error', () => {
    expect(isOcrOff(new LibraryApiError('server', 'off', 503, 'ocr_off'))).toBe(true);
    expect(isOcrOff(new LibraryApiError('server', 'down', 503, 'cleanup_off'))).toBe(false);
    expect(isOcrOff(new Error('ocr_off'))).toBe(false);
  });
});
