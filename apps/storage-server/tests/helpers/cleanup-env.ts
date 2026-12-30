/**
 * WP20a test environment: a synthetic Calibre root with a "japanese-library", the reader's
 * database and indexer (holding ingest while a cleanup batch runs, as in src/index.ts),
 * cleanup.db, the CleanupService (no timer) and an app with the cleanup routes.
 */
import type Database from 'better-sqlite3';
import { createApp } from '../../src/app';
import { CalibreIndexer } from '../../src/calibre/indexer';
import { listLibraries, updateLibrary } from '../../src/calibre/libraries';
import { createApplyToken } from '../../src/cleanup/apply-tokens';
import { initCleanupDatabase } from '../../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../../src/cleanup/settings';
import { CleanupService, type CleanupServiceOptions } from '../../src/cleanup/cleanup-service';
import {
  AudioCleanupService,
  type AudioCleanupOptions,
} from '../../src/cleanup/audio/audio-cleanup-service';
import { ENGLISH_AUDIO } from '../../src/cleanup/audio/library';
import type { CleanupOptions } from '../../src/cleanup/routes';
import { initDatabase } from '../../src/db/database';
import { createToken } from '../../src/db/tokens';
import { listUsers } from '../../src/db/users';
import { CalibreRoot, type LibraryFixture } from './calibre-fixture';
import { testCalibreConfig, testConfig } from './test-app';

export interface CleanupEnv {
  dbDir: string;
  /** The indexer's cache folder (the reader's Calibre snapshots). */
  cacheDir: string;
  root: CalibreRoot;
  lib: LibraryFixture;
  db: Database.Database;
  cleanupDb: Database.Database;
  indexer: CalibreIndexer;
  service: CleanupService;
  /** The audiobook cleanup (WP21a), when asked for. */
  audio: AudioCleanupService | null;
  /** WP22b: the English library's audiobook cleanup, when asked for. */
  english: AudioCleanupService | null;
  app: ReturnType<typeof createApp>;
  libraryId: () => string;
  userToken: () => string;
  applyToken: () => string;
  /** Snapshot + ingest now (the indexer's next poll). */
  index: () => Promise<void>;
  /** Writes a synced record for a reader book (reader data). */
  addReaderData: (bookId: string, kind?: string) => void;
  readerBook: (calibreUuid: string) => { bookId: string; missing: boolean } | null;
  logs: string[];
  close: () => Promise<void>;
}

let rev = 1000;

/** The library the hand-checked books' Calibre numbers belong to (cleanup.db 89). */
export function pinLabels(db: Database.Database, libraryId: string, prefix: '' | 'n' = ''): void {
  db.prepare('INSERT OR REPLACE INTO label_libraries (prefix, library_id) VALUES (?, ?)').run(
    prefix,
    libraryId,
  );
}

/** Chooses the library manga move to, as Settings does. */
export function moveMangaTo(db: Database.Database, libraryId: string): void {
  updateSettings(db, { move: { ...getSettings(db).move, targetLibraryId: libraryId } });
}

