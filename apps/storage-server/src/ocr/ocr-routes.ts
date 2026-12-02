/**
 * Manga part E: the OCR job's routes.
 *   worker token: GET /worker/jobs/:id/ocr/epub (the book's EPUB), PUT /worker/jobs/:id/ocr/result
 *   (the result as JSON, sent as application/octet-stream, at most settings.resultMaxMb);
 *   user: GET /books/:id/ocr (the book's current text file and its latest job),
 *   POST /books/:id/ocr-job {kind} (queue the reading of one book).
 */
import type Database from 'better-sqlite3';
import express, { type Request, type Router } from 'express';
import { requireWorker, getAuth } from '../api/auth';
import { ApiError, asyncHandler } from '../api/errors';
import { sendBookFile, type CatalogOptions } from '../api/catalog-routes';
import { getBookFor } from '../catalog/queries';
import { JobRequestError } from '../audio/subtitle-jobs';
import type { OcrJobService } from './ocr-jobs';
import type { OcrKind } from './ocr-store';

function jobId(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new ApiError(404, 'not_found', 'No such job');
  return n;
}

function rethrow(err: unknown): never {
  if (err instanceof JobRequestError) throw new ApiError(err.status, err.code, err.message);
  throw err;
}

function readBody(req: Request, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const tooLarge = () =>
      new ApiError(
        413,
        'too_large',
        `The result is larger than ${Math.round(maxBytes / 1048576)} MB`,
      );
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      reject(tooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (c: Buffer) => {
      if (failed) return;
      size += c.length;
      if (size > maxBytes) {
        failed = true;
        reject(tooLarge());
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => !failed && resolve(Buffer.concat(chunks)));
    req.on('error', (e) => !failed && ((failed = true), reject(e)));
  });
}

export function createOcrWorkerRouter(
  db: Database.Database,
  getOcr: () => OcrJobService | null,
  catalog: CatalogOptions,
): Router {
  const router = express.Router();
  router.use('/worker/jobs/:id/ocr', requireWorker(db));
  const service = () => {
    const ocr = getOcr();
    if (!ocr) throw new ApiError(503, 'ocr_off', 'Reading the text of pages is off');
    return ocr;
  };
  router.get(
    '/worker/jobs/:id/ocr/epub',
    asyncHandler(async (req, res) => {
      let job;
      try {
        job = service().held(jobId(req.params.id));
      } catch (err) {
        rethrow(err);
      }
      await sendBookFile(db, catalog, { id: job.userId }, job.bookId!, res);
    }),
  );
  router.put(
    '/worker/jobs/:id/ocr/result',
    asyncHandler(async (req, res) => {
      const s = service();
      const id = jobId(req.params.id);
      const body = await readBody(req, s.settings.resultMaxMb * 1048576);
      try {
        const job = await s.result(id, body);
        res.json({ state: job.state, error: job.error });
      } catch (err) {
        rethrow(err);
      }
    }),
  );
  return router;
}

export function createOcrRouter(db: Database.Database, getOcr: () => OcrJobService | null): Router {
  const router = express.Router();
  const bookOr404 = (userId: string, bookId: string) => {
    if (!getBookFor(db, { id: userId }, bookId))
      throw new ApiError(404, 'not_found', 'No such book');
  };
  router.get('/books/:id/ocr', (req, res) => {
    const { user } = getAuth(res);
    bookOr404(user.id, req.params.id);
    const ocr = getOcr();
    if (!ocr) {
      res.json({ enabled: false, current: null, job: null });
      return;
    }
    res.json({
      enabled: true,
      pcCanRun: ocr.pcCanRun(),
      current: ocr.store.current(req.params.id),
      job: ocr.latest(user.id, req.params.id),
    });
  });
  router.post('/books/:id/ocr-job', express.json(), (req, res) => {
    const { user } = getAuth(res);
    const ocr = getOcr();
    if (!ocr) throw new ApiError(503, 'ocr_off', 'Reading the text of pages is off');
    const kind = String((req.body ?? {}).kind ?? '') as OcrKind;
    try {
      res.status(201).json({ job: ocr.enqueue(user.id, req.params.id, kind) });
    } catch (err) {
      rethrow(err);
    }
  });
  return router;
}
