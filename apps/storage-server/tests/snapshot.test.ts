import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { LATEST_SCHEMA_VERSION } from '../src/db/migrations';
import { openDatabase } from '../src/db/database';
import { createToken } from '../src/db/tokens';
import { listUsers } from '../src/db/users';
import {
  isSnapshotDue,
  lastRunAt,
  listSnapshots,
  nextRunAt,
  pruneSnapshots,
  scheduleSnapshots,
  snapshotFilename,
  takeSnapshot,
} from '../src/snapshot';
import { makeTempDir } from './helpers/spawn-server';
import { HANG_MS } from './helpers/wait';

function dbWithData() {
  const dir = makeTempDir('db');
  const db = openDatabase(path.join(dir, 'ttsu.db'));
  createToken(db, listUsers(db)[0].id, 'Phone');
  return { db, dir, snapDir: path.join(dir, 'snapshots') };
}

describe('snapshotFilename', () => {
  it('uses a UTC timestamp', () => {
    expect(snapshotFilename(new Date('2026-11-08T03:04:05.678Z'))).toBe('ttsu-20261108-030405Z.db');
  });
});

describe('takeSnapshot', () => {
  it('writes a complete, readable copy and no temp file', async () => {
    const { db, snapDir } = dbWithData();
    const file = await takeSnapshot(db, snapDir, 7, new Date('2026-11-08T03:00:00Z'));
    expect(path.basename(file)).toBe('ttsu-20261108-030000Z.db');
    expect(fs.readdirSync(snapDir)).toEqual(['ttsu-20261108-030000Z.db']);

    const copy = new Database(file, { readonly: true });
    expect(copy.pragma('user_version', { simple: true })).toBe(LATEST_SCHEMA_VERSION);
    expect((copy.prepare('SELECT label FROM api_tokens').get() as any).label).toBe('Phone');
    copy.close();
  });

  it('keeps only the newest N and leaves other files alone', async () => {
    const { db, snapDir } = dbWithData();
    fs.mkdirSync(snapDir, { recursive: true });
    fs.writeFileSync(path.join(snapDir, 'my-notes.txt'), 'keep me');
    fs.writeFileSync(path.join(snapDir, 'ttsu-manual-copy.db'), 'keep me too');

    for (let day = 1; day <= 5; day++) {
      await takeSnapshot(db, snapDir, 3, new Date(`2026-11-0${day}T03:00:00Z`));
    }
    expect(fs.readdirSync(snapDir).sort()).toEqual([
      'my-notes.txt',
      'ttsu-20261103-030000Z.db',
      'ttsu-20261104-030000Z.db',
      'ttsu-20261105-030000Z.db',
      'ttsu-manual-copy.db',
    ]);
  });

  it('rejects and cleans up when the backup fails', async () => {
    const { db, snapDir } = dbWithData();
    db.close();
    await expect(takeSnapshot(db, snapDir, 7)).rejects.toThrow();
    expect(fs.existsSync(snapDir) ? fs.readdirSync(snapDir) : []).toEqual([]);
  });
});

describe('pruneSnapshots / listSnapshots', () => {
  it('handles a missing folder', async () => {
    const dir = path.join(makeTempDir('snap'), 'missing');
    expect(await listSnapshots(dir)).toEqual([]);
    expect(await pruneSnapshots(dir, 3)).toEqual([]);
  });

  it('reads a folder under a file as no folder yet (ENOTDIR on Linux, ENOENT on Windows)', async () => {
    const file = path.join(makeTempDir('snap'), 'a-file');
    fs.writeFileSync(file, 'x');
    const dir = path.join(file, 'snapshots');
    expect(await listSnapshots(dir)).toEqual([]);
    expect(await listSnapshots(dir, 'cleanup')).toEqual([]);
    // A folder that can't be listed for another reason still throws.
    await expect(listSnapshots('\0bad')).rejects.toThrow();
  });
});

describe('nextRunAt', () => {
  it('picks today when the time is still ahead, else tomorrow (local time)', () => {
    const now = new Date(2026, 10, 8, 2, 30, 0);
    expect(nextRunAt({ hour: 3, minute: 0 }, now)).toEqual(new Date(2026, 10, 8, 3, 0, 0));
    expect(nextRunAt({ hour: 2, minute: 30 }, now)).toEqual(new Date(2026, 10, 9, 2, 30, 0));
    expect(nextRunAt({ hour: 1, minute: 0 }, now)).toEqual(new Date(2026, 10, 9, 1, 0, 0));
  });
});

