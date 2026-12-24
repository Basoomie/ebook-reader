/**
 * Character counts (WP3b, design 4.2 and risk R1). A background pass counts each
 * Calibre EPUB with the reader's own import and counting code (the counter bundle)
 * and stores the result in books.char_count, so the library can show counts, series
 * totals and `chars:` filters. The reader never uses this count: its progress comes
 * from its own in-book count.
 *
 * - Newest books first, one book at a time by default, in separate lower-priority
 *   processes, optionally rate-limited. Resumable: char_counts holds the state.
 * - A book is counted again when its EPUB changes or when the spec changes (counting
 *   rules or import settings). A book whose Calibre key (last_modified, path or size)
 *   changed but whose file is the same one that was counted (same size and modified
 *   time; calibre/file-identity) keeps its count: Calibre bumps last_modified for any
 *   metadata edit and moves the folder on a title or author change
 *   (fix-count-file-identity). Such a confirmation only stats the file.
 * - A book that fails (bad EPUB, missing file, timeout, crash) is recorded as an
 *   error and tried again only when its source or the spec changes, or on
 *   `cli counts retry`. A failure keeps only by the identity of the file it was made from;
 *   a "file missing" failure was made from no file, so a file found later is always counted.
 * - A Calibre source a cleanup re-bound (stage 1's swap or restore, the manga move) has no
 *   meta_hash until its library's index rewrites it; its path may still be the old copy's,
 *   so it waits for that index instead of being recorded as missing.
 * - EPUBs are read through calibre/source-fs (read-only); images are never read.
 *   Nothing is written outside the database.
 */
import type Database from 'better-sqlite3';
import {
  addedWindows,
  AFTER_CURSOR,
  DOWN_TO_LAST,
  drainWindows,
  drainWindowsAsync,
} from '../catalog/added-walk';
import path from 'path';
import { fileIdentity, FileIdentity, sameFile } from '../calibre/file-identity';
import { resolveInside } from '../calibre/source-fs';
import type { UploadStore } from '../uploads/upload-store';
import { noteFiguresWrite } from '../catalog/catalog-version';
import type { CountsConfig } from '../config';
import {
  COUNTER_BUNDLE,
  CounterInfo,
  countImportOptions,
  countSpec,
  readCounterInfo,
  wordSpec,
} from './counter-bundle';
import {
  countSourceKey,
  CountSource,
  getCountRecord,
  PendingCursor,
  SQL_CURRENT,
} from './count-records';
import { CounterStartError, CountOutcome, CountWorker } from './count-worker';
import { BookLanguages, SQL_TEXT_WANTED } from './book-languages';
import { countingWordUnits, SQL_COUNTS_IN_WORDS, wordUnitParams } from './word-units';

export interface CharCountServiceOptions {
  db: Database.Database;
  calibreDir: string;
  config: CountsConfig;
  /** Manga part E: an EPUB counting fewer characters takes its pages' OCR count (settings). */
  ocrBelowChars?: () => number;
  /** The counter bundle; tests pass a stand-in. */
  counterFile?: string;
  /** Uploaded EPUBs (WP7b); without it, uploads are recorded as file_missing. */
  uploads?: UploadStore | null;
  log?: (message: string) => void;
  logError?: (message: string, err?: unknown) => void;
}

const BACKGROUND_BATCH = 200;
/** The import's words for an EPUB whose reading order had no page it could read (before 2026-12-22). */
export const PICTURE_SPINE_ERROR = 'Unable to find valid body content while parsing EPUB';
const PROGRESS_LOG_EVERY = 1000;

