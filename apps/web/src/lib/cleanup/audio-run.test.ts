/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

import { describe, expect, it } from 'vitest';
import {
  AUDIO_RUN_STEPS,
  AUDIO_STEP,
  AUDIO_TILE_PANELS,
  audioHeld,
  audioHeldWhy,
  audioRunProgress,
  audioNeeds,
  countsOpenDups,
  openDups,
  audioPosition,
  audioRowResult,
  audioRowTime,
  audioRunView,
  audioRunningLines,
  audioStageResult,
  audioStageTime,
  audioStagesOf,
  audioStops,
  audioTimes
} from './audio-run';
import type { AudioStatus } from './cleanup-api';

const NOW = new Date(2026, 11, 25, 12, 0).getTime();
const START = new Date(2026, 11, 25, 6, 0).getTime();
const t = (ms: number) => ({ ms, items: 0 });
const min = 60_000;

function status(over: Record<string, unknown> = {}, run: Record<string, unknown> = {}) {
  const base = {
    available: true,
    roots: { ok: true, problem: null, checkedAt: 0 },
    stages: [1, 2, 3, 4, 5, 6, 7, 8].map((stage) => ({
      stage,
      name: `Stage ${stage}`,
      mode: 'analyse',
      state: 'idle',
      pauseReason: null,
      pauseDetail: null,
      progress: {},
      updatedAt: 0
    })),
    lock: { holder: null, waiting: [] },
    stage0: { snapshotting: false, latest: null, snapshots: [], absUrlSet: true, keySet: true },
    stage1: { waiting: null, progress: null, counts: { 'torrents.torrent_only': 248 } },
    stage2: {
      waiting: null,
      progress: null,
      counts: { 'torrents.single': 6331, 'torrents.parts': 17, 'torrents.health.damaged': 38 }
    },
    stage3: {
      waiting: null,
      progress: { copies: 6348, gate: { passed: true } },
      counts: { review: 76 }
    },
    stage4: { sites: [], counts: { auto: 4757, unknown: 46 }, progress: null },
    stage5: { progress: { units: 4985, gate: null } },
    stage7: {
      available: true,
      mode: 'on',
      pause: null,
      running: false,
      switched: true,
      nextRunAt: START + 24 * 60 * min,
      libraryChanges: 'on',
      openReviews: { better_copy: 2, held: 2 },
      run: {
        runId: 62,
        mode: 'on',
        phase: 'done',
        startedAt: START,
        finishedAt: START + 246 * min,
        phaseTimes: {},
        archives: { total: 111, thisRun: 0 },
        classify: { new: 0, identical: 160, duplicate: 107, better: 2, held: 0 },
        build: { failed: 0, done: 0 },
        abs: { before: 4863, after: 4863, found: 0, missing: 0 },
        waiting: null,
        error: null,
        ...run
      },
      report: {
        mode: 'on',
        added: 0,
        planned: 0,
        outcomes: { new: 0, identical: 160, duplicate: 107, better: 2, held: 0 },
        times: {
          stage1: t(180 * min),
          archives: t(3 * min),
          stage1b: t(2 * min),
          stages: t(55 * min),
          ebooks: t(4 * min),
          classify: t(20_000),
          changes: t(30_000),
          abs: t(10_000)
        },
        changes: {
          mode: 'on',
          ledger: 5000,
          candidates: 36,
          counts: { changes: 35, kept: 1, reviews: 35 },
          apply: { failed: 0 },
          error: null
        }
      }
    },
    stage8: {
      available: true,
      mode: 'on',
      calibre: true,
      progress: {
        counts: { auto: 2733, review: 170, none: 1894, excluded: 180 },
        values: { seriesReview: 8 },
        gate: { passed: true }
      }
    },
    ...over
  };
  return base as unknown as AudioStatus;
}

const stages = audioStagesOf(true);

describe('the stages of an audiobook library', () => {
  it('has five stages, and every step and run step is named', () => {
    expect(stages).toHaveLength(5);
    for (const g of stages) for (const id of g.steps) expect(AUDIO_STEP[id]?.n).toBeTruthy();
    for (const [, row] of AUDIO_RUN_STEPS) if (row) expect(AUDIO_STEP[row]).toBeTruthy();
    expect(audioStagesOf(false)[2].steps).toEqual(['a4', 'a5']);
  });

  it('never moves the mark backwards through a run', () => {
    let before = -1;
    for (const [phase] of AUDIO_RUN_STEPS) {
      const at = audioPosition(stages, phase, 5);
      const index = at.stage * 10 + at.row;
      expect(index).toBeGreaterThanOrEqual(before);
      before = index;
    }
  });

  it('puts the four steps the run does together on the one that is working', () => {
    expect(audioPosition(stages, 'stages', 0)).toEqual({ stage: 1, row: 0, part: '' });
    expect(audioPosition(stages, 'stages', 3)).toEqual({ stage: 1, row: 1, part: '' });
    expect(audioPosition(stages, 'stages', 5)).toEqual({ stage: 2, row: 1, part: '' });
    expect(audioPosition(stages, 'build').part).toBe('making the folders');
    expect(audioPosition(audioStagesOf(false), 'ebooks')).toEqual({ stage: 2, row: 1, part: '' });
  });
});

