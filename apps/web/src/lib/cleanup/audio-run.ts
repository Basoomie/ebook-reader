/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * An audiobook library's page (the cleanup pages' redesign, 2026-12-26): the daily run as five
 * stages, each a few steps, with the headline, the tiles and each stage's and step's result made
 * from the server's status. Words and grouping only. No number is made up here: a result the
 * server did not send is left out.
 */
import { stage7Bar } from './audio-arrivals-text';
import { gateSummary, metaGateSummary } from './audio-card-text';
import { audioStage3Bar } from './audio-dup-text';
import { stage8Bar } from './audio-ebooks-text';
import { audioStage5Bar } from './audio-meta-text';
import { audioStage4Bar } from './audio-online-text';
import { audioStage1Bar, audioStage2Bar, plainWords } from './audio-text';
import type { AudioStatus, AudioStageRow, CleanupApi } from './cleanup-api';
import { n, type ProgressBar } from './cleanup-text';
import type { Need } from './needs';
import { tookText, type RunPosition, type RunStage } from './run-steps';
import { clockText, dayAt } from './run-view';

export interface AudioStepText {
  /** The step's name on the page. */
  n: string;
  /** What it does, in one or two plain sentences. */
  w: string;
  /** What each choice of its switch does: Off, Preview, On (null: the step has no such choice). */
  m?: [string, string, string | null];
  /** "Run it again": the button and what it costs. */
  again?: [string, string];
}

/** Every step of the audiobook run, as the page names it. */
export const AUDIO_STEP: Record<string, AudioStepText> = {
  a1: {
    n: 'Which files are copies',
    w: 'Lists every audio file in your downloads and in the library, and finds which are the same file.',
    m: [
      'Does nothing, and the daily run waits at this step.',
      'Lists and compares. Nothing is moved, linked or changed.',
      null
    ],
    again: [
      'Run again over every file',
      'Lists both folders again. Files that have not changed are not read again.'
    ]
  },
  a_arch: {
    n: 'Unpack archives',
    w: 'Unpacks new zip and rar files in your downloads into an _extracted folder. The archives stay as they are.'
  },
  a2: {
    n: 'Books and file health',
    w: 'Groups the files into books and test-plays the start and the end of each file.',
    m: [
      'Does nothing, and the daily run waits at this step.',
      'Groups and checks. Nothing is changed.',
      null
    ],
    again: [
      'Run again over every file',
      'Checks every file again. Files checked before and unchanged are skipped.'
    ]
  },
  a3: {
    n: 'Same recording twice?',
    w: 'Finds two copies of one recording by listening to a few stretches of each, and picks the best copy.',
    m: [
      'Does nothing, and the daily run waits at this step.',
      'Compares and records its choice. Nothing is changed.',
      null
    ],
    again: [
      'Run again over every recording',
      'Compares again. Stretches heard before are not read again.'
    ]
  },
  a4: {
    n: 'Look it up in the stores',
    w: 'Looks each recording up once in the audiobook stores.',
    m: [
      'Nothing is looked up, and the daily run waits at this step.',
      'Looks each recording up; what matches is only recorded.',
      null
    ],
    again: ['Run again over every recording', 'Decides again from the answers already stored.']
  },
  a5: {
    n: 'Title, authors, narrators, series',
    w: 'Settles each recording’s details from its files and its store record, by rules and two AI models.',
    m: [
      'Decides nothing, and the daily run waits at this step.',
      'Decides the details and shows them. The models are asked only within the spending limit.',
      null
    ],
    again: [
      'Run again over every recording',
      'Decides again. Only recordings with no stored answer are sent to the models.'
    ]
  },
  a8: {
    n: 'Genres, tags and series from your ebooks',
    w: 'Pairs each audiobook with the same volume in Calibre and gives it that book’s genres, tags and series.',
    m: [
      'Nothing runs.',
      'Pairs the audiobooks with their ebooks and lists what each would get. Calibre is only read.',
      'Gives the paired audiobooks their ebooks’ genres, tags and series. A book that gains a series moves into its series folder, never while someone is listening to it.'
    ]
  },
  a_sort: {
    n: 'Sort the recordings',
    w: 'Decides for each recording: new, already in the library, a copy, or a better copy of a book you have.'
  },
  a_add: {
    n: 'Add the new books',
    w: 'Makes each new book’s folder in the library as links to your download files, with its details beside it. Your downloads are never changed.'
  },
  a_abs: {
    n: 'Wait for Audiobookshelf',
    w: 'Waits until Audiobookshelf shows the new books, then checks they arrived with the right details.'
  },
  a_chg: {
    n: 'Update books already in the library',
    w: 'A book whose details the cleanup now decides differently is renamed or moved. Your own edits in Audiobookshelf are kept.'
  }
};

