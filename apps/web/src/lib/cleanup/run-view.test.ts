/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import type { ArrivalsReport, ArrivalsStatus } from './arrivals-text';
import { ID_ROWS, RUN_STEPS, runPosition, stagesOf, STEP, tookText } from './run-steps';
import {
  NO_STAGE,
  dayAt,
  dayTime,
  followStage,
  leadNumber,
  pickStage,
  rowResult,
  rowSoFar,
  rowTime,
  runningLines,
  runView,
  stageResult,
  stageSoFar,
  stageTime,
  type RunDetail
} from './run-view';

const JP = stagesOf({
  stages: [2, 3, 4, 5],
  passes: true,
  primary: true,
  converts: false,
  langMove: true
});
const MANGA = stagesOf({
  stages: [2, 3, 4, 5],
  passes: true,
  primary: false,
  converts: true,
  langMove: true
});
const EN = stagesOf({
  stages: [2, 3, 4, 5],
  passes: false,
  primary: false,
  converts: false,
  langMove: false
});

const report = (over: Partial<ArrivalsReport> = {}): ArrivalsReport => ({
  mode: 'on',
  outcomes: { added: 31, identical: 30, duplicate: 6, not_imported: 4 },
  formats: {},
  added: 31,
  hand: 0,
  written: { s1: 0, s3: 0, s2: 34, s4: 116, s5: 29 },
  reviews: 59,
  newReview: 0,
  bestGuesses: 0,
  existingSeriesChanges: 0,
  aiCost: 0.25,
  check: { fields: 179, same: 179, differ: [] },
  estimate: null,
  ...over
});
const detail = (over: Partial<RunDetail> = {}): RunDetail => ({
  id: 109,
  libraryId: 'japanese-library',
  state: 'done',
  times: { scan: 63 * 60_000, stage2: 60_000, write2: 60_000, ids: 14 * 60_000 },
  counts: { scan: { done: 1, total: 1, bytesTotal: 1.36 * 1024 ** 4 } },
  removed: { s1: 0, s3: 2 },
  inherited: { proposed: 2, nothing: 0, gone: 0 },
  move: { tagged: 0, auto: 0, held: 0, moved: 0, note: null },
  ids: {
    wv: { listed: 0, written: 0 },
    links: { listed: 0, written: 26 },
    sl: { listed: 0, written: 31 }
  },
  outcomes: {},
  newReview: 0,
  ...over
});
const NOW = new Date(2026, 11, 26, 12, 0).getTime();
const status = (over: Partial<ArrivalsStatus> = {}): ArrivalsStatus => ({
  mode: 'on',
  pause: null,
  nextRunAt: new Date(2026, 11, 27, 5, 0).getTime(),
  timeZone: 'America/Phoenix',
  importProblem: null,
  design: 'J',
  pairs: [],
  reviews: 59,
  run: null,
  last: {
    id: 109,
    trigger: 'schedule',
    mode: 'on',
    state: 'done',
    startedAt: new Date(2026, 11, 26, 7, 41).getTime(),
    finishedAt: new Date(2026, 11, 26, 9, 33).getTime(),
    error: null,
    report: report()
  },
  ...over
});

describe('the stages of a library', () => {
  it('gives six stages to the Japanese libraries and four to the English one', () => {
    expect(JP.map((g) => g.steps.length)).toEqual([3, 1, 4, 5, 2, 7]);
    expect(MANGA.map((g) => g.steps.length)).toEqual([4, 1, 4, 5, 1, 7]);
    expect(EN.map((g) => g.steps.length)).toEqual([3, 1, 3, 5]);
  });

  it('names every step it shows, and every run step lands on a named row', () => {
    for (const g of [...JP, ...MANGA, ...EN])
      for (const id of g.steps) expect(STEP[id]).toBeTruthy();
    for (const [, row] of RUN_STEPS) if (row) expect(STEP[row]).toBeTruthy();
    for (const id of ID_ROWS) expect(STEP[id]).toBeTruthy();
  });

  it('never moves the mark backwards through a run, in any library', () => {
    for (const stages of [JP, MANGA, EN]) {
      let before = -1;
      const flat = (p: { stage: number; row: number }) =>
        stages.slice(0, p.stage).reduce((a, g) => a + g.steps.length, 0) + p.row;
      for (const [phase] of RUN_STEPS) {
        const tries = phase === 'ids' ? [0, 1, 2, 3, 4, 5, 6, 7] : [0];
        for (const done of tries) {
          const at = flat(runPosition(stages, phase, done));
          expect(at).toBeGreaterThanOrEqual(before);
          before = at;
        }
      }
    }
  });

  it('puts a run step on its row, with what the row is doing', () => {
    expect(runPosition(JP, 'ai')).toEqual({
      stage: 3,
      row: 2,
      part: 'the AI models check the answers'
    });
    expect(runPosition(JP, 'ids', 3)).toEqual({ stage: 5, row: 3, part: '' });
    // A library without the row: the nearest row before it.
    expect(runPosition(EN, 'inherit')).toEqual({ stage: 2, row: 2, part: '' });
    expect(runPosition(EN, 'ids', 2)).toEqual({ stage: 3, row: 4, part: '' });
    expect(runningLines(JP, runPosition(JP, 'stage4'))).toEqual({
      stage: 'stage 4 of 6: Fill in details',
      step: 'Step 3 of 5: Details from the stores · looking the books up'
    });
  });
});