describe('isSnapshotDue', () => {
  it('is due until the last set time has its copy, whatever came before it', async () => {
    const { db, snapDir } = dbWithData();
    const at = { hour: 3, minute: 0 };
    const now = new Date(2026, 10, 8, 3, 7);
    expect(lastRunAt(at, now)).toEqual(new Date(2026, 10, 8, 3, 0));
    expect(lastRunAt(at, new Date(2026, 10, 8, 2, 59))).toEqual(new Date(2026, 10, 7, 3, 0));
    expect(await isSnapshotDue(snapDir, at, now)).toBe(true);

    // The evening before, 11 hours old: the 03:00 copy is still missing.
    await takeSnapshot(db, snapDir, 7, new Date(2026, 10, 7, 16, 9));
    expect(await isSnapshotDue(snapDir, at, now)).toBe(true);

    await takeSnapshot(db, snapDir, 7, new Date(2026, 10, 8, 3, 0));
    expect(await isSnapshotDue(snapDir, at, now)).toBe(false);
    expect(await isSnapshotDue(snapDir, at, new Date(2026, 10, 9, 2, 59))).toBe(false);
    expect(await isSnapshotDue(snapDir, at, new Date(2026, 10, 9, 3, 0))).toBe(true);
  });
});

describe('scheduleSnapshots', () => {
  it('takes a catch-up snapshot at startup when none is recent', async () => {
    const { db, snapDir } = dbWithData();
    const log = vi.fn();
    const scheduler = scheduleSnapshots({
      db,
      dir: snapDir,
      time: { hour: 3, minute: 0 },
      keep: 7,
      log,
    });
    await scheduler.ready;
    scheduler.stop();
    expect((await listSnapshots(snapDir)).length).toBe(1);
    expect(log.mock.calls[0][0]).toContain('catch-up');
  });

  it('skips the catch-up when a recent snapshot exists', async () => {
    const { db, snapDir } = dbWithData();
    await takeSnapshot(db, snapDir, 7);
    const scheduler = scheduleSnapshots({
      db,
      dir: snapDir,
      time: { hour: 3, minute: 0 },
      keep: 7,
    });
    await scheduler.ready;
    scheduler.stop();
    expect((await listSnapshots(snapDir)).length).toBe(1);
  });

  // 2026-12-27 and 28: the NAS's backup stopped the server minutes after the set time, during the
  // copy's check; the copy from the evening before then hid that the night's was missing.
  it('takes the night’s copy after a stop cut it off, and tells of the unfinished one', async () => {
    const { db, snapDir } = dbWithData();
    const set = new Date(Date.now() - 7 * 60_000);
    const evening = new Date(set.getTime() - 12 * 3600_000);
    await takeSnapshot(db, snapDir, 7, evening, 'cleanup');
    const left = `${snapshotFilename(set, 'cleanup')}.tmp`;
    fs.writeFileSync(path.join(snapDir, left), 'unfinished');
    const onLeftovers = vi.fn();
    const scheduler = scheduleSnapshots({
      db,
      dir: snapDir,
      time: { hour: set.getHours(), minute: set.getMinutes() },
      keep: 7,
      prefix: 'cleanup',
      log: () => {},
      onLeftovers,
    });
    await scheduler.ready;
    scheduler.stop();
    expect((await listSnapshots(snapDir, 'cleanup')).length).toBe(2);
    expect(onLeftovers.mock.calls).toEqual([[[{ name: left, bytes: 10 }]]]);
    expect(fs.existsSync(path.join(snapDir, left))).toBe(true); // never deleted by itself
  });

  it('a stop during a copy leaves no file and is not told as a failure', async () => {
    const { db, snapDir } = dbWithData();
    const onResult = vi.fn();
    const backup = db.backup.bind(db);
    // The stop comes when the copy is written in full and its check is next.
    db.backup = (async (file: string) => {
      const done = await backup(file);
      scheduler.stop();
      return done;
    }) as typeof db.backup;
    const scheduler = scheduleSnapshots({
      db,
      dir: snapDir,
      time: { hour: 3, minute: 0 },
      keep: 7,
      log: () => {},
      onResult,
    });
    await scheduler.ready;
    expect(fs.readdirSync(snapDir)).toEqual([]);
    expect(onResult).not.toHaveBeenCalled();
  });

  it('logs failures instead of throwing', async () => {
    const { db, snapDir } = dbWithData();
    db.close();
    const logError = vi.fn();
    const scheduler = scheduleSnapshots({
      db,
      dir: snapDir,
      time: { hour: 3, minute: 0 },
      keep: 7,
      logError,
    });
    await expect(scheduler.ready).resolves.toBeUndefined();
    scheduler.stop();
    expect(logError).toHaveBeenCalled();
  });

  it('runs at the configured time and reschedules', async () => {
    // Only fake the scheduler's clock; better-sqlite3's backup steps use setImmediate.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const { db, snapDir } = dbWithData();
      vi.setSystemTime(new Date(2026, 10, 8, 2, 59, 0));
      await takeSnapshot(db, snapDir, 7); // recent, so no catch-up
      const log = vi.fn();
      const scheduler = scheduleSnapshots({
        db,
        dir: snapDir,
        time: { hour: 3, minute: 0 },
        keep: 7,
        log,
      });
      await scheduler.ready;
      expect(log).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(61_000);
      await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1), { timeout: HANG_MS });
      expect(log.mock.calls[0][0]).toContain('nightly');
      expect(vi.getTimerCount()).toBe(1); // next night is scheduled
      scheduler.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
