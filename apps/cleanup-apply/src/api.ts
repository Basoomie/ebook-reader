/**
 * The sidecar's side of /api/v1/cleanup-apply/* on the reader's server. The sidecar never
 * writes cleanup.db: it reports each step and waits for the server's answer before the
 * next. When the server is away (stopped every night around 00:00 for the backup), calls
 * are retried with a growing pause until it is back.
 */
import fs from 'fs';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { arrivalApi } from './arrivals';
import type { FormatApi, FormatJob, JobResult } from './formats';
import type { ConvertApi, ConvertJob } from './convert';

export interface CalibreLogin {
  contentServerUrl: string;
  /** null until the reader's server knows which of the content server's libraries to use. */
  libraryId: string | null;
  username: string;
  password: string;
}

export interface HeartbeatAnswer {
  calibre: CalibreLogin | null;
  itemDelaySeconds: number;
  pollSeconds: number;
  /** 1.6.0: the library the move puts books in (its columns are checked), or null. */
  moveTarget?: string | null;
  /**
   * 1.7.0 (manga part B): every library the cleanup works on (content-server ids); each one's
   * #illustrator is checked and reported with its library.
   */
  cleanupLibraries?: string[];
  /**
   * 1.9.3 (move books by language): the libraries books are moved to by language (content-server
   * ids); each must have #illustrator as the cleanup's libraries have it, and #characters, if it
   * has one, of the same kind.
   */
  langMoveTargets?: string[];
}

export type ItemState =
  | 'pending'
  | 'verified'
  | 'exported'
  | 'tagged'
  | 'removed'
  | 'written'
  | 'restored'
  | 'failed'
  | 'skipped';

export interface BatchItem {
  itemId: number;
  changeId: number;
  state: ItemState;
  quarantineDir: string | null;
  calibreId: number;
  uuid: string;
  title: string;
  lastModified: string | null;
  formats: string[];
  sha256: string;
  kept: { calibreId: number; uuid: string };
  /** apply: the user's tags to add to the kept copy; undo: the tags to take off it again. */
  addTags: string[];
  /**
   * undo: whether Calibre's trash folder holds this book (the server looks at the read-only
   * library mount); null or missing when it couldn't tell.
   */
  inCalibreTrash?: boolean | null;
  /** 1.6.0, a move item: the copy added to the new library (undo: the moved copy there). */
  move?: {
    added: { calibreId: number; uuid: string } | null;
    /**
     * 1.8.2, apply: the copy an earlier batch added to the new library for this book and left
     * there (its old copy could not be removed). Used instead of adding a second copy.
     */
    leftover?: { calibreId: number; uuid: string } | null;
    movedCopy?: { calibreId: number; uuid: string } | null;
    fieldsAtMove?: Record<string, unknown> | null;
  };
  /**
   * 1.8.0, a books-without-an-EPUB item (stage 12). convert: the EPUB the server checked is added
   * to the book (calibreId/uuid; kept is the same book). fold: the copy (calibreId/uuid) goes
   * into its EPUB twin (kept), its file added there when the twin has no such format.
   */
  format?: {
    kind: 'convert' | 'fold';
    /** The book's file that was converted or compared (its format and SHA-256). */
    sourceFormat: string;
    sourceSha256: string;
    /** convert: the EPUB to add. */
    epubSha256?: string | null;
    /** fold: the format to add to the twin (null: the twin has one). */
    addFormat?: string | null;
    /** undo of a fold: the format the fold added to the twin, taken off again (null: none). */
    removeFormat?: string | null;
  };
}

/** Stage 2: one book of a batch, with its fields. */
export interface Stage2Book {
  calibreId: number;
  uuid: string;
  title: string;
  state: ItemState;
  fields: { itemId: number; field: string; state: ItemState }[];
  oldCoverPath: string | null;
}

