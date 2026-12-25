import { existsSync } from 'fs';
import path from 'path';

/** A startup error that must stop the server (same messages and exit code as before WP1). */
export class FatalConfigError extends Error {}

export interface SnapshotTime {
  hour: number;
  minute: number;
}

export interface ServerConfig {
  /** The app's data folder: uploads, fonts, attachments, and the old sync's files (read by the migration). */
  dataRoot: string;
  /**
   * The old sync's single static token (WP15e: no endpoint accepts it any more). Kept only
   * so it is still removed from log lines; null when unset.
   */
  authToken: string | null;
  port: number;
  /** '*' (any origin, the pre-WP1 default) or an explicit list of allowed origins. */
  corsOrigins: '*' | string[];
  /** Folder holding the SQLite database and its snapshots. Never inside dataRoot. */
  dbDir: string;
  snapshotTime: SnapshotTime;
  snapshotKeep: number;
  /** Calibre indexer (WP2). */
  calibre: CalibreConfig;
  /** Device pairing codes (WP6). */
  pairing: PairingConfig;
  /** Record sync (WP4). */
  sync: SyncConfig;
  /** Background character counts (WP3b). */
  counts: CountsConfig;
  /** Library search (WP7a). */
  search: SearchConfig;
  /** Uploads (WP7b). */
  uploads: UploadConfig;
  /** Custom fonts (WP13). */
  fonts: FontConfig;
  /** Book attachments: whispersync's saved subtitles and match (WP15c). */
  attachments: AttachmentConfig;
  /** Recent log lines kept for the bug report (WP18). */
  logs: LogConfig;
  /** Audiobook folder index and streaming (WP15). */
  audio: AudioConfig;
  /**
   * The audiobook cleanup's two read-only roots (WP21a): torrents/audiobooks/japanese and
   * media/audiobooks/japanese, both mounted from /mnt/disk1 so inode numbers are real.
   * Optional: without them only the audiobook part of /cleanup is off.
   */
  cleanupAudio?: { torrentsDir: string; libraryDir: string; mediaDir: string | null } | null;
  /** WP22a: the English audiobook library's two roots (read only), or null. */
  cleanupAudioEn?: { torrentsDir: string; libraryDir: string } | null;
  /**
   * WP20g: the Calibre import's source folders: /mnt/disk1/data/torrents mounted read-only
   * (CLEANUP_BOOK_SOURCES_DIR). Optional: without it books added by hand still go through
   * stages 1-5; the import is off.
   */
  cleanupBookSources?: string | null;
}

export interface AudioConfig {
  /**
   * Root of the audiobooks folder. null = audio linking off. Since WP15f it may be
   * writable: only src/audio/audio-write.ts writes there (new files only).
   */
  dir: string | null;
  /** Full rescan interval (hours); 0 = only at start and on request. */
  scanHours: number;
  /** How often the server checks for a scan requested from the CLI (seconds). */
  pollSeconds: number;
  /** WP15f: the hint that a folder's files are copies of one audiobook. */
  copyHintMinMinutes: number;
  copyHintPercent: number;
  merge: AudioMergeConfig;
  clip: AudioClipConfig;
  worker: WorkerConfig;
  tts: TtsConfig;
}

/** WP17: generated audiobooks (TTS on the GPU worker) and voice presets. */
export interface TtsConfig {
  /** Largest chapter (or preview, or voice sample) the worker may upload (MB). */
  chapterMaxMb: number;
  /** Length of a preview (seconds of speech, roughly). */
  previewSeconds: number;
  /** Longest sentence sent to the model in one piece (characters). */
  maxSentence: number;
  /** The same for a language with spaces between its words. */
  maxSpacedSentence: number;
  /** Largest voice clip that can be uploaded (MB). */
  voiceClipMaxMb: number;
  /** Shortest and longest voice clip (seconds; the models use at most 120 s). */
  voiceClipMinSeconds: number;
  voiceClipMaxSeconds: number;
  /** Reading a book's text for a job is stopped after this long (seconds). */
  scriptTimeoutSeconds: number;
  /** AAC bitrate of a generated audiobook, e.g. "96k" (mono speech). */
  aacBitrate: string;
  /**
   * Season 2 Phase 12: applying the pronunciation fixes to a book's text is stopped after
   * this long (a regex pattern can run for ever), seconds.
   */
  fixTimeoutSeconds: number;
  /**
   * Season 2 Phase 12: a sentence clip for Anki made on the PC is kept on the server until
   * the device that asked for it has it, or at most this many days.
   */
  clipKeepDays: number;
  /** The longest sentence the PC reads for Anki (characters, spaces left out). */
  clipMaxCharacters: number;
  /**
   * Season 2 Phase 12 session 3 (live read-aloud): a read-aloud session whose device has not
   * asked how it is doing for this long ends (seconds).
   */
  readAloudDeviceIdleSeconds: number;
  /**
   * Read-aloud: the PC counts as not answering when it hasn't asked for read-aloud work for
   * this long while a session waits for it (seconds).
   */
  readAloudPcWaitSeconds: number;
  /** Read-aloud: the longest a device's or the PC's long-poll is held open (seconds). */
  readAloudPollWaitSeconds: number;
}

export const DEFAULT_TTS: TtsConfig = {
  chapterMaxMb: 500,
  previewSeconds: 60,
  maxSentence: 120,
  maxSpacedSentence: 400,
  voiceClipMaxMb: 50,
  voiceClipMinSeconds: 3,
  voiceClipMaxSeconds: 120,
  scriptTimeoutSeconds: 300,
  aacBitrate: '96k',
  fixTimeoutSeconds: 10,
  clipKeepDays: 30,
  clipMaxCharacters: 500,
  readAloudDeviceIdleSeconds: 60,
  readAloudPcWaitSeconds: 15,
  readAloudPollWaitSeconds: 20,
};

