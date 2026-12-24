/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { ThumbQueue, thumbSize } from './page-thumb';

describe('small pictures for the picture overview', () => {
  it('keep a page’s proportions and never grow a small picture', () => {
    expect(thumbSize(1500, 2100, 240)).toEqual({ width: 240, height: 336 });
    expect(thumbSize(3000, 2100, 240)).toEqual({ width: 240, height: 168 });
    expect(thumbSize(120, 200, 240)).toEqual({ width: 120, height: 200 });
    expect(thumbSize(4000, 1, 240)).toEqual({ width: 240, height: 1 });
    expect(thumbSize(0, 2100, 240)).toBeNull();
    expect(thumbSize(1500, 2100, 0)).toBeNull();
  });

  it('are made a few at a time, what was asked for last first, each page once', async () => {
    const started: number[] = [];
    const finish: (() => void)[] = [];
    const queue = new ThumbQueue<number>((n) => {
      started.push(n);
      return new Promise<void>((resolve) => finish.push(resolve));
    }, 2);
    for (const n of [0, 1, 2, 3, 4]) queue.ask(n);
    queue.ask(1);
    expect(started).toEqual([0, 1]);
    // Page 2 left the screen before its turn: it is not made, and can be asked for again.
    queue.drop(2);
    // One already being made is not dropped.
    queue.drop(0);
    finish.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 4]);
    finish.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 4, 3]);
    queue.ask(2);
    queue.ask(0);
    finish.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toEqual([0, 1, 4, 3, 2]);
  });

  it('go on after one fails, and make nothing more once the overview is closed', async () => {
    const started: number[] = [];
    const queue = new ThumbQueue<number>(async (n) => {
      started.push(n);
      if (n === 0) throw new Error('no picture');
    }, 1);
    queue.ask(0);
    queue.ask(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1]);
    queue.stop();
    queue.ask(2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1]);
  });
});
