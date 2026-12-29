// First: the health answerer is up while the rest of the program loads (health/answerer.ts).
import './health/start';
import { databaseUnavailable, startStep, startUpDone } from './health/answerer';
import type { CatalogOptions } from './api/catalog-routes';
import { AiCore } from './ai/core';
import { startSummaryTest } from './summaries/test-start';
import { bookEpub, startSummaries } from './summaries/start';
import { createApp } from './app';
import { CalibreIndexer, snapshotFile } from './calibre/indexer';
import { configureSnapshotCopy, configureSnapshotLockWarning } from './calibre/snapshot';
import path from 'path';
import { SearchRunner } from './catalog/search-runner';
import { syncUserTerms } from './catalog/user-terms';
import { CharCountService } from './counts/count-service';
import { ThumbnailService } from './thumbnails/thumbnails';
import { FatalConfigError, formatTime, loadConfig, LoadedConfig } from './config';
import { initDatabase } from './db/database';
import { scheduleSnapshots, snapshotDir, SnapshotScheduler } from './snapshot';
import { UploadService } from './uploads/service';
import { UploadStore } from './uploads/upload-store';
import { SERVER_BUILT_AT, SERVER_VERSION } from './version';
import { captureConsole, serverLogs } from './logs/recent-logs';
import { AudioWriter } from './audio/audio-write';
import { ClipService } from './audio/clip-service';
import { MergeService } from './audio/merge-service';
import { MergeWorkdir } from './audio/merge-workdir';
import { AudioScanService } from './audio/scan-service';
import { SubtitleJobService } from './audio/subtitle-jobs';
import { putBookWords, readBookText } from './audio/subtitle-text';
import { TtsJobService } from './audio/tts-jobs';
import { TtsModelService } from './audio/tts-models';
import { SentenceAudioService } from './audio/sentence-audio';
import { SpeakerBookService } from './audio/speakers/speaker-book';
import { SpeakerJobService } from './audio/speakers/speaker-jobs';
import { SpeakerModelService } from './audio/speakers/speaker-models';
import { SpeakerStore } from './audio/speakers/speaker-store';
import { SpeakerVoices } from './audio/speakers/speaker-voices';
import { OcrJobService } from './ocr/ocr-jobs';
import { OcrStore } from './ocr/ocr-store';
import { OcrSettingsStore } from './ocr/ocr-settings';
import { PageService } from './pages/page-service';
import { loopLagMs } from './cleanup/loop-lag';
import { setPagesProgress } from './progress/sources/pages';
import { OcrBulk } from './ocr/ocr-bulk';
import { ReadAloudService } from './audio/read-aloud';
import { getBookFor } from './catalog/queries';
import { VoiceChoiceService } from './audio/tts-voice-choice';
import { FixRunner } from './pronunciation/fix-runner';
import { FixService } from './pronunciation/fix-service';
import { countImportOptions } from './counts/counter-bundle';
import { IllustrationService } from './catalog/illustrations';
import { VoiceService } from './voices/voice-service';
import { VoiceStore } from './voices/voice-store';
import { initCleanupDatabase } from './cleanup/cleanup-db';
import { CleanupService } from './cleanup/cleanup-service';
import { AudioCleanupService } from './cleanup/audio/audio-cleanup-service';
import { ENGLISH_AUDIO, JAPANESE_AUDIO } from './cleanup/audio/library';
import { calibreLibraryForAudio } from './cleanup/audio/ebook-target';
import { switchReader } from './cleanup/audio/switch-reader';
import {
  audioLabelsReader,
  ebookLabelsReader,
  englishLabelsReader,
  readerAudioState,
  readerWrittenFiles,
} from './cleanup/audio-stage3-inputs';
import type { CleanupOptions } from './cleanup/routes';
import { onStagePaused } from './cleanup/stages';
import { setOnMovePaused } from './cleanup/move/state';
import { setOnLangMovePaused } from './cleanup/move/lang-state';
import { setOnFormatsPaused } from './cleanup/formats/state';
import { onAudioStagePaused } from './cleanup/audio/audio-stages';
import { parseNotificationsConfig } from './notifications/config';
import { NotificationService } from './notifications/service';
import { NotificationWatcher } from './notifications/watcher';
import { NativelyLevels } from './natively/levels';
import { EditionLinks } from './editions/service';
import { Audience } from './audience/service';
import { AudienceLookup } from './audience-lookup/service';
import { getSettings } from './cleanup/settings';
import { audienceLookupMissing } from './readiness/features';
import { StoreRatings } from './ratings/service';
import { BookReviews } from './reviews/service';
import { startReadersSay } from './reviews/readers-say-start';
import { openReviewsDb, reviewsDbPath } from './reviews/reviews-db';
import { BookmeterSync } from './bookmeter/service';
import { HardcoverSync } from './hardcover/service';
import { HardcoverTokenStore } from './hardcover/secrets';
import { SeriesArrivals } from './series-arrivals/service';

// Every console line is also kept (secrets removed) for the bug report (WP18).
captureConsole(serverLogs);

startStep('reading the settings');
let loaded: LoadedConfig;
try {
  loaded = loadConfig(process.env);
} catch (err) {
  if (err instanceof FatalConfigError) {
    console.error(err.message);
    process.exit(1);
  }
  throw err;
}

