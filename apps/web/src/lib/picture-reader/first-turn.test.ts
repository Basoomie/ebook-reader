/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { FirstTurn } from './first-turn';

function make(settleSeconds = 3) {
  let told = 0;
  const first = new FirstTurn(settleSeconds, () => (told += 1));
  return { first, told: () => told };
}

describe('the picture reader’s first page turn (Unread becomes Reading)', () => {
  it('tells once, on the first page turn after the book has settled', () => {
    const { first, told } = make();
    first.opened(0);
    first.changed(5000, false);
    expect(told()).toBe(1);
    first.changed(9000, false);
    first.changed(20_000, false);
    expect(told()).toBe(1);
  });

  it('does not take a change within the settle time for a page turn', () => {
    const { first, told } = make();
    first.opened(0);
    first.changed(1000, false);
    expect(told()).toBe(0);
    // Each such change starts the settle time again.
    first.changed(3500, false);
    expect(told()).toBe(0);
    first.changed(7000, false);
    expect(told()).toBe(1);
  });

  it('does not take a change the reader made by itself for a page turn', () => {
    const { first, told } = make();
    first.opened(0);
    // Another device's place, long after opening.
    first.changed(60_000, true);
    expect(told()).toBe(0);
    first.changed(61_000, false);
    expect(told()).toBe(0);
    first.changed(70_000, false);
    expect(told()).toBe(1);
  });

  it('never tells for a book that is only opened', () => {
    const { first, told } = make();
    first.opened(0);
    expect(told()).toBe(0);
  });

  it('settles for a moment even when the setting is 0 or unreadable', () => {
    const { first, told } = make(Number.NaN);
    first.opened(0);
    first.changed(0, false);
    expect(told()).toBe(0);
    first.changed(10, false);
    expect(told()).toBe(1);
  });
});
