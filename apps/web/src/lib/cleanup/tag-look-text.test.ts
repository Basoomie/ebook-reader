/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { CleanupBatch, TagLookJob } from './cleanup-api';
import { batchDid, batchName } from './safety-text';
import { aboutMoney, lookBar, lookEnd, lookWorking, startText } from './tag-look-text';

const NOW = 1_800_000_000_000;
const job = (o: Partial<TagLookJob>): TagLookJob => ({
  id: 1,
  state: 'ai',
  tags: ['A', 'B'],
  scope: 'word',
  startedBy: 'hand',
  done: 0,
  total: 0,
  partAt: null,
  written: 0,
  skipped: 0,
  reasons: [],
  cost: null,
  note: null,
  finishedAt: null,
  ...o
});

describe('looking for tags in the books already there', () => {
  it('a price is never shown as nothing when there is one', () => {
    expect(startText(0.523)).toBe('Find and write the tags for about $0.52');
    expect(aboutMoney(0.004)).toBe('less than $0.01');
    expect(aboutMoney(0)).toBe('free');
  });

  it('the bar: how many books, how much, and the time left', () => {
    const bar = lookBar(job({ done: 150, total: 300, partAt: NOW - 600_000 }), NOW);
    expect(bar).toMatchObject({
      label: 'Looking for A, B · 150 of 300 books',
      fraction: 0.5,
      eta: 'about 10 min left'
    });
    expect(lookBar(job({ state: 'sites' }), NOW).label).toContain('reading the free sites');
    expect(lookBar(job({ state: 'stopping', done: 1, total: 2, partAt: 1 }), NOW).eta).toBeNull();
    expect(lookWorking(job({ state: 'queued' }))).toBe(true);
    expect(lookWorking(job({ state: 'done' }))).toBe(false);
  });

  it('says what the last look left only where "Changes made" does not', () => {
    expect(lookEnd(job({ state: 'done', written: 5 }))).toBe('');
    expect(lookEnd(job({ state: 'done' }))).toBe(
      'The last look for A, B found no book to give a tag.'
    );
    expect(lookEnd(job({ state: 'done', written: 5, skipped: 1, reasons: ['x'] }))).toBe(
      'The last look for A, B: 1 book could not get a tag (x).'
    );
    expect(lookEnd(job({ state: 'stopped' }))).toBe('');
    expect(lookEnd(job({ state: 'stopped', note: 'broken' }))).toContain('stopped: broken');
  });

  it('its lines in "Changes made"', () => {
    const batch = {
      id: 'b',
      stage: 10,
      libraryId: 'l',
      kind: 'apply',
      undoOf: null,
      state: 'applied',
      itemCount: 3,
      counts: { written: 3 },
      createdAt: NOW,
      look: { tags: ['A'], cost: 0.52, batches: 2 }
    } as unknown as CleanupBatch;
    expect(batchName(batch)).toBe('Look for tags: A');
    expect(batchDid(batch)).toBe('3 books got a tag · cost $0.52 for all 2 batches');
    expect(batchDid({ ...batch, look: { tags: ['A'], cost: 0, batches: 1 } })).toContain('free');
  });
});
