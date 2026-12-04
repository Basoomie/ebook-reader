/**
 * Manga part E: the OCR job ('ocr_book') in the GPU worker's queue (subtitle-jobs.ts).
 *
 * One job = one book (decided at stop 0: a later "make the text" on a book page queues the same
 * job). The PC downloads the book's EPUB, extracts its pages in spine order with the page list
 * (manifest), reads them with the pipeline the book's kind gets (measured at stop 1-2, option 2
 * chosen by the user on 2026-12-02), and uploads one JSON result; the server checks it and keeps
 * it (ocr-store.ts).
 *   manga: mokuro (pinned), each bubble read by manga-ocr, Qwen3-VL-8B and PaddleOCR-VL, the
 *          reading most like the others kept (PaddleOCR-VL only on horizontal bubbles),
 *          bubbles in row-by-row order, a vertical "：" read as "…";
 *   scan:  NDLOCR-Lite in its own reading order;
 *   art:   NDLOCR-Lite with the art filters (a line thicker than 15 % of the page, and a
 *          low-confidence line mokuro doesn't also read, are left out).
 * Routes (worker token): GET /worker/jobs/:id/ocr/epub, PUT /worker/jobs/:id/ocr/result.
 *
 * In the queue an OCR job queued by the bulk run (`params.bulk`) goes after every other job;
 * it makes way for read-aloud at once (the PC stops the container and releases it).
 */
import type Database from 'better-sqlite3';
import { getBookFor } from '../catalog/queries';
import { JobRequestError, type SubtitleJobService, type WorkerJob } from '../audio/subtitle-jobs';
import type { OcrSettingsStore } from './ocr-settings';
import { checkUpload, OcrCheckError, type OcrKind, type OcrStore } from './ocr-store';

const KIND = 'ocr_book' as const;

/** The first PC program that runs OCR jobs. */
export const OCR_WORKER_VERSION = '1.5.0';
/** 12b: the first PC program that reads only some pages (a ZIP of pictures). */
export const PAGES_WORKER_VERSION = '1.5.1';
/** The first PC program that reads a book of text pages beside a manga (`lane` 'cpu'). */
export const BESIDE_WORKER_VERSION = '1.5.4';

/**
 * The pipeline per kind, sent with the claim; a change of any value here is a new pipeline (the
 * PC's record names what ran). PIPELINE_VERSION goes up when the server's settings change.
 */
export const PIPELINE_VERSION = 1;
export const PIPELINES: Record<OcrKind, Record<string, unknown>> = {
  manga: {
    engine: 'mokuro-vote',
    mokuro: { version: '0.2.5', detectorInputSize: 1024 },
    mangaOcr: {
      repo: 'kha-white/manga-ocr-base',
      revision: 'aa6573bd10b0d446cbf622e29c3e084914df9741',
    },
    qwen: {
      repo: 'Qwen/Qwen3-VL-8B-Instruct',
      revision: '0c351dd01ed87e9c1b53cbc748cba10e6187ff3b',
      quant: 'nf4',
      // Qwen reads one bubble at a time, and only the horizontal bubbles whose PaddleOCR-VL
      // reading differs from manga-ocr's: everywhere else the vote keeps manga-ocr's reading
      // whatever Qwen reads (measured 2026-12-03 on 6 real manga, 1,101 pages: every page the
      // same as Qwen reading every bubble, 2-4x faster; PC program 1.5.3).
      whereNeeded: true,
      batch: 1,
    },
    paddle: {
      repo: 'PaddlePaddle/PaddleOCR-VL',
      revision: 'dae2996584399c9fb7eabfeecf8acd2c7cae95b7',
      horizontalOnly: true,
    },
    order: 'xycut',
    verticalColonIsEllipsis: true,
  },
  scan: {
    engine: 'ndlocr',
    ndlocr: { version: '2.0.0', commit: '1f3adc7' },
    order: 'ndlocr',
    tcy: true,
  },
  art: {
    engine: 'ndlocr',
    ndlocr: { version: '2.0.0', commit: '1f3adc7' },
    order: 'ndlocr',
    tcy: true,
    // The art filters confirm low-confidence lines with mokuro's reading of the same pages.
    mokuro: { version: '0.2.5', detectorInputSize: 1024 },
    mangaOcr: {
      repo: 'kha-white/manga-ocr-base',
      revision: 'aa6573bd10b0d446cbf622e29c3e084914df9741',
    },
    artFilters: { thickShare: 0.15, lowConfidence: 0.5, confirmWithMokuro: true },
  },
};

