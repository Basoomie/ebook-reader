/**
 * WP20a routes.
 *
 * - /api/v1/cleanup-apply/*: the apply sidecar only (its own token from cleanup.db,
 *   `cli token cleanup`). Mounted before requireUser. It gets the Calibre login, claims
 *   batches, downloads the batch's metadata.db snapshot and reports each step.
 * - /api/v1/cleanup/*: the /cleanup page (user tokens). Status, settings (secrets are
 *   write-only), stage modes, analysis, review, batches and Undo, spot check.
 *
 * Stage 2 (WP20b) adds per-book sidecar routes: verify (what to write), written (what Calibre
 * shows after the write), the EPUB's cover to write and Calibre's old cover to keep.
 */
import type { DiskState } from '../disk/zfs-state';
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
  Router,
} from 'express';
import { createReadStream } from 'fs';
import { ApiError, asyncHandler, sendError } from '../api/errors';
import { EditError } from './edits/fields';
import type { LookScope } from './stage5/tag-looks';
import { getAuth } from '../api/auth';
import { authenticateApplyToken } from './apply-tokens';
import { BatchError, type ItemReport, type ItemState } from './batches';
import { MOVE_STAGE } from './field-stages';
import type { ListedBook, WrittenReport } from './stage2-batches';
import { STAGE2_FIELDS } from './stage2-rules';
import type { CleanupService } from './cleanup-service';
import {
  AudioBusyError,
  type AudioCleanupService,
  type DupDecision,
} from './audio/audio-cleanup-service';
import { audioLibrary } from './audio/library';
import { AbsError } from './audio/abs-client';
import { COVER_MAX_AGE_SECONDS, type AudioCover } from './audio/abs-covers';
import { isSecretName } from './secrets';
import { ArrivalBatchError } from './arrivals/add-batches';
import { ConvertError, type ConvertPart, type ConvertResult } from './arrivals/convert';
import { streamSource } from './arrivals/sources-fs';
import { FormatsError } from './formats/pass';
import { FORMATS_CONVERT_SIDECAR_VERSION, FORMATS_STAGE } from './field-stages';
import type { JobFacts } from './formats/check';
import { arrivalsList, arrivalsStatus, notImportedCsv, withReaderBookIds } from './arrivals/views';
import { runDetail } from './arrivals/run-detail';
import { embedClaim, embedDone, type EmbedResult } from './arrivals/embed';
import { FOLLOW_BASE, followClaim, followDone } from './epub-follow/follow';
import { ImportError, importQuarantineCover, quarantineCovers } from './edits/cover-import';
import { MAX_COVER_BYTES } from './edits/edits';
import { formatRenames } from './move/move-batches';
import { getSettings, SettingsError, updateSettings } from './settings';
import { settleReviewHolds } from './stage5/en/holds';
import { START_OVER_CARDS, startOverLoss } from './start-over';
import { CURRENT_PROPOSALS_SQL, currentAnalysisId, getStage, type StageMode } from './stages';
import { found, listDb, listRoute } from './list-search';

export interface CleanupOptions {
  service: CleanupService | null;
  /** The audiobook cleanup (WP21a); null when the cleanup itself is off. */
  audio?: AudioCleanupService | null;
  /**
   * WP22a: the other audiobook libraries' services by key (`english`), each stages 1-5; the
   * routes pick one with `?library=` (default: the Japanese library, `audio`).
   */
  audioLibraries?: Record<string, AudioCleanupService>;
  /** Why the cleanup is off (cleanup.db can't open, no Calibre folder, ...). */
  error?: string;
  /** Tests: stands in for the Calibre password's Check request. */
  checkFetch?: typeof fetch;
}

function rethrow(err: unknown): never {
  if (err instanceof BatchError) throw new ApiError(err.status, err.code, err.message);
  if (err instanceof FormatsError) throw new ApiError(err.status, err.code, err.message);
  if (err instanceof ArrivalBatchError) throw new ApiError(err.status, err.code, err.message);
  if (err instanceof ConvertError) throw new ApiError(err.status, err.code, err.message);
  if (err instanceof SettingsError) throw new ApiError(400, 'invalid_setting', err.message);
  throw err;
}

/**
 * Manga part B: the Calibre library a request is about (?library=<reader library id>, or the
 * body's library), else the primary library. A library the cleanup doesn't work on is refused.
 */
function libOf(service: CleanupService, req: Request): string | null {
  const q = (req.query as Record<string, unknown>).library;
  const b = (req.body as { library?: unknown } | undefined)?.library;
  try {
    return service.libraryOr(typeof q === 'string' && q ? q : b);
  } catch (err) {
    throw new ApiError(400, 'bad_library', (err as Error).message);
  }
}

function serviceOr503(options: CleanupOptions): CleanupService {
  if (!options.service) {
    throw new ApiError(
      503,
      'cleanup_off',
      `The library cleanup is off: ${options.error ?? 'not set up'}`,
    );
  }
  return options.service;
}

function requireApplyToken(options: CleanupOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!options.service) {
      sendError(
        res,
        503,
        'cleanup_off',
        `The library cleanup is off: ${options.error ?? 'not set up'}`,
      );
      return;
    }
    const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
    const auth = match ? authenticateApplyToken(options.service.db, match[1]) : null;
    if (!auth) {
      sendError(res, 401, 'unauthorized', 'Missing, unknown or revoked cleanup token');
      return;
    }
    next();
  };
}

const STEPS: ItemState[] = [
  'verified',
  'exported',
  'tagged',
  'removed',
  // Books without an EPUB (stage 12): an EPUB added to its book (each stage checks its own steps).
  'written',
  'restored',
  'skipped',
  'failed',
];

function parseReport(body: unknown): ItemReport {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.step !== 'string' || !STEPS.includes(b.step as ItemState)) {
    throw new ApiError(400, 'bad_report', 'step must be one of ' + STEPS.join(', '));
  }
  const report: ItemReport = { step: b.step as ItemState };
  if (typeof b.detail === 'string') report.detail = b.detail;
  if (typeof b.quarantineDir === 'string') report.quarantineDir = b.quarantineDir.slice(0, 1000);
  if (typeof b.exportSha256 === 'string' && /^[0-9a-f]{64}$/.test(b.exportSha256)) {
    report.exportSha256 = b.exportSha256;
  }
  if (b.method === 'trash' || b.method === 'readd') report.method = b.method;
  if (typeof b.calibreId === 'number' && Number.isInteger(b.calibreId))
    report.calibreId = b.calibreId;
  if (typeof b.uuid === 'string' && b.uuid.length <= 100) report.uuid = b.uuid;
  // A move's added copy: the fields the sidecar compared (kept for Undo), those it wrote again.
  if (b.fields && typeof b.fields === 'object' && !Array.isArray(b.fields)) {
    const json = JSON.stringify(b.fields);
    if (json.length <= 200_000) report.fields = b.fields as Record<string, unknown>;
  }
  if (Array.isArray(b.fixed) && b.fixed.every((f) => typeof f === 'string'))
    report.fixed = (b.fixed as string[]).slice(0, 50).map((f) => f.slice(0, 50));
  if (b.renamed !== undefined) {
    const renamed = formatRenames(b.renamed);
    if (renamed && renamed.length > 0) report.renamed = renamed;
  }
  return report;
}

