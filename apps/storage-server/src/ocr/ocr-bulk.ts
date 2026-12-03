/**
 * Manga part E: the whole-library run (a card on /cleanup per reader library: Off / On; the
 * status lists the books either way, so the card has no Preview: user 2026-12-02).
 *
 * The books: present, tagged マンガ (the manga method) or 画像のみ (the text-page method; user
 * 2026-12-02: tags only, a book can be read again with another method from its page), whose
 * EPUB counts fewer than settings.pictureBookMaxChars characters, and that have no text from the
 * current pipeline yet. A book whose run at this pipeline failed is listed, not tried again.
 * On queues one book at a time, only while no other job waits or runs on the PC (so it never
 * delays a job you start yourself), inside the time window, unless paused. Preview only lists.
 */
import type Database from 'better-sqlite3';
import { clockNow, hhmm, inWindow } from '../cleanup/audio/arrivals-schedule';
import { catalogTimeZone } from '../catalog/search-sql';
import { PIPELINE_VERSION, type OcrJobService } from './ocr-jobs';
import type { OcrKind } from './ocr-store';

export type BulkMode = 'off' | 'analyse' | 'on';

export interface BulkBook {
  id: string;
  title: string;
  kind: OcrKind;
}

export interface BulkStatus {
  libraryId: string;
  mode: BulkMode;
  paused: boolean;
  window: { from: string; to: string; open: boolean };
  /** Why nothing is being queued now (null: it queues). */
  waiting: string | null;
  counts: { toRead: number; manga: number; other: number; done: number; failed: number };
  running: {
    jobId: number;
    bookId: string;
    title: string;
    progress: number | null;
    stage: string | null;
  } | null;
  /** Seconds of PC time the books left take (by the books read so far, else the settings). */
  secondsLeft: number;
  next: BulkBook[];
  failedBooks: (BulkBook & { error: string | null })[];
}

const LIST = 50;

