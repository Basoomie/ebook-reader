import { createCleanupFetchRouter } from '../cleanup/stage4/fetch-routes';
import { createCleanupLinkRouter } from '../cleanup/audio/link-routes';
import express, { Router } from 'express';
import type { DatabaseState } from '../db/database';
import { getSchemaVersion } from '../db/migrations';
import { PairingRateLimiter, redeemPairingCode } from '../db/pairing';
import { getAuth, requireUser } from './auth';
import { createOcrRouter, createOcrWorkerRouter } from '../ocr/ocr-routes';
import {
  CatalogOptions,
  createCatalogRouter,
  thumbnailAuth,
  thumbnailHandler,
} from './catalog-routes';
import { ApiError, errorHandler, notFound, sendError } from './errors';
import { createIllustrationRouter, illustrationImageRoute } from './illustration-routes';
import { createPageRouter, pageImageRoute } from './page-routes';
import { seedPlannedCollections } from '../collections/seed';
import { createMigrationRouter } from '../migration/routes';
import { MigrationService } from '../migration/service';
import { decidesLanguage } from '../counts/book-languages';
import { createSyncRouter, SYNC_BODY_LIMIT } from '../sync/routes';
import { createExportRouter } from '../export/routes';
import { MetadataExport } from '../metadata-export/metadata-export';
import { createLogsRouter } from '../logs/routes';
import { createDiagnosticsRouter } from '../diagnostics/routes';
import { serverLogs, type RecentLogs } from '../logs/recent-logs';
import { createUploadRouter } from '../uploads/routes';
import { FontStore } from '../fonts/font-store';
import { createFontRouter } from '../fonts/routes';
import { type FetchLike, GoogleFonts } from '../fonts/google-fonts';
import { FontService } from '../fonts/service';
import { DEFAULT_MAX_CLOCK_SKEW_SECONDS, SyncStore } from '../sync/store';
import { audioStreamRoute, type AudioOptions, createAudioRouter } from '../audio/routes';
import { createAudioLinkRouter } from '../audio/link-routes';
import {
  BULK_DOWNLOAD_BODY_LIMIT,
  BULK_DOWNLOAD_PATHS,
  BulkDownloads,
  bulkDownloadFileRoute,
  createBulkDownloadRouter,
} from './bulk-download-routes';
import { createAudioClipRouter } from '../audio/clip-routes';
import { createMergeRouter } from '../audio/merge-routes';
import {
  createSubtitleJobRouter,
  createWorkerRouter,
  WORKER_RESULT_PATH,
} from '../audio/worker-routes';
import { createTtsRouter, createTtsWorkerRouter, TTS_RAW_PATHS } from '../audio/tts-routes';
import {
  createSpeakerRouter,
  createSpeakerWorkerRouter,
  SPEAKER_RAW_PATHS,
} from '../audio/speakers/speaker-routes';
import { createPronunciationRouter } from '../pronunciation/fix-routes';
import { createSentenceAudioRouter } from '../audio/sentence-audio-routes';
import {
  createReadAloudRouter,
  createReadAloudWorkerRouter,
  READ_ALOUD_RAW_PATHS,
} from '../audio/read-aloud-routes';
import { createAttachmentRouter, type AttachmentOptions } from '../attachments/routes';
import { createAiRouter } from '../ai/routes';
import { createSummaryTestRouter } from '../summaries/test-routes';
import type { SummaryTestService } from '../summaries/test-service';
import type { SummaryService } from '../summaries/service';
import { createSummaryRouter } from '../summaries/routes';
import { createNativelyRouter } from '../natively/routes';
import { createEditionsRouter } from '../editions/routes';
import type { EditionLinks } from '../editions/service';
import type { NativelyLevels } from '../natively/levels';
import { createAudienceRouter } from '../audience/routes';
import type { Audience } from '../audience/service';
import { createRatingsRouter } from '../ratings/routes';
import { createReviewsRouter } from '../reviews/routes';
import type { BookReviews } from '../reviews/service';
import type { StoreRatings } from '../ratings/service';
import { createBookmeterRouter } from '../bookmeter/routes';
import type { BookmeterSync } from '../bookmeter/service';
import { createHardcoverRouter } from '../hardcover/routes';
import { createReadinessRouter } from '../readiness/routes';
import { createDiscordStatusRouter, createDiscordWorkerRouter } from '../discord-status/routes';
import { DiscordCovers } from '../discord-status/covers';
import { DiscordStatus } from '../discord-status/service';
import type { HardcoverSync } from '../hardcover/service';
import type { AiCore } from '../ai/core';
import { createNotificationsRouter } from '../notifications/routes';
import type { NotificationService } from '../notifications/service';
import {
  type CleanupOptions,
  createCleanupApplyRouter,
  createCleanupRouter,
} from '../cleanup/routes';
import { BookLanguageMarks } from '../reader-language/book-marks';
import { createEditRouter } from '../cleanup/edits/edit-routes';

