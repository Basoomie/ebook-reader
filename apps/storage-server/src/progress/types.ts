/**
 * The shape every long-running job's progress takes for the stall alert (run-stall-alert.md).
 *
 * Each job already saves its progress (a stage's progress_json, a run's row, a queue's counts)
 * and draws its bar from it. A progress source reads those saved rows and gives one entry per
 * job that is under way, in this one shape. The watcher looks at every entry each round: an
 * entry whose step, part, count, bytes or wait has not changed for the set minutes, and that
 * records no wait, has stalled.
 */
import type Database from 'better-sqlite3';

/**
 * Why a job waits. Only a wait the job itself records (or one of the things it needs, below)
 * keeps it from counting as stalled; a waiting line with no reason is a stall.
 */
export type WaitReason =
  /** Another library's job, or another run, holds the one slot. */
  | 'library_busy'
  /** A stage the job needs is set to Off. */
  | 'stage_off'
  /** The job (or its stage) is paused: its own alert told the user. */
  | 'paused'
  /** An accuracy gate holds it. */
  | 'gate'
  /** The shared disk lock (Calibre first, then the audiobooks). */
  | 'disk_lock'
  /** A parity check runs or disk1 syncs slowly (paced deletes wait). */
  | 'disk'
  /** The monthly AI spending limit, or the AI settings (no key, no limit). */
  | 'ai_limit'
  /** AI questions are out at a provider's batch (it answers in its own time). */
  | 'ai'
  /** Online lookups are queued or a fetch site backs off (the fetch entries watch the queue). */
  | 'fetch'
  /** A Calibre batch is being written (the batch's entry watches it). */
  | 'batch'
  /** A helper container is offline or too old (its own alert, or the card, says which). */
  | 'helper'
  /** The reader's library index (its own alert: index_behind). */
  | 'index'
  /** The user: a spot check to mark, a Preview to switch On, a choice to make. */
  | 'user'
  /** Another stage's or pass's own work comes first. */
  | 'other_run'
  /** A source folder is missing, or the safety checks fail (shown on the card). */
  | 'setup'
  /** The job's own recorded wait text (e.g. the AI runner's waitText). */
  | 'recorded';

/** Things a step waits on that are themselves watched by their own entry (one alert per cause). */
export type Need =
  /** The cleanup's fetch queue (sites, the fetch helper). */
  | 'fetch'
  /** Calibre batches (one writer across the libraries). */
  | 'batch'
  /** The apply helper (ttsu-cleanup-apply). */
  | 'apply'
  /** disk1: no parity check, no slow sync (paced deletes). */
  | 'disk';

export interface ProgressWait {
  reason: WaitReason;
  text: string;
}

export interface ProgressEntry {
  /** Stable while the job runs: 'arrivals:<library>:<run id>', 'stage:<library>:3', … */
  key: string;
  /** What runs, in plain words: 'New arrivals run 34 (japanese-library)'. */
  title: string;
  /** Where its bar is (a path in the web app). */
  link: string;
  /** The step (the bar's phase, in the card's words where there are some). */
  step: string;
  /** The step's part (the compare's sub-step, a pass's part), if any. */
  part: string | null;
  /** The bar's count (null when the step has none). */
  done: number | null;
  total: number | null;
  /** Bytes, where the bar counts bytes. */
  bytes?: number | null;
  /** More values whose change counts as moving (cursors, the AI answers per state). */
  marks?: (string | number | null)[];
  /** A wait the job records (not a stall). */
  wait: ProgressWait | null;
  /** What it waits on that has its own entry (a wait while that is busy, see resolveNeeds). */
  needs?: Need[];
}

/** What the sources may look at besides their own rows (read only; all optional in tests). */
export interface ProgressEnv {
  cleanupDb: Database.Database | null;
  /** ttsu.db (library names). */
  mainDb: Database.Database | null;
  now: number;
  /** The cleanup's helpers (CleanupService.sidecar() / fetcher()). */
  helpers?: () => { applyOnline: boolean | null; fetchOnline: boolean | null };
  /** The shared disk lock's holder (CleanupService.diskLock.state()). */
  diskLock?: () => { owner: string; side: string; since: number } | null;
  /** The AI layer's room this month (null: no AI layer). */
  aiRoom?: () => { spentUsd: number; reservedUsd: number; limitUsd: number | null } | null;
  /** disk1 in a parity check or a slow sync (the watcher reads /proc once per round). */
  diskBusy?: () => string | null;
  /**
   * A stage's line on its card, kept in memory by its service (CleanupService's waiting2…5,
   * AudioCleanupService's waiting1…6): a wait with its reason, or the work going on. Undefined
   * when the service isn't there (tests, a server without it).
   */
  stageLine?: (
    kind: 'calibre' | 'audio',
    library: string,
    stage: number,
  ) => string | null | undefined;
}

export interface ProgressSource {
  id: string;
  /** cleanup.db tables whose progress this source reads (the coverage test). */
  tables?: string[];
  list(env: ProgressEnv): ProgressEntry[];
}
