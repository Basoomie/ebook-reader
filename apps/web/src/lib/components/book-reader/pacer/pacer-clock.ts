/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Season 2 pacer: speed and time. The speed is in counted characters per hour, the unit
 * of the reader's stats (tracker "Reading Speed: N / h", Stats page, speed goals).
 */

export const PACER_SPEED_DEFAULT = 18000;
export const PACER_SPEED_MIN = 600;
export const PACER_SPEED_MAX = 120000;
export const PACER_SPEED_STEP = 600;

/** The longest stretch of time one frame may move the point (a stalled or hidden page). */
export const PACER_MAX_FRAME_MS = 1000;

/**
 * English library part G: a book counted in words is paced in words per minute (its own
 * per-device setting, pacerWordsPerMinute), turned into characters per hour by the book's words ÷
 * characters. The engine's own range is wider than the characters setting's so a fast word speed
 * isn't cut off; for a book counted in characters it moves exactly as before.
 */
export const PACER_WPM_DEFAULT = 250;
export const PACER_WPM_MIN = 30;
export const PACER_WPM_MAX = 1500;
export const PACER_WPM_STEP = 10;
const ENGINE_SPEED_MAX = 1_000_000;

export function clampWpm(wpm: number) {
  const n = Number(wpm);
  if (!Number.isFinite(n)) return PACER_WPM_DEFAULT;
  return Math.min(PACER_WPM_MAX, Math.max(PACER_WPM_MIN, Math.round(n)));
}

export function stepWpm(wpm: number, by: number) {
  const steps = Math.round(clampWpm(wpm) / PACER_WPM_STEP) + by;
  return clampWpm(steps * PACER_WPM_STEP);
}

/** The characters per hour the pacer moves at: the characters setting, or words per minute. */
export function engineSpeed(charsPerHour: number, wpm: number, wordRatio: number | null) {
  if (wordRatio === null || !(wordRatio > 0)) return clampSpeed(charsPerHour);
  return Math.min(ENGINE_SPEED_MAX, Math.round((clampWpm(wpm) * 60) / wordRatio));
}

function clampEngine(speed: number) {
  const n = Number(speed);
  if (!Number.isFinite(n)) return PACER_SPEED_DEFAULT;
  return Math.min(ENGINE_SPEED_MAX, Math.max(PACER_SPEED_MIN, Math.round(n)));
}

export function clampSpeed(speed: number) {
  const n = Number(speed);

  if (!Number.isFinite(n)) return PACER_SPEED_DEFAULT;

  return Math.min(PACER_SPEED_MAX, Math.max(PACER_SPEED_MIN, Math.round(n)));
}

/** Speed `by` steps of 600 faster (or slower), rounded to the step. */
export function stepSpeed(speed: number, by: number) {
  const steps = Math.round(clampSpeed(speed) / PACER_SPEED_STEP) + by;
  return clampSpeed(steps * PACER_SPEED_STEP);
}

/** The point after `ms` at `speed`, never past `cap` (null = no cap). */
export function advance(point: number, ms: number, speed: number, cap: number | null) {
  const elapsed = Math.min(PACER_MAX_FRAME_MS, Math.max(0, ms));
  const next = point + (elapsed * clampEngine(speed)) / 3_600_000;
  return cap === null ? next : Math.min(cap, Math.max(point, next));
}