export interface PairingOptions {
  /** Failed pairing attempts allowed per minute (all clients together). */
  maxFailuresPerMinute: number;
}

export const DEFAULT_PAIRING: PairingOptions = { maxFailuresPerMinute: 10 };

const ATTACHMENT_PATH = /^\/books\/[^/]+\/attachments\/[^/]+$/;

export interface SyncOptions {
  /** updatedAt further ahead of the server clock than this is set to the server time. */
  maxClockSkewSeconds: number;
  /** Kinds devices may no longer change (WP12: `stat-day`); the server's own writes still can. */
  frozenKinds?: string[];
}

export const DEFAULT_SYNC: SyncOptions = {
  maxClockSkewSeconds: DEFAULT_MAX_CLOCK_SKEW_SECONDS,
  frozenKinds: ['stat-day'],
};

/** Where the WP5 migration reads the old sync and writes its pre-import snapshot. */
export interface MigrationPaths {
  /** The old sync's folder (DATA_DIR), read-only. */
  dataRoot: string;
  dbDir: string;
}

export interface ApiOptions {
  database: DatabaseState;
  version: string;
  /** When the server's code was built (version.ts), for Settings > Diagnostics. */
  builtAt?: number | null;
  /** Catalog routes (WP2). Without it they report the indexer as off. */
  catalog?: CatalogOptions;
  pairing?: PairingOptions;
  sync?: SyncOptions;
  /** WP5 migration routes. Without it they are not mounted. */
  migration?: MigrationPaths;
  /** Write the records the server creates once per user ("Planned", WP8b). Default on. */
  seedDefaults?: boolean;
  /** Custom fonts (WP13): stored in DATA_DIR/.uploads/fonts. Without it they are off. */
  fonts?: FontOptions;
  /** Recent log lines for the bug report (WP18). Default: the process-wide buffer. */
  logs?: RecentLogs;
  /** Audiobook index and streaming (WP15). Without it the audio routes answer 503. */
  audio?: AudioOptions;
  /** Book attachments (WP15c): stored in DATA_DIR/.uploads/attachments. Without it they are off. */
  attachments?: AttachmentOptions;
  /** The Calibre library cleanup (WP20a). Without it its routes answer 503. */
  cleanup?: CleanupOptions;
  /** Notifications (N1). Without it its routes answer 503. */
  notifications?: NotificationService | null;
  /** The shared AI layer (Settings > AI); default: the cleanup's (tests). */
  ai?: AiCore | null;
  /** Book summaries session 2: the accuracy test (only on the PC's test copy). */
  summariesTest?: SummaryTestService | null;
  /** Book summaries (session 3). Without it their routes answer 503. */
  summaries?: SummaryService | null;
  /** The Natively level (2026-11-24). Without it its routes answer 503. */
  natively?: NativelyLevels | null;
  /** Editions in other languages and manga adaptations (2026-12-08). */
  editions?: EditionLinks | null;
  /** Store ratings (2026-11-25). Without it their routes answer 503. */
  ratings?: StoreRatings | null;
  /** Whom each book is for (2026-12-28). Without it its routes answer 503. */
  audience?: Audience | null;
  /** Bookmeter sync (2026-11-25). Without it its routes answer 503. */
  bookmeter?: BookmeterSync | null;
  /** Hardcover shelf sync (2026-12-08). Without it its routes answer 503. */
  hardcover?: HardcoverSync | null;
  /** Book reviews on the book page (2026-12-02). Without it their routes answer 503. */
  reviews?: BookReviews | null;
}

export interface FontOptions {
  dataRoot: string;
  maxMb: number;
  /** Phase 10: each request to Google Fonts gives up after this (default 60). */
  googleTimeoutSeconds?: number;
  /** Tests: a stand-in for the requests to Google Fonts. */
  googleFetch?: FetchLike;
}

