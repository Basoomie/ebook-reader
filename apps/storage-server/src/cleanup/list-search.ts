/**
 * The search box of the cleanup pages' lists (`?q=` on a list's route; 2026-12-27). Reading only.
 *
 * A list function stays what it is, a synchronous one with a count and a page of rows. It only
 * - adds `${found.book('c.calibre_uuid')}` (or `found.text('rel_path')`) to its WHERE: nothing
 *   without a search, one more AND with one;
 * - reads those statements through `listDb(this.db)`: the connection itself without a search.
 *
 * With a search its statements may read every row of a table of hundreds of thousands (about a
 * second), so they run in a worker thread with its own read-only connections
 * (list-search-worker.ts), never on the main thread. `listRoute` runs the route's handler; the
 * first statement nobody has answered yet stops it (SearchPending), the worker answers it, and
 * the handler runs again with the answer, until it has every one (a list has two).
 *
 * What a search matches: every word, each in the title, an author or the series the reader's
 * index has for the book (`found.book`), or in the row's own text (`found.text`: a file name, a
 * series name). Full and half width and capitals are the same (catalog/fold.ts).
 */
import type Database from 'better-sqlite3';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Worker } from 'worker_threads';
import { foldForSearch } from '../catalog/fold';
import { ApiError } from '../api/errors';
import { ownCode, startOwnWorker } from '../own-code';
import { ListSearchSession, type ListQuery } from './list-search-session';

/** Longer searches are cut: nobody types them, and each word is a pass over the library. */
const MAX_LENGTH = 200;
const MAX_WORDS = 8;
/** One statement's limit: the slowest list takes about a second on a PC. */
const TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 60_000;
/** Statements one list may ask for (a list has two; a status with two lists four). */
const MAX_STATEMENTS = 12;

/** The words of a search as they are compared; [] = no search. */
export function searchWords(q: unknown): string[] {
  if (typeof q !== 'string') return [];
  const words = foldForSearch(q.slice(0, MAX_LENGTH)).split(/\s+/).filter(Boolean);
  return [...new Set(words)].slice(0, MAX_WORDS);
}

interface CurrentSearch {
  words: string[];
  answers: Map<string, unknown>;
  pending: Omit<ListQuery, 'words'> | null;
}

/** The search the running handler answers. Set only round a synchronous call, so never shared. */
let current: CurrentSearch | null = null;

class SearchPending extends Error {
  constructor() {
    super('The list waits for its search');
  }
}

export const found = {
  /** ` AND …`: one of these Calibre uuids is a book the search found. */
  book(...uuids: string[]): string {
    return current ? ` AND (${uuids.map(inFound).join(' OR ')})` : '';
  },
  /** ` AND …`: this row of proposed_changes is of a book the search found. */
  change(id: string): string {
    return current ? ` AND ${id} IN (SELECT id FROM temp.list_found_change)` : '';
  },
  /** ` AND …`: this batch changed a book the search found. */
  batch(id: string): string {
    return current ? ` AND ${id} IN (SELECT batch_id FROM temp.list_found_batch)` : '';
  },
  /** ` AND …`: the row's own text holds every word. */
  text(...columns: string[]): string {
    return current ? ` AND ${hasWords(columns)}` : '';
  },
  /** ` AND …`: either. */
  bookOrText(uuids: string[], columns: string[]): string {
    return current ? ` AND (${[...uuids.map(inFound), hasWords(columns)].join(' OR ')})` : '';
  },
};

/** SQL that only a search needs (a join of the count, a condition of the list's own). */
export const whenSearching = (sql: string): string => (current ? sql : '');
export const searching = (): boolean => current !== null;

export const inFound = (uuid: string) => `${uuid} IN (SELECT uuid FROM temp.list_found)`;
export const hasWords = (columns: string[]) => `list_has(${columns.join(', ')})`;

type ListStatement = Pick<Database.Statement<unknown[]>, 'get' | 'all'>;

/** The connection a list's own count and page are read from (see above). */
export function listDb(db: Database.Database): { prepare(sql: string): ListStatement } {
  const search = current;
  if (!search) return db;
  const ask = (sql: string, args: unknown[], one: boolean): unknown => {
    const key = JSON.stringify([one, sql, args]);
    if (search.answers.has(key)) return search.answers.get(key);
    search.pending = { sql, args, one };
    throw new SearchPending();
  };
  return {
    prepare: (sql: string) => ({
      get: (...args: unknown[]) => ask(sql, args, true),
      all: (...args: unknown[]) => ask(sql, args, false) as unknown[],
    }),
  };
}

/** An audiobook's decided title, authors and series, for `found.text` (its recording's key). */
export const recordingText = (unitKey: string) =>
  `(SELECT group_concat(v.value_json, ' ') FROM ai_values v WHERE v.stage IN ('audio5', 'audio5en')
      AND v.item_key = ${unitKey} AND v.field IN ('title', 'authors', 'series'))`;

/** For a list worked out in code: the books the search found by uuid; null = no search. */
export function foundBooks(db: Database.Database): Set<string> | null {
  if (!current) return null;
  const rows = listDb(db).prepare('SELECT uuid FROM temp.list_found').all() as { uuid: string }[];
  return new Set(rows.map((r) => r.uuid));
}

/** For a list worked out in code: true when the row's own text holds every word (or no search). */
export function matchesSearch(...texts: (string | null | undefined)[]): boolean {
  if (!current) return true;
  const text = foldForSearch(texts.filter((t) => typeof t === 'string').join('\n'));
  return current.words.every((w) => text.includes(w));
}

