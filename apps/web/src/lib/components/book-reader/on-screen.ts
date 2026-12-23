/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * What is on the reader's screen, by the boxes the browser drew. Shared by the pacer (the
 * text it paints) and the reading place (what a font change must keep on the screen).
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Geometry {
  box: Box;
  /** Page progression: along x or y, forwards (+1) or backwards (-1). */
  axis: 'x' | 'y';
  sign: 1 | -1;
}

/** -1 before the page, 0 on it, 1 after it; null without a box. */
export type Place = -1 | 0 | 1 | null;

export function span(rect: Box, geo: Geometry): [number, number] {
  if (geo.axis === 'x') {
    return geo.sign > 0 ? [rect.left, rect.right] : [-rect.right, -rect.left];
  }

  return geo.sign > 0 ? [rect.top, rect.bottom] : [-rect.bottom, -rect.top];
}

export function placeOf(rects: Box[], geo: Geometry, extend = 0): Place {
  const [b0, b1raw] = span(geo.box, geo);
  const b1 = b1raw + extend * (b1raw - b0);
  let before = false;
  let after = false;
  let any = false;

  for (const r of rects) {
    if (r.right - r.left <= 0 && r.bottom - r.top <= 0) continue;
    any = true;
    const [s, e] = span(r, geo);

    if (e <= b0 + 0.5) before = true;
    else if (s >= b1 - 0.5) after = true;
    else return 0;
  }

  if (!any) return null;
  if (before && after) return 0;
  return before ? -1 : 1;
}

/**
 * The first index in [lo, hi) for which `test` is true, for a test that is false, then
 * true. A null test (no box: a collapsed space, hidden text) takes the next known answer.
 */
export function firstTrue(lo: number, hi: number, test: (i: number) => boolean | null) {
  const resolve = (i: number) => {
    for (let j = i; j < hi; j++) {
      const t = test(j);
      if (t !== null) return t;
    }
    return true;
  };

  while (lo < hi) {
    const mid = (lo + hi) >> 1;

    if (resolve(mid)) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }

  return lo;
}
