/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import { etaText } from './cleanup-text';
import {
  addedText,
  addedVerb,
  aiBatchLines,
  bookmeterBar,
  bookmeterDailyLines,
  bookmeterLines,
  dailyListed,
  SOURCE_LABELS,
  sourceText,
  spotLine,
  type BookmeterMatch,
  type BookmeterStatus
} from './bookmeter-text';

function status(over: Partial<BookmeterStatus> = {}): BookmeterStatus {
  return {
    mode: 'analyse',
    pausedReason: null,
    pausedDetail: null,
    stage4Done: true,
    progress: {
      run: 1,
      phase: 'stores',
      books: 52120,
      counts: {
        looked: 52120,
        before: 13508,
        yours: 2,
        hasId: 0,
        notSearched: 0,
        leftOut: 61,
        rules: 23017,
        near: 6878,
        second: 1062,
        none: 7594
      },
      ai: { items: 6878, accepted: 4800, notAccepted: 2078, wait: null, costUsd: 2.71 },
      second: { books: 1062, asked: 1700, found: 300 },
      stores: { asked: 28117, answered: 100, failed: 2 },
      propose: { proposed: 0, held: 0, nothing: 0, yours: 0 },
      spot: { drawnAt: null, size: 0 },
      write: { waiting: null, batches: [], finishedAt: null },
      labeled: null,
      finishedAt: null
    },
    bar: { phase: 'stores', done: 100, total: 28117, leftMs: 5 * 3600_000, measured: false },
    books: {},
    proposals: {},
    spot: { size: 0, right: 0, wrong: 0, open: 0 },
    spotPassed: false,
    siteWait: null,
    ...over
  };
}

describe('More Bookmeter matches: the lines about new books', () => {
  const daily = {
    run: 3,
    phase: 'done' as const,
    books: 0,
    queued: 0,
    pending: 0,
    listed: { rules: 8, ai: 700, second: 40 },
    none: 1200,
    costUsd: 0.4649,
    waiting: null,
    finishedAt: 1
  };

  it('says nothing for a server from before the daily pass, and that an Off card looks at nothing', () => {
    expect(bookmeterDailyLines(status())).toEqual([]);
    expect(bookmeterDailyLines(status({ mode: 'off', daily }))).toEqual([
      'New books: not looked at while this step is Off.'
    ]);
  });

  it('says the matches are listed and none is written, with the counts and the cost', () => {
    const lines = bookmeterDailyLines(status({ mode: 'on', daily }));
    expect(lines[0]).toMatch(/listed in “New books’ matches” and none is written/);
    expect(lines[1]).toBe(
      'New books so far: 748 matches listed, not written (8 by the rules, 700 by the AI check, 40 by the second search); 1,200 books looked at with no match; AI check so far $0.46.'
    );
    expect(lines).toHaveLength(2);
    expect(dailyListed(status({ daily }))).toBe(748);
  });

  it('says how many books the last finished look went through, when the server says', () => {
    const lines = bookmeterDailyLines(status({ mode: 'on', daily: { ...daily, lastBooks: 1948 } }));
    expect(lines[2]).toBe('Its last look went through 1,948 new books.');
    expect(lines).toHaveLength(3);
    expect(bookmeterDailyLines(status({ mode: 'on', daily: { ...daily, lastBooks: 1 } }))[2]).toBe(
      'Its last look went through 1 new book.'
    );
    // Not while a pass works: that line says the books it is looking at now.
    const working = bookmeterDailyLines(
      status({ mode: 'on', daily: { ...daily, phase: 'ai', books: 60, lastBooks: 1948 } })
    );
    expect(working.filter((x) => x.startsWith('Its last look'))).toEqual([]);
  });

  it('says what it is doing and what waits', () => {
    const lines = bookmeterDailyLines(
      status({
        mode: 'analyse',
        daily: {
          ...daily,
          phase: 'ai',
          books: 60,
          queued: 12,
          pending: 1,
          waiting: 'the daily limit'
        }
      })
    );
    expect(lines[2]).toBe(
      'Looking at 60 new books now: the AI check on the near misses (the daily limit).'
    );
    expect(lines[3]).toBe(
      '12 books wait for the next look; 1 book waits until “Details from the stores” has finished with it.'
    );
  });

  it('says which matches are written by themselves, and why not when they are listed', () => {
    const proven = { ...daily, listed: { ...daily.listed, proof: 153 }, written: 150 };
    const on = bookmeterDailyLines(status({ mode: 'on', daily: { ...proven, writes: 'on' } }));
    expect(on[0]).toBe(
      'New books: each daily run hands its books to this step. A match proven twice (a listing’s own store list names an id the book already holds, and the authors and volume agree) is written by itself. Every other match, and one whose listing may be another edition’s, is listed in “New books’ matches” and not written.'
    );
    expect(on[1]).toMatch(/^New books so far: 153 matches proven twice, 150 of them written; 748 /);
    expect(dailyListed(status({ daily: proven }))).toBe(901);
    expect(
      bookmeterDailyLines(
        status({ mode: 'analyse', daily: { ...proven, writes: 'card-not-on' } })
      )[0]
    ).toMatch(/written by itself only while this step is On; now it is listed\./);
    expect(
      bookmeterDailyLines(
        status({ mode: 'on', daily: { ...proven, writes: 'rules-not-approved' } })
      )[0]
    ).toMatch(/is listed: that rule changed since it was checked/);
  });

  it('names the matches of the same title, number and author beside those proven twice', () => {
    const both = { ...daily, listed: { ...daily.listed, proof: 153, plain: 461 }, written: 600 };
    const on = bookmeterDailyLines(status({ mode: 'on', daily: { ...both, writes: 'on' } }));
    expect(on[0]).toBe(
      'New books: each daily run hands its books to this step. A match proven twice (a listing’s own store list names an id the book already holds, and the authors and volume agree), or one whose listing has the book’s own title, number and one of its authors (a comic’s listing for a manga, a text book’s for a text book), is written by itself. Every other match, and one whose listing may be another edition’s, is listed in “New books’ matches” and not written.'
    );
    expect(on[1]).toMatch(
      /^New books so far: 153 matches proven twice and 461 of the same title, number and author, 600 of them written; 748 /
    );
    expect(dailyListed(status({ daily: both }))).toBe(1362);
    expect(SOURCE_LABELS.plain).toBe('same title and author');
    expect(on).toHaveLength(2);
    const two = bookmeterDailyLines(
      status({ mode: 'on', daily: { ...both, shared: 244, writes: 'on' } })
    );
    expect(two[2]).toBe(
      '244 matches of the same title, number and author stay listed: two of your books match the one listing (two copies of a volume), and a listing is given to one book only.'
    );
  });

  it('names what a match’s change is now', () => {
    const m = (state: string) => ({ proposal: { state, added: {}, reason: null } }) as never;
    expect(['listed', 'proposed', 'applied', 'undone'].map((s) => addedVerb(m(s)))).toEqual([
      'Would add',
      'Adds',
      'Added',
      'Added, then undone'
    ]);
  });

  it('before the first pass only says what will happen', () => {
    expect(
      bookmeterDailyLines(status({ mode: 'on', daily: { ...daily, run: null, phase: 'idle' } }))
    ).toHaveLength(1);
  });
});

