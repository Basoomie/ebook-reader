/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { parseQuery, QUERY_LIMITS, usesBookState, usesRegex, type QueryTerm } from './parse';

const IDEOGRAPHIC_SPACE = String.fromCharCode(0x3000);

function terms(text: string): QueryTerm[] {
  const result = parseQuery(text);
  if (!result.ok) throw new Error(`unexpected error: ${result.error.message}`);
  return result.query.terms;
}

/** Terms without their spans, for compact expectations. */
function shapes(text: string) {
  return terms(text).map(({ start: _s, end: _e, ...rest }) => rest);
}

function error(text: string) {
  const result = parseQuery(text);
  if (result.ok) throw new Error(`expected an error for ${text}`);
  return result.error;
}

const text = (value: string, exact = false) => ({ kind: 'text', value, exact });

describe('parseQuery: plain text', () => {
  it('splits on whitespace, including the ideographic space', () => {
    expect(shapes(`薬屋 日向${IDEOGRAPHIC_SPACE}夏\t外伝`)).toEqual([
      { type: 'any', negated: false, matcher: text('薬屋') },
      { type: 'any', negated: false, matcher: text('日向') },
      { type: 'any', negated: false, matcher: text('夏') },
      { type: 'any', negated: false, matcher: text('外伝') }
    ]);
  });

  it('is empty for an empty or blank query', () => {
    expect(terms('')).toEqual([]);
    expect(terms(`  ${IDEOGRAPHIC_SPACE} `)).toEqual([]);
  });

  it('keeps quoted phrases together', () => {
    expect(shapes('"Jane Doe" x')).toEqual([
      { type: 'any', negated: false, matcher: text('Jane Doe') },
      { type: 'any', negated: false, matcher: text('x') }
    ]);
  });

  it('runs an unclosed quote to the end', () => {
    expect(shapes('"unclosed phrase')).toEqual([
      { type: 'any', negated: false, matcher: text('unclosed phrase') }
    ]);
  });

  it('treats unknown field names and slashes inside words as text', () => {
    expect(shapes('Re:ゼロ Fate/stay 1/2 Re：ゼロ titles:x')).toEqual(
      ['Re:ゼロ', 'Fate/stay', '1/2', 'Re：ゼロ', 'titles:x'].map((v) => ({
        type: 'any',
        negated: false,
        matcher: text(v)
      }))
    );
  });

  it('treats an unclosed /pattern as text', () => {
    expect(shapes('/unclosed')).toEqual([
      { type: 'any', negated: false, matcher: text('/unclosed') }
    ]);
  });

  it('ignores empty terms', () => {
    expect(terms('- "" //')).toEqual([]);
  });

  it('keeps commas in plain text', () => {
    expect(shapes('a,b')).toEqual([{ type: 'any', negated: false, matcher: text('a,b') }]);
  });

  it('records the span of each term', () => {
    const [a, b] = terms('ab  author:"x y"');
    expect([a.start, a.end]).toEqual([0, 2]);
    expect([b.start, b.end]).toEqual([4, 16]);
  });
});

describe('parseQuery: negation', () => {
  it('negates any kind of term', () => {
    expect(shapes('-外伝 -status:completed -/^a/')).toEqual([
      { type: 'any', negated: true, matcher: text('外伝') },
      { type: 'status', negated: true, values: ['completed'] },
      { type: 'any', negated: true, matcher: { kind: 'regex', source: '^a', ignoreCase: false } }
    ]);
  });

  it('negates only once', () => {
    expect(shapes('--x')).toEqual([{ type: 'any', negated: true, matcher: text('-x') }]);
  });
});

