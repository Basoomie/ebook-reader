/**
 * The linking sidecar's loop (WP21e-1): a heartbeat, then batches from the reader's server.
 *
 * - preflight batches: every planned torrent file checked (read only, inspect.ts);
 * - build batches: folders, links and metadata files made one after another through the writer
 *   (the only module that writes);
 * - switch batches (WP21e-2): the folder renames, the library-only files' names under
 *   _from-library, the old copy script's files kept, and the entries of japanese-old deleted,
 *   each through the writer. The first operation that fails ends the batch; the server
 *   pauses the build and shows it. Operations are safe to repeat: a link or file already there
 *   as planned counts as done, so a batch handed out again after a restart does no harm.
 *
 * The server hands out build batches only while it holds the disk lock shared with the Calibre
 * cleanup, so a batch is small (about a second of disk work).
 */
import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import type { LinkConfig } from './config';
import {
  entryStream,
  extractArgs,
  listArchive,
  bookEntries,
  listSevenZip,
  sevenEntryStream,
  type ArchiveEntry
} from './archive';
import { inspectLibraryOp, inspectSource, processInfo, type ProcessInfo } from './inspect';
import { TrashWriter, type TrashEntry } from './trash';
import { QuarantineWriter, type QuarantineFolder } from './quarantine';
import { lookAtDisk } from './zfs';
import {
  LIBRARY_FOLDERS,
  LinkWriter,
  WriteRefused,
  type LibraryKey,
  type PlannedSource
} from './writer';

/**
 * 1.2.0 (WP21f-1): new books after the switch (arrival batches) and archives (list, extract).
 * 1.4.0 (WP20g): the Calibre import's archives under a book source folder (book_list,
 * book_extract; split sets through 7-Zip).
 * 1.5.0 (WP22b): the English audiobook library (a batch names its library; each library's
 * writer knows only its own folders).
 * 1.6.0 (WP22b follow-up): renameBookFile may move a link from a part folder of its book up into
 * the book's own folder (part folders Audiobookshelf reads as separate items, joined).
 * 1.6.1: also the first link of a book whose audio is all in part folders (its metadata.json
 * marks the book folder).
 * 1.7.0 (disk1-paced-deletes.md, after the NAS stall of 2026-12-01): deletes look at disk1
 * between entries (a running parity check or a slow sync stops the batch; the rest is handed out
 * again) and stop at the batch's bytes; Calibre's trash emptied at that pace (trash.ts: list,
 * delete one entry, remove an emptied old-* folder).
 * 1.8.0 (quarantine-trim.md): the cleanup's quarantine trimmed at that pace (quarantine.ts: list
 * its batch folders, delete one old batch folder).
 */
export const VERSION = '1.10.0';

/** A book archive's listing the server refused as too large (WP20g stop 2). */
const TOO_LARGE = "The archive's list of files is too large to send";
const HEARTBEAT_MS = 30_000;

