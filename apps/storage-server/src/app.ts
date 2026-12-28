import cors from 'cors';
import express, { Express } from 'express';
import type { CatalogOptions } from './api/catalog-routes';
import { createApiRouter } from './api/router';
import type { ServerConfig } from './config';
import type { DatabaseState } from './db/database';
import type { RecentLogs } from './logs/recent-logs';
import type { AudioOptions } from './audio/routes';
import type { CleanupOptions } from './cleanup/routes';
import type { AiCore } from './ai/core';
import type { NotificationService } from './notifications/service';
import type { SummaryService } from './summaries/service';
import type { SummaryTestService } from './summaries/test-service';
import type { NativelyLevels } from './natively/levels';
import type { EditionLinks } from './editions/service';
import type { Audience } from './audience/service';
import type { StoreRatings } from './ratings/service';
import type { BookReviews } from './reviews/service';
import type { BookmeterSync } from './bookmeter/service';
import type { HardcoverSync } from './hardcover/service';

export interface AppOptions {
  config: ServerConfig;
  database: DatabaseState;
  version: string;
  /** When the server's code was built (version.ts). */
  builtAt?: number | null;
  catalog?: CatalogOptions;
  /** See ApiOptions.seedDefaults (tests turn it off). */
  seedDefaults?: boolean;
  /** The recent log lines for the bug report (default: the process-wide buffer). */
  logs?: RecentLogs;
  /** Audiobook index and streaming (WP15). */
  audio?: AudioOptions;
  /** The Calibre library cleanup (WP20a). */
  cleanup?: CleanupOptions;
  /** Notifications (N1). */
  notifications?: NotificationService | null;
  /** The shared AI layer (Settings > AI; default: the cleanup's, tests). */
  ai?: AiCore | null;
  /** Book summaries session 2: the accuracy test (only on the PC's test copy). */
  summariesTest?: SummaryTestService | null;
  /** Book summaries (session 3). Without it their routes answer 503. */
  summaries?: SummaryService | null;
  /** The Natively level (2026-11-24). */
  natively?: NativelyLevels | null;
  editions?: EditionLinks | null;
  ratings?: StoreRatings | null;
  /** Whom each book is for (2026-12-28). */
  audience?: Audience | null;
  /** Bookmeter sync (2026-11-25). */
  bookmeter?: BookmeterSync | null;
  /** Hardcover shelf sync (2026-12-08). */
  hardcover?: HardcoverSync | null;
  /** Book reviews on the book page (2026-12-02). */
  reviews?: BookReviews | null;
}

export function createApp({
  config,
  database,
  version,
  builtAt,
  catalog,
  seedDefaults,
  logs,
  audio,
  cleanup,
  notifications,
  ai,
  summariesTest,
  summaries,
  natively,
  editions,
  ratings,
  audience,
  bookmeter,
  hardcover,
  reviews,
}: AppOptions): Express {
  const app = express();

  // With an explicit list, requests from other origins get no
  // Access-Control-Allow-Origin and browsers block them.
  app.use(
    cors({
      origin: config.corsOrigins,
      // Expose range-related headers so cross-origin <audio> can seek, ETag so
      // the Library page can store which version of an EPUB it saved, and
      // Content-Disposition so the app reads a linked subtitle file's real name
      // (whispersync's "Matched by" and its download names).
      exposedHeaders: [
        'Content-Range',
        'Accept-Ranges',
        'Content-Length',
        'Last-Modified',
        'ETag',
        'Content-Disposition',
      ],
    }),
  );

  // The API, with its own JSON body parser and error handling. (WP15e removed the old
  // sync's file endpoints: /list, /file, /audio-file, /mkdir, /rmdir.)
  app.use(
    '/api/v1',
    createApiRouter({
      database,
      version,
      builtAt,
      catalog,
      pairing: { maxFailuresPerMinute: config.pairing.maxFailuresPerMinute },
      sync: {
        maxClockSkewSeconds: config.sync.maxClockSkewSeconds,
        frozenKinds: config.sync.frozenKinds,
      },
      migration: { dataRoot: config.dataRoot, dbDir: config.dbDir },
      fonts: {
        dataRoot: config.dataRoot,
        maxMb: config.fonts.maxMb,
        googleTimeoutSeconds: config.fonts.googleTimeoutSeconds,
      },
      attachments: { dataRoot: config.dataRoot, maxMb: config.attachments.maxMb },
      seedDefaults,
      logs,
      audio,
      cleanup,
      notifications,
      ai,
      summariesTest,
      summaries,
      natively,
      editions,
      ratings,
      audience,
      bookmeter,
      hardcover,
      reviews,
    }),
  );

  return app;
}