export class OcrBulk {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Database.Database,
    private readonly ocr: OcrJobService,
    private readonly now: () => number = Date.now,
    private readonly log: (m: string) => void = console.log,
  ) {}

  start(everyMs = 30_000): void {
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch (err) {
        this.log(`OCR whole-library run: ${(err as Error).message}`);
      }
    }, everyMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private row(lib: string) {
    return (
      (this.db.prepare('SELECT * FROM ocr_bulk WHERE library_id = ?').get(lib) as
        | { mode: BulkMode; paused: number; user_id: string | null }
        | undefined) ?? { mode: 'off' as BulkMode, paused: 0, user_id: null }
    );
  }

  setMode(lib: string, mode: BulkMode, userId: string): void {
    if (!this.db.prepare('SELECT 1 FROM libraries WHERE id = ?').get(lib))
      throw new Error('No such library');
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO ocr_bulk (library_id, mode, paused, user_id, on_since, updated_at) VALUES (?, ?, 0, ?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET mode = excluded.mode, user_id = excluded.user_id,
           on_since = CASE WHEN excluded.mode = 'on' THEN COALESCE(ocr_bulk.on_since, excluded.on_since) ELSE NULL END,
           updated_at = excluded.updated_at`,
      )
      .run(lib, mode, userId, mode === 'on' ? now : null, now);
    this.log(`OCR whole-library run of ${lib}: ${mode}`);
    if (mode === 'on') this.tick();
  }

  setPaused(lib: string, paused: boolean): void {
    this.db
      .prepare('UPDATE ocr_bulk SET paused = ?, updated_at = ? WHERE library_id = ?')
      .run(paused ? 1 : 0, this.now(), lib);
    if (!paused) this.tick();
  }

  /** The books of a library still to read, in order (newest added first). */
  private toRead(lib: string, limit: number | null): BulkBook[] {
    const sql = `
      SELECT b.id, b.title,
             CASE WHEN EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
                               WHERE bt.book_id = b.id AND t.name = 'マンガ') THEN 'manga' ELSE 'scan' END AS kind
      FROM books b JOIN char_counts c ON c.book_id = b.id
      WHERE b.library_id = @lib AND c.status = 'ok' AND c.characters < @below
        AND EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
                    WHERE bt.book_id = b.id AND t.name IN ('マンガ', '画像のみ'))
        AND EXISTS (SELECT 1 FROM book_sources s WHERE s.book_id = b.id AND s.missing_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM ocr_files f WHERE f.book_id = b.id AND f.current = 1
                        AND f.pipeline_version >= @pv)
        AND NOT EXISTS (SELECT 1 FROM worker_jobs j WHERE j.book_id = b.id AND j.kind = 'ocr_book'
                        AND (j.state IN ('queued', 'running')
                             OR (j.state = 'failed' AND json_extract(j.params, '$.bulk') = 1
                                 AND json_extract(j.params, '$.pipelineVersion') >= @pv)))
      ORDER BY b.added_at DESC, b.id
      ${limit === null ? '' : 'LIMIT @limit'}`;
    return this.db.prepare(sql).all({
      lib,
      below: this.ocr.settings.get().pictureBookMaxChars,
      pv: PIPELINE_VERSION,
      ...(limit === null ? {} : { limit }),
    }) as BulkBook[];
  }

  private windowOpen(): { from: string; to: string; open: boolean } {
    const s = this.ocr.settings.get();
    if (!s.windowFrom) return { from: '', to: '', open: true };
    const m = clockNow(this.now(), catalogTimeZone()).minutes;
    return {
      from: s.windowFrom,
      to: s.windowTo,
      open: inWindow(m, hhmm(s.windowFrom), hhmm(s.windowTo)),
    };
  }

  private pcBusy(): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM worker_jobs WHERE state IN ('queued', 'running') LIMIT 1`)
      .get();
  }

  /** Why the run waits now, or null when it may queue the next book. */
  private waitReason(lib: string): string | null {
    const r = this.row(lib);
    if (r.mode !== 'on') return 'Off';
    if (r.paused) return 'Paused';
    const w = this.windowOpen();
    if (!w.open) return `Waiting for the time window (${w.from}–${w.to})`;
    if (this.ocr.pcCanRun() === false)
      return 'The PC program cannot read pages yet (node main.js build-ocr)';
    if (this.pcBusy()) return 'Waiting while the PC has other work';
    return null;
  }

  /** Queues the next book of each library that is On, one job at a time across them. */
  tick(): void {
    const libs = this.db
      .prepare(`SELECT library_id, user_id FROM ocr_bulk WHERE mode = 'on' AND paused = 0`)
      .all() as {
      library_id: string;
      user_id: string | null;
    }[];
    for (const { library_id: lib, user_id: user } of libs) {
      if (!user || this.waitReason(lib) !== null) continue;
      const [next] = this.toRead(lib, 1);
      if (!next) continue;
      this.ocr.enqueue(user, next.id, next.kind, true);
      return;
    }
  }

  private secondsPerBook(kind: 'manga' | 'other'): number {
    const s = this.ocr.settings.get();
    // Manga read by a PC program before 1.5.3 (Qwen read every bubble) took 2-4x longer than now.
    const r = this.db
      .prepare(
        `SELECT AVG(json_extract(record, '$.seconds')) AS avg, COUNT(*) AS n FROM (
           SELECT record FROM ocr_files WHERE ${
             kind === 'manga'
               ? "kind = 'manga' AND json_extract(record, '$.pc.worker') NOT IN ('1.5.0', '1.5.1', '1.5.2')"
               : "kind <> 'manga'"
           }
             AND json_extract(record, '$.seconds') > 0 ORDER BY id DESC LIMIT 20)`,
      )
      .get() as { avg: number | null; n: number };
    if (r.n >= 3 && r.avg) return r.avg;
    return kind === 'manga' ? s.mangaSeconds : s.otherBookSeconds;
  }

  status(lib: string): BulkStatus {
    const r = this.row(lib);
    const all = this.toRead(lib, null);
    const manga = all.filter((b) => b.kind === 'manga').length;
    const done = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM ocr_files f JOIN books b ON b.id = f.book_id
           WHERE b.library_id = ? AND f.current = 1 AND f.pipeline_version >= ?`,
        )
        .get(lib, PIPELINE_VERSION) as { n: number }
    ).n;
    const failedBooks = this.db
      .prepare(
        `SELECT b.id, b.title, json_extract(j.params, '$.kind') AS kind, j.error
         FROM worker_jobs j JOIN books b ON b.id = j.book_id
         WHERE b.library_id = ? AND j.kind = 'ocr_book' AND j.state = 'failed'
           AND json_extract(j.params, '$.bulk') = 1 AND json_extract(j.params, '$.pipelineVersion') >= ?
           AND j.id = (SELECT MAX(id) FROM worker_jobs WHERE book_id = j.book_id AND kind = 'ocr_book')
           AND NOT EXISTS (SELECT 1 FROM ocr_files f WHERE f.book_id = b.id AND f.current = 1 AND f.pipeline_version >= ?)
         ORDER BY j.id DESC`,
      )
      .all(lib, PIPELINE_VERSION, PIPELINE_VERSION) as (BulkBook & { error: string | null })[];
    const run = this.db
      .prepare(
        `SELECT j.id AS jobId, j.book_id AS bookId, b.title, j.progress, j.stage
         FROM worker_jobs j JOIN books b ON b.id = j.book_id
         WHERE b.library_id = ? AND j.kind = 'ocr_book' AND j.state IN ('queued', 'running')
           AND json_extract(j.params, '$.bulk') = 1 ORDER BY j.id LIMIT 1`,
      )
      .get(lib) as BulkStatus['running'] | undefined;
    return {
      libraryId: lib,
      mode: r.mode,
      paused: r.paused === 1,
      window: this.windowOpen(),
      waiting: this.waitReason(lib),
      counts: {
        toRead: all.length,
        manga,
        other: all.length - manga,
        done,
        failed: failedBooks.length,
      },
      running: run ?? null,
      secondsLeft: Math.round(
        manga * this.secondsPerBook('manga') + (all.length - manga) * this.secondsPerBook('other'),
      ),
      next: all.slice(0, LIST),
      failedBooks: failedBooks.slice(0, LIST),
    };
  }
}