export class CharCountService {
  readonly spec: string;
  /**
   * English library part G: the spec of a word count (the character spec plus WORD_COUNT_VERSION);
   * null when the bundle counts no words. Books that count in words (counts/word-units.ts) are
   * counted for both; every other book only for characters, as before.
   */
  readonly wordSpec: string | null;
  readonly counter: CounterInfo;
  private readonly languages: BookLanguages;
  /** Counted books that could not be read again (keepCount), by the source tried. */
  private readonly notReadAgain = new Map<string, string>();
  private readonly db: Database.Database;
  private readonly opts: CharCountServiceOptions;
  private readonly log: (message: string) => void;
  private readonly logError: (message: string, err?: unknown) => void;
  private running = false;
  private stopped = false;
  private wakeRequested = false;
  private loop: Promise<void> | null = null;
  private nextStartAt = 0;
  private workers: CountWorker[] = [];
  private lastProblem: string | null = null;
  private repaired = false;
  private repairedSpine = false;
  /** Books the background pass recorded since start (for logs and tests). */
  processed = 0;

  /** Throws when the counter bundle can't be read: the caller runs without counts. */
  constructor(opts: CharCountServiceOptions) {
    this.opts = opts;
    this.db = opts.db;
    this.log = opts.log ?? console.log;
    this.logError = opts.logError ?? console.error;
    this.counter = readCounterInfo(opts.counterFile ?? COUNTER_BUNDLE);
    this.spec = countSpec(this.counter.version, opts.config);
    this.wordSpec = wordSpec(this.spec, this.counter.wordVersion);
    this.languages = new BookLanguages(this.db, this.wordSpec);
  }

  /**
   * A mark or a setting that decides books' languages or units changed: the Library follows at
   * once, also while a long counting pass is running.
   */
  languagesChanged(): void {
    void this.languages
      .refresh(() => this.stopped)
      .then(() => this.wake())
      .catch((err) => this.logError('Book languages: not brought up to date:', err));
  }

  /**
   * Books whose count is missing or out of date, newest first, starting after
   * `after` (keyset paging, so a full pass reads each book once). Failed counts with
   * an unchanged source and spec are not pending.
   */
  pending(limit: number, after?: PendingCursor): (CountSource & PendingCursor)[] {
    return drainWindows(this.pendingWindows(limit, after));
  }

  /**
   * The same books, a window of the newest-first walk at a time with a turn of the event loop
   * between windows (catalog/added-walk.ts; the server's stalls, part 6, 2026-11-30: with
   * nothing to count the query walked every book at once, 0.46-0.85 s on the NAS after every
   * index).
   */
  pendingAsync(limit: number, after?: PendingCursor): Promise<(CountSource & PendingCursor)[]> {
    return drainWindowsAsync(this.pendingWindows(limit, after));
  }