/** WP16: the GPU worker's job queue (SubPlz subtitles). */
export interface WorkerConfig {
  /** A running job whose worker sends nothing for this long goes back to the queue (s). */
  leaseSeconds: number;
  /** Times a job is handed out before it fails (a lease that ran out counts). */
  maxAttempts: number;
  /** The worker counts as offline when not seen for this long (s). */
  offlineSeconds: number;
  /** How often the worker asks for work (s); sent to the worker. */
  pollSeconds: number;
  /** Largest subtitle file the worker may upload (MB). */
  resultMaxMb: number;
  /** "Make subtitles" first offers an archive file scoring at least this (0-100). */
  archiveMatchMin: number;
}

export const DEFAULT_WORKER: WorkerConfig = {
  leaseSeconds: 120,
  maxAttempts: 3,
  offlineSeconds: 120,
  pollSeconds: 30,
  resultMaxMb: 20,
  archiveMatchMin: 75,
};

/** WP14: sentence-audio clips for Anki, cut with ffmpeg (read-only, to stdout). */
export interface AudioClipConfig {
  ffmpegPath: string;
  /** Longest clip the server cuts (seconds). */
  maxSeconds: number;
  /** MP3 bitrate, e.g. "128k". */
  bitrate: string;
  /** A cut that takes longer is stopped (seconds). */
  timeoutSeconds: number;
  /** Cuts at the same time; more answer 429 busy. */
  concurrency: number;
}

export const DEFAULT_AUDIO_CLIP: AudioClipConfig = {
  ffmpegPath: 'ffmpeg',
  maxSeconds: 60,
  bitrate: '128k',
  timeoutSeconds: 30,
  concurrency: 2,
};

/** WP15f: the merge job (ffmpeg) and the files it creates in the audiobooks folder. */
export interface AudioMergeConfig {
  ffmpegPath: string;
  ffprobePath: string;
  /** AAC bitrate when the files can't be joined by stream copy, e.g. "128k". */
  bitrate: string;
  /** Free space required on the work folder and the audiobooks folder (MB). */
  minFreeMb: number;
  /** A merge that makes no progress this long is stopped (minutes). */
  stallMinutes: number;
  /**
   * The check after a merge: how far (ms) a chapter of the merged file may start from where
   * it was written (the chapter list is otherwise compared exactly).
   */
  chapterToleranceMs: number;
  /** Owner, group and mode given to new files; null = left as created. */
  fileUid: number | null;
  fileGid: number | null;
  fileMode: number | null;
}

export const DEFAULT_AUDIO_MERGE: AudioMergeConfig = {
  ffmpegPath: 'ffmpeg',
  ffprobePath: 'ffprobe',
  bitrate: '128k',
  minFreeMb: 2048,
  stallMinutes: 10,
  chapterToleranceMs: 5,
  fileUid: null,
  fileGid: null,
  fileMode: null,
};

export const DEFAULT_AUDIO: Omit<AudioConfig, 'dir'> = {
  scanHours: 24,
  pollSeconds: 60,
  copyHintMinMinutes: 60,
  copyHintPercent: 3,
  merge: DEFAULT_AUDIO_MERGE,
  clip: DEFAULT_AUDIO_CLIP,
  worker: DEFAULT_WORKER,
  tts: DEFAULT_TTS,
};

export interface SearchConfig {
  /** A search with a /regex/ that runs longer is stopped (SEARCH_REGEX_TIMEOUT_SECONDS). */
  regexTimeoutSeconds: number;
}

export const DEFAULT_SEARCH_CONFIG: SearchConfig = { regexTimeoutSeconds: 5 };

/** The two reader import settings that change a book's character count. */
export type CountFixMode = 'Off' | 'Standard' | 'Extended';

export interface CountsConfig {
  /** false = no background counting (counts stay pending). */
  background: boolean;
  /** Books counted at the same time (one counter process each). */
  concurrency: number;
  /** Background rate limit (books per minute); 0 = no limit. */
  perMinute: number;
  /** A book that takes longer is recorded as an error (timeout) and its counter restarted. */
  timeoutSeconds: number;
  /** A counter process that is not ready after this long pauses the pass (loading jsdom takes seconds). */
  startTimeoutSeconds: number;
  /** Heap limit of each counter process. */
  maxMemoryMb: number;
  /** A counter process is replaced after this many books (bounds memory growth). */
  booksPerProcess: number;
  /** Scheduling priority of the counter processes (0-19, higher = lower priority). */
  nice: number;
  /** The pass pauses after this many timeouts or crashes in a row (until the next wake). */
  maxConsecutiveFailures: number;
  /** Counted with these reader import settings (the reader's defaults: Off, anchor only). */
  importFixMode: CountFixMode;
  restrictFixToAnchor: boolean;
}

export const DEFAULT_COUNTS_CONFIG: CountsConfig = {
  background: true,
  concurrency: 1,
  perMinute: 0,
  timeoutSeconds: 120,
  startTimeoutSeconds: 60,
  maxMemoryMb: 768,
  booksPerProcess: 500,
  nice: 10,
  maxConsecutiveFailures: 5,
  importFixMode: 'Off',
  restrictFixToAnchor: true,
};

export interface SyncConfig {
  /** A change stamped further ahead of the server clock than this gets the server time. */
  maxClockSkewSeconds: number;
  /**
   * Record kinds devices may no longer change (WP12: `stat-day` is frozen as
   * "before device tracking"). The server's own writes (the WP5 migration) are
   * not affected. `SYNC_FROZEN_KINDS=none` lifts it.
   */
  frozenKinds: string[];
}

