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
}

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

  /** Queues the OCR of a user's book. `bulk`: queued by the whole-library run (goes last). */
  enqueue(userId: string, bookId: string, kind: OcrKind, bulk = false): WorkerJob {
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
    const params: OcrJobParams = { kind, bulk, pipelineVersion: PIPELINE_VERSION };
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
      `GPU worker: OCR (${kind}${bulk ? ', bulk' : ''}) queued for book ${bookId} (job ${id})`,
    );
    this.jobs.notify();
    return this.jobs.get(id)!;
  }

  private params(job: WorkerJob): OcrJobParams | null {
    const p = job.params as OcrJobParams | null;
    return p && typeof p.kind === 'string' ? p : null;
  }

  private prepareClaim(job: WorkerJob): { tts: OcrClaim } | { error: string } | { wait: string } {
    const p = this.params(job);
    if (!p) return { error: 'This job has no settings' };
    const v = this.jobs.workerVersion();
    if (v && !versionAtLeast(v, OCR_WORKER_VERSION)) {
      return { wait: `Waiting for the PC program ${OCR_WORKER_VERSION} or newer` };
    }
    return {
      tts: {
        ocr: {
          kind: p.kind,
          pipelineVersion: p.pipelineVersion,
          pipeline: PIPELINES[p.kind],
          maxPages: this.settings.get().maxPages,
        },
      },
    };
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
      let saved;
      try {
        saved = await this.store.save(job.bookId!, upload, {
          jobId: id,
          serverRecord: {
            pipelineVersion: p.pipelineVersion,
            pipeline: PIPELINES[p.kind],
            bulk: p.bulk,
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