  /**
   * A word book is pending too while its words aren't current (another word spec, or a count
   * without one), and a book whose text has to be read for its language; the character count is
   * made again with them, by the same import, to the same value.
   */
  private pendingWindows(limit: number, after: PendingCursor | undefined) {
    const units = {
      ...wordUnitParams(countingWordUnits(this.db)),
      wordSpec: this.wordSpec,
      spec: this.spec,
    };
    // Same plan as the thumbnail pass: walk books_added in order and stop at `limit`.
    const query = (window: boolean) =>
      this.db.prepare(
        `SELECT b.id AS book_id, b.added_at, s.kind, l.folder, s.file_path, s.file_size,
                s.calibre_last_modified,
                ${SQL_COUNTS_IN_WORDS} AS words, ${SQL_TEXT_WANTED} AS text
           FROM books b INDEXED BY books_added
           CROSS JOIN book_sources s
             ON s.book_id = b.id AND s.kind IN ('calibre', 'upload') AND s.missing_at IS NULL
           JOIN libraries l ON l.id = s.library_id AND l.enabled = 1 AND l.available = 1
           LEFT JOIN char_counts c ON c.book_id = b.id
          WHERE s.file_path IS NOT NULL
            AND (s.kind = 'upload' OR s.meta_hash IS NOT NULL)
            AND ${AFTER_CURSOR} ${window ? `AND ${DOWN_TO_LAST}` : ''}
            AND (NOT ${SQL_CURRENT}
                 OR ${SQL_TEXT_WANTED}
                 OR (@wordSpec IS NOT NULL AND ${SQL_COUNTS_IN_WORDS}
                     AND (c.word_spec IS NOT @wordSpec
                          OR (c.status = 'ok' AND b.word_count IS NULL))))
          ORDER BY b.added_at DESC, b.id DESC LIMIT @limit`,
      );
    const inWindow = query(true);
    const toEnd = query(false);
    return addedWindows(this.db, limit, after, (cursor, last, remaining) =>
      (
        (last
          ? inWindow.all({
              ...cursor,
              lastAddedAt: last.addedAt,
              lastBookId: last.bookId,
              ...units,
              limit: remaining,
            })
          : toEnd.all({
              ...cursor,
              ...units,
              limit: remaining,
            })) as {
          book_id: string;
          added_at: number;
          kind: 'calibre' | 'upload';
          folder: string;
          file_path: string;
          file_size: number | null;
          calibre_last_modified: number | null;
          words: number;
          text: number | null;
        }[]
      ).map((r) => ({
        bookId: r.book_id,
        addedAt: r.added_at,
        kind: r.kind,
        libraryFolder: r.folder,
        filePath: r.file_path,
        fileSize: r.file_size,
        lastModified: r.calibre_last_modified,
        ...(r.words === 1 && this.wordSpec !== null ? { words: true } : {}),
        ...(r.text === 1 ? { text: true } : {}),
      })),
    );
  }

