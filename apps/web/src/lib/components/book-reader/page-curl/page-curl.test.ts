/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { apply, cssPolygon, foldAt, tiltForHold, tiltForMove, type Point } from './fold';
import { dragProgress, dragTurnsPage, type DragEnd } from './drag';
import { clampPageCurlDuration, pageCurlBlock } from '$lib/data/page-turn-animation';

const W = 400;
const H = 800;

/** Shoelace area of a polygon. */
function area(points: Point[]) {
  return Math.abs(
    points.reduce((sum, [x, y], index) => {
      const [nx, ny] = points[(index + 1) % points.length];
      return sum + x * ny - nx * y;
    }, 0) / 2
  );
}

describe('foldAt', () => {
  it('starts with the page flat and ends with all of it turned', () => {
    for (const tilt of [-0.7, 0, 0.7]) {
      for (const mirror of [false, true]) {
        expect(area(foldAt(0, tilt, W, H, mirror).lifted)).toBeCloseTo(0);
        expect(area(foldAt(1, tilt, W, H, mirror).lifted)).toBeCloseTo(W * H);
      }
    }
  });

  it('lifts more and more paper on the way', () => {
    for (const tilt of [-0.9, -0.3, 0, 0.3, 0.9]) {
      let before = -1;
      for (let step = 0; step <= 20; step += 1) {
        const lifted = area(foldAt(step / 20, tilt, W, H).lifted);
        expect(lifted).toBeGreaterThanOrEqual(before);
        before = lifted;
      }
    }
  });

  it('lays the back exactly over the fold: folding keeps the paper’s size', () => {
    const fold = foldAt(0.4, 0.5, W, H);
    const back = fold.lifted.map((point) => apply(fold.over, point));
    expect(area(back)).toBeCloseTo(area(fold.lifted));
    // The shading covers the same shape as the back.
    fold.shaded.forEach((point, index) => {
      const [x, y] = apply(fold.shade, point);
      expect(x).toBeCloseTo(back[index][0]);
      expect(y).toBeCloseTo(back[index][1]);
      expect(point[0]).toBeGreaterThanOrEqual(-1e-6);
    });
  });

  it('lifts the corner nearest the hand', () => {
    const has = (points: Point[], [x, y]: Point) =>
      points.some((p) => Math.abs(p[0] - x) < 1e-6 && Math.abs(p[1] - y) < 1e-6);
    const bottom = foldAt(0.2, tiltForHold(H, H), W, H).lifted;
    const top = foldAt(0.2, tiltForHold(0, H), W, H).lifted;

    expect([has(bottom, [0, H]), has(bottom, [0, 0])]).toEqual([true, false]);
    expect([has(top, [0, H]), has(top, [0, 0])]).toEqual([false, true]);
    // Horizontal text lifts its right edge.
    expect(has(foldAt(0.2, tiltForHold(H, H), W, H, true).lifted, [W, H])).toBe(true);
    // Held in the middle, the whole edge comes up straight.
    expect(tiltForHold(H / 2, H)).toBe(0);
  });

  it('follows the finger up and down, within reason', () => {
    expect(tiltForMove(0, -100, H)).toBeGreaterThan(0);
    expect(tiltForMove(0, 100, H)).toBeLessThan(0);
    expect(tiltForMove(0.7, -5000, H)).toBeLessThan(Math.PI / 3);
  });

  it('draws nothing when nothing is lifted', () => {
    expect(cssPolygon([])).toBe('polygon(0 0,0 0,0 0)');
  });
});

describe('dragTurnsPage', () => {
  const drag = (over: Partial<DragEnd>): DragEnd => ({
    dx: 100,
    dy: 0,
    speed: 0,
    progress: dragProgress(over.dx ?? 100, 1, W),
    durationMs: 1000,
    swipeThreshold: 10,
    ...over
  });

  it('turns after a long drag or a flick, and falls back after a short slow one', () => {
    expect(dragTurnsPage(drag({ dx: 200 }))).toBe(true);
    expect(dragTurnsPage(drag({ dx: 40, speed: 0.6 }))).toBe(true);
    expect(dragTurnsPage(drag({ dx: 40 }))).toBe(false);
  });

  it('falls back when the page is flicked or pulled back', () => {
    expect(dragTurnsPage(drag({ dx: 200, speed: -0.6 }))).toBe(false);
    expect(dragTurnsPage(drag({ dx: -5, durationMs: 200 }))).toBe(false);
  });

  it('turns for every quick swipe that turned the page without the curl', () => {
    expect(dragTurnsPage(drag({ dx: 12, durationMs: 450 }))).toBe(true);
    expect(dragTurnsPage(drag({ dx: 12, dy: 10, durationMs: 450 }))).toBe(false);
    expect(dragTurnsPage(drag({ dx: 30, durationMs: 450, swipeThreshold: 60 }))).toBe(false);
  });
});

describe('page curl settings', () => {
  it('keeps the time within its bounds', () => {
    expect([10, 700, 99999, null, NaN].map(clampPageCurlDuration)).toEqual([
      150, 700, 1500, 450, 450
    ]);
  });

  it('says why pages turn at once', () => {
    const can = { supported: true, eink: false, reducedMotion: false };
    expect(pageCurlBlock(can)).toBe('');
    expect(pageCurlBlock({ ...can, supported: false })).toContain('browser');
    expect(pageCurlBlock({ ...can, eink: true })).toContain('E-ink');
    expect(pageCurlBlock({ ...can, reducedMotion: true })).toContain('animations');
  });
});
