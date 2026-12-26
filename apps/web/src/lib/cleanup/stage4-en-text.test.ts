/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { en4AiLine, en4SpotLine, en4WriteLines, type En4Write } from './stage4-en-text';

const w = (over: Partial<En4Write> = {}): En4Write => ({
  progress: {
    analysisId: 'en4:l:1',
    proposedAt: 1,
    books: 40,
    auto: { title: 3, identifiers: 30 },
    review: { authors: 5 },
    held: { elsewhere: 2, twice: 0, paused: 0, undone: 1 }
  },
  spot: { size: 50, right: 10, wrong: 0, open: 40 },
  spotPassed: false,
  remaining: 0,
  written: 0,
  ...over
});

describe('English stage 4 On: the card’s lines', () => {
  it('says what would be written, what waits and what is held back', () => {
    expect(en4WriteLines(w())).toEqual([
      'Would write 33 changes on 40 books: 3 titles, 30 store id changes.',
      '5 changes wait in Review.',
      'Store ids held back: 2 another book holds (to Review), 1 an Undo took back (left out).'
    ]);
    expect(en4WriteLines(w({ written: 12, remaining: 21 })).at(-1)).toBe('Written: 12, 21 left.');
    const p = w().progress!;
    expect(en4WriteLines(w({ progress: { ...p, held: { ...p.held, series: 8 } } }))).toContain(
      '8 series go to Review: Amazon names or numbers them otherwise.'
    );
    expect(en4WriteLines(w({ progress: { ...p, held: { ...p.held, yours: 5 } } }))).toContain(
      '5 changes are left alone: the field is yours.'
    );
    expect(en4WriteLines(w({ progress: { ...p, held: { ...p.held, yours: 1 } } }))).toContain(
      '1 change is left alone: the field is yours.'
    );
    expect(en4WriteLines(null)).toEqual([]);
  });

  it('says what the spot check waits for', () => {
    expect(en4SpotLine(w())).toMatch(/10 of 50 store ids marked right/);
    expect(en4SpotLine(w({ spot: { size: 50, right: 49, wrong: 1, open: 0 } }))).toMatch(
      /1 marked wrong/
    );
    expect(
      en4SpotLine(w({ spot: { size: 50, right: 50, wrong: 0, open: 0 }, spotPassed: true }))
    ).toBe('Your check passed: all 50 store ids right.');
  });
});

describe('English stage 4: the AI models’ check in one line', () => {
  it('says where it is, the books decided and the cost', () => {
    expect(en4AiLine(null)).toBeNull();
    expect(en4AiLine({ phase: 'models', items: 200, decided: 0 })).toBe(
      'The AI models’ check: asking both models'
    );
    expect(
      en4AiLine({ phase: 'done', items: 200, decided: 200, cost: { costUsd: 1.5 }, wait: null })
    ).toBe('The AI models’ check: done · 200 of 200 books decided · $1.50 spent');
  });
});
