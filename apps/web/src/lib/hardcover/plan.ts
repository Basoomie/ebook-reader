/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * Hardcover shelf sync (2026-12-08, design goodreads-hardcover.md part C): what the user's
 * Hardcover shelves change in the reader. Pure: no DOM, no IndexedDB. Bookmeter's rules
 * (`lib/bookmeter/plan.ts`) with Hardcover's shelves and its dated reads.
 *
 * Records (server: `apps/storage-server/src/sync/kinds.ts`):
 * - `hardcover-entry`   id <Hardcover book id>, written by the server: one book on a shelf,
 *                       its reads, the reader books it matched (`books`) and the copy a status
 *                       goes on (`target`).
 * - `hardcover-applied` id <bookId>, written by a device: the change it applied (or the user
 *                       skipped), so it happens once on any device.
 *
 * Rules (forward only; the user's own action always wins):
 * - Read → Completed, one finished read-through per dated read: a book with no read-throughs
 *   gets them all (#1 the first), oldest first; a book with some gets only reads finished after
 *   every read-through it has (more than `SAME_READ_DAYS` apart: a day's difference is the same
 *   read in another time zone). The first finishes an open read-through. Read with no dates
 *   completes a book that isn't Completed, with no date. Not when the user set its status by
 *   hand on or after the newest read's day, nor without a date when they set one at all;
 *   a Completed book's status (set by hand or by an earlier Hardcover change) holds back no
 *   read: adding one keeps it Completed (2026-12-08: rereads added to Hardcover afterwards).
 * - Currently Reading → Reading: only an Unread book with no status of the user's own.
 * - Did Not Finish → Dropped: only a book with no status of the user's own (none, or set
 *   automatically) that isn't Completed.
 * - Want to Read and Paused change nothing (hardcover:wish, hardcover:paused). Leaving a shelf
 *   changes nothing.
 * - A change already applied or skipped for the same book, shelf and dates is not planned
 *   again; a later read (a new date) is.
 */

import type { LocalRecord } from '$lib/sync/sync-db';
import {
  BOOK_STATUS_KIND,
  READ_THROUGH_KIND,
  readThroughRecordId,
  type BookState,
  type BookStateWrite,
  type ReadThrough
} from '$lib/sync/book-state';

export const HARDCOVER_ENTRY_KIND = 'hardcover-entry';
export const HARDCOVER_APPLIED_KIND = 'hardcover-applied';

export type HardcoverList = 'read' | 'reading' | 'wish' | 'paused' | 'dnf';
const LISTS: HardcoverList[] = ['read', 'reading', 'wish', 'paused', 'dnf'];

/** Two finishes this many days apart or fewer are the same read. */
export const SAME_READ_DAYS = 2;

export interface HardcoverRead {
  started: string | null;
  finished: string | null;
}

export interface HardcoverEntry {
  /** The Hardcover book id. */
  id: string;
  list: HardcoverList;
  /** read: the newest finish; reading: the newest start; wish: the day it was added. */
  date: string | null;
  reads: HardcoverRead[];
  title: string;
  authors: string[];
  cover: string | null;
  url: string | null;
  /** Higher = added to Hardcover later. */
  rank: number;
  /** Every reader book the entry matched (copies). */
  books: string[];
  /** The copy a status goes on. */
  target: string | null;
  statuses: boolean;
  wish: boolean;
}

export type AppliedList = 'read' | 'reading' | 'dnf';

export interface AppliedRecord {
  bookId: string;
  hcBook: string;
  list: AppliedList;
  /** The finishes applied (read), oldest first. */
  dates: string[];
  outcome: 'applied' | 'skipped' | 'held';
  at: number;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown): string | null => {
  const s = str(v);
  return s && DATE_RE.test(s) ? s : null;
};

export function entryFrom(r: LocalRecord): HardcoverEntry | null {
  if (r.kind !== HARDCOVER_ENTRY_KIND || r.deletedAt !== null) return null;
  const d = r.data ?? {};
  const list = LISTS.find((l) => l === d.list);
  if (!list || !/^\d{1,12}$/.test(r.id)) return null;
  const reads = Array.isArray(d.reads)
    ? d.reads
        .map((x) => {
          const o = (x ?? {}) as Record<string, unknown>;
          return { started: day(o.started), finished: day(o.finished) };
        })
        .filter((x) => x.started || x.finished)
    : [];
  return {
    id: r.id,
    list,
    date: day(d.date),
    reads,
    title: str(d.title) ?? '',
    authors: Array.isArray(d.authors)
      ? d.authors.filter((a): a is string => typeof a === 'string')
      : [],
    cover: str(d.cover),
    url: str(d.url),
    rank: typeof d.rank === 'number' ? d.rank : 0,
    books: Array.isArray(d.books) ? d.books.filter((b): b is string => typeof b === 'string') : [],
    target: str(d.target),
    statuses: d.statuses !== false,
    wish: d.wish !== false
  };
}

export function appliedFrom(r: LocalRecord): AppliedRecord | null {
  if (r.kind !== HARDCOVER_APPLIED_KIND || r.deletedAt !== null) return null;
  const d = r.data ?? {};
  const list = d.list === 'read' || d.list === 'reading' || d.list === 'dnf' ? d.list : null;
  const outcome =
    d.outcome === 'applied' || d.outcome === 'skipped' || d.outcome === 'held' ? d.outcome : null;
  const hcBook = str(d.hcBook);
  if (!list || !outcome || !hcBook) return null;
  return {
    bookId: r.id,
    hcBook,
    list,
    dates: Array.isArray(d.dates) ? d.dates.map(day).filter((x): x is string => !!x) : [],
    outcome,
    at: typeof d.at === 'number' ? d.at : 0
  };
}

/** The shelves each reader book is on (every copy counts; hardcover: searches). */
export function listsByBook(entries: readonly HardcoverEntry[]): Map<string, Set<HardcoverList>> {
  const out = new Map<string, Set<HardcoverList>>();
  for (const e of entries) {
    for (const b of e.books) {
      let s = out.get(b);
      if (!s) out.set(b, (s = new Set()));
      s.add(e.list);
    }
  }
  return out;
}

/** The entries of one reader book (the book page). */
export function entriesOfBook(
  entries: readonly HardcoverEntry[],
  bookId: string
): HardcoverEntry[] {
  return entries.filter((e) => e.books.includes(bookId));
}

const dayNumber = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const near = (a: string, b: string) => Math.abs(dayNumber(a) - dayNumber(b)) <= SAME_READ_DAYS;

/**
 * The reads to add to the book: finished reads newer than (and not the same as) every finish
 * it has, oldest first; one undated read when Hardcover dates none and the book isn't Completed;
 * none otherwise.
 */
export function readsToAdd(state: BookState, reads: readonly HardcoverRead[]): HardcoverRead[] {
  const finished = new Map<string, HardcoverRead>();
  for (const r of reads) {
    if (!r.finished) continue;
    const prev = finished.get(r.finished);
    // One read per finish day; the one with a start day kept.
    if (!prev || (!prev.started && r.started)) finished.set(r.finished, r);
  }
  const dated = [...finished.values()].sort((a, b) => a.finished!.localeCompare(b.finished!));
  if (dated.length === 0) {
    return state.status === 'completed' ? [] : [{ started: null, finished: null }];
  }
  const done = state.readThroughs.filter((rt) => rt.finished);
  const doneDays = done.map((rt) => rt.finishedOn).filter((d): d is string => !!d);
  const newest = doneDays.reduce<string | null>((m, d) => (!m || d > m ? d : m), null);
  let add = dated.filter(
    (r) => (newest === null || r.finished! > newest) && !doneDays.some((d) => near(d, r.finished!))
  );
  // A finish with no day already there and none dated: it is Hardcover's first read.
  if (doneDays.length === 0 && done.length > 0) add = add.slice(1);
  return add;
}

function readThrough(bookId: string, rt: Omit<ReadThrough, 'id'>): BookStateWrite {
  return {
    kind: READ_THROUGH_KIND,
    id: readThroughRecordId(bookId, rt.number),
    bookId,
    data: {
      number: rt.number,
      origin: rt.origin,
      startedOn: rt.startedOn,
      finished: rt.finished,
      finishedOn: rt.finished ? rt.finishedOn : null,
      manual: rt.manual,
      charCount: rt.charCount
    }
  };
}

/**
 * The writes that complete a book with these reads (from readsToAdd): status Completed (by
 * the user's word, as Bookmeter's), then the first read finishes the open read-through (or is
 * #1), each later one a new finished read-through started on its own start day (never before
 * the read before it finished). Non-manual: no time and no characters.
 */
export function planImportedReads(
  state: BookState,
  adds: readonly HardcoverRead[]
): BookStateWrite[] {
  if (adds.length === 0) return [];
  const writes: BookStateWrite[] = [];
  if (state.status !== 'completed' || state.statusAuto) {
    writes.push({
      kind: BOOK_STATUS_KIND,
      id: state.bookId,
      bookId: state.bookId,
      data: { status: 'completed', auto: false }
    });
  }
  const current = state.readThroughs[state.readThroughs.length - 1] ?? null;
  let open = current && !current.finished ? current : null;
  let number = current?.number ?? 0;
  let after = current?.finishedOn ?? current?.startedOn ?? null;
  for (const r of adds) {
    if (open) {
      writes.push(
        readThrough(state.bookId, {
          ...open,
          finished: true,
          finishedOn: r.finished,
          manual: false,
          charCount: null
        })
      );
      open = null;
    } else {
      number = Math.max(1, number + 1);
      let startedOn: string | null = null;
      if (number > 1) {
        startedOn = r.started ?? r.finished ?? after;
        if (startedOn && after && startedOn < after) startedOn = after;
        if (startedOn && r.finished && startedOn > r.finished) startedOn = r.finished;
      }
      writes.push(
        readThrough(state.bookId, {
          number,
          origin: 'completion',
          startedOn,
          finished: true,
          finishedOn: r.finished,
          manual: false,
          charCount: null
        })
      );
    }
    after = r.finished ?? after;
  }
  return writes;
}

/** What a book's status record says about who set it and when (from its LocalRecord). */
export interface StatusInfo {
  updatedAt: number | null;
  /** Set automatically (the first page turn, or an imported Reading). */
  auto: boolean;
}

export type ChangeKind = 'complete' | 'reading' | 'dropped';

export interface PlannedChange {
  bookId: string;
  kind: ChangeKind;
  /** complete: the reads to add (oldest first; one undated read = completed with no date). */
  reads: HardcoverRead[];
  entry: HardcoverEntry;
  from: BookState['status'];
  /** Left unticked in Review once: shown again there, never applied without asking. */
  held: boolean;
}

export interface PlanInput {
  entries: readonly HardcoverEntry[];
  states: ReadonlyMap<string, BookState>;
  statusInfo: ReadonlyMap<string, StatusInfo>;
  applied: ReadonlyMap<string, AppliedRecord>;
  dayOf(ms: number): string;
}

const LIST_ORDER: Record<HardcoverList, number> = {
  read: 0,
  reading: 1,
  dnf: 2,
  paused: 3,
  wish: 4
};

export const datesOf = (reads: readonly HardcoverRead[]): string[] =>
  reads.map((r) => r.finished).filter((d): d is string => !!d);

const sameDates = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((d, i) => d === b[i]);

const emptyState = (bookId: string): BookState => ({
  bookId,
  status: 'unread',
  statusAuto: false,
  favorite: false,
  blur: 'inherit',
  readThroughs: []
});

/** The changes to make, one per book, newest first. */
export function planChanges(input: PlanInput): PlannedChange[] {
  // One entry per target book: Read beats Currently Reading beats Did Not Finish.
  const best = new Map<string, HardcoverEntry>();
  for (const e of input.entries) {
    if (!e.statuses || !e.target) continue;
    if (e.list !== 'read' && e.list !== 'reading' && e.list !== 'dnf') continue;
    const prev = best.get(e.target);
    if (
      !prev ||
      LIST_ORDER[e.list] < LIST_ORDER[prev.list] ||
      (e.list === prev.list && (e.date ?? '') > (prev.date ?? ''))
    )
      best.set(e.target, e);
  }
  const out: PlannedChange[] = [];
  for (const [bookId, e] of best) {
    const state = input.states.get(bookId) ?? emptyState(bookId);
    const status = state.status;
    const info = input.statusInfo.get(bookId) ?? { updatedAt: null, auto: false };
    const own = info.updatedAt !== null && !info.auto;
    const done = input.applied.get(bookId);
    const seen = (dates: string[]) =>
      !!done && done.hcBook === e.id && done.list === e.list && sameDates(done.dates, dates);
    if (e.list === 'read') {
      const reads = readsToAdd(state, e.reads);
      if (reads.length === 0) continue;
      const dates = datesOf(reads);
      const held = seen(dates);
      if (held && done!.outcome !== 'held') continue;
      // A Completed book stays Completed: its own status doesn't hold back an older read.
      if (own && status !== 'completed') {
        const newest = dates[dates.length - 1];
        if (!newest) continue;
        if (input.dayOf(info.updatedAt as number) >= newest) continue;
      }
      out.push({ bookId, kind: 'complete', reads, entry: e, from: status, held });
    } else {
      const held = seen([]);
      if (held && done!.outcome !== 'held') continue;
      if (own) continue;
      if (e.list === 'reading') {
        if (status !== 'unread') continue;
        out.push({ bookId, kind: 'reading', reads: [], entry: e, from: status, held });
      } else {
        if (status === 'completed' || status === 'dropped') continue;
        out.push({ bookId, kind: 'dropped', reads: [], entry: e, from: status, held });
      }
    }
  }
  const newest = (c: PlannedChange) => datesOf(c.reads).at(-1) ?? c.entry.date ?? '';
  return out.sort(
    (a, b) =>
      newest(b).localeCompare(newest(a)) ||
      b.entry.rank - a.entry.rank ||
      a.bookId.localeCompare(b.bookId)
  );
}

/**
 * Whether these changes may be applied without asking: the changes were reviewed once, there are
 * at most askAbove, and none was left unticked in Review.
 */
export function mayApplyQuietly(
  changes: readonly PlannedChange[],
  reviewed: boolean,
  askAbove: number
): boolean {
  if (changes.length === 0) return false;
  if (changes.some((c) => c.held)) return false;
  if (changes.length > askAbove) return false;
  return reviewed;
}
