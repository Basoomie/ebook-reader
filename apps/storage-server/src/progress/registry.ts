/**
 * The progress registry (run-stall-alert.md): every source of long-running progress registers
 * here, the watcher lists them each round, and `trackMoves` remembers when each entry last
 * moved. Pure apart from the sources' own reads; nothing here writes a database.
 */
import type { Need, ProgressEntry, ProgressEnv, ProgressSource, ProgressWait } from './types';

const SOURCES: ProgressSource[] = [];

/** Adds a source (a known id is replaced, so a test can swap one). */
export function registerProgressSource(source: ProgressSource): void {
  const at = SOURCES.findIndex((s) => s.id === source.id);
  if (at >= 0) SOURCES[at] = source;
  else SOURCES.push(source);
}

export function progressSources(): ProgressSource[] {
  return SOURCES.slice();
}

/** Every source's entries; a source that fails is logged and left out of this round. */
export function listProgress(
  env: ProgressEnv,
  logError: (message: string, err?: unknown) => void = () => {},
  sources: ProgressSource[] = SOURCES,
): ProgressEntry[] {
  const out: ProgressEntry[] = [];
  for (const s of sources) {
    try {
      out.push(...s.list(env));
    } catch (err) {
      logError(`Progress: reading ${s.id} failed:`, err);
    }
  }
  return resolveNeeds(out, env);
}

/**
 * A step that waits on something with its own entry waits (that entry is the one that alerts
 * if it stops: many steps stuck behind one cause make one alert). A step whose need is free
 * and still doesn't move has stalled itself.
 */
export function resolveNeeds(entries: ProgressEntry[], env: ProgressEnv): ProgressEntry[] {
  const open = (prefix: string) => entries.filter((e) => e.key.startsWith(prefix));
  const helpers = safe(() => env.helpers?.() ?? null);
  const diskBusy = safe(() => env.diskBusy?.() ?? null);
  const waitFor = (need: Need): ProgressWait | null => {
    if (need === 'fetch') {
      if (helpers?.fetchOnline === false)
        return { reason: 'helper', text: 'the fetch helper is offline' };
      const sites = open('fetch:');
      if (!sites.length) return null;
      const left = sites.reduce((n, e) => n + Math.max(0, (e.total ?? 0) - (e.done ?? 0)), 0);
      return { reason: 'fetch', text: `${left.toLocaleString('en-US')} online lookups queued` };
    }
    if (need === 'batch') {
      const b = open('batch:');
      return b.length ? { reason: 'batch', text: `${b[0].title} is being written` } : null;
    }
    if (need === 'apply')
      return helpers?.applyOnline === false
        ? { reason: 'helper', text: 'the apply helper is offline' }
        : null;
    return diskBusy ? { reason: 'disk', text: diskBusy } : null;
  };
  return entries.map((e) => {
    if (e.wait || !e.needs?.length) return e;
    for (const n of e.needs) {
      const w = waitFor(n);
      if (w) return { ...e, wait: w };
    }
    return e;
  });
}

function safe<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

// ---- when each entry last moved ----

export interface MoveMark {
  /** The entry's fingerprint: step, part, count, bytes, marks and wait reason. */
  fp: string;
  movedAt: number;
}

export interface MoveMarks {
  /** The last round (a long gap since: the server was down; the gap isn't the jobs'). */
  at: number | null;
  items: Record<string, MoveMark>;
}

export function fingerprint(e: ProgressEntry): string {
  return JSON.stringify([
    e.step,
    e.part,
    e.done,
    e.total,
    e.bytes ?? null,
    e.marks ?? [],
    e.wait?.reason ?? null,
    e.wait?.reason === 'recorded' ? e.wait.text : null,
  ]);
}

export interface Tracked {
  entry: ProgressEntry;
  movedAt: number;
}

/**
 * One round: an entry whose fingerprint changed (or is new) moved now; one gone is forgotten.
 * A gap since the last round longer than `gapMs` (the server down or its timer held) is added to
 * every entry's time: nothing could move then, and it must not count as a stall.
 */
export function trackMoves(
  prev: MoveMarks | undefined,
  entries: ProgressEntry[],
  now: number,
  gapMs: number,
): { marks: MoveMarks; tracked: Tracked[] } {
  const gap = prev?.at != null && now - prev.at > gapMs ? now - prev.at : 0;
  const items: Record<string, MoveMark> = {};
  const tracked: Tracked[] = [];
  for (const e of entries) {
    const fp = fingerprint(e);
    const old = prev?.items[e.key];
    const movedAt = old && old.fp === fp ? Math.min(now, old.movedAt + gap) : now;
    items[e.key] = { fp, movedAt };
    tracked.push({ entry: e, movedAt });
  }
  return { marks: { at: now, items }, tracked };
}

/** The entries that have not moved for `waitMs` and record no wait. */
export function stalled(tracked: Tracked[], now: number, waitMs: number): Tracked[] {
  return tracked.filter((t) => !t.entry.wait && now - t.movedAt >= waitMs);
}
