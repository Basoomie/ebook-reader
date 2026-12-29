/**
 * Runs catalog queries that contain a /regex/ (WP7a). A JavaScript pattern such as
 * /(a+)+$/ can take forever on a single title, and a check inside the SQL function
 * can't interrupt one match; a stuck main thread would stop position sync and book
 * downloads, i.e. break reading. So these queries run in one long-lived worker thread
 * with its own read-only connection; past SEARCH_REGEX_TIMEOUT_SECONDS the thread is
 * terminated (and started again for the next search) and the caller gets
 * RegexTimeoutError. Queries without a pattern never come here. A job's time limit starts once the
 * worker has opened the database: a new worker's start (slow on a busy machine) is not the search.
 *
 * Without a database file (in-memory test databases) queries run on the given
 * connection, unprotected.
 *
 * It also works out the series and author figures (series-figures.ts `figures`) and the Library's
 * Overview (overview.ts): reads of the whole library that would hold the main thread for a second
 * or two on the NAS.
 */
import type Database from 'better-sqlite3';
import type { Worker } from 'worker_threads';
import { registerRegexp } from './regexp';
import { computeFigures, type FiguresAnswer, type FiguresJob } from './series-figures';
import { suggestionCandidates, type Candidate, type SuggestionJob } from './did-you-mean';
import { computeOverview, type OverviewAnswer, type OverviewJob } from './overview';
import { computeFacets, type FacetAnswer, type PlannedFacets } from './facets';
import { termsVersion, userTermInputs } from './tag-terms';
import { ownCode, startOwnWorker } from '../own-code';

export class RegexTimeoutError extends Error {}

export interface SearchRunnerOptions {
  /** The main connection (used when there is no file to open). */
  db: Database.Database;
  /** Database file for the worker's read-only connection; null = run in-process. */
  file: string | null;
  timeoutSeconds: number;
  logError?: (message: string, err?: unknown) => void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  /** Set once the worker is ready (startTimer). */
  timer?: NodeJS.Timeout;
}

const WORKER = ownCode(__filename, 'search-worker');
/** A figures job's own time limit (SearchRunner.figures). */
const FIGURES_TIMEOUT_MS = 60_000;
/** A new worker that hasn't opened the database by then is stopped (its jobs fail). */
const WORKER_START_TIMEOUT_MS = 60_000;