export const DEFAULT_SYNC_CONFIG: SyncConfig = {
  maxClockSkewSeconds: 300,
  frozenKinds: ['stat-day'],
};

/** Kind names as the sync engine spells them. */
const KIND_NAME_RE = /^[a-z][a-z0-9-]{0,49}$/;

/** A comma-separated list of kind names; empty = the default, `none` = no kind. */
export function parseKindList(
  name: string,
  value: string | undefined,
  fallback: string[],
  warnings: string[],
): string[] {
  if (value === undefined || value.trim() === '') return [...fallback];
  if (value.trim().toLowerCase() === 'none') return [];
  const out: string[] = [];
  for (const part of value.split(',')) {
    const kind = part.trim();
    if (!kind) continue;
    if (!KIND_NAME_RE.test(kind)) {
      warnings.push(`${name}: "${kind}" is not a record kind name; ignored.`);
      continue;
    }
    if (!out.includes(kind)) out.push(kind);
  }
  return out;
}

export interface PairingConfig {
  /** How long a code from `cli token pair` stays valid. */
  codeMinutes: number;
  /** Failed pairing attempts allowed per minute, all clients together. */
  maxFailuresPerMinute: number;
}

export const DEFAULT_PAIRING_CONFIG: PairingConfig = { codeMinutes: 10, maxFailuresPerMinute: 10 };

export interface CalibreConfig {
  /** Root holding the Calibre libraries (mounted read-only). null = indexer off. */
  dir: string | null;
  /**
   * CALIBRE_DISK_DIR: the same root on the data disk's own path (read only; Unraid /mnt/disk1),
   * read by new arrivals' picture step instead of `dir` where the file is there. null = unused.
   */
  diskDir: string | null;
  /** Regenerable cache: metadata.db snapshots and cover thumbnails. */
  cacheDir: string;
  pollSeconds: number;
  /** metadata.db must be unchanged this long before it is copied. */
  settleSeconds: number;
  /**
   * When metadata.db never stays unchanged that long (Calibre's own background writes, a long
   * cleanup run), it is copied anyway after waiting this long; 0 = wait as long as it takes.
   */
  maxSettleWaitSeconds: number;
  /** A snapshot copy that takes longer than this is abandoned and retried on a later poll. */
  snapshotTimeoutSeconds: number;
  /**
   * A metadata.db copy that held the database's read lock longer than this is logged as a
   * warning (2026-11-27: Calibre gives up after 10 s, and showed "appears to be corrupted").
   */
  lockWarnSeconds: number;
  /**
   * A metadata.db copy holds the lock in steps of at most about this long (2026-11-28: one step
   * held it 53 s on a busy disk and a remove was refused). Kept well under Calibre's 10 s.
   */
  lockMaxSeconds: number;
  /**
   * How long one page of metadata.db can take to read from a cold, busy disk (ms): no copy step
   * reads more pages than fit in lockMaxSeconds at this pace (2026-11-29: steps that grew while
   * the file was in memory read 16,384 pages, and a cold one held the lock 12.2 s; the NAS
   * measured 0.75-1.3 ms a page cold).
   */
  coldPageMs: number;
  /**
   * A copy that finds Calibre writing all this time is postponed and tried again later (1, 2,
   * 4, 8, then every 10 min), so repeated reads of a busy metadata.db don't slow Calibre.
   */
  copyTrySeconds: number;
  /**
   * Covers of changed books the ingest reads (one stat each) at the same time (2026-11-26: one
   * at a time, each waited for a turn of the busy server's event loop).
   */
  coverReadsAtOnce: number;
  /** Skip missing-marking when one index would mark more than this share of a library missing. */
  maxMissingPercent: number;
  /** Refuse to index unless the Calibre root is mounted read-only. */
  requireReadonly: boolean;
  thumbConcurrency: number;
  /** Background thumbnail rate limit (thumbnails per second); 0 = no limit. */
  thumbPerSecond: number;
  /** false = thumbnails are only made when requested. */
  thumbBackground: boolean;
  /**
   * Season 2 §6: reading a book's illustrations list (the reader's import in a child process)
   * is stopped after this long, and the book page says it couldn't read them.
   */
  illustrationsTimeoutSeconds: number;
  /**
   * The picture reader's pass (src/pages/): it looks at each new book's pages once, and at the
   * books listed for it. false = a book's page facts are only learned when a device asks for
   * its pages.
   */
  pagesBackground: boolean;
  /** Pause between two books of that pass (ms): it reads one book at a time. */
  pagesPauseMs: number;
  /**
   * That pass waits before a book while the main thread lags more than this (ms, its longest
   * delay in the last 10 s; cleanup/loop-lag.ts); 0 = never waits.
   */
  pagesPauseAtLagMs: number;
}

export const DEFAULT_CALIBRE: Omit<CalibreConfig, 'dir' | 'cacheDir' | 'diskDir'> = {
  pollSeconds: 60,
  settleSeconds: 30,
  maxSettleWaitSeconds: 600,
  snapshotTimeoutSeconds: 600,
  lockWarnSeconds: 5,
  lockMaxSeconds: 2,
  coldPageMs: 1.3,
  copyTrySeconds: 120,
  coverReadsAtOnce: 4,
  maxMissingPercent: 20,
  requireReadonly: true,
  thumbConcurrency: 1,
  thumbPerSecond: 8,
  thumbBackground: true,
  illustrationsTimeoutSeconds: 120,
  // On: since ttsu.db 50 the pass looks only at books added after that step ran and at the books
  // listed for it (the user's option C, 2026-12-24), never through a library that is already here.
  pagesBackground: true,
  pagesPauseMs: 50,
  pagesPauseAtLagMs: 500,
};

