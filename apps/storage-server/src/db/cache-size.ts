/**
 * SQLite's page cache for the server's own connections (2026-11-29). On the NAS the databases sit
 * on Unraid's user share, so every page SQLite's default 2 MB cache doesn't hold is read again
 * through shfs: the /cleanup page's polls read hundreds of thousands of rows a minute that way
 * (the audiobook card's counts took 455 ms a poll with the default cache, 112 ms with 128 MB,
 * measured on a snapshot copy inside the container). SQLITE_CACHE_MB sets the cache per database
 * (default 128, 2-2048); the memory is taken only as pages are read.
 */
import type Database from 'better-sqlite3';

export const DEFAULT_SQLITE_CACHE_MB = 128;

export function sqliteCacheMb(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number((env.SQLITE_CACHE_MB ?? '').trim() || DEFAULT_SQLITE_CACHE_MB);
  if (!Number.isFinite(raw)) return DEFAULT_SQLITE_CACHE_MB;
  return Math.min(2048, Math.max(2, Math.round(raw)));
}

/** Sets the connection's page cache (negative cache_size = KiB). */
export function setCacheSize(db: Database.Database, mb = sqliteCacheMb()): void {
  db.pragma(`cache_size = -${mb * 1024}`);
}
