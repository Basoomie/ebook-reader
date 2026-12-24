/**
 * A snapshot's check, on a thread of its own (snapshot.ts): the finished copy is made a plain
 * single-file database and read through once with quick_check. On the main thread this held the
 * server for as long as the whole copy takes to read (cleanup.db is 7 GB).
 */
import Database from 'better-sqlite3';
import { parentPort, workerData } from 'worker_threads';

export type SnapshotCheckReply = { ok: true } | { ok: false; message: string };

const file = (workerData as { snapshotCheck?: string } | null)?.snapshotCheck;
if (parentPort && file) {
  let reply: SnapshotCheckReply;
  try {
    const copy = new Database(file, { fileMustExist: true });
    try {
      // The copy inherits WAL mode; switch it to a plain single-file database
      // so a snapshot is one self-contained file with no -wal/-shm companions.
      copy.pragma('journal_mode = DELETE');
      const result = copy.pragma('quick_check', { simple: true });
      reply =
        result === 'ok'
          ? { ok: true }
          : { ok: false, message: `snapshot failed quick_check: ${String(result)}` };
    } finally {
      copy.close();
    }
  } catch (err) {
    reply = { ok: false, message: (err as Error)?.message ?? String(err) };
  }
  parentPort.postMessage(reply);
}
