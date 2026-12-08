/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Hardcover shelf sync on the device (2026-12-08, design goodreads-hardcover.md part C): reads the
 * server's "hardcover-entry" records from the sync mirror (works offline), plans the status
 * changes (plan.ts) and applies them with the reader's own book-state rules, as Bookmeter sync
 * does. Every imported completion writes a "summary-skip" first (an imported completion never
 * makes a paid summary), is a non-manual read-through (a finished book; no time and no
 * characters) and is noted in a "hardcover-applied" record.
 *
 * Applied without asking only when the changes were reviewed once and there are at most
 * `askAbove` (both from the server); otherwise they wait for Review. Never throws into the page
 * that calls it: failures are logged.
 */

import { writable, type Readable } from 'svelte/store';
import type { SyncEngine } from '$lib/sync/sync-engine';
import type { LocalRecord } from '$lib/sync/sync-db';
import {
  BOOK_STATUS_KIND,
  bookStateFrom,
  planFirstPageTurn,
  planSetStatus,
  type BookStateWrite
} from '$lib/sync/book-state';
import { SUMMARY_SKIP_KIND } from '$lib/summaries/summary-cache';
import {
  HARDCOVER_APPLIED_KIND,
  HARDCOVER_ENTRY_KIND,
  appliedFrom,
  datesOf,
  entryFrom,
  mayApplyQuietly,
  planChanges,
  planImportedReads,
  readsToAdd,
  type AppliedRecord,
  type HardcoverEntry,
  type PlannedChange,
  type StatusInfo
} from './plan';

export interface HardcoverDeps {
  getEngine(): Promise<SyncEngine>;
  /** The server's status (reviewed once, askAbove); null offline or without a server. */
  serverState(): Promise<{ reviewed: boolean; askAbove: number } | null>;
  /** Tells the server the first changes were applied or skipped. */
  markReviewed(): Promise<void>;
  dayOf(ms: number): string;
  warn(message: string): void;
  now?(): number;
}

function message(error: unknown) {
  return (error as Error)?.message ?? String(error);
}

export interface HardcoverView {
  entries: HardcoverEntry[];
  /** Changes waiting (not applied quietly): shown on Home and in Settings › Library. */
  pending: PlannedChange[];
  applied: Map<string, AppliedRecord>;
}

const empty: HardcoverView = { entries: [], pending: [], applied: new Map() };
const view = writable<HardcoverView>(empty);
export const hardcoverView: Readable<HardcoverView> = view;

async function readAll(engine: SyncEngine) {
  const [entryRecords, appliedRecords, statusRecords] = await Promise.all([
    engine.getAll(HARDCOVER_ENTRY_KIND),
    engine.getAll(HARDCOVER_APPLIED_KIND),
    engine.getAll(BOOK_STATUS_KIND)
  ]);
  const entries = entryRecords.map(entryFrom).filter((e): e is HardcoverEntry => e !== null);
  const applied = new Map<string, AppliedRecord>();
  for (const r of appliedRecords) {
    const a = appliedFrom(r);
    if (a) applied.set(a.bookId, a);
  }
  const statusInfo = new Map<string, StatusInfo>();
  for (const r of statusRecords) {
    if (r.deletedAt !== null) continue;
    statusInfo.set(r.id, { updatedAt: r.updatedAt, auto: r.data?.auto === true });
  }
  return { entries, applied, statusInfo };
}

/** Reads the records and plans the changes. Never throws (empty on failure). */
export async function loadHardcover(deps: HardcoverDeps): Promise<HardcoverView> {
  try {
    const engine = await deps.getEngine();
    const { entries, applied, statusInfo } = await readAll(engine);
    const states = new Map<string, ReturnType<typeof bookStateFrom>>();
    for (const id of new Set(entries.map((e) => e.target).filter((t): t is string => !!t)))
      states.set(id, bookStateFrom(id, await engine.getForBook(id)));
    const pending = planChanges({ entries, states, statusInfo, applied, dayOf: deps.dayOf });
    const next = { entries, pending, applied };
    view.set(next);
    return next;
  } catch (error) {
    deps.warn(`Hardcover: ${message(error)}`);
    return empty;
  }
}

async function put(engine: SyncEngine, w: BookStateWrite): Promise<void> {
  const ok =
    'deleted' in w
      ? await engine.remove(w.kind, w.id)
      : await engine.put(w.kind, w.id, w.data, { bookId: w.bookId });
  if (!ok) throw new Error(`could not save ${w.kind}`);
}

