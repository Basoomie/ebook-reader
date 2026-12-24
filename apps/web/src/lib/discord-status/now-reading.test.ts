/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NowReading } from './discord-status-api';
import { NowReadingReporter, PAUSE_SETTLE_MS, type NowReadingDeps } from './now-reading';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(over: Partial<NowReadingDeps> = {}) {
  const sent: NowReading[] = [];
  const reporter = new NowReadingReporter({
    on: () => true,
    book: async () => ({ bookId: 'b1', hidden: false }),
    send: async (r) => {
      sent.push(r);
      return { on: true, updateSeconds: 60 };
    },
    now: () => Date.now(),
    visit: 'v1',
    warn: () => {},
    ...over
  });
  let seconds = 0;
  /** The timer running (or paused) for a while, telling once a second as the readers do. */
  const run = async (count: number, paused = false) => {
    for (let i = 0; i < count; i += 1) {
      if (!paused) seconds += 1;
      reporter.observe({ seconds, chars: seconds * 4, pages: null, wordRatio: null, paused });
      await vi.advanceTimersByTimeAsync(1000);
    }
  };
  return { reporter, sent, run };
}

describe('telling the server what is being read', () => {
  it('asks nothing at all while the Discord status is off', async () => {
    const book = vi.fn();
    const { reporter, sent, run } = setup({ on: () => false, book });
    await run(200);
    await run(20, true);
    reporter.hidden();
    reporter.end();
    expect(sent).toEqual([]);
    expect(book).not.toHaveBeenCalled();
  });

  it('tells the start, then once per interval, then the end', async () => {
    const { reporter, sent, run } = setup();
    await run(5, true);
    expect(sent).toEqual([]);
    await run(121);
    expect(sent.map((r) => r.seconds)).toEqual([1, 61, 121]);
    expect(sent[0]).toMatchObject({ visit: 'v1', bookId: 'b1', hidden: false, paused: false });
    reporter.end();
    reporter.end();
    expect(sent.slice(3)).toEqual([{ visit: 'v1', ended: true }]);
  });

  it('says nothing of a dictionary lookup, tells a pause that lasts, and the resume at once', async () => {
    const { sent, run } = setup();
    await run(3);
    await run(PAUSE_SETTLE_MS / 1000 - 1, true);
    await run(3);
    expect(sent).toHaveLength(1);
    await run(30, true);
    expect(sent.map((r) => r.paused)).toEqual([false, true]);
    await run(1);
    expect(sent.map((r) => r.paused)).toEqual([false, true, false]);
  });

  it('tells a pause at once when the page goes to the background', async () => {
    const { reporter, sent, run } = setup();
    await run(3);
    reporter.observe({ seconds: 3, chars: 9, pages: null, wordRatio: null, paused: true });
    reporter.hidden();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)?.paused).toBe(true);
  });

  it('stops when the server doesn’t want this visit', async () => {
    const send = vi.fn(async () => ({ on: false, updateSeconds: 60 }));
    const { run } = setup({ send });
    await run(200);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('never throws or waits, whatever fails, and asks once per interval', async () => {
    const failing = vi.fn(async () => {
      throw new Error('unreachable');
    });
    const a = setup({ send: failing });
    await a.run(121);
    a.reporter.end();
    expect(failing).toHaveBeenCalledTimes(4);

    const hanging = vi.fn(() => new Promise<never>(() => {}));
    const b = setup({ send: hanging });
    await b.run(121);
    expect(hanging).toHaveBeenCalledTimes(1);

    const c = setup({
      send: () => {
        throw new Error('no fetch');
      }
    });
    await c.run(3);
    expect(() => c.reporter.end()).not.toThrow();
  });

  it('ends a book closed while a report was on its way', async () => {
    const sent: NowReading[] = [];
    let answer = () => {};
    const { reporter, run } = setup({
      send: (r) => {
        sent.push(r);
        return new Promise((resolve) => {
          answer = () => resolve({ on: true, updateSeconds: 60 });
        });
      }
    });
    await run(1);
    const first = answer;
    reporter.end();
    first();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.at(-1)).toEqual({ visit: 'v1', ended: true });
    expect(sent).toHaveLength(3);
  });
});