export const DEFAULT_SNAPSHOT_TIME: SnapshotTime = { hour: 3, minute: 0 };
export const DEFAULT_SNAPSHOT_KEEP = 7;

export interface LoadedConfig {
  config: ServerConfig;
  /** Non-fatal problems; logged at startup. */
  warnings: string[];
}

type Env = Record<string, string | undefined>;

/**
 * Reads the environment. DATA_DIR is the only fatal check (same message and exit
 * code as before WP1). Everything else is non-fatal: a bad value is reported and a
 * safe default is used. AUTH_TOKEN is optional since WP15e removed the old sync's
 * endpoints: when it is still set, a warning says it is unused.
 */
export function loadConfig(env: Env): LoadedConfig {
  const warnings: string[] = [];

  const authToken = env.AUTH_TOKEN || null;
  if (authToken) {
    warnings.push(
      'AUTH_TOKEN is set but no longer used (the old sync was removed); it can be left out',
    );
  }

  const dataRoot = path.resolve(env.DATA_DIR ?? '/data');
  if (!existsSync(dataRoot)) {
    throw new FatalConfigError(`Fatal: DATA_DIR does not exist: ${dataRoot}`);
  }

  const port = parseInt(env.PORT ?? '3001', 10);

  return {
    config: {
      dataRoot,
      authToken,
      port,
      corsOrigins: parseCorsOrigins(env.CORS_ORIGIN, warnings),
      dbDir: path.resolve(env.DB_DIR ?? '/db'),
      snapshotTime: parseSnapshotTime(env.SNAPSHOT_TIME, warnings),
      snapshotKeep: parseSnapshotKeep(env.SNAPSHOT_KEEP, warnings),
      calibre: parseCalibreConfig(env, warnings),
      pairing: parsePairingConfig(env, warnings),
      sync: parseSyncConfig(env, warnings),
      counts: parseCountsConfig(env, warnings),
      search: parseSearchConfig(env, warnings),
      uploads: parseUploadConfig(env, warnings),
      fonts: parseFontConfig(env, warnings),
      attachments: parseAttachmentConfig(env, warnings),
      logs: parseLogConfig(env, warnings),
      audio: parseAudioConfig(env, warnings),
      cleanupAudio: parseCleanupAudio(env, warnings),
      cleanupAudioEn: parseCleanupAudioEn(env, warnings),
      cleanupBookSources: (env.CLEANUP_BOOK_SOURCES_DIR ?? '').trim()
        ? path.resolve((env.CLEANUP_BOOK_SOURCES_DIR ?? '').trim())
        : null,
    },
    warnings,
  };
}

/**
 * CORS_ORIGIN: comma-separated list of exact origins, or '*'.
 * Unset keeps the pre-WP1 default ('*') so an old compose file still works.
 */
export function parseCorsOrigins(value: string | undefined, warnings: string[]): '*' | string[] {
  const raw = (value ?? '').trim();
  if (raw === '' || raw === '*') {
    warnings.push(
      'CORS_ORIGIN allows any origin (*). Set it to the origins you open the reader from, comma-separated.',
    );
    return '*';
  }

  const origins: string[] = [];
  for (const part of raw.split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    if (entry === '*') {
      warnings.push('CORS_ORIGIN: "*" inside a list is ignored; list exact origins only.');
      continue;
    }
    try {
      const url = new URL(entry);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not http(s)');
      // Normalizes "http://Host:3080/" to "http://host:3080".
      if (!origins.includes(url.origin)) origins.push(url.origin);
    } catch {
      warnings.push(`CORS_ORIGIN: ignoring invalid origin "${entry}".`);
    }
  }
  if (origins.length === 0) {
    warnings.push('CORS_ORIGIN has no valid origins: browsers will be blocked from every origin.');
  }
  return origins;
}

export function parseSnapshotTime(value: string | undefined, warnings: string[]): SnapshotTime {
  if (value === undefined || value.trim() === '') return { ...DEFAULT_SNAPSHOT_TIME };
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (match) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour < 24 && minute < 60) return { hour, minute };
  }
  warnings.push(
    `SNAPSHOT_TIME: "${value}" is not HH:MM; using ${formatTime(DEFAULT_SNAPSHOT_TIME)}.`,
  );
  return { ...DEFAULT_SNAPSHOT_TIME };
}

export function parseSnapshotKeep(value: string | undefined, warnings: string[]): number {
  if (value === undefined || value.trim() === '') return DEFAULT_SNAPSHOT_KEEP;
  const n = Number(value.trim());
  if (Number.isInteger(n) && n >= 1) return n;
  warnings.push(
    `SNAPSHOT_KEEP: "${value}" is not a whole number >= 1; using ${DEFAULT_SNAPSHOT_KEEP}.`,
  );
  return DEFAULT_SNAPSHOT_KEEP;
}

/**
 * WP2 settings. Like the other WP1+ settings, a bad value is reported and the
 * default is used; nothing here can stop the server.
 */
