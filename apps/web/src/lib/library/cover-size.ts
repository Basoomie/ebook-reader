/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Cover size (WP19a, per device `libraryCoverSize`): the width of a cover in the grids.
 * 0 = automatic, the columns by screen width the grids had before (3 on a phone, 8 on a
 * wide screen). Any other value fills the row with covers of about that width.
 *
 * The Display menu sets it as "covers per row" for the grid in front of you (2026-12-22,
 * the user: "I may want to show 4 or 1 per row"): from one cover a row up to as many
 * covers of COVER_SIZE_MIN as fit. The width it stores keeps that many per row on this
 * screen; the old floor of two per row on a phone is gone.
 */

export const COVER_SIZE_MIN = 60;
export const COVER_SIZE_MAX = 600;
/** The px slider's step, where the grid's width isn't known. */
export const COVER_SIZE_STEP = 10;
/** Where the px slider starts when the size is still automatic. */
export const COVER_SIZE_START = 140;
/** The grids' gap between columns (gap-x-3). */
export const COVER_GAP_PX = 12;
/** The widest cover in Home's and the book page's sideways strips (the old slider's end). */
export const STRIP_COVER_MAX = 260;

/** The automatic grid (Tailwind classes), as before WP19a. */
export const AUTO_GRID_CLASSES =
  'grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8';

/** A stored value as a size: 0 (automatic) or a whole-pixel width within the limits. */
export function coverSize(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(COVER_SIZE_MAX, Math.max(COVER_SIZE_MIN, Math.round(n)));
}

/** Classes and inline style of a cover grid for a size. */
export function coverGrid(size: number): { classes: string; style: string } {
  const px = coverSize(size);
  if (!px) return { classes: AUTO_GRID_CLASSES, style: '' };
  // min(): a cover wider than the row fills it (one per row).
  return {
    classes: 'grid gap-x-3 gap-y-4',
    style: `grid-template-columns: repeat(auto-fill, minmax(min(${px}px, 100%), 1fr))`
  };
}

/** How many columns AUTO_GRID_CLASSES has at a window width (Tailwind's breakpoints). */
export function autoColumns(windowWidth: number): number {
  if (windowWidth >= 1280) return 8;
  if (windowWidth >= 1024) return 6;
  if (windowWidth >= 768) return 5;
  if (windowWidth >= 640) return 4;
  return 3;
}

/** How many covers of `size` px a grid `gridWidth` px wide shows per row (auto-fill). */
export function columnsFor(gridWidth: number, size: number): number {
  const px = coverSize(size);
  if (!px) return 1;
  return Math.max(1, Math.floor((gridWidth + COVER_GAP_PX) / (px + COVER_GAP_PX)));
}

/** The per-row choices a grid `gridWidth` px wide offers: [fewest, most]. */
export function columnRange(gridWidth: number): [number, number] {
  const most = columnsFor(gridWidth, COVER_SIZE_MIN);
  const fewest = Math.min(most, columnsFor(gridWidth, COVER_SIZE_MAX));
  return [fewest, most];
}

/** The size that shows exactly `columns` covers per row in a grid `gridWidth` px wide. */
export function sizeForColumns(gridWidth: number, columns: number): number {
  const [fewest, most] = columnRange(gridWidth);
  const n = Math.min(most, Math.max(fewest, Math.round(columns)));
  // Rounded down, so the row never fits one cover fewer than asked.
  return coverSize(Math.floor((gridWidth - COVER_GAP_PX * (n - 1)) / n));
}
