/**
 * Picture reader, package 1: a book's pages for devices, and the library-wide pass that learns
 * which books are picture books (docs/design/picture-reader.md, picture-reader-p1-plan.md).
 *
 * - `list`: a book's page list (book-pages.ts), read on request and kept in CACHE_DIR/pages, one
 *   small file per book, for as long as the book's file keeps its size and modified time.
 * - `picture`: one page's picture, read straight from the EPUB (read-only, through source-fs or
 *   the upload store). The picture is found by the place the list recorded for it, so a request
 *   costs a stat and one read; a file that changed since gives a new list first.
 * - The pass: after each index, every book whose facts are missing (or whose file changed) is
 *   read once, newest first, one book at a time with a pause between books, and its facts kept
 *   in ttsu.db `book_page_facts` (migration 48). It reads the ZIP's directory and the spine
 *   documents only, and stops reading a book once its text passes MAX_RULE_CHARS.
 *
 * Nothing here writes to a library folder, and nothing here touches the character counts.
 */
import fs from 'fs/promises';
import path from 'path';
import type Database from 'better-sqlite3';
import { fileIdentity, type FileIdentity } from '../calibre/file-identity';
import { openSourceFile } from '../calibre/source-fs';
import {
  AFTER_CURSOR,
  addedWindows,
  DOWN_TO_LAST,
  drainWindowsAsync,
  type AddedCursor,
} from '../catalog/added-walk';
import { bookListVersion } from '../catalog/catalog-version';
import { locateCalibreFile } from '../catalog/file-hashes';
import { imageType } from '../catalog/illustrations';
import { getBookFileFor, type BookFileLocation, type CatalogUser } from '../catalog/queries';
import { type ReadOnlyOpener, type ZipEntryInfo, ZipFile } from '../migration/zip-read';
import { readEntryBytes } from '../uploads/epub-meta';
import type { UploadStore } from '../uploads/upload-store';
import {
  type BookPages,
  MAX_RULE_CHARS,
  NotAnEpub,
  PAGE_RULE_VERSION,
  type PageFacts,
  readBookPages,
  type ReadPagesOptions,
  resolveRef,
  type TextBlock,
  textBlocks,
} from './book-pages';

export const PAGES_DIRNAME = 'pages';
/** Largest picture sent as a page (as the page reading and the illustrations). */
export const MAX_PAGE_BYTES = 32 * 1024 * 1024;
/** Books looked for per round of the pass. */
const PASS_BATCH = 50;
/** Page lists kept in memory (each a few tens of KB). */
const LISTS_IN_MEMORY = 8;

export type PageProblem = 'not_found' | 'missing' | 'file_missing' | 'off';

export type PageListAnswer =
  | { status: 'ready'; list: BookPages }
  | { status: 'problem'; problem: PageProblem }
  | { status: 'failed'; message: string };

export type PagePictureAnswer =
  | { ok: true; type: string; data: Buffer }
  | { ok: false; problem: PageProblem | 'changed' | 'no_page' | 'unreadable'; message?: string };

/** One page as a device asks for it: a picture's bytes, or a text page's words. */
export type PageAnswer =
  | { ok: true; kind: 'picture'; type: string; data: Buffer }
  | { ok: true; kind: 'text'; blocks: TextBlock[] }
  | { ok: false; problem: PageProblem | 'changed' | 'no_page' | 'unreadable'; message?: string };

export interface StoredFacts extends PageFacts {
  status: 'ok' | 'error';
  error: string | null;
  readAt: number;
}

export interface PassStatus {
  /** Books with a file the pass can read. */
  total: number;
  /** Of those, books whose facts are known for their file as the index last saw it. */
  read: number;
  /** Books whose file could not be read as an EPUB. */
  failed: number;
  running: boolean;
  /** Whether the pass runs by itself after every index (PAGES_BACKGROUND). */
  background: boolean;
}

