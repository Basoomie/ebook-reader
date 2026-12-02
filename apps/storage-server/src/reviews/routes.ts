/**
 * /api/v1/reviews (book reviews on the book page, 2026-12-02), behind requireUser.
 *
 *   GET  /reviews/book/:bookId[?fresh=1]  the book's kept reviews per source; with fresh=1
 *                                         missing or old ones are read (answered later:
 *                                         `refreshing`, and `reading` per source)
 *   POST /reviews/book/:bookId/read       "Read again": every source now, today's setting
 *   GET  /reviews/progress                the read-ahead's progress and the settings
 *   PUT  /reviews/settings                ReviewSettings fields
 */
import express, { Router } from 'express';
import { ApiError } from '../api/errors';
import type { BookReviews } from './service';
import { ReviewSettingsError } from './settings';

export function createReviewsRouter(reviews: BookReviews | null): Router {
  const router = express.Router();

  const need = (): BookReviews => {
    if (!reviews) throw new ApiError(503, 'reviews_off', 'Book reviews are off on this server');
    return reviews;
  };

  router.get('/reviews/book/:bookId', (req, res) => {
    const answer = need().forBook(req.params.bookId, req.query.fresh === '1');
    if (!answer) throw new ApiError(404, 'not_found', 'No such book');
    res.json(answer);
  });

  router.post('/reviews/book/:bookId/read', (req, res) => {
    const answer = need().readAgain(req.params.bookId);
    if (!answer) throw new ApiError(404, 'not_found', 'No such book');
    res.json(answer);
  });

  router.get('/reviews/progress', (_req, res) => {
    const service = need();
    res.json({ ...service.progress(), settings: service.settings() });
  });

  router.put('/reviews/settings', (req, res) => {
    const service = need();
    try {
      const settings = service.saveSettings(req.body ?? {});
      res.json({ settings });
    } catch (err) {
      if (err instanceof ReviewSettingsError)
        throw new ApiError(400, 'invalid_setting', err.message);
      throw err;
    }
  });

  return router;
}