/** Where a route's searches are answered: a worker, or in place for in-memory databases. */
export class ListSearch {
  private worker: Worker | null = null;
  private ready = false;
  private onReady: (() => void)[] = [];
  private nextId = 1;
  private closed = false;
  private readonly inPlace: ListSearchSession | null;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }
  >();

  constructor(
    private readonly cleanup: Database.Database,
    private readonly main: Database.Database,
    private readonly logError: (message: string, err: unknown) => void = () => undefined,
  ) {
    this.inPlace = cleanup.memory || main.memory ? new ListSearchSession(cleanup, main) : null;
  }

  query(q: ListQuery): Promise<unknown> {
    if (this.inPlace) {
      const session = this.inPlace;
      return Promise.resolve().then(() => session.query(q));
    }
    if (this.closed) return Promise.reject(new Error('The list search is closed'));
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      // The limit starts once the worker has opened the databases (as catalog/search-runner.ts).
      const start = () => {
        const job = this.pending.get(id);
        if (job)
          job.timer = setTimeout(
            () => void this.stop(new ApiError(503, 'search_slow', 'The search took too long')),
            TIMEOUT_MS,
          );
      };
      if (this.ready) start();
      else this.onReady.push(start);
      worker.postMessage({ id, ...q });
    });
  }

  /** The reader's ids of the books with every word (for a list that is not in cleanup.db). */
  async readerBooks(words: string[]): Promise<Set<string>> {
    const rows = (await this.query({
      words,
      sql: 'SELECT book_id FROM temp.list_found_reader',
      args: [],
      one: false,
    })) as { book_id: string }[];
    return new Set(rows.map((r) => r.book_id));
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.stop(new Error('The list search is closed'));
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = startOwnWorker(ownCode(__filename, 'list-search-worker'), {
      workerData: { cleanup: this.cleanup.name, main: this.main.name },
    });
    worker.unref();
    this.ready = false;
    this.onReady = [];
    const startup = setTimeout(() => {
      if (this.worker === worker && !this.ready)
        void this.stop(new Error('The list search worker did not start'));
    }, START_TIMEOUT_MS);
    startup.unref();
    worker.on('message', (m: { ready?: true; id?: number; answer?: unknown; error?: string }) => {
      if (this.worker !== worker) return;
      if (m.ready) {
        clearTimeout(startup);
        this.ready = true;
        for (const start of this.onReady.splice(0)) start();
        return;
      }
      const job = this.pending.get(m.id!);
      if (!job) return;
      this.pending.delete(m.id!);
      clearTimeout(job.timer);
      if (m.error !== undefined) job.reject(new Error(m.error));
      else job.resolve(m.answer);
    });
    worker.on('error', (err) => {
      this.logError('the list search worker failed', err);
      if (this.worker === worker) void this.stop(err);
    });
    worker.on('exit', () => {
      clearTimeout(startup);
      if (this.worker === worker) void this.stop(new Error('The list search worker stopped'));
    });
    this.worker = worker;
    return worker;
  }

  private async stop(err: Error): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    this.ready = false;
    this.onReady = [];
    for (const job of this.pending.values()) {
      clearTimeout(job.timer);
      job.reject(err);
    }
    this.pending.clear();
    if (worker) await worker.terminate();
  }
}

/**
 * A list's route. Without `?q=` the handler runs as it always did. With one it is run until every
 * statement of its list has the worker's answer, and the answer says which search it is (`q`), so
 * a page never takes a whole list (an older server's) for the books it found. The handler must be
 * synchronous and answer with `res.json`; what needs waiting for (the rows' Audiobookshelf links)
 * goes in `finish`, run once over the page of rows the answer will show.
 */
export function listRoute(
  search: () => ListSearch | null,
  handler: (req: Request, res: Response) => void,
  finish?: (body: any, req: Request) => Promise<object>,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const words = searchWords(req.query.q);
    const runner = words.length ? search() : null;
    const send = res.json;
    if (!runner) {
      if (finish)
        res.json = (body: unknown) => {
          res.json = send;
          finish(body, req).then((b) => res.json(b), next);
          return res;
        };
      try {
        handler(req, res);
      } finally {
        // A refusal is answered as it is, never "finished".
        res.json = send;
      }
      return;
    }
    void (async () => {
      const answers = new Map<string, unknown>();
      for (let i = 0; i < MAX_STATEMENTS; i++) {
        const mine: CurrentSearch = { words, answers, pending: null };
        // Sent only by the run that has every answer.
        let answer: { body: unknown } | null = null;
        res.json = (body: unknown) => {
          answer = { body };
          return res;
        };
        let failed: { err: unknown } | null = null;
        current = mine;
        try {
          handler(req, res);
        } catch (err) {
          failed = { err };
        } finally {
          current = null;
          res.json = send;
        }
        // Looked at before the error: a handler may have turned SearchPending into its own.
        const ask = mine.pending as CurrentSearch['pending'];
        if (!ask) {
          if (failed) throw failed.err;
          if (answer) {
            const found = (answer as { body: unknown }).body as object;
            res.json({ ...(finish ? await finish(found, req) : found), q: req.query.q });
          }
          return;
        }
        res.status(200);
        // The page went on typing or closed: nobody waits for this one.
        if (req.destroyed || res.destroyed) return;
        answers.set(
          JSON.stringify([ask.one, ask.sql, ask.args]),
          await runner.query({ ...ask, words }),
        );
      }
      throw new Error('This list asks for too many statements');
    })().catch(next);
  };
}
