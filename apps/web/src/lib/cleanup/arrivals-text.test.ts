/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  extrasLine,
  fileBook,
  formatWord,
  pictureRow,
  arrivalsBar,
  arrivalsReportLines,
  arrivalsSummary,
  addBatchRow,
  pageAcross,
  pairLine,
  reviewCard,
  runDidText,
  runReportView,
  stepLists,
  stepOpens,
  tileSub,
  type ArrivalsReport,
  type ArrivalsStatus
} from './arrivals-text';

const base: ArrivalsStatus = {
  mode: 'analyse',
  pause: null,
  nextRunAt: null,
  timeZone: 'America/Los_Angeles',
  importProblem: null,
  design: 'J',
  pairs: [],
  reviews: 0,
  run: null,
  last: null
};

describe('the new arrivals card', () => {
  it('names the step and its time left; bytes decide the reading steps', () => {
    const bar = arrivalsBar({
      ...base,
      run: {
        id: 1,
        trigger: 'schedule',
        mode: 'analyse',
        phase: 'identify',
        startedAt: 0,
        waiting: null,
        scope: { import: 0, hand: 0 },
        cost: 0,
        jGate: null,
        times: {},
        bar: {
          phase: 'identify',
          index: 2,
          phases: 19,
          done: 10,
          total: 40,
          bytesDone: 100,
          bytesTotal: 400,
          secondsLeft: 600
        }
      }
    })!;
    expect(bar.label).toBe('Step 3 of 19: Reading the new files');
    expect(bar.fraction).toBe(0.25);
    expect(bar.eta).toBe('about 10 min left');
  });

  it('names the part of the compare step the count and the time left are for', () => {
    const run = (stage: string, index: number) =>
      arrivalsBar({
        ...base,
        run: {
          id: 1,
          trigger: 'now',
          mode: 'analyse',
          phase: 'compare',
          startedAt: 0,
          waiting: null,
          scope: { import: 0, hand: 0 },
          cost: 0,
          jGate: null,
          times: {},
          bar: {
            phase: 'compare',
            index: 3,
            phases: 19,
            done: 1505,
            total: 61064,
            bytesDone: null,
            bytesTotal: null,
            secondsLeft: 3 * 3600,
            part: { index, count: 6, stage }
          }
        }
      })!;
    const measuring = run('measure', 4);
    expect(measuring.label).toBe(
      'Step 4 of 19: Comparing them with the library, part 5 of 6: measuring the pairs with the same text (1,505 of 61,064)'
    );
    // Only deciding (minutes) is left after measuring: the time left is the whole step's.
    expect(measuring.eta).toBe('about 3 h left');
    // Before measuring, the later parts' size is not known yet: the time left is this part's.
    const reading = run('text', 2);
    expect(reading.label).toContain('part 3 of 6: reading the new books');
    expect(reading.eta).toBe('about 3 h left in this part');
  });

  it('names the parts of stage 1 and the AI check, with the time left', () => {
    const run = (phase: string, index: number, stage: string, part = true) =>
      arrivalsBar({
        ...base,
        run: {
          id: 1,
          trigger: 'now',
          mode: 'on',
          phase,
          startedAt: 0,
          waiting: null,
          scope: { import: 0, hand: 0 },
          cost: 0,
          jGate: null,
          times: {},
          bar: {
            phase,
            index,
            phases: 20,
            done: 2833,
            total: 11690,
            bytesDone: null,
            bytesTotal: null,
            secondsLeft: 540,
            part: part
              ? { index: stage === 'stat' || stage === 'cheap' ? 0 : 1, count: 2, stage }
              : null
          }
        }
      })!;
    const stat = run('stage1', 7, 'stat');
    expect(stat.label).toBe(
      'Step 8 of 20: Identical files, part 1 of 2: reading the new books’ file sizes (2,833 of 11,690)'
    );
    expect(stat.eta).toBe('about 9 min left in this part');
    expect(stat.fraction).toBeCloseTo(2833 / 11690);
    expect(run('stage1', 7, 'match').eta).toBe('about 9 min left');
    expect(run('ai', 13, 'strong').label).toContain('part 2 of 2: the stronger pair answering');
    // A step with a count and no parts: its count and the whole step's time left.
    const write = run('write2', 11, '', false);
    expect(write.label).toBe(
      'Step 12 of 20: Details from the book’s own file: writing the changes (2,833 of 11,690)'
    );
    expect(write.eta).toBe('about 9 min left');
  });

  it('says what the last run did, Preview and On', () => {
    expect(arrivalsSummary(base)).toBe('No run yet.');
    const report = {
      mode: 'analyse' as const,
      outcomes: { new: 3, identical: 10, duplicate: 2, not_imported: 5, waiting: 1 },
      formats: { EPUB: 16, AZW3: 5 },
      added: 0,
      hand: 0,
      written: {},
      reviews: 0,
      newReview: 1,
      bestGuesses: 0,
      existingSeriesChanges: 2,
      aiCost: 0,
      check: null,
      estimate: { books: 3, aiUsd: 0.02, seconds: 7300 }
    };
    const s = {
      ...base,
      last: {
        id: 1,
        trigger: 'now',
        mode: 'analyse',
        state: 'done',
        startedAt: 0,
        finishedAt: 1,
        error: null,
        report
      }
    };
    // The run's own not-imported count is not the card's: the folder's is (manga part D1: run 14
    // decided 4 of the 31; the 27 others were decided by run 13).
    expect(arrivalsSummary(s)).toBe(
      'Last run: 3 would be added (Preview), 12 copies of library books, 1 waiting, 1 to look at.'
    );
    const folder = {
      key: 'mg|manga',
      id: 'mg',
      source: 'manga',
      libraryId: 'manga-library',
      firstRunId: 13,
      firstDoneAt: 1,
      wouldAdd: 501,
      added: 0,
      notImported: 31
    };
    expect(arrivalsSummary({ ...s, pairs: [folder] })).toBe(
      'Last run: 3 would be added (Preview), 12 copies of library books, 1 waiting, 1 to look at. Not imported: 31 files (the list below).'
    );
    const lines = arrivalsReportLines(s);
    expect(lines[0]).toBe('Files looked at by format: EPUB 16, AZW3 5.');
    expect(lines.join('\n')).toContain('On would add 3 books: AI about $0.02, about 2 h');
    expect(lines.join('\n')).toContain('2 books already in Calibre would get another number');
    // One book is "1 book".
    const one = arrivalsReportLines({
      ...s,
      last: {
        ...s.last,
        report: { ...report, existingSeriesChanges: 1, estimate: { ...report.estimate, books: 1 } }
      }
    }).join('\n');
    expect(one).toContain('On would add 1 book: ');
    expect(one).toContain('1 book already in Calibre would get another number');
  });

  it('a source folder adds only after its first run, once On (no “Add these”)', () => {
    const p = {
      key: 'ja|books/japanese',
      id: 'ja',
      source: 'books/japanese',
      libraryId: 'L',
      firstRunId: null,
      firstDoneAt: null,
      wouldAdd: 0,
      added: 0
    };
    expect(pairLine(p)).toMatch(/First run not done/);
    expect(pairLine({ ...p, waiting: 98572, settleMinutes: 30 })).toBe(
      'First run not done yet: 98,572 files wait until they have been unchanged for 30 minutes; a run looks at them then by itself (a Preview).'
    );
    expect(pairLine({ ...p, firstDoneAt: 1, wouldAdd: 120 })).toBe(
      'First run done: 120 books would be added once New arrivals is On.'
    );
    expect(pairLine({ ...p, firstDoneAt: 1, added: 5 }, 'on')).toMatch(/5 added so far/);
  });
});

