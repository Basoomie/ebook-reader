/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { audienceText, changesAudience, type BookAudience } from './audience';
import { describeQuery } from './query/describe';
import { parseQuery } from './query/parse';

const values = (q: string) => {
  const parsed = parseQuery(q);
  if (!parsed.ok) return parsed.error.message;
  const [term] = parsed.query.terms;
  return term.type === 'audience' ? term.values : term.type;
};

describe('audience:', () => {
  it('takes the English words and the names the panel shows, in any width', () => {
    expect(values('audience:female,bl')).toEqual(['female', 'bl']);
    expect(values('AUDIENCE：女性向け,ＢＬ,不明')).toEqual(['female', 'bl', 'unknown']);
    expect(values('audience:=male')).toEqual(['male']);
  });

  it('says what it takes when it is wrong or empty', () => {
    expect(values('audience:boys')).toBe(
      "“boys” isn't an audience. Use male, female, bl, tl or unknown."
    );
    expect(values('audience: 猫')).toBe(
      'audience: needs a value: male, female, bl, tl or unknown.'
    );
  });

  it('reads back in words', () => {
    expect(JSON.stringify(describeQuery('audience:male,unknown -audience:bl'))).toContain(
      'for male readers or audience not known'
    );
    expect(JSON.stringify(describeQuery('-audience:bl'))).toContain('not BL');
  });
});

describe('the book page', () => {
  it('names the audience with its genre', () => {
    expect(audienceText(2, ['マンガ', 'ボーイズラブ'])).toBe('女性向け · BL');
    expect(audienceText(3, [])).toBe('男女向け');
    expect(audienceText(2, ["Teens' love"], true)).toBe('For female readers · TL');
  });

  it('Save is on only when a book would change', () => {
    const now: BookAudience = {
      value: 2,
      auto: 2,
      mine: false,
      volumes: [
        { value: 2, mine: false },
        { value: 4, mine: true }
      ]
    };
    expect(changesAudience(now, 2, false)).toBe(false);
    expect(changesAudience(now, 2, true)).toBe(true);
    expect(changesAudience(now, null, false)).toBe(false);
    expect(changesAudience(now, null, true)).toBe(true);
  });
});