describe('times', () => {
  const times = audioTimes(status());
  it('shows the one time of the four steps once, on their first stage', () => {
    expect(audioStageTime(stages[0], times)).toBe('3 h 5 min');
    expect(audioStageTime(stages[1], times)).toBe('59 min, with the next stage');
    expect(audioStageTime(stages[2], times)).toBe('');
    for (const row of ['a2', 'a3', 'a4', 'a5']) expect(audioRowTime(row, times)).toBe('');
    expect(audioRowTime('a8', times)).toBe('4 min');
    expect(audioRowTime('a_arch', times)).toBe('5 min');
  });
});

describe('the daily run block', () => {
  it('reports the last run', () => {
    const v = audioRunView(status(), stages, NOW, 'en-US');
    expect(v.head).toBe('Ran today at 6:00 AM: nothing new, nothing failed.');
    expect(v.sub).toBe('Took 4 h 6 min · next run tomorrow at 6:00 AM · run 62');
    expect(v.tiles.map((x) => x.count)).toEqual([0, 267, 2, 0]);
    expect(v.tilesLabel).toBe('What it found in your downloads');
    expect(v.bad).toBe(false);
  });

  it('says what stopped a run, and when there is none', () => {
    const failed = audioRunView(status({}, { error: 'the disk is full' }), stages, NOW, 'en-US');
    expect(failed.head).toBe('Ran today at 6:00 AM and stopped: the disk is full');
    expect(failed.bad).toBe(true);
    const s = status();
    s.stage7 = { available: true, mode: 'off', switched: true, run: null, report: null };
    const none = audioRunView(s, stages, NOW, 'en-US');
    expect(none.head).toBe('No run yet.');
    expect(none.sub).toBe('no next run: adding new audiobooks is Off');
    s.stage7 = { available: true, mode: 'analyse', switched: false };
    expect(audioRunView(s, stages, NOW).blocked).toContain('switched to');
  });

  it('says a run was stopped, where, and what the next run does', () => {
    const at = (stopped: object) =>
      audioRunView(status({}, { error: 'Stopped on the page', stopped }), stages, NOW, 'en-US');
    const early = at({ by: 'page', phase: 'stages', stage: 3, added: 0 });
    expect(early.head).toBe('Ran today at 6:00 AM and was stopped.');
    expect(early.bad).toBe(true);
    expect(early.cut).toMatchObject({ stage: 1, row: 1, here: true });
    expect(early.cut!.text).toContain('before it added anything');
    const late = at({ by: 'off', phase: 'build', added: 2 });
    expect(late.cut).toMatchObject({ stage: 3, here: false });
    expect(late.cut!.text).toContain('are in the library');
    expect(audioRunView(status(), stages, NOW, 'en-US').cut).toBeNull();
  });

  it('says what a run that is stopping finishes first', () => {
    const at = (phase: string) => {
      const s = status({}, { phase, finishedAt: null });
      Object.assign(s.stage7!, { running: true, stopping: true });
      return audioRunView(s, stages, NOW, 'en-US').stopping;
    };
    expect(at('stages')).toContain('the step it is on');
    for (const p of ['build', 'walk_after', 'check']) expect(at(p)).toContain('it is adding');
    expect(at('changes')).toContain('the folders it is changing');
  });

  it('shows a running run by stage and step', () => {
    const s = status({}, { phase: 'stages', finishedAt: null });
    s.stage7!.running = true;
    s.stages.find((x) => x.stage === 4)!.state = 'analysing';
    const v = audioRunView(s, stages, NOW, 'en-US');
    expect(v.running).toBe(true);
    expect(v.head).toBe('Running since 6:00 AM');
    expect(audioRunningLines(stages, v.at!)).toEqual({
      stage: 'stage 3 of 5: Work out its details',
      step: 'Step 1 of 3: Look it up in the stores'
    });
    // 3 of the run's 14 steps are behind it; no count, no time and no earlier run were given.
    expect(v.fraction).toBeCloseTo(3 / 14);
    expect(v.progress).toBe('');
    expect(v.sub).toBe('');
    expect(v.before).toBe('');
  });

  it('says how far the working step is, the time left and the run before', () => {
    const s = status({}, { phase: 'build', finishedAt: null });
    s.stage7!.running = true;
    s.stage7!.run!.build = {
      ...s.stage7!.run!.build,
      total: 1300,
      done: 650,
      startedAt: NOW - 9 * 60_000
    };
    expect(audioRunProgress(s, NOW)).toEqual({
      progress: '650 of 1,300',
      left: 'about 9 min left in this step'
    });
    const v = audioRunView(s, stages, NOW, 'en-US', {
      id: 61,
      startedAt: START - 86_400_000,
      finishedAt: START - 86_400_000 + 120_000
    });
    expect(v.sub).toBe('650 of 1,300 · about 9 min left in this step');
    expect(v.before).toBe('The run before: yesterday at 6:00 AM, took 2 min (run 61).');
    // A finished run has none of these.
    expect(audioRunProgress(status(), NOW)).toEqual({ progress: '', left: '' });
    expect(audioRunView(status(), stages, NOW).fraction).toBeNull();
  });

  it('opens each tile on the lists its number counts', () => {
    const v = audioRunView(status(), stages, NOW);
    for (const t of v.tiles) expect(AUDIO_TILE_PANELS[t.key].lists).toEqual(t.lists);
  });

  it('gives each stage and step its result', () => {
    const s = status();
    expect(stages.map((g) => audioStageResult(g, s))).toEqual([
      '0 new recordings',
      '38 files won’t play at an end',
      '4,985 recordings decided',
      '0 added',
      '35 changes made'
    ]);
    expect(audioRowResult('a1', s)).toBe('0 new · 248 download files not in the library');
    expect(audioRowResult('a_arch', s)).toBe('none new · 111 archives known');
    expect(audioRowResult('a2', s)).toBe('6,348 books · 38 files won’t play at an end');
    // No new recording in the run: nothing was new for the two lookup steps either.
    expect(audioRowResult('a4', s)).toBe('nothing new to look up');
    expect(audioRowResult('a5', s)).toBe('nothing new to decide');
    expect(audioRowResult('a_sort', s)).toBe('267 copies · 2 better copies · 0 new');
    expect(audioRowResult('a_abs', s)).toBe('4,863 items before and after · nothing new');
    expect(audioRowResult('a_chg', s)).toBe('35 changes made · 1 kept as built');
  });
});