export interface PageServiceOptions {
  db: Database.Database;
  cacheDir: string;
  /** The Calibre root while the indexer is on, else null. */
  calibreDir: () => string | null;
  uploads: UploadStore | null;
  /** The pass after each index (off: facts are only learned when a list is asked for). */
  background?: boolean;
  /** Pause between two books of the pass (ms). */
  pauseMs?: number;
  /**
   * The Calibre root on the data disk's own path (CALIBRE_DISK_DIR), read only. The pass reads a
   * book from there when the file is there: the same file, not through the shared folder the
   * server's own database is read through (decisions.md 2026-12-09: reads through it made the
   * server miss its health checks).
   */
  diskDir?: string | null;
  /** The main thread's lag now (ms); the pass waits before a book while it is over `pauseAtLagMs`. */
  lagMs?: () => number;
  pauseAtLagMs?: number;
  /** Books the pass reads at once (default 1: one book's reads at a time on the library's disk). */
  atOnce?: number;
  /**
   * Finds a Calibre book's file (default: locateCalibreFile, which looks a moved folder up in the
   * live metadata.db). The list script passes one that only looks at the stored path.
   */
  locateFile?: typeof locateCalibreFile;
  now?: () => number;
  log?: (message: string) => void;
  logError?: (message: string, err: unknown) => void;
}

interface Source {
  ok: true;
  file: string;
  opener: ReadOnlyOpener;
  identity: FileIdentity;
}

/** Where each picture page's bytes are in the file (server only; never sent). */
type Place = Pick<ZipEntryInfo, 'method' | 'flags' | 'compressedSize' | 'localHeaderOffset'>;

/** A text page: where its document lies, and each picture it shows. */
interface TextPlace {
  doc: Place;
  shows: Place[];
}

interface CachedList {
  rule: number;
  bytes: number;
  mtimeNs: string;
  list: BookPages;
  /** One per page: a picture's place, or a text page's. */
  places: (Place | TextPlace)[];
}

const isTextPlace = (place: Place | TextPlace | undefined): place is TextPlace =>
  !!place && 'doc' in place;

interface PendingRow extends AddedCursor {
  kind: 'calibre' | 'upload';
  sourceKey: string;
}

/** What the index knows of the file: changes when Calibre touches the book or it moves. */
const SQL_SOURCE_KEY =
  "(COALESCE(s.calibre_last_modified, '') || '|' || COALESCE(s.file_size, '') || '|' || " +
  "COALESCE(s.file_path, '') || '|' || COALESCE(s.content_hash, ''))";

const SQL_READABLE = `
  FROM books b INDEXED BY books_added
  CROSS JOIN book_sources s
    ON s.book_id = b.id AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL
       AND s.file_path IS NOT NULL
  JOIN libraries l ON l.id = s.library_id AND l.enabled = 1 AND l.available = 1`;