export function parseCalibreConfig(env: Env, warnings: string[]): CalibreConfig {
  const d = DEFAULT_CALIBRE;
  const dirRaw = (env.CALIBRE_DIR ?? '').trim();
  const num = (name: string, fallback: number, min: number, max: number, integer = false) =>
    parseNumber(name, env[name], fallback, min, max, integer, warnings);
  const bool = (name: string, fallback: boolean) =>
    parseBoolean(name, env[name], fallback, warnings);
  return {
    dir: dirRaw ? path.resolve(dirRaw) : null,
    diskDir: (env.CALIBRE_DISK_DIR ?? '').trim()
      ? path.resolve((env.CALIBRE_DISK_DIR ?? '').trim())
      : null,
    cacheDir: path.resolve((env.CACHE_DIR ?? '').trim() || '/cache'),
    pollSeconds: num('CALIBRE_POLL_SECONDS', d.pollSeconds, 5, 86_400),
    settleSeconds: num('CALIBRE_SETTLE_SECONDS', d.settleSeconds, 0, 86_400),
    maxSettleWaitSeconds: num('CALIBRE_MAX_SETTLE_WAIT_SECONDS', d.maxSettleWaitSeconds, 0, 86_400),
    snapshotTimeoutSeconds: num(
      'CALIBRE_SNAPSHOT_TIMEOUT_SECONDS',
      d.snapshotTimeoutSeconds,
      10,
      86_400,
    ),
    lockWarnSeconds: num('CALIBRE_LOCK_WARN_SECONDS', d.lockWarnSeconds, 0.1, 600),
    lockMaxSeconds: num('CALIBRE_LOCK_MAX_SECONDS', d.lockMaxSeconds, 0.05, 5),
    coldPageMs: num('CALIBRE_COLD_PAGE_MS', d.coldPageMs, 0.01, 1000),
    copyTrySeconds: num('CALIBRE_COPY_TRY_SECONDS', d.copyTrySeconds, 5, 3600),
    coverReadsAtOnce: num('CALIBRE_COVER_READS_AT_ONCE', d.coverReadsAtOnce, 1, 32, true),
    maxMissingPercent: num('CALIBRE_MAX_MISSING_PERCENT', d.maxMissingPercent, 0, 100),
    requireReadonly: bool('CALIBRE_REQUIRE_READONLY', d.requireReadonly),
    thumbConcurrency: num('THUMB_CONCURRENCY', d.thumbConcurrency, 1, 8, true),
    thumbPerSecond: num('THUMB_PER_SECOND', d.thumbPerSecond, 0, 1000),
    thumbBackground: bool('THUMB_BACKGROUND', d.thumbBackground),
    pagesBackground: bool('PAGES_BACKGROUND', d.pagesBackground),
    pagesPauseMs: num('PAGES_PAUSE_MS', d.pagesPauseMs, 0, 60000, true),
    pagesPauseAtLagMs: num('PAGES_PAUSE_AT_LAG_MS', d.pagesPauseAtLagMs, 0, 60000, true),
    illustrationsTimeoutSeconds: num(
      'ILLUSTRATIONS_TIMEOUT_SECONDS',
      d.illustrationsTimeoutSeconds,
      10,
      3600,
      true,
    ),
  };
}

/** WP6 settings; bad values fall back to the defaults like the other WP1+ settings. */
export function parsePairingConfig(env: Env, warnings: string[]): PairingConfig {
  const d = DEFAULT_PAIRING_CONFIG;
  return {
    codeMinutes: parseNumber(
      'PAIR_CODE_MINUTES',
      env.PAIR_CODE_MINUTES,
      d.codeMinutes,
      1,
      1440,
      false,
      warnings,
    ),
    maxFailuresPerMinute: parseNumber(
      'PAIR_MAX_FAILURES_PER_MINUTE',
      env.PAIR_MAX_FAILURES_PER_MINUTE,
      d.maxFailuresPerMinute,
      1,
      1000,
      true,
      warnings,
    ),
  };
}

/** WP4 settings; bad values fall back to the defaults like the other WP1+ settings. */
export function parseSyncConfig(env: Env, warnings: string[]): SyncConfig {
  return {
    maxClockSkewSeconds: parseNumber(
      'SYNC_MAX_CLOCK_SKEW_SECONDS',
      env.SYNC_MAX_CLOCK_SKEW_SECONDS,
      DEFAULT_SYNC_CONFIG.maxClockSkewSeconds,
      0,
      86_400,
      true,
      warnings,
    ),
    frozenKinds: parseKindList(
      'SYNC_FROZEN_KINDS',
      env.SYNC_FROZEN_KINDS,
      DEFAULT_SYNC_CONFIG.frozenKinds,
      warnings,
    ),
  };
}

/** WP7a settings; bad values fall back to the defaults. */
export function parseSearchConfig(env: Env, warnings: string[]): SearchConfig {
  return {
    regexTimeoutSeconds: parseNumber(
      'SEARCH_REGEX_TIMEOUT_SECONDS',
      env.SEARCH_REGEX_TIMEOUT_SECONDS,
      DEFAULT_SEARCH_CONFIG.regexTimeoutSeconds,
      0.1,
      600,
      false,
      warnings,
    ),
  };
}

export interface UploadConfig {
  /** Largest accepted EPUB (UPLOAD_MAX_MB). */
  maxMb: number;
  /** Staged files older than this are deleted (UPLOAD_STAGED_HOURS). */
  stagedHours: number;
}

export const DEFAULT_UPLOAD_CONFIG: UploadConfig = { maxMb: 200, stagedHours: 24 };

/** WP7b settings; bad values fall back to the defaults. */
export function parseUploadConfig(env: Env, warnings: string[]): UploadConfig {
  const d = DEFAULT_UPLOAD_CONFIG;
  return {
    maxMb: parseNumber('UPLOAD_MAX_MB', env.UPLOAD_MAX_MB, d.maxMb, 1, 4000, true, warnings),
    stagedHours: parseNumber(
      'UPLOAD_STAGED_HOURS',
      env.UPLOAD_STAGED_HOURS,
      d.stagedHours,
      1,
      24 * 365,
      true,
      warnings,
    ),
  };
}

export interface FontConfig {
  /** Largest accepted font file (FONT_MAX_MB). */
  maxMb: number;
  /** Each request to Google Fonts gives up after this (GOOGLE_FONTS_TIMEOUT_SECONDS). */
  googleTimeoutSeconds: number;
}

export const DEFAULT_FONT_CONFIG: FontConfig = { maxMb: 64, googleTimeoutSeconds: 60 };

