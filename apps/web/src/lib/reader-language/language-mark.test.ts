/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { standingWords, type MarkStanding } from './language-mark';

describe('where a marked language stands', () => {
  it('says saved only when Calibre has it, and why when it hasn’t', () => {
    const words = (state: MarkStanding['state'], reason: string | null = null, again = false) =>
      standingWords({ state, reason, again });
    expect(words('in_calibre')).toBe('Saved in Calibre.');
    expect(words('not_written', 'the book is locked.', true)).toBe(
      'Not in Calibre: the book is locked. The reader uses it all the same, and it is tried again within the hour.'
    );
    expect(words('not_written')).toBe('Not in Calibre. The reader uses it all the same.');
    expect(words('waiting', 'The cleanup is off')).toBe('Not in Calibre yet: The cleanup is off.');
    for (const said of [standingWords(null), words('waiting'), words('no_answer')])
      expect(said).not.toMatch(/Saved/);
  });
});