const { config, warnings } = loaded;
serverLogs.configure({
  maxLines: config.logs.bufferLines,
  secrets: config.authToken ? [config.authToken] : [],
});
for (const warning of warnings) console.warn(`Warning: ${warning}`);
// A metadata.db copy (index or cleanup batch) that kept Calibre waiting is logged (2026-11-27).
configureSnapshotLockWarning(config.calibre.lockWarnSeconds);
configureSnapshotCopy({
  maxLockSeconds: config.calibre.lockMaxSeconds,
  coldPageMs: config.calibre.coldPageMs,
  trySeconds: config.calibre.copyTrySeconds,
});

startStep('opening ttsu.db');
// If the database can't be opened, the server still starts and /api/v1 reports the
// reason (health answers 503).
const database = initDatabase(config.dbDir, config.dataRoot);
// Manga part E: the OCR settings (the counter reads the picture-book threshold).
const ocrSettings = database.ok ? new OcrSettingsStore(database.db) : null;
if (!database.ok) console.error(`Error: database unavailable: ${database.error}`);
if (!database.ok) databaseUnavailable();

// The shared AI layer (book summaries session 1): the provider keys and settings, the model
// checks, the batch tests and the one monthly spending limit, in ttsu.db. Works without
// cleanup.db.
const aiCore = database.ok ? new AiCore({ db: database.db, dbDir: config.dbDir }) : null;
aiCore?.start();

startStep('opening cleanup.db');
// The Calibre library cleanup (WP20a): its own database beside ttsu.db. Optional: when it
// can't open, only the cleanup routes are off. Opening it the first time after the shared AI
// layer moves its AI keys, settings and spending to ttsu.db first (cleanup/ai-move.ts).
const cleanupDb = database.ok ? initCleanupDatabase(config.dbDir, { mainDb: database.db }) : null;
if (cleanupDb && !cleanupDb.ok) console.error(`Error: library cleanup is off: ${cleanupDb.error}`);
const cleanupOptions: CleanupOptions = { service: null, error: 'the database is unavailable' };
// The tags you added to "Tags you can pick" with two names are one tag in the Library
// (catalog/user-terms.ts): set once both databases are open, before anything reads the terms.
if (database.ok) syncUserTerms(database.db, cleanupDb?.ok ? cleanupDb.db : null);

startStep('setting up notifications and snapshots');
// Notifications (N1): Discord and Gmail. Optional: when it can't start, everything else runs.
let notifications: NotificationService | null = null;
if (database.ok) {
  try {
    const notifyWarnings: string[] = [];
    notifications = new NotificationService({
      db: database.db,
      dbDir: config.dbDir,
      config: parseNotificationsConfig(process.env, notifyWarnings),
    });
    for (const warning of notifyWarnings) console.warn(`Warning: ${warning}`);
  } catch (err) {
    console.error('Error: notifications are off:', err);
  }
}

let snapshots: SnapshotScheduler | null = null;
let cleanupSnapshots: SnapshotScheduler | null = null;
if (database.ok) {
  try {
    snapshots = scheduleSnapshots({
      db: database.db,
      dir: snapshotDir(config.dbDir),
      time: config.snapshotTime,
      keep: config.snapshotKeep,
      onResult: (ok, error) => notifications?.snapshotResult('ttsu', ok, error),
      onLeftovers: (files) => notifications?.snapshotLeftovers('ttsu', files),
    });
  } catch (err) {
    console.error('Error: could not schedule database snapshots:', err);
  }
  if (cleanupDb?.ok) {
    try {
      cleanupSnapshots = scheduleSnapshots({
        db: cleanupDb.db,
        dir: snapshotDir(config.dbDir),
        time: config.snapshotTime,
        keep: config.snapshotKeep,
        prefix: 'cleanup',
        onResult: (ok, error) => notifications?.snapshotResult('cleanup', ok, error),
        onLeftovers: (files) => notifications?.snapshotLeftovers('cleanup', files),
      });
    } catch (err) {
      console.error('Error: could not schedule cleanup.db snapshots:', err);
    }
  }
}

