/**
 * /api/v1/audience (whom a book is for, 2026-12-28), behind requireUser.
 *
 *   GET /audience/:bookId  its audience and its series' volumes; `audience` null: it has none
 *   PUT /audience/:bookId  { value: 1 male | 2 female | 3 both | 4 not known | null automatic,
 *                            series: boolean } → the same, with how many books changed
 */
import express, { Router } from 'express';
import { ApiError } from '../api/errors';
import { isAudienceValue, type Audience } from './service';

export function createAudienceRouter(audience: Audience | null): Router {
  const router = express.Router();
  const need = (): Audience => {
    if (!audience) throw new ApiError(503, 'audience_off', 'Audiences are off on this server');
    return audience;
  };

  router.get('/audience/:bookId', (req, res) => {
    res.json({ audience: need().of(req.params.bookId) });
  });

  router.put('/audience/:bookId', (req, res) => {
    const service = need();
    const { value, series } = (req.body ?? {}) as { value?: unknown; series?: unknown };
    if (value !== null && !isAudienceValue(value))
      throw new ApiError(400, 'invalid_audience', 'value must be 1, 2, 3, 4 or null');
    if (typeof series !== 'boolean')
      throw new ApiError(400, 'invalid_audience', 'series must be true or false');
    const saved = service.set(req.params.bookId, value, series);
    if (saved === 0) throw new ApiError(404, 'not_found', 'This book has no audience');
    res.json({ audience: service.of(req.params.bookId), saved });
  });

  return router;
}
