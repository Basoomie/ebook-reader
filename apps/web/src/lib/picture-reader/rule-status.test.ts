/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { ruleStatusLine } from './rule-status';

describe('the line under the picture-book switch', () => {
  it('says how many books the server has looked at', () => {
    const line = ruleStatusLine({ total: 70041, read: 70041, failed: 0, running: false });
    expect(line.text).toBe('The server has looked at the pages of 70,041 of 70,041 books.');
    expect(line.problem).toBe(false);
  });

  it('names the books that could not be read', () => {
    const line = ruleStatusLine({ total: 10, read: 10, failed: 2, running: false });
    expect(line.text).toContain('2 could not be read and stay in the text reader');
    expect(line.problem).toBe(false);
  });

  it('says the rest is being worked through while the server looks at books', () => {
    for (const status of [
      { total: 100, read: 40, failed: 0, running: true, background: false },
      { total: 100, read: 40, failed: 0, running: false, background: true }
    ]) {
      const line = ruleStatusLine(status);
      expect(line.text).toContain('working through the other 60');
      expect(line.problem).toBe(false);
    }
  });

  it('says exactly what is missing when the server is not looking at books', () => {
    for (const background of [false, undefined]) {
      const line = ruleStatusLine({ total: 100, read: 12, failed: 0, running: false, background });
      expect(line.problem).toBe(true);
      expect(line.text).toContain('not looking at the other 88');
      expect(line.text).toContain('PAGES_BACKGROUND=true');
      expect(line.text).toContain('stay in the text reader');
    }
  });

  it('says so when the server could not be asked', () => {
    const line = ruleStatusLine(null);
    expect(line.text).toContain('could not be read now');
    expect(line.problem).toBe(false);
  });
});