/** /api/v1/cleanup-apply/*: the sidecar's token only. Mounted before requireUser. */
export function createCleanupApplyRouter(options: CleanupOptions): Router {
  const router = express.Router();
  router.use('/cleanup-apply', requireApplyToken(options));

  router.post('/cleanup-apply/heartbeat', (req, res) => {
    const service = serviceOr503(options);
    service.heartbeat((req.body ?? {}) as Record<string, unknown>);
    const settings = getSettings(service.db);
    res.json({
      calibre: service.sidecarConfig(),
      itemDelaySeconds: settings.pacing.itemDelaySeconds,
      pollSeconds: 15,
      // 1.6.0: the library the move puts books in (the sidecar checks its columns), or null.
      moveTarget: service.moveTargetForSidecar(),
      // 1.9.3 (move books by language): the libraries books are moved to by language.
      langMoveTargets: service.langMoveTargetsForSidecar(),
      // 1.7.0 (manga part B): every library the cleanup works on (their #illustrator is checked).
      cleanupLibraries: service
        .cleanupLibraries()
        .map((lib) => service.calibreLibraryOf(lib))
        .filter((id): id is string => !!id),
    });
  });

  router.post(
    '/cleanup-apply/claim',
    asyncHandler(async (_req, res) => {
      const service = serviceOr503(options);
      const login = service.sidecarConfig();
      if (!login?.libraryId) {
        res.json({
          batch: null,
          wait: login
            ? 'The library on the content server is not known yet'
            : 'The Calibre settings are not complete',
        });
        return;
      }
      res.json(await service.batches.claim());
    }),
  );

  // 1.5.0: the user's edits from the reader, asked for between the chunks of a running batch.
  router.post(
    '/cleanup-apply/edits/claim',
    asyncHandler(async (_req, res) => {
      const service = serviceOr503(options);
      if (!service.sidecarConfig()?.libraryId) {
        res.json({ batch: null, wait: null });
        return;
      }
      res.json(await service.batches.claim(Date.now(), { editsOnly: true }));
    }),
  );

  router.get('/cleanup-apply/batches/:id/metadata-snapshot', (req, res) => {
    const service = serviceOr503(options);
    let file: string;
    try {
      file = service.batches.snapshotFileFor(req.params.id);
    } catch (err) {
      rethrow(err);
    }
    const stream = createReadStream(file);
    stream.once('error', () => {
      if (!res.headersSent)
        sendError(res, 404, 'not_found', 'The snapshot is not there; claim again');
      else res.destroy();
    });
    stream.once('open', () => {
      res.setHeader('Content-Type', 'application/vnd.sqlite3');
      stream.pipe(res);
    });
  });

  router.post('/cleanup-apply/batches/:id/snapshot-saved', (req, res) => {
    const service = serviceOr503(options);
    const sha = (req.body as { sha256?: unknown } | undefined)?.sha256;
    if (typeof sha !== 'string') throw new ApiError(400, 'bad_request', 'sha256 is required');
    try {
      service.batches.snapshotSaved(req.params.id, sha);
    } catch (err) {
      rethrow(err);
    }
    res.json({ ok: true });
  });

  router.post('/cleanup-apply/batches/:id/progress', (req, res) => {
    const service = serviceOr503(options);
    try {
      service.batches.progress(req.params.id);
    } catch (err) {
      rethrow(err);
    }
    res.json({ ok: true });
  });

  router.post('/cleanup-apply/batches/:id/items/:item', (req, res) => {
    const service = serviceOr503(options);
    const itemId = Number(req.params.item);
    if (!Number.isInteger(itemId)) throw new ApiError(404, 'not_found', 'No such item');
    try {
      res.json(service.batches.report(req.params.id, itemId, parseReport(req.body)));
    } catch (err) {
      rethrow(err);
    }
  });

  // Manga part A: the server's half of the check after a move's add (the stored EPUB, the
  // cover and the title sort, read from the read-only library mounts).
  router.post(
    '/cleanup-apply/batches/:id/items/:item/move-check',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const itemId = Number(req.params.item);
      const b = (req.body ?? {}) as { calibreId?: unknown; uuid?: unknown; renamed?: unknown };
      if (
        !Number.isInteger(itemId) ||
        typeof b.calibreId !== 'number' ||
        typeof b.uuid !== 'string'
      )
        throw new ApiError(400, 'bad_request', 'calibreId and uuid are required');
      const renamed = b.renamed === undefined ? [] : formatRenames(b.renamed);
      if (!renamed) throw new ApiError(400, 'bad_request', 'renamed is not a list of renames');
      try {
        res.json(
          await service.batches.moves.checkArrived(
            req.params.id,
            itemId,
            { calibreId: b.calibreId, uuid: b.uuid.slice(0, 100) },
            renamed,
          ),
        );
      } catch (err) {
        rethrow(err);
      }
    }),
  );

  const bookParams = (req: Request): { batchId: string; calibreId: number } => {
    const calibreId = Number(req.params.book);
    if (!Number.isInteger(calibreId)) throw new ApiError(404, 'not_found', 'No such book');
    return { batchId: req.params.id, calibreId };
  };
  const listed = (v: unknown): ListedBook | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as ListedBook) : null;
  // A file the sidecar kept in its quarantine (an absolute path; the sidecar itself only
  // ever writes a cover back from inside its quarantine folder).
  const quarantinePath = (v: unknown): string | null =>
    typeof v === 'string' &&
    v.length < 1000 &&
    /^(\/|[A-Za-z]:[\\/])/.test(v) &&
    !v.split(/[\\/]/).includes('..')
      ? v
      : null;

  // Stage 2: what Calibre shows now → what to write for this book.
  // Book covers: Calibre's current picture is kept in the server's cover archive before any
  // cover write is answered (a cover is not written when it can't be kept).
  router.post(
    '/cleanup-apply/batches/:id/books/:book/verify',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const { batchId, calibreId } = bookParams(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      try {
        const writer = service.batches.writerOf(batchId);
        const current = listed(body.current);
        const kept = await writer.keepCurrentCover(batchId, calibreId, current);
        // Calibre's title sort, read on the lookup thread (a sort change, a title that may keep
        // its reading: sort-readings.ts).
        const liveSort = await writer.liveSortFor(batchId, calibreId, current);
        res.json(
          writer.verify(
            batchId,
            calibreId,
            current,
            quarantinePath(body.oldCoverPath),
            Date.now(),
            kept,
            liveSort,
          ),
        );
      } catch (err) {
        rethrow(err);
      }
    }),
  );

  // Stage 2: what Calibre shows after the write.
  router.post(
    '/cleanup-apply/batches/:id/books/:book/written',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const { batchId, calibreId } = bookParams(req);
      const b = (req.body ?? {}) as Record<string, unknown>;
      const report: WrittenReport = {
        current: listed(b.current),
        error: typeof b.error === 'string' ? b.error.slice(0, 2000) : null,
        final: b.final === true,
        oldCoverPath: quarantinePath(b.oldCoverPath),
        coverSkipped: typeof b.coverSkipped === 'string' ? b.coverSkipped.slice(0, 500) : null,
      };
      try {
        const writer = service.batches.writerOf(batchId);
        // A sort change is checked against Calibre's live title sort (liveSortFor).
        const liveSort = await writer.liveSortFor(batchId, calibreId, report.current, 'written');
        res.json(writer.writtenReport(batchId, calibreId, report, Date.now(), liveSort));
      } catch (err) {
        rethrow(err);
      }
    }),
  );

  // Stage 2: the EPUB's own cover, ready for calibredb (D1). Read-only; no file is written.
  router.get(
    '/cleanup-apply/batches/:id/books/:book/cover',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const { batchId, calibreId } = bookParams(req);
      try {
        const cover = await service.batches.writerOf(batchId).coverFor(batchId, calibreId);
        res.setHeader('Content-Type', cover.ext === 'png' ? 'image/png' : 'image/jpeg');
        res.setHeader('X-Cover-Ext', cover.ext);
        res.setHeader('X-Cover-Sha256', cover.sha256);
        res.end(cover.bytes);
      } catch (err) {
        rethrow(err);
      }
    }),
  );

  // Stage 2: Calibre's cover.jpg before it is replaced (kept in the quarantine for Undo).
  router.get(
    '/cleanup-apply/batches/:id/books/:book/old-cover',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const { batchId, calibreId } = bookParams(req);
      try {
        const bytes = await service.batches.writerOf(batchId).oldCover(batchId, calibreId);
        res.setHeader('Content-Type', 'image/jpeg');
        res.end(bytes);
      } catch (err) {
        rethrow(err);
      }
    }),
  );

  // Book covers: the one-time import of the quarantine's earlier covers into the server's cover
  // archive (the sidecar's `node /app/dist/import-covers.js`; edits/cover-import.ts).
  router.get('/cleanup-apply/cover-archive/quarantine', (_req, res) => {
    const service = serviceOr503(options);
    res.json({ covers: quarantineCovers(service.db) });
  });

  router.post(
    '/cleanup-apply/cover-archive/quarantine/:changeId',
    express.raw({ type: () => true, limit: MAX_COVER_BYTES }),
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const changeId = Number(req.params.changeId);
      if (!Number.isInteger(changeId) || changeId <= 0)
        throw new ApiError(400, 'bad_request', 'A change id is needed');
      const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const sha = req.header('x-sha256') ?? null;
      try {
        res.json(
          await importQuarantineCover(service.db, service.coverArchive, changeId, bytes, sha),
        );
      } catch (err) {
        if (err instanceof ImportError) throw new ApiError(err.status, err.code, err.message);
        throw err;
      }
    }),
  );

  router.post('/cleanup-apply/batches/:id/finish', (req, res) => {
    const service = serviceOr503(options);
    const error = (req.body as { error?: unknown } | undefined)?.error;
    try {
      const batch = service.batches.finish(
        req.params.id,
        typeof error === 'string' ? error.slice(0, 2000) : null,
      );
      service.stepTagRenames();
      void service.tagLooks.kick();
      void service.tick();
      res.json({ batch });
    } catch (err) {
      rethrow(err);
    }
  });

  // WP20g: the import's add batches (the sidecar's arrivals.ts).
  router.post('/cleanup-apply/arrivals/claim', (_req, res) => {
    const service = serviceOr503(options);
    const login = service.sidecarConfig();
    // A cleanup batch goes first; an add batch never runs beside one.
    if (!login?.libraryId || service.batches.open()) {
      res.json({ batch: null });
      return;
    }
    res.json({
      batch: service.arrivals.addBatches.claim(
        Date.now(),
        (lib) => service.calibreLibraryOf(lib),
        login.libraryId,
      ),
    });
  });

  // 1.9.1 (manga part C): converted books' EPUBs get Calibre's metadata, never beside a batch.
  router.post('/cleanup-apply/arrivals/embed/claim', (_req, res) => {
    const service = serviceOr503(options);
    const login = service.sidecarConfig();
    if (!login?.libraryId || service.batches.open() || service.arrivals.addBatches.open()) {
      res.json({ embed: null });
      return;
    }
    const libraryOf = (lib: string) => service.calibreLibraryOf(lib);
    // Part C's first embeds first, then the converted books whose EPUB is to follow Calibre
    // (epub-follow/follow.ts; ids above FOLLOW_BASE).
    res.json({
      embed:
        embedClaim(service.db, libraryOf, login.libraryId) ??
        followClaim(service.db, libraryOf, login.libraryId),
    });
  });

  router.post('/cleanup-apply/arrivals/embed/done', (req, res) => {
    const service = serviceOr503(options);
    const raw = (req.body as { results?: unknown } | undefined)?.results;
    if (!Array.isArray(raw)) throw new ApiError(400, 'bad_request', 'results must be a list');
    const results: EmbedResult[] = [];
    for (const r of raw as Record<string, unknown>[]) {
      const outcome = r.outcome;
      if (
        !Number.isInteger(r.unitId) ||
        (outcome !== 'embedded' && outcome !== 'gone' && outcome !== 'failed')
      )
        throw new ApiError(400, 'bad_request', 'Each result needs a unit and an outcome');
      results.push({
        unitId: r.unitId as number,
        outcome,
        detail: typeof r.detail === 'string' ? r.detail.slice(0, 500) : null,
      });
    }
    embedDone(
      service.db,
      results.filter((r) => r.unitId < FOLLOW_BASE),
    );
    const follow = results.filter((r) => r.unitId >= FOLLOW_BASE);
    if (follow.length) {
      followDone(service.db, follow);
      service.epubFollowChanged();
    }
    res.json({ ok: true });
  });

  router.post('/cleanup-apply/arrivals/items/:id', (req, res) => {
    const service = serviceOr503(options);
    const id = Number(req.params.id);
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      res.json(
        service.arrivals.addBatches.report(id, {
          step: typeof b.step === 'string' ? b.step : '',
          calibreId: typeof b.calibreId === 'number' ? b.calibreId : undefined,
          uuid: typeof b.uuid === 'string' ? b.uuid.slice(0, 100) : undefined,
          quarantineDir:
            typeof b.quarantineDir === 'string' ? b.quarantineDir.slice(0, 1000) : undefined,
          detail: typeof b.detail === 'string' ? b.detail.slice(0, 1000) : undefined,
        }),
      );
      void service.tick();
    } catch (err) {
      rethrow(err);
    }
  });

  // The file to add, read only from the sources mount; the sidecar checks its SHA-256.
  router.get('/cleanup-apply/arrivals/items/:id/file', (req, res) => {
    const service = serviceOr503(options);
    try {
      const f = service.arrivals.fileForItem(Number(req.params.id));
      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader('Content-Length', String(f.size));
      res.setHeader('X-File-Sha256', f.sha256);
      const stream = streamSource(f.path);
      stream.on('error', (err) => res.destroy(err));
      stream.pipe(res);
    } catch (err) {
      rethrow(err);
    }
  });

  // Manga part C (apply sidecar 1.9.0): a converted book's other formats for its add, read only.
  router.get(
    '/cleanup-apply/arrivals/items/:id/formats/:n',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      let f: {
        size: number;
        write: (out: NodeJS.WritableStream & import('stream').Writable) => Promise<void>;
      };
      try {
        f = service.arrivals.formatForItem(Number(req.params.id), Number(req.params.n));
      } catch (err) {
        rethrow(err);
      }
      const done = await service.arrivals.withConvertDisk(async () => {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Length', String(f.size));
        try {
          await f.write(res);
          res.end();
        } catch (err) {
          res.destroy(err as Error);
        }
        return true;
      });
      if (done === null)
        sendError(res, 503, 'disk_busy', 'Another job reads the disk; asked again soon');
    }),
  );

  // Manga part C: the picture books' conversion jobs (one at a time, only during a run's
  // convert phase, never beside a cleanup batch).
  router.post('/cleanup-apply/arrivals/convert/claim', (_req, res) => {
    const service = serviceOr503(options);
    if (!service.sidecarConfig()?.libraryId || service.batches.open()) {
      res.json({ job: null });
      return;
    }
    res.json({ job: service.arrivals.convertClaim() });
  });

  router.post('/cleanup-apply/arrivals/convert/jobs/:id/alive', (req, res) => {
    const service = serviceOr503(options);
    try {
      service.arrivals.conversions.alive(Number(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      rethrow(err);
    }
  });

  router.get(
    '/cleanup-apply/arrivals/convert/jobs/:id/source',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      let src: ReturnType<CleanupService['arrivals']['conversions']['jobSource']>;
      try {
        src = service.arrivals.conversions.jobSource(Number(req.params.id));
      } catch (err) {
        rethrow(err);
      }
      const done = await service.arrivals.withConvertDisk(async () => {
        res.setHeader('Content-Type', src.contentType);
        res.setHeader('Content-Length', String(src.size));
        try {
          await src.write(res);
          res.end();
        } catch (err) {
          res.destroy(err as Error);
        }
        return true;
      });
      if (done === null)
        sendError(res, 503, 'disk_busy', 'Another job reads the disk; asked again soon');
    }),
  );

  router.put(
    '/cleanup-apply/arrivals/convert/jobs/:id/:what',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const what = req.params.what;
      if (what !== 'epub' && what !== 'cbz') throw new ApiError(404, 'not_found', 'No such route');
      const sha = String(req.header('x-sha256') ?? '');
      const size = Number(req.header('content-length') ?? 0) || 0;
      const q = (req.query as Record<string, unknown>).part;
      const part = typeof q === 'string' && /^\d{1,4}$/.test(q) ? Number(q) : null;
      try {
        await service.arrivals.conversions.receive(
          Number(req.params.id),
          part,
          what,
          req,
          sha,
          size,
        );
      } catch (err) {
        rethrow(err);
      }
      res.json({ ok: true });
    }),
  );

  router.post('/cleanup-apply/arrivals/convert/jobs/:id/done', (req, res) => {
    const service = serviceOr503(options);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : null);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const sha = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : null);
    const outcome = str(b.outcome, 20);
    const parts: ConvertPart[] = Array.isArray(b.parts)
      ? (b.parts as Record<string, unknown>[]).slice(0, 500).flatMap((p) => {
          const e = sha(p.epubSha256);
          const c = sha(p.cbzSha256);
          if (!e || !c || typeof p.n !== 'number') return [];
          return [
            {
              n: p.n,
              prefix: str(p.prefix, 1000) ?? '',
              images: num(p.images) ?? 0,
              epubSha256: e,
              epubSize: num(p.epubSize) ?? 0,
              cbzSha256: c,
              cbzSize: num(p.cbzSize) ?? 0,
            },
          ];
        })
      : [];
    const r: ConvertResult = {
      outcome:
        outcome === 'converted' || outcome === 'listed' || outcome === 'drm' ? outcome : 'failed',
      kind: str(b.kind, 40),
      method: str(b.method, 40),
      detail: str(b.detail),
      sourceSize: num(b.sourceSize),
      sourceSha256: sha(b.sourceSha256),
      sourceImages: num(b.sourceImages),
      sourceChars: num(b.sourceChars),
      epubChars: num(b.epubChars),
      epubSha256: sha(b.epubSha256),
      epubSize: num(b.epubSize),
      ms: num(b.ms) ?? 0,
      entries: num(b.entries),
      ...(parts.length ? { parts } : {}),
    };
    try {
      service.arrivals.conversions.finish(Number(req.params.id), r);
    } catch (err) {
      rethrow(err);
    }
    void service.tick();
    res.json({ ok: true });
  });

  router.post('/cleanup-apply/arrivals/batches/:id/finish', (req, res) => {
    const service = serviceOr503(options);
    const error = (req.body as { error?: unknown } | undefined)?.error;
    try {
      service.arrivals.addBatches.finish(
        Number(req.params.id),
        typeof error === 'string' ? error.slice(0, 2000) : null,
      );
      void service.tick();
      res.json({ ok: true });
    } catch (err) {
      rethrow(err);
    }
  });

  // Books without an EPUB (sidecar 1.8.0): the conversion jobs and the checked EPUBs.
  router.post('/cleanup-apply/formats/claim', (_req, res) => {
    const service = serviceOr503(options);
    const login = service.sidecarConfig();
    // A cleanup batch goes first; a conversion never runs beside one.
    if (
      !login?.libraryId ||
      service.batches.open() ||
      !service.batches.sidecarAtLeast(FORMATS_CONVERT_SIDECAR_VERSION)
    ) {
      res.json({ job: null });
      return;
    }
    res.json({ job: service.claimFormatJob() });
  });

  router.post('/cleanup-apply/formats/jobs/:id/alive', (req, res) => {
    const service = serviceOr503(options);
    try {
      service.formatsForJob(Number(req.params.id)).jobAlive(Number(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      rethrow(err);
    }
  });

  router.put(
    '/cleanup-apply/formats/jobs/:id/epub',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const sha = String(req.header('x-sha256') ?? '');
      const size = Number(req.header('content-length') ?? 0) || 0;
      try {
        const id = Number(req.params.id);
        await service.formatsForJob(id).receiveEpub(id, req, sha, size);
      } catch (err) {
        rethrow(err);
      }
      res.json({ ok: true });
    }),
  );

  router.post('/cleanup-apply/formats/jobs/:id/done', (req, res) => {
    const service = serviceOr503(options);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : null);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const facts: JobFacts = {
      outcome: str(b.outcome, 40) ?? 'failed',
      kind: str(b.kind, 40),
      method: str(b.method, 40),
      detail: str(b.detail),
      sourceSize: num(b.sourceSize),
      sourceSha256: str(b.sourceSha256, 64),
      sourceChars: num(b.sourceChars),
      epubChars: num(b.epubChars),
      sourceImages: num(b.sourceImages),
      epubSha256: str(b.epubSha256, 64),
      epubSize: num(b.epubSize),
      ms: num(b.ms) ?? 0,
      entries: num(b.entries),
    };
    try {
      service.formatsForJob(Number(req.params.id)).finishJob(Number(req.params.id), facts);
    } catch (err) {
      rethrow(err);
    }
    service.formatsChanged();
    res.json({ ok: true });
  });

  router.get('/cleanup-apply/formats/items/:id/epub', (req, res) => {
    const service = serviceOr503(options);
    try {
      const f = service.batches.formats.epubForItem(Number(req.params.id));
      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader('Content-Length', String(f.size));
      res.setHeader('X-Sha256', f.sha256);
      const stream = createReadStream(f.file);
      stream.on('error', (err) => res.destroy(err));
      stream.pipe(res);
    } catch (err) {
      rethrow(err);
    }
  });

  router.use('/cleanup-apply', (_req, res) => sendError(res, 404, 'not_found', 'No such route'));
  return router;
}

