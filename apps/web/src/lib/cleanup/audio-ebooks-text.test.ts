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
      'The check passed: no wrong automatic pair on 235 labeled recordings.'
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

  it('lists the pairs to ebooks added after the labels were made, which never stop the run', () => {
    const g = {
      ...gate(),
      addedLater: [
        {
          id: 'B178',
          title: '神様たちのお伊勢参り 7',
          got: 81826,
          ebook: '神様たちのお伊勢参り ： 7'
        },
        { id: 'B152', title: '屍人荘の殺人', got: 78204, ebook: null }
      ]
    };
    expect(gateLines(g).slice(1)).toEqual([
      '2 labeled recordings were paired with an ebook added to Calibre after the labels were made. The labels can’t say whether those pairs are right, so they don’t stop the run. Look them over:',
      '神様たちのお伊勢参り 7 → 神様たちのお伊勢参り ： 7',
      '屍人荘の殺人 → ebook 78204'
    ]);
  });
});