export interface VerifyAnswer {
  action: 'write' | 'none';
  fields: string[];
  cover: boolean;
  saveOldCover: boolean;
  oldCoverPath: string | null;
  /** 1.5.0: the user's Undo of a cover: the earlier picture's path in the quarantine. */
  coverFrom?: string | null;
  /**
   * 1.9.4 (quarantine-trim.md): Undo of a cover: the earlier picture is also in the server's
   * cover archive; when the quarantine's copy is gone (trimmed) it is downloaded as `cover`.
   */
  coverArchived?: boolean;
  items: { itemId: number; field: string; state: ItemState; detail: string | null }[];
}

export interface WrittenAnswer {
  done: boolean;
  pending: string[];
  items: { itemId: number; field: string; state: ItemState }[];
}

export interface Batch {
  id: string;
  kind: 'apply' | 'undo';
  stage: number;
  createdAt: number;
  leaseSeconds: number;
  itemDelaySeconds: number;
  snapshotSha256: string | null;
  snapshotSaved: boolean;
  items: BatchItem[];
  /** Stage 2: the books (items is empty). */
  books?: Stage2Book[];
  chunkSize?: number;
  listFields?: string;
  /**
   * 1.6.0: the content server's id of the batch's own library (null/missing: the sidecar's
   * login library), and for a move the library the books move to.
   */
  calibreLibrary?: string | null;
  targetCalibreLibrary?: string | null;
  /** 1.6.1: a move batch stops after this many books failed in a row (0/missing: never). */
  stopAfterFailures?: number;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail?: string | null;
  /** 1.7.0: the library a per-library check is about (absent: the sidecar's own). */
  library?: string;
}

export interface Heartbeat {
  version: string;
  calibredb: string | null;
  serverVersion: string | null;
  trashRestore: boolean | null;
  problem: string | null;
  checks: CheckResult[];
  /** The library ids the content server lists. */
  libraries: string[];
}

export interface StepReport {
  step: ItemState;
  detail?: string;
  quarantineDir?: string;
  exportSha256?: string;
  method?: 'trash' | 'readd';
  calibreId?: number;
  uuid?: string;
  /** 1.6.0, a move's added copy: the fields compared (kept for Undo) and those written again. */
  fields?: Record<string, unknown>;
  fixed?: string[];
  /** 1.9.2, a move's added copy: the formats calibre stored under its comic name (same bytes). */
  renamed?: FormatRename[];
}

/**
 * 1.9.2: a format calibre's content server stored under another name as the move added it: its
 * "Archive Extract" import plugin stores a ZIP/RAR/7Z of only jpg/jpeg/png pages as CBZ/CBR/CB7,
 * the same bytes (proven with calibre 9.18, 2026-12-07). `sha256`: the exported file's.
 */
export interface FormatRename {
  from: string;
  to: string;
  sha256: string;
}

export class ServerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

/** The server answered, but with an error that waiting won't fix. */
export function isFinal(err: unknown): err is ServerError {
  return (
    err instanceof ServerError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429
  );
}

export class ServerApi {
  private readonly base: string;

  constructor(
    serverUrl: string,
    private readonly token: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.base = `${serverUrl.replace(/\/+$/, '')}/api/v1/cleanup-apply`;
  }

