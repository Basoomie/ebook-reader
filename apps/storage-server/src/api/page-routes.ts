/**
 * Picture reader, package 1: a book's pages (pages/page-service.ts).
 *
 * - GET /books/:id/pages (token): the book's page list. 200 {version, direction, pictureBook,
 *   facts, pages:[{n, kind:'picture', url, crc32, bytes, spread?} | {n, kind:'text', url, crc32,
 *   bytes, chars, pictures?, shows?:[{url, crc32, bytes}], spread?}], contents:[{label, page}]}.
 *   `pictureBook` is the rule's answer with your two numbers (pages/picture-rule.ts). `n` and
 *   `page` count from 0.
 * - GET /books/:id/pages/:version/:n: page n. A picture page: its picture. A text page: 200
 *   {kind:'text', blocks:[{kind:'text', level?, runs:[string | {rb, rt}]} | {kind:'picture', k}]},
 *   its words in order and where its pictures stand (never the book's markup). A signed URL (a
 *   plain <img> can't send the token) or the token; the signature unlocks only this book's pages
 *   of this list version. Immutable (the version is in the path). 409 `changed` when the book's
 *   pages are no longer that version: ask for the list again; pages whose crc32 and bytes are
 *   the same are the same pages.
 * - GET /books/:id/pages/:version/:n/:k: picture k (from 0) of text page n's `shows`.
 * - GET /pages/status (token): how far the library-wide pass is.
 */
import type Database from 'better-sqlite3';
import express, { RequestHandler, Router } from 'express';
import type { CatalogUser } from '../catalog/queries';
import { getOrCreateSecret, sign, THUMBNAIL_URL_SECRET, verify } from '../db/secrets';
import { isPictureBook } from '../pages/book-pages';
import type { PageProblem, PageService } from '../pages/page-service';
import { pictureRule } from '../pages/picture-rule';
import { getAuth, requireUser } from './auth';
import { ApiError, asyncHandler } from './errors';

export interface PageOptions {
  pages?: PageService | null;
}

function message(userId: string, bookId: string, version: string): string {
  return `pages:${userId}:${bookId}:${version}`;
}

/** The signed address of one page's picture. */
export function pageUrl(
  db: Database.Database,
  user: CatalogUser,
  bookId: string,
  version: string,
  n: number,
  shown?: number,
): string {
  const key = getOrCreateSecret(db, THUMBNAIL_URL_SECRET);
  const s = sign(key, message(user.id, bookId, version));
  const part = shown === undefined ? `${n}` : `${n}/${shown}`;
  return `/api/v1/books/${bookId}/pages/${version}/${part}?u=${encodeURIComponent(user.id)}&s=${s}`;
}

function sourceError(problem: PageProblem): ApiError {
  switch (problem) {
    case 'missing':
      return new ApiError(410, 'missing', 'This book is no longer in the Calibre library');
    case 'file_missing':
      return new ApiError(404, 'file_missing', 'The book file was not found in the library');
    case 'off':
      return new ApiError(503, 'indexer_off', 'Book files are unavailable');
    default:
      return new ApiError(404, 'not_found', 'No such book');
  }
}

function service(options: PageOptions): PageService {
  if (!options.pages) throw new ApiError(503, 'pages_off', 'Book pages are unavailable');
  return options.pages;
}

/** The list and the pass's status (mounted behind requireUser). */
export function createPageRouter(db: Database.Database, options: PageOptions): Router {
  const router = express.Router();
  router.get(
    '/books/:id/pages',
    asyncHandler(async (req, res) => {
      const { user } = getAuth(res);
      const bookId = req.params.id;
      const answer = await service(options).list(user, bookId);
      res.set('Cache-Control', 'private, no-store');
      if (answer.status === 'problem') throw sourceError(answer.problem);
      if (answer.status === 'failed') {
        throw new ApiError(422, 'unreadable', `The book could not be read: ${answer.message}`);
      }
      const { list } = answer;
      res.json({
        version: list.version,
        direction: list.direction,
        pictureBook: isPictureBook(list.facts, pictureRule(db, user.id)),
        facts: list.facts,
        pages: list.pages.map((p, n) =>
          p.kind === 'picture'
            ? {
                n,
                kind: p.kind,
                url: pageUrl(db, user, bookId, list.version, n),
                crc32: p.crc32,
                bytes: p.bytes,
                ...(p.spread ? { spread: p.spread } : {}),
              }
            : {
                n,
                kind: p.kind,
                url: pageUrl(db, user, bookId, list.version, n),
                crc32: p.crc32,
                bytes: p.bytes,
                chars: p.chars,
                ...(p.pictures ? { pictures: p.pictures } : {}),
                ...(p.shows
                  ? {
                      shows: p.shows.map((x, k) => ({
                        url: pageUrl(db, user, bookId, list.version, n, k),
                        crc32: x.crc32,
                        bytes: x.bytes,
                      })),
                    }
                  : {}),
                ...(p.spread ? { spread: p.spread } : {}),
              },
        ),
        contents: list.contents,
      });
    }),
  );
  router.get(
    '/pages/status',
    asyncHandler(async (_req, res) => {
      res.set('Cache-Control', 'private, no-store');
      res.json(await service(options).status());
    }),
  );
  return router;
}

/** Signed URL or token, like the cover thumbnail. */
function pageAuth(db: Database.Database): RequestHandler {
  const bearer = requireUser(db);
  return (req, res, next) => {
    const u = typeof req.query.u === 'string' ? req.query.u : '';
    const s = typeof req.query.s === 'string' ? req.query.s : '';
    if (u && s) {
      const key = getOrCreateSecret(db, THUMBNAIL_URL_SECRET);
      if (verify(key, message(u, req.params.id, req.params.version), s)) {
        res.locals.catalogUser = { id: u } satisfies CatalogUser;
        next();
        return;
      }
    }
    bearer(req, res, () => {
      res.locals.catalogUser = getAuth(res).user;
      next();
    });
  };
}

/** The pictures (mounted before requireUser: they take a signed URL). */
export function pageImageRoute(db: Database.Database, options: PageOptions): Router {
  const router = express.Router();
  router.get(
    '/books/:id/pages/:version([0-9a-f]{16})/:n(\\d{1,6})/:k(\\d{1,4})?',
    pageAuth(db),
    asyncHandler(async (req, res) => {
      const user = res.locals.catalogUser as CatalogUser;
      const answer = await service(options).page(
        user,
        req.params.id,
        req.params.version,
        Number(req.params.n),
        req.params.k === undefined ? undefined : Number(req.params.k),
      );
      if (!answer.ok) {
        if (answer.problem === 'changed') {
          throw new ApiError(409, 'changed', 'The book file changed; load the page list again');
        }
        if (answer.problem === 'no_page') {
          throw new ApiError(404, 'not_found', 'No such page');
        }
        if (answer.problem === 'unreadable') {
          throw new ApiError(422, 'unreadable', answer.message ?? 'The picture could not be read');
        }
        throw sourceError(answer.problem);
      }
      res.set('Cache-Control', 'private, max-age=31536000, immutable');
      res.set('X-Content-Type-Options', 'nosniff');
      if (answer.kind === 'text') {
        res.json({ kind: 'text', blocks: answer.blocks });
        return;
      }
      // A picture from a book is only ever shown as an image, never run (an SVG could hold a
      // script when opened by itself).
      res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      res.type(answer.type);
      res.send(answer.data);
    }),
  );
  return router;
}
