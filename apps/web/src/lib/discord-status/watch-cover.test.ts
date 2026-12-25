/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchCover } from './watch-cover';

let page: EventTarget & { visibilityState: string };
let calls: string[];
let eink: boolean;
let stop: () => void;

const key = (name: string) =>
  window.dispatchEvent(Object.assign(new Event('keydown'), { key: name }));
const touch = () => page.dispatchEvent(new Event('pointerdown'));

beforeEach(() => {
  page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', page);
  calls = [];
  eink = true;
  stop = watchCover({
    eink: () => eink,
    closed: () => calls.push('closed'),
    opened: () => calls.push('opened')
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('an e-reader’s case cover', () => {
  it('closes once with its key, and opens with the next touch or key', () => {
    touch();
    key('Alt');
    key('Alt');
    touch();
    touch();
    key('Alt');
    key('PageDown');
    expect(calls).toEqual(['closed', 'opened', 'closed', 'opened']);
  });

  it('is left to the page when that was hidden too', () => {
    key('Alt');
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    touch();
    expect(calls).toEqual(['closed']);
  });

  it('means nothing outside E-ink mode, or once stopped', () => {
    eink = false;
    key('Alt');
    touch();
    eink = true;
    stop();
    key('Alt');
    expect(calls).toEqual([]);
  });
});
