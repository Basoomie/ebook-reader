/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  fitScrolls,
  pagesToKeep,
  placeToOffer,
  tapZone,
  turnForKey,
  turnForSwipe,
  turnForTap,
  turnForWheel
} from './turning';

describe('turning a picture book’s pages', () => {
  it('turns on a tap at either side, the way the book reads; the middle turns nothing', () => {
    expect(tapZone(10, 400)).toBe('left');
    expect(tapZone(119, 400)).toBe('left');
    expect(tapZone(200, 400)).toBe('middle');
    expect(tapZone(281, 400)).toBe('right');
    expect(tapZone(5, 0)).toBe('middle');
    expect(turnForTap('left', 'rtl')).toBe(1);
    expect(turnForTap('right', 'rtl')).toBe(-1);
    expect(turnForTap('left', 'ltr')).toBe(-1);
    expect(turnForTap('right', 'ltr')).toBe(1);
    expect(turnForTap('middle', 'rtl')).toBe(0);
  });

  it('uses the paged text reader’s keys: a right-to-left book as vertical text there', () => {
    expect(turnForKey('ArrowLeft', 'rtl')).toBe(1);
    expect(turnForKey('ArrowRight', 'rtl')).toBe(-1);
    expect(turnForKey('KeyA', 'rtl')).toBe(1);
    expect(turnForKey('ArrowLeft', 'ltr')).toBe(-1);
    expect(turnForKey('KeyD', 'ltr')).toBe(1);
    expect(turnForKey('ArrowDown', 'rtl')).toBe(1);
    expect(turnForKey('ArrowUp', 'ltr')).toBe(-1);
    expect(turnForKey('KeyQ', 'rtl')).toBe(0);
  });

  it('swipes and wheels as the paged text reader does', () => {
    // book-reader-paginated: nextPage = verticalMode ? !swipeLeft : swipeLeft
    expect(turnForSwipe('right', 'rtl')).toBe(1);
    expect(turnForSwipe('left', 'rtl')).toBe(-1);
    expect(turnForSwipe('left', 'ltr')).toBe(1);
    expect(turnForSwipe('right', 'ltr')).toBe(-1);
    expect(turnForSwipe('top', 'rtl')).toBe(0);
    // (deltaX < 0 ? -1 : 1) * (verticalMode ? -1 : 1), else deltaY < 0 ? -1 : 1
    expect(turnForWheel(0, 100, 'rtl')).toBe(1);
    expect(turnForWheel(0, -100, 'ltr')).toBe(-1);
    expect(turnForWheel(-30, 0, 'rtl')).toBe(1);
    expect(turnForWheel(30, 5, 'rtl')).toBe(-1);
    expect(turnForWheel(30, 0, 'ltr')).toBe(1);
    expect(turnForWheel(0, 0, 'ltr')).toBe(0);
  });

  it('leaves the wheel and a sideways drag to moving the page where a fit needs them', () => {
    expect(fitScrolls('page')).toEqual({ wheel: false, sideways: false });
    expect(fitScrolls('width')).toEqual({ wheel: true, sideways: false });
    expect(fitScrolls('height')).toEqual({ wheel: true, sideways: true });
    expect(fitScrolls('original')).toEqual({ wheel: true, sideways: true });
  });

  it('keeps the page before and the pages ahead ready, inside the book', () => {
    expect(pagesToKeep(5, 200, 3)).toEqual([4, 5, 6, 7, 8]);
    expect(pagesToKeep(0, 200, 2)).toEqual([0, 1, 2]);
    expect(pagesToKeep(199, 200, 3)).toEqual([198, 199]);
    expect(pagesToKeep(0, 1, 0)).toEqual([0]);
  });
});

describe('another device’s place', () => {
  const others = [
    { deviceId: 'phone', page: 40, at: 500 },
    { deviceId: 'ereader', page: 57, at: 900 }
  ];

  it('offers the newest one when it is newer than this device’s and on another page', () => {
    expect(placeToOffer(others, { page: 12, savedAt: 600 }, 0)).toEqual(others[1]);
    // No place here yet: the newest is where to start.
    expect(placeToOffer(others, null, 0)).toEqual(others[1]);
  });

  it('offers nothing that is older, the same page, or answered before', () => {
    expect(placeToOffer(others, { page: 12, savedAt: 900 }, 0)).toBeNull();
    expect(placeToOffer(others, { page: 57, savedAt: 600 }, 0)).toBeNull();
    expect(placeToOffer(others, { page: 12, savedAt: 600 }, 900)).toBeNull();
    expect(placeToOffer([], { page: 12, savedAt: 600 }, 0)).toBeNull();
  });
});
