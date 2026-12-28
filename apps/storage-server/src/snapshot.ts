/**
 * Nightly consistent snapshot of the SQLite database (design doc 4.6).
 *
 * Uses SQLite's online backup API, so it is consistent while the server keeps
 * writing. The snapshots folder lives in appdata next to the database, so the
 * existing restic -> B2 backup picks the snapshots up. Restoring is copying a
 * snapshot over ttsu.db while the server is stopped.
 *
 * Snapshot failures are logged and never affect the server.
 */
import type Database from 'better-sqlite3';
import { fork } from 'child_process';
import { unlinkSync } from 'fs';
import fs from 'fs/promises';
import path from 'path';
import type { SnapshotTime } from './config';
import { ownCode } from './own-code';
import type { SnapshotCheckReply } from './snapshot-check-worker';

const CHECK_WORKER = ownCode(__filename, 'snapshot-check-worker');

export const SNAPSHOT_DIRNAME = 'snapshots';
/** ttsu-YYYYMMDD-HHMMSSZ.db, timestamp in UTC. Pruning only ever touches names like this. */
export const SNAPSHOT_PATTERN = /^ttsu-(\d{8})-(\d{6})Z\.db$/;
/**
 * WP20a: cleanup.db gets its own nightly snapshots in the same folder,
 * cleanup-YYYYMMDD-HHMMSSZ.db, pruned separately (same keep count).
 */
export type SnapshotPrefix = 'ttsu' | 'cleanup' | 'summaries' | 'reviews';

function patternFor(prefix: SnapshotPrefix): RegExp {
  if (prefix === 'ttsu') return SNAPSHOT_PATTERN;
  // Book summaries session 3: summaries.db (the summaries and the user's edits) the same way.
  if (prefix === 'summaries') return /^summaries-(\d{8})-(\d{6})Z\.db$/;
  // Book reviews (2026-12-02): reviews.db the same way.
  if (prefix === 'reviews') return /^reviews-(\d{8})-(\d{6})Z\.db$/;
  return /^cleanup-(\d{8})-(\d{6})Z\.db$/;
}
/** A nightly copy may carry a name this much before its set time (a timer can fire a moment early). */
const EARLY_MS = 60 * 1000;

export function snapshotDir(dbDir: string): string {
  return path.join(dbDir, SNAPSHOT_DIRNAME);
}

export function snapshotFilename(date: Date, prefix: SnapshotPrefix = 'ttsu'): string {
  const iso = date.toISOString(); // 2026-11-08T03:00:00.000Z
  const day = iso.slice(0, 10).replace(/-/g, '');
  const time = iso.slice(11, 19).replace(/:/g, '');
  return `${prefix}-${day}-${time}Z.db`;
}

function parseSnapshotDate(name: string, prefix: SnapshotPrefix): Date | null {
  const m = patternFor(prefix).exec(name);
  if (!m) return null;
  const [d, t] = [m[1], m[2]];
  const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Snapshot files in `dir`, newest first. Ignores anything not named like a snapshot.
 * A folder that doesn't exist yet holds none: Windows answers ENOENT for a path that runs
 * through a file, Linux ENOTDIR, so both read as "no folder yet".
 */
export async function listSnapshots(
  dir: string,
  prefix: SnapshotPrefix = 'ttsu',
): Promise<{ name: string; date: Date }[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err: any) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
  return names
    .map((name) => ({ name, date: parseSnapshotDate(name, prefix) }))
    .filter((s): s is { name: string; date: Date } => s.date !== null)
    .sort((a, b) => b.date.getTime() - a.date.getTime());
}

/** Deletes all but the newest `keep` snapshots. Returns the deleted names. */
export async function pruneSnapshots(
  dir: string,
  keep: number,
  prefix: SnapshotPrefix = 'ttsu',
): Promise<string[]> {
  const snapshots = await listSnapshots(dir, prefix);
  const old = snapshots.slice(Math.max(1, keep));
  for (const s of old) await fs.unlink(path.join(dir, s.name));
  return old.map((s) => s.name);
}