const NO_CATALOG: CatalogOptions = {
  thumbnails: null,
  indexer: { enabled: false, error: 'the Calibre indexer is not configured' },
};

/**
 * /api/v1: the new API. Later work packages add their routes here, behind
 * requireUser.
 */
export function createApiRouter({
  database,
  version,
  builtAt = null,
  catalog = NO_CATALOG,
  pairing = DEFAULT_PAIRING,
  sync = DEFAULT_SYNC,
  migration,
  seedDefaults = true,
  fonts,
  logs = serverLogs,
  audio = { service: null },
  attachments,
  cleanup = { service: null, error: 'not configured' },
  notifications = null,
  ai,
  summariesTest = null,
  summaries = null,
  natively = null,
  editions = null,
  ratings = null,
  audience = null,
  bookmeter = null,
  hardcover = null,
  reviews = null,
}: ApiOptions): Router {
  const router = express.Router();
  // Pushes can carry many records; everything else keeps the small default limit.
  const smallJson = express.json();
  const syncJson = express.json({ limit: SYNC_BODY_LIMIT });
  // The library's bulk downloads take every selected id (a whole library fits).
  const bulkJson = express.json({ limit: BULK_DOWNLOAD_BODY_LIMIT });
  router.use((req, res, next) => {
    // An upload's body is the EPUB itself, streamed by the upload route (WP7b); a
    // font upload's body is the font file (WP13).
    // A book attachment's body is the file itself (WP15c), and so is the GPU worker's
    // subtitle upload (WP16).
    if (
      req.path === '/uploads' ||
      req.path === '/fonts' ||
      ATTACHMENT_PATH.test(req.path) ||
      WORKER_RESULT_PATH.test(req.path) ||
      // WP17: chapter audio and timings from the GPU worker, voice clip uploads.
      TTS_RAW_PATHS.some((p) => p.test(req.path)) ||
      // Season 2 Phase 12: read-aloud batch audio from the GPU worker.
      READ_ALOUD_RAW_PATHS.some((p) => p.test(req.path)) ||
      // Session 5: a speaker answer from the GPU worker (its own larger limit).
      SPEAKER_RAW_PATHS.some((p) => p.test(req.path))
    ) {
      return next();
    }
    if (BULK_DOWNLOAD_PATHS.includes(req.path)) return bulkJson(req, res, next);
    (req.path === '/sync' ? syncJson : smallJson)(req, res, next);
  });

  // Unauthenticated, for the Docker healthcheck. Reports only status.
  router.get('/health', (_req, res) => {
    if (!database.ok) {
      res.status(503).json({ ok: false, version, database: 'unavailable' });
      return;
    }
    res.json({ ok: true, version, schemaVersion: getSchemaVersion(database.db) });
  });

  if (database.ok) {
    const db = database.db;

    // Unauthenticated: a device trades a one-time pairing code (made with the
    // CLI) for its own token. Failed attempts are rate-limited.
    const limiter = new PairingRateLimiter(pairing.maxFailuresPerMinute);
    router.post('/pair', (req, res) => {
      if (!limiter.allow()) {
        throw new ApiError(429, 'too_many_attempts', 'Too many wrong codes; wait a minute');
      }
      const code = (req.body as { code?: unknown } | undefined)?.code;
      const result = typeof code === 'string' ? redeemPairingCode(db, code) : null;
      if (!result) {
        limiter.recordFailure();
        throw new ApiError(401, 'invalid_code', 'Unknown, used or expired pairing code');
      }
      // Never the code or the token (WP18: the bug report includes these lines).
      console.log(`Pairing: a device paired as "${result.record.label}"`);
      res.json({ token: result.token, label: result.record.label });
    });

    // Signed URL or token (a plain <img> can't send the token).
    router.get('/books/:id/thumbnail', thumbnailAuth(db), thumbnailHandler(db, catalog));
    // The book page's illustrations (Season 2 §6): signed URL or token, like thumbnails.
    router.use(illustrationImageRoute(db, catalog));
    // The picture reader's page pictures (2026-12-23): signed URL or token, the same way.
    router.use(pageImageRoute(db, catalog));
    // Audio streams: signed URL or token (an <audio> element can't send the token, WP15).
    router.use(audioStreamRoute(db, audio));
    // A prepared bulk-download ZIP: its unguessable address is the permission (a plain
    // link can't send the token, like the audio streams).
    const bulkDownloads = new BulkDownloads();
    router.use(bulkDownloadFileRoute(bulkDownloads));
    // The GPU worker (WP16): its own token, only /worker/*, only its job's files.
    // WP17's worker routes first (the WP16 router answers 404 for any other /worker path).
    // The Discord status (2026-12-24): the PC worker's side of it.
    const discordCovers = cleanup.service
      ? new DiscordCovers(db, cleanup.service.storeCovers)
      : null;
    const discordStatus = new DiscordStatus(db, Date.now, () => discordCovers);
    router.use(createDiscordWorkerRouter(db, discordStatus));
    router.use(createTtsWorkerRouter(db, audio));
    router.use(createReadAloudWorkerRouter(db, audio));
    router.use(createSpeakerWorkerRouter(db, audio));
    // Manga part E: the OCR job's EPUB and result.
    router.use(createOcrWorkerRouter(db, () => audio.ocr ?? null, catalog));
    router.use(createWorkerRouter(db, audio, catalog));
    // The library cleanup's apply sidecar (WP20a): its own token (cleanup.db), only
    // /cleanup-apply/*.
    router.use(createCleanupApplyRouter(cleanup));
    // The cleanup's fetch container (WP20d): its own token (scope fetch), only /cleanup-fetch/*.
    router.use(createCleanupFetchRouter(cleanup));
    // The audiobook linking sidecar (WP21e-1): its own token (scope link), only /cleanup-link/*.
    router.use(createCleanupLinkRouter(cleanup));

    router.use(requireUser(db));

    router.get('/me', (_req, res) => {
      const { user, token } = getAuth(res);
      res.json({ user, token });
    });

    // The server's recent log lines for the bug report (WP18), secrets removed.
    router.use(createLogsRouter(logs));

    router.use(createCatalogRouter(db, catalog));
    router.use(
      createBulkDownloadRouter(
        db,
        catalog,
        audio,
        bulkDownloads,
        catalog.cacheDir ? new MetadataExport(db, catalog.cacheDir) : null,
      ),
    );
    router.use(createIllustrationRouter(db, catalog));
    router.use(createPageRouter(db, catalog));
    router.use(createAudioRouter(db, audio));
    router.use(createAudioLinkRouter(db, audio));
    router.use(createMergeRouter(db, audio));
    router.use(createSubtitleJobRouter(db, audio));
    router.use(createTtsRouter(db, audio));
    router.use(createPronunciationRouter(db, audio));
    router.use(createSentenceAudioRouter(db, audio));
    router.use(createReadAloudRouter(db, audio));
    router.use(createSpeakerRouter(db, audio));
    router.use(
      createOcrRouter(
        db,
        () => audio.ocr ?? null,
        catalog,
        () => cleanup.service?.listSearch ?? null,
      ),
    );
    router.use(createAudioClipRouter(db, audio));
    // The /cleanup page (WP20a).
    router.use(createCleanupRouter(cleanup));
    // Calibre metadata editing from the reader (written by the cleanup's sidecar).
    router.use(createEditRouter(cleanup));
    // Settings > Notifications (N1).
    router.use(createNotificationsRouter(notifications));
    // Settings > Notifications > Discord status, and what the readers report.
    router.use(createDiscordStatusRouter(discordStatus));
    // Settings > AI: the shared AI layer (works without cleanup.db).
    router.use(createAiRouter(ai === undefined ? (cleanup.service?.aiCore ?? null) : ai));
    // Book summaries session 2: the accuracy test (only with SUMMARIES_TEST=1).
    router.use(createSummaryTestRouter(summariesTest, ai ?? null));
    // Book summaries (session 3).
    router.use(createSummaryRouter(summaries));
    // The Natively level on the book page (2026-11-24).
    router.use(createNativelyRouter(natively));
    // A book's editions in other languages and its manga adaptations (2026-12-08).
    router.use(createEditionsRouter(editions));
    // Store ratings on the book page (2026-11-25).
    router.use(createRatingsRouter(ratings));
    // Whom each book is for (2026-12-28).
    router.use(createAudienceRouter(audience));
    // Book reviews on the book page (2026-12-02).
    router.use(createReviewsRouter(reviews));
    // Bookmeter sync (2026-11-25): the user's 読書メーター lists.
    router.use(createBookmeterRouter(bookmeter));
    // Hardcover shelf sync (2026-12-08): the user's Hardcover shelves.
    router.use(createHardcoverRouter(hardcover));
    // Settings › Setup (2026-12-12): what each feature still needs, read-only.
    router.use(
      createReadinessRouter({
        db,
        catalog,
        audio,
        cleanup,
        notifications,
        ai: ai === undefined ? (cleanup.service?.aiCore ?? null) : ai,
        hardcover,
        summaries,
        reviews,
      }),
    );
    // Uploads (WP7b): a separate source adapter, mounted only when it is on.
    if (catalog.uploads) {
      router.use(
        createUploadRouter(db, catalog.uploads, { countSpec: () => catalog.counts?.spec ?? null }),
      );
    }

    const syncStore = new SyncStore(db, { maxClockSkewMs: sync.maxClockSkewSeconds * 1000 });
    // The summaries tell every device about a book's summary through a record of their own.
    summaries?.attachSync(syncStore);
    // Bookmeter sync writes its entries' records (and the 読みたい本 collection) the same way.
    bookmeter?.attachSync(syncStore);
    hardcover?.attachSync(syncStore);
    if (seedDefaults) {
      try {
        for (const userId of seedPlannedCollections(db, syncStore)) {
          console.log(`Collections: created "Planned" for user ${userId}`);
        }
      } catch (err) {
        // Never stops the API; tried again on the next start.
        console.error('Collections: could not create "Planned"', err);
      }
    }
    const marks = new BookLanguageMarks({
      main: db,
      sync: syncStore,
      cleanup: () => cleanup.service,
      log: (m) => console.log(m),
    });
    cleanup.service?.setLanguageMarks(() => void marks.settle());
    router.use(
      createSyncRouter(db, syncStore, {
        frozenKinds: sync.frozenKinds ?? DEFAULT_SYNC.frozenKinds ?? [],
        onRefused: notifications
          ? (i) => notifications.syncRefused(i.deviceId, i.deviceName, i.refused)
          : undefined,
        discordStatusOn: (userId) => discordStatus.wants(userId),
        // A book's first completion makes its summary (book summaries session 3).
        onApplied: (i) => {
          try {
            summaries?.onSyncApplied(i.userId, i.applied);
          } finally {
            marks.onSyncApplied(i.applied);
            if (i.applied.some(decidesLanguage)) catalog.counts?.languagesChanged();
          }
        },
      }),
    );
    // Where a book's marked language stands (reading in several languages, step 5).
    router.get('/books/:id/language-mark', (req, res) => {
      res.json(marks.state(getAuth(res).user.id, req.params.id, cleanup.error));
    });
    // Settings > Diagnostics (Season 2 §7): read-only.
    router.use(
      createDiagnosticsRouter(db, syncStore, { version, builtAt, audio, cleanup, notifications }),
    );
    // Export my data (WP18): read-only.
    router.use(createExportRouter(db, syncStore));

    // Book attachments (WP15c): off only when the folder is unusable.
    if (attachments) {
      try {
        router.use(createAttachmentRouter(db, syncStore, attachments));
      } catch (err) {
        console.error('Error: book attachments are off, the folder is unusable:', err);
      }
    }

    // Custom fonts (WP13). Independent of Calibre; off only when the folder is unusable.
    if (fonts) {
      try {
        const store = new FontStore(fonts.dataRoot);
        store.init();
        const service = new FontService({
          db,
          store,
          sync: syncStore,
          maxBytes: Math.round(fonts.maxMb * 1024 * 1024),
          google: new GoogleFonts({
            timeoutSeconds: fonts.googleTimeoutSeconds ?? 60,
            fetch: fonts.googleFetch,
          }),
        });
        router.use(createFontRouter(service));
      } catch (err) {
        console.error('Error: custom fonts are off, the font folder is unusable:', err);
      }
    }

    if (migration) {
      const service = new MigrationService({
        db,
        store: syncStore,
        dataRoot: migration.dataRoot,
        dbDir: migration.dbDir,
        calibreDir: catalog.calibreDir ?? null,
        indexerEnabled: () => catalog.indexer.enabled,
        log: (m) => console.log(m),
      });
      router.use(createMigrationRouter(service));
    }

    router.use(notFound);
  } else {
    const reason = database.error;
    router.use((_req, res) => {
      sendError(res, 503, 'database_unavailable', `Database unavailable: ${reason}`);
    });
  }

  router.use(errorHandler);
  return router;
}
