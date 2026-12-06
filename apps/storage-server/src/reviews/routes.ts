/**
 * /api/v1/reviews (book reviews on the book page, 2026-12-02), behind requireUser.
 *
 *   GET  /reviews/book/:bookId[?fresh=1]  the book's kept reviews per source; with fresh=1
 *                                         missing or old ones are read (answered later:
 *                                         `refreshing`, and `reading` per source)
 *   POST /reviews/book/:bookId/read       "Read again": every source now, today's setting
 *   GET  /reviews/book/:bookId/readers-say[?ask=1]   "What readers say": the card or its
 *                                         state; with ask=1 (the panel is open) a due card is
 *                                         written now
 *   POST /reviews/book/:bookId/readers-say           Regenerate
 *   GET  /reviews/book/:bookId/readers-say/translation?lang=   the card in another language
 *   POST /reviews/book/:bookId/readers-say/translation  { lang }: translate it now
 *   GET  /reviews/progress                the read-ahead's progress and the settings
 *   PUT  /reviews/settings                ReviewSettings fields
 */
import express, { Router } from 'express';
import { ApiError } from '../api/errors';
import { ReadersSayError, type ReadersSay } from './readers-say';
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

  const cards = (): ReadersSay => {
    const rs = need().readersSay;
    if (!rs) throw new ApiError(503, 'readers_say_off', 'Review summaries are off on this server');
    return rs;
  };
  const known = (bookId: string): void => {
    if (!need().mainDb.prepare('SELECT 1 FROM books WHERE id = ?').get(bookId))
      throw new ApiError(404, 'not_found', 'No such book');
  };
  const wrap = <T>(f: () => T): T => {
    try {
      return f();
    } catch (err) {
      if (err instanceof ReadersSayError) throw new ApiError(err.status, err.code, err.message);
      throw err;
    }
  };

  router.get('/reviews/book/:bookId/readers-say', (req, res) => {
    known(req.params.bookId);
    res.json(cards().view(req.params.bookId, req.query.ask === '1'));
  });

  router.post('/reviews/book/:bookId/readers-say', (req, res) => {
    known(req.params.bookId);
    res.json(wrap(() => cards().regenerate(req.params.bookId)));
  });

  router.get('/reviews/book/:bookId/readers-say/translation', (req, res) => {
    known(req.params.bookId);
    res.json(wrap(() => cards().translation(req.params.bookId, req.query.lang)));
  });

  router.post('/reviews/book/:bookId/readers-say/translation', (req, res) => {
    known(req.params.bookId);
    res.json(wrap(() => cards().translate(req.params.bookId, (req.body ?? {}).lang)));
  });

  router.get('/reviews/progress', (_req, res) => {
    const service = need();
    res.json({
      ...service.progress(),
      settings: service.settings(),
      models: service.readersSay ? service.knownModels() : [],
    });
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