describe('More Bookmeter matches: the card text', () => {
  it("shows the step, its count and the time left at Bookmeter's pace until measured", () => {
    expect(bookmeterBar(status())).toEqual({
      label: 'Step 4 of 5: Reading the store lists (100 of 28,117)',
      fraction: 100 / 28117,
      eta: "about 5 h left (counted at Bookmeter's pace until measured)"
    });
    expect(bookmeterBar(status({ mode: 'off' }))).toBeNull();
  });

  it('shows the write to Calibre with its count, and the time left once measured', () => {
    const write = (leftMs: number | null) =>
      status({
        mode: 'on',
        bar: { phase: 'write', done: 1500, total: 27267, leftMs, measured: leftMs !== null }
      });
    expect(bookmeterBar(write(null))).toEqual({
      label: 'Writing to Calibre (1,500 of 27,267)',
      fraction: 1500 / 27267,
      eta: null
    });
    expect(bookmeterBar(write(80 * 60_000))?.eta).toBe(etaText(80 * 60_000));
  });

  it('says what was found by source and what is left alone', () => {
    const lines = bookmeterLines(status());
    expect(lines[0]).toBe(
      'Looked at 52,120 of 52,120 books: 13,508 already matched (kept), 23,017 new by the rules, 6,878 near misses for the AI check, 1,062 with no results to search again, 7,594 without a match.'
    );
    expect(lines[1]).toBe(
      'Left alone: 2 with store links you edited, 61 bonus stories or omnibus editions (not searched again).'
    );
    expect(lines[2]).toBe(
      'AI check: 4,800 of 6,878 accepted (both models said yes), $2.71 so far.'
    );
    expect(lines).toContain('Store lists: 100 of 28,117 read (2 failed: the Bookmeter id alone).');
  });

  it('says how many matches are not listed as another edition by their page count', () => {
    expect(bookmeterLines(status()).some((l) => l.includes('not listed'))).toBe(false);
    const s = status();
    s.progress.propose.otherCut = 46;
    expect(bookmeterLines(s)).toContain(
      "46 not listed: the listing's page count is far from the book's file (another edition's volume), or it gives none in a series where that happened."
    );
  });

  it('a look again: its steps, what it leaves alone and lists, and a spot check without a wrong one', () => {
    const s = status({ spotMaxWrong: 0, spot: { size: 50, right: 0, wrong: 0, open: 50 } });
    s.progress.again = true;
    s.progress.counts.earlier = 12;
    s.progress.propose = { proposed: 3, held: 0, nothing: 0, yours: 0, listed: 40, reviewed: 5 };
    s.bar = { phase: 'proof', done: 10, total: 20, leftMs: null, measured: false };
    expect(bookmeterBar(s)?.label).toMatch(/^Step 2 of 6: .*\(10 of 20\)$/);
    const lines = bookmeterLines(s).join('\n');
    expect(lines).toContain('12 this step wrote a match to before (or you undid it)');
    expect(lines).toContain('40 listed, not written');
    expect(lines).toContain('5 not written: a review found');
    expect(spotLine(s)).toContain('every book marked and none wrong');
    expect(spotLine({ ...s, spot: { size: 50, right: 49, wrong: 1, open: 0 } })).toContain(
      'One was wrong: On stays off'
    );
  });

  it("says the spot check's state and when On can be switched on", () => {
    expect(spotLine(status())).toBe('');
    expect(spotLine(status({ spot: { size: 50, right: 40, wrong: 1, open: 9 } }))).toBe(
      'Your check: 41 of 50 marked, 1 wrong. On needs every book marked and at most 1 wrong.'
    );
    expect(
      spotLine(status({ spot: { size: 50, right: 49, wrong: 1, open: 0 }, spotPassed: true }))
    ).toBe('Your check: 50 of 50 marked, 1 wrong. Passed: On can be switched on.');
    expect(spotLine(status({ spot: { size: 50, right: 48, wrong: 2, open: 0 } }))).toContain(
      'On stays off'
    );
  });

  it('says what the AI check waits for while a batch is at a provider', () => {
    const at = Date.UTC(2026, 10, 23, 19, 44);
    const s = status({
      aiBatches: [
        {
          model: 'gpt-6-luna',
          provider: 'openai',
          requests: 500,
          submittedAt: at,
          providerStatus: 'cancelling',
          stalled: true
        }
      ],
      batchStallMinutes: 30
    });
    expect(aiBatchLines(s)).toEqual([]); // only in the AI step
    s.progress.phase = 'ai';
    const [line] = aiBatchLines(s, at + 37 * 60_000);
    expect(line).toContain("gpt-6-luna's batch of 500 questions at OpenAI");
    expect(line).toContain('(37 min ago)');
    expect(line).toContain('nothing answered in 30 min, so it is being cancelled');
    s.aiBatches![0].stalled = false;
    expect(aiBatchLines(s, at + 5 * 60_000)[0]).toContain(
      'If it answers nothing in 30 min, it is cancelled'
    );
    // OpenAI's batches have their own limit (book summaries session 3).
    s.batchStallMinutesOpenai = 180;
    expect(aiBatchLines(s, at + 5 * 60_000)[0]).toContain(
      'If it answers nothing in 180 min, it is cancelled'
    );
  });

  it('names the source of a match and the ids it adds', () => {
    const m = {
      source: 'second',
      result: { query: 'q2' },
      proposal: { state: 'proposed', added: { bookmeter: '44', isbn: '978' }, reason: null }
    } as unknown as BookmeterMatch;
    expect(sourceText(m)).toBe('the second search (title and author)');
    expect(addedText(m)).toBe('bookmeter 44, isbn 978');
    expect(addedText({ ...m, proposal: null })).toBe(
      'nothing (store links you edited, or nothing new for this book)'
    );
  });
});

describe('more Bookmeter matches: what is counted and said once On', () => {
  it('counts the books being written among those to write', () => {
    expect(bookmeterLines(status({ proposals: { proposed: 3, queued: 2, applied: 1 } }))).toContain(
      'Store links: 5 books to write, 1 written.'
    );
  });

  it('a passed check does not offer On when already On', () => {
    expect(
      spotLine(
        status({
          mode: 'on',
          spot: { size: 50, right: 50, wrong: 0, open: 0 },
          spotPassed: true
        })
      )
    ).toBe('Your check: 50 of 50 marked, 0 wrong. Passed.');
  });
});
