/**
 * The linking sidecar's settings come from its environment (compose). What to build comes from
 * the reader's server, which keeps the plan in cleanup.db.
 */
export interface LinkConfig {
  /** The storage server, e.g. http://ttsu-storage:3001. */
  serverUrl: string;
  /** From `cli token link "<label>"`. */
  token: string;
  /** The mount of /mnt/disk1/data (one mount: a hard link can't cross two). */
  dataDir: string;
  dirMode: number;
  fileMode: number;
  /** Requests to the server time out after this long (s). */
  serverTimeoutSeconds: number;
  /** WP21f-1: libarchive's bsdtar (reads archives; never writes files itself). */
  bsdtar: string;
  /** WP21f-1: the iconv name of the encoding zips without UTF-8 names use (CP932). */
  archiveCharset: string;
  /** WP20g: 7-Zip (reads split archive sets; never writes files itself). */
  sevenZip: string;
  /**
   * 1.7.0 (disk1-paced-deletes.md): where /proc is (the host's ZFS and parity state; a stand-in
   * folder in tests), the pool to watch when a batch names none, and a sync counting as slow.
   */
  procDir: string;
  diskPool: string;
  slowSyncSeconds: number;
  /** A delete batch whose listed files pass this many bytes is refused whole. */
  deleteMaxBatchBytes: number;
  /** Calibre's libraries under dataDir (their `.caltrash` only is ever touched). */
  booksSubdir: string;
  /** An entry of a Calibre trash's b or f younger than this is never deleted (days). */
  trashMinAgeDays: number;
  /** 1.8.0: the cleanup's quarantine under dataDir (only its batch folders are ever touched). */
  quarantineSubdir?: string;
  /** 1.8.0: a quarantine folder younger than this is never deleted (days). */
  quarantineMinAgeDays?: number;
}

export class ConfigError extends Error {}

function positive(value: string | undefined, fallback: number): number {
  const n = Number(value ?? '');
  return value !== undefined && value.trim() !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

function mode(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  if (!/^0?[0-7]{3,4}$/.test(value.trim()))
    throw new ConfigError(`${name} must be an octal mode like 0777`);
  return parseInt(value.trim(), 8);
}

export function loadConfig(env: Record<string, string | undefined>): LinkConfig {
  const serverUrl = (env.TTSU_URL ?? 'http://ttsu-storage:3001').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(serverUrl)) {
    throw new ConfigError(
      'TTSU_URL must be the storage server address, e.g. http://ttsu-storage:3001'
    );
  }
  const token = env.LINK_TOKEN ?? '';
  if (!token.startsWith('ttsu_')) {
    throw new ConfigError('LINK_TOKEN is missing (make one with: cli token link "link sidecar")');
  }
  const t = Number(env.SERVER_TIMEOUT_SECONDS ?? '60');
  return {
    serverUrl,
    token,
    dataDir: (env.DATA_DIR ?? '/data').trim() || '/data',
    dirMode: mode(env.DIR_MODE, 0o777, 'DIR_MODE'),
    fileMode: mode(env.FILE_MODE, 0o666, 'FILE_MODE'),
    serverTimeoutSeconds: Number.isFinite(t) && t > 0 ? t : 60,
    bsdtar: (env.BSDTAR ?? 'bsdtar').trim() || 'bsdtar',
    archiveCharset: (env.ARCHIVE_CHARSET ?? 'CP932').trim() || 'CP932',
    sevenZip: (env.SEVENZIP ?? '7zz').trim() || '7zz',
    procDir: (env.ZFS_PROC_DIR ?? '/proc').trim() || '/proc',
    diskPool: (env.DISK_POOL ?? 'disk1').trim() || 'disk1',
    slowSyncSeconds: positive(env.SLOW_SYNC_SECONDS, 5),
    deleteMaxBatchBytes: positive(env.DELETE_MAX_BATCH_GB, 20) * 1024 ** 3,
    booksSubdir: (env.CALIBRE_BOOKS_SUBDIR ?? 'media/books').trim() || 'media/books',
    trashMinAgeDays: positive(env.TRASH_MIN_AGE_DAYS, 7),
    quarantineSubdir:
      (env.QUARANTINE_SUBDIR ?? 'backups/calibre-quarantine').trim() ||
      'backups/calibre-quarantine',
    quarantineMinAgeDays: positive(env.QUARANTINE_MIN_AGE_DAYS, 7)
  };
}