interface BatchOp {
  id: number;
  /**
   * WP21e-1: folder, link, pdf, metadata (the build). WP21e-2 (the switch): rename (a root
   * folder of media/audiobooks: `src.rel` -> `dst`, `ino` the folder's), from_library (`src.rel`
   * in media/audiobooks/japanese -> `dst` under the torrents' _from-library), inventory (`dst`
   * the file's name), delete (`src.rel` in media/audiobooks/japanese-old; `dir` for a folder).
   */
  kind:
    | 'folder'
    | 'link'
    | 'pdf'
    | 'metadata'
    | 'rename'
    | 'from_library'
    | 'inventory'
    | 'delete'
    // WP21f-2 (library batches): `book` the book folder; replace_metadata (`bytes`, `sha256` the
    // file as read), move_book (`src.rel` -> `dst`, `ino` the folder's), rmdir (`dst`),
    // reader_link (`src` + stat: a reader-written file), rename_file (`src.rel` -> `dst` inside
    // `book`, `ino` the file's).
    | 'replace_metadata'
    | 'move_book'
    | 'rmdir'
    | 'reader_link'
    | 'rename_file'
    // 1.10.0: `book` the book folder, `dst` the file's name in it, `src` + stat its download.
    | 'swap_out'
    | 'swap_in'
    // 1.7.0: Calibre's trash (`trash` names the library and the folder).
    | 'trash_folders'
    | 'trash_list'
    | 'trash_delete'
    | 'trash_rmdir'
    // 1.8.0: the cleanup's quarantine (`quarantine` names the page or the folder).
    | 'quarantine_list'
    | 'quarantine_delete';
  dst: string;
  src: { rel: string; raw: string | null } | null;
  size: number | null;
  mtimeMs: number | null;
  dev: number | null;
  ino: number | null;
  bytes: string | null;
  sha256?: string | null;
  dir?: boolean;
  /** WP21f-1 (arrival batches): the new book's folder and its planned entries. */
  book?: string | null;
  planned?: string[] | null;
  /** WP21f-1 (extract batches): the entry inside the archive (`src` is the archive). */
  entry?: { name: string; size: number; encoding: 'utf8' | 'cp932' } | null;
  /** WP20g (book_list, book_extract): the book source folder, relative to /data/torrents. */
  root?: string | null;
  /** 1.7.0: a Calibre trash operation. */
  trash?: {
    library: string;
    folder?: string | null;
    after?: string | null;
    limit?: number | null;
    name?: string | null;
    ino?: number | null;
    dev?: number | null;
    mtimeMs?: number | null;
    minAgeDays?: number | null;
  } | null;
  /** 1.8.0: a quarantine operation (a page from `after`, or one folder as listed). */
  quarantine?: {
    after?: string | null;
    limit?: number | null;
    name?: string | null;
    ino?: number | null;
    dev?: number | null;
    mtimeMs?: number | null;
    minAgeDays?: number | null;
  } | null;
  /** WP20g: a split set's other volumes (.002 …), each checked unchanged. */
  volumes?:
    | { rel: string; raw: string | null; size: number; mtimeMs: number; dev: number; ino: number }[]
    | null;
}

interface Batch {
  id: number;
  /** WP22b: the audiobook library whose folders the batch writes (absent: japanese). */
  library?: string;
  /** arrival (WP21f-1): a new book's folder, links and metadata; list/extract: archives. */
  kind:
    | 'preflight'
    | 'build'
    | 'switch'
    | 'arrival'
    | 'list'
    | 'extract'
    | 'library_preflight'
    | 'library'
    | 'book_list'
    | 'book_extract'
    | 'trash_list'
    | 'trash_delete'
    | 'quarantine_list'
    | 'quarantine_delete';
  leaseSeconds: number;
  /** 1.7.0: a delete batch's pool, slow mark and the bytes it may free. */
  pace?: { pool: string; slowSyncSeconds: number; maxBytes: number } | null;
  ops: BatchOp[];
}

