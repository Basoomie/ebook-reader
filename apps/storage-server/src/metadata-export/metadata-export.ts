/**
 * "Calibre metadata" (Settings > Data) and select mode's "Details": the details of every book
 * of the chosen Calibre libraries, or of the selected books, as an Excel or CSV file; or
 * Calibre's own database of the chosen libraries.
 *
 * Read only, and never from the live metadata.db: everything comes from the copy the index
 * keeps (CACHE_DIR/calibre/<library id>.db), so Calibre is never locked or waited for. The
 * finished file waits in CACHE_DIR/metadata-exports until its download address ends
 * (api/bulk-download-routes.ts); the folder is emptied when the server starts.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { getIndexState, listLibraries } from '../calibre/libraries';
import { snapshotFile } from '../calibre/indexer';
import { catalogTimeZone } from '../catalog/search-sql';
import { uniqueNames, type ZipEntry } from '../catalog/zip-stream';
import { ownCode, startOwnWorker } from '../own-code';
import type { ExportJob, ExportMessage, TableResult } from './export-worker';
import { stampIn, type LibrarySource } from './library-rows';

export const METADATA_FORMATS = ['xlsx', 'csv', 'calibre'] as const;
export type MetadataFormat = (typeof METADATA_FORMATS)[number];

export interface ExportLibrary {
  id: string;
  name: string;
  /** Every book in Calibre, the ones without an EPUB too; null = not read from Calibre yet. */
  books: number | null;
  /** The size of its book files in every format, from Calibre's records; null = not read yet. */
  bytes: number | null;
  /** When the server read it from Calibre (ms). */
  copiedAt: number | null;
  /** Calibre has changed since, and the server hasn't taken it in yet. */
  behind: boolean;
}

export type MetadataRequest = {
  format: MetadataFormat;
  descriptions: boolean;
  /** Without anything about the user's own copy (share.ts); never for Calibre's database. */
  share: boolean;
} & ({ libraries: string[] } | { ids: string[] });

export interface PreparedFile {
  fileName: string;
  /** One finished file… */
  file?: { path: string; type: string; size: number };
  /** …or the entries of a ZIP. */
  entries?: ZipEntry[];
  /** What it holds: books, or databases. */
  count: number;
  skipped: string[];
  /** Everything this download put on the disk. */
  temp: string[];
}

export interface PrepareOptions {
  signal: AbortSignal;
  onProgress: (done: number, total: number) => void;
}

/** A reason to show the user as it is. */
export class ExportRefused extends Error {}

const WORKER = ownCode(__filename, 'export-worker');
const CHUNK = 500;
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

const TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
};

/** A name safe on Windows, macOS and Linux. */
const safeName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'library';
/** " - japanese-library" in the name of a file that holds one library. */
const onlyLibrary = (sources: readonly LibrarySource[]) =>
  sources.length === 1 ? ` - ${safeName(sources[0].name)}` : '';

export class MetadataExport {
  private readonly dir: string;

  constructor(
    private readonly db: Database.Database,
    private readonly cacheDir: string,
  ) {
    this.dir = path.join(cacheDir, 'metadata-exports');
    // Files of downloads that ended with the last run of the server.
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  private sources(): LibrarySource[] {
    return listLibraries(this.db)
      .filter((l) => l.enabled)
      .map((l) => ({
        id: l.id,
        name: l.name,
        file: snapshotFile(this.cacheDir, l.id),
        copiedAt: getIndexState(this.db, l.id).snapshotAt,
      }));
  }

  /** The libraries the dialog offers, and Settings › Data › "Library sizes". */
  async libraries(): Promise<ExportLibrary[]> {
    const sources = this.sources();
    if (!sources.length) return [];
    const counts = await this.run({ kind: 'count', files: sources.map((s) => s.file) }, (m) =>
      m.type === 'counts' ? m.counts : null,
    );
    return sources.map((s, i) => ({
      id: s.id,
      name: s.name,
      books: counts[i]?.books ?? null,
      bytes: counts[i]?.bytes ?? null,
      copiedAt: s.copiedAt,
      behind: getIndexState(this.db, s.id).behindSince !== null,
    }));
  }

  async prepare(request: MetadataRequest, options: PrepareOptions): Promise<PreparedFile> {
    const sources =
      'ids' in request ? await this.booksOf(request.ids) : this.chosen(request.libraries);
    await fs.promises.mkdir(this.dir, { recursive: true });
    return request.format === 'calibre'
      ? this.databases(sources, options)
      : this.table(sources, request.format, request, options);
  }

  private chosen(ids: readonly string[]): LibrarySource[] {
    const all = new Map(this.sources().map((s) => [s.id, s]));
    return [...new Set(ids)].map((id) => {
      const source = all.get(id);
      if (!source) throw new ExportRefused('This library is no longer on the server.');
      if (!fs.existsSync(source.file)) {
        throw new ExportRefused(`${source.name} has not been read from Calibre yet.`);
      }
      return source;
    });
  }

  /** The selected books by library. Uploads have no Calibre record and are left out. */
  private async booksOf(ids: readonly string[]): Promise<LibrarySource[]> {
    const unique = [...new Set(ids)];
    const books = new Map<string, { id: number; uuid: string }[]>();
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      for (const r of this.db
        .prepare(
          `SELECT s.library_id AS libraryId, s.calibre_id AS id, s.calibre_uuid AS uuid
             FROM book_sources s
            WHERE s.book_id IN (${chunk.map(() => '?').join(',')})
              AND s.kind = 'calibre' AND s.missing_at IS NULL AND s.calibre_id IS NOT NULL`,
        )
        .all(...chunk) as { libraryId: string; id: number; uuid: string }[]) {
        const at = books.get(r.libraryId);
        if (at) at.push({ id: r.id, uuid: r.uuid });
        else books.set(r.libraryId, [{ id: r.id, uuid: r.uuid }]);
      }
      await yieldToEventLoop();
    }
    const out = this.sources()
      .filter((s) => books.has(s.id))
      .map((s) => ({ ...s, books: books.get(s.id)! }));
    if (!out.length) throw new ExportRefused('None of the selected books is in Calibre.');
    return out;
  }

