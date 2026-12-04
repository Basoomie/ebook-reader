/**
 * Series audit R6 (2026-12-03): two books far apart in length whose stage-3 pair is "kept both"
 * with the text the same only one way are two books for store ids (化物語（上）: the digital
 * edition in three parts inside the 講談社BOX edition's two), and which of them an id is can't be
 * told: the group is listed, never settled by the books' own evidence or a title both share.
 */
import { describe, expect, it } from 'vitest';
import { stage3PairAnswer } from '../src/cleanup/stage4/analysis';
import { clusters, decideGroup, sameBook, type SidBook } from '../src/cleanup/shared-ids/rules';

const book = (over: Partial<SidBook> & { uuid: string }): SidBook => ({
  calibreId: 1,
  titles: [over.uuid],
  series: null,
  index: null,
  evidence: {},
  printedIsbns: [],
  ...over,
});

// 6345 digital 126,546 characters inside 56358 講談社BOX 243,640 (0.98 / 0.51), both 物語 1.
const digital = book({
  uuid: 'd',
  titles: ['化物語 （上）'],
  series: '物語',
  index: 1,
  chars: 126_546,
  evidence: { isbn: ['9784062836029'], bookmeter: ['580220'] },
});
const box = book({ uuid: 'p', titles: ['化物語（上）'], series: '物語', index: 1, chars: 243_640 });
const part = () => 'part' as const;

describe("stage 3's answer", () => {
  it('kept both with the text shared one way is part of one text', () => {
    const one = { class: 'keep_both', rule: 'review', a_in_b: 0.98, b_in_a: 0.51 };
    expect(stage3PairAnswer(one, 0.8)).toBe('part');
    expect(stage3PairAnswer({ ...one, b_in_a: 0.85 }, 0.8)).toBe('same');
    // Shares not read (an older row): as before.
    expect(stage3PairAnswer({ class: 'keep_both', rule: 'review' }, 0.8)).toBe('same');
    expect(
      stage3PairAnswer({ class: 'duplicate', rule: 'superset', a_in_b: 1, b_in_a: 0.3 }, 0.8),
    ).toBe('same');
  });
});

describe('two editions that split a work differently', () => {
  it('are two books when their lengths are far apart, one when close', () => {
    expect(sameBook(digital, box, part)).toBe(false);
    expect(sameBook(digital, box, () => 'same')).toBe(true);
    // Close lengths (a revised edition with a little more): one book, as before.
    const near = book({ ...box, chars: 150_000 });
    expect(sameBook(digital, near, part)).toBe(true);
    // A broken copy stays the book's.
    const broken = book({ ...box, uuid: 'b', titles: ['化物語 （上）'], chars: 300 });
    expect(sameBook(digital, broken, part)).toBe(true);
  });

  it("their shared id is listed, never settled by one book's own evidence", () => {
    const d = decideGroup('isbn', '9784062836029', [digital, box], part, null);
    expect(d).toEqual({
      kind: 'review',
      why: 'Two editions of one work, or a collection and a work in it, hold it',
    });
    // Nor by a record whose title both share.
    const r = decideGroup('isbn', '9784062836029', [digital, box], part, ['化物語 上']);
    expect(r.kind).toBe('review');
  });

  it('other groups are decided as before', () => {
    // Two volumes of a series, no stage-3 pair: the record settles.
    const v1 = book({
      uuid: 'v1',
      titles: ['探偵はもう、死んでいる。1'],
      series: '探偵はもう、死んでいる。',
      index: 1,
    });
    const v2 = book({
      uuid: 'v2',
      titles: ['探偵はもう、死んでいる。2'],
      series: '探偵はもう、死んでいる。',
      index: 2,
    });
    const d = decideGroup('isbn', '9784040000000', [v1, v2], () => null, [
      '探偵はもう、死んでいる。2',
    ]);
    expect(d).toMatchObject({ kind: 'settled', keep: ['v2'], lose: ['v1'], how: 'record' });
    // A part pair of close lengths joins: one book, nothing to decide.
    const near = book({ ...box, chars: 150_000 });
    expect(clusters([digital, near], part)).toHaveLength(1);
    expect(decideGroup('isbn', '9784062836029', [digital, near], part, null)).toEqual({
      kind: 'same',
    });
  });
});
