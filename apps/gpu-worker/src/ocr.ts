/**
 * Manga part E (1.5.0): the OCR job ('ocr_book'): the text of an image-only book's pages.
 *
 *   1. a fresh folder `<workDir>\job-<id>\`; the book's EPUB from /worker/jobs/:id/ocr/epub;
 *   2. its pages in reading order with their page list (ocr/pages.py, in the NDLOCR image);
 *   3. the pipeline the server names for the book's kind (option 2, chosen by the user):
 *        manga: `book.py mokuro` then `book.py vote` (ttsu-ocr, GPU);
 *        scan:  NDLOCR-Lite then `book.py ndl scan` (CPU);
 *        art:   `book.py mokuro`, NDLOCR-Lite, `book.py ndl art` (the art filters);
 *   4. one JSON result (the `.mokuro`-shaped text, NDLOCR's own lines, the page list and the
 *      record of what ran) uploaded to /worker/jobs/:id/ocr/result.
 * Each container is named ttsu-ocr-<id>; Stop, read-aloud (yield) and a step with no progress
 * for ocrStepMaxMinutes kill it. A yield gives the job back (it starts again later). The job
 * folder is always removed by the worker.
 */
import { spawn } from 'child_process';
import fsp from 'fs/promises';
import path from 'path';
import { type ClaimedJob, ServerApi, type Stage } from './api';
import type { WorkerSettings } from './config';
import type { Logger } from './log';
import { runDocker, Tail } from './subplz';

export class OcrStopped extends Error {
  constructor(readonly why: 'cancel' | 'yield') {
    super(why === 'cancel' ? 'Stopped' : 'Made way for read-aloud');
  }
}

/**
 * 1.10.1: the page listing program the job runs, as the container sees it. The program's own copy
 * (`ocr/pages.py` beside the app, put there by every install) is copied into the job's folder,
 * so a newer listing needs no new image in any Windows account; without that copy the one built
 * into the image is used, as before.
 */
export async function stagePagesProgram(
  jobDir: string,
  appDir: string = __dirname,
): Promise<string> {
  try {
    await fsp.copyFile(path.join(appDir, 'ocr', 'pages.py'), path.join(jobDir, 'pages.py'));
    return '/work/pages.py';
  } catch {
    return '/opt/ttsu/pages.py';
  }
}

export function ocrContainerName(jobId: number): string {
  return `ttsu-ocr-${jobId}`;
}

interface StepResult {
  code: number | null;
  tail: string;
  stopped: 'cancel' | 'yield' | 'timeout' | null;
}

/** One container run; `@@ {json}` lines are progress. */
class OcrStep {
  readonly done: Promise<StepResult>;
  stopped: StepResult['stopped'] = null;
  private last = Date.now();

  constructor(
    private readonly s: WorkerSettings,
    private readonly jobId: number,
    args: string[],
    onProgress: (p: { step: string; done: number; total: number }) => void,
  ) {
    const tail = new Tail(40);
    const child = spawn(s.dockerPath, [...s.dockerPrefixArgs, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let buf = '';
    child.stdout!.on('data', (c: Buffer) => {
      const text = c.toString('utf8');
      tail.push(text);
      this.last = Date.now();
      buf += text;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const l of lines) {
        if (!l.startsWith('@@ ')) continue;
        try {
          onProgress(JSON.parse(l.slice(3)));
        } catch {
          // Not progress.
        }
      }
    });
    child.stderr!.on('data', (c: Buffer) => {
      tail.push(c.toString('utf8'));
      this.last = Date.now();
    });
    const limit = s.ocrStepMaxMinutes * 60_000;
    const timer = setInterval(
      () => {
        if (Date.now() - this.last > limit) void this.stop('timeout');
      },
      Math.min(30_000, Math.max(50, limit / 4)),
    );
    this.done = new Promise((resolve) => {
      let settled = false;
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        resolve({ code, tail: tail.text(), stopped: this.stopped });
      };
      child.on('error', (err) => {
        tail.push(`\n${err.message}\n`);
        finish(-1);
      });
      child.on('close', (code) => finish(code));
    });
    this.kill = () => {
      setTimeout(() => child.kill(), 15_000).unref();
    };
  }

  private kill: () => void;

  async stop(why: 'cancel' | 'yield' | 'timeout'): Promise<void> {
    if (this.stopped) return;
    this.stopped = why;
    await runDocker(
      this.s.dockerPath,
      [...this.s.dockerPrefixArgs, 'kill', ocrContainerName(this.jobId)],
      60_000,
    ).catch(() => undefined);
    this.kill();
  }
}

/** The docker arguments of one step (the job folder at /work, models at /models and /fast). */
export function ocrArgs(
  s: WorkerSettings,
  jobId: number,
  jobDir: string,
  image: string,
  gpu: boolean,
  env: Record<string, string>,
  args: string[],
  entrypoint?: string,
): string[] {
  return [
    'run',
    '--rm',
    ...(gpu ? ['--gpus', 'all'] : ['--cpus', String(s.ndlocrCpus)]),
    '--name',
    ocrContainerName(jobId),
    '-v',
    `${jobDir}:/work`,
    '-v',
    `${s.ocrModelsDir}:/models`,
    ...(gpu ? ['-v', `${s.ocrFastVolume}:/fast:ro`] : []),
    ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    ...(entrypoint ? ['--entrypoint', entrypoint] : []),
    image,
    ...args,
  ];
}

