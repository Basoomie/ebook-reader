/**
 * Move books by language (move-by-language.md): the language rule's own Off/Preview/On, progress
 * and pause (cleanup.db 73, calibre_lang_move_state), beside the manga move's (state.ts). Both
 * rules write through the same stage-11 batches; a batch names its rule (batches.move_kind), and
 * a pause from a batch goes to that rule (pauseMoveOf).
 */
import type Database from 'better-sqlite3';
import { pauseMove, type MoveMode } from './state';

export type MoveKind = 'manga' | 'language';
export type LangMovePhase = 'read' | 'select' | 'spot' | 'write' | 'done';

export interface LangMoveProgress {
  run: number;
  phase: LangMovePhase;
  startedAt: number | null;
  phaseStartedAt: number | null;
  finishedAt: number | null;
  /** Each source library's snapshot (mtime) the last selection read: a newer one reads again. */
  snapshots: Record<string, number>;
  /**
   * Each source library's arrivals stamp (mode and last finished run) when the selection left
   * books to a new-arrivals run (`counts.forArrivals`): a change looks again.
   */
  arrivalStamps?: Record<string, string>;
  /**
   * Books the rule would move or review that wait for an answer in the manga move's review (an
   * open review item of "Move manga to the manga library"): "Keep it here" there lets the rule
   * take them. An answer to any of them looks again. At most 100 kept (`counts.forManga` counts
   * them all).
   */
  mangaWaits?: { lib: string; uuid: string; title: string }[];
  /** The read: books whose language is known now, and the books to read in all. */
  read: { done: number; total: number; failed: number; startedAt: number | null };
  /** The selection's bar: books decided, of every book of the sources. */
  select: { done: number; total: number };
  /** The selection's outcomes (books open in this run). */
  counts: {
    books: number;
    move: number;
    review: Record<string, number>;
    other: Record<string, number>;
    held: Record<string, number>;
    withData: number;
    alreadyMoved: number;
    /** New books left to a new-arrivals run that hasn't finished with them (it moves its own). */
    forArrivals?: number;
    /** Books waiting for an answer in the manga move's review (`mangaWaits`). */
    forManga?: number;
  };
  write: {
    batches: string[];
    waiting: string | null;
    startedAt: number | null;
    movedAtStart: number | null;
  };
  /** Why nothing goes on now (the card says it), e.g. a Calibre batch is written. */
  waiting: string | null;
  error: string | null;
  times?: Record<string, { n: number; maxMs: number; totalMs: number }>;
}

export function emptyLangMoveProgress(run = 1): LangMoveProgress {
  return {
    run,
    phase: 'read',
    startedAt: null,
    phaseStartedAt: null,
    finishedAt: null,
    snapshots: {},
    read: { done: 0, total: 0, failed: 0, startedAt: null },
    select: { done: 0, total: 0 },
    counts: {
      books: 0,
      move: 0,
      review: {},
      other: {},
      held: {},
      withData: 0,
      alreadyMoved: 0,
      forArrivals: 0,
      forManga: 0,
    },
    write: { batches: [], waiting: null, startedAt: null, movedAtStart: null },
    waiting: null,
    error: null,
  };
}

export const LANG_MOVE_PREFIX = 'lang-move:';
export const langMoveAnalysisId = (run: number) => `${LANG_MOVE_PREFIX}${run}`;
export const langMoveArrivalsAnalysisId = (run: number) => `${LANG_MOVE_PREFIX}arrivals:${run}`;
export const isLangMoveAnalysis = (id: string | null | undefined) =>
  !!id && id.startsWith(LANG_MOVE_PREFIX);

export interface LangMoveState {
  mode: MoveMode;
  progress: LangMoveProgress;
  pausedReason: string | null;
  pausedDetail: string | null;
}

export function getLangMoveState(db: Database.Database): LangMoveState {
  const r = db.prepare('SELECT * FROM calibre_lang_move_state WHERE id = 1').get() as {
    mode: MoveMode;
    progress_json: string;
    paused_reason: string | null;
    paused_detail: string | null;
  };
  const stored = JSON.parse(r.progress_json) as Partial<LangMoveProgress>;
  const base = emptyLangMoveProgress();
  return {
    mode: r.mode,
    progress: stored.phase
      ? {
          ...base,
          ...stored,
          read: { ...base.read, ...(stored.read ?? {}) },
          select: { ...base.select, ...(stored.select ?? {}) },
          counts: { ...base.counts, ...(stored.counts ?? {}) },
          write: { ...base.write, ...(stored.write ?? {}) },
        }
      : base,
    pausedReason: r.paused_reason,
    pausedDetail: r.paused_detail,
  };
}

export function saveLangMoveProgress(db: Database.Database, p: LangMoveProgress): void {
  db.prepare(
    'UPDATE calibre_lang_move_state SET progress_json = ?, updated_at = ? WHERE id = 1',
  ).run(JSON.stringify(p), Date.now());
}

export function setLangMoveMode(db: Database.Database, mode: MoveMode): void {
  db.prepare('UPDATE calibre_lang_move_state SET mode = ?, updated_at = ? WHERE id = 1').run(
    mode,
    Date.now(),
  );
}

export function pauseLangMove(db: Database.Database, reason: string, detail: string): void {
  db.prepare(
    'UPDATE calibre_lang_move_state SET paused_reason = ?, paused_detail = ?, updated_at = ? WHERE id = 1',
  ).run(reason, detail.slice(0, 2000), Date.now());
  onLangMovePaused?.(reason, detail);
}

export function resumeLangMove(db: Database.Database): void {
  db.prepare(
    'UPDATE calibre_lang_move_state SET paused_reason = NULL, paused_detail = NULL, updated_at = ? WHERE id = 1',
  ).run(Date.now());
}

/** Set by the server: a pause pokes the notifications (one alert per pause). */
export let onLangMovePaused: ((reason: string, detail: string) => void) | null = null;
export function setOnLangMovePaused(fn: ((reason: string, detail: string) => void) | null): void {
  onLangMovePaused = fn;
}

/** A move batch's rule (cleanup.db 73: batches.move_kind; a batch from before is the manga move's). */
export function moveKindOf(db: Database.Database, batchId: string): MoveKind {
  const r = db.prepare('SELECT move_kind FROM batches WHERE id = ?').get(batchId) as
    | { move_kind: MoveKind | null }
    | undefined;
  return r?.move_kind ?? 'manga';
}

/** Pauses the rule a move batch belongs to. */
export function pauseMoveOf(
  db: Database.Database,
  kind: MoveKind,
  reason: string,
  detail: string,
): void {
  if (kind === 'language') pauseLangMove(db, reason, detail);
  else pauseMove(db, reason, detail);
}