/**
 * Makes the finished copy a plain single-file database and checks it with quick_check, in a
 * process of its own: reading a whole copy through never holds the server (2026-12-24), and a stop
 * ends it at once. As a thread (until 2026-12-28) it could not be interrupted: the server's exit
 * waited for the whole check, past Docker's 10 seconds, and could end in an abort.
 */
function checkCopy(file: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = fork(CHECK_WORKER.file, [file], {
      execArgv: CHECK_WORKER.execArgv,
      signal,
      killSignal: 'SIGKILL',
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    worker.once('message', (reply: SnapshotCheckReply) =>
      finish(() => (reply.ok ? resolve() : reject(new Error(reply.message)))),
    );
    worker.once('error', (err) => finish(() => reject(err)));
    worker.once('exit', (code, killedBy) =>
      finish(() =>
        reject(new Error(`the snapshot's check stopped (${killedBy ?? `exit code ${code}`})`)),
      ),
    );
  });
}

const TMP_SUFFIXES = ['', '-wal', '-shm', '-journal'];

/**
 * Writes a verified copy of `db` to `finalPath`: written to a .tmp file,
 * checked with quick_check, then renamed into place. Aborting `signal` (the server stops)
 * removes the .tmp at once, before the process ends: better-sqlite3 removes an unfinished copy
 * itself, but not one that is written in full and still being checked.
 */
export async function writeVerifiedCopy(
  db: Database.Database,
  finalPath: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  await fs.mkdir(path.dirname(finalPath), { recursive: true });
  const tmpPath = `${finalPath}.tmp`;
  const removeNow = () => {
    for (const suffix of TMP_SUFFIXES) {
      try {
        unlinkSync(`${tmpPath}${suffix}`);
      } catch {
        // Not there, or still open on Windows: removed below if the process lives on.
      }
    }
  };
  signal?.addEventListener('abort', removeNow, { once: true });
  try {
    signal?.throwIfAborted();
    await db.backup(tmpPath);
    signal?.throwIfAborted();
    await checkCopy(tmpPath, signal);
    signal?.throwIfAborted();
    await fs.rename(tmpPath, finalPath);
  } catch (err) {
    for (const suffix of TMP_SUFFIXES) {
      await fs.unlink(`${tmpPath}${suffix}`).catch(() => {});
    }
    throw err;
  } finally {
    signal?.removeEventListener('abort', removeNow);
  }
}

/** An unfinished copy an earlier run of the server left behind. */
export interface SnapshotLeftover {
  name: string;
  bytes: number;
}

/** The unfinished copies (`<snapshot name>.tmp`) in `dir`, by name. Only looks, never deletes. */
export async function listLeftovers(
  dir: string,
  prefix: SnapshotPrefix = 'ttsu',
): Promise<SnapshotLeftover[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err: any) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
  const found: SnapshotLeftover[] = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.tmp') || !parseSnapshotDate(name.slice(0, -4), prefix)) continue;
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    if (stat) found.push({ name, bytes: stat.size });
  }
  return found;
}

/** Writes a verified snapshot of `db` into `dir` and prunes old ones. */
export async function takeSnapshot(
  db: Database.Database,
  dir: string,
  keep: number,
  now = new Date(),
  prefix: SnapshotPrefix = 'ttsu',
  signal?: AbortSignal,
): Promise<string> {
  const finalPath = path.join(dir, snapshotFilename(now, prefix));
  await writeVerifiedCopy(db, finalPath, signal);
  await pruneSnapshots(dir, keep, prefix);
  return finalPath;
}

/** The next local time at `time` strictly after `now`. */
export function nextRunAt(time: SnapshotTime, now: Date): Date {
  const next = new Date(now);
  next.setHours(time.hour, time.minute, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
    next.setHours(time.hour, time.minute, 0, 0);
  }
  return next;
}