describe('times', () => {
  it('says a time the way the page does', () => {
    expect(tookText(0)).toBe('');
    expect(tookText(35_000)).toBe('35 s');
    expect(tookText(9 * 60_000)).toBe('9 min');
    expect(tookText(112 * 60_000)).toBe('1 h 52 min');
    expect(tookText(120 * 60_000)).toBe('2 h');
  });

  it('adds a row’s and a stage’s own steps', () => {
    const t = detail().times;
    expect(rowTime('s2', t)).toBe('2 min');
    expect(rowTime('wv', t)).toBe('14 min');
    expect(rowTime('sid', t)).toBe('');
    expect(stageTime(JP[5], t)).toBe('14 min');
    expect(stageTime(JP[1], t)).toBe('');
  });

  it('names the day', () => {
    expect(dayAt(new Date(2026, 11, 26, 7, 41).getTime(), NOW, 'en-US')).toBe('today at 7:41 AM');
    expect(dayAt(new Date(2026, 11, 25, 6, 57).getTime(), NOW, 'en-US')).toBe(
      'yesterday at 6:57 AM'
    );
    expect(dayAt(new Date(2026, 11, 27, 5, 0).getTime(), NOW, 'en-US')).toBe('tomorrow at 5:00 AM');
    expect(dayAt(new Date(2026, 11, 20, 5, 0).getTime(), NOW, 'en-US')).toBe('Dec 20 at 5:00 AM');
  });
});

describe('the daily run block', () => {
  it('reports the last run', () => {
    const v = runView(status(), JP, detail(), NOW, 'en-US');
    expect(v.running).toBe(false);
    expect(v.head).toBe('Ran today at 7:41 AM: 31 books added, nothing failed.');
    expect(v.sub).toBe('Took 1 h 52 min · next run tomorrow at 5:00 AM · run 109');
    expect(v.tilesLabel).toBe('What it did with the 67 new files');
    expect(v.tiles.map((t) => t.count)).toEqual([31, 36, 0, 0]);
  });

  it('says so when nothing was new, when a run failed and when there is none', () => {
    const empty = status();
    empty.last!.report = report({ outcomes: {}, added: 0, written: {}, check: null });
    expect(runView(empty, JP, null, NOW, 'en-US').head).toBe(
      'Ran today at 7:41 AM: nothing new, nothing failed.'
    );
    expect(runView(empty, JP, null, NOW, 'en-US').tilesLabel).toBe('It found no new files');
    const failed = status();
    failed.last = {
      ...failed.last!,
      state: 'failed',
      error: 'Calibre did not answer',
      report: null
    };
    const f = runView(failed, JP, null, NOW, 'en-US');
    expect(f.head).toBe('Ran today at 7:41 AM and stopped: Calibre did not answer');
    expect(f.bad).toBe(true);
    expect(runView(status({ last: null }), JP, null, NOW, 'en-US').head).toBe('No run yet.');
    expect(runView(status({ mode: 'off' }), JP, null, NOW, 'en-US').sub).toContain(
      'no next run: adding new books is Off'
    );
  });

  it('shows a running run by stage and step', () => {
    const s = status({
      run: {
        id: 110,
        trigger: 'now',
        mode: 'on',
        phase: 'stage4',
        startedAt: new Date(2026, 11, 26, 9, 45).getTime(),
        waiting: null,
        bar: {
          phase: 'stage4',
          index: 16,
          phases: 25,
          done: 0,
          total: 1,
          bytesDone: null,
          bytesTotal: null,
          secondsLeft: null,
          part: null
        },
        scope: { import: 1, hand: 0 },
        cost: 0,
        jGate: null,
        times: {}
      }
    });
    const v = runView(
      s,
      MANGA,
      detail({ id: 110, outcomes: { identical: 2 }, newReview: 1 }),
      NOW,
      'en-US'
    );
    expect(v.head).toBe('Running since 9:45 AM');
    expect(v.at).toEqual({ stage: 3, row: 2, part: 'looking the books up' });
    expect(v.sub).toBe('0 of 1');
    expect(v.tiles.map((t) => [t.count, t.label])).toEqual([
      [1, 'being added'],
      [2, 'copies of books you have, not added'],
      [1, 'left for you to decide'],
      [0, 'failed']
    ]);
    expect(v.before).toBe('The run before: today at 7:41 AM, took 1 h 52 min (run 109).');
    // Another run's detail is never shown as this run's.
    expect(runView(s, MANGA, detail(), NOW, 'en-US').tiles[1].count).toBe(0);
  });
});

