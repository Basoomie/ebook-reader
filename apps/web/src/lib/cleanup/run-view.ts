/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * The daily run block of the cleanup page (redesign, 2026-12-26): the headline, the four result
 * tiles, and each stage's and step's result, made from what the server sends. No number is made
 * up here: a result the server did not send is left out.
 */
import type { ArrivalsReport, ArrivalsStatus } from './arrivals-text';
import { n } from './cleanup-text';
import {
  ID_ROWS,
  phasesOfRow,
  runPosition,
  STEP,
  tookText,
  type RunPosition,
  type RunStage
} from './run-steps';

/** GET /cleanup/arrivals/runs/:id/detail (the server's RunDetail). */
export interface RunDetail {
  id: number;
  libraryId: string | null;
  state: string;
  times: Record<string, number>;
  counts: Record<string, { done: number; total: number; bytesTotal?: number }>;
  removed: { s1: number; s3: number };
  inherited: { proposed: number; nothing: number; gone: number };
  move: { tagged: number; auto: number; held: number; moved: number; note: string | null } | null;
  ids: Record<string, { listed: number; written: number }>;
  outcomes: Record<string, number>;
  newReview: number;
}

/** Outcomes of a file the run took as a book (not: passed over, not imported, still waiting). */
const BOOK_OUTCOMES = [
  'new',
  'better',
  'better_review',
  'added',
  'identical',
  'duplicate',
  'too_long',
  'failed'
];

const sum = (o: Record<string, number> | undefined, keys: string[]) =>
  keys.reduce((a, k) => a + (o?.[k] ?? 0), 0);
const plural = (count: number, one: string, many = `${one}s`) =>
  `${n(count)} ${count === 1 ? one : many}`;

/** "today at 7:41 AM", "yesterday at 6:57 AM", "tomorrow at 5:00 AM", else "Dec 20 at 7:41 AM". */
export function dayAt(ms: number, now = Date.now(), locale?: string): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const day = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  const name =
    diff === 0
      ? 'today'
      : diff === -1
        ? 'yesterday'
        : diff === 1
          ? 'tomorrow'
          : d.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  return `${name} at ${time}`;
}

export interface RunTile {
  key: 'added' | 'copies' | 'look' | 'failed';
  count: number;
  label: string;
}

export interface RunView {
  running: boolean;
  /** The first line. */
  head: string;
  /** The line under it. */
  sub: string;
  /** While running: the stage and row the run is on. */
  at: RunPosition | null;
  /** While running: "0 of 1 book"-style count of the step, '' without one. */
  progress: string;
  /** While running: 0-1 for the bar (the run's steps done), else null. */
  fraction: number | null;
  /** While running: the line about the run before. */
  before: string;
  /** The heading over the tiles. */
  tilesLabel: string;
  tiles: RunTile[];
  /** The run a stage's and step's results are of (null: none yet). */
  runId: number | null;
  /** The last run ended badly: failed or stopped. */
  bad: boolean;
}

function filesOf(o: Record<string, number> | undefined): number {
  return sum(o, BOOK_OUTCOMES);
}

function tilesOf(
  added: number,
  o: Record<string, number> | undefined,
  look: number,
  running: boolean
): RunTile[] {
  return [
    { key: 'added', count: added, label: running ? 'being added' : 'added to Calibre' },
    {
      key: 'copies',
      count: sum(o, ['identical', 'duplicate']),
      label: 'copies of books you have, not added'
    },
    { key: 'look', count: look, label: 'left for you to decide' },
    { key: 'failed', count: sum(o, ['failed']), label: 'failed' }
  ];
}

function lastHead(s: ArrivalsStatus, now: number, locale?: string): string {
  const l = s.last;
  if (!l) return 'No run yet.';
  const when = `Ran ${dayAt(l.startedAt, now, locale)}`;
  if (l.state === 'failed') return `${when} and stopped: ${l.error ?? 'an error'}`;
  if (l.state === 'stopped') return `${when} and was stopped.`;
  const r = l.report;
  if (!r) return `${when}.`;
  const failed = sum(r.outcomes, ['failed']);
  const what =
    r.mode === 'on'
      ? r.added
        ? `${plural(r.added, 'book')} added`
        : 'nothing new'
      : `${plural(r.estimate?.books ?? sum(r.outcomes, ['new', 'better']), 'book')} would be added (Preview)`;
  return `${when}: ${what}, ${failed ? `${n(failed)} failed` : 'nothing failed'}.`;
}

function nextText(s: ArrivalsStatus, now: number, locale?: string): string {
  if (s.mode === 'off') return 'no next run: adding new books is Off';
  if (s.pause) return 'no next run while it is paused';
  if (s.nextRunAt === null) return '';
  return `next run ${dayAt(s.nextRunAt, now, locale)}`;
}