startStep('setting up the library cleanup');
// Calibre indexer and thumbnails (WP2). Optional: when CALIBRE_DIR is unset or
// unusable, the catalog routes report it and everything else works.
let indexer: CalibreIndexer | null = null;
let thumbnails: ThumbnailService | null = null;
let counts: CharCountService | null = null;
let pages: PageService | null = null;
const catalog: CatalogOptions = {
  thumbnails: null,
  counts: null,
  indexer: { enabled: false, error: 'CALIBRE_DIR is not set' },
};
let cleanup: CleanupService | null = null;
if (database.ok && cleanupDb?.ok) {
  try {
    cleanup = new CleanupService({
      // Manga part E 12b: the OCR jobs are made later (with the GPU worker's queue).
      ocrPages: () => ocrJobs,
      cleanup: cleanupDb.db,
      main: database.db,
      calibreDir: config.calibre.dir,
      cacheDir: config.calibre.cacheDir,
      indexerEnabled: () => catalog.indexer.enabled,
      dbDir: config.dbDir,
      countImport: countImportOptions(config.counts),
      aiCore: aiCore ?? undefined,
      // WP20g: the Calibre import's source folders (read only); null = the import is off.
      bookSourcesDir: config.cleanupBookSources ?? null,
      calibreDiskDir: config.calibre.diskDir,
    });
    cleanupOptions.service = cleanup;
    // WP22b: the English library's service (made below): the Japanese daily run and switch wait
    // while the English one runs (one at a time: they share the sidecar and the reader's hold).
    let englishRef: AudioCleanupService | null = null;
    // Stage 8 (WP21g; English part H2): the Calibre library whose audio folder is the audio
    // library's (the reader's own setting), read only: the indexer's snapshot copy, and its
    // folder under CALIBRE_DIR for the covers.
    const ebookTarget = (folder: string) => () => {
      const lib = calibreLibraryForAudio(database.db, folder);
      if (!lib) return null;
      return {
        libraryId: lib.id,
        snapshotFile: snapshotFile(config.calibre.cacheDir!, lib.id),
        libraryDir: path.join(config.calibre.dir!, lib.folder),
      };
    };
    // The audiobook cleanup (WP21a): analysis only, shares the disk lock and the settings.
    cleanupOptions.audio = new AudioCleanupService({
      otherStage7: () => englishRef?.stage7Brief() ?? null,
      otherSwitchRunning: () => englishRef?.switchRunning() ?? false,
      db: cleanupDb.db,
      secrets: cleanup.secrets,
      lock: cleanup.diskLock,
      pace: cleanup.diskPace,
      roots: config.cleanupAudio
        ? {
            torrents: config.cleanupAudio.torrentsDir,
            library: config.cleanupAudio.libraryDir,
            media: config.cleanupAudio.mediaDir,
          }
        : null,
      tools: {
        ffprobePath: config.audio.merge.ffprobePath,
        ffmpegPath: config.audio.merge.ffmpegPath,
        fpcalcPath: (process.env.FPCALC_PATH ?? '').trim() || 'fpcalc',
        faadPath: (process.env.FAAD_PATH ?? '').trim() || 'faad',
      },
      readLabels: audioLabelsReader(cleanupDb.db, config.dbDir),
      // Stage 8 (WP21g): the Calibre library whose audio folder is `japanese` (japanese-library,
      // the Calibre cleanup's target library before part H2 took it from the reader's setting).
      calibre:
        config.calibre.dir && config.calibre.cacheDir
          ? ebookTarget(JAPANESE_AUDIO.folder)
          : undefined,
      readEbookLabels: ebookLabelsReader(cleanupDb.db, config.dbDir),
      // One AI runner for every cleanup stage that asks the models (WP20e).
      aiRunner: cleanup.aiRunner,
      readerWrittenFiles: config.cleanupAudio
        ? readerWrittenFiles(database.db, config.cleanupAudio.libraryDir)
        : undefined,
      // Stage 6 (WP21e-1): the reader's audio links and folders before and after the build.
      readerState: readerAudioState(database.db),
      // Stage 4 (WP21c) asks through the Calibre cleanup's fetch queue and container.
      fetchQueue: cleanup.fetchQueue,
      fetcherStatus: () => cleanup?.fetcher() ?? null,
    });
    const audioCleanup = cleanupOptions.audio;
    // WP22a: the English audiobook library, stages 1-5 (analysis only). Its own roots, labels
    // and stage rows; the disk lock, the fetch queue and the AI runner are the Japanese one's,
    // and it gives the disk to the Japanese library as both give it to Calibre.
    const englishAudio = config.cleanupAudioEn
      ? new AudioCleanupService({
          db: cleanupDb.db,
          secrets: cleanup.secrets,
          lock: cleanup.diskLock,
          pace: cleanup.diskPace,
          library: ENGLISH_AUDIO,
          otherReading: () => audioCleanup.readingNow(),
          // WP22b: the English daily run starts after the day's Japanese one.
          otherStage7: () => audioCleanup.stage7Brief(),
          otherSwitchRunning: () => audioCleanup.switchRunning(),
          roots: {
            torrents: config.cleanupAudioEn.torrentsDir,
            library: config.cleanupAudioEn.libraryDir,
            // WP22b: the build, the switch and the daily run read media/audiobooks (the parent).
            media: config.cleanupAudio?.mediaDir ?? null,
          },
          readerWrittenFiles: readerWrittenFiles(
            database.db,
            config.cleanupAudioEn.libraryDir,
            ENGLISH_AUDIO.folder,
          ),
          readerState: readerAudioState(database.db),
          tools: {
            ffprobePath: config.audio.merge.ffprobePath,
            ffmpegPath: config.audio.merge.ffmpegPath,
            fpcalcPath: (process.env.FPCALC_PATH ?? '').trim() || 'fpcalc',
            faadPath: (process.env.FAAD_PATH ?? '').trim() || 'faad',
          },
          readLabels: englishLabelsReader(cleanupDb.db, config.dbDir),
          // English part H2: stage 8 with the Calibre library whose audio folder is `english`.
          calibre:
            config.calibre.dir && config.calibre.cacheDir
              ? ebookTarget(ENGLISH_AUDIO.folder)
              : undefined,
          readEbookLabels: ebookLabelsReader(cleanupDb.db, config.dbDir, 'english'),
          aiRunner: cleanup.aiRunner,
          fetchQueue: cleanup.fetchQueue,
          fetcherStatus: () => cleanup?.fetcher() ?? null,
        })
      : null;
    cleanupOptions.audioLibraries = englishAudio ? { english: englishAudio } : {};
    englishRef = englishAudio;
    // WP22a, test-only: a rehearsal container follows the live server's disk use (it reads
    // nothing while the live cleanup holds, waits for or applies on the disk, or an audiobook
    // stage there analyses). Unreachable counts as busy.
    const followUrl = (process.env.CLEANUP_DISK_FOLLOW_URL ?? '').trim();
    if (followUrl) {
      let busy: string | null = 'the live server has not been asked yet';
      const ask = async () => {
        try {
          const r = await fetch(`${followUrl.replace(/\/+$/, '')}/api/v1/cleanup/audio/status`, {
            headers: {
              Authorization: `Bearer ${(process.env.CLEANUP_DISK_FOLLOW_TOKEN ?? '').trim()}`,
            },
            signal: AbortSignal.timeout(10_000),
          });
          const s = (await r.json()) as {
            lock?: {
              holder?: { owner: string } | null;
              waiting?: { owner: string }[];
              calibreApplying?: string | null;
            };
            stages?: { stage: number; mode: string; state: string }[];
          };
          const l = s.lock;
          busy =
            l?.calibreApplying ??
            l?.holder?.owner ??
            l?.waiting?.[0]?.owner ??
            (s.stages ?? [])
              .find(
                (x) =>
                  [1, 2, 3, 4, 6, 7].includes(x.stage) &&
                  x.mode !== 'off' &&
                  x.state === 'analysing',
              )
              ?.stage?.toString()
              ?.replace(/^/, 'the live audiobook stage ') ??
            null;
        } catch (err) {
          busy = `the live server can't be asked (${(err as Error).message})`;
        }
      };
      void ask();
      setInterval(() => void ask(), 5000).unref();
      cleanup.diskLock.followOther(() => (busy ? `Live server: ${busy}` : null));
      console.log(`Cleanup: following the disk use of ${followUrl} (rehearsal)`);
    }
    cleanup.onAnswerArrived(() => {
      audioCleanup.answerArrived();
      englishAudio?.answerArrived();
    });
  } catch (err) {
    console.error('Error: library cleanup is off:', err);
    cleanupOptions.error = (err as Error).message;
  }
} else if (cleanupDb && !cleanupDb.ok) {
  cleanupOptions.error = cleanupDb.error;
}
// Uploads (WP7b): files in DATA_DIR/.uploads, books in an indexed library.
let uploadStore: UploadStore | null = null;
if (database.ok && config.calibre.dir) {
  const store = new UploadStore(config.dataRoot);
  try {
    store.init();
    uploadStore = store;
  } catch (err) {
    console.error('Error: uploads are off, the upload folder is unusable:', err);
  }
}

