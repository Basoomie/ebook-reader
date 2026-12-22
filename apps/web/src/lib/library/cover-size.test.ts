/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  AUTO_GRID_CLASSES,
  autoColumns,
  columnRange,
  columnsFor,
  coverGrid,
  coverSize,
  sizeForColumns
} from './cover-size';

describe('cover size', () => {
  it('keeps 0 as automatic and clamps other values to whole pixels within the limits', () => {
    expect(coverSize(0)).toBe(0);
    expect(coverSize(-5)).toBe(0);
    expect(coverSize('abc')).toBe(0);
    expect(coverSize(10)).toBe(60);
    expect(coverSize(144.4)).toBe(144);
    expect(coverSize(5000)).toBe(600);
    // Sizes stored by the old slider stay as they were.
    expect(coverSize(90)).toBe(90);
    expect(coverSize(260)).toBe(260);
  });

  it('uses the old responsive columns when automatic, else covers of about the size', () => {
    expect(coverGrid(0)).toEqual({ classes: AUTO_GRID_CLASSES, style: '' });
    const grid = coverGrid(180);
    expect(grid.classes).toBe('grid gap-x-3 gap-y-4');
    expect(grid.style).toContain('minmax(min(180px, 100%), 1fr)');
  });

  it('offers 1 to 4 covers per row on a 343 px phone grid, each giving that many', () => {
    expect(columnRange(343)).toEqual([1, 4]);
    for (const n of [1, 2, 3, 4]) {
      const size = sizeForColumns(343, n);
      expect(columnsFor(343, size)).toBe(n);
    }
  });

  it('gives exactly the asked columns across widths, phone to wide screen', () => {
    for (let width = 280; width <= 2560; width += 7) {
      const [fewest, most] = columnRange(width);
      for (let n = fewest; n <= most; n++) {
        expect(columnsFor(width, sizeForColumns(width, n))).toBe(n);
      }
    }
  });

  it('matches the automatic grid at each breakpoint', () => {
    expect(autoColumns(390)).toBe(3);
    expect(autoColumns(700)).toBe(4);
    expect(autoColumns(800)).toBe(5);
    expect(autoColumns(1100)).toBe(6);
    expect(autoColumns(1920)).toBe(8);
  });
});
