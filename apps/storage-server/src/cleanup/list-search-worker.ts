/** The worker thread of the cleanup lists' search (list-search.ts): read-only connections. */
import Database from 'better-sqlite3';
import { parentPort, workerData } from 'worker_threads';
import { ListSearchSession, type ListQuery } from './list-search-session';

const files = workerData as { cleanup: string; main: string };
const open = (file: string) => {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  return db;
};
const session = new ListSearchSession(open(files.cleanup), open(files.main));

parentPort!.on('message', (job: ListQuery & { id: number }) => {
  try {
    parentPort!.postMessage({ id: job.id, answer: session.query(job) });
  } catch (err) {
    parentPort!.postMessage({ id: job.id, error: (err as Error).message });
  }
});
parentPort!.postMessage({ ready: true });