export interface OcrJobParams {
  kind: OcrKind;
  bulk: boolean;
  pipelineVersion: number;
  /** 12b: only some pages of a book the import could not identify (no book in the library). */
  mode?: 'pages';
  /** The pages' folder under DATA_DIR/ocr (mode 'pages'). */
  pagesDir?: string;
  /** Who asked for the pages (mode 'pages': `unit-<id>` of the new arrivals). */
  key?: string;
  /** 1.5.4: read beside a manga (the whole-library run's books of text pages). */
  lane?: 'cpu';
}

/** 12b: where a book's page reading stands. */
export type PagesState =
  | { state: 'none' }
  | { state: 'waiting'; jobId: number }
  | { state: 'failed'; jobId: number; error: string | null }
  | { state: 'read'; jobId: number; dir: string };

export interface OcrClaim {
  ocr: {
    kind: OcrKind;
    pipelineVersion: number;
    pipeline: Record<string, unknown>;
    maxPages: number;
  };
}

export class OcrJobService {
  /** The whole-library run (set by the server once both exist). */
  bulk: import('./ocr-bulk').OcrBulk | null = null;

  constructor(
    private readonly db: Database.Database,
    private readonly jobs: SubtitleJobService,
    readonly store: OcrStore,
    readonly settings: OcrSettingsStore,
    private readonly now: () => number = Date.now,
    private readonly log: (m: string) => void = console.log,
  ) {
    this.jobs.registerKind([KIND], {
      claim: (job) => this.prepareClaim(job),
    });
  }

  latest(userId: string, bookId: string): WorkerJob | null {
    return this.jobs.latestForBook(userId, bookId, [KIND]);
  }

  /** Whether the PC's program runs OCR jobs (null: no PC seen yet). */
  pcCanRun(): boolean | null {
    const kinds = this.jobs.claimedKinds();
    return kinds === null ? null : kinds.includes(KIND);
  }

  /** Whether the PC's program reads a book of text pages beside a manga. */
  pcReadsBeside(): boolean {
    const v = this.jobs.workerVersion();
    return !!v && versionAtLeast(v, BESIDE_WORKER_VERSION);
  }

  /**
   * The share of a manga job's time (from its start until now) during which a book of text pages
   * was read beside it (0-1), so the time left can tell a manga read beside a scan (slower) from
   * one read alone.
   */
  besideShare(job: WorkerJob): number {
    const from = job.startedAt;
    const to = this.now();
    if (!from || to <= from) return 0;
    const rows = this.db
      .prepare(
        `SELECT started_at AS s, finished_at AS f FROM worker_jobs
         WHERE kind = ? AND id <> ? AND json_extract(params, '$.lane') = 'cpu'
           AND started_at IS NOT NULL AND started_at < ? AND (finished_at IS NULL OR finished_at > ?)`,
      )
      .all(KIND, job.id, to, from) as { s: number; f: number | null }[];
    let beside = 0;
    for (const r of rows) beside += Math.min(r.f ?? to, to) - Math.max(r.s, from);
    return Math.min(1, Math.max(0, beside / (to - from)));
  }

