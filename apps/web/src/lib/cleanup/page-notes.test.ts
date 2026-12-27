/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { ArrivalsStatus } from './arrivals-text';
import type { CleanupStatus } from './cleanup-api';
import { heldOf, stopsOf } from './page-notes';

const stage = (n: number, pauseReason: string | null = null) => ({
  stage: n,
  name: `Stage ${n}`,
  built: true,
  mode: 'on',
  state: 'idle',
  pauseReason,
  pauseDetail: pauseReason ? 'why' : null,
  pausedAt: null,
  progress: {},
  precision: {},
  updatedAt: 0
});
const status = (over: Record<string, unknown>) =>
  ({
    available: true,
    stages: [1, 2, 3, 4, 5].map((n) => stage(n)),
    ...over
  }) as unknown as CleanupStatus;

describe('what is stopped until the user acts', () => {
  it('is empty when nothing is paused', () => {
    expect(stopsOf(status({}), { pause: null } as ArrivalsStatus)).toEqual([]);
    expect(stopsOf(null, null)).toEqual([]);
    expect(heldOf(status({}))).toEqual({});
  });

  it('lists the run, a stage, a field stopped by hand-resumable causes and a store', () => {
    const s = status({
      stages: [stage(1), stage(2), stage(3, 'failures'), stage(4), stage(5)],
      stage2: {
        fieldPauses: [
          { field: 'authors', reason: 'review_alarm', detail: '625 in review', pausedAt: 0 },
          { field: 'title', reason: 'gate', detail: null, pausedAt: 0 }
        ]
      },
      stage4: {
        fieldPauses: [],
        sites: [
          { site: 'amazon-dp', pausedReason: '8 refusals in a row', queued: 9, leased: 1 },
          { site: 'amazon-search', pausedReason: '8 refusals in a row', queued: 2, leased: 0 },
          { site: 'bookwalker', pausedReason: null, queued: 3, leased: 0 }
        ]
      }
    });
    const stops = stopsOf(s, {
      pause: { reason: 'x', detail: 'The disk is full', at: 0 }
    } as ArrivalsStatus);
    expect(stops.map((x) => [x.key, x.step, x.resume?.kind ?? null])).toEqual([
      ['run', 'run', 'run'],
      ['stage3', 's3', 'stage'],
      ['field2:authors', 's2', 'field'],
      ['site:amazon-dp,amazon-search', 's4', 'sites']
    ]);
    expect(stops[1].title.startsWith('Same text in other files is paused: ')).toBe(true);
    expect(stops[2].title).toBe('Authors are not being written');
    expect(stops[2].resumeLabel).toBe('Resume authors');
    expect(stops[3].title).toBe('Amazon lookups have stopped');
    expect(stops[3].resumeLabel).toBe('Resume Amazon');
    expect(stops[3].detail).toBe('8 refusals in a row. Until you resume, 12 lookups wait.');
    // A field its check holds is no stop: it lifts by itself.
    expect(Object.keys(heldOf(s))).toEqual(['s2']);
  });

  it('offers no Resume where resuming alone would pause again', () => {
    const s = status({
      stages: [stage(1, 'library_changed'), stage(2), stage(3), stage(4), stage(5)]
    });
    const [stop] = stopsOf(s, null);
    expect(stop.resume).toBeNull();
    expect(stop.detail).toContain('run it again over every book');
  });
});