export interface AttachmentConfig {
  /** Largest accepted book attachment (ATTACHMENT_MAX_MB): a matched book's text. */
  maxMb: number;
}

export const DEFAULT_ATTACHMENT_CONFIG: AttachmentConfig = { maxMb: 100 };

/** WP15c settings; bad values fall back to the defaults. */
export function parseAttachmentConfig(env: Env, warnings: string[]): AttachmentConfig {
  return {
    maxMb: parseNumber(
      'ATTACHMENT_MAX_MB',
      env.ATTACHMENT_MAX_MB,
      DEFAULT_ATTACHMENT_CONFIG.maxMb,
      1,
      2000,
      true,
      warnings,
    ),
  };
}

export interface LogConfig {
  /** Log lines kept in memory for the bug report (LOG_BUFFER_LINES). */
  bufferLines: number;
}

export const DEFAULT_LOG_CONFIG: LogConfig = { bufferLines: 2000 };

/** WP18 settings; bad values fall back to the defaults. */
export function parseLogConfig(env: Env, warnings: string[]): LogConfig {
  return {
    bufferLines: parseNumber(
      'LOG_BUFFER_LINES',
      env.LOG_BUFFER_LINES,
      DEFAULT_LOG_CONFIG.bufferLines,
      100,
      100_000,
      true,
      warnings,
    ),
  };
}

/** WP21a: both cleanup audio roots, or neither. */
export function parseCleanupAudio(
  env: Env,
  warnings: string[],
): { torrentsDir: string; libraryDir: string; mediaDir: string | null } | null {
  const t = (env.CLEANUP_AUDIO_TORRENTS_DIR ?? '').trim();
  const l = (env.CLEANUP_AUDIO_LIBRARY_DIR ?? '').trim();
  if (!t && !l) return null;
  if (!t || !l) {
    warnings.push(
      'Set both CLEANUP_AUDIO_TORRENTS_DIR and CLEANUP_AUDIO_LIBRARY_DIR for the audiobook cleanup; it stays off',
    );
    return null;
  }
  // WP21e-1: media/audiobooks read-only (stage 6 checks the new folders through it). Optional.
  const m = (env.CLEANUP_AUDIO_MEDIA_DIR ?? '').trim();
  return {
    torrentsDir: path.resolve(t),
    libraryDir: path.resolve(l),
    mediaDir: m ? path.resolve(m) : null,
  };
}

/**
 * WP22a: the English audiobook library's roots (torrents/audiobooks/english and
 * media/audiobooks/english, read only, from /mnt/disk1 like the Japanese ones), both or neither.
 */
export function parseCleanupAudioEn(
  env: Env,
  warnings: string[],
): { torrentsDir: string; libraryDir: string } | null {
  const t = (env.CLEANUP_AUDIO_EN_TORRENTS_DIR ?? '').trim();
  const l = (env.CLEANUP_AUDIO_EN_LIBRARY_DIR ?? '').trim();
  if (!t && !l) return null;
  if (!t || !l) {
    warnings.push(
      'Set both CLEANUP_AUDIO_EN_TORRENTS_DIR and CLEANUP_AUDIO_EN_LIBRARY_DIR for the English audiobook cleanup; it stays off',
    );
    return null;
  }
  return { torrentsDir: path.resolve(t), libraryDir: path.resolve(l) };
}