/** How much of the whole job each step is (manga: the readers take the most). */
const WEIGHTS: Record<string, Record<string, [number, number]>> = {
  manga: { mokuro: [0.05, 0.25], qwen: [0.25, 0.8], paddle: [0.8, 0.97] },
  scan: { ndlocr: [0.05, 0.9], convert: [0.9, 0.97] },
  art: { mokuro: [0.05, 0.3], ndlocr: [0.3, 0.9], convert: [0.9, 0.97] },
};

const STEP_WORDS: Record<string, string> = {
  pages: 'Taking out the pages',
  mokuro: 'Finding the text on the pages',
  qwen: 'Reading the speech bubbles again (1 of 2)',
  paddle: 'Reading the speech bubbles again (2 of 2)',
  ndlocr: 'Reading the pages',
  convert: 'Putting the text together',
  uploading: 'Sending the text to the server',
};

export async function runOcrJob({
  job,
  jobDir,
  s,
  api,
  log,
}: {
  job: ClaimedJob;
  jobDir: string;
  s: WorkerSettings;
  api: ServerApi;
  log: Logger;
}): Promise<void> {
  const claim = job.tts?.ocr;
  if (!claim) throw new Error('The job has no OCR settings (server and PC program differ?)');
  const kind = claim.kind;
  const pipe = claim.pipeline as Record<string, Record<string, unknown> | unknown>;
  const started = Date.now();
  let stage: Stage = 'downloading';
  let progress: number | null = 0;
  let message: string | null = null;
  let current: OcrStep | null = null;
  let want: 'cancel' | 'yield' | null = null;
  const report = async () => {
    try {
      const r = await api.progress(job.id, { stage, progress, message });
      const next = r.cancel ? 'cancel' : r.yield ? 'yield' : null;
      if (next && !want) {
        want = next;
        log.info(
          `Job ${job.id}: ${next === 'cancel' ? 'stopped from the reader' : 'making way for read-aloud'}`,
        );
        await current?.stop(next);
      }
    } catch (err) {
      log.error(`Job ${job.id}: progress report failed: ${(err as Error).message}`);
    }
  };
  const timer = setInterval(() => void report(), s.reportSeconds * 1000);
  const checkStop = () => {
    if (want) throw new OcrStopped(want);
  };
  const run = async (
    label: string,
    image: string,
    gpu: boolean,
    env: Record<string, string>,
    args: string[],
    entrypoint?: string,
  ) => {
    checkStop();
    message = STEP_WORDS[label] ?? label;
    await report();
    checkStop();
    current = new OcrStep(
      s,
      job.id,
      ocrArgs(s, job.id, jobDir, image, gpu, env, args, entrypoint),
      (p) => {
        const span = WEIGHTS[kind][p.step] ?? WEIGHTS[kind][label];
        if (span && p.total > 0) progress = span[0] + (span[1] - span[0]) * (p.done / p.total);
        message = `${STEP_WORDS[p.step] ?? p.step}: ${p.done} of ${p.total}`;
      },
    );
    const r = await current.done;
    current = null;
    checkStop();
    if (r.stopped === 'timeout') {
      throw Object.assign(
        new Error(
          `${STEP_WORDS[label] ?? label} showed no progress for ${s.ocrStepMaxMinutes} minutes and was stopped`,
        ),
        { tail: r.tail },
      );
    }
    if (r.code !== 0) {
      const why =
        r.code === 137
          ? 'was stopped by the system (out of memory?)'
          : `failed (exit code ${r.code})`;
      throw Object.assign(new Error(`${STEP_WORDS[label] ?? label} ${why}`), { tail: r.tail });
    }
    const span = WEIGHTS[kind][label];
    if (span) progress = span[1];
  };
  try {
    await report();
    checkStop();
    // 12b: a book not in the library sends only the pages to read (a ZIP of pictures).
    const epub = path.join(jobDir, 'book.epub');
    await api.download(job.id, claim.pagesOnly ? 'ocr/pages' : 'ocr/epub', epub, () => undefined);
    // 1.10.2: the pictures of the reader's own page list, so the listing can add the pages it
    // does not find itself. Without it (an older server, no list) the listing reads as before.
    let listed = false;
    if (!claim.pagesOnly) {
      const pictures = await api.ocrPageList(job.id);
      if (pictures) {
        await fsp.writeFile(path.join(jobDir, 'list.json'), JSON.stringify({ pictures }));
        listed = true;
      }
    }
    stage = 'preparing';
    await run(
      'pages',
      s.ndlocrImage,
      false,
      {},
      [
        await stagePagesProgram(jobDir),
        '/work/book.epub',
        '/work/book',
        ...(listed ? ['/work/list.json'] : []),
      ],
      'python',
    );
    const manifest = JSON.parse(
      await fsp.readFile(path.join(jobDir, 'book', 'manifest.json'), 'utf8'),
    ) as {
      pages: { page: number; file: string }[];
    };
    if (manifest.pages.length === 0) throw new Error('The book has no pages with pictures');
    if (manifest.pages.length > claim.maxPages) {
      throw new Error(
        `The book has ${manifest.pages.length} pages; at most ${claim.maxPages} are read`,
      );
    }
    stage = 'generating';
    const m = (pipe.mokuro ?? {}) as { detectorInputSize?: number };
    const mo = (pipe.mangaOcr ?? {}) as { revision?: string };
    const pd = (pipe.paddle ?? {}) as { repo?: string; revision?: string };
    const qw = (pipe.qwen ?? {}) as { batch?: number; whereNeeded?: boolean };
    const af = (pipe.artFilters ?? {}) as { thickShare?: number; lowConfidence?: number };
    const env: Record<string, string> = {
      OCR_DETECTOR_SIZE: String(m.detectorInputSize ?? 1024),
      OCR_MANGA_OCR: `/models/manga-ocr-base/${mo.revision ?? ''}`,
      OCR_QWEN: '/fast/qwen3-vl-8b',
      // The bubbles Qwen reads at once (1.5.2), and 1.5.3: only where its reading can change the
      // vote (the server's pipeline; a claim without it has Qwen read every bubble).
      OCR_QWEN_BATCH: String(qw.batch ?? 1),
      OCR_QWEN_WHERE_NEEDED: qw.whereNeeded ? '1' : '0',
      OCR_PADDLE: pd.repo ?? 'PaddlePaddle/PaddleOCR-VL',
      OCR_PADDLE_REV: pd.revision ?? '',
      // 1.5.4: manga-ocr readers on the book's pages at once (the PC's own setting).
      OCR_MOKURO_READERS: String(s.ocrMokuroReaders),
      OCR_THICK_SHARE: String(af.thickShare ?? 0.15),
      OCR_LOW_CONF: String(af.lowConfidence ?? 0.5),
    };
    let mokuroOut = '';
    let rawOut: string | null = null;
    if (kind === 'manga' || kind === 'art') {
      await run('mokuro', s.ocrImage, true, env, [
        'mokuro',
        '/work/book/pages',
        '/work/mokuro.json',
      ]);
    }
    if (kind === 'manga') {
      await run('qwen', s.ocrImage, true, env, [
        'vote',
        '/work/book/pages',
        '/work/mokuro.json',
        '/work/result.mokuro',
        '/work/vote',
      ]);
      mokuroOut = 'result.mokuro';
    } else {
      await run('ndlocr', s.ndlocrImage, false, {}, [
        '--sourcedir',
        '/work/book/pages',
        '--output',
        '/work/xml',
        '--enable-tcy',
      ]);
      await run(
        'convert',
        s.ndlocrImage,
        false,
        env,
        [
          '/opt/ttsu/book.py',
          'ndl',
          kind,
          '/work/book/pages',
          '/work/xml',
          '/work/result.mokuro',
          '/work/ndlocr.json',
          ...(kind === 'art' ? ['/work/mokuro.json'] : []),
        ],
        'python',
      );
      mokuroOut = 'result.mokuro';
      rawOut = 'ndlocr.json';
    }
    checkStop();
    stage = 'uploading';
    message = STEP_WORDS.uploading;
    progress = 0.98;
    await report();
    checkStop();
    const read = async (name: string) =>
      JSON.parse(await fsp.readFile(path.join(jobDir, name), 'utf8')) as unknown;
    const body = {
      kind,
      engine: kind === 'manga' ? 'mokuro-vote' : 'ndlocr',
      manifest: await read('book/manifest.json'),
      record: {
        pc: {
          worker: '1.5.4',
          mokuroReaders: s.ocrMokuroReaders,
          ocrImage: s.ocrImage,
          ndlocrImage: s.ndlocrImage,
          images: await imageIds(
            s,
            kind === 'scan' ? [s.ndlocrImage] : [s.ocrImage, s.ndlocrImage],
          ),
        },
        pipelineVersion: claim.pipelineVersion,
        seconds: Math.round((Date.now() - started) / 1000),
      },
      mokuro: await read(mokuroOut),
      ...(rawOut ? { raw: await read(rawOut) } : {}),
    };
    const r = await api.uploadOcr(job.id, Buffer.from(JSON.stringify(body), 'utf8'));
    if (r.state !== 'done')
      throw new Error(r.error ?? `The server did not keep the text (${r.state})`);
    log.info(`Job ${job.id}: the text of ${manifest.pages.length} pages saved on the server`);
  } finally {
    clearInterval(timer);
    await (current as OcrStep | null)?.stop('cancel');
  }
}

async function imageIds(s: WorkerSettings, images: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const image of images) {
    out[image] = (
      await runDocker(
        s.dockerPath,
        [...s.dockerPrefixArgs, 'image', 'inspect', '--format', '{{.Id}}', image],
        60_000,
      ).catch(() => 'unknown')
    ).trim();
  }
  return out;
}