/** How long the pass waits before it looks at the main thread's lag again. */
const LAG_WAIT_MS = 1000;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class PageService {
  private readonly memory = new Map<string, CachedList>();
  private readonly building = new Map<string, Promise<CachedList>>();
  private readonly now: () => number;
  private running = false;
  private wakeRequested = false;
  private stopped = false;
  private loop: Promise<void> | null = null;
  private passProgress: { done: number; total: number } | null = null;
  /** The book list's version when a pass last found nothing left to read. */
  private settled: string | null = null;

  constructor(private readonly opts: PageServiceOptions) {
    this.now = opts.now ?? Date.now;
  }

  // ------------------------------------------------------------------------------ the file

  private async source(
    user: CatalogUser,
    bookId: string,
  ): Promise<Source | { ok: false; problem: PageProblem }> {
    const location = getBookFileFor(this.opts.db, user, bookId);
    if (!location) return { ok: false, problem: 'not_found' };
    if (location.missing) return { ok: false, problem: 'missing' };
    return this.locate(location);
  }

  private async locate(
    location: BookFileLocation,
    fromDisk = false,
  ): Promise<Source | { ok: false; problem: PageProblem }> {
    let file: string;
    let opener: ReadOnlyOpener;
    if (location.kind === 'upload') {
      const uploads = this.opts.uploads;
      if (!uploads) return { ok: false, problem: 'off' };
      file = uploads.resolve(location.filePath);
      opener = uploads.openFile;
    } else {
      const calibreDir = this.opts.calibreDir();
      if (!calibreDir) return { ok: false, problem: 'off' };
      const found = await (this.opts.locateFile ?? locateCalibreFile)(calibreDir, location);
      if (!found) return { ok: false, problem: 'file_missing' };
      file = found.file;
      opener = openSourceFile;
      // The pass: the same file on the data disk's own path, when it is there.
      const diskDir = fromDisk ? this.opts.diskDir : null;
      if (diskDir) {
        const inside = path.relative(calibreDir, file);
        if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) {
          const onDisk = path.join(diskDir, inside);
          const identity = await fileIdentity(onDisk).catch(() => null);
          if (identity) return { ok: true, file: onDisk, opener, identity };
        }
      }
    }
    const identity = await fileIdentity(file);
    if (!identity) return { ok: false, problem: 'file_missing' };
    return { ok: true, file, opener, identity };
  }

  // -------------------------------------------------------------------------- the page list

  private cacheFile(bookId: string): string {
    return path.join(this.opts.cacheDir, PAGES_DIRNAME, bookId.slice(0, 2), `${bookId}.json`);
  }

  private remember(bookId: string, cached: CachedList): void {
    this.memory.delete(bookId);
    this.memory.set(bookId, cached);
    while (this.memory.size > LISTS_IN_MEMORY) {
      const oldest = this.memory.keys().next().value as string;
      this.memory.delete(oldest);
    }
  }

  private static fits(cached: CachedList | null | undefined, identity: FileIdentity): boolean {
    return (
      !!cached &&
      cached.rule === PAGE_RULE_VERSION &&
      cached.bytes === identity.bytes &&
      cached.mtimeNs === identity.mtimeNs
    );
  }

  /** Reads the EPUB: its pages, facts, and where each page's picture lies in the file. */
  private async readFile(src: Source, options?: ReadPagesOptions): Promise<CachedList> {
    const zip = await ZipFile.open(src.file, src.opener);
    try {
      const list = await readBookPages(zip, options);
      const byName = new Map<string, ZipEntryInfo>();
      for (const e of zip.entries) if (!byName.has(e.name)) byName.set(e.name, e);
      return {
        rule: PAGE_RULE_VERSION,
        bytes: src.identity.bytes,
        mtimeNs: src.identity.mtimeNs,
        list,
        places: list.pages.map((p) => {
          const place = (name: string): Place => {
            const e = byName.get(name)!;
            return {
              method: e.method,
              flags: e.flags,
              compressedSize: e.compressedSize,
              localHeaderOffset: e.localHeaderOffset,
            };
          };
          if (p.kind === 'picture') return place(p.path);
          return { doc: place(p.doc), shows: (p.shows ?? []).map((x) => place(x.path)) };
        }),
      };
    } finally {
      await zip.close();
    }
  }

  private async keepList(bookId: string, made: CachedList): Promise<void> {
    const file = this.cacheFile(bookId);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(made));
    await fs.rename(tmp, file);
  }

  /** The list for the file as it is now: from memory, the cache folder, or the EPUB. */
  private async cached(bookId: string, src: Source): Promise<CachedList> {
    const inMemory = this.memory.get(bookId);
    if (PageService.fits(inMemory, src.identity)) {
      this.remember(bookId, inMemory!);
      return inMemory!;
    }
    const key = `${bookId}|${src.identity.bytes}|${src.identity.mtimeNs}`;
    const under = this.building.get(key);
    if (under) return under;
    const build = (async () => {
      const file = this.cacheFile(bookId);
      let stored: CachedList | null = null;
      try {
        stored = JSON.parse(await fs.readFile(file, 'utf8')) as CachedList;
      } catch {
        stored = null;
      }
      if (PageService.fits(stored, src.identity)) {
        this.remember(bookId, stored!);
        return stored!;
      }
      const made = await this.readFile(src);
      await this.keepList(bookId, made);
      this.remember(bookId, made);
      return made;
    })();
    this.building.set(key, build);
    try {
      return await build;
    } finally {
      this.building.delete(key);
    }
  }

  /** A book's pages. Its facts are kept on the way (a whole read, so they are complete). */
  async list(user: CatalogUser, bookId: string): Promise<PageListAnswer> {
    const src = await this.source(user, bookId);
    if (!src.ok) return { status: 'problem', problem: src.problem };
    try {
      const cached = await this.cached(bookId, src);
      this.keepFacts(bookId, this.sourceKey(bookId), src.identity, cached.list.facts);
      return { status: 'ready', list: cached.list };
    } catch (err) {
      return { status: 'failed', message: (err as Error).message };
    }
  }

  /**
   * One page of the list version the device holds: a picture page's picture, or a text page's
   * words (its lines and where its pictures stand; `shown` asks for one of those pictures).
   */
  async page(
    user: CatalogUser,
    bookId: string,
    version: string,
    n: number,
    shown?: number,
  ): Promise<PageAnswer> {
    const src = await this.source(user, bookId);
    if (!src.ok) return { ok: false, problem: src.problem };
    let cached: CachedList;
    try {
      cached = await this.cached(bookId, src);
    } catch (err) {
      return { ok: false, problem: 'unreadable', message: (err as Error).message };
    }
    if (cached.list.version !== version) return { ok: false, problem: 'changed' };
    const page = cached.list.pages[n];
    const place = cached.places[n];
    if (!page || !place) return { ok: false, problem: 'no_page' };
    const read = (entry: { path: string; crc32: number; bytes: number }, at: Place) =>
      readEntryBytes(
        src.file,
        src.opener,
        { name: entry.path, crc32: entry.crc32, size: entry.bytes, ...at },
        MAX_PAGE_BYTES,
      );
    try {
      if (page.kind === 'picture') {
        if (shown !== undefined || isTextPlace(place)) return { ok: false, problem: 'no_page' };
        return {
          ok: true,
          kind: 'picture',
          type: imageType(page.path),
          data: await read(page, place),
        };
      }
      if (!isTextPlace(place)) return { ok: false, problem: 'no_page' };
      const shows = page.shows ?? [];
      if (shown !== undefined) {
        const picture = shows[shown];
        const at = place.shows[shown];
        if (!picture || !at) return { ok: false, problem: 'no_page' };
        return {
          ok: true,
          kind: 'picture',
          type: imageType(picture.path),
          data: await read(picture, at),
        };
      }
      const markup = (
        await read({ path: page.doc, crc32: page.crc32, bytes: page.bytes }, place.doc)
      ).toString('utf8');
      // The file's own name of each picture, as the list found it (another extension included).
      const stems = new Map<string, number>();
      shows.forEach((x, k) => {
        stems.set(x.path, k);
        const stem = x.path.replace(/\.[^./]+$/, '');
        if (!stems.has(stem)) stems.set(stem, k);
      });
      const blocks = textBlocks(markup, (ref) => {
        const file = resolveRef(page.doc, ref);
        return stems.get(file) ?? stems.get(file.replace(/\.[^./]+$/, ''));
      });
      // Pictures the document shows as a background are named nowhere in it: they come first.
      const behind = Math.min(page.backgrounds ?? 0, shows.length);
      const first: TextBlock[] = [];
      for (let k = shows.length - behind; k < shows.length; k++) first.push({ kind: 'picture', k });
      return { ok: true, kind: 'text', blocks: first.length ? [...first, ...blocks] : blocks };
    } catch (err) {
      return { ok: false, problem: 'unreadable', message: (err as Error).message };
    }
  }

  /** One picture page's picture (the first form of `page`, kept for its callers). */
  async picture(
    user: CatalogUser,
    bookId: string,
    version: string,
    n: number,
  ): Promise<PagePictureAnswer> {
    const answer = await this.page(user, bookId, version, n);
    if (!answer.ok) return answer;
    if (answer.kind !== 'picture') return { ok: false, problem: 'no_page' };
    return { ok: true, type: answer.type, data: answer.data };
  }

  // ------------------------------------------------------------------------------ the facts

  /** What the index knows of a book's file now (the key its facts are kept under). */
  sourceKey(bookId: string): string {
    const row = this.opts.db
      .prepare(
        `SELECT ${SQL_SOURCE_KEY} AS k FROM book_sources s
          WHERE s.book_id = ? AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL`,
      )
      .get(bookId) as { k: string } | undefined;
    return row?.k ?? '';
  }

  private keepFacts(
    bookId: string,
    sourceKey: string,
    identity: FileIdentity | null,
    facts: PageFacts | null,
    error: string | null = null,
  ): void {
    const f = facts;
    this.opts.db
      .prepare(
        `INSERT INTO book_page_facts
           (book_id, rule, source_key, bytes, mtime_ns, status, docs, single_docs, multi_docs,
            text_docs, mixed_docs, empty_docs, picture_pages, chars, pictures_in_file, direction,
            complete, error, read_at)
         VALUES (@bookId, @rule, @sourceKey, @bytes, @mtimeNs, @status, @docs, @singleDocs,
            @multiDocs, @textDocs, @mixedDocs, @emptyDocs, @picturePages, @chars, @picturesInFile,
            @direction, @complete, @error, @readAt)
         ON CONFLICT(book_id) DO UPDATE SET rule = excluded.rule, source_key = excluded.source_key,
           bytes = excluded.bytes, mtime_ns = excluded.mtime_ns, status = excluded.status,
           docs = excluded.docs, single_docs = excluded.single_docs,
           multi_docs = excluded.multi_docs, text_docs = excluded.text_docs,
           mixed_docs = excluded.mixed_docs, empty_docs = excluded.empty_docs, picture_pages = excluded.picture_pages,
           chars = excluded.chars, pictures_in_file = excluded.pictures_in_file,
           direction = excluded.direction, complete = excluded.complete, error = excluded.error,
           read_at = excluded.read_at
         WHERE book_page_facts.rule <> excluded.rule
            OR book_page_facts.source_key <> excluded.source_key
            OR book_page_facts.status <> excluded.status
            OR book_page_facts.complete < excluded.complete
            OR COALESCE(book_page_facts.bytes, -1) <> COALESCE(excluded.bytes, -1)
            OR COALESCE(book_page_facts.mtime_ns, '') <> COALESCE(excluded.mtime_ns, '')`,
      )
      .run({
        bookId,
        rule: PAGE_RULE_VERSION,
        sourceKey,
        bytes: identity?.bytes ?? null,
        mtimeNs: identity?.mtimeNs ?? null,
        status: f ? 'ok' : 'error',
        docs: f?.docs ?? 0,
        singleDocs: f?.singleDocs ?? 0,
        multiDocs: f?.multiDocs ?? 0,
        textDocs: f?.textDocs ?? 0,
        mixedDocs: f?.mixedDocs ?? 0,
        emptyDocs: f?.emptyDocs ?? 0,
        picturePages: f?.picturePages ?? 0,
        chars: f?.chars ?? 0,
        picturesInFile: f?.picturesInFile ?? 0,
        direction: f?.direction ?? null,
        complete: f ? (f.complete ? 1 : 0) : 0,
        error,
        readAt: this.now(),
      });
  }

  /** Whether the pass runs by itself after every index (PAGES_BACKGROUND). */
  get backgroundOn(): boolean {
    return this.opts.background === true;
  }

  /** What the pass (or a list) learned of a book; null when it has not been read. */
  facts(bookId: string): StoredFacts | null {
    const r = this.opts.db
      .prepare(
        `SELECT status, docs, single_docs, multi_docs, text_docs, mixed_docs, empty_docs,
                picture_pages, chars, pictures_in_file, direction, complete, error, read_at
           FROM book_page_facts WHERE book_id = ? AND rule = ?`,
      )
      .get(bookId, PAGE_RULE_VERSION) as
      | {
          status: 'ok' | 'error';
          docs: number;
          single_docs: number;
          multi_docs: number;
          text_docs: number;
          mixed_docs: number;
          empty_docs: number;
          picture_pages: number;
          chars: number;
          pictures_in_file: number;
          direction: 'rtl' | 'ltr' | null;
          complete: number;
          error: string | null;
          read_at: number;
        }
      | undefined;
    if (!r) return null;
    return {
      status: r.status,
      docs: r.docs,
      singleDocs: r.single_docs,
      multiDocs: r.multi_docs,
      textDocs: r.text_docs,
      mixedDocs: r.mixed_docs,
      emptyDocs: r.empty_docs,
      picturePages: r.picture_pages,
      chars: r.chars,
      picturesInFile: r.pictures_in_file,
      direction: r.direction,
      complete: r.complete === 1,
      error: r.error,
      readAt: r.read_at,
    };
  }

  // ------------------------------------------------------------------------------- the pass

  /** The pass looks at books added after this (ttsu.db 50: the newest book when that step ran). */
  private lookSince(): number {
    const row = this.opts.db
      .prepare('SELECT since_added_at AS since FROM page_look_state WHERE id = 1')
      .get() as { since: number } | undefined;
    return row?.since ?? 0;
  }

  /** How many books are listed for the pass (`cli pages want`); part of what a settled pass saw. */
  private wantedCount(): number {
    return (
      this.opts.db.prepare('SELECT COUNT(*) AS n FROM page_look_wanted').get() as { n: number }
    ).n;
  }

  /**
   * The listed books (page_look_wanted) whose facts are missing or older than their file. Looked
   * up by their ids, never by going through the library.
   */
  private pendingWanted(limit: number): PendingRow[] {
    return this.opts.db
      .prepare(
        `SELECT b.id AS bookId, b.added_at AS addedAt, s.kind, ${SQL_SOURCE_KEY} AS sourceKey
           FROM page_look_wanted w
           JOIN books b ON b.id = w.book_id
           JOIN book_sources s
             ON s.book_id = b.id AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL
                AND s.file_path IS NOT NULL
           JOIN libraries l ON l.id = s.library_id AND l.enabled = 1 AND l.available = 1
           LEFT JOIN book_page_facts f ON f.book_id = b.id
          WHERE f.book_id IS NULL OR f.rule <> @rule OR f.source_key <> ${SQL_SOURCE_KEY}
          ORDER BY w.asked_at, b.id LIMIT @limit`,
      )
      .all({ rule: PAGE_RULE_VERSION, limit }) as PendingRow[];
  }

  /**
   * Books added after `lookSince` whose facts are missing or older than their file, newest
   * first. A library that was already here is never gone through (the user's option C).
   */
  private pendingWindows(limit: number, after?: AddedCursor) {
    const query = (window: boolean) =>
      this.opts.db.prepare(
        `SELECT b.id AS bookId, b.added_at AS addedAt, s.kind, ${SQL_SOURCE_KEY} AS sourceKey
         ${SQL_READABLE}
         LEFT JOIN book_page_facts f ON f.book_id = b.id
         WHERE ${AFTER_CURSOR} ${window ? `AND ${DOWN_TO_LAST}` : ''}
           AND b.added_at > @since
           AND (f.book_id IS NULL OR f.rule <> @rule OR f.source_key <> ${SQL_SOURCE_KEY})
         ORDER BY b.added_at DESC, b.id DESC LIMIT @limit`,
      );
    const inWindow = query(true);
    const toEnd = query(false);
    const since = this.lookSince();
    return addedWindows<PendingRow>(this.opts.db, limit, after, (cursor, last, remaining) => {
      // Windows wholly at or before `since` hold nothing for the pass.
      if (cursor.addedAt <= since) return [];
      const params = {
        addedAt: cursor.addedAt,
        bookId: cursor.bookId,
        rule: PAGE_RULE_VERSION,
        since,
        limit: remaining,
      };
      return (
        last
          ? inWindow.all({ ...params, lastAddedAt: last.addedAt, lastBookId: last.bookId })
          : toEnd.all(params)
      ) as PendingRow[];
    });
  }

  /** Reads one book's facts (the pass). A file as last read keeps its facts without a read. */
  async readFacts(bookId: string, sourceKey: string): Promise<'read' | 'kept' | 'failed'> {
    const location = getBookFileFor(this.opts.db, { id: '' } as CatalogUser, bookId);
    const src: Source | { ok: false; problem: PageProblem } =
      !location || location.missing
        ? { ok: false, problem: 'missing' }
        : await this.locate(location, true);
    if (!src.ok) {
      this.keepFacts(bookId, sourceKey, null, null, `The book file was not found (${src.problem})`);
      return 'failed';
    }
    const had = this.opts.db
      .prepare('SELECT rule, bytes, mtime_ns, status FROM book_page_facts WHERE book_id = ?')
      .get(bookId) as
      | { rule: number; bytes: number | null; mtime_ns: string | null; status: string }
      | undefined;
    if (
      had &&
      had.rule === PAGE_RULE_VERSION &&
      had.status === 'ok' &&
      had.bytes === src.identity.bytes &&
      had.mtime_ns === src.identity.mtimeNs
    ) {
      // Calibre touched the book (or moved it); the file is the one already read.
      this.opts.db
        .prepare('UPDATE book_page_facts SET source_key = ? WHERE book_id = ?')
        .run(sourceKey, bookId);
      return 'kept';
    }
    try {
      const made = await this.readFile(src, { stopAfterChars: MAX_RULE_CHARS });
      const { facts } = made.list;
      this.keepFacts(bookId, sourceKey, src.identity, facts);
      // A book that is mostly pictures: its list is kept now, so its first open on a device
      // does not wait for this read. (Read whole: nothing was left out of the list.)
      const pictureDocs = facts.singleDocs + facts.multiDocs;
      if (facts.complete && pictureDocs * 2 >= facts.docs && pictureDocs > 0) {
        await this.keepList(bookId, made).catch((err) =>
          this.opts.logError?.(`Pages: book ${bookId}'s page list could not be kept:`, err),
        );
      }
      return 'read';
    } catch (err) {
      const message = (err as Error).message;
      this.keepFacts(bookId, sourceKey, src.identity, null, message);
      if (!(err instanceof NotAnEpub)) {
        this.opts.logError?.(`Pages: book ${bookId} could not be read:`, err);
      }
      return 'failed';
    }
  }

  /** Starts (or nudges) the pass. Cheap to call often. */
  wake(): void {
    if (!this.opts.background || this.stopped) return;
    if (this.running) {
      this.wakeRequested = true;
      return;
    }
    this.running = true;
    this.loop = this.runPass()
      .then(() => undefined)
      .catch((err) => this.opts.logError?.('Pages: the pass failed:', err))
      .finally(() => {
        this.running = false;
        if (this.wakeRequested && !this.stopped) {
          this.wakeRequested = false;
          this.wake();
        }
      });
  }

  /** Waits while the server's main thread lags (it then has no room for this pass's reads). */
  private async whileLagging(): Promise<void> {
    const limit = this.opts.pauseAtLagMs ?? 0;
    const lag = this.opts.lagMs;
    if (!limit || !lag) return;
    while (!this.stopped && lag() > limit) await delay(LAG_WAIT_MS);
  }

  /**
   * One pass over every book that needs reading. Returns what it did. A pass that found nothing
   * left is not made again until the book list changes (the index wakes it after every poll,
   * and looking through 63,000 books for nothing took 1.3 s of the main thread, in slices).
   */
  async runPass(
    onBook?: (done: number) => void,
  ): Promise<{ read: number; kept: number; failed: number }> {
    const out = { read: 0, kept: 0, failed: 0 };
    const version = `${bookListVersion(this.opts.db)}|${this.wantedCount()}`;
    if (this.settled === version) return out;
    const started = this.now();
    let cursor: AddedCursor | undefined;
    let wantedLeft = true;
    try {
      while (!this.stopped) {
        // The listed books first (by their ids), then the books added since the pass began.
        const listed = wantedLeft ? this.pendingWanted(PASS_BATCH) : [];
        if (listed.length === 0) wantedLeft = false;
        const batch = listed.length
          ? listed
          : await drainWindowsAsync(this.pendingWindows(PASS_BATCH, cursor));
        if (batch.length === 0) {
          this.settled = version;
          break;
        }
        if (!this.passProgress) {
          const before = await this.status();
          this.passProgress = { done: before.read, total: before.total };
        }
        if (!listed.length) {
          const last = batch[batch.length - 1];
          cursor = { addedAt: last.addedAt, bookId: last.bookId };
        }
        const queue = [...batch];
        const worker = async () => {
          while (!this.stopped) {
            const row = queue.shift();
            if (!row) return;
            await this.whileLagging();
            if (this.stopped) return;
            out[await this.readFacts(row.bookId, row.sourceKey)]++;
            if (this.passProgress) this.passProgress.done++;
            onBook?.(out.read + out.kept + out.failed);
            if (this.opts.pauseMs) await delay(this.opts.pauseMs);
          }
        };
        await Promise.all(Array.from({ length: Math.max(1, this.opts.atOnce ?? 1) }, worker));
      }
    } finally {
      this.passProgress = null;
    }
    if (out.read + out.kept + out.failed > 0) {
      const secs = ((this.now() - started) / 1000).toFixed(1);
      this.opts.log?.(
        `Pages: read ${out.read} books` +
          (out.kept ? `, ${out.kept} unchanged files kept their facts` : '') +
          (out.failed ? `, ${out.failed} could not be read` : '') +
          ` in ${secs} s`,
      );
    }
    return out;
  }

  /**
   * How far the pass is: counted a window of the library at a time, with a turn of the event
   * loop between windows (a count over every book in one go would hold the main thread).
   */
  async status(): Promise<PassStatus> {
    const sum = (window: boolean) =>
      this.opts.db.prepare(
        `SELECT COUNT(*) AS total,
                SUM(f.book_id IS NOT NULL AND f.rule = @rule AND f.source_key = ${SQL_SOURCE_KEY})
                  AS read,
                SUM(f.book_id IS NOT NULL AND f.rule = @rule AND f.status = 'error') AS failed
         ${SQL_READABLE}
         LEFT JOIN book_page_facts f ON f.book_id = b.id
         WHERE ${AFTER_CURSOR} ${window ? `AND ${DOWN_TO_LAST}` : ''}`,
      );
    const inWindow = sum(true);
    const toEnd = sum(false);
    type Sum = { total: number; read: number | null; failed: number | null };
    const parts = await drainWindowsAsync(
      addedWindows<Sum>(this.opts.db, Number.MAX_SAFE_INTEGER, undefined, (cursor, last) => {
        const params = { addedAt: cursor.addedAt, bookId: cursor.bookId, rule: PAGE_RULE_VERSION };
        return [
          (last
            ? inWindow.get({ ...params, lastAddedAt: last.addedAt, lastBookId: last.bookId })
            : toEnd.get(params)) as Sum,
        ];
      }),
    );
    const out: PassStatus = {
      total: 0,
      read: 0,
      failed: 0,
      running: this.running,
      background: this.backgroundOn,
    };
    for (const p of parts) {
      out.total += p.total;
      out.read += p.read ?? 0;
      out.failed += p.failed ?? 0;
    }
    return out;
  }

  /** The running pass's count, kept in memory (the stall alert's progress source); else null. */
  progress(): { done: number; total: number } | null {
    return this.passProgress;
  }

  async idle(): Promise<void> {
    while (this.loop) {
      const current = this.loop;
      await current;
      if (this.loop === current) break;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.idle();
  }
}