startStep('setting up the library services and the indexer');
// The Natively level (2026-11-24): the server reads linked books' levels from Natively.
// NATIVELY_LEVELS=0 turns it off; NATIVELY_BASE_URL points it at a stand-in (e2e).
const natively =
  database.ok && process.env.NATIVELY_LEVELS !== '0'
    ? new NativelyLevels({
        db: database.db,
        baseUrl: process.env.NATIVELY_BASE_URL || undefined,
      })
    : null;

// Store ratings (2026-11-25): first filled from the cleanup's cached store pages; refreshed
// through the cleanup's fetch queue (its container and VPN) when switched on.
const ratings = database.ok
  ? new StoreRatings({
      db: database.db,
      cacheDir: config.calibre.cacheDir ?? null,
      queue: () => cleanup?.fetchQueue ?? null,
    })
  : null;
if (cleanup && ratings) cleanup.onAnswerArrived(() => ratings.answerArrived());

// Whom each book is for (2026-12-28): worked out from what the cleanup saved, after every index.
const audience = database.ok
  ? new Audience({
      db: database.db,
      cleanup: cleanupDb?.ok ? cleanupDb.db : null,
      cache: config.calibre.cacheDir ? path.join(config.calibre.cacheDir, 'cleanup') : null,
    })
  : null;

// New light novels the Audience has no clue for (2026-12-28): BookLive and two models, after the
// daily run (off until switched on in the cleanup's settings).
const audienceLookup =
  audience && cleanup
    ? new AudienceLookup({
        db: audience.db,
        cleanup: cleanup.db,
        queue: cleanup.fetchQueue,
        runner: cleanup.aiRunner,
        settings: () => {
          const { audienceLookup: mode, audienceAgainDays } = getSettings(cleanup!.db).arrivals;
          return { mode, againDays: audienceAgainDays };
        },
        blocked: () =>
          aiCore
            ? (audienceLookupMissing({ cleanup: cleanupOptions, ai: aiCore })[0]?.text ?? null)
            : 'The AI layer is off.',
        noClue: () => audience.noClue(),
        fill: (answers) =>
          audience.addLookedUp(
            answers.map((a) => ({ bookId: a.bookId, value: a.side === 'M' ? 1 : 2, note: a.note })),
          ),
      })
    : null;

// A book's editions in other languages and its manga adaptations (2026-12-08): rebuilt from the
// keys after every index; RanobeDB answers asked through the cleanup's fetch queue.
// EDITIONS=0 turns it off.
const editions =
  database.ok && process.env.EDITIONS !== '0'
    ? new EditionLinks({
        db: database.db,
        // EDITIONS_CACHE_DIR: another cache folder to read the saved answers from (a rehearsal on
        // a copy reads the NAS's cache in place; the editions only ever read it).
        cacheDir: process.env.EDITIONS_CACHE_DIR || (config.calibre.cacheDir ?? null),
        queue: () => cleanup?.fetchQueue ?? null,
      })
    : null;
if (cleanup && editions) cleanup.onAnswerArrived(() => editions.answerArrived());