function parseStage(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 5) throw new ApiError(404, 'not_found', 'No such stage');
  return n;
}

function batchView(service: CleanupService, id: string) {
  const batch = service.batches.get(id);
  if (!batch) throw new ApiError(404, 'not_found', 'No such batch');
  return { ...batch, counts: service.batches.itemCounts(id) };
}

function proposalView(r: Record<string, unknown>) {
  const { evidence_json, handoff_json, old_json, new_json, ...rest } = r as Record<
    string,
    unknown
  > & {
    evidence_json?: string;
    handoff_json?: string | null;
    old_json?: string | null;
    new_json?: string | null;
  };
  return {
    ...rest,
    evidence: evidence_json ? (JSON.parse(evidence_json) as unknown) : null,
    handoff: handoff_json ? (JSON.parse(handoff_json) as unknown) : null,
    ...(old_json !== undefined ? { old: old_json ? (JSON.parse(old_json) as unknown) : null } : {}),
    ...(new_json !== undefined ? { new: new_json ? (JSON.parse(new_json) as unknown) : null } : {}),
  };
}

function audioOr503(
  options: CleanupOptions,
  req?: { query: Record<string, unknown>; body?: unknown; path: string },
): AudioCleanupService {
  if (!options.audio) {
    throw new ApiError(
      503,
      'cleanup_off',
      `The audiobook cleanup is off: ${options.error ?? 'not set up'}`,
    );
  }
  // WP22a: ?library= (or the body's library) picks the library; the Japanese one by default.
  const raw =
    (typeof req?.query.library === 'string' ? req.query.library : undefined) ??
    (req?.body && typeof (req.body as { library?: unknown }).library === 'string'
      ? (req.body as { library: string }).library
      : undefined);
  if (!raw || raw === 'japanese') return options.audio;
  if (!audioLibrary(raw)) throw new ApiError(400, 'bad_library', `No audiobook library ${raw}`);
  const svc = options.audioLibraries?.[raw];
  if (!svc)
    throw new ApiError(
      503,
      'cleanup_off',
      `The ${raw} audiobook library is not set up (CLEANUP_AUDIO_EN_TORRENTS_DIR, CLEANUP_AUDIO_EN_LIBRARY_DIR)`,
    );
  return svc;
}

function page(req: Request): { offset: number; limit: number } {
  return {
    offset: Math.max(0, Number(req.query.offset) || 0),
    limit: Math.min(200, Math.max(1, Number(req.query.limit) || 50)),
  };
}

/** A list's route: `?q=` searches the whole list (list-search.ts). */
const listRoutes =
  (router: Router, options: CleanupOptions) =>
  (
    path: string,
    handler: (req: Request, res: Response) => void,
    finish?: Parameters<typeof listRoute>[2],
  ) =>
    router.get(
      path,
      listRoute(() => serviceOr503(options).listSearch, handler, finish),
    );

/**
 * Before a list that answers from a library's whole copy: the copy read in slices when the
 * indexer made a new one, so the list itself never reads it on the main thread. A read that fails
 * is left to the list, which says what is wrong as it always did.
 */
const afterReading = (read: (req: Request) => Promise<unknown>): RequestHandler =>
  asyncHandler(async (req, _res, next) => {
    try {
      await read(req);
    } catch {
      // The list's own answer says it.
    }
    next();
  });

/**
 * /api/v1/cleanup/audio/*: the audiobook cleanup (WP21a). Analysis only; Audiobookshelf is
 * only read.
 */