  private async table(
    sources: LibrarySource[],
    format: 'xlsx' | 'csv',
    request: MetadataRequest,
    { signal, onProgress }: PrepareOptions,
  ): Promise<PreparedFile> {
    const timeZone = catalogTimeZone();
    const out = path.join(this.dir, `${randomUUID()}.${format}`);
    try {
      const result = await this.run<TableResult>(
        {
          kind: 'table',
          sources,
          format,
          descriptions: request.descriptions,
          share: request.share,
          timeZone,
          out,
        },
        (m) => (m.type === 'table' ? m.result : null),
        signal,
        onProgress,
      );
      if (!result.books) throw new ExportRefused('There are no books to put in the file.');
      const what = request.share
        ? ' (to share)' // Neither the library's name nor how many books the user has.
        : 'ids' in request
          ? ` - ${result.books} ${result.books === 1 ? 'book' : 'books'}`
          : onlyLibrary(sources);
      return {
        fileName: `Calibre metadata${what} ${stampIn(Date.now(), timeZone).slice(0, 10)}.${format}`,
        file: { path: out, type: TYPES[format], size: (await fs.promises.stat(out)).size },
        count: result.books,
        skipped: this.titles(result.missing),
        temp: [out],
      };
    } catch (err) {
      await fs.promises.rm(out, { force: true });
      throw err;
    }
  }

  private titles(missing: TableResult['missing']): string[] {
    const title = this.db
      .prepare(
        `SELECT b.title FROM book_sources s JOIN books b ON b.id = s.book_id
          WHERE s.library_id = ? AND s.kind = 'calibre' AND s.calibre_id = ?`,
      )
      .pluck();
    return missing.map((m) => (title.get(m.libraryId, m.id) as string | undefined) ?? `#${m.id}`);
  }

  /**
   * `<library>/metadata.db` of each library in one ZIP: the name Calibre looks for. Copied
   * first, so an index that replaces the server's copy can't change a download under way.
   */
  private async databases(
    sources: LibrarySource[],
    { signal, onProgress }: PrepareOptions,
  ): Promise<PreparedFile> {
    const temp: string[] = [];
    try {
      const entries: ZipEntry[] = [];
      const folders = uniqueNames(sources.map((s) => safeName(s.name)));
      onProgress(0, sources.length);
      for (const [i, source] of sources.entries()) {
        if (signal.aborted) throw new Error('aborted');
        const copy = path.join(this.dir, `${randomUUID()}.db`);
        temp.push(copy);
        await fs.promises.copyFile(source.file, copy);
        entries.push({
          name: `${folders[i]}/metadata.db`,
          size: (await fs.promises.stat(copy)).size,
          open: async () => fs.createReadStream(copy),
        });
        onProgress(i + 1, sources.length);
      }
      const day = stampIn(Date.now(), catalogTimeZone()).slice(0, 10);
      return {
        fileName: `Calibre database${onlyLibrary(sources)} ${day}.zip`,
        entries,
        count: entries.length,
        skipped: [],
        temp,
      };
    } catch (err) {
      for (const file of temp) await fs.promises.rm(file, { force: true });
      throw err;
    }
  }

  /** Runs one job on a thread of its own; aborting stops the thread. */
  private run<T>(
    job: ExportJob,
    take: (message: ExportMessage) => T | null,
    signal?: AbortSignal,
    onProgress?: (done: number, total: number) => void,
  ): Promise<T> {
    return new Promise((resolve, reject) => {
      const worker = startOwnWorker(WORKER, { workerData: { exportJob: job } });
      let outcome: { ok: T } | { error: Error } = {
        error: new Error('The file could not be made: its thread ended early.'),
      };
      const stop = () => {
        outcome = { error: new Error('aborted') };
        void worker.terminate();
      };
      if (signal?.aborted) stop();
      signal?.addEventListener('abort', stop, { once: true });
      worker.on('message', (m: ExportMessage) => {
        if (m.type === 'progress') onProgress?.(m.done, m.total);
        else if (m.type === 'error') outcome = { error: new Error(m.message) };
        else {
          const value = take(m);
          if (value !== null) outcome = { ok: value };
        }
      });
      worker.on('error', (err) => {
        outcome = { error: err as Error };
      });
      // Settled only once the thread is gone, so its file is closed and can be removed.
      worker.on('exit', () => {
        signal?.removeEventListener('abort', stop);
        if ('ok' in outcome) resolve(outcome.ok);
        else reject(outcome.error);
      });
    });
  }
}
