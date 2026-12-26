/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArrivalsStatus } from './arrivals-text';
import { arrivalsReportLines } from './arrivals-text';

const asked = vi.hoisted(() => ({ copies: [] as { message: string[] }[], answer: false }));
vi.mock('$lib/confirm/confirm', () => ({
  confirmDestructive: async (o: { message: string[] }) => {
    asked.copies.push(o);
    return asked.answer;
  }
}));
import { confirmStartOver, type StartOverLoss } from './start-over';

const api = (loss: Partial<StartOverLoss>) => ({
  startOverLoss: async () => ({ marks: 0, right: 0, wrong: 0, open: 0, choices: 0, ...loss })
});

describe('starting a card over asks first (the user, 2026-12-25)', () => {
  beforeEach(() => {
    asked.copies = [];
    asked.answer = false;
  });

  it('says how many marks, choices and suggestions go; the answer decides', async () => {
    const loss = { marks: 50, right: 49, wrong: 1, open: 2, choices: 1 };
    expect(await confirmStartOver(api(loss), 'move', 'Select again')).toBe(false);
    expect(asked.copies[0]).toMatchObject({ title: 'Select again?', irreversible: true });
    const text = asked.copies[0].message.join(' ');
    expect(text).toContain('deletes the 50 marks of the spot check (49 Right, 1 Wrong)');
    expect(text).toContain('1 choice you made');
    expect(text).toContain('2 suggestions not written yet go too');
    asked.answer = true;
    expect(await confirmStartOver(api(loss), 'move', 'Select again')).toBe(true);
  });

  it('nothing to lose: no question; a count that fails: nothing goes on', async () => {
    expect(await confirmStartOver(api({}), 'links', 'Look again from the start')).toBe(true);
    expect(asked.copies).toEqual([]);
    const broken = { startOverLoss: () => Promise.reject(new Error('No answer')) };
    await expect(confirmStartOver(broken, 'links', 'Look again from the start')).rejects.toThrow(
      'No answer'
    );
  });
});

describe('a daily run names the books it kept', () => {
  const report = (keptChanged?: object) =>
    arrivalsReportLines({
      last: { report: { mode: 'on', formats: {}, outcomes: {}, written: {}, keptChanged } }
    } as unknown as ArrivalsStatus);

  it('each with its reason, and how many more; nothing when none was kept', () => {
    const book = { calibreId: 12, title: 'A', why: 'The files are no longer identical' };
    expect(report({ total: 1, books: [book] })).toEqual([
      'Kept, not removed: 1 copy that changed after the run looked at it.',
      'A (Calibre #12): The files are no longer identical.'
    ]);
    expect(report({ total: 103, books: [book] }).at(-1)).toBe('And 102 more.');
    expect(report()).toEqual([]);
  });
});
