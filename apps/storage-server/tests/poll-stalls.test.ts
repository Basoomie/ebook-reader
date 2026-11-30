/**
 * The server's stalls, part 2 (2026-11-29): the /cleanup page's polls and stage 5's per-answer
 * settings read. The cleanup settings are validated once per stored version (each call its own
 * copy), the schedule's formatter is built once per time zone, and both databases get
 * SQLITE_CACHE_MB of page cache.
 */
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { clockNow, nextScheduledRun } from '../src/cleanup/audio/arrivals-schedule';
import { DEFAULT_SQLITE_CACHE_MB, setCacheSize, sqliteCacheMb } from '../src/db/cache-size';
import { makeTempDir } from './helpers/spawn-server';

const cleanupDb = () => {
  const s = initCleanupDatabase(makeTempDir('poll-stalls'));
  if (!s.ok) throw new Error(s.error);
  return s.db;
};

describe('the cleanup settings', () => {
  it('are the same after a save, and each call gets its own copy', () => {
    const db = cleanupDb();
    const a = getSettings(db);
    const b = getSettings(db);
    expect(b).toEqual(a);
    expect(b).not.toBe(a);
    // A caller changing its copy changes nobody else's.
    a.pacing.batchSize = 1;
    a.arrivals.pairs.push({ id: 'x' } as never);
    expect(getSettings(db).pacing.batchSize).toBe(b.pacing.batchSize);
    expect(getSettings(db).arrivals.pairs).toEqual(b.arrivals.pairs);
    // A save is seen at once.
    updateSettings(db, { pacing: { ...b.pacing, batchSize: 123 } });
    expect(getSettings(db).pacing.batchSize).toBe(123);
    // So is a row written by another hand (the CLI, a migration).
    db.prepare(
      "UPDATE settings SET value_json = json_set(value_json, '$.batchSize', 7) WHERE key = 'pacing'",
    ).run();
    expect(getSettings(db).pacing.batchSize).toBe(7);
    db.close();
  });
});

describe("the arrivals' schedule", () => {
  it('reads the clock the same way with one formatter per time zone', () => {
    const at = Date.UTC(2026, 10, 29, 6, 59);
    expect(clockNow(at, 'Asia/Tokyo')).toEqual({ day: '2026-11-29', minutes: 15 * 60 + 59 });
    expect(clockNow(at, 'America/Phoenix')).toEqual({ day: '2026-11-28', minutes: 23 * 60 + 59 });
    expect(clockNow(at, 'Asia/Tokyo')).toEqual({ day: '2026-11-29', minutes: 15 * 60 + 59 });
    const s = { arrivalsTime: '05:00', arrivalsQuietStart: '23:30', arrivalsQuietEnd: '00:30' };
    // The next run after 23:59 Phoenix: 05:00 the next morning, 12:00 UTC.
    expect(nextScheduledRun(at, s, null, 'America/Phoenix')).toBe(Date.UTC(2026, 10, 29, 12, 0));
  });
});

describe("SQLite's page cache", () => {
  it('is SQLITE_CACHE_MB per database, 128 MB by default, within 2-2048', () => {
    expect(sqliteCacheMb({})).toBe(DEFAULT_SQLITE_CACHE_MB);
    expect(sqliteCacheMb({ SQLITE_CACHE_MB: '64' })).toBe(64);
    expect(sqliteCacheMb({ SQLITE_CACHE_MB: '0' })).toBe(2);
    expect(sqliteCacheMb({ SQLITE_CACHE_MB: '99999' })).toBe(2048);
    expect(sqliteCacheMb({ SQLITE_CACHE_MB: 'lots' })).toBe(DEFAULT_SQLITE_CACHE_MB);
    const db = new Database(':memory:');
    setCacheSize(db, 64);
    expect(db.pragma('cache_size', { simple: true })).toBe(-64 * 1024);
    db.close();
    const c = cleanupDb();
    expect(c.pragma('cache_size', { simple: true })).toBe(-DEFAULT_SQLITE_CACHE_MB * 1024);
    c.close();
  });
});