function addAudioRoutes(router: Router, options: CleanupOptions): void {
  const list = listRoutes(router, options);
  router.get(
    '/cleanup/audio/status',
    asyncHandler(async (req, res) => {
      if (!options.audio) {
        res.json({ available: false, error: options.error ?? 'not set up' });
        return;
      }
      const lib = typeof req.query.library === 'string' ? req.query.library : '';
      if (lib && lib !== 'japanese' && audioLibrary(lib) && !options.audioLibraries?.[lib]) {
        res.json({ available: false, library: lib, error: `The ${lib} library is not set up` });
        return;
      }
      const audio = audioOr503(options, req);
      audio.warmLinks();
      const status = await audio.statusSliced();
      res.json({
        available: true,
        // WP22a: the libraries the page can show (the Japanese one always).
        libraries: ['japanese', ...Object.keys(options.audioLibraries ?? {})],
        ...status,
      });
    }),
  );

  router.put(
    '/cleanup/audio/stages/:stage',
    asyncHandler(async (req, res) => {
      const audio = audioOr503(options, req);
      const stage = Number(req.params.stage);
      const mode = (req.body as { mode?: unknown } | undefined)?.mode;
      if (mode !== 'off' && mode !== 'analyse' && mode !== 'on') {
        throw new ApiError(400, 'bad_request', 'mode must be off, analyse or on');
      }
      try {
        await audio.setMode(stage, mode);
      } catch (err) {
        throw new ApiError(409, 'not_available', (err as Error).message);
      }
      res.json(audio.status());
    }),
  );

  router.post('/cleanup/audio/stages/:stage/analyse', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      audio.reanalyse(Number(req.params.stage));
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json(audio.status());
  });

  router.post('/cleanup/audio/abs-snapshots', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      void audio.takeSnapshot();
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.status(202).json(audio.status());
  });

  router.get('/cleanup/audio/abs-snapshots/:id', (req, res) => {
    const audio = audioOr503(options, req);
    const m = /^(\d+)(?:\.(json|csv))?$/.exec(req.params.id);
    if (!m) throw new ApiError(404, 'not_found', 'No such snapshot');
    const id = Number(m[1]);
    const format = m[2] ?? 'json';
    if (format === 'csv') {
      const csv = audio.snapshotCsv(id);
      if (csv === null) throw new ApiError(404, 'not_found', 'No such snapshot');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="audiobookshelf-progress-${id}.csv"`,
      );
      res.send(csv);
      return;
    }
    const data = audio.snapshot(id);
    if (!data) throw new ApiError(404, 'not_found', 'No such snapshot');
    if (m[2] === 'json') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="audiobookshelf-snapshot-${id}.json"`,
      );
    }
    res.json(data);
  });

  list('/cleanup/audio/files', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      res.json(audio.files(String(req.query.list ?? ''), page(req)));
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
  });

  list(
    '/cleanup/audio/books',
    (req, res) => {
      const audio = audioOr503(options, req);
      try {
        res.json(audio.books(String(req.query.list ?? ''), page(req)));
      } catch (err) {
        throw new ApiError(400, 'bad_request', (err as Error).message);
      }
    },
    (rows, req) =>
      audioOr503(options, req).withLinks(rows, (r) => ({ folder: r.absFolder as string | null })),
  );

  // Stage 3 (WP21b): duplicate groups and review items, the user's choices, short clips.
  list('/cleanup/audio/dups', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      res.json(audio.dups(String(req.query.list ?? ''), page(req)));
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
  });

  router.post('/cleanup/audio/dups/:id', (req, res) => {
    const audio = audioOr503(options, req);
    const decision = (req.body as { decision?: unknown } | undefined)?.decision;
    if (typeof decision !== 'string') {
      throw new ApiError(400, 'bad_request', 'decision must be keep_all, keep:<copy> or clear');
    }
    try {
      audio.decideDup(Number(req.params.id), decision as DupDecision);
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
    res.json({ ok: true });
  });

  router.get('/cleanup/audio/clip/:copyId/:at', (req, res, next) => {
    const audio = audioOr503(options, req);
    const at = req.params.at;
    const copyId = Number(req.params.copyId);
    if ((at !== 'start' && at !== 'end') || !Number.isInteger(copyId)) {
      throw new ApiError(400, 'bad_request', 'Ask for /clip/<copy id>/start or /end');
    }
    audio
      .clip(copyId, at)
      .then((buf) => {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'private, max-age=600');
        res.send(buf);
      })
      .catch((err: Error) => {
        if (err instanceof AudioBusyError) {
          res.setHeader('Retry-After', '15');
          next(new ApiError(503, 'calibre_busy', err.message));
        } else next(new ApiError(404, 'not_found', err.message));
      });
  });

  // Stage 4 (WP21c): the online lookups' lists and "Ask again" for a site. A paused site is
  // resumed through the Calibre cleanup's existing route (the queue is shared).
  list(
    '/cleanup/audio/online',
    (req, res) => {
      const audio = audioOr503(options, req);
      try {
        res.json(audio.online(String(req.query.list ?? ''), page(req)));
      } catch (err) {
        throw new ApiError(400, 'bad_request', (err as Error).message);
      }
    },
    (rows, req) =>
      audioOr503(options, req).withLinks(rows, (r) => ({ unitKey: r.unitKey as string })),
  );

  router.post('/cleanup/audio/online/sites/:site/retry', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      res.json(audio.retryOnlineSite(req.params.site));
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
  });

  // Stage 5 (WP21d): the metadata lists (read only: no editing in WP21d).
  list(
    '/cleanup/audio/meta',
    (req, res) => {
      const audio = audioOr503(options, req);
      try {
        res.json(audio.meta(String(req.query.list ?? ''), page(req)));
      } catch (err) {
        throw new ApiError(400, 'bad_request', (err as Error).message);
      }
    },
    (rows, req) =>
      audioOr503(options, req).withLinks(rows, (r) => ({ unitKey: r.unitKey as string })),
  );

  // Stage 6 (WP21e-1): the build's lists, the move list and the plan as CSV, "Check again".
  list('/cleanup/audio/build', (req, res) => {
    const audio = audioOr503(options, req);
    res.json(audio.build(String(req.query.list ?? ''), page(req)));
  });

  router.get('/cleanup/audio/build/:file', (req, res) => {
    const audio = audioOr503(options, req);
    const file = req.params.file;
    if (file !== 'moves.csv' && file !== 'plan.csv')
      throw new ApiError(404, 'not_found', 'No such file');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${file === 'moves.csv' ? 'audiobooks-move-list.csv' : 'audiobooks-build-plan.csv'}"`,
    );
    res.send(audio.buildCsv(file === 'moves.csv' ? 'moves' : 'plan'));
  });

  router.post('/cleanup/audio/build/check-again', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      audio.buildCheckAgain();
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json(audio.status());
  });

  // Stage 7 (WP21f-1): the new arrivals' lists, review choices, Resume and the plan as CSV.
  // Run now is POST /cleanup/audio/stages/7/analyse.
  list(
    '/cleanup/audio/arrivals',
    (req, res) => {
      const audio = audioOr503(options, req);
      // run=<run id>: that run's rows (default: the current run's, else the last one's).
      const raw = req.query.run;
      const run = typeof raw === 'string' && raw !== '' ? Number(raw) : null;
      if (run !== null && (!Number.isSafeInteger(run) || run <= 0))
        throw new ApiError(400, 'bad_run', 'run must be a run id');
      const reason = typeof req.query.reason === 'string' ? req.query.reason || null : null;
      res.json(audio.arrivals(String(req.query.list ?? 'new'), { ...page(req), run, reason }));
    },
    (rows, req) => audioOr503(options, req).linkArrivals(String(req.query.list ?? 'new'), rows),
  );

  // A list row's cover, fetched from Audiobookshelf by the server (GET only; the key stays here).
  // item=<ABS item id> | folder=<the book's folder in the library> | unit=<the recording's key>:
  // the first that is given. 404: no cover (or the recording is no library book).
  router.get(
    '/cleanup/audio/cover',
    asyncHandler(async (req, res) => {
      const audio = audioOr503(options, req);
      const q = req.query as Record<string, unknown>;
      const one = (v: unknown) => (typeof v === 'string' && v !== '' ? v.slice(0, 2000) : null);
      const ref = { itemId: one(q.item), folder: one(q.folder), unitKey: one(q.unit) };
      if (!ref.itemId && !ref.folder && !ref.unitKey)
        throw new ApiError(400, 'bad_cover', 'item, folder or unit is needed');
      let cover: AudioCover | null;
      try {
        cover = await audio.cover(ref);
      } catch (err) {
        if (err instanceof AbsError)
          throw err.status === null && /not set/.test(err.message)
            ? new ApiError(409, 'abs_not_set_up', `${err.message} (the cleanup’s Settings)`)
            : new ApiError(502, 'abs_failed', err.message);
        throw err;
      }
      if (!cover) throw new ApiError(404, 'no_cover', 'This audiobook has no cover');
      res.set('Cache-Control', `private, max-age=${COVER_MAX_AGE_SECONDS}`);
      res.set('X-Content-Type-Options', 'nosniff');
      res.type(cover.type);
      res.send(cover.bytes);
    }),
  );

  router.get('/cleanup/audio/arrivals/plan.csv', (req, res) => {
    const audio = audioOr503(options, req);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audiobooks-new-arrivals-plan.csv"');
    res.send(audio.arrivalsCsv());
  });

  router.post('/cleanup/audio/arrivals/reviews/:id', (req, res) => {
    const audio = audioOr503(options, req);
    const decision = (req.body as { decision?: unknown } | undefined)?.decision;
    if (typeof decision !== 'string') throw new ApiError(400, 'bad_request', 'decision is missing');
    try {
      audio.arrivalsDecide(Number(req.params.id), decision);
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
    res.json({ ok: true });
  });

  // A daily run whose changes to books already in the library stopped half-way: what it did is
  // put back and the run finishes (LibraryChanges.undo).
  router.post('/cleanup/audio/arrivals/undo-changes', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      res.json(audio.arrivalsUndoChanges());
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
  });

  // WP21f-2: a review choice for a book of the library changes: a field 'mine' | 'ours' (your
  // ABS edit or the cleanup's value), or 'rename' 'now' (rename its links although someone is
  // listening: the place moves). Applied at the next run.
  router.post('/cleanup/audio/library-changes/:bookId/choice', (req, res) => {
    const audio = audioOr503(options, req);
    const body = (req.body ?? {}) as { field?: unknown; choice?: unknown };
    if (typeof body.field !== 'string' || typeof body.choice !== 'string')
      throw new ApiError(400, 'bad_request', 'field and choice are needed');
    try {
      audio.libraryChoice(Number(req.params.bookId), body.field, body.choice);
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
    res.json({ ok: true });
  });

  // Stage 8 (WP21g): the pairs with the Calibre ebooks (lists, CSV) and your review choices:
  // field 'pair' (a Calibre id, or null for "no ebook") or 'series' ('calibre' | 'none').
  list(
    '/cleanup/audio/ebooks',
    (req, res) => {
      const audio = audioOr503(options, req);
      try {
        res.json(audio.ebooks(String(req.query.list ?? 'auto'), page(req)));
      } catch (err) {
        throw new ApiError(400, 'bad_request', (err as Error).message);
      }
    },
    (rows, req) =>
      audioOr503(options, req).withLinks(rows, (r) => ({
        folder: r.folderFrom as string | undefined,
        unitKey: r.unitKey as string | undefined,
      })),
  );

  router.get('/cleanup/audio/ebooks/pairs.csv', (req, res) => {
    const audio = audioOr503(options, req);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audiobooks-ebook-pairs.csv"');
    res.send(audio.ebooksCsv());
  });

  router.post('/cleanup/audio/ebooks/choice', (req, res) => {
    const audio = audioOr503(options, req);
    const body = (req.body ?? {}) as { unit?: unknown; field?: unknown; value?: unknown };
    if (typeof body.unit !== 'string' || typeof body.field !== 'string' || !('value' in body))
      throw new ApiError(400, 'bad_request', 'unit, field and value are needed');
    try {
      audio.ebookChoice(body.unit, body.field, body.value);
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
    res.json({ ok: true });
  });

  // "Stop the run": the library's own daily run, at its next safe point (AudioStage7.requestStop).
  router.post('/cleanup/audio/arrivals/stop', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      audio.arrivalsStop();
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json(audio.status());
  });

  router.post('/cleanup/audio/arrivals/resume', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      audio.arrivalsResume();
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json(audio.status());
  });

  // The switch (WP21e-2): Switch, Undo, Delete japanese-old (each asked first on the page),
  // Continue after a pause, Cancel before anything is renamed or deleted, the link report.
  router.post(
    '/cleanup/audio/switch/start',
    asyncHandler(async (req, res) => {
      const audio = audioOr503(options, req);
      const action = (req.body as { action?: unknown } | undefined)?.action;
      if (action !== 'switch' && action !== 'undo' && action !== 'delete')
        throw new ApiError(400, 'invalid_body', 'action must be switch, undo or delete');
      try {
        await audio.switchStart(action);
      } catch (err) {
        throw new ApiError(409, 'not_available', (err as Error).message);
      }
      res.json(audio.status());
    }),
  );

  router.post('/cleanup/audio/switch/resume', (req, res) => {
    const audio = audioOr503(options, req);
    try {
      audio.switchResume();
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json(audio.status());
  });

  router.post(
    '/cleanup/audio/switch/cancel',
    asyncHandler(async (req, res) => {
      const audio = audioOr503(options, req);
      try {
        await audio.switchCancel();
      } catch (err) {
        throw new ApiError(409, 'not_available', (err as Error).message);
      }
      res.json(audio.status());
    }),
  );

  router.get('/cleanup/audio/switch/links', (req, res) => {
    const audio = audioOr503(options, req);
    const changed = req.query.changed === '1';
    res.json(
      audio.switcher?.links({ ...page(req), changedOnly: changed }) ?? { total: 0, items: [] },
    );
  });

  // Covers (WP21e-2 stop 3): set through Audiobookshelf's API, only when asked from the page.
  router.post('/cleanup/audio/switch/covers', (req, res) => {
    const audio = audioOr503(options, req);
    const what = (req.body as { action?: unknown } | undefined)?.action;
    try {
      if (what === 'start') audio.coversStart();
      else if (what === 'resume') audio.coversResume();
      else throw new ApiError(400, 'invalid_body', 'action must be start or resume');
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json(audio.status());
  });

  router.get('/cleanup/audio/switch/covers', (req, res) => {
    const audio = audioOr503(options, req);
    res.json(audio.covers?.list(page(req)) ?? { total: 0, items: [] });
  });

  router.get('/cleanup/audio/switch/links.csv', (req, res) => {
    const audio = audioOr503(options, req);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audiobooks-switch-links.csv"');
    res.send(audio.switcher?.linksCsv() ?? '');
  });

  // The cleanup's AI choices (WP21d): the model per task, the steps, this month's spending. The
  // keys, provider settings, Check models and Test batch are Settings > AI (/ai/*, src/ai/).
  router.get('/cleanup/ai/status', (req, res) => {
    res.json(audioOr503(options, req).aiStatus());
  });
}

/** /api/v1/cleanup/*: the /cleanup page. Behind requireUser. */
export function createCleanupRouter(options: CleanupOptions): Router {
  const router = express.Router();
  addAudioRoutes(router, options);
  const list = listRoutes(router, options);

  // Manga part B: the libraries the cleanup works on, one line each (the page's picker or
  // columns); light (each library's stage rows and its cached book count).
  router.get('/cleanup/libraries', (req, res) => {
    const service = serviceOr503(options);
    res.json({
      libraries: service.cleanupLibraries().map((id) => service.librarySummary(id)),
    });
  });

  router.get(
    '/cleanup/status',
    asyncHandler(async (req, res) => {
      if (!options.service) {
        res.json({ available: false, error: options.error ?? 'not set up' });
        return;
      }
      const status = await options.service.statusSliced(libOf(options.service, req));
      res.json({ available: true, ...status });
    }),
  );

  // The cleanup pages' covers (reading only): up to 200 Calibre books of one reader library, each
  // as the library's own signed thumbnail URL (null: no cover, missing, or not in the reader),
  // and in `books` the reader's book of each (null: missing or not in the reader; a book without
  // a cover has its book here), for the rows' "Open in the library".
  router.get('/cleanup/covers', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, unknown>;
    const library = typeof q.library === 'string' ? q.library : '';
    if (!library) throw new ApiError(400, 'bad_library', 'library is needed');
    const ids = (typeof q.ids === 'string' ? q.ids : '')
      .split(',')
      .filter((x) => x.trim() !== '')
      .map((x) => Number(x));
    if (ids.some((n) => !Number.isSafeInteger(n) || n <= 0))
      throw new ApiError(400, 'bad_ids', 'ids must be Calibre ids, separated by commas');
    if (ids.length > 200) throw new ApiError(400, 'too_many', 'At most 200 ids at a time');
    res.json({
      covers: service.bookCovers({ id: getAuth(res).user.id }, library, ids),
      books: service.readerBookIds(library, ids),
    });
  });

  router.get('/cleanup/settings', (req, res) => {
    const service = serviceOr503(options);
    res.json({
      settings: getSettings(service.db),
      secrets: service.secrets.info(),
      checks: service.secretChecks(),
    });
  });

  router.put('/cleanup/settings', (req, res) => {
    const service = serviceOr503(options);
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'bad_request', 'Send an object of settings');
    }
    try {
      // English books part A: the cleanup's libraries, and the import pairs' libraries.
      const refusal =
        ('libraries' in body ? service.librariesChangeRefusal(body.libraries) : null) ??
        ('arrivals' in body ? service.arrivalPairsRefusal(body.arrivals) : null);
      if (refusal) throw new ApiError(400, 'bad_setting', refusal);
      const settings = updateSettings(service.db, body);
      void service.tick();
      res.json({ settings, secrets: service.secrets.info() });
    } catch (err) {
      rethrow(err);
    }
  });

  router.put(
    '/cleanup/secrets/:name',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const name = req.params.name;
      if (!isSecretName(name)) throw new ApiError(404, 'not_found', 'No such secret');
      const value = (req.body as { value?: unknown } | undefined)?.value;
      if (typeof value !== 'string' || value.trim() === '') {
        throw new ApiError(400, 'bad_request', 'value must be non-empty text');
      }
      // Audiobookshelf's key is asked about first: a value it refuses never replaces a working key.
      if (name === 'absApiKey' && options.audio) {
        const refusal = await options.audio.absKeyRefusal(value);
        if (refusal) throw new ApiError(400, 'abs_key_refused', refusal);
      }
      try {
        service.secrets.put(name, value);
      } catch (err) {
        throw new ApiError(400, 'bad_request', (err as Error).message);
      }
      // Never echoes the value back.
      res.json({ secrets: service.secrets.info() });
    }),
  );

  // A saved secret's read-only Check (Settings › Setup): signs in or lists, never writes.
  router.post(
    '/cleanup/secrets/:name/check',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const name = req.params.name;
      if (!isSecretName(name)) throw new ApiError(404, 'not_found', 'No such secret');
      try {
        await service.checkSecret(name, {
          absRefusal: options.audio ? (k) => options.audio!.absKeyRefusal(k) : undefined,
          fetchImpl: options.checkFetch,
        });
      } catch (err) {
        throw new ApiError(409, 'not_saved', (err as Error).message);
      }
      res.json({ secrets: service.secrets.info(), checks: service.secretChecks() });
    }),
  );

  router.delete('/cleanup/secrets/:name', (req, res) => {
    const service = serviceOr503(options);
    const name = req.params.name;
    if (!isSecretName(name)) throw new ApiError(404, 'not_found', 'No such secret');
    service.secrets.remove(name);
    res.json({ secrets: service.secrets.info() });
  });

  router.put('/cleanup/stages/:stage', (req, res) => {
    const service = serviceOr503(options);
    const stage = parseStage(req.params.stage);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on') {
      throw new ApiError(400, 'bad_request', 'mode must be off, analyse or on');
    }
    try {
      service.setMode(libOf(service, req), stage, mode as StageMode);
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json({ stage: getStage(service.db, libOf(service, req) ?? '', stage) });
  });

  router.post('/cleanup/stages/:stage/resume', (req, res) => {
    const service = serviceOr503(options);
    const stage = parseStage(req.params.stage);
    service.resumeStage(libOf(service, req) ?? '', stage);
    res.json({ stage: getStage(service.db, libOf(service, req) ?? '', stage) });
  });

  // Bookmeter asked again: review marks for its held matches (right: written at the look's next
  // pass; wrong: ended). Body { library?, marks: [{ uuid, right, why }] }.
  router.post('/cleanup/stages/4/bookmeter-reask/review', (req, res) => {
    const service = serviceOr503(options);
    const a4 = service.lp(libOf(service, req)).analysis4;
    if (!a4) throw new ApiError(409, 'not_available', 'stage 4 has no analysis for this library');
    const raw = (req.body as { marks?: unknown } | undefined)?.marks;
    if (!Array.isArray(raw) || !raw.length || raw.length > 5000)
      throw new ApiError(400, 'bad_marks', 'marks: 1 to 5000 of { uuid, right, why }');
    const marks = raw.map((m: unknown) => {
      const o = (m ?? {}) as { uuid?: unknown; right?: unknown; why?: unknown };
      if (typeof o.uuid !== 'string' || typeof o.right !== 'boolean' || typeof o.why !== 'string')
        throw new ApiError(400, 'bad_marks', 'each mark needs uuid, right (true/false) and why');
      return { uuid: o.uuid, right: o.right, why: o.why.slice(0, 300) };
    });
    try {
      res.json(a4.reaskReview(marks));
    } catch (err) {
      throw new ApiError(409, 'busy', (err as Error).message);
    }
  });

  router.post('/cleanup/stages/:stage/analyse', (req, res) => {
    const service = serviceOr503(options);
    const stage = parseStage(req.params.stage);
    try {
      res.json({ progress: service.reanalyse(libOf(service, req), stage) });
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
  });

  // Stage 2: resume one paused field (a gate pause lifts only with a new analysis that passes).
  router.post('/cleanup/stages/:stage/fields/:field/resume', (req, res) => {
    const service = serviceOr503(options);
    const stage = parseStage(req.params.stage);
    if (!(STAGE2_FIELDS as readonly string[]).includes(req.params.field)) {
      throw new ApiError(404, 'not_found', 'No such field');
    }
    try {
      service.resumeField(libOf(service, req), stage, req.params.field);
    } catch (err) {
      throw new ApiError(409, 'not_available', (err as Error).message);
    }
    res.json({ ok: true });
  });

  // Proposed changes of a stage (what the analysis found), paged.
  list('/cleanup/proposals', (req, res) => {
    const service = serviceOr503(options);
    const stage = parseStage(String(req.query.stage ?? '1'));
    const state = typeof req.query.state === 'string' ? req.query.state : null;
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    // Only what counts now: the current analysis's copies plus every queued, removed, brought
    // back or kept copy (older analyses' leftovers stay in their batches' history).
    // Manga part B: the proposals of the library asked about.
    const lib = libOf(service, req) ?? '';
    const where = [
      'stage = ?',
      'library_id = ?',
      `(${CURRENT_PROPOSALS_SQL} OR decided_by IS NOT NULL)`,
    ];
    const params: unknown[] = [stage, lib, currentAnalysisId(service.db, lib, stage)];
    if (state) {
      where.push('state = ?');
      params.push(state);
    }
    for (const key of ['field', 'class', 'source'] as const) {
      const v = req.query[key];
      if (typeof v === 'string' && v !== '') {
        where.push(`${key} = ?`);
        params.push(v);
      }
    }
    const ofBook = found.change('id');
    const rows = listDb(service.db)
      .prepare(
        `SELECT id, calibre_id, calibre_uuid, field, class, review_reason, state, batch_id, source,
                old_json, new_json, evidence_json, created_at, updated_at
         FROM proposed_changes WHERE ${where.join(' AND ')}${ofBook} ORDER BY id LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Record<string, unknown>[];
    const total = (
      listDb(service.db)
        .prepare(`SELECT COUNT(*) AS n FROM proposed_changes WHERE ${where.join(' AND ')}${ofBook}`)
        .get(...params) as { n: number }
    ).n;
    res.json({ total, items: rows.map(proposalView) });
  });

  // Review queue: proposals of class review that wait for a decision (stage 1 has none).
  list('/cleanup/review', (req, res) => {
    const service = serviceOr503(options);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const lib = libOf(service, req) ?? '';
    const ofBook = found.change('id');
    const rows = listDb(service.db)
      .prepare(
        `SELECT id, stage, calibre_id, calibre_uuid, field, class, state, review_reason, source, evidence_json,
                old_json, new_json
         FROM proposed_changes INDEXED BY proposed_changes_review
         WHERE class = 'review' AND state = 'proposed' AND decided_by IS NULL AND library_id = ?${ofBook}
         ORDER BY stage, review_reason, id LIMIT 50 OFFSET ?`,
      )
      .all(lib, offset) as Record<string, unknown>[];
    const total = (
      listDb(service.db)
        .prepare(
          // cleanup.db 55's index of exactly these rows (the whole proposed_changes_counts index
          // was read: 2.5-2.9 s on the NAS; the server's stalls, part 7).
          `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_review
           WHERE class = 'review' AND state = 'proposed' AND decided_by IS NULL AND library_id = ?${ofBook}`,
        )
        .get(lib) as { n: number }
    ).n;
    res.json({ total, items: rows.map(proposalView) });
  });

  router.post('/cleanup/review/:id', (req, res) => {
    const service = serviceOr503(options);
    const decision = (req.body as { decision?: unknown } | undefined)?.decision;
    if (decision !== 'apply' && decision !== 'keep') {
      throw new ApiError(400, 'bad_request', 'decision must be apply or keep');
    }
    const id = Number(req.params.id);
    const row = service.db
      .prepare(
        `SELECT stage, library_id, analysis_id FROM proposed_changes
         WHERE id = ? AND class = 'review' AND state = 'proposed'`,
      )
      .get(id) as { stage: number; library_id: string; analysis_id: string | null } | undefined;
    if (!row) throw new ApiError(404, 'not_found', 'No such review item');
    // A held move and a held book without an EPUB are decided by their own card's code, so
    // the checks that card makes are made here too (a move it refuses is refused here) and
    // the card's writer takes the book up. Before, this list made any row automatic unseen.
    if (row.stage === MOVE_STAGE || row.stage === FORMATS_STAGE) {
      try {
        if (row.stage === FORMATS_STAGE) {
          const pass = service.formatsOf(row.library_id);
          if (!pass) throw new Error('The cleanup does not work on that library');
          pass.choose(id, decision === 'apply' ? 'fold' : 'leave');
          service.formatsChanged(row.library_id);
        } else if ((row.analysis_id ?? '').startsWith('lang-move:')) {
          service.langMove.choose(id, decision === 'apply' ? 'move' : 'keep');
          service.langMoveChanged();
        } else {
          service.move.choose(id, decision === 'apply' ? 'move' : 'keep');
          service.moveChanged();
        }
      } catch (err) {
        throw new ApiError(409, 'not_now', (err as Error).message);
      }
      res.json({ ok: true });
      return;
    }
    const now = Date.now();
    const changed = service.db
      .prepare(
        `UPDATE proposed_changes SET class = CASE WHEN ? = 'apply' THEN 'auto' ELSE class END,
           state = CASE WHEN ? = 'keep' THEN 'kept' ELSE state END,
           decided_by = 'user', decided_at = ?, updated_at = ?
         WHERE id = ? AND class = 'review' AND state = 'proposed'`,
      )
      .run(decision, decision, now, now, id).changes;
    if (changed !== 1) throw new ApiError(404, 'not_found', 'No such review item');
    if (row.stage === 5) settleReviewHolds(service.db, id, decision, now);
    void service.tick();
    res.json({ ok: true });
  });

  // Stage 3 (content duplicates): pairs by list, your decision on a pair, books, the gate.
  const stage3Books = afterReading(async (req) => {
    const service = serviceOr503(options);
    await service.stage3BooksReady(libOf(service, req));
  });
  router.get('/cleanup/stage3/pairs', stage3Books);
  list('/cleanup/stage3/pairs', (req, res) => {
    const service = serviceOr503(options);
    const view = typeof req.query.view === 'string' ? req.query.view : 'review';
    try {
      res.json(
        service.stage3Pairs(libOf(service, req), view, {
          cls: typeof req.query.class === 'string' ? req.query.class : undefined,
          offset: Math.max(0, Number(req.query.offset) || 0),
          limit: Math.min(200, Math.max(1, Number(req.query.limit) || 50)),
        }),
      );
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
  });

  router.post('/cleanup/stage3/pairs/:id', (req, res) => {
    const service = serviceOr503(options);
    const decision = (req.body as { decision?: unknown } | undefined)?.decision;
    if (
      decision !== 'keep_both' &&
      decision !== 'remove_a' &&
      decision !== 'remove_b' &&
      decision !== 'clear'
    ) {
      throw new ApiError(
        400,
        'bad_request',
        'decision must be keep_both, remove_a, remove_b or clear',
      );
    }
    try {
      service.decidePair(libOf(service, req), Number(req.params.id), decision);
    } catch (err) {
      throw new ApiError(404, 'not_found', (err as Error).message);
    }
    res.json({ ok: true });
  });

  router.get('/cleanup/stage3/books', stage3Books);
  list('/cleanup/stage3/books', (req, res) => {
    const service = serviceOr503(options);
    try {
      res.json(
        service.stage3Books(
          libOf(service, req),
          typeof req.query.view === 'string' ? req.query.view : 'omnibus',
          {
            offset: Math.max(0, Number(req.query.offset) || 0),
            limit: Math.min(200, Math.max(1, Number(req.query.limit) || 50)),
          },
        ),
      );
    } catch (err) {
      throw new ApiError(400, 'bad_request', (err as Error).message);
    }
  });

  // Manga part D1: one page of a picture pair's copy (a small JPEG) for the review row.
  router.get(
    '/cleanup/stage3/pairs/:id/page',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const side = req.query.side === 'b' ? 'b' : 'a';
      const at = Math.max(0, Math.floor(Number(req.query.at) || 0));
      let jpeg: Buffer;
      try {
        jpeg = await service.stage3PairPage(libOf(service, req), Number(req.params.id), side, at);
      } catch (err) {
        throw new ApiError(404, 'not_found', (err as Error).message);
      }
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(jpeg);
    }),
  );

  router.get('/cleanup/stage3/gate', (req, res) => {
    const service = serviceOr503(options);
    res.json({ gate: service.stage3Gate(libOf(service, req)) });
  });

  // ---------------------------------------------------------------- stage 4 (WP20d)

  list('/cleanup/stage4/proposals', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    res.json(
      service.stage4Proposals(libOf(service, req), {
        field: q.field ?? null,
        cls: q.class === 'auto' || q.class === 'review' ? q.class : null,
        source: q.source ?? null,
        offset,
        limit,
      }),
    );
  });

  // ---- More Bookmeter coverage (step 2): the pass over stage 4's stored answers ----

  const bookmeterOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.lp(lib).bookmeter;
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  router.get('/cleanup/bookmeter', (req, res) => {
    const { service } = bookmeterOr503(req);
    res.json(service.bookmeterStatus(libOf(service, req)));
  });

  router.put('/cleanup/bookmeter/mode', (req, res) => {
    const { service, pass } = bookmeterOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.bookmeterChanged(libOf(service, req));
    res.json(service.bookmeterStatus(libOf(service, req)));
  });

  router.post('/cleanup/bookmeter/again', (req, res) => {
    const { service, pass, lib } = bookmeterOr503(req);
    try {
      pass.again();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.bookmeterChanged(lib);
    res.json(service.bookmeterStatus(lib));
  });

  list('/cleanup/bookmeter/matches', (req, res) => {
    const { service, pass } = bookmeterOr503(req);
    const lib = libOf(service, req);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const source =
      q.source === 'rules' || q.source === 'ai' || q.source === 'second' ? q.source : null;
    if (!lib) {
      res.json({ total: 0, items: [] });
      return;
    }
    res.json(pass.listMatches(lib, pass.state().progress.run, source, offset, limit));
  });

  // The daily pass's matches for new books: listed, nothing of them is written.
  list('/cleanup/bookmeter/daily', (req, res) => {
    const { service } = bookmeterOr503(req);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const source =
      q.source === 'rules' ||
      q.source === 'ai' ||
      q.source === 'second' ||
      q.source === 'proof' ||
      q.source === 'plain'
        ? q.source
        : null;
    res.json(service.bookmeterDaily(libOf(service, req), source, offset, limit));
  });

  router.get('/cleanup/bookmeter/spot', (req, res) => {
    const { service, pass } = bookmeterOr503(req);
    const lib = libOf(service, req);
    res.json({
      items: lib ? pass.listSpot(lib, pass.state().progress.run) : [],
      counts: pass.spotCounts(),
      passed: pass.spotPassed(),
    });
  });

  router.put('/cleanup/bookmeter/spot/:uuid', (req, res) => {
    const { service, pass } = bookmeterOr503(req);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      pass.setVerdict(String(req.params.uuid), v);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.bookmeterChanged(libOf(service, req));
    res.json({ counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  /**
   * `?run=new` on a card's list route: the same list read from the rows its daily pass keeps
   * (under the library's id + '#new'), by the same reader. Reading only. The answer says
   * `run: 'new'`, so a page never takes the card's own rows for them.
   */
  const dailyRows = (req: Request) => (req.query as Record<string, unknown>).run === 'new';
  const sendList = (req: Request, res: Response, list: { total: number; items: unknown[] }) =>
    res.json(dailyRows(req) ? { ...list, run: 'new' } : list);

  // ---- Ids on several books: the pass over the values two books or more hold ----

  const sharedIdsOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.sharedIdsOf(lib);
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  router.get('/cleanup/shared-ids', (req, res) => {
    const { service, lib } = sharedIdsOr503(req);
    res.json(service.sharedIdsStatus(lib));
  });

  router.put('/cleanup/shared-ids/mode', (req, res) => {
    const { service, pass, lib } = sharedIdsOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.sharedIdsChanged(lib);
    res.json(service.sharedIdsStatus(lib));
  });

  router.post('/cleanup/shared-ids/again', (req, res) => {
    const { service, pass, lib } = sharedIdsOr503(req);
    try {
      pass.again();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.sharedIdsChanged(lib);
    res.json(service.sharedIdsStatus(lib));
  });

  list('/cleanup/shared-ids/list', (req, res) => {
    const { service, pass, lib } = sharedIdsOr503(req);
    const from = dailyRows(req) ? service.lp(lib).sharedIdsNew : pass;
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const outcome =
      q.outcome === 'settled' || q.outcome === 'same' || q.outcome === 'lookup'
        ? q.outcome
        : 'review';
    const key = typeof q.key === 'string' && /^[\w-]{1,30}$/.test(q.key) ? q.key : null;
    const how = q.how === 'evidence' || q.how === 'record' || q.how === 'elsewhere' ? q.how : null;
    if (!from) {
      sendList(req, res, { total: 0, items: [] });
      return;
    }
    sendList(req, res, from.listGroups({ outcome, key, how }, offset, limit));
  });

  router.get('/cleanup/shared-ids/spot', (req, res) => {
    const { pass } = sharedIdsOr503(req);
    res.json({ items: pass.listSpot(), counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  // The list of two editions (shared-ids/choices.ts): the user's choice of each id's book(s).
  router.get(
    '/cleanup/shared-ids/editions',
    afterReading((req) => sharedIdsOr503(req).pass.choices.ready()),
  );
  list('/cleanup/shared-ids/editions', (req, res) => {
    const { pass } = sharedIdsOr503(req);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(50, Math.max(1, Number(q.limit ?? 10) || 10));
    res.json(pass.choices.sets(offset, limit));
  });

  const uuids = (v: unknown): string[] | null =>
    Array.isArray(v) &&
    v.length <= 20 &&
    v.every((x) => typeof x === 'string' && /^[\w-]{1,64}$/.test(x))
      ? (v as string[])
      : null;

  router.put('/cleanup/shared-ids/editions/choice', (req, res) => {
    const { service, pass, lib } = sharedIdsOr503(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const books = uuids(b.books);
    const owners = b.owners === null ? null : uuids(b.owners);
    if (typeof b.key !== 'string' || typeof b.value !== 'string' || !books || books.length < 2)
      throw new ApiError(400, 'bad_choice', 'key, value and the set of books are needed');
    if (owners === null && b.owners !== null)
      throw new ApiError(400, 'bad_choice', 'owners must be a list of the set’s books, or null');
    try {
      pass.choices.choose({ key: b.key, value: b.value, books, owners });
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.sharedIdsChanged(lib);
    res.json({ ok: true });
  });

  router.post('/cleanup/shared-ids/editions/add', (req, res) => {
    const { service, pass, lib } = sharedIdsOr503(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const books = uuids(b.books);
    const owners = uuids(b.owners);
    if (typeof b.link !== 'string' || b.link.length > 500 || !books || books.length < 2 || !owners)
      throw new ApiError(
        400,
        'bad_choice',
        'a link, the set of books and the chosen book are needed',
      );
    try {
      res.json(pass.choices.add({ link: b.link, books, owners }));
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.sharedIdsChanged(lib);
  });

  router.post('/cleanup/shared-ids/editions/write', (req, res) => {
    const { service, pass, lib } = sharedIdsOr503(req);
    try {
      pass.choices.startWrite();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.sharedIdsChanged(lib);
    res.json(service.sharedIdsStatus(lib));
  });

  router.put('/cleanup/shared-ids/spot/:uuid/:key', (req, res) => {
    const { service, pass, lib } = sharedIdsOr503(req);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      pass.setVerdict(String(req.params.uuid), String(req.params.key), v);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.sharedIdsChanged(lib);
    res.json({ counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  // ---- Books follow RanobeDB's series (rdb-series/pass.ts) ----

  const rdbSeriesOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.rdbSeriesOf(lib);
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  router.get('/cleanup/rdb-series', (req, res) => {
    const { service, lib } = rdbSeriesOr503(req);
    res.json(service.rdbSeriesStatus(lib));
  });

  router.put('/cleanup/rdb-series/mode', (req, res) => {
    const { service, pass, lib } = rdbSeriesOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.rdbSeriesChanged(lib);
    res.json(service.rdbSeriesStatus(lib));
  });

  router.post('/cleanup/rdb-series/again', (req, res) => {
    const { service, pass, lib } = rdbSeriesOr503(req);
    try {
      pass.again();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.rdbSeriesChanged(lib);
    res.json(service.rdbSeriesStatus(lib));
  });

  list('/cleanup/rdb-series/list', (req, res) => {
    const { service, pass, lib } = rdbSeriesOr503(req);
    const from = dailyRows(req) ? service.lp(lib).rdbSeriesNew : pass;
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const outcome =
      q.outcome === 'join' ||
      q.outcome === 'move' ||
      q.outcome === 'onename' ||
      q.outcome === 'edition' ||
      q.outcome === 'leave'
        ? q.outcome
        : 'review';
    if (!from) {
      sendList(req, res, { total: 0, items: [] });
      return;
    }
    sendList(req, res, from.listBooks(outcome, offset, limit));
  });

  router.get('/cleanup/rdb-series/spot', (req, res) => {
    const { pass } = rdbSeriesOr503(req);
    res.json({ items: pass.listSpot(), counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  router.put('/cleanup/rdb-series/spot/:uuid', (req, res) => {
    const { service, pass, lib } = rdbSeriesOr503(req);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      pass.setVerdict(String(req.params.uuid), v);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.rdbSeriesChanged(lib);
    res.json({ counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  // ---- Store links in a series (series-links/pass.ts) ----

  const seriesLinksOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.seriesLinksOf(lib);
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  router.get('/cleanup/series-links', (req, res) => {
    const { service, lib } = seriesLinksOr503(req);
    res.json(service.seriesLinksStatus(lib));
  });

  router.put('/cleanup/series-links/mode', (req, res) => {
    const { service, pass, lib } = seriesLinksOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.seriesLinksChanged(lib);
    res.json(service.seriesLinksStatus(lib));
  });

  router.post('/cleanup/series-links/again', (req, res) => {
    const { service, pass, lib } = seriesLinksOr503(req);
    try {
      pass.again();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.seriesLinksChanged(lib);
    res.json(service.seriesLinksStatus(lib));
  });

  list('/cleanup/series-links/list', (req, res) => {
    const { service, pass, lib } = seriesLinksOr503(req);
    const from = dailyRows(req) ? service.lp(lib).seriesLinksNew : pass;
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const part = q.part === 'isbn' || q.part === 'amazon' ? q.part : null;
    if (!from) {
      sendList(req, res, { total: 0, items: [] });
      return;
    }
    sendList(req, res, from.listLinks(part, q.found !== '0', offset, limit));
  });

  router.get('/cleanup/series-links/spot', (req, res) => {
    const { pass } = seriesLinksOr503(req);
    res.json({ items: pass.listSpot(), counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  router.put('/cleanup/series-links/spot/:uuid/:part', (req, res) => {
    const { service, pass, lib } = seriesLinksOr503(req);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      pass.setVerdict(String(req.params.uuid), String(req.params.part), v);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.seriesLinksChanged(lib);
    res.json({ counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  // ---- Ids of another volume (wrong-volume/pass.ts) ----

  const wrongVolumeOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.wrongVolumeOf(lib);
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  router.get('/cleanup/wrong-volume', (req, res) => {
    const { service, lib } = wrongVolumeOr503(req);
    res.json(service.wrongVolumeStatus(lib));
  });

  router.put('/cleanup/wrong-volume/mode', (req, res) => {
    const { service, pass, lib } = wrongVolumeOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.wrongVolumeChanged(lib);
    res.json(service.wrongVolumeStatus(lib));
  });

  router.post('/cleanup/wrong-volume/again', (req, res) => {
    const { service, pass, lib } = wrongVolumeOr503(req);
    try {
      pass.again();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.wrongVolumeChanged(lib);
    res.json(service.wrongVolumeStatus(lib));
  });

  list('/cleanup/wrong-volume/list', (req, res) => {
    const { service, pass, lib } = wrongVolumeOr503(req);
    const from = dailyRows(req) ? service.lp(lib).wrongVolumeNew : pass;
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    if (!from) {
      sendList(req, res, { total: 0, items: [] });
      return;
    }
    sendList(req, res, from.list(q.wrong !== '0', offset, limit));
  });

  router.get('/cleanup/wrong-volume/spot', (req, res) => {
    const { pass } = wrongVolumeOr503(req);
    res.json({ items: pass.listSpot(), counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  router.put('/cleanup/wrong-volume/spot/:uuid/:key', (req, res) => {
    const { service, pass, lib } = wrongVolumeOr503(req);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      pass.setVerdict(String(req.params.uuid), String(req.params.key), v);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.wrongVolumeChanged(lib);
    res.json({ counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  // ---- More direct links: the pass over stage 4's stored store records ----

  const linksOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.lp(lib).links;
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };
  const linkSite = (v: unknown) =>
    v === 'amazon' || v === 'ranobedb' || v === 'bookwalker' ? v : null;

  router.get('/cleanup/links', (req, res) => {
    const { service } = linksOr503(req);
    res.json(service.linksStatus(libOf(service, req)));
  });

  router.put('/cleanup/links/mode', (req, res) => {
    const { service, pass } = linksOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.linksChanged(libOf(service, req));
    res.json(service.linksStatus(libOf(service, req)));
  });

  router.post('/cleanup/links/again', (req, res) => {
    const { service, pass } = linksOr503(req);
    try {
      pass.again();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.linksChanged(libOf(service, req));
    res.json(service.linksStatus(libOf(service, req)));
  });

  list('/cleanup/links/list', (req, res) => {
    const { service, pass } = linksOr503(req);
    const lib = libOf(service, req);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const state =
      q.state === 'clash' || q.state === 'differs' || q.state === 'saved' ? q.state : 'ok';
    const how = q.how === 'record' || q.how === 'series' ? q.how : null;
    if (!lib) {
      res.json({ total: 0, items: [] });
      return;
    }
    res.json(
      pass.listLinks(
        lib,
        pass.state().progress.run,
        { state, site: linkSite(q.site), how },
        offset,
        limit,
      ),
    );
  });

  router.get('/cleanup/links/spot', (req, res) => {
    const { service, pass } = linksOr503(req);
    const lib = libOf(service, req);
    res.json({
      items: lib ? pass.listSpot(lib, pass.state().progress.run) : [],
      counts: pass.spotCounts(),
      passed: pass.spotPassed(),
    });
  });

  router.put('/cleanup/links/spot/:uuid/:site', (req, res) => {
    const { service, pass } = linksOr503(req);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    const site = linkSite(req.params.site);
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    if (!site) throw new ApiError(400, 'bad_site', 'site must be amazon, ranobedb or bookwalker');
    try {
      pass.setVerdict(String(req.params.uuid), site, v);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.linksChanged(libOf(service, req));
    res.json({ counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  // ---- Bookmeter links: the listing readers log (bookmeter-listings.md) ----

  const listingsOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.lp(lib).listings;
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };
  const LISTING_STATES = [
    'change',
    'keep',
    'adaptation',
    'unseen',
    'unsearched',
    'ai',
    'nofacts',
    'yours',
  ] as const;

  router.get('/cleanup/bookmeter-links', (req, res) => {
    const { service } = listingsOr503(req);
    res.json(service.listingsStatus(libOf(service, req)));
  });

  router.put('/cleanup/bookmeter-links/mode', (req, res) => {
    const { service, pass } = listingsOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.listingsChanged(libOf(service, req));
    res.json(service.listingsStatus(libOf(service, req)));
  });

  router.post('/cleanup/bookmeter-links/again', (req, res) => {
    const { service, pass } = listingsOr503(req);
    try {
      pass.again();
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.listingsChanged(libOf(service, req));
    res.json(service.listingsStatus(libOf(service, req)));
  });

  list('/cleanup/bookmeter-links/list', (req, res) => {
    const { service, pass } = listingsOr503(req);
    const lib = libOf(service, req);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const state = (LISTING_STATES as readonly string[]).includes(q.state ?? '')
      ? (q.state as (typeof LISTING_STATES)[number])
      : 'change';
    const from = dailyRows(req) ? service.lp(lib).listingsNew : pass;
    if (!lib || !from) {
      sendList(req, res, { total: 0, items: [] });
      return;
    }
    sendList(req, res, from.listBooks(lib, from.state().progress.run, state, offset, limit));
  });

  router.get('/cleanup/bookmeter-links/spot', (req, res) => {
    const { service, pass } = listingsOr503(req);
    const lib = libOf(service, req);
    res.json({
      items: lib ? pass.listSpot(lib, pass.state().progress.run) : [],
      counts: pass.spotCounts(),
      passed: pass.spotPassed(),
    });
  });

  router.put('/cleanup/bookmeter-links/spot/:uuid', (req, res) => {
    const { service, pass } = listingsOr503(req);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      pass.setVerdict(String(req.params.uuid), v);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.listingsChanged(libOf(service, req));
    res.json({ counts: pass.spotCounts(), passed: pass.spotPassed() });
  });

  // ---- Tier 4, Part 3: series under a short and a full name ----

  const seriesPairsOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.lp(lib).seriesPairs;
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  // What a card's "start over" (POST /cleanup/<card>/again) would lose, asked before it is sent.
  router.get('/cleanup/start-over/:card', (req, res) => {
    const service = serviceOr503(options);
    const card = Object.hasOwn(START_OVER_CARDS, req.params.card)
      ? START_OVER_CARDS[req.params.card]
      : null;
    if (!card) throw new ApiError(404, 'not_found', 'No such card');
    const lib = libOf(service, req);
    let library: string | null = lib ?? '';
    let run = 0;
    if (req.params.card === 'move') {
      const p = service.move.state().progress;
      library = p.libraryId ?? '';
      run = p.run;
    } else if (req.params.card === 'lang-move') {
      library = null;
      run = service.langMove.state().progress.run;
    } else if (req.params.card === 'series-pairs') {
      const p = service.lp(lib).seriesPairs?.state().progress;
      library = p?.libraryId ?? '';
      run = p?.run ?? 0;
    }
    res.json(startOverLoss(service.db, card, library, run));
  });

  // Replaced books (inherit/pass.ts): the card on the new arrivals.
  const inheritOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.inheritOf(lib);
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  list('/cleanup/inherit', (req, res) => {
    const { service, lib } = inheritOr503(req);
    const offset = Math.max(0, Number((req.query as { offset?: string }).offset ?? 0) || 0);
    res.json(service.inheritStatus(lib, offset));
  });

  router.put('/cleanup/inherit/mode', (req, res) => {
    const { service, pass, lib } = inheritOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    pass.setMode(mode);
    service.inheritChanged(lib);
    res.json(service.inheritStatus(lib));
  });

  // Converted books' placeholders put back (placeholders/pass.ts): its card.
  const placeholdersOr503 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.placeholdersOf(lib);
    if (!pass)
      throw new ApiError(
        503,
        'no_calibre',
        service.noPassesFor(lib) ?? 'No Calibre library is set up',
      );
    return { service, pass, lib };
  };

  // The card also holds "Converted EPUBs follow Calibre" (epub-follow/follow.ts), its own mode.
  const placeholdersView = (
    service: ReturnType<typeof serviceOr503>,
    pass: { view: (offset?: number) => unknown },
    lib: string | null,
    offset = 0,
    epubOffset = 0,
  ) => ({
    ...(pass.view(offset) as object),
    epub: service.epubFollowOf(lib)?.view(epubOffset) ?? null,
  });

  list('/cleanup/placeholders', (req, res) => {
    const { service, pass, lib } = placeholdersOr503(req);
    const q = req.query as { offset?: string; epubOffset?: string };
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const epubOffset = Math.max(0, Number(q.epubOffset ?? 0) || 0);
    res.json(placeholdersView(service, pass, lib, offset, epubOffset));
  });

  router.put('/cleanup/placeholders/epub-mode', (req, res) => {
    const { service, pass, lib } = placeholdersOr503(req);
    const follow = service.epubFollowOf(lib);
    if (!follow) throw new ApiError(503, 'no_calibre', 'No Calibre library is set up');
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    follow.setMode(mode);
    service.epubFollowChanged(lib);
    res.json(placeholdersView(service, pass, lib));
  });

  router.put('/cleanup/placeholders/mode', (req, res) => {
    const { service, pass, lib } = placeholdersOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    pass.setMode(mode);
    service.placeholdersChanged(lib);
    res.json(placeholdersView(service, pass, lib));
  });

  router.get('/cleanup/series-pairs', (req, res) => {
    const { service } = seriesPairsOr503(req);
    res.json(service.seriesPairsStatus(libOf(service, req)));
  });

  router.put('/cleanup/series-pairs/mode', (req, res) => {
    const { service, pass } = seriesPairsOr503(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    pass.setMode(mode);
    service.seriesPairsChanged(libOf(service, req));
    res.json(service.seriesPairsStatus(libOf(service, req)));
  });

  router.post('/cleanup/series-pairs/again', (req, res) => {
    const { service, pass } = seriesPairsOr503(req);
    pass.again();
    service.seriesPairsChanged(libOf(service, req));
    res.json(service.seriesPairsStatus(libOf(service, req)));
  });

  list('/cleanup/series-pairs/pairs', (req, res) => {
    const { service, pass } = seriesPairsOr503(req);
    const lib = libOf(service, req);
    const q = req.query as Record<string, string | undefined>;
    const view =
      q.view === 'merge' || q.view === 'separate' || q.view === 'decided' ? q.view : 'review';
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    res.json(lib ? pass.list(lib, view, offset, limit) : { total: 0, pairs: [] });
  });

  router.post('/cleanup/series-pairs/pairs/:id', (req, res) => {
    const { service, pass } = seriesPairsOr503(req);
    const lib = libOf(service, req);
    if (!lib) throw new ApiError(409, 'not_now', 'No library is chosen for the cleanup');
    const choice = (req.body as { choice?: unknown } | undefined)?.choice;
    if (choice !== 'merge' && choice !== 'separate' && choice !== 'clear')
      throw new ApiError(400, 'bad_choice', 'choice must be merge, separate or clear');
    let pair;
    try {
      pair = pass.decidePair(lib, Number(req.params.id), choice);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.seriesPairsChanged(libOf(service, req));
    res.json(pair);
  });

  // ---- Manga part A: moving the manga and image-only books to the manga library ----

  router.get('/cleanup/move', (req, res) => {
    res.json(serviceOr503(options).moveStatus());
  });

  router.put('/cleanup/move/mode', (req, res) => {
    const service = serviceOr503(options);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      service.move.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.moveChanged();
    res.json(service.moveStatus());
  });

  router.post('/cleanup/move/again', (req, res) => {
    const service = serviceOr503(options);
    if (service.batches.open() && service.batches.open()!.stage === MOVE_STAGE)
      throw new ApiError(409, 'not_now', 'A move batch is being applied; try again after it');
    service.move.again();
    service.moveChanged();
    res.json(service.moveStatus());
  });

  router.post('/cleanup/move/resume', (req, res) => {
    const service = serviceOr503(options);
    service.move.resume();
    service.moveChanged();
    res.json(service.moveStatus());
  });

  list('/cleanup/move/held', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    const p = service.move.state().progress;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const reason = [
      'real_text',
      'no_epub',
      'no_count',
      'incomplete',
      'too_long',
      'not_in_reader',
    ].includes(q.reason ?? '')
      ? (q.reason as Parameters<typeof service.move.heldList>[4])
      : undefined;
    res.json(
      p.libraryId
        ? service.move.heldList(p.libraryId, p.run, offset, limit, reason)
        : { total: 0, books: [] },
    );
  });

  router.post('/cleanup/move/held/:id', (req, res) => {
    const service = serviceOr503(options);
    const choice = (req.body as { choice?: unknown } | undefined)?.choice;
    if (choice !== 'move' && choice !== 'keep')
      throw new ApiError(400, 'bad_choice', 'choice must be move or keep');
    try {
      service.move.choose(Number(req.params.id), choice);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.moveChanged();
    res.json(service.moveStatus());
  });

  router.get('/cleanup/move/spot', (req, res) => {
    res.json({ books: serviceOr503(options).move.spotList() });
  });

  router.put('/cleanup/move/spot/:uuid', (req, res) => {
    const service = serviceOr503(options);
    const verdict = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (verdict !== 'right' && verdict !== 'wrong' && verdict !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      service.move.setVerdict(req.params.uuid, verdict);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    res.json(service.moveStatus());
  });

  // ---- Move books by language (move-by-language.md): its own card, beside the manga move ----

  router.get('/cleanup/lang-move', (req, res) => {
    res.json(serviceOr503(options).langMoveStatus());
  });

  router.put('/cleanup/lang-move/mode', (req, res) => {
    const service = serviceOr503(options);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      if (mode !== 'off' && service.langMove.targets().length !== 1)
        throw new Error(
          'Books are moved to the one cleanup library whose language is English: add exactly one (Settings tab)',
        );
      service.langMove.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.langMoveChanged();
    res.json(service.langMoveStatus());
  });

  router.post('/cleanup/lang-move/again', (req, res) => {
    const service = serviceOr503(options);
    if (service.batches.open() && service.batches.open()!.stage === MOVE_STAGE)
      throw new ApiError(409, 'not_now', 'A move batch is being applied; try again after it');
    service.langMove.again();
    service.langMoveChanged();
    res.json(service.langMoveStatus());
  });

  router.post('/cleanup/lang-move/resume', (req, res) => {
    const service = serviceOr503(options);
    service.langMove.resume();
    service.langMoveChanged();
    res.json(service.langMoveStatus());
  });

  const pageOf = (q: Record<string, string | undefined>) => ({
    offset: Math.max(0, Number(q.offset ?? 0) || 0),
    limit: Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20)),
  });

  list('/cleanup/lang-move/review', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    const { offset, limit } = pageOf(q);
    const reason = q.reason && /^[a-z_]{1,30}$/.test(q.reason) ? q.reason : undefined;
    res.json(
      service.langMove.reviewList(service.langMove.state().progress.run, offset, limit, reason),
    );
  });

  list('/cleanup/lang-move/other', (req, res) => {
    const service = serviceOr503(options);
    const { offset, limit } = pageOf(req.query as Record<string, string | undefined>);
    res.json(service.langMove.otherList(offset, limit));
  });

  router.post('/cleanup/lang-move/review/:id', (req, res) => {
    const service = serviceOr503(options);
    const choice = (req.body as { choice?: unknown } | undefined)?.choice;
    if (choice !== 'move' && choice !== 'keep')
      throw new ApiError(400, 'bad_choice', 'choice must be move or keep');
    try {
      service.langMove.choose(Number(req.params.id), choice);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.langMoveChanged();
    res.json(service.langMoveStatus());
  });

  router.get('/cleanup/lang-move/spot', (req, res) => {
    res.json({ books: serviceOr503(options).langMove.spotList() });
  });

  router.put('/cleanup/lang-move/spot/:uuid', (req, res) => {
    const service = serviceOr503(options);
    const verdict = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (verdict !== 'right' && verdict !== 'wrong' && verdict !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      service.langMove.setVerdict(req.params.uuid, verdict);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    res.json(service.langMoveStatus());
  });

  // ---- Calibre's trash, emptied at disk1's pace (disk1-paced-deletes.md) ----

  const trashOf = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    if (!lib) throw new ApiError(404, 'no_library', 'No such cleanup library');
    return { service, lib };
  };
  const trashStatus = async (service: CleanupService, lib: string) => {
    const s = service.trash.status(lib);
    const d = await service.diskPace.state();
    return { ...s, disk: diskView(d) };
  };

  router.get(
    '/cleanup/trash',
    asyncHandler(async (req, res) => {
      const { service, lib } = trashOf(req);
      res.json(await trashStatus(service, lib));
    }),
  );

  router.put(
    '/cleanup/trash/mode',
    asyncHandler(async (req, res) => {
      const { service, lib } = trashOf(req);
      const mode = (req.body as { mode?: unknown } | undefined)?.mode;
      if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
        throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
      try {
        const noRules = mode !== 'off' ? service.noPassesFor(lib, "Calibre's trash") : null;
        if (noRules) throw new Error(noRules);
        service.trash.setMode(lib, mode);
      } catch (err) {
        throw new ApiError(409, 'not_now', (err as Error).message);
      }
      res.json(await trashStatus(service, lib));
    }),
  );

  router.post(
    '/cleanup/trash/again',
    asyncHandler(async (req, res) => {
      const { service, lib } = trashOf(req);
      try {
        service.trash.listAgain(lib);
      } catch (err) {
        throw new ApiError(409, 'not_now', (err as Error).message);
      }
      res.json(await trashStatus(service, lib));
    }),
  );

  router.post(
    '/cleanup/trash/resume',
    asyncHandler(async (req, res) => {
      const { service, lib } = trashOf(req);
      service.trash.resume(lib);
      res.json(await trashStatus(service, lib));
    }),
  );

  router.put(
    '/cleanup/trash/folders/:folder',
    asyncHandler(async (req, res) => {
      const { service, lib } = trashOf(req);
      const yes = (req.body as { delete?: unknown } | undefined)?.delete;
      if (typeof yes !== 'boolean')
        throw new ApiError(400, 'bad_choice', 'delete must be true or false');
      try {
        service.trash.confirmFolder(lib, req.params.folder, yes);
      } catch (err) {
        throw new ApiError(409, 'not_now', (err as Error).message);
      }
      res.json(await trashStatus(service, lib));
    }),
  );

  // ---- The cleanup's quarantine, trimmed at disk1's pace (quarantine-trim.md) ----

  const quarantineStatus = async (service: CleanupService) => {
    const s = service.quarantine.status();
    const d = await service.diskPace.state();
    return { ...s, disk: diskView(d) };
  };

  router.get(
    '/cleanup/quarantine',
    asyncHandler(async (_req, res) => {
      res.json(await quarantineStatus(serviceOr503(options)));
    }),
  );

  router.put(
    '/cleanup/quarantine/mode',
    asyncHandler(async (req, res) => {
      const service = serviceOr503(options);
      const mode = (req.body as { mode?: unknown } | undefined)?.mode;
      if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
        throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
      service.quarantine.setMode(mode);
      res.json(await quarantineStatus(service));
    }),
  );

  router.post(
    '/cleanup/quarantine/again',
    asyncHandler(async (_req, res) => {
      const service = serviceOr503(options);
      try {
        service.quarantine.listAgain();
      } catch (err) {
        throw new ApiError(409, 'not_now', (err as Error).message);
      }
      res.json(await quarantineStatus(service));
    }),
  );

  router.post(
    '/cleanup/quarantine/resume',
    asyncHandler(async (_req, res) => {
      const service = serviceOr503(options);
      service.quarantine.resume();
      res.json(await quarantineStatus(service));
    }),
  );

  // ---- Books without an EPUB (non-epub-books.md) ----

  /** The library's pass (`?library=`, default the primary library). */
  const formatsOr404 = (req: Request) => {
    const service = serviceOr503(options);
    const lib = libOf(service, req);
    const pass = service.formatsOf(lib);
    const noRules = service.noPassesFor(lib);
    if (noRules && !pass) throw new ApiError(503, 'no_rules', noRules);
    if (!pass || !lib) throw new ApiError(404, 'no_library', 'No such cleanup library');
    return { service, pass, lib };
  };

  router.get('/cleanup/formats', (req, res) => {
    const { service, lib } = formatsOr404(req);
    res.json(service.formatsStatus(lib));
  });

  router.put('/cleanup/formats/mode', (req, res) => {
    const { service, pass, lib } = formatsOr404(req);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    try {
      pass.setMode(mode);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.formatsChanged(lib);
    res.json(service.formatsStatus(lib));
  });

  router.post('/cleanup/formats/again', (req, res) => {
    const { service, pass, lib } = formatsOr404(req);
    if (service.batches.open() && service.batches.open()!.stage === FORMATS_STAGE)
      throw new ApiError(
        409,
        'not_now',
        'A batch of the pass is being applied; try again after it',
      );
    pass.again();
    service.formatsChanged(lib);
    res.json(service.formatsStatus(lib));
  });

  router.post('/cleanup/formats/resume', (req, res) => {
    const { service, pass, lib } = formatsOr404(req);
    pass.resume();
    service.formatsChanged(lib);
    res.json(service.formatsStatus(lib));
  });

  list('/cleanup/formats/books', (req, res) => {
    const { pass, lib } = formatsOr404(req);
    const q = req.query as Record<string, string | undefined>;
    const which = (['listed', 'review', 'fold', 'convert', 'all'] as const).find(
      (w) => w === q.which,
    );
    if (!which)
      throw new ApiError(400, 'bad_list', 'which must be listed, review, fold, convert or all');
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    const reason = /^[a-z_]{1,30}$/.test(q.reason ?? '') ? q.reason : undefined;
    res.json(pass.list(lib, which, offset, limit, reason));
  });

  router.post('/cleanup/formats/review/:id', (req, res) => {
    const { service, pass, lib } = formatsOr404(req);
    const choice = (req.body as { choice?: unknown } | undefined)?.choice;
    if (choice !== 'fold' && choice !== 'convert' && choice !== 'leave')
      throw new ApiError(400, 'bad_choice', 'choice must be fold, convert or leave');
    try {
      pass.choose(Number(req.params.id), choice);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    service.formatsChanged(lib);
    res.json(service.formatsStatus(lib));
  });

  router.get('/cleanup/formats/spot', (req, res) => {
    res.json({ books: formatsOr404(req).pass.spotList() });
  });

  router.put('/cleanup/formats/spot/:uuid', (req, res) => {
    const { service, pass, lib } = formatsOr404(req);
    const verdict = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (verdict !== 'right' && verdict !== 'wrong' && verdict !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    try {
      pass.setVerdict(req.params.uuid, verdict);
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    res.json(service.formatsStatus(lib));
  });

  // The checked EPUB of a book (spot check, review), to open in a reader before marking it.
  router.get('/cleanup/formats/epub/:uuid', (req, res) => {
    const { pass } = formatsOr404(req);
    try {
      const f = pass.epubFileOf(req.params.uuid);
      const name = `${safeFileName(f.title) || 'book'}.epub`;
      res.setHeader('Content-Type', 'application/epub+zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="book.epub"; filename*=UTF-8''${encodeURIComponent(name)}`,
      );
      const stream = createReadStream(f.file);
      stream.on('error', (err) => res.destroy(err));
      stream.pipe(res);
    } catch (err) {
      rethrow(err);
    }
  });

  // ---- WP20g: the Calibre library's new arrivals ----

  router.get('/cleanup/arrivals', (req, res) => {
    const service = serviceOr503(options);
    res.json(arrivalsStatus(service.arrivals, service.db, libOf(service, req)));
  });

  // What one run did, step by step (reading only; asked once per run, not on the page's poll).
  router.get('/cleanup/arrivals/runs/:id/detail', (req, res) => {
    const service = serviceOr503(options);
    const d = runDetail(service.db, Number(req.params.id));
    if (!d) return void res.status(404).json({ error: 'No such run' });
    res.json(d);
  });

  router.put('/cleanup/arrivals/mode', (req, res) => {
    const service = serviceOr503(options);
    const mode = (req.body as { mode?: unknown } | undefined)?.mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on')
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    const noRules = mode !== 'off' ? service.noArrivalsFor(libOf(service, req)) : null;
    if (noRules) throw new ApiError(409, 'not_now', noRules);
    service.arrivals.setMode(mode, libOf(service, req));
    void service.tick();
    res.json(arrivalsStatus(service.arrivals, service.db, libOf(service, req)));
  });

  router.post('/cleanup/arrivals/run-now', (req, res) => {
    const service = serviceOr503(options);
    try {
      service.arrivals.requestRun(libOf(service, req));
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
    void service.tick();
    res.json(arrivalsStatus(service.arrivals, service.db, libOf(service, req)));
  });

  router.post('/cleanup/arrivals/stop', (req, res) => {
    const service = serviceOr503(options);
    // Only the run of the library the page names: another library's run goes on.
    const lib = libOf(service, req);
    service.arrivals.stopRun(lib);
    res.json(arrivalsStatus(service.arrivals, service.db, lib));
  });

  router.post('/cleanup/arrivals/resume', (req, res) => {
    const service = serviceOr503(options);
    service.arrivals.resume(libOf(service, req));
    void service.tick();
    res.json(arrivalsStatus(service.arrivals, service.db, libOf(service, req)));
  });

  list('/cleanup/arrivals/lists/:list', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    // run=<run id>: only that run's own rows (the file lists and "reviews").
    const run = q.run === undefined || q.run === '' ? null : Number(q.run);
    if (run !== null && (!Number.isSafeInteger(run) || run <= 0))
      throw new ApiError(400, 'bad_run', 'run must be a run id');
    try {
      const library = libOf(service, req);
      const listed = arrivalsList(
        service.db,
        req.params.list,
        Number(q.offset ?? 0) || 0,
        Number(q.limit ?? 50) || 50,
        library,
        run,
        // "copies": only the rows kept out for this reason.
        q.reason || null,
      );
      // The reader's book of each row that names a Calibre book ("Open in the library").
      const rows = withReaderBookIds(listed.items as object[], library, (lib, ids) =>
        service.readerBookIds(lib, ids),
      );
      const page = {
        ...listed,
        // These rows record only that a book was added, not which: its title and authors.
        items:
          req.params.list === 'hand'
            ? service.withBookNames(library, rows)
            : req.params.list === 'runs'
              ? (rows as { id: number; report?: unknown }[]).map((r) =>
                  service.withAudience(r.id, r),
                )
              : rows,
      };
      // Manga part B: a matched book's library by name (the other library's copies).
      const names = new Map<string, string>();
      const nameOf = (id: string) => {
        if (!names.has(id)) names.set(id, service.libraryName(id));
        return names.get(id)!;
      };
      res.json({
        ...page,
        items: page.items.map((it) => {
          const lib = (it as { calibre_library_id?: unknown }).calibre_library_id;
          return typeof lib === 'string' && lib
            ? { ...(it as object), calibre_library_name: nameOf(lib) }
            : it;
        }),
      });
    } catch (err) {
      throw new ApiError(404, 'no_list', (err as Error).message);
    }
  });

  router.get('/cleanup/arrivals/not-imported.csv', (req, res) => {
    const service = serviceOr503(options);
    const library =
      typeof req.query.library === 'string' && req.query.library ? req.query.library : null;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="not-imported.csv"');
    res.send('\ufeff' + notImportedCsv(service.db, library));
  });

  // One answer for a whole group of "which copy?" questions.
  router.post('/cleanup/arrivals/answer', (req, res) => {
    const service = serviceOr503(options);
    const body = (req.body ?? {}) as { group?: unknown; decision?: unknown };
    if (typeof body.group !== 'string' || typeof body.decision !== 'string')
      throw new ApiError(400, 'bad_decision', 'group and decision are required');
    const target = libOf(service, req);
    if (!target) throw new ApiError(400, 'bad_library', 'no library');
    try {
      res.json(service.arrivals.answerGroup(target, body.group, body.decision));
    } catch (err) {
      throw new ApiError(400, 'bad_decision', (err as Error).message);
    }
  });

  router.post('/cleanup/arrivals/reviews/:id', (req, res) => {
    const service = serviceOr503(options);
    const decision = (req.body as { decision?: unknown } | undefined)?.decision;
    if (typeof decision !== 'string')
      throw new ApiError(400, 'bad_decision', 'decision is required');
    try {
      service.arrivals.decide(Number(req.params.id), decision);
    } catch (err) {
      throw new ApiError(400, 'bad_decision', (err as Error).message);
    }
    res.json({ ok: true });
  });

  router.post('/cleanup/arrivals/batches/:id/undo', (req, res) => {
    const service = serviceOr503(options);
    try {
      const id = service.arrivals.addBatches.planUndo(Number(req.params.id));
      void service.tick();
      res.json({ undo: id });
    } catch (err) {
      rethrow(err);
    }
  });

  list('/cleanup/stage4/guesses', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    res.json(
      service.stage4Guesses(
        libOf(service, req),
        q.kind === 'other' ? 'other' : 'series',
        offset,
        limit,
      ),
    );
  });

  // English books part E: an English library's stage-4 spot check (stage4/en/write.ts).
  router.get('/cleanup/stage4/en/spot', (req, res) => {
    const service = serviceOr503(options);
    const r = service.en4Spot(libOf(service, req));
    if (!r) throw new ApiError(404, 'not_english', 'This library has no English stage 4');
    res.json(r);
  });

  router.put('/cleanup/stage4/en/spot/:uuid/:kind', (req, res) => {
    const service = serviceOr503(options);
    const v = (req.body as { verdict?: unknown } | undefined)?.verdict;
    if (v !== 'right' && v !== 'wrong' && v !== null)
      throw new ApiError(400, 'bad_verdict', 'verdict must be right, wrong or null');
    const kind = String(req.params.kind);
    if (!['amazon', 'goodreads', 'isbn'].includes(kind))
      throw new ApiError(400, 'bad_kind', 'kind must be amazon, goodreads or isbn');
    try {
      res.json(service.en4SetVerdict(libOf(service, req), String(req.params.uuid), kind, v));
    } catch (err) {
      throw new ApiError(409, 'not_now', (err as Error).message);
    }
  });

  list('/cleanup/titles/shortened', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 20) || 20));
    res.json(service.titleFits(libOf(service, req), offset, limit));
  });

  list('/cleanup/stage4/readings', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    res.json(service.stage4Readings(q.state ?? null, offset));
  });

  router.post('/cleanup/stage4/sites/:site/resume', (req, res) => {
    const service = serviceOr503(options);
    service.fetchQueue.resume(req.params.site);
    res.json({ ok: true });
  });

  router.post('/cleanup/stage4/ai/ask-again', (req, res) => {
    const service = serviceOr503(options);
    res.json(service.askStage4AiAgain(libOf(service, req)));
  });

  // ---------------------------------------------------------------- stage 5 (WP20f)

  list('/cleanup/stage5/proposals', (req, res) => {
    const service = serviceOr503(options);
    const q = req.query as Record<string, string | undefined>;
    const offset = Math.max(0, Number(q.offset ?? 0) || 0);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50) || 50));
    const state = ['proposed', 'queued', 'applied', 'skipped', 'undone'].includes(q.state ?? '')
      ? (q.state as string)
      : 'proposed';
    const outside = q.outside === '1' ? true : q.outside === '0' ? false : null;
    res.json(service.stage5Proposals(libOf(service, req), { state, outside, offset, limit }));
  });

  router.post('/cleanup/stage5/ai/ask-again', (req, res) => {
    const service = serviceOr503(options);
    res.json(service.askStage5AiAgain(libOf(service, req)));
  });

  router.post('/cleanup/stage4/sites/:site/retry', (req, res) => {
    const service = serviceOr503(options);
    res.json({ retried: service.retryStage4Site(libOf(service, req), req.params.site) });
  });

  // The batches of the library the page names (every library's when it names none), newest
  // first, a page at a time: ?offset= and ?limit= (100, at most 200), with the total so every
  // batch can be reached and undone.
  list('/cleanup/batches', (req, res) => {
    const service = serviceOr503(options);
    const named = (req.query as Record<string, unknown>).library;
    const libraryId = typeof named === 'string' && named ? libOf(service, req) : null;
    const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
    const limit = Math.min(200, Math.max(1, Math.floor(Number(req.query.limit) || 100)));
    res.json({
      total: service.batches.count(libraryId),
      offset,
      batches: service.batches.list(limit, { libraryId, offset }).map((b) => ({
        ...b,
        counts: service.batches.itemCounts(b.id),
        look: service.tagLooks.ofBatch(b),
      })),
    });
  });

  list('/cleanup/batches/:id', (req, res) => {
    const service = serviceOr503(options);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const batch = batchView(service, req.params.id);
    const items = service.batches.items(req.params.id, offset, 200).map(proposalView);
    // With a search (?q=): how many of its entries it found.
    const foundItems = service.batches.itemsFound(req.params.id) ?? undefined;
    // Each entry with its book's title and authors: many steps record only the Calibre number.
    res.json({
      batch,
      items: service.withBookNames(batch.libraryId, items),
      found: foundItems,
    });
  });

  router.post('/cleanup/batches/:id/undo', (req, res) => {
    const service = serviceOr503(options);
    try {
      const batch = service.batches.undo(req.params.id);
      void service.tick();
      res.json({ batch: batchView(service, batch.id) });
    } catch (err) {
      rethrow(err);
    }
  });

  // Looking for the user's tags in the books already there (stage5/tag-looks.ts).
  const looks = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof EditError) throw new ApiError(err.status, err.code, err.message);
      throw err;
    }
  };
  const words = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 1000) : [];
  router.get(
    '/cleanup/tag-looks',
    asyncHandler(async (_req, res) => {
      res.json(await serviceOr503(options).tagLooks.status());
    }),
  );
  router.post(
    '/cleanup/tag-looks/price',
    asyncHandler(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const { tagLooks } = serviceOr503(options);
      res.json(await looks(() => tagLooks.estimate(words(b.tags), words(b.libraries))));
    }),
  );
  router.post(
    '/cleanup/tag-looks',
    asyncHandler(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const { tagLooks } = serviceOr503(options);
      await looks(() =>
        tagLooks.start({
          tags: words(b.tags),
          libraries: words(b.libraries),
          scope: b.scope as LookScope,
          price: Number(b.price) || 0,
        }),
      );
      res.json(await tagLooks.status());
    }),
  );
  router.post(
    '/cleanup/tag-looks/stop',
    asyncHandler(async (_req, res) => {
      const { tagLooks } = serviceOr503(options);
      tagLooks.stop();
      res.json(await tagLooks.status());
    }),
  );

  // Optional spot check: 30 random applied changes of a stage.
  router.get('/cleanup/spot-check', (req, res) => {
    const service = serviceOr503(options);
    const stage = parseStage(String(req.query.stage ?? '1'));
    const lib = libOf(service, req) ?? '';
    const rows = service.db
      .prepare(
        stage === 2
          ? `SELECT c.id, c.calibre_id, c.calibre_uuid, c.state, c.batch_id, c.field, c.source,
                    c.old_json, c.new_json, c.evidence_json, f.last_modified_after
             FROM proposed_changes c LEFT JOIN field_undo f ON f.change_id = c.id AND f.batch_id = c.batch_id
             WHERE c.stage = 2 AND c.library_id = ? AND c.state = 'applied' ORDER BY RANDOM() LIMIT 30`
          : `SELECT c.id, c.calibre_id, c.calibre_uuid, c.state, c.batch_id, c.evidence_json,
                u.handoff_json, u.quarantine_dir
         FROM proposed_changes c LEFT JOIN undo_records u ON u.change_id = c.id
         WHERE c.stage = ? AND c.library_id = ? AND c.state = 'applied' ORDER BY RANDOM() LIMIT 30`,
      )
      .all(...(stage === 2 ? [lib] : [stage, lib])) as Record<string, unknown>[];
    res.json({ items: rows.map(proposalView) });
  });

  router.use('/cleanup', (req, res) => sendError(res, 404, 'not_found', 'No such route'));
  return router;
}

/** A book title as a file name: no path or control characters, at most 120 characters. */
function safeFileName(title: string): string {
  return [...title]
    .map((c) => (/[\\/:*?"<>|]/.test(c) || c.charCodeAt(0) < 0x20 ? '_' : c))
    .join('')
    .slice(0, 120)
    .trim();
}

/** disk1's state for the cards (the pool's last write, the parity check). */
export function diskView(d: DiskState) {
  return {
    pool: d.pool?.pool ?? null,
    lastSyncSeconds: d.pool?.lastCommitted?.syncSeconds ?? null,
    syncingSeconds: d.pool?.syncing?.seconds ?? null,
    behindSeconds: d.pool?.behindSeconds ?? null,
    parity: d.parity,
    error: d.error,
  };
}
