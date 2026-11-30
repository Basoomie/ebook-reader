/**
 * Cover thumbnails (design doc 4.2). Generated once from Calibre's cover.jpg
 * and cached on the SSD under CACHE_DIR/thumbs. Grids and collages use only
 * these.
 *
 * - Background pass: newest books first, one cover at a time by default and
 *   rate-limited, so the HDD array is never hammered. Resumable: the
 *   thumbnails table holds the state.
 * - On request: a thumbnail that isn't made yet is generated right away.
 * - Regenerated when the book's cover source changes (Calibre bumps
 *   last_modified on a cover change; verified with Calibre 7.1) or when
 *   THUMB_SPEC changes. When only the Calibre key changed (last_modified for any
 *   metadata edit, the folder on a title or author change) and cover.jpg is the same
 *   file (size and modified time; calibre/file-identity), the thumbnail is kept and only
 *   its key updated (fix-count-file-identity).
 *
 * Never writes anywhere but CACHE_DIR/thumbs. Covers are read through
 * calibre/source-fs (read-only). Uploaded books (WP7b) take their cover image from
 * the EPUB itself, read through the upload store (read-only).
 */
import type Database from 'better-sqlite3';
import { createHash, randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { fileIdentity, FileIdentity, sameFile } from '../calibre/file-identity';
import { readSourceFile, resolveInside, statFile } from '../calibre/source-fs';
import { readEpubCover } from '../uploads/epub-meta';
import type { UploadStore } from '../uploads/upload-store';

// Keep libvips light on the NAS: one worker thread, no operation cache.
sharp.concurrency(1);
sharp.cache(false);

/**
 * The thumbnail format. Changing any value means bumping `version`: every
 * thumbnail is then regenerated in the background (old ones keep being served
 * until replaced).
 */
export const THUMB_SPEC = { version: 1, width: 320, height: 480, quality: 75 } as const;

export const THUMBS_DIRNAME = 'thumbs';

export function thumbnailFile(cacheDir: string, bookId: string): string {
  return path.join(cacheDir, THUMBS_DIRNAME, bookId.slice(0, 2), `${bookId}.webp`);
}

export interface CoverSource {
  bookId: string;
  kind: 'calibre' | 'upload';
  libraryFolder: string;
  /** Calibre's book folder; null for an upload. */
  calibrePath: string | null;
  /** An upload's SHA-256 (WP7b); null for Calibre books. */
  contentHash: string | null;
  /** An upload's stored path (relative to DATA_DIR/.uploads). */
  filePath: string | null;
  hasCover: boolean;
  lastModified: number | null;
}

/**
 * Calibre books: last_modified | book folder | has_cover. Uploads (no folder, never
 * change): | upload:<sha256> | has_cover. Calibre keys are the same as before WP7b.
 */
export function sourceKey(
  src: Pick<CoverSource, 'lastModified' | 'calibrePath' | 'hasCover'> & {
    contentHash?: string | null;
  },
) {
  const where = src.calibrePath ?? `upload:${src.contentHash ?? ''}`;
  return `${src.lastModified ?? ''}|${where}|${src.hasCover ? 1 : 0}`;
}

/** Short version tag for thumbnail URLs (?v=): changes whenever the thumbnail would. */
export function thumbnailVersion(key: string, spec: number = THUMB_SPEC.version): string {
  return createHash('sha1').update(`${spec}|${key}`).digest('hex').slice(0, 12);
}

/** Same as sourceKey(), in SQL, over book_sources aliased as `s`. */
const SQL_SOURCE_KEY =
  "(COALESCE(s.calibre_last_modified, '') || '|' || " +
  "COALESCE(s.calibre_path, 'upload:' || COALESCE(s.content_hash, '')) || '|' || s.has_cover)";

const SQL_COVER_SOURCES = `
  SELECT b.id AS book_id, s.kind, l.folder, s.calibre_path, s.content_hash, s.file_path,
         s.has_cover, s.calibre_last_modified
  FROM books b
  JOIN book_sources s
    ON s.book_id = b.id AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL
  JOIN libraries l ON l.id = s.library_id AND l.enabled = 1 AND l.available = 1`;

interface CoverSourceRow {
  book_id: string;
  kind: 'calibre' | 'upload';
  folder: string;
  calibre_path: string | null;
  content_hash: string | null;
  file_path: string | null;
  has_cover: number;
  calibre_last_modified: number | null;
}

function toCoverSource(r: CoverSourceRow): CoverSource {
  return {
    bookId: r.book_id,
    kind: r.kind,
    libraryFolder: r.folder,
    calibrePath: r.calibre_path,
    contentHash: r.content_hash,
    filePath: r.file_path,
    hasCover: r.has_cover === 1,
    lastModified: r.calibre_last_modified,
  };
}

export type ThumbnailStatus = 'ok' | 'none' | 'error';

export interface ThumbnailRecord {
  bookId: string;
  status: ThumbnailStatus;
  sourceKey: string;
  spec: number;
  width: number | null;
  height: number | null;
  bytes: number | null;
  attempts: number;
  error: string | null;
  generatedAt: number;
  /** cover.jpg's identity when the thumbnail was made (migration 17; null before it). */
  coverBytes: number | null;
  coverMtimeNs: string | null;
}

interface ThumbnailRow {
  book_id: string;
  status: ThumbnailStatus;
  source_key: string;
  spec: number;
  width: number | null;
  height: number | null;
  bytes: number | null;
  attempts: number;
  error: string | null;
  generated_at: number;
  cover_bytes: number | null;
  cover_mtime_ns: string | null;
}

function toRecord(r: ThumbnailRow): ThumbnailRecord {
  return {
    bookId: r.book_id,
    status: r.status,
    sourceKey: r.source_key,
    spec: r.spec,
    width: r.width,
    height: r.height,
    bytes: r.bytes,
    attempts: r.attempts,
    error: r.error,
    generatedAt: r.generated_at,
    coverBytes: r.cover_bytes,
    coverMtimeNs: r.cover_mtime_ns,
  };
}

export function getThumbnailRecord(db: Database.Database, bookId: string): ThumbnailRecord | null {
  const row = db.prepare('SELECT * FROM thumbnails WHERE book_id = ?').get(bookId) as
    | ThumbnailRow
    | undefined;
  return row ? toRecord(row) : null;
}

export type RebuildScope = { all: true } | { bookId: string } | { libraryId: string };

/** Forgets thumbnails so the background pass makes them again (files are overwritten then). */
export function forgetThumbnails(db: Database.Database, scope: RebuildScope): number {
  if ('all' in scope) return db.prepare('DELETE FROM thumbnails').run().changes;
  if ('bookId' in scope) {
    return db.prepare('DELETE FROM thumbnails WHERE book_id = ?').run(scope.bookId).changes;
  }
  return db
    .prepare('DELETE FROM thumbnails WHERE book_id IN (SELECT id FROM books WHERE library_id = ?)')
    .run(scope.libraryId).changes;
}

export interface ThumbnailServiceOptions {
  db: Database.Database;
  calibreDir: string;
  cacheDir: string;
  concurrency: number;
  /** Background rate limit; 0 = none. On-demand requests are not rate-limited. */
  perSecond: number;
  background: boolean;
  /** Uploaded EPUBs (WP7b); without it, uploads get no thumbnail (recorded as an error). */
  uploads?: UploadStore | null;
  log?: (message: string) => void;
  logError?: (message: string, err: unknown) => void;
}

export interface ThumbnailResult {
  record: ThumbnailRecord;
  /** The WebP file when status is 'ok'. */
  file: string | null;
}

export type OriginalCover =
  | { status: 'ok'; data: Buffer; type: string }
  | { status: 'none' }
  | { status: 'error'; error: string };

/** Image formats served as a full-size cover (others are reported as unreadable). */
const COVER_TYPES: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

function coverError(src: CoverSource, err: unknown): string {
  return (err as NodeJS.ErrnoException).code === 'ENOENT'
    ? src.kind === 'upload'
      ? 'the uploaded file is missing'
      : 'cover.jpg is missing although Calibre lists a cover'
    : `cover could not be read: ${(err as Error).message}`;
}

const BACKGROUND_BATCH = 200;
/** Books of the newest-first walk read per step when looking for pending thumbnails. */
const PENDING_WINDOW = 2000;

/** Position in the newest-first walk of the background pass. */
export interface PendingCursor {
  addedAt: number;
  bookId: string;
}

export class ThumbnailService {
  private readonly db: Database.Database;
  private readonly opts: ThumbnailServiceOptions;
  private readonly log: (message: string) => void;
  private readonly logError: (message: string, err: unknown) => void;
  private readonly inflight = new Map<string, Promise<ThumbnailResult | null>>();
  private running = false;
  private stopped = false;
  private wakeRequested = false;
  private loop: Promise<void> | null = null;
  private nextStartAt = 0;
  /** Thumbnails made by the background pass since start (for logs and tests). */
  generated = 0;

  constructor(opts: ThumbnailServiceOptions) {
    this.opts = opts;
    this.db = opts.db;
    this.log = opts.log ?? console.log;
    this.logError = opts.logError ?? console.error;
  }

  /**
   * Books with a cover whose thumbnail is missing or out of date, newest first,
   * starting after `after` (keyset paging, so a full pass reads each book once).
   * Books without a cover need no background work: a request for one answers
   * "no cover" on the spot.
   */
  pending(limit: number, after?: PendingCursor): (CoverSource & PendingCursor)[] {
    const it = this.pendingWindows(limit, after);
    let r = it.next();
    while (!r.done) r = it.next();
    return r.value;
  }

  /**
   * The same books, read a window of PENDING_WINDOW books of the newest-first walk at a time
   * with a turn of the event loop between windows (the server's stalls, part 5, 2026-11-30:
   * with nothing pending the query walked all 78,000 books at once, 0.36-0.64 s on the NAS).
   */
  async pendingAsync(
    limit: number,
    after?: PendingCursor,
  ): Promise<(CoverSource & PendingCursor)[]> {
    const it = this.pendingWindows(limit, after);
    let r = it.next();
    while (!r.done) {
      await new Promise<void>((res) => setImmediate(res));
      r = it.next();
    }
    return r.value;
  }

  /**
   * Consecutive windows of books_added after the cursor: each window's matches in the walk's
   * order, so the windows together give exactly the matches of one walk, cut at `limit`.
   */
  private *pendingWindows(
    limit: number,
    after?: PendingCursor,
  ): Generator<void, (CoverSource & PendingCursor)[]> {
    let cursor = after ?? { addedAt: Number.MAX_SAFE_INTEGER, bookId: '￿' };
    // The last book of the window starting after the cursor (none: the walk's end is in it).
    const edge = this.db.prepare(
      `SELECT added_at AS addedAt, id AS bookId FROM books INDEXED BY books_added
       WHERE added_at < ? OR (added_at = ? AND id < ?)
       ORDER BY added_at DESC, id DESC LIMIT 1 OFFSET ${PENDING_WINDOW - 1}`,
    );
    // `books` drives the join so the scan walks books_added in order and stops at
    // `limit` matches, instead of sorting every book on each call.
    const matches = (floor: boolean) =>
      this.db.prepare(
        `SELECT b.id AS book_id, b.added_at, s.kind, l.folder, s.calibre_path, s.content_hash,
                s.file_path, s.has_cover, s.calibre_last_modified
         FROM books b INDEXED BY books_added
         CROSS JOIN book_sources s
           ON s.book_id = b.id AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL
         JOIN libraries l ON l.id = s.library_id AND l.enabled = 1 AND l.available = 1
         LEFT JOIN thumbnails t ON t.book_id = b.id
         WHERE s.has_cover = 1
           AND (b.added_at < ? OR (b.added_at = ? AND b.id < ?))
           ${floor ? 'AND (b.added_at > ? OR (b.added_at = ? AND b.id >= ?))' : ''}
           AND (t.book_id IS NULL OR t.spec <> ? OR t.source_key <> ${SQL_SOURCE_KEY})
         ORDER BY b.added_at DESC, b.id DESC LIMIT ?`,
      );
    const inWindow = matches(true);
    const toEnd = matches(false);
    const out: (CoverSource & PendingCursor)[] = [];
    for (;;) {
      const last = edge.get(cursor.addedAt, cursor.addedAt, cursor.bookId) as
        | PendingCursor
        | undefined;
      const rows = (
        last
          ? inWindow.all(
              cursor.addedAt,
              cursor.addedAt,
              cursor.bookId,
              last.addedAt,
              last.addedAt,
              last.bookId,
              THUMB_SPEC.version,
              limit - out.length,
            )
          : toEnd.all(
              cursor.addedAt,
              cursor.addedAt,
              cursor.bookId,
              THUMB_SPEC.version,
              limit - out.length,
            )
      ) as (CoverSourceRow & { added_at: number })[];
      for (const r of rows) out.push({ ...toCoverSource(r), addedAt: r.added_at });
      if (!last || out.length >= limit) return out;
      cursor = last;
      yield;
    }
  }

  coverSource(bookId: string): CoverSource | null {
    const row = this.db.prepare(`${SQL_COVER_SOURCES} WHERE b.id = ?`).get(bookId) as
      | CoverSourceRow
      | undefined;
    return row ? toCoverSource(row) : null;
  }

  /**
   * The current thumbnail for a book, generating it first if needed.
   * null when the book is unknown, missing, or in a disabled library.
   */
  async ensure(bookId: string): Promise<ThumbnailResult | null> {
    const src = this.coverSource(bookId);
    if (!src) return null;
    const record = getThumbnailRecord(this.db, bookId);
    if (record && record.spec === THUMB_SPEC.version && record.sourceKey === sourceKey(src)) {
      if (record.status !== 'ok') return { record, file: null };
      const file = thumbnailFile(this.opts.cacheDir, bookId);
      if (await fileExists(file)) return { record, file };
      // The cache was cleared: make it again.
    }
    return this.generateOnce(src);
  }

  private generateOnce(src: CoverSource): Promise<ThumbnailResult | null> {
    const existing = this.inflight.get(src.bookId);
    if (existing) return existing;
    const p = this.generate(src).finally(() => this.inflight.delete(src.bookId));
    this.inflight.set(src.bookId, p);
    return p;
  }

  /** A Calibre book's cover.jpg (full path). */
  private coverFile(src: CoverSource): string {
    const libraryDir = path.join(this.opts.calibreDir, src.libraryFolder);
    return resolveInside(libraryDir, `${src.calibrePath}/cover.jpg`);
  }

  /** cover.jpg's size and modified time (stat only); null for uploads or no cover file. */
  private async coverIdentity(src: CoverSource): Promise<FileIdentity | null> {
    if (src.kind !== 'calibre' || !src.hasCover || !src.calibrePath) return null;
    try {
      return await fileIdentity(this.coverFile(src));
    } catch {
      return null;
    }
  }

  /**
   * When the book's thumbnail was made from this same cover.jpg (current spec, file still
   * in the cache): records the new key with the cover's identity and keeps the thumbnail.
   * null when it has to be made again.
   */
  private async keepIfUnchanged(
    src: CoverSource,
    identity: FileIdentity | null,
  ): Promise<ThumbnailResult | null> {
    if (!identity) return null;
    const previous = getThumbnailRecord(this.db, src.bookId);
    if (!previous || previous.status !== 'ok' || previous.spec !== THUMB_SPEC.version) return null;
    const stored = { bytes: previous.coverBytes, mtimeNs: previous.coverMtimeNs };
    if (!sameFile(identity, stored, previous.generatedAt)) return null;
    const file = thumbnailFile(this.opts.cacheDir, src.bookId);
    if (!(await fileExists(file))) return null;
    this.db
      .prepare(
        'UPDATE thumbnails SET source_key = ?, cover_bytes = ?, cover_mtime_ns = ? WHERE book_id = ?',
      )
      .run(sourceKey(src), identity.bytes, identity.mtimeNs, src.bookId);
    return { record: getThumbnailRecord(this.db, src.bookId)!, file };
  }

  /** Reads the cover, writes the WebP and records the outcome. Never throws for a bad cover. */
  async generate(src: CoverSource): Promise<ThumbnailResult> {
    const identity = await this.coverIdentity(src);
    const kept = await this.keepIfUnchanged(src, identity);
    if (kept) return kept;
    return this.make(src, identity);
  }

  private async make(src: CoverSource, identity: FileIdentity | null): Promise<ThumbnailResult> {
    const key = sourceKey(src);
    const now = Date.now();
    const previous = getThumbnailRecord(this.db, src.bookId);
    let record: ThumbnailRecord;
    let file: string | null = null;

    if (!src.hasCover) {
      record = this.save(src.bookId, { status: 'none', key, now, attempts: 0 });
    } else {
      try {
        const input = await this.readCover(src);
        const { data, info } = await sharp(input, { failOn: 'error' })
          .rotate()
          .resize({
            width: THUMB_SPEC.width,
            height: THUMB_SPEC.height,
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: THUMB_SPEC.quality })
          .toBuffer({ resolveWithObject: true });
        file = thumbnailFile(this.opts.cacheDir, src.bookId);
        await writeAtomic(file, data);
        record = this.save(src.bookId, {
          status: 'ok',
          key,
          now,
          attempts: 0,
          width: info.width,
          height: info.height,
          bytes: data.length,
          coverBytes: identity?.bytes,
          coverMtimeNs: identity?.mtimeNs,
        });
      } catch (err) {
        record = this.save(src.bookId, {
          status: 'error',
          key,
          now,
          attempts: (previous?.sourceKey === key ? previous.attempts : 0) + 1,
          error: coverError(src, err),
        });
        file = null;
      }
    }
    return { record, file };
  }

  /**
   * The book's full-size cover image as stored (the book page's Download menu), not the
   * thumbnail. Read-only and not cached. null when the book is unknown, missing, or in a
   * disabled library.
   */
  async original(bookId: string): Promise<OriginalCover | null> {
    const src = this.coverSource(bookId);
    if (!src) return null;
    if (!src.hasCover) return { status: 'none' };
    try {
      const data = await this.readCover(src);
      // The header alone: the image's real format, whatever its file is called.
      const { format } = await sharp(data).metadata();
      const type = format ? COVER_TYPES[format] : undefined;
      if (!type) throw new Error(`unsupported image format (${format ?? 'unknown'})`);
      return { status: 'ok', data, type };
    } catch (err) {
      return { status: 'error', error: coverError(src, err) };
    }
  }

  /**
   * The full-size cover for the library's bulk downloads: a Calibre book's cover.jpg as a
   * file (stat only; the caller streams it read-only), an uploaded book's image read
   * from its EPUB. null when the book is unknown, has no cover or it can't be found.
   */
  async coverForDownload(
    bookId: string,
  ): Promise<
    | { kind: 'file'; file: string; size: number }
    | { kind: 'data'; data: Buffer; type: string }
    | null
  > {
    const src = this.coverSource(bookId);
    if (!src || !src.hasCover) return null;
    if (src.kind === 'calibre') {
      if (!src.calibrePath) return null;
      const file = this.coverFile(src);
      const st = await statFile(file);
      return st ? { kind: 'file', file, size: st.size } : null;
    }
    const cover = await this.original(bookId);
    return cover?.status === 'ok' ? { kind: 'data', data: cover.data, type: cover.type } : null;
  }

  /** The cover image's bytes: Calibre's cover.jpg, or the image inside an uploaded EPUB. */
  private async readCover(src: CoverSource): Promise<Buffer> {
    if (src.kind === 'upload') {
      const store = this.opts.uploads;
      if (!store || !src.filePath) throw new Error('uploads are not available');
      const cover = await readEpubCover(store.resolve(src.filePath), store.openFile);
      if (!cover) throw new Error('the EPUB has no cover image');
      return cover;
    }
    return readSourceFile(this.coverFile(src));
  }

  private save(
    bookId: string,
    v: {
      status: ThumbnailStatus;
      key: string;
      now: number;
      attempts: number;
      width?: number;
      height?: number;
      bytes?: number;
      error?: string;
      coverBytes?: number;
      coverMtimeNs?: string;
    },
  ): ThumbnailRecord {
    this.db
      .prepare(
        `INSERT INTO thumbnails (book_id, status, source_key, spec, width, height, bytes,
           attempts, error, generated_at, cover_bytes, cover_mtime_ns)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(book_id) DO UPDATE SET status = excluded.status,
           source_key = excluded.source_key, spec = excluded.spec, width = excluded.width,
           height = excluded.height, bytes = excluded.bytes, attempts = excluded.attempts,
           error = excluded.error, generated_at = excluded.generated_at,
           cover_bytes = excluded.cover_bytes, cover_mtime_ns = excluded.cover_mtime_ns`,
      )
      .run(
        bookId,
        v.status,
        v.key,
        THUMB_SPEC.version,
        v.width ?? null,
        v.height ?? null,
        v.bytes ?? null,
        v.attempts,
        v.error ?? null,
        v.now,
        v.coverBytes ?? null,
        v.coverMtimeNs ?? null,
      );
    return getThumbnailRecord(this.db, bookId)!;
  }

  /** Starts (or nudges) the background pass. Cheap to call often. */
  wake(): void {
    if (!this.opts.background || this.stopped) return;
    if (this.running) {
      this.wakeRequested = true;
      return;
    }
    this.running = true;
    this.loop = this.runBackground()
      .catch((err) => this.logError('Thumbnails: background pass failed:', err))
      .finally(() => {
        this.running = false;
        if (this.wakeRequested && !this.stopped) {
          this.wakeRequested = false;
          this.wake();
        }
      });
  }

  /** Resolves when the current background pass (if any) has finished. */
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

  private async waitForSlot(): Promise<void> {
    const perSecond = this.opts.perSecond;
    if (perSecond <= 0) return;
    const now = Date.now();
    const start = Math.max(now, this.nextStartAt);
    this.nextStartAt = start + 1000 / perSecond;
    if (start > now) await new Promise((r) => setTimeout(r, start - now));
  }

  private async runBackground(): Promise<void> {
    let made = 0;
    let kept = 0;
    const started = Date.now();
    let cursor: PendingCursor | undefined;
    while (!this.stopped) {
      const batch = await this.pendingAsync(BACKGROUND_BATCH, cursor);
      if (batch.length === 0) break;
      const last = batch[batch.length - 1];
      cursor = { addedAt: last.addedAt, bookId: last.bookId };
      const before = this.generated;
      const queue = [...batch];
      const workers = Array.from({ length: this.opts.concurrency }, async () => {
        while (!this.stopped) {
          const src = queue.shift();
          if (!src) return;
          // The same cover as the one made: keep the thumbnail (stat only, no slot).
          if (!this.inflight.has(src.bookId)) {
            const identity = await this.coverIdentity(src);
            if (await this.keepIfUnchanged(src, identity)) {
              this.generated++;
              kept++;
              continue;
            }
          }
          await this.waitForSlot();
          if (this.stopped) return;
          await this.generateOnce(src);
          this.generated++;
          made++;
        }
      });
      await Promise.all(workers);
      // A batch that made no progress (every write failed) must not spin.
      if (this.generated === before) break;
    }
    if (made + kept > 0) {
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      this.log(
        `Thumbnails: made ${made}` +
          (kept ? `, ${kept} unchanged covers kept their thumbnail` : '') +
          ` in ${secs} s`,
      );
    }
  }
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}