describe('parseQuery: author, series and tag', () => {
  it('reads substring and exact values, case-insensitive field names', () => {
    expect(shapes('author:日向 Series:=薬屋のひとりごと TAG:SF')).toEqual([
      { type: 'field', field: 'author', negated: false, matchers: [text('日向')] },
      {
        type: 'field',
        field: 'series',
        negated: false,
        matchers: [text('薬屋のひとりごと', true)]
      },
      { type: 'field', field: 'tag', negated: false, matchers: [text('SF')] }
    ]);
  });

  it('reads illustrator: like author: (the longest field name)', () => {
    expect(shapes('illustrator:あずーる Illustrator:="Smith, John",/^B/ -illustrator：x')).toEqual([
      { type: 'field', field: 'illustrator', negated: false, matchers: [text('あずーる')] },
      {
        type: 'field',
        field: 'illustrator',
        negated: false,
        matchers: [text('Smith, John', true), { kind: 'regex', source: '^B', ignoreCase: false }]
      },
      { type: 'field', field: 'illustrator', negated: true, matchers: [text('x')] }
    ]);
    expect(error('illustrator:').message).toMatch(/illustrator: needs a value/);
    // A longer unknown word with a colon stays plain text.
    expect(shapes('illustrators:x')).toEqual([
      { type: 'any', negated: false, matcher: text('illustrators:x') }
    ]);
  });

  it('accepts a full-width colon after a known field', () => {
    expect(shapes('tag：ライトノベル')).toEqual([
      { type: 'field', field: 'tag', negated: false, matchers: [text('ライトノベル')] }
    ]);
  });

  it('splits unquoted values at commas (any of them)', () => {
    expect(shapes('tag:A,B,,C')).toEqual([
      { type: 'field', field: 'tag', negated: false, matchers: [text('A'), text('B'), text('C')] }
    ]);
  });

  it('applies = to every alternative', () => {
    expect(shapes('tag:=A,B')).toEqual([
      { type: 'field', field: 'tag', negated: false, matchers: [text('A', true), text('B', true)] }
    ]);
  });

  it('never splits a quoted value', () => {
    expect(shapes('author:"Doe, Jane",Smith')).toEqual([
      {
        type: 'field',
        field: 'author',
        negated: false,
        matchers: [text('Doe, Jane'), text('Smith')]
      }
    ]);
  });

  it('accepts patterns as values', () => {
    expect(shapes('author:/^東野/ series:/外伝$/i,本')).toEqual([
      {
        type: 'field',
        field: 'author',
        negated: false,
        matchers: [{ kind: 'regex', source: '^東野', ignoreCase: false }]
      },
      {
        type: 'field',
        field: 'series',
        negated: false,
        matchers: [{ kind: 'regex', source: '外伝$', ignoreCase: true }, text('本')]
      }
    ]);
  });

  it('keeps two tag terms as two terms (all of them)', () => {
    expect(terms('tag:A tag:B').map((t) => t.type)).toEqual(['field', 'field']);
  });

  it('needs a value', () => {
    expect(error('author:').message).toMatch(/author: needs a value/);
    expect(error('x tag:"" y')).toMatchObject({ start: 2 });
    expect(error('series:,').message).toMatch(/series: needs a value/);
  });
});

