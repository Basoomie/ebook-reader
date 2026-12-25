/**
 * The Discord status (docs/design/discord-status.md).
 *
 *   POST /worker/discord/next    the PC worker: what to show now (held open until it changes)
 *   POST /worker/discord/check   the PC worker: how a Check went
 *   POST /now-reading            a reader: what is being read (kept in memory only)
 *   GET  /discord-status         settings and the PC worker's state
 *   PUT  /discord-status         change settings; refuses to switch on while something is missing
 *   POST /discord-status/check   tries the application ID with Discord; shows nothing there
 */
import type Database from 'better-sqlite3';
import express, { Router } from 'express';
import { getAuth, requireWorker } from '../api/auth';
import { ApiError, asyncHandler } from '../api/errors';
import type { DiscordStatus, ReadingReport } from './service';
import { DiscordSettingsError, mergeDiscordStatusSettings } from './settings';

const HELD_MAX_SECONDS = 60;

const amount = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, 1e9) : 0;

function reportFrom(b: Record<string, unknown>): ReadingReport {
  return {
    bookId: typeof b.bookId === 'string' && b.bookId ? b.bookId.slice(0, 200) : null,
    seconds: amount(b.seconds),
    chars: amount(b.chars),
    pages: typeof b.pages === 'number' ? Math.floor(amount(b.pages)) : null,
    wordRatio: amount(b.wordRatio) || null,
    paused: b.paused === true,
    // Anything but a clear "not hidden" hides the title.
    hidden: b.hidden !== false,
  };
}

/** Mounted before requireUser, with the PC worker's other routes. */
export function createDiscordWorkerRouter(db: Database.Database, status: DiscordStatus): Router {
  const router = express.Router();
  router.use('/worker/discord', requireWorker(db));
  router.post(
    '/worker/discord/next',
    asyncHandler(async (req, res) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      let closed = false;
      res.on('close', () => {
        if (!res.writableFinished) closed = true;
      });
      const answer = await status.next(
        typeof b.known === 'string' ? b.known : null,
        b.state,
        Math.min(HELD_MAX_SECONDS, amount(b.wait)),
        () => closed,
        b.covers === true,
      );
      if (!closed) res.json(answer);
    }),
  );
  router.post('/worker/discord/check', (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    status.checked(b.id, b.result);
    res.json({ ok: true });
  });
  return router;
}

export function createDiscordStatusRouter(status: DiscordStatus): Router {
  const router = express.Router();
  router.post('/now-reading', (req, res) => {
    const { user, token } = getAuth(res);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const visit = typeof b.visit === 'string' ? b.visit.slice(0, 100) : '';
    const on = status.report(
      `${token.id}:${visit}`,
      user.id,
      b.ended === true ? null : reportFrom(b),
    );
    res.json({ on, updateSeconds: status.settings().updateSeconds });
  });

  router.get('/discord-status', (_req, res) => {
    res.json(status.view());
  });

  router.put('/discord-status', (req, res) => {
    const before = status.settings();
    const body = (req.body ?? {}) as Record<string, unknown>;
    let next;
    try {
      next = mergeDiscordStatusSettings(before, body);
    } catch (err) {
      if (err instanceof DiscordSettingsError) throw new ApiError(400, 'bad_setting', err.message);
      throw err;
    }
    if (body.enabled === true) {
      const missing = status.missing(next);
      if (missing.length) throw new ApiError(409, 'not_set_up', missing.join(' '), { missing });
      next.ownerId = getAuth(res).user.id;
    }
    if (body.showCover === true) {
      const missing = status.missingForCovers();
      if (missing.length) throw new ApiError(409, 'not_set_up', missing.join(' '), { missing });
    }
    status.save(next);
    res.json(status.view());
  });

  router.post(
    '/discord-status/check',
    asyncHandler(async (_req, res) => {
      res.json(await status.runCheck());
    }),
  );
  return router;
}