export async function makeCleanupEnv({
  leaseSeconds,
  service: serviceOptions = {},
  audio: audioOptions,
  english: englishOptions,
}: {
  leaseSeconds?: number;
  service?: Partial<CleanupServiceOptions>;
  audio?: Partial<AudioCleanupOptions>;
  /** WP22b: the English library's service beside the Japanese one (its library is set here). */
  english?: Partial<AudioCleanupOptions>;
} = {}): Promise<{
  env: CleanupEnv;
  setup: () => Promise<void>;
}> {
  const root = new CalibreRoot();
  const lib = root.library('japanese-library');
  const calibre = testCalibreConfig({ dir: root.dir, thumbBackground: false });
  const config = testConfig({ calibre });
  const state = initDatabase(config.dbDir, config.dataRoot);
  if (!state.ok) throw new Error(state.error);
  const cleanupState = initCleanupDatabase(config.dbDir);
  if (!cleanupState.ok) throw new Error(cleanupState.error);
  const db = state.db;
  const logs: string[] = [];
  const log = (m: string) => logs.push(m);
  const logError = (m: string, err?: unknown) =>
    logs.push(`ERROR ${m}${err ? ` ${(err as Error).message ?? err}` : ''}`);
  // The indexer asks the service (made just below) whether a batch holds the library.
  const indexer = new CalibreIndexer({
    db,
    config: calibre,
    dbDir: config.dbDir,
    dataRoot: config.dataRoot,
    log,
    logError,
    holdIngest: (id) => service.holdsIngest(id),
    wantsIngest: (id) => service.wantsIngest(id),
  });
  const service = new CleanupService({
    cleanup: cleanupState.db,
    main: db,
    calibreDir: root.dir,
    cacheDir: calibre.cacheDir,
    indexerEnabled: () => indexer.status.enabled,
    leaseSeconds,
    log,
    logError,
    ...serviceOptions,
  });
  const audio = audioOptions
    ? new AudioCleanupService({
        db: cleanupState.db,
        secrets: service.secrets,
        lock: service.diskLock,
        pace: service.diskPace,
        roots: null,
        tools: { ffprobePath: 'ffprobe', ffmpegPath: 'ffmpeg' },
        aiRunner: service.aiRunner,
        log,
        logError,
        ...audioOptions,
      })
    : null;
  // WP22b: the English library's service, as index.ts makes it (the Japanese one's partner).
  let englishRef: AudioCleanupService | null = null;
  if (audio && englishOptions) {
    const o = audio as unknown as { opts: AudioCleanupOptions };
    o.opts.otherStage7 = () => englishRef?.stage7Brief() ?? null;
    o.opts.otherSwitchRunning = () => englishRef?.switchRunning() ?? false;
  }
  const english =
    audio && englishOptions
      ? new AudioCleanupService({
          db: cleanupState.db,
          secrets: service.secrets,
          lock: service.diskLock,
          pace: service.diskPace,
          roots: null,
          tools: { ffprobePath: 'ffprobe', ffmpegPath: 'ffmpeg' },
          aiRunner: service.aiRunner,
          library: ENGLISH_AUDIO,
          otherReading: () => audio.readingNow(),
          otherStage7: () => audio.stage7Brief(),
          otherSwitchRunning: () => audio.switchRunning(),
          log,
          logError,
          ...englishOptions,
        })
      : null;
  englishRef = english;
  const cleanup: CleanupOptions = {
    service,
    audio,
    ...(english ? { audioLibraries: { english } } : {}),
  };
  const app = createApp({
    config,
    database: state,
    version: '9.9.9-test',
    catalog: { thumbnails: null, indexer: indexer.status, calibreDir: root.dir },
    cleanup,
  });
  const libraryId = () => {
    const l = listLibraries(db).find((x) => x.folder === 'japanese-library');
    if (!l) throw new Error('library not discovered');
    return l.id;
  };
  const env: CleanupEnv = {
    dbDir: config.dbDir,
    cacheDir: calibre.cacheDir,
    root,
    lib,
    db,
    cleanupDb: cleanupState.db,
    indexer,
    service,
    audio,
    english,
    app,
    libraryId,
    userToken: () => createToken(db, listUsers(db)[0].id, 'test').token,
    applyToken: () => createApplyToken(cleanupState.db, 'sidecar').token,
    index: async () => {
      lib.age();
      await indexer.checkLibrary(listLibraries(db).find((l) => l.id === libraryId())!);
    },
    addReaderData: (bookId, kind = 'book-favorite') => {
      const user = listUsers(db)[0];
      rev++;
      db.prepare(
        `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, deleted_at, rev, data, received_at)
         VALUES (?, ?, ?, ?, 'test-device', ?, NULL, ?, '{"favorite":true}', ?)`,
      ).run(user.id, kind, `${bookId}:${rev}`, bookId, Date.now(), rev, Date.now());
    },
    readerBook: (uuid) => {
      const r = db
        .prepare(
          `SELECT book_id, missing_at FROM book_sources WHERE kind = 'calibre' AND calibre_uuid = ?`,
        )
        .get(uuid) as { book_id: string; missing_at: number | null } | undefined;
      return r ? { bookId: r.book_id, missing: r.missing_at !== null } : null;
    },
    logs,
    close: async () => {
      await english?.stop();
      await audio?.stop();
      await service.stop();
      await indexer.stop();
      cleanupState.db.close();
      db.close();
    },
  };
  return {
    env,
    setup: async () => {
      await indexer.start({ timer: false });
      updateLibrary(db, libraryId(), { language: 'ja', enabled: true });
      // English books part A: no folder default any more; the library to clean is chosen (as
      // cleanup.db 62 writes it on a server with the reader's libraries).
      if (getSettings(cleanupState.db).targetLibraryId === null)
        updateSettings(cleanupState.db, { targetLibraryId: libraryId() });
      // What a user sets for their own libraries: none of it is a default of the app.
      updateSettings(cleanupState.db, {
        customTags: ['PeepoHappyBooks', 'alpindale', 'TMW-collection-*'],
        takeOffTags: ['ln', 'needs-metadata', 'metadata-processed', 'metadata-unmatched'],
      });
      const manga = listLibraries(db).find((l) => l.folder === 'manga-library');
      if (manga) moveMangaTo(cleanupState.db, manga.id);
      pinLabels(cleanupState.db, libraryId());
      await env.index();
    },
  };
}

/** A heartbeat in which every sidecar check passes. */
export function healthyHeartbeat(trashRestore = true) {
  const names = [
    'content_server',
    'login',
    'versions_match',
    'illustrator_column',
    'quarantine_writable',
    'trash_restore',
  ];
  return {
    version: 'test',
    calibredb: 'calibredb (calibre 9.18.0)',
    serverVersion: 'calibre 9.18.0',
    trashRestore,
    libraries: ['japanese-library', 'english-library'],
    checks: names.map((name) => ({ name, ok: name === 'trash_restore' ? trashRestore : true })),
  };
}