export interface OpResult {
  id: number;
  ok: boolean;
  problem?: string | null;
  error?: string | null;
  existed?: boolean;
  dev?: number;
  ino?: number;
  sha256?: string;
  freed?: number;
  size?: number;
  absRewrote?: boolean;
  /** WP21f-2 rmdir: whether the folder was removed (false: it held something, kept). */
  removed?: boolean;
  /** list batches: the archive's entries, its names' encoding, or why it can't be read. */
  entries?: ArchiveEntry[];
  /** book_list (1.4.1): the entries left out (not books). */
  others?: number;
  encoding?: 'utf8' | 'cp932';
  listProblem?: string | null;
  bytes?: number;
  /** 1.7.0: a trash listing (`folders` or a page of `trashEntries`), files deleted. */
  folders?: string[];
  trashEntries?: TrashEntry[];
  more?: boolean;
  files?: number;
  /** 1.8.0: a page of the quarantine's batch folders. */
  quarantineFolders?: QuarantineFolder[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class LinkWorker {
  readonly id = `${os.hostname()}`;
  readonly runId = randomUUID();
  /** The writer of the batch being processed (WP22b: one per library). */
  writer: LinkWriter;
  private readonly writers = new Map<LibraryKey, LinkWriter>();
  private stopped = false;
  private info: ProcessInfo | null = null;
  private lastBeat = 0;
  private active = false;
  private pollMs = 15_000;
  private wake: (() => void) | null = null;

  constructor(
    private readonly config: LinkConfig,
    private readonly log: (m: string) => void = (m) => console.log(m),
    private readonly httpFetch: typeof fetch = fetch
  ) {
    this.writer = this.writerFor(undefined);
  }

  /** The writer of a batch's library (an unknown library: none, every operation refused). */
  writerFor(library: string | undefined): LinkWriter {
    const key = (library ?? 'japanese') as LibraryKey;
    if (!Object.prototype.hasOwnProperty.call(LIBRARY_FOLDERS, key))
      throw new WriteRefused(`No such audiobook library: ${String(library)}`);
    let w = this.writers.get(key);
    if (!w) {
      w = new LinkWriter({
        dataDir: this.config.dataDir,
        dirMode: this.config.dirMode,
        fileMode: this.config.fileMode,
        library: key
      });
      this.writers.set(key, w);
    }
    return w;
  }

  stop(): void {
    this.stopped = true;
    this.wake?.();
  }

  /** A line in the sidecar's log. */
  note(m: string): void {
    this.log(m);
  }

  private async server(path: string, body: unknown): Promise<Record<string, unknown>> {
    const res = await this.httpFetch(`${this.config.serverUrl}/api/v1/cleanup-link${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.config.serverTimeoutSeconds * 1000)
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`server answered ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text) as Record<string, unknown>;
  }

  /** What the page shows about this sidecar (and what the preflight goes by). */
  private async describe(): Promise<{ problem: string | null; info: Record<string, unknown> }> {
    this.info ??= await processInfo();
    const t = await fs.lstat(this.writer.torrents).catch(() => null);
    const m = await fs.lstat(this.writer.media).catch(() => null);
    let problem: string | null = null;
    if (!t?.isDirectory()) problem = `The torrents folder is missing: ${this.writer.torrents}`;
    else if (!m?.isDirectory()) problem = `The audiobooks folder is missing: ${this.writer.media}`;
    else if (t.dev !== m.dev)
      problem =
        'The torrents and media/audiobooks are on different filesystems (mount /mnt/disk1/data once)';
    // WP21e-2: the disk's free space, for the deletion's report.
    const free = await fs.statfs(this.writer.media).catch(() => null);
    return {
      problem,
      info: {
        ...this.info,
        freeBytes: free ? Number(free.bavail) * Number(free.bsize) : null,
        dataDir: this.config.dataDir,
        torrentsDev: t?.dev ?? null,
        mediaDev: m?.dev ?? null,
        dirMode: this.config.dirMode.toString(8),
        fileMode: this.config.fileMode.toString(8)
      }
    };
  }

  async heartbeat(): Promise<void> {
    const d = await this.describe();
    const r = await this.server('/heartbeat', {
      sidecarId: this.id,
      runId: this.runId,
      version: VERSION,
      problem: d.problem,
      info: d.info
    });
    this.lastBeat = Date.now();
    this.active = r.active === true;
    if (typeof r.pollSeconds === 'number') this.pollMs = Math.max(250, r.pollSeconds * 1000);
  }

  /** One preflight or build batch: the results in order, a build stopping at its first failure. */
  async process(batch: Batch): Promise<OpResult[]> {
    const results: OpResult[] = [];
    // 1.7.0: Calibre's trash (never an audiobook writer's).
    if (batch.kind === 'trash_list' || batch.kind === 'trash_delete') return this.trashBatch(batch);
    // 1.8.0: the cleanup's quarantine (never an audiobook writer's).
    if (batch.kind === 'quarantine_list' || batch.kind === 'quarantine_delete')
      return this.quarantineBatch(batch);
    // WP22b: the batch's library's writer (the Calibre import's book batches use the default).
    try {
      this.writer = this.writerFor(batch.library);
    } catch (err) {
      return batch.ops.map((op) => ({ id: op.id, ok: false, error: (err as Error).message }));
    }
    if (batch.kind === 'preflight') {
      this.info ??= await processInfo();
      for (const op of batch.ops) {
        if (!op.src) continue;
        const problem = await inspectSource(
          this.writer,
          {
            rel: op.src.rel,
            raw: op.src.raw,
            size: op.size ?? -1,
            mtimeMs: op.mtimeMs ?? -1,
            dev: op.dev ?? -1,
            ino: op.ino ?? -1
          },
          this.info
        );
        results.push({ id: op.id, ok: problem === null, problem });
      }
      return results;
    }
    if (batch.kind === 'list') return this.listBatch(batch);
    if (batch.kind === 'book_list') return this.bookListBatch(batch);
    if (batch.kind === 'book_extract') return this.bookExtractBatch(batch);
    if (batch.kind === 'library_preflight') {
      this.info ??= await processInfo();
      for (const op of batch.ops) {
        const problem = await inspectLibraryOp(
          this.writer,
          {
            kind: op.kind,
            // A rename or replacement inside a book is checked on the book's folder.
            src: ['rename_file', 'replace_metadata', 'swap_out', 'swap_in'].includes(op.kind)
              ? (op.book ?? null)
              : (op.src?.rel ?? null),
            dst: op.dst
          },
          this.info
        );
        results.push({ id: op.id, ok: problem === null, problem });
      }
      return results;
    }
    if (batch.kind === 'library') return this.libraryBatch(batch);
    if (batch.kind === 'arrival' || batch.kind === 'extract') return this.arrivalBatch(batch);
    // 1.7.0: a delete batch larger than this sidecar allows is refused whole.
    const listed = batch.ops
      .filter((o) => o.kind === 'delete' && o.dir !== true)
      .reduce((x, o) => x + Math.max(0, o.size ?? 0), 0);
    if (
      listed > (this.config.deleteMaxBatchBytes ?? 20 * 1024 ** 3) &&
      batch.ops.filter((o) => o.kind === 'delete').length > 1
    )
      return [
        {
          id: batch.ops[0].id,
          ok: false,
          error: `A delete batch of ${listed} bytes is more than this sidecar deletes at once (DELETE_MAX_BATCH_GB)`
        }
      ];
    const deletes = new DeletePace(this, batch);
    for (const op of batch.ops) {
      if (this.stopped) break;
      // 1.7.0: between deleted entries, disk1 is looked at; a running parity check or a slow
      // sync stops the batch (what is left is handed out again once the server's pace allows).
      if (op.kind === 'delete' && (await deletes.stopBefore())) break;
      try {
        if (op.kind === 'folder') {
          const r = await this.writer.makeFolder(op.dst);
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else if (op.kind === 'metadata') {
          const r = await this.writer.writeMetadata(
            op.dst,
            Buffer.from(op.bytes ?? '', 'base64'),
            op.id
          );
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else if (op.kind === 'rename') {
          if (!op.src || op.ino === null) throw new WriteRefused('A rename needs a folder');
          const r = await this.writer.renameRoot(op.src.rel, op.dst, op.ino);
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else if (op.kind === 'from_library') {
          if (!op.src || !op.sha256) throw new WriteRefused('A library-only file needs a source');
          const r = await this.writer.linkToFromLibrary(
            {
              rel: op.src.rel,
              raw: op.src.raw,
              size: op.size ?? -1,
              mtimeMs: op.mtimeMs ?? -1,
              dev: op.dev ?? -1,
              ino: op.ino ?? -1,
              sha256: op.sha256
            },
            op.dst
          );
          results.push({
            id: op.id,
            ok: true,
            existed: r.existed,
            dev: r.dev,
            ino: r.ino,
            sha256: r.sha256
          });
        } else if (op.kind === 'inventory') {
          const r = await this.writer.copyInventory(op.dst, {
            size: op.size ?? -1,
            mtimeMs: op.mtimeMs ?? -1,
            dev: op.dev ?? -1,
            ino: op.ino ?? -1
          });
          results.push({ id: op.id, ok: true, existed: r.existed, size: r.size });
        } else if (op.kind === 'delete') {
          if (!op.src) throw new WriteRefused('A delete needs an entry');
          const r = await this.writer.deleteOld({
            rel: op.src.rel,
            raw: op.src.raw,
            size: op.size ?? -1,
            mtimeMs: op.mtimeMs ?? -1,
            dev: op.dev ?? -1,
            ino: op.ino ?? -1,
            dir: op.dir === true
          });
          results.push({ id: op.id, ok: true, existed: r.existed, freed: r.freed });
          deletes.freed += r.freed;
        } else {
          if (!op.src) throw new WriteRefused('A link needs a source');
          const r = await this.writer.linkFile(
            {
              rel: op.src.rel,
              raw: op.src.raw,
              size: op.size ?? -1,
              mtimeMs: op.mtimeMs ?? -1,
              dev: op.dev ?? -1,
              ino: op.ino ?? -1
            },
            op.dst
          );
          results.push({ id: op.id, ok: true, existed: r.existed, dev: r.dev, ino: r.ino });
        }
      } catch (err) {
        results.push({
          id: op.id,
          ok: false,
          error: `${op.kind} ${op.dst}: ${(err as Error).message}`.slice(0, 500)
        });
        break;
      }
    }
    return results;
  }

  private planned(op: BatchOp): PlannedSource {
    if (!op.src) throw new WriteRefused('A source is needed');
    return {
      rel: op.src.rel,
      raw: op.src.raw,
      size: op.size ?? -1,
      mtimeMs: op.mtimeMs ?? -1,
      dev: op.dev ?? -1,
      ino: op.ino ?? -1
    };
  }

  /** WP21f-1: archives listed (read only): every entry, or why the archive can't be read. */
  private async listBatch(batch: Batch): Promise<OpResult[]> {
    const results: OpResult[] = [];
    for (const op of batch.ops) {
      if (this.stopped) break;
      try {
        const handle = await this.writer.openArchive(this.planned(op));
        try {
          const l = await listArchive(this.config.bsdtar, handle, this.config.archiveCharset);
          results.push({
            id: op.id,
            ok: true,
            entries: l.entries,
            encoding: l.encoding,
            listProblem: l.problem
          });
        } finally {
          await handle.close();
        }
      } catch (err) {
        results.push({
          id: op.id,
          ok: true,
          entries: [],
          listProblem: (err as Error).message.slice(0, 500)
        });
      }
    }
    return results;
  }

  private volumesOf(op: BatchOp): PlannedSource[] {
    return (op.volumes ?? []).map((v) => ({
      rel: v.rel,
      raw: v.raw,
      size: v.size,
      mtimeMs: v.mtimeMs,
      dev: v.dev,
      ino: v.ino
    }));
  }

  /**
   * WP20g: archives of a book source folder listed (read only). A split set (.001) through
   * 7-Zip by its first volume's name, any other archive through bsdtar on a read-only fd.
   */
  private async bookListBatch(batch: Batch): Promise<OpResult[]> {
    const results: OpResult[] = [];
    for (const op of batch.ops) {
      if (this.stopped) break;
      try {
        const root = op.root ?? '';
        const src = this.planned(op);
        if (/\.001$/i.test(src.rel)) {
          const file = await this.writer.bookArchivePath(root, src, this.volumesOf(op));
          const l = await listSevenZip(this.config.sevenZip, file);
          const b = bookEntries(l.entries);
          results.push({
            id: op.id,
            ok: true,
            entries: b.entries,
            others: b.others,
            encoding: l.encoding,
            listProblem: l.problem
          });
          continue;
        }
        const handle = await this.writer.openBookArchive(root, src);
        try {
          const l = await listArchive(this.config.bsdtar, handle, this.config.archiveCharset);
          const b = bookEntries(l.entries);
          results.push({
            id: op.id,
            ok: true,
            entries: b.entries,
            others: b.others,
            encoding: l.encoding,
            listProblem: l.problem
          });
        } finally {
          await handle.close();
        }
      } catch (err) {
        results.push({
          id: op.id,
          ok: true,
          entries: [],
          listProblem: (err as Error).message.slice(0, 500)
        });
      }
    }
    return results;
  }

  /** WP20g: archive entries of a book source folder unpacked; stops at the first failure. */
  private async bookExtractBatch(batch: Batch): Promise<OpResult[]> {
    const results: OpResult[] = [];
    for (const op of batch.ops) {
      if (this.stopped) break;
      try {
        if (!op.entry) throw new WriteRefused('An entry is needed');
        const e = op.entry;
        const src = this.planned(op);
        const split = /\.001$/i.test(src.rel);
        const r = await this.writer.extractBookEntry(
          op.root ?? '',
          src,
          this.volumesOf(op),
          op.dst,
          e.size,
          op.id,
          (h, file) =>
            split
              ? sevenEntryStream(this.config.sevenZip, file, e.name)
              : entryStream(
                  this.config.bsdtar,
                  h,
                  extractArgs(e.name, e.encoding, this.config.archiveCharset)
                )
        );
        results.push({ id: op.id, ok: true, existed: r.existed, bytes: r.bytes });
      } catch (err) {
        results.push({
          id: op.id,
          ok: false,
          error: `${op.kind} ${op.dst}: ${(err as Error).message}`.slice(0, 500)
        });
        break;
      }
    }
    return results;
  }

  /** WP21f-1: a new book's operations, or archive entries unpacked; stops at the first failure. */
  private async arrivalBatch(batch: Batch): Promise<OpResult[]> {
    const results: OpResult[] = [];
    for (const op of batch.ops) {
      if (this.stopped) break;
      try {
        if (batch.kind === 'extract') {
          if (!op.entry) throw new WriteRefused('An entry is needed');
          const e = op.entry;
          const r = await this.writer.extractEntry(this.planned(op), op.dst, e.size, op.id, (h) =>
            entryStream(
              this.config.bsdtar,
              h,
              extractArgs(e.name, e.encoding, this.config.archiveCharset)
            )
          );
          results.push({ id: op.id, ok: true, existed: r.existed, bytes: r.bytes });
          continue;
        }
        const book = op.book ?? '';
        const planned = op.planned ?? [];
        if (op.kind === 'folder') {
          const r = await this.writer.makeArrivalFolder(op.dst, book, planned);
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else if (op.kind === 'metadata') {
          const r = await this.writer.writeArrivalMetadata(
            op.dst,
            Buffer.from(op.bytes ?? '', 'base64'),
            op.id,
            book,
            planned
          );
          results.push({ id: op.id, ok: true, existed: r.existed, absRewrote: r.absRewrote });
        } else if (op.kind === 'link' || op.kind === 'pdf') {
          const r = await this.writer.linkArrival(this.planned(op), op.dst, book, planned);
          results.push({ id: op.id, ok: true, existed: r.existed, dev: r.dev, ino: r.ino });
        } else throw new WriteRefused(`Not an operation of a new book: ${op.kind}`);
      } catch (err) {
        results.push({
          id: op.id,
          ok: false,
          error: `${op.kind} ${op.dst}: ${(err as Error).message}`.slice(0, 500)
        });
        break;
      }
    }
    return results;
  }

  /** WP21f-2: one batch of changes to books in the library, stopping at its first failure. */
  private async libraryBatch(batch: Batch): Promise<OpResult[]> {
    const results: OpResult[] = [];
    for (const op of batch.ops) {
      if (this.stopped) break;
      try {
        const book = op.book ?? '';
        if (op.kind === 'replace_metadata') {
          if (!op.sha256) throw new WriteRefused('A replacement needs the hash of the file read');
          const r = await this.writer.replaceBookMetadata(
            book,
            Buffer.from(op.bytes ?? '', 'base64'),
            op.sha256,
            op.id
          );
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else if (op.kind === 'move_book') {
          if (!op.src || op.ino === null) throw new WriteRefused('A move needs a folder');
          const r = await this.writer.renameBookFolder(op.src.rel, op.dst, op.ino);
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else if (op.kind === 'rmdir') {
          const r = await this.writer.removeEmptyFolder(op.dst);
          results.push({ id: op.id, ok: true, existed: r.existed, removed: r.removed });
        } else if (op.kind === 'reader_link') {
          if (!op.src) throw new WriteRefused('A reader file needs its path');
          const r = await this.writer.linkReaderFile({
            rel: op.src.rel,
            raw: op.src.raw,
            size: op.size ?? -1,
            mtimeMs: op.mtimeMs ?? -1,
            dev: op.dev ?? -1,
            ino: op.ino ?? -1
          });
          results.push({ id: op.id, ok: true, existed: r.existed, dev: r.dev, ino: r.ino });
        } else if (op.kind === 'swap_out' || op.kind === 'swap_in') {
          if (!op.src) throw new WriteRefused('A swap needs its download');
          const src = {
            rel: op.src.rel,
            raw: op.src.raw,
            size: op.size ?? -1,
            mtimeMs: op.mtimeMs ?? -1,
            dev: op.dev ?? -1,
            ino: op.ino ?? -1
          };
          const r =
            op.kind === 'swap_out'
              ? await this.writer.swapOut(book, op.dst, src)
              : await this.writer.swapIn(book, op.dst, src);
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else if (op.kind === 'rename_file') {
          if (!op.src || op.ino === null) throw new WriteRefused('A rename needs a file');
          const r = await this.writer.renameBookFile(book, op.src.rel, op.dst, op.ino);
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else throw new WriteRefused(`Not an operation of the library changes: ${op.kind}`);
      } catch (err) {
        results.push({
          id: op.id,
          ok: false,
          error: `${op.kind} ${op.dst}: ${(err as Error).message}`.slice(0, 500)
        });
        break;
      }
    }
    return results;
  }

  /** 1.7.0: whether deleting must stop now (disk1's state), logged once per batch. */
  async diskStop(pool: string, slowSyncSeconds: number): Promise<string | null> {
    const proc = this.config.procDir ?? (process.env.ZFS_PROC_DIR || '/proc');
    return (await lookAtDisk(proc, pool, slowSyncSeconds)).stop;
  }

  get diskDefaults(): { pool: string; slowSyncSeconds: number } {
    return {
      pool: this.config.diskPool ?? 'disk1',
      slowSyncSeconds: this.config.slowSyncSeconds ?? 5
    };
  }

  /** 1.7.0: Calibre's trash, listed or emptied one entry at a time at disk1's pace. */
  private async trashBatch(batch: Batch): Promise<OpResult[]> {
    const trash = new TrashWriter({
      dataDir: this.config.dataDir,
      booksSubdir: this.config.booksSubdir ?? 'media/books',
      minAgeDays: this.config.trashMinAgeDays ?? 7
    });
    const results: OpResult[] = [];
    const deletes = new DeletePace(this, batch);
    for (const op of batch.ops) {
      if (this.stopped) break;
      const t = op.trash;
      try {
        if (!t) throw new WriteRefused('A trash operation needs its library');
        if (batch.kind === 'trash_list') {
          if (op.kind === 'trash_folders') {
            results.push({ id: op.id, ok: true, folders: await trash.folders(t.library) });
          } else if (op.kind === 'trash_list') {
            if (!t.folder) throw new WriteRefused('A listing needs its folder');
            const r = await trash.list(t.library, t.folder, t.after ?? null, t.limit ?? 500);
            results.push({ id: op.id, ok: true, trashEntries: r.entries, more: r.more });
          } else throw new WriteRefused(`Not a listing: ${op.kind}`);
          continue;
        }
        if (op.kind === 'trash_delete') {
          if (await deletes.stopBefore()) break;
          if (!t.folder || !t.name || typeof t.ino !== 'number' || typeof t.dev !== 'number')
            throw new WriteRefused('A trash entry needs its folder, name, inode and device');
          const r = await trash.deleteEntry(
            t.library,
            t.folder,
            t.name,
            { ino: t.ino, dev: t.dev, mtimeMs: t.mtimeMs ?? -1 },
            t.minAgeDays ?? 0
          );
          deletes.freed += r.freed;
          results.push({ id: op.id, ok: true, existed: r.existed, freed: r.freed, files: r.files });
        } else if (op.kind === 'trash_rmdir') {
          if (!t.folder) throw new WriteRefused('A folder removal needs its folder');
          const r = await trash.removeFolder(t.library, t.folder);
          results.push({ id: op.id, ok: true, existed: r.existed });
        } else throw new WriteRefused(`Not a trash deletion: ${op.kind}`);
      } catch (err) {
        results.push({
          id: op.id,
          ok: false,
          error: `${op.kind} ${t?.folder ?? ''}/${t?.name ?? ''}: ${(err as Error).message}`.slice(
            0,
            500
          )
        });
        break;
      }
    }
    return results;
  }

  /** 1.8.0: the cleanup's quarantine, listed or trimmed one folder at a time at disk1's pace. */
  private async quarantineBatch(batch: Batch): Promise<OpResult[]> {
    const q = new QuarantineWriter({
      dataDir: this.config.dataDir,
      subdir: this.config.quarantineSubdir ?? 'backups/calibre-quarantine',
      minAgeDays: this.config.quarantineMinAgeDays ?? 7
    });
    const results: OpResult[] = [];
    const deletes = new DeletePace(this, batch);
    for (const op of batch.ops) {
      if (this.stopped) break;
      const o = op.quarantine;
      try {
        if (!o) throw new WriteRefused('A quarantine operation needs its folder or page');
        if (batch.kind === 'quarantine_list') {
          if (op.kind !== 'quarantine_list') throw new WriteRefused(`Not a listing: ${op.kind}`);
          const r = await q.list(o.after ?? null, o.limit ?? 100);
          results.push({ id: op.id, ok: true, quarantineFolders: r.folders, more: r.more });
          continue;
        }
        if (op.kind !== 'quarantine_delete')
          throw new WriteRefused(`Not a quarantine deletion: ${op.kind}`);
        if (await deletes.stopBefore()) break;
        if (!o.name || typeof o.ino !== 'number' || typeof o.dev !== 'number')
          throw new WriteRefused('A quarantine folder needs its name, inode and device');
        const r = await q.deleteFolder(
          o.name,
          { ino: o.ino, dev: o.dev, mtimeMs: o.mtimeMs ?? -1 },
          o.minAgeDays ?? 0
        );
        deletes.freed += r.freed;
        results.push({ id: op.id, ok: true, existed: r.existed, freed: r.freed, files: r.files });
      } catch (err) {
        results.push({
          id: op.id,
          ok: false,
          error: `${op.kind} ${o?.name ?? ''}: ${(err as Error).message}`.slice(0, 500)
        });
        break;
      }
    }
    return results;
  }

  /** Reports a batch's results, trying again until the server has them (they are safe to repeat). */
  private async report(batch: Batch, results: OpResult[]): Promise<void> {
    for (let wait = 2000; ; wait = Math.min(wait * 2, 60_000)) {
      try {
        await this.server(`/batches/${batch.id}/report`, { results });
        return;
      } catch (err) {
        const m = (err as Error).message;
        // The server no longer knows the batch (a new plan): nothing to report to.
        if (/answered 4(04|09)/.test(m)) return;
        // Too large for the server: trying again never helps (WP20g stop 2). A book archive's
        // listing is reported as a problem of that archive; anything else is left to its lease.
        if (/answered 413/.test(m)) {
          if (batch.kind === 'book_list' && !results.some((r) => r.listProblem === TOO_LARGE)) {
            results = results.map((r) => ({
              id: r.id,
              ok: true,
              entries: [],
              listProblem: TOO_LARGE
            }));
            continue;
          }
          this.log(`report of batch ${batch.id} is too large for the server; left to its lease`);
          return;
        }
        this.log(`report of batch ${batch.id} failed (${m}); trying again in ${wait / 1000} s`);
        if (this.stopped) return;
        await sleep(wait);
      }
    }
  }

  /** One round: heartbeat when due, then a batch if there is one. True when it did work. */
  async cycle(): Promise<boolean> {
    if (Date.now() - this.lastBeat >= HEARTBEAT_MS || !this.active) await this.heartbeat();
    if (!this.active) return false;
    const r = await this.server('/claim', { sidecarId: this.id });
    const batch = r.batch as Batch | null;
    if (!batch) return false;
    const t = Date.now();
    const results = await this.process(batch);
    await this.report(batch, results);
    const failed = results.filter((x) => !x.ok && batch.kind !== 'preflight').length;
    this.log(
      `${batch.kind} batch ${batch.id}: ${results.length} of ${batch.ops.length} in ${Date.now() - t} ms` +
        (failed ? `, ${failed} failed` : '')
    );
    return true;
  }

  async run(): Promise<void> {
    while (!this.stopped) {
      let worked = false;
      try {
        worked = await this.cycle();
      } catch (err) {
        this.log(`server: ${(err as Error).message}`);
        this.active = false;
        await new Promise<void>((r) => {
          this.wake = r;
          setTimeout(r, 10_000);
        });
        continue;
      }
      if (!worked) {
        await new Promise<void>((r) => {
          this.wake = r;
          setTimeout(r, this.pollMs);
        });
      }
    }
  }
}

/**
 * 1.7.0: a delete batch's own checks between entries: disk1 looked at (at most every 500 ms; a
 * running parity check, a slow or unreadable sync stops), and the bytes freed against the
 * batch's bound. The first entry is always checked.
 */
class DeletePace {
  freed = 0;
  private lookedAt = 0;
  private readonly pool: string;
  private readonly slow: number;
  private readonly maxBytes: number;

  constructor(
    private readonly worker: LinkWorker,
    private readonly batch: Batch
  ) {
    const d = worker.diskDefaults;
    this.pool = batch.pace?.pool ?? d.pool;
    this.slow = batch.pace?.slowSyncSeconds ?? d.slowSyncSeconds;
    this.maxBytes = batch.pace?.maxBytes ?? Number.POSITIVE_INFINITY;
  }

  async stopBefore(): Promise<boolean> {
    if (this.freed >= this.maxBytes) return true;
    const now = Date.now();
    if (this.lookedAt && now - this.lookedAt < 500) return false;
    this.lookedAt = now;
    const why = await this.worker.diskStop(this.pool, this.slow);
    if (why) this.worker.note(`batch ${this.batch.id}: stopped deleting (${why})`);
    return why !== null;
  }
}