/** The step of each of the server's audiobook stages that has a switch of its own. */
export const STAGE_STEP: Record<number, string> = {
  1: 'a1',
  2: 'a2',
  3: 'a3',
  4: 'a4',
  5: 'a5',
  8: 'a8'
};

/** The library's five stages. `ebooks`: the library has the step that reads the Calibre ebooks. */
export function audioStagesOf(ebooks: boolean): RunStage[] {
  return [
    {
      n: 'Find new audio',
      d: 'Lists your downloads and the library, and unpacks new archives.',
      steps: ['a1', 'a_arch']
    },
    {
      n: 'Check each recording',
      d: 'Groups files into books, test-plays them, and finds two copies of one recording.',
      steps: ['a2', 'a3']
    },
    {
      n: 'Work out its details',
      d: ebooks
        ? 'Finds each recording in the stores and settles its title, authors, narrators, series and genres.'
        : 'Finds each recording in the stores and settles its title, authors, narrators and series.',
      steps: ['a4', 'a5', ...(ebooks ? ['a8'] : [])]
    },
    {
      n: 'Add to the library',
      d: 'Sorts the recordings and makes the folders for the new books.',
      steps: ['a_sort', 'a_add']
    },
    {
      n: 'Update, then check Audiobookshelf',
      d: 'Renames or moves a book whose details changed, then checks that Audiobookshelf shows the new books.',
      steps: ['a_chg', 'a_abs']
    }
  ];
}

/**
 * The run's own steps (the server's names, in its order) and the row each belongs to, with what
 * the row is doing meanwhile. `stages` works through four rows; `report` belongs to no row.
 */
export const AUDIO_RUN_STEPS: [phase: string, row: string | null, part: string][] = [
  ['stage1', 'a1', ''],
  ['archives', 'a_arch', ''],
  ['stage1b', 'a_arch', 'finding which unpacked files are copies'],
  ['stages', 'a2', ''],
  ['ebooks', 'a8', ''],
  ['classify', 'a_sort', ''],
  ['plan', 'a_add', 'planning the new books’ folders'],
  ['walk_before', 'a_add', 'listing your downloads and the library first'],
  ['build', 'a_add', 'making the folders'],
  ['walk_after', 'a_add', 'listing your downloads and the library again'],
  ['check', 'a_add', 'checking the new books against the plan'],
  ['changes', 'a_chg', ''],
  ['abs', 'a_abs', ''],
  ['report', null, '']
];

/** The rows the run's `stages` step works through, in its order. */
export const STAGES_ROWS = ['a2', 'a3', 'a4', 'a5'];

/**
 * Where a running run is on the page. `working`: which of the server's stages 2-5 is working
 * while the run is in its `stages` step (the server says so per stage; 0 when it says nothing).
 * A step the library has no row for shows as the nearest row before it.
 */
export function audioPosition(stages: RunStage[], phase: string, working = 0): RunPosition {
  const at = new Map<string, [number, number]>();
  stages.forEach((g, i) => g.steps.forEach((id, j) => at.set(id, [i, j])));
  const last: RunPosition = {
    stage: Math.max(0, stages.length - 1),
    row: Math.max(0, (stages[stages.length - 1]?.steps.length ?? 1) - 1),
    part: ''
  };
  if (phase === 'done' || phase === 'report') return last;
  const index = AUDIO_RUN_STEPS.findIndex(([p]) => p === phase);
  if (index < 0) return { stage: 0, row: 0, part: '' };
  if (phase === 'stages') {
    const pos = at.get(STAGE_STEP[working] ?? 'a2') ?? at.get('a2');
    if (pos) return { stage: pos[0], row: pos[1], part: '' };
  }
  for (let i = index; i >= 0; i--) {
    const [, row, part] = AUDIO_RUN_STEPS[i];
    // Past the four steps done together, the nearest row before is the last of them.
    const pos = row ? at.get(row === 'a2' && i !== index ? 'a5' : row) : undefined;
    if (pos) return { stage: pos[0], row: pos[1], part: i === index ? part : '' };
  }
  return { stage: 0, row: 0, part: '' };
}

type Times = Record<string, { ms: number; items: number }> | undefined | null;

const ms = (times: Times, keys: string[]) => keys.reduce((a, k) => a + (times?.[k]?.ms ?? 0), 0);

