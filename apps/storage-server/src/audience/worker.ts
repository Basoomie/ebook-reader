/**
 * One run of the audience rules on its own thread (service.ts), with read-only connections: a
 * library-wide read of a few seconds never holds the server. Its facts and answers go to the main
 * thread, the only writer.
 */
import Database from 'better-sqlite3';
import { parentPort, workerData } from 'worker_threads';
import { runAudience } from './run';

const files = workerData as {
  ttsu: string;
  cleanup: string | null;
  cache: string | null;
  full: boolean;
  list?: ReadonlyMap<string, 1 | 2>;
};
const open = (file: string) => {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  return db;
};

runAudience({
  ttsu: open(files.ttsu),
  cleanup: files.cleanup ? open(files.cleanup) : null,
  cache: files.cache,
  full: files.full,
  list: files.list,
  save: (facts) => parentPort!.postMessage({ facts }),
  progress: (done, total) => parentPort!.postMessage({ progress: { done, total } }),
}).then(
  (answer) => parentPort!.postMessage({ answer }),
  (err) => parentPort!.postMessage({ error: (err as Error).stack ?? String(err) }),
);
