/**
 * Manga part E: the OCR job's routes.
 *   worker token: GET /worker/jobs/:id/ocr/epub (the book's EPUB), PUT /worker/jobs/:id/ocr/result
 *   (the result as JSON, sent as application/octet-stream, at most settings.resultMaxMb);
 *   user: GET /books/:id/ocr (the book's current text file and its latest job),
 *   POST /books/:id/ocr-job {kind} (queue the reading of one book).
 */
import type Database from 'better-sqlite3';
import express, { type Request, type Router } from 'express';
import { searchWords, type ListSearch } from '../cleanup/list-search';
import { requireWorker, getAuth } from '../api/auth';
import { ApiError, asyncHandler } from '../api/errors';
import { sendBookFile, type CatalogOptions } from '../api/catalog-routes';
import { getBookFileFor, getBookFor } from '../catalog/queries';
import { locateCalibreFile } from '../catalog/file-hashes';
import { storedZipSize, writeStoredZip } from '../cleanup/arrivals/zip-write';
import { cbzEntries, mokuroForDownload, OcrDownloadError, writeCbz } from './ocr-download';
import fs from 'fs';
import path from 'path';
import { pageTextFor } from './page-lines';
import { JobRequestError } from '../audio/subtitle-jobs';
import type { OcrJobService } from './ocr-jobs';
import type { OcrKind } from './ocr-store';
import { OcrSettingsError } from './ocr-settings';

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
  // PC program 1.10.2: the pictures of the book's pages as the reader's own page list has them,
  // in order, each once (their paths in the file). The PC's own listing reads only pictures a
  // page names; with this it also reads the ones the list knows another way (a page whose
  // picture is its background, a bare picture between documents). 404 when there is no list.
  router.get(
    '/worker/jobs/:id/ocr/list',
    asyncHandler(async (req, res) => {
      let job;
      try {
        job = service().held(jobId(req.params.id));
      } catch (err) {
        rethrow(err);
      }
      const none = () => new ApiError(404, 'not_found', 'No page list for this job');
      if (!catalog.pages || !job.bookId) throw none();
      const answer = await catalog.pages.list({ id: job.userId }, job.bookId);
      if (answer.status !== 'ready') throw none();
      const pictures: string[] = [];
      const seen = new Set<string>();
      for (const p of answer.list.pages) {
        if (p.kind !== 'picture' || seen.has(p.path)) continue;
        seen.add(p.path);
        pictures.push(p.path);
      }
      res.json({ version: answer.list.version, pictures });
    }),
  );
  // 12b: the pages of a book that is not in the library (a ZIP of the pictures, stored).
  router.get(
    '/worker/jobs/:id/ocr/pages',
    asyncHandler(async (req, res) => {
      let job;
      try {
        job = service().held(jobId(req.params.id));
      } catch (err) {
        rethrow(err);
      }
      const p = job.params as { mode?: string; pagesDir?: string } | null;
      if (p?.mode !== 'pages' || !p.pagesDir)
        throw new ApiError(404, 'not_found', 'This job reads a whole book');
      const files = await service().store.pageFiles(p.pagesDir);
      const entries = files.map((f) => ({ name: f.name, file: f.file, size: f.size }));
      res.set('Content-Type', 'application/zip');
      res.set('Content-Length', String(storedZipSize(entries)));
      await writeStoredZip(entries, res);
      res.end();
    }),
  );
  router.put(
    '/worker/jobs/:id/ocr/result',
    asyncHandler(async (req, res) => {
      const s = service();
      const id = jobId(req.params.id);
      const body = await readBody(req, s.settings.get().resultMaxMb * 1048576);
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

export function createOcrRouter(
  db: Database.Database,
  getOcr: () => OcrJobService | null,
  catalog: CatalogOptions,
  /** The cleanup's list search (cleanup/list-search.ts), for the card's two lists. */
  getSearch: () => ListSearch | null = () => null,
): Router {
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
  // ---- the pages and text for a mokuro reader (ocr-download.ts) ----
  router.get(
    '/books/:id/ocr/download/:what',
    asyncHandler(async (req, res) => {
      const { user } = getAuth(res);
      const what = req.params.what;
      if (what !== 'cbz' && what !== 'mokuro')
        throw new ApiError(404, 'not_found', 'Not a download');
      const book = getBookFor(db, { id: user.id }, req.params.id);
      if (!book) throw new ApiError(404, 'not_found', 'No such book');
      const ocr = getOcr();
      const cur = ocr?.store.current(req.params.id);
      if (!ocr || !cur) throw new ApiError(404, 'no_text', "This book's pages have not been read");
      const dir = path.join(ocr.store.root, cur.dir);
      if (what === 'mokuro') {
        const body = await mokuroForDownload(dir, book.title, book.id, book.series?.name ?? null);
        res.set('Content-Type', 'application/json');
        res.set('Content-Length', String(body.length));
        res.end(body);
        return;
      }
      const location = getBookFileFor(db, { id: user.id }, req.params.id);
      if (!location || location.kind !== 'calibre' || location.missing || !catalog.calibreDir) {
        throw new ApiError(404, 'file_missing', 'The book file is not in the library');
      }
      const found = await locateCalibreFile(catalog.calibreDir, location);
      if (!found)
        throw new ApiError(404, 'file_missing', 'The book file was not found in the library');
      let entries;
      try {
        entries = await cbzEntries(found.file, dir);
      } catch (err) {
        if (err instanceof OcrDownloadError)
          throw new ApiError(409, 'pages_changed', `${err.message}: read the pages again`);
        throw err;
      }
      res.set('Content-Type', 'application/vnd.comicbook+zip');
      res.set('Content-Length', String(storedZipSize(entries)));
      await writeCbz(entries, res);
      res.end();
    }),
  );

  // ---- the text over the pages, for the picture reader (page-lines.ts) ----
  // 200 {version, text: null | {id, kind, engine, createdAt, read, matched}, pages:[{n, w, h,
  // blocks:[{box, vertical, size, lines:[{t, q?}]}]}]}: `version` is the page list's, `n` its
  // page numbers (from 0); a page without bubbles is left out. `text` null: not read yet.
  router.get(
    '/books/:id/ocr/text',
    asyncHandler(async (req, res) => {
      const { user } = getAuth(res);
      bookOr404(user.id, req.params.id);
      if (!catalog.pages) throw new ApiError(503, 'pages_off', 'Book pages are unavailable');
      const answer = await catalog.pages.list(user, req.params.id);
      res.set('Cache-Control', 'private, no-store');
      if (answer.status !== 'ready') {
        throw new ApiError(404, 'no_pages', "This book's pages could not be listed");
      }
      const ocr = getOcr();
      const cur = ocr?.store.current(req.params.id);
      if (!ocr || !cur) {
        res.json({ version: answer.list.version, text: null, pages: [] });
        return;
      }
      const dir = path.join(ocr.store.root, cur.dir);
      const [doc, manifest] = await Promise.all(
        ['book.mokuro', 'manifest.json'].map(async (name) =>
          JSON.parse(await fs.promises.readFile(path.join(dir, name), 'utf8')),
        ),
      );
      const made = pageTextFor(doc, manifest, answer.list);
      res.json({
        version: answer.list.version,
        text: {
          id: cur.id,
          kind: cur.kind,
          engine: cur.engine,
          createdAt: cur.createdAt,
          read: made.read,
          matched: made.matched,
        },
        pages: made.pages,
      });
    }),
  );

  // ---- the whole-library run (the card on /cleanup) and the settings ----
  const on = () => {
    const ocr = getOcr();
    if (!ocr || !ocr.bulk) throw new ApiError(503, 'ocr_off', 'Reading the text of pages is off');
    return { ocr, bulk: ocr.bulk };
  };
  const libOf = (req: Request) => {
    const lib = String(req.query.library ?? '');
    if (!db.prepare('SELECT 1 FROM libraries WHERE id = ?').get(lib)) {
      throw new ApiError(404, 'no_library', 'No such library');
    }
    return lib;
  };
  router.get('/ocr/bulk', (req, res) => {
    const { bulk } = on();
    res.json(bulk.status(libOf(req)));
  });
  // One page of the card's lists; ?q= searches the whole list by title, author or series.
  router.get(
    '/ocr/bulk/list',
    asyncHandler(async (req, res) => {
      const { bulk } = on();
      const lib = libOf(req);
      const which = req.query.list === 'failed' ? 'failed' : 'next';
      const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
      const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit) || 20)));
      const words = searchWords(req.query.q);
      if (!words.length) {
        res.json(bulk.list(lib, which, { offset, limit }));
        return;
      }
      const search = getSearch();
      if (!search) throw new ApiError(503, 'no_search', 'The cleanup is not running');
      const only = await search.readerBooks(words);
      res.json({ ...bulk.list(lib, which, { offset, limit, only }), q: req.query.q });
    }),
  );
  router.put('/ocr/bulk/mode', express.json(), (req, res) => {
    const { user } = getAuth(res);
    const { bulk } = on();
    const lib = libOf(req);
    const mode = (req.body ?? {}).mode;
    if (mode !== 'off' && mode !== 'analyse' && mode !== 'on') {
      throw new ApiError(400, 'bad_mode', 'mode must be off, analyse or on');
    }
    bulk.setMode(lib, mode, user.id);
    res.json(bulk.status(lib));
  });
  router.put('/ocr/bulk/paused', express.json(), (req, res) => {
    const { bulk } = on();
    const lib = libOf(req);
    const paused = (req.body ?? {}).paused;
    if (typeof paused !== 'boolean')
      throw new ApiError(400, 'bad_paused', 'paused must be true or false');
    bulk.setPaused(lib, paused);
    res.json(bulk.status(lib));
  });
  router.get('/ocr/settings', (_req, res) => {
    res.json(on().ocr.settings.get());
  });
  router.put('/ocr/settings', express.json(), (req, res) => {
    try {
      res.json(on().ocr.settings.update(req.body));
    } catch (err) {
      if (err instanceof OcrSettingsError) throw new ApiError(400, 'bad_settings', err.message);
      throw err;
    }
  });
  return router;
}