export function runView(
  s: ArrivalsStatus,
  stages: RunStage[],
  detail: RunDetail | null,
  now = Date.now(),
  locale?: string
): RunView {
  const run = s.run;
  if (run) {
    const at = runPosition(stages, run.phase, run.phase === 'ids' ? run.bar.done : 0);
    const d = detail && detail.id === run.id ? detail : null;
    const bar = run.bar;
    const progress =
      run.phase === 'ids' || !bar.total
        ? ''
        : bar.bytesTotal
          ? `${Math.floor(((bar.bytesDone ?? 0) / bar.bytesTotal) * 100)} % read`
          : `${n(bar.done)} of ${n(bar.total)}`;
    const left =
      bar.secondsLeft === null
        ? ''
        : `about ${tookText(Math.max(1000, bar.secondsLeft * 1000))} left in this step`;
    const l = s.last;
    return {
      running: true,
      head: `Running since ${new Date(run.startedAt).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}`,
      sub: [progress, run.waiting ?? '', left].filter(Boolean).join(' · '),
      at,
      progress,
      fraction: bar.phases ? Math.min(1, Math.max(0, bar.index / bar.phases)) : null,
      before: l
        ? `The run before: ${dayAt(l.startedAt, now, locale)}${l.finishedAt ? `, took ${tookText(l.finishedAt - l.startedAt) || 'under a second'}` : ''} (run ${l.id}).`
        : '',
      tilesLabel: 'This run so far',
      tiles: tilesOf(run.scope.import, d?.outcomes, d?.newReview ?? 0, true),
      runId: run.id,
      bad: false
    };
  }
  const l = s.last;
  const r: ArrivalsReport | null = l?.report ?? null;
  const files = filesOf(r?.outcomes);
  const took = l?.finishedAt ? tookText(l.finishedAt - l.startedAt) : '';
  return {
    running: false,
    head: lastHead(s, now, locale),
    sub: [took ? `Took ${took}` : '', nextText(s, now, locale), l ? `run ${l.id}` : '']
      .filter(Boolean)
      .join(' · '),
    at: null,
    progress: '',
    fraction: null,
    before: '',
    tilesLabel: !l
      ? 'What a run reports'
      : files
        ? `What it did with the ${plural(files, 'new file')}`
        : 'It found no new files',
    tiles: tilesOf(r?.mode === 'on' ? r.added : 0, r?.outcomes, r?.newReview ?? 0, false),
    runId: l?.id ?? null,
    bad: l?.state === 'failed' || l?.state === 'stopped'
  };
}

/** A step's time in the run: its own steps' work time added up ('' when none was measured). */
export function rowTime(row: string, times: Record<string, number> | undefined): string {
  if (!times) return '';
  return tookText(phasesOfRow(row).reduce((a, p) => a + (times[p] ?? 0), 0));
}

export function stageTime(g: RunStage, times: Record<string, number> | undefined): string {
  if (!times) return '';
  const phases = new Set(g.steps.flatMap(phasesOfRow));
  return tookText([...phases].reduce((a, p) => a + (times[p] ?? 0), 0));
}

/**
 * What a step did in the run the report and detail are of; '' when the server sent nothing for
 * it. `d` may be missing (an older server): the lines that need it are left out.
 */