export class SearchRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private closed = false;
  /** The current worker has opened the database (its `ready` message). */
  private workerReady = false;
  /** Timers waiting for the current worker to be ready. */
  private onReady: (() => void)[] = [];
  /** The version of the user's terms (tag-terms.ts) the current worker has. */
  private workerTerms = 0;

  constructor(private readonly opts: SearchRunnerOptions) {
    if (!opts.file) registerRegexp(opts.db);
  }

  get timeoutMs(): number {
    return this.opts.timeoutSeconds * 1000;
  }

  all(sql: string, params: unknown[]): Promise<unknown[]> {
    if (!this.opts.file) {
      return Promise.resolve().then(() => this.opts.db.prepare(sql).all(...params));
    }
    if (this.closed) return Promise.reject(new Error('the search runner is closed'));
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<unknown[]>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.startTimer(id, this.timeoutMs, () => this.timeout());
      worker.postMessage({ id, sql, params });
    });
  }

  /**
   * The series and author figures, worked out on the worker's connection. Its own time limit
   * (a busy NAS can take a few seconds; the search limit is for runaway patterns).
   */
  figures(job: FiguresJob, timeoutMs = FIGURES_TIMEOUT_MS): Promise<FiguresAnswer> {
    if (!this.opts.file) {
      return Promise.resolve().then(() => computeFigures(this.opts.db, job));
    }
    if (this.closed) return Promise.reject(new Error('the search runner is closed'));
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<FiguresAnswer>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.startTimer(
        id,
        timeoutMs,
        () => void this.stopWorker(new Error('working out the series figures took too long')),
      );
      worker.postMessage({ id, figures: job });
    });
  }

  /** The Library's Overview (overview.ts), counted on the worker's connection. */
  overview(job: OverviewJob, timeoutMs = FIGURES_TIMEOUT_MS): Promise<OverviewAnswer> {
    if (!this.opts.file) {
      return Promise.resolve().then(() => computeOverview(this.opts.db, job));
    }
    if (this.closed) return Promise.reject(new Error('the search runner is closed'));
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<OverviewAnswer>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.startTimer(
        id,
        timeoutMs,
        () => void this.stopWorker(new Error('counting the Overview took too long')),
      );
      worker.postMessage({ id, overview: job });
    });
  }

  /** The Filters panel's numbers (facets.ts). A pattern keeps the search's own time limit. */
  facets(plan: PlannedFacets): Promise<FacetAnswer> {
    if (!this.opts.file) {
      return Promise.resolve().then(() => computeFacets(this.opts.db, plan.job));
    }
    if (this.closed) return Promise.reject(new Error('the search runner is closed'));
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<FacetAnswer>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      if (plan.regex) this.startTimer(id, this.timeoutMs, () => this.timeout());
      else {
        this.startTimer(
          id,
          FIGURES_TIMEOUT_MS,
          () => void this.stopWorker(new Error("counting the filters' books took too long")),
        );
      }
      worker.postMessage({ id, facets: plan.job });
    });
  }

  /** "Did you mean" for a search that found nothing (did-you-mean.ts), best first. */
  suggestions(job: SuggestionJob, timeoutMs = FIGURES_TIMEOUT_MS): Promise<Candidate[]> {
    if (!this.opts.file) {
      return Promise.resolve().then(() => suggestionCandidates(this.opts.db, job));
    }
    if (this.closed) return Promise.reject(new Error('the search runner is closed'));
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<Candidate[]>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.startTimer(
        id,
        timeoutMs,
        () => void this.stopWorker(new Error('looking for a similar search took too long')),
      );
      worker.postMessage({ id, suggestions: job });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.stopWorker(new Error('the search runner is closed'));
  }

  /**
   * The worker for the job posted next. It has its own copy of the user's terms (tag-terms.ts):
   * given when it starts, and again before the first job after they changed here.
   */
  private ensureWorker(): Worker {
    if (this.worker) {
      if (this.workerTerms !== termsVersion()) {
        this.workerTerms = termsVersion();
        this.worker.postMessage({ userTerms: [...userTermInputs()] });
      }
      return this.worker;
    }
    this.workerTerms = termsVersion();
    const workerData = { file: this.opts.file, userTerms: [...userTermInputs()] };
    const worker = startOwnWorker(WORKER, { workerData });
    worker.unref();
    this.workerReady = false;
    this.onReady = [];
    const startup = setTimeout(() => {
      if (this.worker === worker && !this.workerReady) {
        void this.stopWorker(new Error('the search worker did not start'));
      }
    }, WORKER_START_TIMEOUT_MS);
    startup.unref();
    worker.on(
      'message',
      (msg: {
        id?: number;
        ready?: boolean;
        rows?: unknown[];
        figures?: unknown;
        error?: string;
      }) => {
        if (msg.ready) {
          clearTimeout(startup);
          if (this.worker !== worker) return;
          this.workerReady = true;
          const start = this.onReady;
          this.onReady = [];
          for (const fn of start) fn();
          return;
        }
        if (msg.id === undefined) return;
        const job = this.pending.get(msg.id);
        if (!job) return;
        this.pending.delete(msg.id);
        clearTimeout(job.timer);
        if (msg.error !== undefined) job.reject(new Error(msg.error));
        else job.resolve(msg.figures ?? msg.rows ?? []);
      },
    );
    worker.on('error', (err) => {
      this.opts.logError?.('the search worker failed', err);
      if (this.worker === worker) void this.stopWorker(err);
    });
    worker.on('exit', () => {
      clearTimeout(startup);
      if (this.worker === worker) {
        this.worker = null;
        this.failAll(new Error('the search worker stopped'));
      }
    });
    this.worker = worker;
    return worker;
  }

  /** Starts a job's time limit once the current worker is ready (not while it starts). */
  private startTimer(id: number, ms: number, onTimeout: () => void): void {
    const start = () => {
      const job = this.pending.get(id);
      if (job) job.timer = setTimeout(onTimeout, ms);
    };
    if (this.workerReady) start();
    else this.onReady.push(start);
  }

  private timeout(): void {
    void this.stopWorker(
      new RegexTimeoutError(`the search took longer than ${this.opts.timeoutSeconds} s`),
    );
  }

  private failAll(err: Error): void {
    for (const [id, job] of this.pending) {
      clearTimeout(job.timer);
      job.reject(err);
      this.pending.delete(id);
    }
  }

  private async stopWorker(err: Error): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    this.workerReady = false;
    this.onReady = [];
    this.failAll(err);
    if (worker) await worker.terminate();
  }
}