describe('what each step did', () => {
  const r = report();
  const d = detail();
  it('uses the report and the run’s own record', () => {
    expect(rowResult('scan', r, d)).toBe('67 new files in 1.36 TB');
    expect(rowResult('compare', r, d)).toBe('36 copies · 31 to add');
    expect(rowResult('add', r, d)).toBe('31 added');
    expect(rowResult('s1', r, d)).toBe('31 checked · no identical file');
    expect(rowResult('s3', r, d)).toBe('31 checked · 2 old copies removed');
    expect(rowResult('inherit', r, d)).toBe('2 replaced books · 2 had details to keep');
    expect(rowResult('s2', r, d)).toBe('34 changes written');
    expect(rowResult('s4', r, d)).toBe('116 changes written · $0.25 for the whole run’s AI');
    expect(rowResult('check', r, d)).toBe('all 179 values as written');
    expect(rowResult('mv', r, d)).toBe('no manga among them');
    expect(rowResult('links', r, d)).toBe('26 changes written');
    expect(rowResult('wv', r, d)).toBe('nothing to change');
  });

  it('says nothing where the server sent nothing', () => {
    expect(rowResult('s3', r, null)).toBe('31 checked');
    expect(rowResult('inherit', r, null)).toBe('');
    expect(rowResult('links', r, null)).toBe('');
    expect(rowResult('bl', r, d)).toBe('');
    expect(rowResult('scan', null, d)).toBe('');
  });

  it('sums a stage up', () => {
    expect(JP.map((g) => stageResult(g, r, d))).toEqual([
      '67 new files',
      '36 are copies',
      '31 added · 2 old copies replaced',
      '179 changes written',
      'none to move',
      '57 links added'
    ]);
  });
});

describe('the stage that opens by itself', () => {
  it('opens the working stage, follows the run and closes when it ends', () => {
    let s = followStage(NO_STAGE, 0, true);
    expect(s).toEqual({ open: 0, manual: false, auto: true });
    s = followStage(s, 2, true);
    expect(s.open).toBe(2);
    expect(followStage(s, null, true)).toEqual(NO_STAGE);
  });

  it('leaves the user’s choice alone until the run ends', () => {
    let s = followStage(NO_STAGE, 1, true);
    s = pickStage(s, null);
    expect(s.open).toBeNull();
    expect(followStage(s, 2, true).open).toBeNull();
    s = pickStage(s, 4);
    expect(followStage(s, 3, true).open).toBe(4);
    // The run ended: what the user opened stays open, and the next run is followed again.
    s = followStage(s, null, true);
    expect(s).toEqual({ open: 4, manual: false, auto: false });
    expect(followStage(s, 0, true).open).toBe(0);
  });

  it('opens nothing by itself when the setting is off', () => {
    expect(followStage(NO_STAGE, 3, false)).toBe(NO_STAGE);
    const s = pickStage(NO_STAGE, 2);
    expect(s.open).toBe(2);
    expect(pickStage(s, 2).open).toBeNull();
    expect(followStage(s, null, false).open).toBe(2);
  });
});

describe('result lines', () => {
  it('sets a line’s first figure apart', () => {
    expect(leadNumber('67 new files')).toEqual({ lead: '67', rest: ' new files' });
    expect(leadNumber('1,204 added · 2 old copies replaced').lead).toBe('1,204');
    expect(leadNumber('nothing new')).toEqual({ lead: '', rest: 'nothing new' });
    expect(leadNumber('step 2 of 5').lead).toBe('');
  });

  it('says a record’s day and time', () => {
    const now = new Date(2026, 11, 26, 12).getTime();
    expect(dayTime(new Date(2026, 11, 26, 7, 41).getTime(), now, 'en-US')).toBe('today 7:41 AM');
    expect(dayTime(new Date(2026, 11, 20, 7, 41).getTime(), now, 'en-US')).toBe('Dec 20, 7:41 AM');
  });

  it('gives a working run’s finished steps what its record tells', () => {
    const d: RunDetail = {
      id: 9,
      libraryId: null,
      state: 'running',
      times: {},
      counts: { scan: { done: 1, total: 1 }, identify: { done: 12, total: 12 } },
      removed: { s1: 0, s3: 2 },
      inherited: { proposed: 0, nothing: 0, gone: 0 },
      move: null,
      ids: {},
      outcomes: { added: 8, identical: 3, duplicate: 1 },
      newReview: 0
    };
    expect(rowSoFar('scan', d)).toBe('12 new files');
    expect(rowSoFar('identify', d)).toBe('12 read');
    expect(rowSoFar('compare', d)).toBe('4 copies');
    expect(rowSoFar('add', d)).toBe('8 added');
    expect(rowSoFar('s3', d)).toBe('2 old copies removed');
    expect(rowSoFar('s4', d)).toBe('');
    expect(rowSoFar('scan', null)).toBe('');
    expect(stageSoFar(JP[0], d)).toBe('12 new files');
    expect(stageSoFar(JP[1], d)).toBe('4 are copies');
  });
});
