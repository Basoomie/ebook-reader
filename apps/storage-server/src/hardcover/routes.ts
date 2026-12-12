/**
 * /api/v1/hardcover (Hardcover shelf sync, 2026-12-08, design goodreads-hardcover.md part C),
 * behind requireUser. The token is never sent back (only its last four characters).
 *
 *   GET    /hardcover/status                 settings, the token's hint, the shelves, last checks
 *   PUT    /hardcover/settings               enabled, libraries, statuses, wish, quickMinutes,
 *                                            fullHours, askAbove
 *   PUT    /hardcover/token                  { token }: kept encrypted; a full check when on
 *   DELETE /hardcover/token
 *   POST   /hardcover/reviewed               the first changes were applied or skipped
 *   POST   /hardcover/check-now              a full check ahead of the routine
 *   GET    /hardcover/unmatched              entries no book matched (with near books), and
 *                                            those marked Not in my library
 *   GET    /hardcover/books?q=               English library books by title (the Link dialog)
 *   PUT    /hardcover/choices/:hcBookId      { bookId: id | null } Link / Not in my library
 *   DELETE /hardcover/choices/:hcBookId      Forget my choice
 */
import express, { Router } from 'express';
import { ApiError, asyncHandler } from '../api/errors';
import { HardcoverError, type HardcoverSync } from './service';
import { HardcoverSettingsError } from './settings';

export function createHardcoverRouter(service: HardcoverSync | null): Router {
  const router = express.Router();

  const need = (): HardcoverSync => {
    if (!service) throw new ApiError(503, 'hardcover_off', 'Hardcover sync is off on this server');
    return service;
  };

  const run = <T>(f: () => T): T => {
    try {
      return f();
    } catch (err) {
      if (err instanceof HardcoverSettingsError)
        throw new ApiError(400, 'invalid_setting', err.message);
      if (err instanceof HardcoverError) throw new ApiError(err.status, err.code, err.message);
      throw err;
    }
  };

  const hcId = (v: string): number => {
    if (!/^\d{1,12}$/.test(v)) throw new ApiError(400, 'invalid_id', 'Not a Hardcover book id');
    return Number(v);
  };

  router.get('/hardcover/status', (_req, res) => {
    res.json(need().status());
  });

  router.put('/hardcover/settings', (req, res) => {
    const s = need();
    res.json(run(() => s.saveSettings((req.body ?? {}) as Record<string, unknown>)));
  });

  router.put('/hardcover/token', (req, res) => {
    const s = need();
    res.json(run(() => s.setToken((req.body ?? {}).token)));
  });

  router.delete('/hardcover/token', (_req, res) => {
    res.json(need().removeToken());
  });

  // The token's read-only Check (Settings › Setup): one `me` query, nothing applied.
  router.post(
    '/hardcover/token/check',
    asyncHandler(async (_req, res) => {
      const s = need();
      try {
        res.json(await s.checkToken());
      } catch (err) {
        if (err instanceof HardcoverError) throw new ApiError(err.status, err.code, err.message);
        throw err;
      }
    }),
  );

  router.post('/hardcover/reviewed', (_req, res) => {
    res.json({ settings: need().markReviewed() });
  });

  router.post('/hardcover/check-now', (_req, res) => {
    const s = need();
    res.json(run(() => s.checkNow()));
  });

  router.get('/hardcover/unmatched', (_req, res) => {
    res.json(need().unmatched());
  });

  router.get('/hardcover/books', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : '';
    res.json({ books: need().searchBooks(q) });
  });

  router.put('/hardcover/choices/:hcBookId', (req, res) => {
    const s = need();
    const bookId = (req.body ?? {}).bookId;
    if (bookId !== null && typeof bookId !== 'string')
      throw new ApiError(400, 'invalid_book', 'bookId must be a book id or null');
    run(() => s.choose(hcId(req.params.hcBookId), bookId));
    res.json({ ok: true });
  });

  router.delete('/hardcover/choices/:hcBookId', (req, res) => {
    const s = need();
    run(() => s.choose(hcId(req.params.hcBookId), undefined));
    res.json({ ok: true });
  });

  return router;
}
