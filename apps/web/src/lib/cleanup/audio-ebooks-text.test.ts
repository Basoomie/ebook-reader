/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { gateLines } from './audio-ebooks-text';
import type { EbookGate } from './cleanup-api';

const gate = (followed?: EbookGate['followed']): EbookGate => ({
  passed: true,
  labels: 235,
  notFound: [],
  kinds: {},
  wrong: [],
  followed,
  error: null
});

describe('stage 8 gate lines', () => {
  it('says how many labeled ebooks were followed to the book that took their place', () => {
    expect(gateLines(gate())).toEqual([
      'Gate passed: no wrong automatic pair on 235 labeled recordings.'
    ]);
    expect(gateLines(gate([]))).toHaveLength(1);
    expect(gateLines(gate([{ id: 'B024', from: [3746], to: [70569] }]))[1]).toBe(
      '1 labeled ebook was replaced, removed as a copy or moved back in Calibre: checked against the book that took its place.'
    );
    expect(
      gateLines(
        gate([
          { id: 'B024', from: [3746], to: [70569] },
          { id: 'B168', from: [3059, 31285], to: [31285] }
        ])
      )[1]
    ).toMatch(/^2 labeled ebooks were replaced.*took their place\.$/);
  });
});