describe('extrasLine (manga part C: a volume’s extras)', () => {
  it('says how many extra pages, and once compared how many the book gets', () => {
    expect(extrasLine(null)).toBe('');
    expect(extrasLine({ total: 24, added: null })).toBe(
      ' · 24 extra pages, to compare with its pages'
    );
    expect(extrasLine({ total: 24, added: 0 })).toBe(
      ' · 24 extra pages, all already among its pages (kept in the original)'
    );
    expect(extrasLine({ total: 49, added: 49 })).toBe(' · 49 extra pages: 49 added');
    expect(extrasLine({ total: 11, added: 3 })).toBe(
      ' · 11 extra pages: 3 added, 8 already among its pages (kept in the original)'
    );
    expect(extrasLine({ total: 8, added: 4, coloured: 4 })).toBe(
      ' · 8 extra pages: 4 added, 4 in colour in place of their black-and-white pages (kept in the original)'
    );
  });
});

describe('the redesigned page', () => {
  it('names each step’s lists as the page does', () => {
    const text = { pictures: false, settleMinutes: 30 };
    expect(stepLists('scan', text).map((l) => l.title)).toEqual([
      'Files that are not books, or could not be read',
      'Still downloading, or changed in the last 30 minutes'
    ]);
    expect(stepLists('compare', text).map((l) => l.title)).toEqual([
      'Identical to a book you have',
      'Same text as a book you have',
      'Better copies',
      'Your choices, not carried out yet'
    ]);
    expect(stepLists('compare', { pictures: true, settleMinutes: null })[1].title).toBe(
      'Same pictures as a book you have'
    );
    expect(stepLists('add', text).map((l) => l.id)).toEqual([
      'added',
      'hand',
      'too_long',
      'removed',
      'new',
      'batches'
    ]);
    expect(stepOpens('convert', text)).toBe(false);
    expect(stepOpens('convert', { pictures: true, settleMinutes: null })).toBe(true);
    expect(stepOpens('identify', text)).toBe(false);
  });

  it('gives each kind of new book its own choices', () => {
    const labels = (kind: string, more: Record<string, unknown> = {}) =>
      reviewCard(
        { id: 1, kind, rel_path: 'a/b.epub', detail_json: '{"title":"T"}', ...more },
        'lib'
      ).choices.map((c) => c.label);
    expect(labels('better_copy')).toEqual(['Use the new copy', 'Keep the library’s', 'Keep both']);
    expect(labels('identify')).toEqual(['Add it as “T”', 'Leave it']);
    expect(labels('cross_copy')).toEqual(['Keep only the other library’s', 'Keep both', 'Seen']);
    expect(labels('add_failed')).toEqual(['Add it again', 'Seen']);
    expect(labels('convert')).toEqual(['Convert it', 'Leave it']);
    expect(labels('archive')).toEqual(['Seen']);
  });

  it('shows the new file beside the book you have, and a choice already made', () => {
    const card = reviewCard(
      {
        id: 4,
        kind: 'better_copy',
        rel_path: 'x/new.epub',
        pair_key: 'lib|books/japanese',
        calibre_id: 77,
        decision: 'keep_both',
        detail_json: { title: 'T', pair: { reason: 'the new file has more text' } }
      },
      'lib'
    );
    expect(card.sides.map((s) => [s.side, s.calibreId, s.library])).toEqual([
      ['New file', null, null],
      ['The book you have', 77, 'lib']
    ]);
    expect(card.why).toBe('of a book you have: the new file has more text.');
    expect(card.chosen).toBe('Keep both');
  });

  it('reads several lists as one, page by page', async () => {
    const data: Record<string, number[]> = { a: [1, 2, 3], b: [4, 5] };
    const ask = (list: string, offset: number, limit: number) =>
      Promise.resolve({
        total: data[list].length,
        items: data[list].slice(offset, offset + limit).map((id) => ({ id }))
      });
    const ids = async (offset: number, limit: number) => {
      const r = await pageAcross(['a', 'b'], offset, limit, ask);
      return [r.total, r.items.map((it) => `${String(it.list)}${String(it.id)}`).join(' ')];
    };
    expect(await ids(0, 2)).toEqual([5, 'a1 a2']);
    expect(await ids(2, 2)).toEqual([5, 'a3 b4']);
    expect(await ids(4, 2)).toEqual([5, 'b5']);
  });

  it('says what a run did, and its report in parts', () => {
    const report: ArrivalsReport = {
      mode: 'on',
      outcomes: { added: 31, identical: 36 },
      formats: { epub: 61, zip: 6 },
      added: 31,
      hand: 0,
      written: { s2: 34, s4: 116, s5: 29 },
      reviews: 0,
      newReview: 0,
      bestGuesses: 0,
      existingSeriesChanges: 0,
      aiCost: 0.21,
      check: { fields: 179, same: 179, differ: [] },
      estimate: null
    };
    expect(runDidText({ state: 'done', report })).toBe('31 added · 36 copies');
    expect(runDidText({ state: 'running' })).toBe('running');
    const view = runReportView(report);
    expect(view.quiet).toBe(false);
    expect(view.files).toEqual([
      { n: '67', label: 'files looked at' },
      { n: '61', label: 'EPUB' },
      { n: '6', label: 'ZIP' }
    ]);
    expect(view.written).toEqual([
      { step: 'Details from the book’s own file', count: '34 changes' },
      { step: 'Details from the stores', count: '116 changes' },
      { step: 'Genres and tags', count: '29 changes' }
    ]);
    expect(view.check).toEqual({
      ok: true,
      text: 'Read back from Calibre: all 179 written values are as written.'
    });
    expect(view.aiCost).toBe('$0.21');
    expect(runReportView({ ...report, outcomes: {}, formats: {}, added: 0 }).quiet).toBe(true);
  });

  it('words a tile’s panel and a batch of added books', () => {
    expect(tileSub(18, false)).toBe('18 in the last run');
    expect(tileSub(1, true)).toBe('1 in this run so far');
    expect(
      addBatchRow({ kind: 'add', state: 'done', done: 18, failed: 0, item_count: 18 })
    ).toEqual({
      title: '18 books added',
      state: 'Done',
      tone: 'ok',
      canUndo: true
    });
    expect(
      addBatchRow({ kind: 'add', state: 'done', done: 18, failed: 0, undone: 1 }).canUndo
    ).toBe(false);
  });
});

describe('the words of a file row', () => {
  it('writes a format in capitals and leaves a note after it as written', () => {
    expect(formatWord('epub')).toBe('EPUB');
    expect(formatWord('epub (converted from pictures)')).toBe('EPUB (converted from pictures)');
    expect(
      fileBook({ rel_path: 'a/b.epub', format: 'epub (converted from pictures)' }).lines
    ).toEqual(['a', 'EPUB (converted from pictures)']);
  });

  it('says what a picture book is and that it was converted and added', () => {
    expect(
      pictureRow({
        rel_path: 'Discord/x',
        kind: 'folder',
        pages: 195,
        state: 'converted',
        outcome: 'added'
      }).lines[1]
    ).toBe('a folder of pictures \u00b7 195 pages \u00b7 converted and added');
    expect(
      pictureRow({
        rel_path: 'Discord/y',
        kind: 'archive',
        pages: 70,
        state: 'converted',
        outcome: 'new'
      }).lines[1]
    ).toBe('an archive \u00b7 70 pages \u00b7 converted \u00b7 would add');
  });
});
