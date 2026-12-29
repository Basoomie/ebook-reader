/**
 * The search worker thread (WP7a): runs the catalog queries that contain a /regex/ on
 * its own read-only connection, so a pattern that never finishes can be stopped by
 * terminating the thread (search-runner.ts) while the server keeps answering. The
 * database is in WAL mode, so this reader sees every committed write.
 *
 * It also works out the series and author figures (series-figures.ts) for the main thread.
 */
import Database from 'better-sqlite3';
import { parentPort, workerData } from 'worker_threads';
import { registerRegexp } from './regexp';
import { computeFigures, type FiguresJob } from './series-figures';
import { suggestionCandidates, type SuggestionJob } from './did-you-mean';
import { computeOverview, type OverviewJob } from './overview';
import { computeFacets, type FacetJob } from './facets';
import { setThreadUserTerms, type UserTermInput } from './tag-terms';

interface Job {
  id: number;
  sql?: string;
  params?: unknown[];
  figures?: FiguresJob;
  overview?: OverviewJob;
  suggestions?: SuggestionJob;
  facets?: FacetJob;
  /** The user's terms changed (no answer): the jobs after it are counted with them. */
  userTerms?: UserTermInput[];
}

// The user's two-name tags (tag-terms.ts): this thread has its own copy of the terms.
setThreadUserTerms((workerData as { userTerms?: UserTermInput[] }).userTerms ?? []);

const db = new Database((workerData as { file: string }).file, {
  readonly: true,
  fileMustExist: true,
});
db.pragma('busy_timeout = 5000');
registerRegexp(db);

const statements = new Map<string, Database.Statement>();

function statement(sql: string): Database.Statement {
  let stmt = statements.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    if (statements.size >= 64) statements.delete(statements.keys().next().value as string);
    statements.set(sql, stmt);
  }
  return stmt;
}

parentPort!.on('message', (job: Job) => {
  if (job.userTerms) {
    try {
      setThreadUserTerms(job.userTerms);
    } catch {
      // The terms stay as they were: the vocabulary's own are never touched.
    }
    return;
  }
  try {
    if (job.suggestions) {
      parentPort!.postMessage({ id: job.id, rows: suggestionCandidates(db, job.suggestions) });
      return;
    }
    if (job.facets) {
      parentPort!.postMessage({ id: job.id, figures: computeFacets(db, job.facets) });
      return;
    }
    if (job.overview) {
      parentPort!.postMessage({ id: job.id, figures: computeOverview(db, job.overview) });
      return;
    }
    if (job.figures) {
      parentPort!.postMessage({ id: job.id, figures: computeFigures(db, job.figures) });
      return;
    }
    parentPort!.postMessage({ id: job.id, rows: statement(job.sql!).all(...(job.params ?? [])) });
  } catch (err) {
    parentPort!.postMessage({ id: job.id, error: (err as Error).message });
  }
});

parentPort!.postMessage({ ready: true });