// Book reviews on the book page (2026-12-02): reviews.db beside ttsu.db; Amazon from the store
// ratings' pages, Natively from the level's, 読書メーター through the same fetch queue.
// BOOK_REVIEWS=0 turns it off.
let reviews: BookReviews | null = null;
if (database.ok && process.env.BOOK_REVIEWS !== '0') {
  try {
    reviews = new BookReviews({
      db: openReviewsDb(reviewsDbPath(config.dbDir)),
      mainDb: database.db,
      queue: () => cleanup?.fetchQueue ?? null,
      cacheDir: config.calibre.cacheDir ?? null,
      natively,
      ratings,
    });
  } catch (err) {
    console.error('Error: book reviews are off, reviews.db is unusable:', err);
  }
}
if (reviews) {
  const r = reviews;
  if (ratings)
    ratings.onPage = (site, id, html, at, merged) => {
      if (site === 'amazon_jp') r.amazonPage(id, html, at);
      else if (site === 'goodreads') r.goodreadsPage(id, html, at, merged);
      else if (site === 'amazon') r.amazonUsPage(id, html, at);
      if (site === 'goodreads') editions?.goodreadsPage(id, html, at);
    };
  if (natively) natively.onPage = (id, html, at) => r.nativelyPage(id, html, at);
  if (cleanup) cleanup.onAnswerArrived(() => r.answerArrived());
} else if (ratings && editions) {
  ratings.onPage = (site, id, html, at) => {
    if (site === 'goodreads') editions.goodreadsPage(id, html, at);
  };
}
// "What readers say" (2026-12-06): the AI card of a book's reviews, on the shared AI layer.
if (reviews && aiCore) startReadersSay(reviews, aiCore);

// Bookmeter sync (2026-11-25): the user's 読書メーター lists, read through the same fetch queue.
// BOOKMETER_SYNC=0 turns it off.
const bookmeter =
  database.ok && process.env.BOOKMETER_SYNC !== '0'
    ? new BookmeterSync({
        db: database.db,
        queue: () => cleanup?.fetchQueue ?? null,
        notifications,
      })
    : null;
if (cleanup && bookmeter) cleanup.onAnswerArrived(() => bookmeter.answerArrived());

// Hardcover shelf sync (2026-12-08): the user's Hardcover shelves with their own token, straight
// from Hardcover's API. Off until switched on in Settings. HARDCOVER_SYNC=0 turns it off.
const hardcover =
  database.ok && process.env.HARDCOVER_SYNC !== '0'
    ? new HardcoverSync({
        db: database.db,
        tokens: new HardcoverTokenStore(database.db, config.dbDir),
        notifications,
      })
    : null;

// New volumes of series you're reading (2026-11-25, docs/design/series-arrivals.md): told once,
// switched on in Settings › Notifications. SERIES_ARRIVALS=0 turns it off.
const seriesArrivals =
  database.ok && process.env.SERIES_ARRIVALS !== '0'
    ? new SeriesArrivals({
        db: database.db,
        notifications,
        arrivalsDoneBefore: () => cleanup?.arrivals.doneBefore() ?? Infinity,
        // Tests only: a round more often than every minute.
        roundMs: (Number(process.env.SERIES_ARRIVALS_ROUND_SECONDS) || 60) * 1000,
      })
    : null;

if (database.ok && config.calibre.dir) {
  try {
    thumbnails = new ThumbnailService({
      db: database.db,
      calibreDir: config.calibre.dir,
      cacheDir: config.calibre.cacheDir,
      concurrency: config.calibre.thumbConcurrency,
      perSecond: config.calibre.thumbPerSecond,
      background: config.calibre.thumbBackground,
      uploads: uploadStore,
    });
    // Character counts (WP3b) are optional too: without the counter the library
    // just shows counts as pending.
    try {
      counts = new CharCountService({
        db: database.db,
        calibreDir: config.calibre.dir,
        config: config.counts,
        uploads: uploadStore,
        ocrBelowChars: () => ocrSettings?.get().pictureBookMaxChars ?? 1,
      });
      console.log(
        `Character counts: ${config.counts.background ? 'on' : 'off (COUNT_BACKGROUND=false)'}, ` +
          `spec ${counts.spec}, counter build ${counts.counter.build}`,
      );
    } catch (err) {
      console.error('Error: character counts are off, the counter is unavailable:', err);
    }
    // The picture reader's pages (2026-12-23): a book's page list on request, and after each
    // index a pass that looks at new and changed books, one at a time (never the counts).
    pages = new PageService({
      db: database.db,
      cacheDir: config.calibre.cacheDir,
      calibreDir: () => (catalog.indexer.enabled ? (catalog.calibreDir ?? null) : null),
      uploads: uploadStore,
      diskDir: config.calibre.diskDir,
      background: config.calibre.pagesBackground,
      pauseMs: config.calibre.pagesPauseMs,
      pauseAtLagMs: config.calibre.pagesPauseAtLagMs,
      lagMs: loopLagMs,
      log: (m) => console.log(m),
      logError: (m, err) => console.error(m, err),
    });
    setPagesProgress(() => pages?.progress() ?? null);
    catalog.pages = pages;
    indexer = new CalibreIndexer({
      db: database.db,
      config: config.calibre,
      dbDir: config.dbDir,
      dataRoot: config.dataRoot,
      thumbnails,
      counts,
      pages,
      natively,
      editions,
      ratings,
      audience,
      holdIngest: (libraryId) => cleanup?.holdsIngest(libraryId) ?? false,
      wantsIngest: (libraryId) => cleanup?.wantsIngest(libraryId) ?? false,
      // Calibre metadata editing: what the index saw change, sorted out (whose change it was).
      onFieldChanges: () => cleanup?.sortChanges(),
    });
    catalog.indexer = indexer.status;
    catalog.thumbnails = thumbnails;
    catalog.counts = counts;
    catalog.calibreDir = config.calibre.dir;
    catalog.cacheDir = config.calibre.cacheDir;
    // The book page's illustrations (Season 2 §6): read on request, cached in CACHE_DIR.
    catalog.illustrations = new IllustrationService({
      db: database.db,
      cacheDir: config.calibre.cacheDir,
      calibreDir: () => (catalog.indexer.enabled ? (catalog.calibreDir ?? null) : null),
      uploads: uploadStore,
      importOptions: countImportOptions(config.counts),
      timeoutMs: config.calibre.illustrationsTimeoutSeconds * 1000,
    });
    if (uploadStore) {
      const uploads = new UploadService({
        db: database.db,
        store: uploadStore,
        config: config.uploads,
        calibreDir: config.calibre.dir,
        onAdded: () => {
          thumbnails?.wake();
          counts?.wake();
          pages?.wake();
        },
      });
      uploads.start();
      catalog.uploads = uploads;
      console.log(`Uploads: on, up to ${config.uploads.maxMb} MB, in ${uploadStore.root}`);
    }
    indexer
      .start()
      .catch((err) => console.error('Error: the Calibre indexer could not start:', err));
  } catch (err) {
    console.error('Error: the Calibre indexer could not start:', err);
  }
} else if (!config.calibre.dir) {
  console.log('Calibre indexer is off: CALIBRE_DIR is not set');
}