/**
 * Applies changes (Review's Apply, or quietly). Each book is planned again from its current
 * state first, so a change another device made meanwhile isn't made twice. Returns the ids
 * that failed.
 */
export async function applyChanges(
  changes: readonly PlannedChange[],
  deps: HardcoverDeps
): Promise<string[]> {
  const failed: string[] = [];
  let engine: SyncEngine;
  try {
    engine = await deps.getEngine();
  } catch (error) {
    deps.warn(`Hardcover: ${message(error)}`);
    return changes.map((c) => c.bookId);
  }
  const now = (deps.now ?? Date.now)();
  for (const c of changes) {
    try {
      const state = bookStateFrom(c.bookId, await engine.getForBook(c.bookId));
      if (c.kind === 'complete') {
        const reads = readsToAdd(state, c.reads);
        if (reads.length) {
          // Never a paid summary for a book completed on Hardcover (sent first).
          await engine.put(SUMMARY_SKIP_KIND, c.bookId, {}, { bookId: c.bookId });
          for (const w of planImportedReads(state, reads)) await put(engine, w);
        }
      } else if (c.kind === 'reading') {
        for (const w of planFirstPageTurn(state)) await put(engine, w);
      } else if (state.status !== 'completed' && state.status !== 'dropped') {
        for (const w of planSetStatus(state, 'dropped')) await put(engine, w);
      }
      await engine.put(HARDCOVER_APPLIED_KIND, c.bookId, appliedData(c, 'applied', now), {
        bookId: c.bookId
      });
    } catch (error) {
      deps.warn(`Hardcover: ${c.entry.title}: ${message(error)}`);
      failed.push(c.bookId);
    }
  }
  await reviewed(deps);
  await loadHardcover(deps);
  return failed;
}

/** Skip these: never asked again for the same book, shelf and dates. */
export function skipChanges(changes: readonly PlannedChange[], deps: HardcoverDeps) {
  return note(changes, 'skipped', deps);
}

/** Left unticked in Review: still waiting there, never applied without asking. */
export function holdChanges(changes: readonly PlannedChange[], deps: HardcoverDeps) {
  return note(changes, 'held', deps);
}

async function note(
  changes: readonly PlannedChange[],
  outcome: 'skipped' | 'held',
  deps: HardcoverDeps
): Promise<void> {
  try {
    const engine = await deps.getEngine();
    const now = (deps.now ?? Date.now)();
    for (const c of changes) {
      if (outcome === 'held' && c.held) continue;
      await engine.put(HARDCOVER_APPLIED_KIND, c.bookId, appliedData(c, outcome, now), {
        bookId: c.bookId
      });
    }
    if (outcome === 'skipped') await reviewed(deps);
  } catch (error) {
    deps.warn(`Hardcover: ${message(error)}`);
  }
  await loadHardcover(deps);
}

function appliedData(c: PlannedChange, outcome: 'applied' | 'skipped' | 'held', at: number) {
  return {
    hcBook: c.entry.id,
    list: c.kind === 'complete' ? 'read' : c.kind === 'reading' ? 'reading' : 'dnf',
    dates: datesOf(c.reads),
    outcome,
    at
  };
}

async function reviewed(deps: HardcoverDeps) {
  try {
    await deps.markReviewed();
  } catch (error) {
    deps.warn(`Hardcover: ${message(error)}`);
  }
}

let running: Promise<void> | null = null;

/**
 * Plans and, when allowed, applies quietly (after the changes were reviewed once, at most
 * `askAbove`); otherwise they wait for Review. One run at a time.
 */
export function syncHardcover(deps: HardcoverDeps): Promise<void> {
  if (running) return running;
  running = (async () => {
    try {
      const v = await loadHardcover(deps);
      if (v.pending.length === 0) return;
      const server = await deps.serverState();
      if (!server) return;
      const fresh = v.pending.filter((c) => !c.held);
      if (mayApplyQuietly(fresh, server.reviewed, server.askAbove)) {
        await applyChanges(fresh, deps);
      }
    } catch (error) {
      deps.warn(`Hardcover: ${message(error)}`);
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Calls back after pulls of Hardcover records (this device's own writes reload by themselves). */
export function onHardcoverRecords(engine: SyncEngine, callback: () => void): () => void {
  const relevant = (r: LocalRecord) =>
    r.kind === HARDCOVER_ENTRY_KIND || r.kind === HARDCOVER_APPLIED_KIND;
  return engine.onRemoteChange((records) => {
    if (records.some(relevant)) callback();
  });
}