/** WP15 settings; like the other WP1+ settings, a bad value is reported and the default used. */
export function parseAudioConfig(env: Env, warnings: string[]): AudioConfig {
  const d = DEFAULT_AUDIO;
  const m = DEFAULT_AUDIO_MERGE;
  const dirRaw = (env.AUDIOBOOKS_DIR ?? '').trim();
  if ((env.AUDIOBOOKS_REQUIRE_READONLY ?? '').trim() !== '') {
    warnings.push(
      'AUDIOBOOKS_REQUIRE_READONLY is set but no longer used (WP15f: the audiobooks folder may be writable; only new files are ever created); it can be left out',
    );
  }
  const optionalId = (name: string): number | null => {
    const raw = (env[name] ?? '').trim();
    if (raw === '') return null;
    // -1 is the fallback for a bad value: reported, and the files are left as created.
    const id = parseNumber(name, raw, -1, 0, 4_294_967_294, true, warnings);
    return id < 0 ? null : id;
  };
  const modeRaw = (env.AUDIOBOOKS_FILE_MODE ?? '').trim();
  let fileMode: number | null = null;
  if (modeRaw !== '') {
    if (/^0?[0-7]{3}$/.test(modeRaw)) fileMode = parseInt(modeRaw, 8);
    else
      warnings.push(
        `AUDIOBOOKS_FILE_MODE: "${modeRaw}" is not an octal mode like 0666; leaving new files as created.`,
      );
  }
  const bitrateRaw = (env.AUDIO_MERGE_BITRATE ?? '').trim();
  let bitrate = m.bitrate;
  if (bitrateRaw !== '') {
    if (/^\d{2,3}k$/i.test(bitrateRaw)) bitrate = bitrateRaw.toLowerCase();
    else
      warnings.push(`AUDIO_MERGE_BITRATE: "${bitrateRaw}" is not like 128k; using ${m.bitrate}.`);
  }
  const c = DEFAULT_AUDIO_CLIP;
  const clipBitrateRaw = (env.AUDIO_CLIP_BITRATE ?? '').trim();
  let clipBitrate = c.bitrate;
  if (clipBitrateRaw !== '') {
    if (/^\d{2,3}k$/i.test(clipBitrateRaw)) clipBitrate = clipBitrateRaw.toLowerCase();
    else
      warnings.push(
        `AUDIO_CLIP_BITRATE: "${clipBitrateRaw}" is not like 128k; using ${c.bitrate}.`,
      );
  }
  return {
    dir: dirRaw ? path.resolve(dirRaw) : null,
    scanHours: parseNumber(
      'AUDIO_SCAN_HOURS',
      env.AUDIO_SCAN_HOURS,
      d.scanHours,
      0,
      24 * 365,
      false,
      warnings,
    ),
    pollSeconds: parseNumber(
      'AUDIO_POLL_SECONDS',
      env.AUDIO_POLL_SECONDS,
      d.pollSeconds,
      1,
      86_400,
      false,
      warnings,
    ),
    copyHintMinMinutes: parseNumber(
      'AUDIO_COPY_HINT_MIN_MINUTES',
      env.AUDIO_COPY_HINT_MIN_MINUTES,
      d.copyHintMinMinutes,
      0,
      100_000,
      false,
      warnings,
    ),
    copyHintPercent: parseNumber(
      'AUDIO_COPY_HINT_PERCENT',
      env.AUDIO_COPY_HINT_PERCENT,
      d.copyHintPercent,
      0,
      100,
      false,
      warnings,
    ),
    merge: {
      ffmpegPath: (env.FFMPEG_PATH ?? '').trim() || m.ffmpegPath,
      ffprobePath: (env.FFPROBE_PATH ?? '').trim() || m.ffprobePath,
      bitrate,
      minFreeMb: parseNumber(
        'AUDIO_MERGE_MIN_FREE_MB',
        env.AUDIO_MERGE_MIN_FREE_MB,
        m.minFreeMb,
        0,
        10_000_000,
        false,
        warnings,
      ),
      stallMinutes: parseNumber(
        'AUDIO_MERGE_STALL_MINUTES',
        env.AUDIO_MERGE_STALL_MINUTES,
        m.stallMinutes,
        0.05,
        24 * 60,
        false,
        warnings,
      ),
      chapterToleranceMs: parseNumber(
        'AUDIO_MERGE_CHAPTER_TOLERANCE_MS',
        env.AUDIO_MERGE_CHAPTER_TOLERANCE_MS,
        m.chapterToleranceMs,
        0,
        60_000,
        false,
        warnings,
      ),
      fileUid: optionalId('AUDIOBOOKS_FILE_UID'),
      fileGid: optionalId('AUDIOBOOKS_FILE_GID'),
      fileMode,
    },
    clip: {
      ffmpegPath: (env.FFMPEG_PATH ?? '').trim() || c.ffmpegPath,
      maxSeconds: parseNumber(
        'AUDIO_CLIP_MAX_SECONDS',
        env.AUDIO_CLIP_MAX_SECONDS,
        c.maxSeconds,
        1,
        3600,
        false,
        warnings,
      ),
      bitrate: clipBitrate,
      timeoutSeconds: parseNumber(
        'AUDIO_CLIP_TIMEOUT_SECONDS',
        env.AUDIO_CLIP_TIMEOUT_SECONDS,
        c.timeoutSeconds,
        1,
        3600,
        false,
        warnings,
      ),
      concurrency: parseNumber(
        'AUDIO_CLIP_CONCURRENCY',
        env.AUDIO_CLIP_CONCURRENCY,
        c.concurrency,
        1,
        64,
        true,
        warnings,
      ),
    },
    worker: parseWorkerConfig(env, warnings),
    tts: parseTtsConfig(env, warnings),
  };
}

/** WP16 settings; a bad value is reported and the default used. */
export function parseWorkerConfig(env: Env, warnings: string[]): WorkerConfig {
  const w = DEFAULT_WORKER;
  const num = (name: string, fallback: number, min: number, max: number, integer: boolean) =>
    parseNumber(name, env[name], fallback, min, max, integer, warnings);
  return {
    leaseSeconds: num('WORKER_LEASE_SECONDS', w.leaseSeconds, 15, 86_400, false),
    maxAttempts: num('WORKER_MAX_ATTEMPTS', w.maxAttempts, 1, 100, true),
    offlineSeconds: num('WORKER_OFFLINE_SECONDS', w.offlineSeconds, 5, 86_400, false),
    pollSeconds: num('WORKER_POLL_SECONDS', w.pollSeconds, 1, 3600, false),
    resultMaxMb: num('WORKER_RESULT_MAX_MB', w.resultMaxMb, 1, 1000, false),
    archiveMatchMin: num('SUBTITLE_ARCHIVE_MATCH_MIN', w.archiveMatchMin, 0, 101, false),
  };
}

