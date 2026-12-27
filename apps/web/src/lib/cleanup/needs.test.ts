/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { CleanupApi, CleanupLibrarySummary } from './cleanup-api';
import { libraryLine, needsOf } from './needs';

const library = {
  id: 'jp',
  name: 'japanese-library',
  primary: true,
  rules: { stages: [2, 3, 4, 5], passes: true, arrivals: true }
} as unknown as CleanupLibrarySummary;

/** A client whose every list holds `counts[name]` rows; a name left out fails, as a server error would. */
function fakeApi(counts: Record<string, number>): CleanupApi {
  const list = (name: string) => () =>
    name in counts ? Promise.resolve({ total: counts[name] }) : Promise.reject(new Error('down'));
  return {
    stage3Pairs: list('s3'),
    moveHeld: list('mv'),
    langMoveReview: list('lm'),
    sharedIdsEditions: list('sid'),
    seriesPairs: () => Promise.resolve({ progress: { counts: { review: counts.sp ?? 0 } } }),
    formats: () =>
      'fm' in counts
        ? Promise.resolve({ counts: { proposals: { 'fold:review:proposed': counts.fm } } })
        : Promise.reject(new Error('down'))
  } as unknown as CleanupApi;
}

describe('what waits for the user', () => {
  it('lists only the questions that have something, each saying what stays meanwhile', async () => {
    const api = fakeApi({ s3: 4, mv: 0, lm: 2, sid: 0, fm: 0 });
    const needs = await needsOf(api, library, api, 3);
    expect(needs.map((x) => [x.step, x.count, x.title])).toEqual([
      ['compare', 3, 'New books to look at'],
      ['s3', 4, 'Same text: which copy stays?'],
      ['lm', 2, 'Books that may be English']
    ]);
    expect(needs[0].until).toBe('Until you decide, they are not added.');
    expect(needs[2].until).toBe('Until you decide, they stay in this library.');
  });

  it('counts the near copies as their own panel does, and takes the jobs’ status when given', async () => {
    const api = fakeApi({ s3: 0, mv: 0, lm: 0, sid: 0, fm: 7 });
    expect((await needsOf(api, library, api, 0)).map((x) => [x.step, x.count])).toEqual([
      ['fm', 7]
    ]);
    const given = {
      sp: { progress: { counts: { review: 2 } } },
      fm: { counts: { proposals: { 'fold:review:proposed': 3, 'fold:auto:proposed': 9 } } }
    } as never;
    expect((await needsOf(api, library, api, 0, given)).map((x) => [x.step, x.count])).toEqual([
      ['sp', 2],
      ['fm', 3]
    ]);
  });

  it('counts a list that can’t be read as none', async () => {
    const api = fakeApi({});
    expect(await needsOf(api, library, api, 0)).toEqual([]);
  });

  it('says a library’s state in one line', () => {
    expect(libraryLine(55472, { running: true, stopped: 1, questions: 4 })).toBe(
      '55,472 books · running now · 1 stopped · 4 questions'
    );
    expect(libraryLine(1, undefined)).toBe('1 book');
  });
});