/** The run's own steps that count towards a row's time. Rows a2-a5 have none of their own. */
function phasesOfRow(row: string): string[] {
  if (STAGES_ROWS.includes(row)) return [];
  return AUDIO_RUN_STEPS.filter(([, r]) => r === row).map(([p]) => p);
}

/** A step's work time in the run ('' when none was measured, and for the four steps timed together). */
export function audioRowTime(row: string, times: Times): string {
  return tookText(ms(times, phasesOfRow(row)));
}

/**
 * A stage's work time. The server keeps ONE time for "Books and file health", "Same recording
 * twice?", "Look it up in the stores" and "Title, authors, narrators, series": it is shown once,
 * on the stage they start in, and the next stage shows none.
 */
export function audioStageTime(g: RunStage, times: Times): string {
  if (!times) return '';
  if (g.steps[0] === 'a2') {
    const t = tookText(ms(times, ['stages', 'ebooks']));
    return t ? `${t}, with the next stage` : '';
  }
  if (g.steps[0] === 'a4') return '';
  return tookText(ms(times, g.steps.flatMap(phasesOfRow)));
}

const c = (counts: Record<string, number> | null | undefined, key: string) => counts?.[key] ?? 0;
const plural = (count: number, one: string, many = `${one}s`) =>
  `${n(count)} ${count === 1 ? one : many}`;

function stage7(s: AudioStatus) {
  return s.stage7?.available ? s.stage7 : null;
}

/** The times of the run the page shows: the report's, else what the run has measured so far. */
export function audioTimes(s: AudioStatus): Times {
  const s7 = stage7(s);
  return s7?.report?.times ?? s7?.run?.phaseTimes ?? null;
}

/** Books the files group into (the server's four kinds added up). */
function booksOf(s: AudioStatus): number | null {
  const k = s.stage2.counts;
  if (!k) return null;
  return (
    c(k, 'torrents.single') +
    c(k, 'torrents.parts') +
    c(k, 'torrents.likely_copies') +
    c(k, 'torrents.unclear')
  );
}

/** Recordings proven to have a copy that is not needed. */
export function provenCopies(counts: Record<string, number> | null | undefined): number {
  if (!counts) return 0;
  return Object.keys(counts)
    .filter((k) => k.startsWith('decisions.auto.rule.'))
    .reduce((a, k) => a + counts[k], 0);
}

/**
 * What a step did in the last run, or stands at now ('' when the server sent nothing for it).
 * Steps a1-a8 describe the whole library as of their last pass; the others the run itself.
 */
