/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { ruleStatusLine } from './rule-status';

describe('the line under the picture-book switch', () => {
  it('says what Automatic goes by and how many books the server has looked at', () => {
    const line = ruleStatusLine({
      total: 70041,
      read: 612,
      failed: 0,
      running: false,
      background: true
    });
    expect(line.text).toBe(
      'Books the cleanup labelled as manga open in the picture reader. The server has looked at the pages of 612 books; it looks at each new book as it arrives.'
    );
    expect(line.problem).toBe(false);
  });

  it('counts one book as one book, and names the books that could not be read', () => {
    expect(
      ruleStatusLine({ total: 10, read: 1, failed: 0, running: false, background: true }).text
    ).toContain('the pages of 1 book;');
    const line = ruleStatusLine({
      total: 10,
      read: 10,
      failed: 2,
      running: true,
      background: true
    });
    expect(line.text).toContain('2 could not be read and stay in the text reader');
    expect(line.problem).toBe(false);
  });

  it('says exactly what is off when the server is not looking at new books', () => {
    const line = ruleStatusLine({
      total: 100,
      read: 12,
      failed: 0,
      running: false,
      background: false
    });
    expect(line.problem).toBe(true);
    expect(line.text).toContain('not looking at new books');
    expect(line.text).toContain('PAGES_BACKGROUND=false');
    expect(line.text).toContain('until you set it yourself');
  });

  it('does not warn about a server that does not say (an older one)', () => {
    const line = ruleStatusLine({ total: 100, read: 12, failed: 0, running: false });
    expect(line.problem).toBe(false);
  });

  it('says so when the server could not be asked', () => {
    const line = ruleStatusLine(null);
    expect(line.text).toContain('could not be read now');
    expect(line.text).toContain('labelled as manga');
    expect(line.problem).toBe(false);
  });
});