export function rowResult(row: string, r: ArrivalsReport | null, d: RunDetail | null): string {
  if (!r) return '';
  const o = r.outcomes;
  const books = r.added + r.hand;
  const none = books === 0;
  const written = (k: string) => {
    const w = r.written?.[k] ?? 0;
    const h = r.held?.[k] ?? 0;
    return [
      w ? `${plural(w, 'change')} written` : none ? 'no new books' : 'nothing to write',
      h ? `${n(h)} held` : ''
    ]
      .filter(Boolean)
      .join(' · ');
  };
  switch (row) {
    case 'scan': {
      const files = filesOf(o);
      const bytes = d?.counts.scan?.bytesTotal;
      return `${files ? plural(files, 'new file') : 'nothing new'}${bytes ? ` in ${sizeText(bytes)}` : ''}`;
    }
    case 'archives': {
      const c = d?.counts.archives;
      return c ? (c.done ? 'archives unpacked' : 'none this run') : '';
    }
    case 'convert': {
      const c = d?.counts.convert;
      return c ? (c.done ? `${plural(c.done, 'conversion')} finished` : 'none this run') : '';
    }
    case 'identify': {
      const c = d?.counts.identify;
      return c ? (c.done ? `${n(c.done)} read` : 'nothing to read') : '';
    }
    case 'compare': {
      const copies = sum(o, ['identical', 'duplicate']);
      const add = r.mode === 'on' ? r.added : (r.estimate?.books ?? sum(o, ['new', 'better']));
      if (!copies && !add) return 'nothing to compare';
      return `${plural(copies, 'copy', 'copies')} · ${n(add)} to add`;
    }
    case 'add':
      return r.mode === 'on'
        ? r.added
          ? `${n(r.added)} added`
          : 'nothing to add'
        : 'Preview: nothing is added';
    case 's1':
      if (none) return 'no new books';
      return `${n(books)} checked${d ? ` · ${d.removed.s1 ? `${plural(d.removed.s1, 'identical copy', 'identical copies')} removed` : 'no identical file'}` : ''}`;
    case 's3':
      if (none) return 'no new books';
      return `${n(books)} checked${d ? ` · ${d.removed.s3 ? `${plural(d.removed.s3, 'old copy', 'old copies')} removed` : 'no copy to remove'}` : ''}`;
    case 'inherit': {
      if (!d) return '';
      const all = d.inherited.proposed + d.inherited.nothing + d.inherited.gone;
      if (!all) return 'no book was replaced';
      return `${plural(all, 'replaced book')} · ${n(d.inherited.proposed)} had details to keep`;
    }
    case 'language': {
      const lang = r.language;
      return lang ? `${n(lang.checked)} read` : none ? 'no new books' : '';
    }
    case 's2':
      return written('s2');
    case 's4':
      return [written('s4'), r.aiCost ? `$${r.aiCost.toFixed(2)} for the whole run’s AI` : '']
        .filter(Boolean)
        .join(' · ');
    case 's5':
      return written('s5');
    case 'check':
      if (!r.check) return none ? 'no new books' : 'nothing was written to check';
      return r.check.differ.length
        ? `${n(r.check.differ.length)} of ${n(r.check.fields)} values differ from what was written`
        : r.check.fields === 0
          ? 'nothing was written to check'
          : `all ${n(r.check.fields)} values as written`;
    case 'mv': {
      if (!d) return '';
      if (!d.move) return none ? 'no new books' : 'the step did not run';
      if (!d.move.tagged) return 'no manga among them';
      return [
        `${n(d.move.moved)} moved`,
        d.move.held ? `${n(d.move.held)} held back` : '',
        d.move.auto > d.move.moved ? `${n(d.move.auto - d.move.moved)} listed` : ''
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'lm': {
      const lang = r.language;
      if (!lang) return none ? 'no new books' : '';
      if (!lang.toMove && !lang.review) return 'none in English';
      return [
        lang.moved ? `${n(lang.moved)} moved` : `${n(lang.toMove)} in English`,
        lang.review ? `${n(lang.review)} for you to look at` : ''
      ]
        .filter(Boolean)
        .join(' · ');
    }
    default: {
      if (!ID_ROWS.includes(row)) return '';
      const c = d?.ids[row];
      if (!c) return '';
      if (!c.written && !c.listed) return none ? 'no new books' : 'nothing to change';
      return [
        c.written ? `${plural(c.written, 'change')} written` : '',
        c.listed ? `${n(c.listed)} listed, not written` : ''
      ]
        .filter(Boolean)
        .join(' · ');
    }
  }
}

export function sizeText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
}

/** A stage's one-line result for the strip: its most telling step's result. */
export function stageResult(g: RunStage, r: ArrivalsReport | null, d: RunDetail | null): string {
  if (!r) return '';
  const first = g.steps[0];
  if (first === 'scan') return rowResult('scan', r, null);
  if (first === 'compare') {
    const copies = sum(r.outcomes, ['identical', 'duplicate']);
    return copies ? `${plural(copies, 'copy', 'copies')} set aside` : 'no copies';
  }
  if (first === 'add') {
    const gone = d ? d.removed.s1 + d.removed.s3 : 0;
    return [
      r.mode === 'on' ? (r.added ? `${n(r.added)} added` : 'nothing to add') : 'Preview',
      gone ? `${plural(gone, 'old copy', 'old copies')} removed` : ''
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (first === 'language') {
    const w = sum(r.written, ['s2', 's4', 's5']);
    return w ? `${plural(w, 'change')} written` : 'nothing to write';
  }
  if (first === 'mv' || first === 'lm') {
    const moved = (d?.move?.moved ?? 0) + (r.language?.moved ?? 0);
    return moved ? `${n(moved)} moved` : 'none to move';
  }
  if (ID_ROWS.includes(first)) {
    if (!d) return '';
    const w = Object.values(d.ids).reduce((a, c) => a + c.written, 0);
    return w ? `${plural(w, 'change')} written` : 'nothing to change';
  }
  return '';
}

/** The running headline: "stage 4 of 6: Fill in details" and "Step 3 of 5: Details from the stores". */
export function runningLines(stages: RunStage[], at: RunPosition): { stage: string; step: string } {
  const g = stages[at.stage];
  if (!g) return { stage: '', step: '' };
  const name = STEP[g.steps[at.row]]?.n ?? '';
  return {
    stage: `stage ${at.stage + 1} of ${stages.length}: ${g.n}`,
    step: `Step ${at.row + 1} of ${g.steps.length}: ${name}${at.part ? ` · ${at.part}` : ''}`
  };
}