// Searches with a /regex/ run in a worker thread that can be stopped (WP7a).
const search = database.ok
  ? new SearchRunner({
      db: database.db,
      file: database.file,
      timeoutSeconds: config.search.regexTimeoutSeconds,
      logError: (m, err) => console.error(`Error: ${m}:`, err),
    })
  : null;
catalog.search = search;

startStep('setting up audiobooks');
// Audiobook index and streaming (WP15): optional. WP15f: merged files are the only thing
// ever written into the audiobooks folder, through src/audio/audio-write.ts.
let audio: AudioScanService | null = null;
let merges: MergeService | null = null;
let clips: ClipService | null = null;
let jobs: SubtitleJobService | null = null;
let tts: TtsJobService | null = null;
let ttsModels: TtsModelService | null = null;
let voices: VoiceService | null = null;
let fixes: FixService | null = null;
let sentenceAudio: SentenceAudioService | null = null;
let voiceChoices: VoiceChoiceService | null = null;
let readAloud: ReadAloudService | null = null;
let speakerJobs: SpeakerJobService | null = null;
let speakerBook: SpeakerBookService | null = null;
let speakerModels: SpeakerModelService | null = null;
let speakerStore: SpeakerStore | null = null;
let speakerVoices: SpeakerVoices | null = null;
let ocrJobs: OcrJobService | null = null;
if (database.ok && config.audio.dir) {
  audio = new AudioScanService({
    db: database.db,
    config: config.audio,
    otherDirs: [
      { name: 'DATA_DIR', dir: config.dataRoot },
      { name: 'DB_DIR', dir: config.dbDir },
      { name: 'CACHE_DIR', dir: config.calibre.cacheDir },
      { name: 'CALIBRE_DIR', dir: config.calibre.dir },
    ],
  });
  const scan = audio;
  let workdir: MergeWorkdir | null = null;
  if (config.calibre.cacheDir) {
    try {
      workdir = new MergeWorkdir(config.calibre.cacheDir, config.audio.dir);
    } catch (err) {
      console.error(`Error: merging is off: ${(err as Error).message}`);
    }
  }
  // The one writer for the audiobooks folder: merged files (WP15f) and generated
  // subtitles (WP16).
  const writer = new AudioWriter({
    db: database.db,
    root: config.audio.dir,
    owner: {
      uid: config.audio.merge.fileUid,
      gid: config.audio.merge.fileGid,
      mode: config.audio.merge.fileMode,
    },
  });
  merges = new MergeService({
    db: database.db,
    scan,
    writer,
    workdir,
    config: config.audio.merge,
  });
  // WP16: the GPU worker's queue. Jobs wait in the database; the worker on the PC asks.
  jobs = new SubtitleJobService({
    db: database.db,
    scan,
    writer,
    config: config.audio.worker,
    bookText: {
      read: readBookText,
      put: putBookWords,
      timeoutSeconds: config.audio.tts.scriptTimeoutSeconds,
      importOptions: countImportOptions(config.counts),
      file: (bookId) =>
        bookEpub(database.db, { calibreDir: config.calibre.dir, uploads: uploadStore }, bookId),
    },
  });
  // WP17: generated audiobooks on the same queue; voice presets in DATA_DIR/.uploads/voices.
  ttsModels = new TtsModelService(database.db);
  try {
    voices = new VoiceService({
      db: database.db,
      store: new VoiceStore(config.dataRoot),
      config: config.audio.tts,
      ffmpegPath: config.audio.merge.ffmpegPath,
      ffprobePath: config.audio.merge.ffprobePath,
    });
  } catch (err) {
    console.error('Error: voice presets are off:', err);
  }
  // Season 2 Phase 12: pronunciation fixes, applied in a worker thread with a time limit.
  fixes = new FixService(
    database.db,
    new FixRunner({
      timeoutSeconds: config.audio.tts.fixTimeoutSeconds,
      logError: (m, err) => console.error(`Error: ${m}:`, err),
    }),
  );
  if (config.calibre.cacheDir) {
    try {
      tts = new TtsJobService({
        db: database.db,
        jobs,
        scan,
        writer,
        models: ttsModels,
        voices,
        fixes,
        config: config.audio.tts,
        tools: config.audio.merge,
        cacheDir: config.calibre.cacheDir,
        calibreDir: config.calibre.dir,
        uploads: uploadStore,
        importOptions: countImportOptions(config.counts),
      });
    } catch (err) {
      console.error(`Error: generated audiobooks are off: ${(err as Error).message}`);
    }
  }
  // Season 2 Phase 12: Enrich's sentence audio read by the PC, and the PC voice choices.
  voiceChoices = new VoiceChoiceService(database.db, voices, ttsModels);
  if (tts) {
    sentenceAudio = new SentenceAudioService({
      db: database.db,
      jobs,
      tts,
      choices: voiceChoices,
      bitrate: config.audio.clip.bitrate,
    });
    // Season 2 Phase 12 session 5: per-character voices (a speaker model on the PC; each
    // character's voice in audiobooks, previews, read-aloud and Enrich clips).
    speakerStore = new SpeakerStore(database.db);
    speakerModels = new SpeakerModelService(database.db);
    speakerVoices = new SpeakerVoices(speakerStore, voices);
    tts.speakers = speakerVoices;
    speakerJobs = new SpeakerJobService({
      db: database.db,
      jobs,
      tts,
      store: speakerStore,
      models: speakerModels,
    });
    speakerJobs.sweep();
    // Manga part E: the text of image-only books read on the PC, kept in DATA_DIR/ocr.
    ocrJobs = new OcrJobService(
      database.db,
      jobs,
      new OcrStore(
        database.db,
        config.dataRoot,
        Date.now,
        () => ocrSettings!.get().pictureBookMaxChars,
      ),
      ocrSettings!,
    );
    ocrJobs.bulk = new OcrBulk(database.db, ocrJobs);
    ocrJobs.bulk.start();
    speakerBook = new SpeakerBookService({
      store: speakerStore,
      jobs,
      speakerJobs,
      tts,
      models: speakerModels,
      voices,
      speakerVoices,
    });
    // Season 2 Phase 12 session 3: live read-aloud with the PC voice.
    if (voices && config.calibre.cacheDir) {
      try {
        readAloud = new ReadAloudService({
          db: database.db,
          jobs,
          tts,
          choices: voiceChoices,
          voices,
          config: config.audio.tts,
          bitrate: config.audio.clip.bitrate,
          cacheDir: config.calibre.cacheDir,
          audiobooksRoot: config.audio.dir,
          bookExists: (userId, bookId) => !!getBookFor(database.db, { id: userId }, bookId),
        });
      } catch (err) {
        console.error(`Error: read-aloud is off: ${(err as Error).message}`);
      }
    }
  }
  const readAloudService = readAloud;
  const ttsService = tts;
  const voiceService = voices;
  void voiceService
    ?.start()
    .catch((err) => console.error('Error: voice presets could not start:', err));
  const mergeService = merges;
  // WP14: sentence audio for Anki (read-only cuts to stdout).
  clips = new ClipService({
    config: config.audio.clip,
    hideRoots: () => [scan.root],
    logError: (m, err) => console.error(`Error: ${m}`, err ?? ''),
  });
  // WP21e-2: the audiobook cleanup's switch reaches the reader only through this (the hold is
  // in ttsu.db, so a restart in the middle of the switch keeps scans and merges waiting).
  {
    const reader = switchReader({
      db: database.db,
      scan,
      resumeMerges: () => mergeService.resume(),
      dbDir: config.dbDir,
    });
    cleanupOptions.audio?.attachReader(reader);
    // WP22b: the English library's switch and library changes reach the reader the same way.
    for (const lib of Object.values(cleanupOptions.audioLibraries ?? {})) lib?.attachReader(reader);
  }
  scan
    .start()
    .then(async () => {
      if (scan.status.enabled) await mergeService.start();
      if (scan.status.enabled) await ttsService?.start();
      if (scan.status.enabled) await readAloudService?.start();
    })
    .catch((err) => console.error('Error: the audiobook scanner could not start:', err));
} else if (!config.audio.dir) {
  console.log('Audiobooks are off: AUDIOBOOKS_DIR is not set');
}