export function audioRowResult(row: string, s: AudioStatus): string {
  const s7 = stage7(s);
  const run = s7?.run ?? null;
  const r = s7?.report ?? null;
  const o = r?.outcomes ?? run?.classify ?? null;
  switch (row) {
    case 'a1': {
      const k = s.stage1.counts;
      return [
        run?.classify ? `${n(c(run.classify, 'new'))} new` : '',
        k ? `${plural(c(k, 'torrents.torrent_only'), 'download file')} not in the library` : ''
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'a_arch': {
      const a = run?.archives;
      if (!a) return '';
      if (!a.total) return 'no archives';
      return `${a.thisRun ? `${plural(a.thisRun, 'file')} unpacked` : 'none new'} · ${plural(a.total, 'archive')} known`;
    }
    case 'a2': {
      const books = booksOf(s);
      if (books === null) return '';
      return `${plural(books, 'book')} · ${plural(c(s.stage2.counts, 'torrents.health.damaged'), 'file')} won’t play at an end`;
    }
    case 'a3': {
      const p = s.stage3?.progress;
      return p ? `${plural(p.copies, 'copy', 'copies')} compared` : '';
    }
    // The run keeps no count of its own for these two steps: what it does keep is how many new
    // recordings it found (the same number the first step shows). With none, nothing was new
    // for them; with some, the row says so and gives the library's figure as the library's.
    case 'a4': {
      const k = s.stage4?.counts;
      if (!k) return '';
      const fresh = o ? c(o, 'new') : null;
      if (fresh === 0) return 'nothing new to look up';
      const all = `${n(c(k, 'auto'))} matched in the whole library`;
      return fresh === null ? all : `${plural(fresh, 'new recording')} · ${all}`;
    }
    case 'a5': {
      const p = s.stage5?.progress;
      if (!p) return '';
      const fresh = o ? c(o, 'new') : null;
      if (fresh === 0) return 'nothing new to decide';
      const all = `${plural(p.units, 'recording')} decided in the whole library`;
      return fresh === null ? all : `${plural(fresh, 'new recording')} · ${all}`;
    }
    case 'a8': {
      const p = s.stage8?.available ? s.stage8.progress : null;
      return p ? `${n(p.counts.auto)} paired` : '';
    }
    case 'a_sort': {
      if (!o) return '';
      return [
        plural(c(o, 'identical') + c(o, 'duplicate'), 'copy', 'copies'),
        c(o, 'better') ? plural(c(o, 'better'), 'better copy', 'better copies') : '',
        `${n(c(o, 'new'))} new`
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'a_add':
      if (!r) return '';
      return r.mode === 'on' ? `${n(r.added)} added` : `${n(r.planned)} would be added (Preview)`;
    case 'a_abs': {
      const a = run?.abs;
      if (!a || run?.mode !== 'on' || (a.before === null && a.after === null)) return '';
      const items =
        a.before !== null && a.after !== null
          ? a.before === a.after
            ? `${plural(a.before, 'item')} before and after`
            : `${n(a.before)} → ${n(a.after)} items`
          : '';
      const added = a.found + a.missing;
      return [
        items,
        added
          ? `${n(a.found)} new shown${a.missing ? `, ${n(a.missing)} not shown` : ''}`
          : 'nothing new'
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'a_chg': {
      const ch = r?.changes;
      if (!ch) return r && s7?.libraryChanges === 'off' ? 'Off' : '';
      return [
        `${plural(ch.counts.changes, 'change')} ${ch.mode === 'on' ? 'made' : 'listed (Preview)'}`,
        ch.counts.kept ? `${n(ch.counts.kept)} kept as built` : ''
      ]
        .filter(Boolean)
        .join(' · ');
    }
    default:
      return '';
  }
}

/** A stage's one-line result for the strip. */
export function audioStageResult(g: RunStage, s: AudioStatus): string {
  const s7 = stage7(s);
  const r = s7?.report ?? null;
  switch (g.steps[0]) {
    case 'a1': {
      const k = s7?.run?.classify;
      return k ? `${plural(c(k, 'new'), 'new recording')}` : '';
    }
    case 'a2':
      return s.stage2.counts
        ? `${plural(c(s.stage2.counts, 'torrents.health.damaged'), 'file')} won’t play at an end`
        : '';
    case 'a4': {
      // The stage's line is the library's figure (the prototype's "4,985 recordings decided").
      const p = s.stage5?.progress;
      return p ? `${plural(p.units, 'recording')} decided` : '';
    }
    case 'a_sort':
      return audioRowResult('a_add', s);
    case 'a_chg':
      return r ? audioRowResult('a_chg', s).split(' · ')[0] : '';
    default:
      return '';
  }
}

export interface AudioTile {
  key: 'new' | 'copies' | 'better' | 'held';
  count: number;
  label: string;
  /** The lists of the run the tile opens. */
  lists: string[];
}

/** The four tiles' panels (the prototype's TILE): title, the lists it pages through, its sentence. */
export const AUDIO_TILE_PANELS: Record<
  AudioTile['key'],
  { title: string; lists: string[]; what: string; empty: string }
> = {
  new: {
    title: 'Added to the library',
    lists: ['new'],
    what: 'New books of this run.',
    empty: 'This run added nothing.'
  },
  copies: {
    title: 'Copies of books you have',
    lists: ['identical', 'duplicate'],
    what: 'Recordings already in the library, or proven copies of one. Nothing was added.',
    empty: 'This run added nothing.'
  },
  better: {
    title: 'Better copies, left for you',
    lists: ['better'],
    what: 'A new recording that looks better than the one in the library. Nothing changes until you choose.',
    empty: 'Nothing was left over.'
  },
  held: {
    title: 'Held: the start or end won’t play',
    lists: ['held'],
    what: 'A file that does not play at one end is not added.',
    empty: 'Nothing was left over.'
  }
};

/** A run of the library as the list of runs gives it. */
export interface AudioRunBefore {
  id: number;
  startedAt: number;
  finishedAt: number | null;
}

/** Where a stopped run ended. */
export interface AudioRunCut {
  /** The stage and the row it stopped at; everything before them was done. */
  stage: number;
  row: number;
  /** It stopped at that row itself; false: it had finished adding, and left the last stage out. */
  here: boolean;
  /** What it left and what the next run does. */
  text: string;
}

export interface AudioRunView {
  /** The daily run can't work yet, and why ('' when it can). */
  blocked: string;
  running: boolean;
  head: string;
  sub: string;
  /** While running: the stage and row the run is on. */
  at: RunPosition | null;
  /** While running: how far the step it is on has come ("412 of 1,300", "38 %"; '' when unknown). */
  progress: string;
  /** While running: the share of the run's own steps that are done (null: not running). */
  fraction: number | null;
  /** While running: the run before this one, in a sentence ('' when there is none). */
  before: string;
  tilesLabel: string;
  tiles: AudioTile[];
  runId: number | null;
  /** The last run ended badly. */
  bad: boolean;
  /** While running: asked to stop, and what it finishes first ('' otherwise). */
  stopping: string;
  /** The last run was stopped: where, and what that means ('null' for any other run). */
  cut: AudioRunCut | null;
}

function tilesOf(
  added: number,
  o: Record<string, number> | null | undefined,
  word: string
): AudioTile[] {
  return [
    { key: 'new', count: added, label: word, lists: ['new'] },
    {
      key: 'copies',
      count: c(o, 'identical') + c(o, 'duplicate'),
      label: 'copies of books you have, not added',
      lists: ['identical', 'duplicate']
    },
    {
      key: 'better',
      count: c(o, 'better'),
      label: 'better copies, left for you',
      lists: ['better']
    },
    {
      key: 'held',
      count: c(o, 'held'),
      label: 'held: the start or end won’t play',
      lists: ['held']
    }
  ];
}

/** How many of the run's own writes failed. */
function failedOf(s: AudioStatus): number {
  const s7 = stage7(s);
  return (s7?.run?.build.failed ?? 0) + (s7?.report?.changes?.apply.failed ?? 0);
}

function nextText(s: AudioStatus, now: number, locale?: string): string {
  const s7 = stage7(s);
  if (!s7) return '';
  if (s7.mode === 'off') return 'no next run: adding new audiobooks is Off';
  if (s7.pause) return 'no next run while it is paused';
  if (!s7.nextRunAt) return '';
  return `next run ${dayAt(s7.nextRunAt, now, locale)}`;
}

/**
 * The bar of the step a running run is on: the run's own, or, while it waits for the steps it does
 * together, the working one's. Null when the server sends nothing to measure.
 */
export function audioWorkingBar(s: AudioStatus, now = Date.now()): ProgressBar | null {
  const s7 = stage7(s);
  const run = s7?.running ? (s7.run ?? null) : null;
  if (!s7 || !run) return null;
  if (run.phase === 'stage1' || run.phase === 'stage1b')
    return audioStage1Bar(s.stage1.progress, now);
  if (run.phase === 'stages') {
    const working = [2, 3, 4, 5].find(
      (k) => s.stages.find((x) => x.stage === k)?.state === 'analysing'
    );
    if (working === 2) return audioStage2Bar(s.stage2.progress, now);
    if (working === 3) return audioStage3Bar(s.stage3?.progress, now);
    if (working === 4) return audioStage4Bar(s.stage4);
    if (working === 5) return audioStage5Bar(s.stage5);
    return null;
  }
  if (run.phase === 'ebooks') return stage8Bar(s.stage8?.available ? s.stage8.progress : null, now);
  return stage7Bar(run, now, s7.absWaitMinutes ?? 30);
}

/**
 * How far the working step has come and how long it still takes, in the page's words: "412 of
 * 1,300" or "38 %", and "about 9 min left in this step". Each is '' when the server gives no
 * count or no time.
 */
export function audioRunProgress(
  s: AudioStatus,
  now = Date.now()
): { progress: string; left: string } {
  const s7 = stage7(s);
  const run = s7?.running ? (s7.run ?? null) : null;
  const bar = audioWorkingBar(s, now);
  if (!run || !bar) return { progress: '', left: '' };
  let progress = `${Math.floor(Math.min(1, Math.max(0, bar.fraction)) * 100)} %`;
  if (run.phase === 'build' && run.build.total)
    progress = `${n(run.build.done)} of ${n(run.build.total)}`;
  else if (run.phase === 'changes')
    progress = run.changes?.total ? `${n(run.changes.done)} of ${n(run.changes.total)}` : '';
  // While it waits for Audiobookshelf the bar is the time waited, not work done.
  else if (run.phase === 'abs') progress = '';
  return { progress, left: bar.eta ? `${bar.eta} in this step` : '' };
}

/** What a run that was asked to stop finishes first. */
function stoppingText(phase: string): string {
  if (['build', 'walk_after', 'check'].includes(phase))
    return 'Stopping: it finishes and checks the audiobooks it is adding first.';
  if (phase === 'changes') return 'Stopping: it finishes the folders it is changing first.';
  return 'Stopping: it finishes the step it is on first.';
}

function cutOf(
  stages: RunStage[],
  stopped: { phase: string; stage?: number; added: number } | null | undefined
): AudioRunCut | null {
  if (!stopped) return null;
  const at = audioPosition(stages, stopped.phase, stopped.stage ?? 0);
  return {
    stage: at.stage,
    row: at.row,
    here: !stopped.added,
    text: stopped.added
      ? 'Audiobooks it already added are in the library. The next run picks up the rest.'
      : 'It was stopped before it added anything. The next run starts again from the beginning.'
  };
}

export function audioRunView(
  s: AudioStatus,
  stages: RunStage[],
  now = Date.now(),
  locale?: string,
  before: AudioRunBefore | null = null
): AudioRunView {
  const s7 = stage7(s);
  const run = s7?.run ?? null;
  const r = s7?.report ?? null;
  const blocked = !s7
    ? 'The daily run needs the audiobook folders, which are not set up.'
    : !s7.switched
      ? 'The daily run starts once the library is built and switched to.'
      : '';
  if (s7?.running && run) {
    const working =
      [2, 3, 4, 5].find((k) => s.stages.find((x) => x.stage === k)?.state === 'analysing') ?? 0;
    const { progress, left } = audioRunProgress(s, now);
    const index = AUDIO_RUN_STEPS.findIndex(([p]) => p === run.phase);
    return {
      blocked,
      running: true,
      head: `Running since ${clockText(run.startedAt, locale)}`,
      sub: [progress, plainWords(run.waiting), left].filter(Boolean).join(' · '),
      at: audioPosition(stages, run.phase, working),
      progress,
      fraction: index < 0 ? null : index / AUDIO_RUN_STEPS.length,
      before:
        before && before.id !== run.runId
          ? `The run before: ${dayAt(before.startedAt, now, locale)}${before.finishedAt ? `, took ${tookText(before.finishedAt - before.startedAt) || 'under a second'}` : ''} (run ${before.id}).`
          : '',
      tilesLabel: 'This run so far',
      tiles: tilesOf(
        c(run.classify, 'new'),
        run.classify,
        run.mode === 'on' ? 'new, being added' : 'new, would be added (Preview)'
      ),
      runId: run.runId,
      bad: false,
      stopping: s7.stopping ? stoppingText(run.phase) : '',
      cut: null
    };
  }
  let head = 'No run yet.';
  let bad = false;
  const cut = cutOf(stages, run?.stopped);
  if (run) {
    const when = `Ran ${dayAt(run.startedAt, now, locale)}`;
    const failed = failedOf(s);
    if (cut) {
      head = `${when} and was stopped.`;
      bad = true;
    } else if (run.error) {
      head = `${when} and stopped: ${run.error}`;
      bad = true;
    } else if (!r) head = `${when}.`;
    else {
      const what =
        r.mode === 'on'
          ? r.added
            ? `${plural(r.added, 'book')} added`
            : 'nothing new'
          : `${plural(r.planned, 'book')} would be added (Preview)`;
      head = `${when}: ${what}, ${failed ? `${n(failed)} failed` : 'nothing failed'}.`;
      bad = failed > 0 || !!r.changes?.error;
    }
  }
  const took = run?.finishedAt ? tookText(run.finishedAt - run.startedAt) : '';
  return {
    blocked,
    running: false,
    head,
    sub: [took ? `Took ${took}` : '', nextText(s, now, locale), run ? `run ${run.runId}` : '']
      .filter(Boolean)
      .join(' · '),
    at: null,
    progress: '',
    fraction: null,
    before: '',
    tilesLabel: run ? 'What it found in your downloads' : 'What a run reports',
    tiles: tilesOf(
      r ? (r.mode === 'on' ? r.added : r.planned) : 0,
      r?.outcomes ?? run?.classify,
      !r || r.mode === 'on' ? 'added to the library' : 'would be added (Preview)'
    ),
    runId: run?.runId ?? null,
    bad,
    stopping: '',
    cut
  };
}

/** The running headline: "stage 2 of 5: Check each recording" and "Step 1 of 2: Books and file health". */
export function audioRunningLines(
  stages: RunStage[],
  at: RunPosition
): { stage: string; step: string } {
  const g = stages[at.stage];
  if (!g) return { stage: '', step: '' };
  const name = AUDIO_STEP[g.steps[at.row]]?.n ?? '';
  return {
    stage: `stage ${at.stage + 1} of ${stages.length}: ${g.n}`,
    step: `Step ${at.row + 1} of ${g.steps.length}: ${name}${at.part ? ` · ${at.part}` : ''}`
  };
}

export interface AudioStop {
  key: string;
  /** The step or record whose panel explains it, or 'run' for the daily run itself. */
  step: string;
  /** 'step': a step's panel; 'safety': a record under Safety and history. */
  panel: 'step' | 'safety' | 'run';
  title: string;
  detail: string;
  /** What "Resume" does (null: the panel says what to do). */
  resume: { kind: 'run' } | { kind: 'sites'; sites: string[] } | null;
  /** The button's words. */
  resumeLabel: string;
}

function pauseText(row: AudioStageRow): string {
  return plainWords(row.pauseDetail ?? row.pauseReason);
}

/** Everything that stays stopped until the user acts, the daily run first. */
export function audioStops(s: AudioStatus, siteName: (site: string) => string): AudioStop[] {
  const out: AudioStop[] = [];
  const row = (k: number) => s.stages.find((x) => x.stage === k);
  const r7 = row(7);
  if (r7?.pauseReason)
    out.push({
      key: 'run',
      step: 'run',
      panel: 'run',
      title: 'The daily run is paused',
      detail: pauseText(r7),
      resume: { kind: 'run' },
      resumeLabel: 'Resume the run'
    });
  for (const k of [1, 2, 3, 4, 5, 8]) {
    const x = row(k);
    if (!x?.pauseReason) continue;
    out.push({
      key: `stage${k}`,
      step: STAGE_STEP[k],
      panel: 'step',
      title: `${AUDIO_STEP[STAGE_STEP[k]].n} is paused`,
      detail: pauseText(x),
      resume: null,
      resumeLabel: ''
    });
  }
  const groups = new Map<string, { names: string[]; ids: string[]; waits: number }>();
  for (const x of s.stage4?.sites ?? []) {
    if (!x.pausedReason) continue;
    const g = groups.get(x.pausedReason) ?? { names: [], ids: [], waits: 0 };
    g.names.push(siteName(x.site));
    g.ids.push(x.site);
    g.waits += x.queued + x.leased;
    groups.set(x.pausedReason, g);
  }
  for (const [reason, g] of groups)
    out.push({
      key: `site:${g.ids.join(',')}`,
      step: 'a4',
      panel: 'step',
      title: `Not asking ${g.names.length < 2 ? g.names[0] : `${g.names.slice(0, -1).join(', ')} and ${g.names[g.names.length - 1]}`}`,
      detail: `${reason}. Until you resume, ${g.waits === 1 ? '1 lookup waits' : `${n(g.waits)} lookups wait`}.`,
      resume: { kind: 'sites', sites: g.ids },
      resumeLabel: 'Resume'
    });
  const r6 = row(6);
  if (r6?.pauseReason)
    out.push({
      key: 'stage6',
      step: 'built',
      panel: 'safety',
      title: 'Building the library is paused',
      detail: pauseText(r6),
      resume: null,
      resumeLabel: ''
    });
  if (s.switch?.pause)
    out.push({
      key: 'switch',
      step: 'built',
      panel: 'safety',
      title: 'The switch to the new library is paused',
      detail: s.switch.pause.detail ?? s.switch.pause.reason,
      resume: null,
      resumeLabel: ''
    });
  if (s.switch?.covers?.pause)
    out.push({
      key: 'covers',
      step: 'built',
      panel: 'safety',
      title: 'Setting the missing covers is paused',
      detail: s.switch.covers.pause.detail ?? s.switch.covers.pause.reason,
      resume: null,
      resumeLabel: ''
    });
  return out;
}

/** The steps whose check on the labeled books does not pass (it lifts by itself when it does). */
export function audioHeld(s: AudioStatus): Record<string, true> {
  const out: Record<string, true> = {};
  if (s.stage3?.progress?.gate && !s.stage3.progress.gate.passed) out.a3 = true;
  if (s.stage4?.progress?.gate && !s.stage4.progress.gate.passed) out.a4 = true;
  if (s.stage5?.progress?.gate && !s.stage5.progress.gate.passed) out.a5 = true;
  const p8 = s.stage8?.available ? s.stage8.progress : null;
  if (p8?.gate && !p8.gate.passed) out.a8 = true;
  return out;
}

/**
 * Why each held step is held, in the check's own words (the keys are `audioHeld`'s). The run
 * stops at a held step and goes on by itself when the check passes.
 */
export function audioHeldWhy(s: AudioStatus): Record<string, string> {
  const clean = (t: string | null) => (t ?? '').replace(/ [✓✗] /, ' ');
  const p8 = s.stage8?.available ? s.stage8.progress : null;
  const why: Record<string, string> = {
    a3: clean(gateSummary(3, s.stage3?.progress?.gate)),
    a4: clean(gateSummary(4, s.stage4?.progress?.gate)),
    a5: clean(metaGateSummary(s.stage5?.progress?.gate)),
    a8: p8?.gate
      ? p8.gate.error
        ? `The labeled recordings can’t be checked: ${p8.gate.error}`
        : `${plural(p8.gate.wrong?.length ?? 0, 'wrong pair')} on ${plural(p8.gate.labels ?? 0, 'labeled recording')}.`
      : ''
  };
  const out: Record<string, string> = {};
  for (const key of Object.keys(audioHeld(s)))
    out[key] =
      `${why[key] ? `${why[key]} ` : ''}The daily run stops at this step. Nothing to press here: it goes on by itself when the check passes.`;
  return out;
}

export const AUDIO_NEEDS: Record<string, { title: string; until: string }> = {
  a3: { title: 'Same recording twice?', until: 'Until you choose, every copy stays.' },
  a8: {
    title: 'Which ebook is this audiobook?',
    until: 'Until you choose, it gets no genres or series from an ebook.'
  },
  a_sort: { title: 'New audiobooks to look at', until: 'Until you decide, they are not added.' },
  a_chg: {
    title: 'Your edit or the cleanup’s?',
    until: 'Until you choose, Audiobookshelf keeps the older value.'
  }
};

/** The audiobooks of the run that still wait for a choice. */
export function openArrivals(s: AudioStatus): number {
  return Object.values(stage7(s)?.openReviews ?? {}).reduce((a, b) => a + b, 0);
}

/**
 * The copy groups of "Same recording twice?" with no choice yet: the server's own count when it
 * sends one, else the page's count from the list (`listed`), else every group to look at.
 */
export function openDups(s: AudioStatus, listed: number | null = null): number {
  const k = s.stage3?.counts;
  return k?.review_open ?? listed ?? c(k, 'review');
}

/** Whether the server counts the groups with no choice itself (the list need not be read). */
export function countsOpenDups(s: AudioStatus | null): boolean {
  return s?.stage3?.counts?.review_open !== undefined;
}

/**
 * What waits for the user. `dups` and `changes` are counted from the lists themselves when the
 * page has read them (null: not read, the status' own count is used).
 */
export function audioNeeds(
  s: AudioStatus,
  dups: number | null = null,
  changes: number | null = null
): Need[] {
  const p8 = s.stage8?.available ? s.stage8.progress : null;
  const counts: Record<string, number> = {
    a_sort: openArrivals(s),
    a3: openDups(s, dups),
    a8: p8 ? p8.counts.review + p8.values.seriesReview : 0,
    a_chg: changes ?? stage7(s)?.report?.changes?.counts.reviews ?? 0
  };
  return ['a3', 'a8', 'a_sort', 'a_chg']
    .map((step) => ({ step, count: counts[step], ...AUDIO_NEEDS[step] }))
    .filter((x) => x.count > 0);
}

/**
 * The copy groups of "Same recording twice?" that have no choice of the user yet, counted from
 * the list's own rows. Null when the list can't be read (or is longer than this reads).
 */
export async function undecidedDups(api: CleanupApi, most = 2000): Promise<number | null> {
  try {
    let offset = 0;
    let open = 0;
    for (;;) {
      const r = await api.audioDups('review', offset, 200);
      const rows = r.items as unknown as { decision?: unknown }[];
      open += rows.filter((x) => !x.decision).length;
      offset += rows.length;
      if (!rows.length || offset >= r.total) return open;
      if (offset >= most) return null;
    }
  } catch {
    return null;
  }
}

/** A library's line on its button: "5,000 books · running now · 1 stopped · 4 questions". */
export function audioLibraryLine(s: AudioStatus, dups: number | null = null): string {
  const s7 = stage7(s);
  const books = s7?.report?.changes?.ledger;
  const stopped = audioStops(s, (x) => x).length;
  const questions = audioNeeds(s, dups).length;
  return [
    books !== undefined ? plural(books, 'book') : '',
    s7?.running ? 'running now' : '',
    stopped ? `${n(stopped)} stopped` : '',
    questions ? plural(questions, 'question') : ''
  ]
    .filter(Boolean)
    .join(' · ');
}
