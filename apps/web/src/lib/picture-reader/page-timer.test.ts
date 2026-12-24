/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { PageTimer, pagesLeft, turnCount } from './page-timer';

const T = Date.UTC(2026, 11, 24, 10, 0, 0);

function setup(options: { idle?: number; rollBack?: boolean } = {}) {
  let now = T;
  const added: [day: string, seconds: number, chars: number, pages: number][] = [];
  const sealed: number[] = [];
  let changes = 0;
  const timer = new PageTimer({
    now: () => now,
    dayKey: (at) => new Date(at).toISOString().slice(0, 10),
    idleSeconds: () => options.idle ?? 180,
    rollBackIdle: () => options.rollBack ?? false,
    add: (day, seconds, chars, _at, pages) => added.push([day, seconds, chars, pages]),
    seal: (at) => sealed.push(at),
    changed: () => (changes += 1)
  });
  /** Lets `seconds` pass, a tick every second as the reader does. */
  const pass = (seconds: number) => {
    for (let i = 0; i < seconds; i += 1) {
      now += 1000;
      timer.tick();
    }
  };
  const total = () => ({
    seconds: added.reduce((sum, a) => sum + a[1], 0),
    chars: added.reduce((sum, a) => sum + a[2], 0),
    pages: added.reduce((sum, a) => sum + a[3], 0)
  });
  return {
    timer,
    added,
    sealed,
    pass,
    total,
    changes: () => changes,
    jump: (ms: number) => (now += ms),
    now: () => now
  };
}

describe('the picture reader’s timer', () => {
  it('counts nothing until it is started, then seconds and the pages turned', () => {
    const t = setup();
    t.pass(30);
    expect(t.timer.moved(1, 0)).toBe(false);
    expect(t.added).toEqual([]);
    expect(t.timer.paused).toBe(true);

    t.timer.start();
    t.pass(20);
    t.timer.moved(1, 0);
    t.pass(15);
    t.timer.moved(1, 240);
    t.timer.moved(-1, -240);
    t.pass(5);
    expect(t.total()).toEqual({ seconds: 40, chars: 0, pages: 1 });
    // A jump counts no page; the time goes on.
    t.timer.moved(0, 0);
    t.pass(10);
    expect(t.total()).toEqual({ seconds: 50, chars: 0, pages: 1 });
  });

  it('counts the part of a second up to a pause, and nothing while paused', () => {
    const t = setup();
    t.timer.start();
    t.pass(3);
    t.jump(700);
    t.timer.pause();
    expect(t.total().seconds).toBe(4);
    t.pass(60);
    t.timer.moved(1, 0);
    expect(t.total()).toEqual({ seconds: 4, chars: 0, pages: 0 });
    expect(t.timer.pausedByIdle).toBe(false);
    // A pause by hand is not ended by a turn.
    expect(t.timer.paused).toBe(true);
  });

  it('pauses when idle, ends the session there, and wakes on the next turn', () => {
    const t = setup({ idle: 60 });
    t.timer.start();
    t.pass(50);
    t.timer.activity();
    t.pass(200);
    expect(t.timer.paused).toBe(true);
    expect(t.timer.pausedByIdle).toBe(true);
    // 50 s, then the 60 s up to the idle pause; nothing after it.
    expect(t.total().seconds).toBe(110);
    expect(t.sealed).toEqual([T + 110_000]);

    // The turn that wakes it counts no page: its time was not counted.
    expect(t.timer.moved(1, 0)).toBe(true);
    expect(t.timer.paused).toBe(false);
    t.pass(10);
    t.timer.moved(1, 0);
    expect(t.total()).toEqual({ seconds: 120, chars: 0, pages: 1 });
  });

  it('takes the idle time back off when the setting says so', () => {
    const t = setup({ idle: 60, rollBack: true });
    t.timer.start();
    t.pass(50);
    t.timer.moved(1, 0);
    t.pass(100);
    expect(t.timer.pausedByIdle).toBe(true);
    expect(t.total()).toEqual({ seconds: 50, chars: 0, pages: 1 });
  });

  it('never pauses for idleness with the idle time at 0', () => {
    const t = setup({ idle: 0 });
    t.timer.start();
    t.pass(4000);
    expect(t.timer.paused).toBe(false);
    expect(t.total().seconds).toBe(4000);
    expect(t.sealed).toEqual([]);
  });

  it('counts a long gap between ticks (a throttled tab) and splits it at the day change', () => {
    const t = setup({ idle: 0 });
    t.jump(Date.UTC(2026, 11, 24, 23, 59, 30) - T);
    t.timer.start();
    t.jump(90_000);
    t.timer.tick();
    expect(t.added).toEqual([
      ['2026-12-24', 30, 0, 0],
      ['2026-12-25', 60, 0, 0]
    ]);
  });

  it('tells the reader only when its state changes', () => {
    const t = setup({ idle: 30 });
    t.timer.start();
    t.timer.start();
    t.pass(10);
    expect(t.changes()).toBe(1);
    t.pass(30);
    expect(t.changes()).toBe(2);
    t.timer.pause();
    expect(t.changes()).toBe(3);
    expect(t.timer.pausedByIdle).toBe(false);
    t.timer.pause();
    expect(t.changes()).toBe(3);
  });
});

describe('what a change of page counts', () => {
  const chars = (page: number) => [0, 0, 300, 0, 80][page] ?? 0;

  it('one page for a turn, with the text of the page left; nothing for a jump', () => {
    expect(turnCount(1, 2, chars)).toEqual({ pages: 1, chars: 0 });
    expect(turnCount(2, 3, chars)).toEqual({ pages: 1, chars: 300 });
    expect(turnCount(3, 2, chars)).toEqual({ pages: -1, chars: -300 });
    expect(turnCount(0, 4, chars)).toEqual({ pages: 0, chars: 0 });
    expect(turnCount(4, 0, chars)).toEqual({ pages: 0, chars: 0 });
    expect(turnCount(2, 2, chars)).toEqual({ pages: 0, chars: 0 });
  });

  it('"Complete book" adds the page shown and those after it', () => {
    expect(pagesLeft(0, 5, chars)).toEqual({ pages: 5, chars: 380 });
    expect(pagesLeft(3, 5, chars)).toEqual({ pages: 2, chars: 80 });
    expect(pagesLeft(4, 5, chars)).toEqual({ pages: 1, chars: 80 });
    expect(pagesLeft(9, 5, chars)).toEqual({ pages: 0, chars: 0 });
  });
});
