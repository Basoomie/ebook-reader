/**
 * The launcher on the user's PC (apps/gpu-worker/src/launcher.ts, 1.13.0) keeps the worker
 * running and checks in apart from it. So the server can tell "the PC is off" from "the
 * PC is on and its worker stopped", and pass on Settings > Audiobooks' Restart, also to a
 * worker that no longer answers.
 */
import type Database from 'better-sqlite3';

export type LauncherState = 'running' | 'waiting' | 'stopped';

/**
 * Why the worker isn't there:
 *   never     no PC has checked in yet
 *   off       the PC is off or nobody is signed in (or, before 1.13.0, its worker stopped)
 *   starting  the launcher starts it (after a sign-in, an update, a crash or Restart)
 *   stopped   it kept crashing and the launcher gave up (`error`)
 *   silent    it runs but doesn't answer
 */
export type PcAway = 'never' | 'off' | 'starting' | 'stopped' | 'silent';

export interface PcPresence {
  /** The worker is there and takes jobs. */
  online: boolean;
  away: PcAway | null;
  /** The worker's last sign of life; while the PC is off, the launcher's too. */
  lastSeenAt: number | null;
  /** Why the worker last ended by itself (starting, stopped). */
  workerError: string | null;
  /** 'none': the PC's program is from before the launcher. Restart needs 'on'. */
  launcher: 'on' | 'off' | 'none';
}

interface LauncherRow {
  last_seen_at: number;
  state: LauncherState;
  error: string | null;
  worker_started_at: number | null;
  restart_asked_at: number | null;
}

const launcherRow = (db: Database.Database) =>
  db.prepare('SELECT * FROM worker_launcher WHERE id = 1').get() as LauncherRow | undefined;

export function pcPresence(db: Database.Database, now: number, offlineMs: number): PcPresence {
  const seen =
    (db.prepare('SELECT last_seen_at FROM worker_status WHERE id = 1').pluck().get() as
      | number
      | null
      | undefined) ?? null;
  const l = launcherRow(db);
  const recent = seen !== null && now - seen <= offlineMs;
  if (!l || now - l.last_seen_at > offlineMs) {
    const last = Math.max(seen ?? 0, l?.last_seen_at ?? 0) || null;
    return {
      online: recent,
      away: recent ? null : last === null ? 'never' : 'off',
      lastSeenAt: recent ? seen : last,
      workerError: null,
      launcher: l ? 'off' : 'none',
    };
  }
  const started = l.worker_started_at ?? now;
  let away: PcAway | null = null;
  if (l.restart_asked_at !== null || l.state === 'waiting') away = 'starting';
  else if (l.state === 'stopped') away = 'stopped';
  // Seen before this start: that was the one before it.
  else if (seen === null || seen < started)
    away = now - started <= offlineMs ? 'starting' : 'silent';
  else if (!recent) away = 'silent';
  return {
    online: away === null,
    away,
    lastSeenAt: seen,
    workerError: l.state === 'running' ? null : l.error,
    launcher: 'on',
  };
}

export const pendingRestart = (db: Database.Database) => launcherRow(db)?.restart_asked_at ?? null;

/** The launcher's check-in. `restart`: a Restart to carry out, until it is `handled`. */
export function launcherCheckIn(
  db: Database.Database,
  now: number,
  input: Record<string, unknown>,
): { restart: number | null } {
  const state: LauncherState =
    input.state === 'waiting' || input.state === 'stopped' ? input.state : 'running';
  const seconds = input.workerSeconds;
  // Its age, not its time: the PC's clock may differ.
  const startedAt =
    typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
      ? now - Math.round(seconds * 1000)
      : null;
  const error = typeof input.error === 'string' ? input.error.slice(0, 500) || null : null;
  db.prepare(
    `INSERT INTO worker_launcher (id, last_seen_at, state, error, worker_started_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET last_seen_at = excluded.last_seen_at, state = excluded.state,
       error = excluded.error, worker_started_at = excluded.worker_started_at`,
  ).run(now, state, error, startedAt);
  // Done, or asked of a launcher that is gone (a new one has just started a fresh worker).
  if (input.first === true) {
    db.prepare('UPDATE worker_launcher SET restart_asked_at = NULL').run();
  } else if (typeof input.handled === 'number') {
    db.prepare('UPDATE worker_launcher SET restart_asked_at = NULL WHERE restart_asked_at = ?').run(
      input.handled,
    );
  }
  return { restart: pendingRestart(db) };
}

/** Settings' Restart. The job it interrupts goes back to the queue without losing a try. */
export function askRestart(db: Database.Database, now: number): void {
  db.transaction(() => {
    const asked = db
      .prepare(
        'UPDATE worker_launcher SET restart_asked_at = ? WHERE id = 1 AND restart_asked_at IS NULL',
      )
      .run(now);
    if (asked.changes === 0) return;
    db.prepare(
      "UPDATE worker_jobs SET attempts = MAX(0, attempts - 1) WHERE state = 'running'",
    ).run();
  })();
}