describe('parseQuery: title', () => {
  const regex = (source: string, ignoreCase = false) => ({ kind: 'regex', source, ignoreCase });

  it('reads title: like the other name fields: text, = and any of', () => {
    expect(shapes('title:十二国記 Title:="月の影 影の海",魔性の子 title：ｘ')).toEqual([
      { type: 'field', field: 'title', negated: false, matchers: [text('十二国記')] },
      {
        type: 'field',
        field: 'title',
        negated: false,
        matchers: [text('月の影 影の海', true), text('魔性の子', true)]
      },
      { type: 'field', field: 'title', negated: false, matchers: [text('ｘ')] }
    ]);
  });

  it('reads /pattern/ and /pattern/i values', () => {
    expect(shapes('title:/十二国記/ title:/^小野不由美$/')).toEqual([
      { type: 'field', field: 'title', negated: false, matchers: [regex('十二国記')] },
      { type: 'field', field: 'title', negated: false, matchers: [regex('^小野不由美$')] }
    ]);
    expect(shapes('title:/^the/i,/外伝$/')).toEqual([
      {
        type: 'field',
        field: 'title',
        negated: false,
        matchers: [regex('^the', true), regex('外伝$')]
      }
    ]);
  });

  it('negates and combines with other terms', () => {
    expect(shapes('title:/[目見]/ -status:completed -title:外伝')).toEqual([
      { type: 'field', field: 'title', negated: false, matchers: [regex('[目見]')] },
      { type: 'status', negated: true, values: ['completed'] },
      { type: 'field', field: 'title', negated: true, matchers: [text('外伝')] }
    ]);
    expect(usesRegex({ terms: terms('title:/[目見]/') })).toBe(true);
    expect(usesRegex({ terms: terms('title:目') })).toBe(false);
  });

  it('takes a long character class (about 190 kanji)', () => {
    const kanji = Array.from({ length: 190 }, (_, i) => String.fromCharCode(0x4e00 + i * 7)).join(
      ''
    );
    expect(shapes(`title:/[${kanji}]/ -status:completed`)).toEqual([
      { type: 'field', field: 'title', negated: false, matchers: [regex(`[${kanji}]`)] },
      { type: 'status', negated: true, values: ['completed'] }
    ]);
  });

  it('needs a value and a valid pattern', () => {
    expect(error('title:').message).toMatch(/title: needs a value/);
    expect(error('title:/(/').message).toMatch(/isn't valid/);
    expect(error('title:/x/g').message).toMatch(/Only the i flag/);
  });

  it('takes a /pattern/ on every name field', () => {
    for (const field of ['title', 'author', 'illustrator', 'series', 'tag']) {
      expect(shapes(`${field}:/^a b/i -${field}:/c/`)).toEqual([
        { type: 'field', field, negated: false, matchers: [regex('^a b', true)] },
        { type: 'field', field, negated: true, matchers: [regex('c')] }
      ]);
    }
  });
});

describe('parseQuery: chars', () => {
  const bounds = (q: string) => {
    const [t] = terms(q);
    return t.type === 'chars' ? [t.min, t.max] : null;
  };

  it('reads comparisons, ranges, separators and k', () => {
    expect(bounds('chars:<150000')).toEqual([null, 149999]);
    expect(bounds('chars:<=150,000')).toEqual([null, 150000]);
    expect(bounds('chars:>50k')).toEqual([50001, null]);
    expect(bounds('chars:>=1.5k')).toEqual([1500, null]);
    expect(bounds('chars:=12_345')).toEqual([12345, 12345]);
    expect(bounds('chars:12345')).toEqual([12345, 12345]);
    expect(bounds('chars:50000-150000')).toEqual([50000, 150000]);
    expect(bounds('chars:50k-150k')).toEqual([50000, 150000]);
  });

  it('rejects anything that is not a number', () => {
    for (const q of ['chars:', 'chars:<', 'chars:abc', 'chars:<-5', 'chars:1-2-3', 'chars:"5"']) {
      expect(error(q).message, q).toMatch(/chars/);
    }
    expect(error('chars:9-1').message).toMatch(/smaller one/);
  });
});

describe('parseQuery: level (the Natively level)', () => {
  const bounds = (q: string) => {
    const [t] = terms(q);
    return t.type === 'level' ? [t.min, t.max, t.negated] : null;
  };

  it('reads comparisons and ranges like chars:', () => {
    expect(bounds('level:<25')).toEqual([null, 24, false]);
    expect(bounds('level:<=25')).toEqual([null, 25, false]);
    expect(bounds('level:>30')).toEqual([31, null, false]);
    expect(bounds('level:>=30')).toEqual([30, null, false]);
    expect(bounds('level:29')).toEqual([29, 29, false]);
    expect(bounds('Level：20-29')).toEqual([20, 29, false]);
    expect(bounds('-level:20-29')).toEqual([20, 29, true]);
  });

  it('takes plain whole numbers only', () => {
    for (const q of ['level:', 'level:k', 'level:2k', 'level:1,000', 'level:abc', 'level:1-2-3']) {
      expect(error(q).message, q).toMatch(/level/);
    }
    expect(error('level:30-20').message).toMatch(/smaller one/);
  });
});

describe('parseQuery: rating, myrating, ratings and readers (store ratings)', () => {
  const bounds = (q: string) => {
    const [t] = terms(q);
    return 'min' in t ? [t.type, t.min, t.max, t.negated] : null;
  };

  it('reads stars as tenths; a bare whole number is that star', () => {
    expect(bounds('rating:>=4')).toEqual(['rating', 40, null, false]);
    expect(bounds('rating:>4')).toEqual(['rating', 41, null, false]);
    expect(bounds('rating:<3.5')).toEqual(['rating', null, 34, false]);
    expect(bounds('rating:<=4.5')).toEqual(['rating', null, 45, false]);
    expect(bounds('rating:4')).toEqual(['rating', 40, 49, false]);
    expect(bounds('rating:5')).toEqual(['rating', 50, 50, false]);
    expect(bounds('rating:4.5')).toEqual(['rating', 45, 45, false]);
    expect(bounds('rating:=4')).toEqual(['rating', 40, 40, false]);
    expect(bounds('Rating：4-4.5')).toEqual(['rating', 40, 45, false]);
    expect(bounds('-myrating:>=4')).toEqual(['myrating', 40, null, true]);
  });

  it('reads counts like chars:', () => {
    expect(bounds('ratings:>=100')).toEqual(['ratings', 100, null, false]);
    expect(bounds('ratings:<20')).toEqual(['ratings', null, 19, false]);
    expect(bounds('readers:>=1k')).toEqual(['readers', 1000, null, false]);
    expect(bounds('readers:1,000-5k')).toEqual(['readers', 1000, 5000, false]);
  });

  it('says what went wrong', () => {
    for (const q of ['rating:', 'rating:6', 'rating:4.55', 'rating:abc', 'rating:1-2-3']) {
      expect(error(q).message, q).toMatch(/rating/);
    }
    expect(error('rating:4.5-4').message).toMatch(/smaller one/);
    expect(error('ratings:abc').message).toMatch(/ratings:>=100/);
    expect(error('readers:').message).toMatch(/readers: needs a number/);
  });

  it('keeps plain words that only start like a field', () => {
    expect(shapes('ratingless')).toEqual([
      { type: 'any', negated: false, matcher: { kind: 'text', value: 'ratingless', exact: false } }
    ]);
  });
});

describe('parseQuery: status and favorite', () => {
  it('reads one or more statuses, ignoring case and repeats', () => {
    expect(shapes('status:Reading,completed,reading')).toEqual([
      { type: 'status', negated: false, values: ['reading', 'completed'] }
    ]);
  });

  it('rejects unknown statuses and empty values', () => {
    expect(error('status:foo').message).toMatch(/"foo" isn't a status/);
    expect(error('status:').message).toMatch(/needs a value/);
  });

  it('reads favorite:yes and favorite:no only', () => {
    expect(shapes('favorite:yes favorite:NO')).toEqual([
      { type: 'favorite', negated: false, value: true },
      { type: 'favorite', negated: false, value: false }
    ]);
    expect(error('favorite:maybe').message).toMatch(/favorite:yes/);
    expect(error('favorite:yes,no').message).toMatch(/favorite:yes/);
  });

  it('tells when book state is used', () => {
    expect(usesBookState(parsed('a status:reading'))).toBe(true);
    expect(usesBookState(parsed('-favorite:yes'))).toBe(true);
    expect(usesBookState(parsed('a tag:b'))).toBe(false);
  });
});

function parsed(q: string) {
  const r = parseQuery(q);
  if (!r.ok) throw new Error(r.error.message);
  return r.query;
}

describe('parseQuery: regex', () => {
  it('reads /pattern/ and /pattern/i', () => {
    expect(shapes('/^薬屋.*[0-9]$/ /abc/i')).toEqual([
      {
        type: 'any',
        negated: false,
        matcher: { kind: 'regex', source: '^薬屋.*[0-9]$', ignoreCase: false }
      },
      { type: 'any', negated: false, matcher: { kind: 'regex', source: 'abc', ignoreCase: true } }
    ]);
  });

  it('allows spaces inside a pattern', () => {
    expect(shapes('/ごと [0-9]$/ x')).toEqual([
      {
        type: 'any',
        negated: false,
        matcher: { kind: 'regex', source: 'ごと [0-9]$', ignoreCase: false }
      },
      { type: 'any', negated: false, matcher: text('x') }
    ]);
  });

  it('allows escaped slashes and slashes in classes', () => {
    expect(shapes('/a\\/b/ /[/]x/')).toEqual([
      {
        type: 'any',
        negated: false,
        matcher: { kind: 'regex', source: 'a\\/b', ignoreCase: false }
      },
      { type: 'any', negated: false, matcher: { kind: 'regex', source: '[/]x', ignoreCase: false } }
    ]);
  });

  it('rejects invalid patterns and other flags', () => {
    expect(error('/(/').message).toMatch(/That pattern isn't valid/);
    expect(error('/a/g').message).toMatch(/Only the i flag/);
    expect(error('/usr/bin').message).toMatch(/put the text in quotes/);
  });

  it('limits the number and length of patterns', () => {
    expect(terms('/a/ /b/ /c/')).toHaveLength(3);
    expect(error('/a/ /b/ /c/ /d/').message).toMatch(/at most 3 patterns/);
    expect(error(`/${'a'.repeat(QUERY_LIMITS.maxRegexLength + 1)}/`).message).toMatch(
      /at most 200 characters/
    );
  });

  it('tells when a pattern is used', () => {
    expect(usesRegex(parsed('a /b/'))).toBe(true);
    expect(usesRegex(parsed('author:x,/y/'))).toBe(true);
    expect(usesRegex(parsed('a author:b 1/2'))).toBe(false);
  });
});

describe('parseQuery: limits', () => {
  it('limits the length', () => {
    expect(parseQuery('a'.repeat(QUERY_LIMITS.maxLength)).ok).toBe(true);
    expect(error('a'.repeat(QUERY_LIMITS.maxLength + 1)).message).toMatch(/at most 500 characters/);
  });

  it('limits the number of terms', () => {
    const many = Array.from({ length: QUERY_LIMITS.maxTerms }, (_, i) => `t${i}`).join(' ');
    expect(terms(many)).toHaveLength(16);
    expect(error(`${many} extra`).message).toMatch(/at most 16 parts/);
  });

  it('never throws on odd input', () => {
    for (const q of [
      '"',
      '/',
      '-',
      ':',
      'author:/',
      'tag:/x',
      '\\',
      '"/a/"',
      'author:"',
      '/[/',
      '-"'
    ]) {
      expect(() => parseQuery(q), q).not.toThrow();
    }
  });
});