describe('what waits and what is stopped', () => {
  it('lists the questions, with the page’s own count where it read the list', () => {
    const s = status();
    expect(audioNeeds(s).map((x) => [x.step, x.count])).toEqual([
      ['a3', 76],
      ['a8', 178],
      ['a_sort', 4],
      ['a_chg', 35]
    ]);
    expect(audioNeeds(s, 0, 2).map((x) => [x.step, x.count])).toEqual([
      ['a8', 178],
      ['a_sort', 4],
      ['a_chg', 2]
    ]);
  });

  it('takes the server’s count of copy groups with no choice yet, when it sends one', () => {
    const open = (n: number) =>
      status({ stage3: { waiting: null, progress: null, counts: { review: 76, review_open: n } } });
    expect(openDups(status())).toBe(76);
    expect(openDups(status(), 12)).toBe(12);
    expect(countsOpenDups(status())).toBe(false);
    expect(openDups(open(5))).toBe(5);
    // The server's count is newer than the page's own reading of the list.
    expect(openDups(open(5), 12)).toBe(5);
    expect(countsOpenDups(open(5))).toBe(true);
    expect(audioNeeds(open(5)).find((x) => x.step === 'a3')?.count).toBe(5);
    // Every group decided: the question is gone, though the groups stay listed.
    expect(audioNeeds(open(0)).map((x) => x.step)).toEqual(['a8', 'a_sort', 'a_chg']);
    expect(audioNeeds(open(0), 3).map((x) => x.step)).toEqual(['a8', 'a_sort', 'a_chg']);
  });

  it('names what is stopped and what a check holds', () => {
    const s = status();
    expect(audioStops(s, (x) => x)).toEqual([]);
    const row7 = s.stages.find((x) => x.stage === 7)!;
    row7.pauseReason = 'gate';
    row7.pauseDetail = 'The check on the labeled books failed.';
    s.stages.find((x) => x.stage === 2)!.pauseReason = 'error';
    s.stage4!.sites = [
      { site: 'audible', pausedReason: 'Refused 8 times', queued: 3, leased: 1 }
    ] as never;
    s.stage3!.progress!.gate!.passed = false;
    const stops = audioStops(s, (x) => (x === 'audible' ? 'Audible' : x));
    expect(stops.map((x) => [x.step, x.title, x.resume?.kind ?? null])).toEqual([
      ['run', 'The daily run is paused', 'run'],
      ['a2', 'Books and file health is paused', null],
      ['a4', 'Not asking Audible', 'sites']
    ]);
    expect(stops[2].detail).toBe('Refused 8 times. Until you resume, 4 lookups wait.');
    expect(stops.map((x) => x.resumeLabel)).toEqual(['Resume the run', '', 'Resume']);
    expect(audioHeld(s)).toEqual({ a3: true });
    expect(Object.keys(audioHeldWhy(s))).toEqual(['a3']);
    expect(audioHeldWhy(s).a3).toContain('goes on by itself when the check passes');
  });
});