if (notifications && database.ok) {
  notifications.attachWatcher(
    new NotificationWatcher(notifications, {
      db: database.db,
      cleanupDb: cleanupDb?.ok ? cleanupDb.db : null,
      cleanup,
      jobs,
      workerOfflineSeconds: jobs ? config.audio.worker.offlineSeconds : undefined,
      // The stall alert (run-stall-alert.md): what the progress sources ask the running services.
      progress: {
        helpers: () => {
          const a = cleanup?.sidecar();
          const f = cleanup?.fetcher();
          return {
            applyOnline: a && a.lastSeenAt !== null ? a.online : null,
            fetchOnline: f && f.lastSeenAt !== null ? f.online : null,
          };
        },
        diskLock: () => cleanup?.diskLock.state().holder ?? null,
        stageLine: (kind, library, stage) => {
          if (kind === 'calibre') return cleanup ? cleanup.stageLine(library, stage) : undefined;
          const audio =
            library === 'japanese'
              ? cleanupOptions.audio
              : cleanupOptions.audioLibraries?.[library as 'english'];
          return audio ? audio.stageLine(stage) : undefined;
        },
      },
    }),
  );
  // A paused stage is looked at at once, not on the next round.
  const notifier = notifications;
  onStagePaused(() => notifier.poke());
  onAudioStagePaused(() => notifier.poke());
  setOnMovePaused(() => notifier.poke());
  setOnLangMovePaused(() => notifier.poke());
  setOnFormatsPaused(() => notifier.poke());
}

