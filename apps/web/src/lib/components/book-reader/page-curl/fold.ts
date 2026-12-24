/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The page curl's geometry: where the paper is folded, and where its turned part lies.
 * Pure numbers, no DOM. Page coordinates: 0,0 is the top left of the screen.
 *
 * Everything is worked out for vertical Japanese text, whose left edge is the one lifted;
 * `mirror` flips the result for horizontal text, whose right edge is.
 */
export type Point = [number, number];

/** A CSS matrix(a, b, c, d, e, f). */
export type Matrix = [number, number, number, number, number, number];

export interface Fold {
  /** The side of the fold where the page still lies flat (a very large shape). */
  flat: Point[];
  /** The other side: what the turned page has uncovered. */
  uncovered: Point[];
  /** The part of the page that is turned over, where it was before; empty when none is. */
  lifted: Point[];
  /** Turns the lifted part over the fold (its mirror image about that line). */
  over: Matrix;
  /** Lays the shading along the fold: x runs away from the fold over the paper's back. */
  shade: Matrix;
  /** The turned part in the shading's own coordinates. */
  shaded: Point[];
}

const DEGREE = Math.PI / 180;

/** The steepest fold, when the page is held at its very top or bottom. */
const MAX_HOLD_TILT = 42 * DEGREE;

/** The steepest fold a moving finger can make. */
const MAX_TILT = 55 * DEGREE;

/** Around the middle of the page (this share of half its height) the whole edge is lifted. */
const LEVEL_ZONE = 0.12;

/** The fold's tilt for a page held at `y`: above 0 lifts the bottom corner, below 0 the top one. */
export function tiltForHold(y: number, height: number) {
  if (!(height > 0)) return 0;

  const fromMiddle = Math.max(-1, Math.min(1, (y / height - 0.5) * 2));
  const strength = Math.max(0, Math.abs(fromMiddle) - LEVEL_ZONE) / (1 - LEVEL_ZONE);
  return Math.sign(fromMiddle) * MAX_HOLD_TILT * strength ** 0.8 || 0;
}

/** The tilt after the finger moved `dy` px down (or up, below 0) since it took the page. */
export function tiltForMove(held: number, dy: number, height: number) {
  const tilt = held - (dy / Math.max(1, height)) * 80 * DEGREE;
  return Math.max(-MAX_TILT, Math.min(MAX_TILT, tilt));
}

/** `first`, then `second`. */
export function multiply(second: Matrix, first: Matrix): Matrix {
  const [a, b, c, d, e, f] = second;
  const [g, h, i, j, k, l] = first;
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f
  ];
}

export function apply([a, b, c, d, e, f]: Matrix, [x, y]: Point): Point {
  return [a * x + c * y + e, b * x + d * y + f];
}

/** The fold when `turned` (0..1) of the page is turned. */
export function foldAt(
  turned: number,
  tilt: number,
  width: number,
  height: number,
  mirror = false
): Fold {
  const t = Math.max(0, Math.min(1, turned));
  // The fold straightens as the page goes over: the far edge is bound and can't lift.
  const angle = tilt * (1 - t);
  const cornerY = angle >= 0 ? height : 0;
  const nx = Math.cos(angle);
  const ny = -Math.sin(angle);
  const reach = width * t * nx;
  const foldX = nx * reach;
  const foldY = cornerY + ny * reach;
  const flip: Matrix = mirror ? [-1, 0, 0, 1, width, 0] : [1, 0, 0, 1, 0, 0];

  const side = ([x, y]: Point) => nx * x + ny * (y - cornerY) - reach;
  const page: Point[] = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height]
  ];
  const lifted: Point[] = [];

  page.forEach((point, index) => {
    const next = page[(index + 1) % page.length];
    const here = side(point);
    const there = side(next);

    if (here <= 0) lifted.push(point);

    if (here * there < 0) {
      const part = here / (here - there);
      lifted.push([point[0] + (next[0] - point[0]) * part, point[1] + (next[1] - point[1]) * part]);
    }
  });

  // Along the fold: x away from it over the flat side, y down it.
  const axes: Matrix = [nx, ny, -ny, nx, foldX, foldY];
  const far = 4 * (width + height);
  const line = (x: number, y: number) => apply(multiply(flip, axes), [x, y]);

  // The mirror image about the fold: p - 2 (n·(p - fold)) n
  const along = nx * foldX + ny * foldY;
  const over: Matrix = [
    1 - 2 * nx * nx,
    -2 * nx * ny,
    -2 * nx * ny,
    1 - 2 * ny * ny,
    2 * along * nx,
    2 * along * ny
  ];
  const isLifted = lifted.length > 2;

  return {
    flat: [line(0, -far), line(far, -far), line(far, far), line(0, far)],
    uncovered: [line(0, -far), line(-far, -far), line(-far, far), line(0, far)],
    lifted: isLifted ? lifted.map((point) => apply(flip, point)) : [],
    over: multiply(multiply(flip, over), flip),
    shade: multiply(flip, axes),
    shaded: isLifted
      ? lifted.map(([x, y]) => {
          const dx = x - foldX;
          const dy = y - foldY;
          return [-(dx * nx + dy * ny), -dx * ny + dy * nx];
        })
      : []
  };
}

export function cssMatrix(matrix: Matrix) {
  return `matrix(${matrix.map((value) => value.toFixed(5)).join(',')})`;
}

/** A clip-path polygon; `offset` moves it, `scaleY` squeezes it. */
export function cssPolygon(points: Point[], offset: Point = [0, 0], scaleY = 1) {
  if (points.length < 3) return 'polygon(0 0,0 0,0 0)';

  const at = ([x, y]: Point) =>
    `${(x + offset[0]).toFixed(2)}px ${((y + offset[1]) * scaleY).toFixed(5)}px`;
  return `polygon(${points.map(at).join(',')})`;
}
