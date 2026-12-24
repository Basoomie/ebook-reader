/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/** When a held page goes over, and when it falls back (page-curl.ts shows it). */

/** Share of the screen's width a finger crosses to turn the page completely. */
const FULL_TURN_ON = 1 / 0.72;
const FULL_TURN_BACK = 1 / 1.05;

/** A slow drag past this much of the turn goes over. */
const TURN_FROM = 0.22;

/** px per ms: a flick in either direction decides by itself. */
const FLICK_SPEED = 0.3;

/** Quick swipes turn the page today however short they are (svelte-gestures' timeframe). */
const SWIPE_MS = 500;

export function dragProgress(dx: number, step: 1 | -1, width: number) {
  if (!(width > 0)) return 0;
  const full = width * (step === 1 ? FULL_TURN_ON : FULL_TURN_BACK);
  return Math.max(0, Math.min(1, dx / full));
}

export interface DragEnd {
  /** px moved the way the page turns (below 0: past where it was taken). */
  dx: number;
  dy: number;
  /** px per ms at the end, the way the page turns. */
  speed: number;
  progress: number;
  durationMs: number;
  /** `swipeThreshold` setting (px). */
  swipeThreshold: number;
}

export function dragTurnsPage({
  dx,
  dy,
  speed,
  progress,
  durationMs,
  swipeThreshold
}: DragEnd): boolean {
  if (dx <= 0 || speed < -FLICK_SPEED) return false;
  if (speed > FLICK_SPEED || progress > TURN_FROM) return true;
  // The reader's own swipe: whatever turned the page without the curl does with it.
  return durationMs < SWIPE_MS && dx > swipeThreshold && dx >= 2 * Math.abs(dy);
}