// Book summaries session 2: the accuracy test, only on the PC's test copy (SUMMARIES_TEST=1).
const summariesTest =
  process.env.SUMMARIES_TEST === '1' && database.ok && aiCore && tts
    ? startSummaryTest({ db: database.db, dbDir: config.dbDir, core: aiCore, tts })
    : null;

// Book summaries (session 3): on wherever the AI layer is.
const summaries =
  database.ok && aiCore
    ? startSummaries({
        db: database.db,
        dbDir: config.dbDir,
        core: aiCore,
        calibreDir: config.calibre.dir,
        uploads: uploadStore,
        importOptions: countImportOptions(config.counts),
        maxSentence: config.audio.tts.maxSentence,
        scriptTimeoutSeconds: config.audio.tts.scriptTimeoutSeconds,
        notifications,
      })
    : null;
let summariesSnapshots: SnapshotScheduler | null = null;
if (summaries) {
  try {
    summariesSnapshots = scheduleSnapshots({
      db: summaries.store.db,
      dir: snapshotDir(config.dbDir),
      time: config.snapshotTime,
      keep: config.snapshotKeep,
      prefix: 'summaries',
      onResult: (ok, error) => notifications?.snapshotResult('summaries', ok, error),
      onLeftovers: (files) => notifications?.snapshotLeftovers('summaries', files),
    });
  } catch (err) {
    console.error('Error: could not schedule summaries.db snapshots:', err);
  }
}
// Book reviews: reviews.db's nightly snapshot, as summaries.db's.
let reviewsSnapshots: SnapshotScheduler | null = null;
if (reviews) {
  try {
    reviewsSnapshots = scheduleSnapshots({
      db: reviews.db,
      dir: snapshotDir(config.dbDir),
      time: config.snapshotTime,
      keep: config.snapshotKeep,
      prefix: 'reviews',
      onResult: (ok, error) => notifications?.snapshotResult('reviews', ok, error),
      onLeftovers: (files) => notifications?.snapshotLeftovers('reviews', files),
    });
  } catch (err) {
    console.error('Error: could not schedule reviews.db snapshots:', err);
  }
}

startStep('building the routes');
const app = createApp({
  config,
  database,
  version: SERVER_VERSION,
  builtAt: SERVER_BUILT_AT,
  catalog,
  audio: {
    service: audio,
    merges,
    clips,
    jobs,
    tts,
    models: tts ? ttsModels : null,
    voices,
    fixes: tts ? fixes : null,
    sentenceAudio,
    voiceChoices: tts ? voiceChoices : null,
    readAloud,
    speakerJobs,
    speakerBook,
    speakerModels,
    speakerStore,
    speakerVoices,
    ocr: ocrJobs,
    copyHint: {
      minMinutes: config.audio.copyHintMinMinutes,
      percent: config.audio.copyHintPercent,
    },
  },
  cleanup: cleanupOptions,
  notifications,
  ai: aiCore,
  summariesTest,
  summaries,
  natively,
  editions,
  ratings,
  audience,
  bookmeter,
  hardcover,
  reviews,
});
startStep('starting the services');
cleanup?.start();
natively?.start();
editions?.start();
ratings?.start();
audience?.start();
audienceLookup?.start();
reviews?.start();
bookmeter?.start();
hardcover?.start();
seriesArrivals?.start();
cleanupOptions.audio?.start();
for (const a of Object.values(cleanupOptions.audioLibraries ?? {})) a.start();
notifications?.start();

startStep('opening the port');
app.listen(config.port, () => {
  startUpDone();
  console.log(`ttsu storage server running on port ${config.port}`);
  console.log(`Data root: ${config.dataRoot}`);
  console.log(
    `CORS origin: ${config.corsOrigins === '*' ? '*' : config.corsOrigins.join(', ') || '(none)'}`,
  );
  if (database.ok) {
    console.log(`Database: ${database.file} (schema v${database.schemaVersion})`);
    console.log(
      `Snapshots: daily at ${formatTime(config.snapshotTime)} (TZ=${process.env.TZ ?? 'unset'}), keeping ${config.snapshotKeep}`,
    );
  }
});

// Docker stops containers with SIGTERM; node as PID 1 ignores it by default.
// Close the database cleanly (checkpoints the WAL) and exit.
function shutdown(signal: string): void {
  console.log(`${signal} received, shutting down`);
  snapshots?.stop();
  cleanupSnapshots?.stop();
  summariesSnapshots?.stop();
  reviewsSnapshots?.stop();
  void summaries?.stop();
  void natively?.stop();
  editions?.stop();
  ratings?.stop();
  audienceLookup?.stop();
  audience?.stop();
  reviews?.stop();
  bookmeter?.stop();
  hardcover?.stop();
  seriesArrivals?.stop();
  aiCore?.stop();
  void notifications?.stop();
  void cleanup?.stop();
  void cleanupOptions.audio?.stop();
  for (const a of Object.values(cleanupOptions.audioLibraries ?? {})) void a.stop();
  void indexer?.stop();
  void pages?.stop();
  void thumbnails?.stop();
  void counts?.stop();
  void merges?.stop();
  void tts?.stop();
  void readAloud?.stop();
  void audio?.stop();
  void search?.close();
  void fixes?.close();
  if (database.ok) {
    try {
      database.db.close();
    } catch (err) {
      console.error('Error closing the database:', err);
    }
  }
  if (cleanupDb?.ok) {
    try {
      cleanupDb.db.close();
    } catch (err) {
      console.error('Error closing cleanup.db:', err);
    }
  }
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
