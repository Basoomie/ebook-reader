/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import {
  listingsOnCopy,
  rdbSeriesOnCopy,
  seriesLinksOnCopy,
  wrongVolumeOnCopy
} from '$lib/confirm/confirm-copy';
import { describe, expect, it } from 'vitest';
import { waitingLookLine } from './empty-look-text';
import { linksSpotLine } from './links-text';
import { listingsSpotLine } from './listings-text';
import { rdbSpotLine } from './rdb-series-text';
import { slSpotLine } from './series-links-text';
import { sidSpotLine } from './shared-ids-text';
import { wvSpotLine } from './wrong-volume-text';

/** Only what a spot line reads when no spot check was drawn. */
const card = (o: {
  mode?: string;
  emptyLook?: boolean;
  proposed?: number;
  held?: number;
  noepub?: number;
  phase?: string;
}) =>
  ({
    mode: o.mode ?? 'analyse',
    emptyLook: o.emptyLook,
    spot: { size: 0, right: 0, wrong: 0, open: 0, passed: false },
    spotPassed: false,
    progress: {
      phase: o.phase ?? 'done',
      propose: { proposed: o.proposed ?? 0, held: o.held ?? 0, noepub: o.noepub ?? 0 }
    }
  }) as never;

const LINES = { linksSpotLine, listingsSpotLine, rdbSpotLine, slSpotLine, sidSpotLine, wvSpotLine };

describe('the repair cards: a look that lists nothing (2026-12-22)', () => {
  for (const [name, line] of Object.entries(LINES))
    it(`${name}: says On can be switched on, then that there was nothing to check`, () => {
      expect(line(card({ emptyLook: true }))).toMatch(/nothing to check: On can be switched on\.$/);
      expect(line(card({ emptyLook: true, mode: 'on' }))).toMatch(
        /so there was nothing to check\.$/
      );
      // A look whose changes wait: On stays off, and the card says what it waits for.
      expect(line(card({ held: 3 }))).toBe(
        'On needs a look that lists the changes that wait: run “Run again over every book” once what they wait for is written, then do your check of it.'
      );
      // A look still going, or one with nothing at all from an older server: no line.
      expect(line(card({ held: 3, phase: 'propose' }))).toBe('');
      expect(line(card({}))).toBe('');
    });

  it('counts a book waiting for an EPUB as waiting', () => {
    expect(waitingLookLine({ phase: 'done', propose: { proposed: 0, noepub: 1 } })).not.toBe('');
    expect(waitingLookLine({ phase: 'done', propose: { proposed: 2, held: 1 } })).toBe('');
  });

  it('asks before On in words that fit a look that left nothing', () => {
    for (const copy of [listingsOnCopy, rdbSeriesOnCopy, seriesLinksOnCopy, wrongVolumeOnCopy]) {
      expect(copy(0).message[0]).toBe(
        'This look left nothing to write, so nothing is written now.'
      );
      expect(copy(0).message[1]).toMatch(/^From now on each daily (run|pass) /);
      expect(copy(0).confirmLabel).toBe('Switch it On');
      expect(copy(3).message[0]).toMatch(/^3 books /);
    }
  });
});