/** The latest local time at `time` that is not after `now`. */
export function lastRunAt(time: SnapshotTime, now: Date): Date {
  const last = new Date(now);
  last.setHours(time.hour, time.minute, 0, 0);
  if (last.getTime() > now.getTime()) {
    last.setDate(last.getDate() - 1);
    last.setHours(time.hour, time.minute, 0, 0);
  }
  return last;
}

/**
 * True when no snapshot was finished for the last set time: that run was missed or cut off.
 * Not "none in 24 hours" (until 2026-12-28): the NAS's appdata backup stops the server minutes
 * after the set time, and a catch-up copy from the evening before then hid the cut-off run.
 */
export async function isSnapshotDue(
  dir: string,
  time: SnapshotTime,
  now = new Date(),
  prefix: SnapshotPrefix = 'ttsu',
): Promise<boolean> {
  const [newest] = await listSnapshots(dir, prefix);
  return !newest || newest.date.getTime() < lastRunAt(time, now).getTime() - EARLY_MS;
}

export interface SnapshotScheduler {
  stop(): void;
  /** Resolves when the startup catch-up check (and snapshot, if due) has finished. */
  ready: Promise<void>;
}

export interface SchedulerOptions {
  db: Database.Database;
  dir: string;
  time: SnapshotTime;
  keep: number;
  /** Which database this is (file name prefix); default ttsu. */
  prefix?: SnapshotPrefix;
  log?: (message: string) => void;
  logError?: (message: string, err: unknown) => void;
  /** Told after every snapshot (notifications N1); its own errors are ignored. */
  onResult?: (ok: boolean, error?: unknown) => void;
  /** Told at start-up which unfinished copies lie in the folder (none: an empty list). */
  onLeftovers?: (files: SnapshotLeftover[]) => void;
}

export function scheduleSnapshots({
  db,
  dir,
  time,
  keep,
  prefix = 'ttsu',
  log = console.log,
  logError = console.error,
  onResult,
  onLeftovers,
}: SchedulerOptions): SnapshotScheduler {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const stopping = new AbortController();

  const tell = (ok: boolean, error?: unknown) => {
    try {
      onResult?.(ok, error);
    } catch {
      // Never affects the snapshots.
    }
  };

  const run = async (reason: string) => {
    try {
      const file = await takeSnapshot(db, dir, keep, new Date(), prefix, stopping.signal);
      log(`Snapshot (${reason}): ${file}`);
      tell(true);
    } catch (err) {
      if (stopped) {
        // Not a failure: the next start takes the copy this stop cut off.
        log(`Snapshot (${reason}) of ${prefix}.db cut off: the server is stopping`);
        return;
      }
      logError(`Snapshot (${reason}) failed:`, err);
      tell(false, err);
    }
  };

  const scheduleNext = () => {
    if (stopped) return;
    const delay = nextRunAt(time, new Date()).getTime() - Date.now();
    timer = setTimeout(async () => {
      await run('nightly');
      scheduleNext();
    }, delay);
    timer.unref();
  };

  const reportLeftovers = async () => {
    try {
      const files = await listLeftovers(dir, prefix);
      for (const f of files) {
        log(`Snapshot folder: ${f.name} is an unfinished copy (${f.bytes} bytes), left as it is`);
      }
      onLeftovers?.(files);
    } catch (err) {
      logError('Snapshot folder: could not look for unfinished copies:', err);
    }
  };

  const ready = (async () => {
    // Before this run writes a .tmp of its own.
    await reportLeftovers();
    let due: boolean;
    try {
      due = await isSnapshotDue(dir, time, new Date(), prefix);
    } catch (err) {
      // The folder can't be listed (EACCES, EIO, or ENOTDIR on Linux when the
      // path runs through a file). Not knowing is treated as due: the attempt
      // either works or fails and reports through onResult, so a broken
      // snapshot folder is never skipped silently.
      logError('Snapshot catch-up check failed; trying a snapshot anyway:', err);
      due = true;
    }
    if (due && !stopped) await run('catch-up');
  })();

  scheduleNext();

  return {
    ready,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      stopping.abort();
    },
  };
}