  /** Starts (or nudges) the background pass. Cheap to call often. */
  wake(): void {
    if (!this.opts.config.background || this.stopped) return;
    if (this.running) {
      this.wakeRequested = true;
      return;
    }
    this.running = true;
    this.loop = this.runBackground()
      .catch((err) => this.logError('Character counts: background pass failed:', err))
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

  /** Stops the pass and the counter processes (a count in progress is dropped). */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const worker of this.workers) worker.close();
    await this.idle();
  }

  private async waitForSlot(): Promise<void> {
    const perMinute = this.opts.config.perMinute;
    if (perMinute <= 0) return;
    const now = Date.now();
    const start = Math.max(now, this.nextStartAt);
    this.nextStartAt = start + 60_000 / perMinute;
    if (start > now) await new Promise((r) => setTimeout(r, start - now));
  }

  /** Logs a pass-stopping problem once until it changes (the pass retries on every wake). */
  private reportProblem(message: string): void {
    if (message === this.lastProblem) return;
    this.lastProblem = message;
    this.logError(`Character counts: ${message}`);
  }

  /**
   * Once per process: forgets the "file missing" failures that carry a file's identity. Only
   * versions before 2026-11-28 made them (record() stores no identity for a missing file): a
   * file found later was taken for the one the failure was made from, so those books were
   * never tried again (the manga move's books: their new copy's path came with the index).
   */
  private repairMissingFailures(): void {
    if (this.repaired) return;
    this.repaired = true;
    const n = this.db
      .prepare(
        `DELETE FROM char_counts WHERE status = 'error' AND error_code = 'file_missing'
           AND file_bytes IS NOT NULL`,
      )
      .run().changes;
    if (n > 0) {
      noteFiguresWrite(this.db);
      this.log(
        `Character counts: ${n} "file missing" failures for files that are there will be counted again`,
      );
    }
  }

  /**
   * Once per process: forgets the failures "Unable to find valid body content" that an older
   * counter build made. They are the publishers' picture-only EPUBs whose reading order lists
   * the pictures themselves (epub-import.md "Books whose reading order is their pictures",
   * 2026-12-22): the reader reads them since, but a failure is retried only when the file or the
   * rules change, so 809 japanese-library books and 6 of manga-library kept "the count failed"
   * and the manga move held them for good (2026-12-23). A failure the current build makes again
   * is kept: it is never retried in a loop.
   */
  private repairPictureSpineFailures(): void {
    if (this.repairedSpine) return;
    this.repairedSpine = true;
    const n = this.db
      .prepare(`DELETE FROM char_counts WHERE status = 'error' AND error LIKE ? AND build IS NOT ?`)
      .run(`${PICTURE_SPINE_ERROR}%`, this.counter.build).changes;
    if (n > 0) {
      noteFiguresWrite(this.db);
      this.log(
        `Character counts: ${n} picture-only books an older counter could not read will be counted again`,
      );
    }
  }

  private async runBackground(): Promise<void> {
    const config = this.opts.config;
    this.repairMissingFailures();
    this.repairPictureSpineFailures();
    const options = countImportOptions(config);
    this.workers = Array.from(
      { length: config.concurrency },
      () =>
        new CountWorker({
          counterFile: this.counter.file,
          expectedVersion: this.counter.version,
          maxMemoryMb: config.maxMemoryMb,
          nice: config.nice,
          booksPerProcess: config.booksPerProcess,
          timeoutMs: config.timeoutSeconds * 1000,
          startTimeoutMs: config.startTimeoutSeconds * 1000,
          log: this.log,
        }),
    );
    const started = Date.now();
    // Shared by the worker loops below; `halt` pauses the pass (a server-side problem).
    const pass = {
      counted: 0,
      failed: 0,
      confirmed: 0,
      consecutiveFailures: 0,
      halt: null as string | null,
    };
    let cursor: PendingCursor | undefined;
    await this.languages.refresh(() => this.stopped);
    try {
      while (!this.stopped && !pass.halt) {
        const batch = await this.pendingAsync(BACKGROUND_BATCH, cursor);
        if (batch.length === 0) break;
        const last = batch[batch.length - 1];
        cursor = { addedAt: last.addedAt, bookId: last.bookId };
        const before = this.processed;
        const confirmedBefore = pass.confirmed;
        const queue = [...batch];
        await Promise.all(
          this.workers.map(async (worker) => {
            while (!this.stopped && !pass.halt) {
              const src = queue.shift();
              if (!src) return;
              if (this.notReadAgain.get(src.bookId) === countSourceKey(src)) {
                this.processed++;
                continue;
              }
              // The same file as the one counted: keep the count (no counter, no slot).
              const identity = await this.identityOf(src);
              if (identity && this.keepIfUnchanged(src, identity)) {
                pass.confirmed++;
                this.processed++;
                continue;
              }
              await this.waitForSlot();
              if (this.stopped || pass.halt) return;
              let outcome: CountOutcome;
              try {
                outcome = await this.countOne(worker, src, options);
              } catch (err) {
                if (!(err instanceof CounterStartError)) throw err;
                pass.halt = `the counter cannot start, counting paused until the next poll: ${err.message}`;
                return;
              }
              if (isStopped(outcome)) return;
              if (outcome.ok || !this.keepCount(src)) this.record(src, outcome, identity);
              this.processed++;
              if (outcome.ok) {
                pass.counted++;
                pass.consecutiveFailures = 0;
                this.lastProblem = null;
              } else {
                pass.failed++;
                if (outcome.code === 'timeout' || outcome.code === 'crashed') {
                  pass.consecutiveFailures++;
                  if (pass.consecutiveFailures >= config.maxConsecutiveFailures) {
                    pass.halt =
                      `${pass.consecutiveFailures} books in a row timed out or crashed the ` +
                      `counter (last: ${outcome.message}); counting paused until the next poll`;
                  }
                } else {
                  pass.consecutiveFailures = 0;
                }
              }
              const done = pass.counted + pass.failed;
              if (done % PROGRESS_LOG_EVERY === 0) {
                this.log(`Character counts: ${done} books so far this pass`);
              }
            }
          }),
        );
        if (pass.confirmed > confirmedBefore) noteFiguresWrite(this.db);
        // A batch that recorded nothing (every write failed) must not spin.
        if (this.processed === before) break;
      }
    } finally {
      for (const worker of this.workers) worker.close();
      this.workers = [];
    }
    if (pass.halt) this.reportProblem(pass.halt);
    if (pass.counted + pass.failed + pass.confirmed > 0) {
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      this.log(
        `Character counts: counted ${pass.counted}` +
          (pass.failed ? `, ${pass.failed} failed` : '') +
          (pass.confirmed ? `, ${pass.confirmed} unchanged files kept their count` : '') +
          ` in ${secs} s`,
      );
    }
  }

  /** The EPUB's full path. Throws for a path outside its folder or without uploads. */
  private sourceFile(src: CountSource): string {
    if (src.kind === 'upload') {
      if (!this.opts.uploads) throw new Error('uploads are not available');
      return this.opts.uploads.resolve(src.filePath);
    }
    return resolveInside(path.join(this.opts.calibreDir, src.libraryFolder), src.filePath);
  }

  /** The Calibre EPUB's size and modified time (stat only); null for uploads or no file. */
  private async identityOf(src: CountSource): Promise<FileIdentity | null> {
    if (src.kind !== 'calibre') return null;
    try {
      return await fileIdentity(this.sourceFile(src));
    } catch {
      return null;
    }
  }

  /**
   * When the book's last count (or failure) under the current spec was made from this
   * same file: records the new Calibre key with the file's identity and keeps the result.
   */
  private keepIfUnchanged(src: CountSource, identity: FileIdentity): boolean {
    const previous = getCountRecord(this.db, src.bookId);
    if (!previous || previous.spec !== this.spec) return false;
    // A word book keeps only a result that has its words (part G).
    if (src.words && previous.wordSpec !== this.wordSpec) return false;
    if (src.text && previous.textLanguage === null) return false;
    const stored = { bytes: previous.fileBytes, mtimeNs: previous.fileMtimeNs };
    if (previous.status === 'error') {
      // A failure was made from the file it names, never from one found there later: "older
      // than the result" (sameFile without an identity) proves nothing for it.
      if (previous.errorCode === 'file_missing') return false;
      if (stored.bytes === null || stored.mtimeNs === null) return false;
    }
    if (!sameFile(identity, stored, previous.countedAt)) return false;
    this.db
      .prepare(
        `UPDATE char_counts SET source_key = ?, file_bytes = ?, file_mtime_ns = ?
          WHERE book_id = ?`,
      )
      .run(countSourceKey(src), identity.bytes, identity.mtimeNs, src.bookId);
    this.languages.refreshBook(src.bookId);
    return true;
  }

  /** Throws only CounterStartError. */
  private countOne(
    worker: CountWorker,
    src: CountSource,
    options: ReturnType<typeof countImportOptions>,
  ): Promise<CountOutcome> {
    let file: string;
    try {
      file = this.sourceFile(src);
    } catch (err) {
      // A stored path that would leave the library folder: never opened.
      return Promise.resolve({
        ok: false,
        code: 'file_missing',
        message: (err as Error).message,
        durationMs: 0,
      });
    }
    return worker.count(file, options, this.asksWords(src) ? { words: true } : {});
  }

  /** A book read for its language gets its words with it: it may turn out to count in them. */
  private asksWords(src: CountSource): boolean {
    return this.wordSpec !== null && !!(src.words || src.text);
  }

  /**
   * A book read again only for its language or its words, and the read failed (a slow disk, a
   * file away for a moment): its count stays as it is, and it is tried again after a restart.
   * Without this a failed read took a counted book's length away (found 2026-12-23).
   */
  private keepCount(src: CountSource): boolean {
    if (!src.text && !src.words) return false;
    const key = countSourceKey(src);
    const previous = getCountRecord(this.db, src.bookId);
    if (previous?.status !== 'ok' || previous.spec !== this.spec || previous.sourceKey !== key) {
      return false;
    }
    this.notReadAgain.set(src.bookId, key);
    return true;
  }

  /** Stores one outcome and updates books.char_count in the same transaction. */
  private record(
    src: CountSource,
    outcome: RecordedOutcome,
    identity: FileIdentity | null = null,
  ): void {
    const key = countSourceKey(src);
    const previous = getCountRecord(this.db, src.bookId);
    const attempts = outcome.ok
      ? 0
      : (previous?.status === 'error' && previous.sourceKey === key && previous.spec === this.spec
          ? previous.attempts
          : 0) + 1;
    const characters = outcome.ok ? outcome.characters : null;
    const missing = !outcome.ok && outcome.code === 'file_missing';
    // Part G: the words asked for (or the failure) under the word spec; otherwise none.
    const askedWords = this.asksWords(src);
    const words = askedWords && outcome.ok ? (outcome.words ?? null) : null;
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO char_counts (book_id, status, source_key, spec, characters, build,
             attempts, error_code, error, duration_ms, bytes_read, counted_at, file_bytes,
             file_mtime_ns, words, word_spec, text_language)
           VALUES (@bookId, @status, @key, @spec, @characters, @build, @attempts, @errorCode,
             @error, @durationMs, @bytesRead, @now, @fileBytes, @fileMtimeNs, @words, @wordSpec, @text)
           ON CONFLICT(book_id) DO UPDATE SET status = excluded.status,
             source_key = excluded.source_key, spec = excluded.spec,
             characters = excluded.characters, build = excluded.build,
             attempts = excluded.attempts, error_code = excluded.error_code,
             error = excluded.error, duration_ms = excluded.duration_ms,
             bytes_read = excluded.bytes_read, counted_at = excluded.counted_at,
             file_bytes = excluded.file_bytes, file_mtime_ns = excluded.file_mtime_ns,
             words = excluded.words, word_spec = excluded.word_spec,
             text_language = excluded.text_language`,
        )
        .run({
          bookId: src.bookId,
          status: outcome.ok ? 'ok' : 'error',
          key,
          spec: this.spec,
          characters,
          build: this.counter.build,
          attempts,
          errorCode: outcome.ok ? null : outcome.code,
          error: outcome.ok ? null : outcome.message,
          durationMs: outcome.durationMs,
          bytesRead: outcome.ok ? outcome.bytesRead : null,
          now: Date.now(),
          // A missing file's failure was made from no file (see keepIfUnchanged).
          fileBytes: missing ? null : (identity?.bytes ?? null),
          fileMtimeNs: missing ? null : (identity?.mtimeNs ?? null),
          words,
          wordSpec: askedWords && (outcome.ok ? words !== null : true) ? this.wordSpec : null,
          text: outcome.ok ? (outcome.text ?? '') : null,
        });
      // Manga part E (ocr/ocr-store.ts): an EPUB with (almost) no text takes its pages' OCR count, marked.
      this.db
        .prepare(
          `UPDATE books SET
             char_count = CASE WHEN @c < @below AND o.n IS NOT NULL THEN o.n ELSE @c END,
             char_count_ocr = CASE WHEN @c < @below AND o.n IS NOT NULL THEN 1 ELSE 0 END
           FROM (SELECT (SELECT char_count FROM ocr_files WHERE book_id = @id AND current = 1) AS n) AS o
           WHERE books.id = @id`,
        )
        .run({ c: characters, id: src.bookId, below: this.opts.ocrBelowChars?.() ?? 1 });
      // Its language, and its words when it counts in them (books.word_count: a word book's only).
      this.languages.refreshBook(src.bookId);
    })();
    noteFiguresWrite(this.db);
  }
}

type StoppedOutcome = Extract<CountOutcome, { code: 'stopped' }>;
type RecordedOutcome = Exclude<CountOutcome, StoppedOutcome>;

function isStopped(outcome: CountOutcome): outcome is StoppedOutcome {
  return !outcome.ok && outcome.code === 'stopped';
}