  /** WP20g: the arrivals' add batches (arrivals.ts). */
  readonly arrivals = arrivalApi(
    (method, p, body) => this.call(method, p, body),
    (p) =>
      this.fetchImpl(`${this.base}${p}`, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 600_000))
      }).then((res) => {
        // A refusal (4xx) is final; a 5xx or 408/429 is retried like any server call.
        if (!res.ok)
          throw new ServerError(
            res.status,
            'file',
            `The file could not be fetched (HTTP ${res.status})`
          );
        return res;
      })
  );

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs)
    });
    if (!res.ok) {
      let code = 'http_error';
      let message = `HTTP ${res.status}`;
      try {
        const j = (await res.json()) as { error?: { code?: string; message?: string } };
        code = j.error?.code ?? code;
        message = j.error?.message ?? message;
      } catch {
        // Not JSON.
      }
      throw new ServerError(res.status, code, message);
    }
    return (await res.json()) as T;
  }

  heartbeat(h: Heartbeat): Promise<HeartbeatAnswer> {
    return this.call('POST', '/heartbeat', h);
  }

  claim(): Promise<{ batch: Batch | null; wait: string | null }> {
    return this.call('POST', '/claim', {});
  }

  /** 1.5.0: the user's next edit from the reader, asked for between chunks of another batch. */
  claimEdit(): Promise<{ batch: Batch | null; wait: string | null }> {
    return this.call('POST', '/edits/claim', {});
  }

  progress(batchId: string): Promise<unknown> {
    return this.call('POST', `/batches/${batchId}/progress`, {});
  }

  report(batchId: string, itemId: number, report: StepReport): Promise<{ state: ItemState }> {
    return this.call('POST', `/batches/${batchId}/items/${itemId}`, report);
  }

  /** 1.8.0: the books-without-an-EPUB pass's conversion jobs and its EPUBs (formats.ts). */
  readonly formats: FormatApi = {
    claimFormatJob: () => this.call<{ job: FormatJob | null }>('POST', '/formats/claim', {}),
    formatJobAlive: (jobId) => this.call('POST', `/formats/jobs/${jobId}/alive`, {}),
    uploadFormatEpub: async (jobId, file, sha256, size) => {
      const res = await this.fetchImpl(`${this.base}/formats/jobs/${jobId}/epub`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/epub+zip',
          'Content-Length': String(size),
          'X-Sha256': sha256
        },
        body: Readable.toWeb(fs.createReadStream(file)) as never,
        duplex: 'half',
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 900_000))
      } as RequestInit);
      if (!res.ok) {
        let message = `HTTP ${res.status}`;
        let code = 'upload';
        try {
          const j = (await res.json()) as { error?: { code?: string; message?: string } };
          message = j.error?.message ?? message;
          code = j.error?.code ?? code;
        } catch {
          // Not JSON.
        }
        throw new ServerError(res.status, code, message);
      }
      return res.json();
    },
    finishFormatJob: (jobId: number, result: JobResult) =>
      this.call('POST', `/formats/jobs/${jobId}/done`, result),
    downloadFormatEpub: async (itemId, file) => {
      const res = await this.fetchImpl(`${this.base}/formats/items/${itemId}/epub`, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 900_000))
      });
      if (!res.ok || !res.body) throw new ServerError(res.status, 'epub', `HTTP ${res.status}`);
      const out = fs.createWriteStream(file, { flags: 'wx' });
      await pipeline(Readable.fromWeb(res.body as never), out);
      return { sha256: res.headers.get('x-sha256') };
    }
  };

  /** A file sent to the server with its SHA-256 (a converted EPUB or a volume's CBZ). */
  private async upload(url: string, file: string, sha256: string, size: number, type: string) {
    const res = await this.fetchImpl(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': type,
        'Content-Length': String(size),
        'X-Sha256': sha256
      },
      body: Readable.toWeb(fs.createReadStream(file)) as never,
      duplex: 'half',
      signal: AbortSignal.timeout(Math.max(this.timeoutMs, 900_000))
    } as RequestInit);
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      let code = 'upload';
      try {
        const j = (await res.json()) as { error?: { code?: string; message?: string } };
        message = j.error?.message ?? message;
        code = j.error?.code ?? code;
      } catch {
        // Not JSON.
      }
      throw new ServerError(res.status, code, message);
    }
    return res.json();
  }

  /** 1.9.0 (manga part C): the import's picture books converted (convert.ts). */
  readonly converts: ConvertApi = {
    claimConvertJob: () =>
      this.call<{ job: ConvertJob | null }>('POST', '/arrivals/convert/claim', {}),
    convertJobAlive: (jobId) => this.call('POST', `/arrivals/convert/jobs/${jobId}/alive`, {}),
    downloadConvertSource: async (jobId, file) => {
      const res = await this.fetchImpl(`${this.base}/arrivals/convert/jobs/${jobId}/source`, {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 1_800_000))
      });
      // The server's disk is busy with another job: asked again later.
      if (res.status === 503) return false;
      if (!res.ok || !res.body)
        throw new ServerError(
          res.status,
          'source',
          `The source could not be fetched (HTTP ${res.status})`
        );
      await pipeline(
        Readable.fromWeb(res.body as never),
        fs.createWriteStream(file, { flags: 'wx' })
      );
      return true;
    },
    uploadConverted: (jobId, what, part, file, sha256, size) =>
      this.upload(
        `${this.base}/arrivals/convert/jobs/${jobId}/${what}${part !== null ? `?part=${part}` : ''}`,
        file,
        sha256,
        size,
        what === 'epub' ? 'application/epub+zip' : 'application/zip'
      ),
    finishConvertJob: (jobId, result) =>
      this.call('POST', `/arrivals/convert/jobs/${jobId}/done`, result)
  };

  /** 1.6.0: the server's half of a move's check (the stored EPUB, the cover, the title sort). */
  moveCheck(
    batchId: string,
    itemId: number,
    copy: { calibreId: number; uuid: string; renamed?: FormatRename[] }
  ): Promise<{ ok: boolean; problems: string[]; renamedChecked?: number }> {
    return this.call('POST', `/batches/${batchId}/items/${itemId}/move-check`, copy);
  }

  snapshotSaved(batchId: string, sha256: string): Promise<unknown> {
    return this.call('POST', `/batches/${batchId}/snapshot-saved`, { sha256 });
  }

  finish(batchId: string, error: string | null): Promise<unknown> {
    return this.call('POST', `/batches/${batchId}/finish`, error ? { error } : {});
  }

  /** Stage 2: what Calibre shows now → what to write. */
  verifyBook(
    batchId: string,
    calibreId: number,
    body: { current: unknown; oldCoverPath: string | null }
  ): Promise<VerifyAnswer> {
    return this.call('POST', `/batches/${batchId}/books/${calibreId}/verify`, body);
  }

  /** Stage 2: what Calibre shows after the write. */
  writtenBook(
    batchId: string,
    calibreId: number,
    body: {
      current: unknown;
      error: string | null;
      final: boolean;
      oldCoverPath: string | null;
      coverSkipped: string | null;
    }
  ): Promise<WrittenAnswer> {
    return this.call('POST', `/batches/${batchId}/books/${calibreId}/written`, body);
  }

  /**
   * Stage 2: downloads a book's cover (`which`: the EPUB's cover to write, or Calibre's old
   * cover to keep) into `file` (created new). Returns the server's extension and SHA-256.
   */
  async downloadCover(
    batchId: string,
    calibreId: number,
    which: 'cover' | 'old-cover',
    file: string
  ): Promise<{ ext: string | null; sha256: string | null }> {
    const res = await this.fetchImpl(
      `${this.base}/batches/${batchId}/books/${calibreId}/${which}`,
      {
        headers: { Authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(Math.max(this.timeoutMs, 120_000))
      }
    );
    if (!res.ok || !res.body) {
      let message = `HTTP ${res.status}`;
      let code: string = which;
      try {
        const j = (await res.json()) as { error?: { code?: string; message?: string } };
        message = j.error?.message ?? message;
        code = j.error?.code ?? code;
      } catch {
        // Not JSON.
      }
      throw new ServerError(res.status, code, message);
    }
    const out = fs.createWriteStream(file, { flags: 'wx' });
    await pipeline(Readable.fromWeb(res.body as never), out);
    return { ext: res.headers.get('x-cover-ext'), sha256: res.headers.get('x-cover-sha256') };
  }

  /** Streams the batch's metadata.db snapshot into `file` (created new; never replaces). */
  async downloadSnapshot(batchId: string, file: string): Promise<void> {
    const res = await this.fetchImpl(`${this.base}/batches/${batchId}/metadata-snapshot`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(Math.max(this.timeoutMs, 600_000))
    });
    if (!res.ok || !res.body) throw new ServerError(res.status, 'snapshot', `HTTP ${res.status}`);
    const out = fs.createWriteStream(file, { flags: 'wx' });
    await pipeline(Readable.fromWeb(res.body as never), out);
  }
}
