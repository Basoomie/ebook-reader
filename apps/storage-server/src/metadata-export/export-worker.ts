/**
 * The metadata download's thread: counts the books of the libraries' copies and their size, or writes the
 * table file, so a whole library is never read on the server's main thread.
 */
import { parentPort, workerData } from 'worker_threads';
import { BATCH, headerOf, LibraryRows, type LibrarySource, type TableShape } from './library-rows';
import { sharedColumn, sharedIdType } from './share';
import { csvWriter, excelWriter, type TableWriter } from './table-files';

export interface TableJob {
  kind: 'table';
  sources: LibrarySource[];
  format: 'xlsx' | 'csv';
  descriptions: boolean;
  share: boolean;
  timeZone: string;
  out: string;
}
export interface CountJob {
  kind: 'count';
  files: string[];
}
export type ExportJob = TableJob | CountJob;
export interface LibraryCount {
  books: number;
  bytes: number;
}

export interface TableResult {
  books: number;
  /** Chosen books the copy doesn't hold (any more). */
  missing: { libraryId: string; id: number }[];
}
export type ExportMessage =
  | { type: 'progress'; done: number; total: number }
  | { type: 'counts'; counts: (LibraryCount | null)[] }
  | { type: 'table'; result: TableResult }
  | { type: 'error'; message: string };

export async function writeTable(
  job: TableJob,
  progress: (done: number, total: number) => void,
): Promise<TableResult> {
  const open: { rows: LibraryRows; ids: number[] }[] = [];
  let writer: TableWriter | null = null;
  try {
    const missing: TableResult['missing'] = [];
    const custom = new Map<string, string>();
    const idTypes = new Map<string, number>();
    for (const source of job.sources) {
      const rows = new LibraryRows(source);
      const found = rows.bookIds();
      open.push({ rows, ids: found.ids });
      for (const m of found.missing) missing.push({ libraryId: source.id, id: m.id });
      const used = rows.usage(found.ids);
      // Libraries share a column of the same lookup name (#illustrator).
      for (const c of used.custom) {
        if (job.share && !sharedColumn(c.label)) continue;
        if (!custom.has(c.label)) custom.set(c.label, c.name);
      }
      for (const [type, n] of used.idTypes) {
        if (job.share && !sharedIdType(type)) continue;
        idTypes.set(type, (idTypes.get(type) ?? 0) + n);
      }
    }
    const total = open.reduce((n, o) => n + o.ids.length, 0);
    if (!total) return { books: 0, missing };
    const shape: TableShape = {
      custom: [...custom].map(([label, name]) => ({ label, name })),
      idTypes: [...idTypes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([t]) => t),
      descriptions: job.descriptions,
      share: job.share,
    };
    const header = headerOf(shape);
    writer =
      job.format === 'csv' ? csvWriter(job.out, header) : await excelWriter(job.out, header, total);
    let done = 0;
    progress(0, total);
    for (const { rows, ids } of open) {
      for (let i = 0; i < ids.length; i += BATCH) {
        const batch = rows.rows(ids.slice(i, i + BATCH), shape, job.timeZone);
        await writer.write(batch);
        done += batch.length;
        progress(done, total);
      }
    }
    await writer.end();
    writer = null;
    return { books: done, missing };
  } finally {
    writer?.abort();
    for (const o of open) o.rows.close();
  }
}

function countBooks(files: readonly string[]): (LibraryCount | null)[] {
  return files.map((file) => {
    try {
      const rows = new LibraryRows({ id: '', name: '', file, copiedAt: null });
      try {
        return { books: rows.count(), bytes: rows.bytes() };
      } finally {
        rows.close();
      }
    } catch {
      return null; // No copy yet.
    }
  });
}

const job = (workerData as { exportJob?: ExportJob } | null)?.exportJob;
if (parentPort && job) {
  const port = parentPort;
  const send = (m: ExportMessage) => port.postMessage(m);
  if (job.kind === 'count') {
    send({ type: 'counts', counts: countBooks(job.files) });
  } else {
    writeTable(job, (done, total) => send({ type: 'progress', done, total })).then(
      (result) => send({ type: 'table', result }),
      (err) => send({ type: 'error', message: (err as Error)?.message ?? String(err) }),
    );
  }
}
