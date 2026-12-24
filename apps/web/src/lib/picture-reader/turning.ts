/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import type { PageDirection } from './page-list';
import type { PictureFit } from './settings';

/**
 * Which way a tap, a key, a swipe or the wheel turns the page (docs/design/picture-reader.md
 * 5.1). The same feel as the paged text reader: a right-to-left book turns like vertical
 * Japanese text there (the next page lies to the left), a left-to-right book like
 * horizontal text.
 *
 * 1 = on to the next page, -1 = back, 0 = no turn.
 */
export type Turn = 1 | -1 | 0;

/** The share of the screen's width at each side that turns the page on a tap. */
export const TAP_ZONE = 0.3;

export type TapZone = 'left' | 'middle' | 'right';

export function tapZone(x: number, width: number): TapZone {
  if (!(width > 0)) return 'middle';
  const at = x / width;
  if (at < TAP_ZONE) return 'left';
  if (at > 1 - TAP_ZONE) return 'right';
  return 'middle';
}

/** A tap at the left or right side; the middle turns nothing (it shows the top bar). */
export function turnForTap(zone: TapZone, direction: PageDirection): Turn {
  if (zone === 'middle') return 0;
  const left = direction === 'rtl' ? 1 : -1;
  return zone === 'left' ? left : (-left as Turn);
}

/** Arrow keys (and A / D, as in the text reader's paged view). */
export function turnForKey(code: string, direction: PageDirection): Turn {
  switch (code) {
    case 'ArrowLeft':
    case 'KeyA':
      return direction === 'rtl' ? 1 : -1;
    case 'ArrowRight':
    case 'KeyD':
      return direction === 'rtl' ? -1 : 1;
    case 'ArrowUp':
      return -1;
    case 'ArrowDown':
      return 1;
    default:
      return 0;
  }
}

/** A sideways swipe: the page is pulled along, so swiping right in a right-to-left book goes on. */
export function turnForSwipe(swipe: string, direction: PageDirection): Turn {
  if (swipe !== 'left' && swipe !== 'right') return 0;
  const leftGoesOn = direction === 'ltr';
  return (swipe === 'left') === leftGoesOn ? 1 : -1;
}

/** The wheel: down goes on; sideways follows the book's direction. */
export function turnForWheel(deltaX: number, deltaY: number, direction: PageDirection): Turn {
  if (deltaX) return ((deltaX < 0 ? -1 : 1) * (direction === 'rtl' ? -1 : 1)) as Turn;
  if (!deltaY) return 0;
  return deltaY < 0 ? -1 : 1;
}

/**
 * Whether a fit leaves the page still to be moved around on the screen. There the wheel and a
 * sideways drag move the page, so they don't turn it (taps and keys still do).
 */
export function fitScrolls(fit: PictureFit): { wheel: boolean; sideways: boolean } {
  return {
    wheel: fit !== 'page',
    sideways: fit === 'height' || fit === 'original'
  };
}

/** The pages made ready around the one shown: the one before it and `ahead` after it. */
export function pagesToKeep(page: number, pageCount: number, ahead: number): number[] {
  const out: number[] = [];
  for (let n = page - 1; n <= page + Math.max(0, ahead); n++) {
    if (n >= 0 && n < pageCount) out.push(n);
  }
  return out;
}

/**
 * Another device's place worth offering: the newest place record of the book that is not this
 * device's own, when it is newer than this device's saved place, not answered before, and on
 * another page. `records` are the book's `position` records as (device, time, page).
 */
export interface OtherPlace {
  deviceId: string;
  page: number;
  at: number;
}

export function placeToOffer(
  others: readonly OtherPlace[],
  own: { page: number; savedAt: number } | null,
  answeredAt: number
): OtherPlace | null {
  let newest: OtherPlace | null = null;
  for (const other of others) {
    if (!newest || other.at > newest.at) newest = other;
  }
  if (!newest) return null;
  if (newest.at <= answeredAt) return null;
  if (own && (newest.at <= own.savedAt || newest.page === own.page)) return null;
  return newest;
}