  /**
   * Queues the OCR of a user's book. `bulk`: queued by the whole-library run (goes last).
   * `lane` 'cpu' (a book of text pages only): read beside the manga being read.
   */
  enqueue(userId: string, bookId: string, kind: OcrKind, bulk = false, lane?: 'cpu'): WorkerJob {
    if (lane && kind !== 'scan') throw new JobRequestError(400, 'bad_kind', 'Only text pages');
    if (!['manga', 'scan', 'art'].includes(kind))
      throw new JobRequestError(400, 'bad_kind', 'Not a kind of book');
    if (!getBookFor(this.db, { id: userId }, bookId))
      throw new JobRequestError(404, 'not_found', 'No such book');
    const busy = this.db
      .prepare(
        `SELECT 1 FROM worker_jobs WHERE book_id = ? AND kind = ? AND state IN ('queued', 'running')`,
      )
      .get(bookId, KIND);
    if (busy) throw new JobRequestError(409, 'busy', 'The text of this book is being read already');
    const params: OcrJobParams = {
      kind,
      bulk,
      pipelineVersion: PIPELINE_VERSION,
      ...(lane ? { lane } : {}),
    };
    const now = this.now();
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO worker_jobs (user_id, book_id, kind, state, params, created_at, updated_at)
           VALUES (?, ?, ?, 'queued', ?, ?, ?)`,
        )
        .run(userId, bookId, KIND, JSON.stringify(params), now, now).lastInsertRowid,
    );
    this.log(
      `GPU worker: OCR (${kind}${bulk ? ', bulk' : ''}${lane ? ', beside a manga' : ''}) queued for book ${bookId} (job ${id})`,
    );
    this.jobs.notify();
    return this.jobs.get(id)!;
  }

  /**
   * 12b: reads some pages of a book that is not in the library yet (the new arrivals' held
   * picture books): kept under DATA_DIR/ocr/pages/<key>/ and read by the text-page method, after
   * every other job. A page reading already waiting for the key is reused.
   */
  async requestPages(key: string, pages: { name: string; data: Buffer }[]): Promise<number> {
    const open = this.db
      .prepare(
        `SELECT id FROM worker_jobs WHERE kind = ? AND book_id IS NULL AND state IN ('queued', 'running')
           AND json_extract(params, '$.key') = ?`,
      )
      .get(KIND, key) as { id: number } | undefined;
    if (open) return open.id;
    const owner = this.db.prepare('SELECT id FROM users ORDER BY created_at, id LIMIT 1').get() as
      | { id: string }
      | undefined;
    if (!owner) throw new JobRequestError(409, 'no_user', 'There is no user to own the job');
    const dir = await this.store.savePages(key, pages);
    const params: OcrJobParams = {
      kind: 'scan',
      bulk: true,
      pipelineVersion: PIPELINE_VERSION,
      mode: 'pages',
      pagesDir: dir,
      key,
    };
    const now = this.now();
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO worker_jobs (user_id, book_id, kind, state, params, created_at, updated_at)
           VALUES (?, NULL, ?, 'queued', ?, ?, ?)`,
        )
        .run(owner.id, KIND, JSON.stringify(params), now, now).lastInsertRowid,
    );
    this.log(`GPU worker: OCR of ${pages.length} pages queued for ${key} (job ${id})`);
    this.jobs.notify();
    return id;
  }

  /** 12b: the latest page reading of a key. */
  pagesState(key: string): PagesState {
    const j = this.db
      .prepare(
        `SELECT id, state, error, params FROM worker_jobs WHERE kind = ? AND book_id IS NULL
           AND json_extract(params, '$.key') = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(KIND, key) as
      | { id: number; state: string; error: string | null; params: string }
      | undefined;
    if (!j) return { state: 'none' };
    if (j.state === 'queued' || j.state === 'running') return { state: 'waiting', jobId: j.id };
    const dir = (JSON.parse(j.params) as OcrJobParams).pagesDir!;
    if (j.state === 'done' && this.store.pagesResult(dir))
      return { state: 'read', jobId: j.id, dir };
    return {
      state: 'failed',
      jobId: j.id,
      error: j.error ?? (j.state === 'cancelled' ? 'Stopped' : null),
    };
  }

  private params(job: WorkerJob): OcrJobParams | null {
    const p = job.params as OcrJobParams | null;
    return p && typeof p.kind === 'string' ? p : null;
  }

  private prepareClaim(job: WorkerJob): { tts: OcrClaim } | { error: string } | { wait: string } {
    const p = this.params(job);
    if (!p) return { error: 'This job has no settings' };
    const v = this.jobs.workerVersion();
    const need = p.mode === 'pages' ? PAGES_WORKER_VERSION : OCR_WORKER_VERSION;
    if (v && !versionAtLeast(v, need)) {
      return { wait: `Waiting for the PC program ${need} or newer` };
    }
    return {
      tts: {
        ocr: {
          ...(p.mode === 'pages' ? { pagesOnly: true } : {}),
          kind: p.kind,
          pipelineVersion: p.pipelineVersion,
          pipeline: this.pipelineOf(p.kind),
          maxPages: this.settings.get().maxPages,
        },
      },
    };
  }

  /** The pipeline sent to the PC. */
  pipelineOf(kind: OcrKind): Record<string, unknown> {
    return PIPELINES[kind];
  }

  /** The running OCR job the PC may read the EPUB of. */
  held(id: number): WorkerJob {
    const job = this.jobs.get(id);
    if (!job || job.kind !== KIND) throw new JobRequestError(404, 'not_found', 'No such job');
    if (job.state !== 'running')
      throw new JobRequestError(409, 'not_running', 'This job is not running');
    if (job.cancelRequested) throw new JobRequestError(409, 'cancelled', 'This job was stopped');
    return job;
  }

  /** The PC's result: checked, kept, the job done. */
  async result(id: number, body: Buffer): Promise<WorkerJob> {
    const job = this.held(id);
    const p = this.params(job)!;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      this.jobs.fail(id, { error: 'The result is not JSON' });
      throw new JobRequestError(400, 'invalid_result', 'The result is not JSON');
    }
    let upload;
    try {
      upload = checkUpload(parsed, this.settings.get().maxPages);
      if (upload.kind !== p.kind)
        throw new OcrCheckError(`The result is for a ${upload.kind}, the job for a ${p.kind}`);
    } catch (err) {
      const msg = (err as Error).message;
      this.jobs.fail(id, { error: `The result was not saved: ${msg}` });
      throw new JobRequestError(400, 'invalid_result', msg);
    }
    this.jobs.holdSaving(id, true);
    try {
      this.jobs.update(id, { stage: 'saving', progress: 0.99 });
      if (p.mode === 'pages') {
        try {
          await this.store.savePagesResult(p.pagesDir!, upload);
        } catch (err) {
          const error = `Could not save the text: ${(err as Error).message}`;
          this.jobs.update(id, {
            state: 'failed',
            error,
            finished_at: this.now(),
            lease_expires_at: null,
          });
          return this.jobs.get(id)!;
        }
        this.jobs.update(id, {
          state: 'done',
          stage: null,
          progress: 1,
          output_rel_path: `ocr/${p.pagesDir}`,
          finished_at: this.now(),
          lease_expires_at: null,
        });
        this.log(`GPU worker: job ${id} read the pages of ${p.key}`);
        return this.jobs.get(id)!;
      }
      let saved;
      try {
        saved = await this.store.save(job.bookId!, upload, {
          jobId: id,
          serverRecord: {
            pipelineVersion: p.pipelineVersion,
            pipeline: this.pipelineOf(p.kind),
            bulk: p.bulk,
            ...(p.lane ? { lane: p.lane } : {}),
            ...(p.kind === 'manga' ? { besideShare: +this.besideShare(job).toFixed(3) } : {}),
          },
        });
      } catch (err) {
        const error = `Could not save the text: ${(err as Error).message}`;
        this.jobs.update(id, {
          state: 'failed',
          error,
          finished_at: this.now(),
          lease_expires_at: null,
        });
        this.log(`GPU worker: job ${id} failed: ${error}`);
        return this.jobs.get(id)!;
      }
      this.jobs.update(id, {
        state: 'done',
        stage: null,
        progress: 1,
        output_rel_path: `ocr/${saved.dir}`,
        finished_at: this.now(),
        lease_expires_at: null,
      });
      this.log(
        `GPU worker: job ${id} saved the text of book ${job.bookId} (${saved.pages} pages, ${saved.charCount} characters)`,
      );
      // The whole-library run queues the next book now, not at its next round: the PC asks again
      // as soon as it has sent this one.
      try {
        this.bulk?.tick();
      } catch (err) {
        this.log(`OCR whole-library run: ${(err as Error).message}`);
      }
      return this.jobs.get(id)!;
    } finally {
      this.jobs.holdSaving(id, false);
    }
  }
}

function versionAtLeast(version: string, min: string): boolean {
  const a = version.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}
