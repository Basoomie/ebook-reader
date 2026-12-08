/**
 * /api/v1/editions (a book's editions in other languages and its manga adaptations,
 * docs/design/ln-original-links.md), behind requireUser.
 *
 *   GET /editions/book/:bookId   { kind, books, manga, novels, missing } (EditionsAnswer)
 *
 * Without the service (tests, or off) the route answers no editions.
 */
import express, { Router } from 'express';
import { ApiError } from '../api/errors';
import type { EditionLinks } from './service';

export function createEditionsRouter(editions: EditionLinks | null): Router {
  const router = express.Router();
  router.get('/editions/book/:bookId', (req, res) => {
    const answer = editions?.editionsOf(req.params.bookId) ?? null;
    if (editions && !answer) throw new ApiError(404, 'not_found', 'No such book');
    res.json(answer ?? { kind: null, books: [], manga: [], novels: [], missing: [] });
  });
  return router;
}