/** WP17 settings; a bad value is reported and the default used. */
export function parseTtsConfig(env: Env, warnings: string[]): TtsConfig {
  const t = DEFAULT_TTS;
  const num = (name: string, fallback: number, min: number, max: number, integer: boolean) =>
    parseNumber(name, env[name], fallback, min, max, integer, warnings);
  const minSeconds = num('VOICE_CLIP_MIN_SECONDS', t.voiceClipMinSeconds, 1, 600, false);
  return {
    chapterMaxMb: num('TTS_CHAPTER_MAX_MB', t.chapterMaxMb, 1, 100_000, false),
    previewSeconds: num('TTS_PREVIEW_SECONDS', t.previewSeconds, 5, 3600, false),
    maxSentence: num('TTS_MAX_SENTENCE', t.maxSentence, 20, 1000, true),
    maxSpacedSentence: num('TTS_MAX_SPACED_SENTENCE', t.maxSpacedSentence, 60, 3000, true),
    voiceClipMaxMb: num('VOICE_CLIP_MAX_MB', t.voiceClipMaxMb, 1, 10_000, false),
    voiceClipMinSeconds: minSeconds,
    voiceClipMaxSeconds: Math.max(
      minSeconds,
      num('VOICE_CLIP_MAX_SECONDS', t.voiceClipMaxSeconds, 1, 3600, false),
    ),
    scriptTimeoutSeconds: num(
      'TTS_SCRIPT_TIMEOUT_SECONDS',
      t.scriptTimeoutSeconds,
      5,
      86_400,
      false,
    ),
    aacBitrate: parseBitrate('TTS_AAC_BITRATE', env.TTS_AAC_BITRATE, t.aacBitrate, warnings),
    fixTimeoutSeconds: num(
      'PRONUNCIATION_REGEX_TIMEOUT_SECONDS',
      t.fixTimeoutSeconds,
      1,
      3600,
      false,
    ),
    clipKeepDays: num('TTS_CLIP_KEEP_DAYS', t.clipKeepDays, 1, 3650, false),
    clipMaxCharacters: num('TTS_CLIP_MAX_CHARACTERS', t.clipMaxCharacters, 10, 10_000, true),
    readAloudDeviceIdleSeconds: num(
      'READ_ALOUD_DEVICE_IDLE_SECONDS',
      t.readAloudDeviceIdleSeconds,
      10,
      3600,
      false,
    ),
    readAloudPcWaitSeconds: num(
      'READ_ALOUD_PC_WAIT_SECONDS',
      t.readAloudPcWaitSeconds,
      2,
      3600,
      false,
    ),
    readAloudPollWaitSeconds: num(
      'READ_ALOUD_POLL_WAIT_SECONDS',
      t.readAloudPollWaitSeconds,
      1,
      60,
      false,
    ),
  };
}

function parseBitrate(
  name: string,
  raw: string | undefined,
  fallback: string,
  warnings: string[],
): string {
  const value = (raw ?? '').trim();
  if (value === '') return fallback;
  if (/^\d{2,3}k$/i.test(value)) return value.toLowerCase();
  warnings.push(`${name}: "${value}" is not like 96k; using ${fallback}.`);
  return fallback;
}

/** WP13 settings; bad values fall back to the defaults. */
export function parseFontConfig(env: Env, warnings: string[]): FontConfig {
  return {
    maxMb: parseNumber(
      'FONT_MAX_MB',
      env.FONT_MAX_MB,
      DEFAULT_FONT_CONFIG.maxMb,
      1,
      1000,
      true,
      warnings,
    ),
    googleTimeoutSeconds: parseNumber(
      'GOOGLE_FONTS_TIMEOUT_SECONDS',
      env.GOOGLE_FONTS_TIMEOUT_SECONDS,
      DEFAULT_FONT_CONFIG.googleTimeoutSeconds,
      5,
      600,
      true,
      warnings,
    ),
  };
}

/** WP3b settings; bad values fall back to the defaults like the other WP1+ settings. */
export function parseCountsConfig(env: Env, warnings: string[]): CountsConfig {
  const d = DEFAULT_COUNTS_CONFIG;
  const num = (name: string, fallback: number, min: number, max: number, integer = true) =>
    parseNumber(name, env[name], fallback, min, max, integer, warnings);
  const bool = (name: string, fallback: boolean) =>
    parseBoolean(name, env[name], fallback, warnings);
  return {
    background: bool('COUNT_BACKGROUND', d.background),
    concurrency: num('COUNT_CONCURRENCY', d.concurrency, 1, 4),
    perMinute: num('COUNT_PER_MINUTE', d.perMinute, 0, 100_000, false),
    timeoutSeconds: num('COUNT_TIMEOUT_SECONDS', d.timeoutSeconds, 5, 3600),
    startTimeoutSeconds: num('COUNT_START_TIMEOUT_SECONDS', d.startTimeoutSeconds, 5, 3600),
    maxMemoryMb: num('COUNT_MAX_MEMORY_MB', d.maxMemoryMb, 128, 16_384),
    booksPerProcess: num('COUNT_BOOKS_PER_PROCESS', d.booksPerProcess, 1, 1_000_000),
    nice: num('COUNT_NICE', d.nice, 0, 19),
    maxConsecutiveFailures: num(
      'COUNT_MAX_CONSECUTIVE_FAILURES',
      d.maxConsecutiveFailures,
      1,
      1_000_000,
    ),
    importFixMode: parseFixMode(env.COUNT_IMPORT_FIX_MODE, d.importFixMode, warnings),
    restrictFixToAnchor: bool('COUNT_RESTRICT_FIX_TO_ANCHOR', d.restrictFixToAnchor),
  };
}

function parseFixMode(
  value: string | undefined,
  fallback: CountFixMode,
  warnings: string[],
): CountFixMode {
  if (value === undefined || value.trim() === '') return fallback;
  const modes: CountFixMode[] = ['Off', 'Standard', 'Extended'];
  const mode = modes.find((m) => m.toLowerCase() === value.trim().toLowerCase());
  if (mode) return mode;
  warnings.push(
    `COUNT_IMPORT_FIX_MODE: "${value}" is not one of ${modes.join(', ')}; using ${fallback}.`,
  );
  return fallback;
}

export function parseNumber(
  name: string,
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
  integer: boolean,
  warnings: string[],
): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value.trim());
  if (Number.isFinite(n) && n >= min && n <= max && (!integer || Number.isInteger(n))) return n;
  const kind = integer ? 'a whole number' : 'a number';
  warnings.push(`${name}: "${value}" is not ${kind} from ${min} to ${max}; using ${fallback}.`);
  return fallback;
}

export function parseBoolean(
  name: string,
  value: string | undefined,
  fallback: boolean,
  warnings: string[],
): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const v = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  warnings.push(`${name}: "${value}" is not true or false; using ${fallback}.`);
  return fallback;
}

export function formatTime(t: SnapshotTime): string {
  return `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
}
