/**
 * The worker loop. While idle it checks in with the server (which says whether the
 * worker is paused and how often to ask) and asks for a job. A job:
 *
 *   1. a fresh folder `<workDir>\job-<id>\book\` (plain ASCII names: the real book and
 *      audio names have spaces and Japanese characters);
 *   2. downloads `book.epub` and `audio-<key>.<ext>` from the server (audioNameFor);
 *   3. runs SubPlz (subplz.ts) on that folder;
 *   4. uploads `book\audio-<key>.srt`; the server saves it and links it;
 *   5. always deletes `job-<id>` again.
 *
 * While a job runs it reports every reportSeconds (that keeps the job; the answer says
 * when the user stopped it). It never writes anywhere but its own work folder and log.
 *
 * WP17: TTS jobs (generated audiobooks, previews, described voices) run in tts.ts; the
 * worker only asks for the kinds whose program is on this PC (SubPlz image, TTS image),
 * Season 2 Phase 12's sentence audio for Anki ('sentence_audio') among them,
 * and it deletes the files of models removed from the list in the reader (models folder).
 *
 * Season 2 Phase 12 session 3 (1.2.0): the voice kept loaded (engine.ts) for live read-aloud
 * (live.ts) and Enrich's clips. The idle check-in waits on the server (`wait`) and is
 * answered as soon as there is work, so read-aloud and clips start without the 30-s poll.
 * The voice is let go when the server says its keep time is over, on Pause, and before any
 * other job (an audiobook chapter needs nearly all of the GPU's memory).
 *
 * Manga part E (1.5.4): while a manga's OCR runs, the worker asks for a book of text pages to
 * read beside it (`claim` lane 'cpu': NDLOCR-Lite on the processor only, its own folder and
 * container); that one may go on after the manga ends. The check-in names both jobs.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { type ClaimedJob, type JobKind, ServerApi, ServerError, type Stage } from './api';
import type { WorkerSettings } from './config';
import type { Logger } from './log';
import { cutLongChapters, longestPartMinutes } from './long-chapters';
import { runDocker, SubplzProgress, savedChapters, SubplzRun, subplzArgs } from './subplz';
import { VoiceEngine } from './engine';
import { LiveReader } from './live';
import { isStopped, removeDeletedModels, runClipsWithEngine, runTtsJob } from './tts';
import { OcrStopped, runOcrJob } from './ocr';
import { writeVoiceWords } from './voice-words';
import { type PcUse, programInstalled, stopLeftoverProgram } from './speaker-program';
import { removeDeletedSpeakerModels, runSpeakerJob } from './speakers';

const TTS_KINDS: JobKind[] = [
  'generate_audiobook',
  'preview_audiobook',
  'voice_sample',
  'sentence_audio',
];

/**
 * 1.1.0: WP17 (TTS jobs). 1.1.1: one audio name per audiobook (SubPlz's cache). 1.1.2:
 * Season 2 Phase 12, Enrich's sentence audio ('sentence_audio': each clip is one chapter).
 * 1.2.0: Season 2 Phase 12 session 3, live read-aloud and the voice kept loaded (TTS image 2).
 * 1.3.0: Season 2 Phase 12 session 4, narration and dialogue voices: a sentence may come in runs,
 * each read with its own voice (TTS image 3). The server gives two-voice work only to 1.3.0+.
 * 1.4.0: Season 2 Phase 12 session 5, per-character voices: speaker jobs ('attribute_speakers',
 * speakers.ts) with llama.cpp's server (its image pulled by `main.js pull-speakers`).
 * 1.7.0: the Discord status (discord.ts).
 * 1.8.0: voices of other languages (voices/, image built by `main.js build-voices`), and the
 * words of their clips written down while idle (voice-words.ts).
 * 1.9.0: the Discord status can show the book's cover.
 * 1.10.0: described voices in other languages, and voice models the user added (voices image 2).
 * 1.10.1: a manga whose pages one script draws (Open Manga Format) can be read: the page listing
 * reads its second package, and the job runs the listing installed beside the app (ocr.ts).
 * 1.10.2: the page listing also takes the pictures of the reader's own page list (a page whose
 * picture is its background, a bare picture between documents), asked from the server per job.
 * 1.11.0: the speaker program runs directly on Windows below normal priority, leaves the graphics
 * card and memory other programs need, and steps aside when the PC fills up (speaker-program.ts).
 * 1.13.0: the launcher keeps the worker running (launcher.ts); Restart in Settings.
 * 1.13.1: on a full graphics card the voice sample is converted on the processor (it used to
 * push the card over its memory and the first sentence never came), and the TTS program runs
 * from the files installed beside the worker (tts.ts, ttsProgramMount).
 */
export const WORKER_VERSION = '1.13.1';

const AUDIO_EXTENSIONS = new Set(['.m4b', '.m4a', '.mp3']);

/**
 * The audio file's name in the job folder: plain ASCII (the real names have spaces and
 * Japanese characters), and different for every audiobook. SubPlz keeps each chapter's
 * transcript in the cache folder as `<audio file name>.<chapter>.<model>.subs` and reuses
 * it when the name comes again. With one name for every book (`audio.m4b`, until 1.1.1),
 * a book got the chapters of the book before it (found 2026-11-12: the prologue of
 * 魔法律学校の麗人執事3 was "transcribed" as the earlier test book). The name comes from the
 * real file name and size, so the same audiobook (a retry) still reuses its own chapters.
 */
export function audioNameFor(original: string, size: number): string {
  const ext = path.extname(original).toLowerCase();
  const key = createHash('sha256').update(`${original}\n${size}`, 'utf8').digest('hex');
  return `audio-${key.slice(0, 16)}${AUDIO_EXTENSIONS.has(ext) ? ext : '.m4b'}`;
}

export function jobDirFor(workDir: string, jobId: number): string {
  return path.join(workDir, `job-${jobId}`);
}

/** Messages shown on the book's page: short, no folder names of this PC. */
export function plainError(message: string, workDir: string): string {
  let out = message;
  for (const form of new Set([workDir, workDir.split('\\').join('/')])) {
    out = out.split(form).join('<work folder>');
  }
  return out.slice(0, 1000);
}

/**
 * The share of the whole job each step gets in the reported progress (0..1), so the bar on
 * the book's page goes from 0 to 100 once: downloading up to 2 %, SubPlz up to 98 %,
 * sending the subtitles after that (the server saves at 99 %).
 */
export const DOWNLOAD_SHARE = 0.02;
export const SUBPLZ_END = 0.98;

/** Whole-job progress while SubPlz runs, from its own share (null while unknown). */
export function jobProgress(subplz: number | null): number | null {
  return subplz === null ? null : DOWNLOAD_SHARE + (SUBPLZ_END - DOWNLOAD_SHARE) * subplz;
}

export class Stopped extends Error {}

export interface WorkerDeps {
  settings: WorkerSettings;
  api: ServerApi;
  log: Logger;
  /** Free bytes on the work folder's drive; null when unknown. */
  freeBytes?: (dir: string) => Promise<number | null>;
  /** How full the PC is, for speaker jobs (tests set it). */
  pcUse?: () => Promise<PcUse>;
}

async function statfsFree(dir: string): Promise<number | null> {
  try {
    const st = await fsp.statfs(dir);
    return Number(st.bavail) * Number(st.bsize);
  } catch {
    return null;
  }
}

export class Worker {
  private readonly s: WorkerSettings;
  private readonly api: ServerApi;
  private readonly log: Logger;
  private readonly freeBytes: (dir: string) => Promise<number | null>;
  private currentJobId: number | null = null;
  /** 1.5.4: the book of text pages read beside a manga, and its run. */
  private sideJobId: number | null = null;
  private side: Promise<void> | null = null;
  private stopping = false;
  private wake: (() => void) | null = null;
  private lastProblem: string | null | undefined = undefined;
  /** Season 2 Phase 12 session 3: the voice kept loaded, and read-aloud. */
  readonly engine: VoiceEngine;
  private readonly live: LiveReader;

  private readonly pcUse?: () => Promise<PcUse>;

  constructor(deps: WorkerDeps) {
    this.pcUse = deps.pcUse;
    this.s = deps.settings;
    this.api = deps.api;
    this.log = deps.log;
    this.freeBytes = deps.freeBytes ?? statfsFree;
    this.engine = new VoiceEngine(this.s, this.log);
    this.live = new LiveReader({
      api: this.api,
      engine: this.engine,
      log: this.log,
      readMaxSeconds: this.s.liveReadMaxSeconds,
      stopping: () => this.stopping,
    });
  }

  /** Why the worker can't run SubPlz right now (Docker down, image missing), or null. */
  async problem(): Promise<string | null> {
    return (await this.readiness()).problem;
  }

  /**
   * Which job kinds this PC can run now (WP17), and what is missing. Docker down: none.
   * A missing image only keeps its own kind of job waiting.
   */
  async readiness(): Promise<{ kinds: JobKind[]; problem: string | null; engines: string[] }> {
    const docker = (args: string[]) =>
      runDocker(this.s.dockerPath, [...this.s.dockerPrefixArgs, ...args], 60_000);
    try {
      await docker(['info', '--format', '{{.ServerVersion}}']);
    } catch {
      return { kinds: [], problem: 'Docker Desktop is not running on the PC', engines: [] };
    }
    const has = async (image: string) => {
      try {
        await docker(['image', 'inspect', '--format', '{{.Id}}', image]);
        return true;
      } catch {
        return false;
      }
    };
    const subplz = await has(this.s.image);
    const tts = await has(this.s.ttsImage);
    // 1.8.0: told to the server, which keeps other languages' voices waiting without it.
    const voices = await has(this.s.voicesImage);
    const speakers = programInstalled(this.s);
    // Manga part E: both OCR images (pages.py runs in NDLOCR's).
    const ocr = (await has(this.s.ocrImage)) && (await has(this.s.ndlocrImage));
    const kinds: JobKind[] = [
      ...(subplz ? (['sync_subtitles'] as JobKind[]) : []),
      ...(tts || voices ? TTS_KINDS : []),
      ...(speakers ? (['attribute_speakers'] as JobKind[]) : []),
      ...(ocr ? (['ocr_book'] as JobKind[]) : []),
    ];
    const missing = [
      ...(subplz ? [] : [`The SubPlz image is not on the PC (docker pull ${this.s.image})`]),
      ...(tts ? [] : [`The TTS program is not on the PC (node main.js build-tts)`]),
      ...(speakers ? [] : [`The speaker program is not on the PC (node main.js pull-speakers)`]),
      ...(ocr ? [] : [`The page reading program is not on the PC (node main.js build-ocr)`]),
    ];
    const engines = [...(tts ? ['irodori'] : []), ...(voices ? ['audiocpp'] : [])];
    return { kinds, problem: missing.length ? missing.join('; ') : null, engines };
  }

  /** Empties the work folder of jobs left by an earlier run (the PC was switched off). */
  async clearLeftovers(): Promise<void> {
    await fsp.mkdir(this.s.workDir, { recursive: true });
    if (await stopLeftoverProgram(this.s)) this.log.info('Stopped a leftover speaker program');
    await this.removeLeftoverContainers();
    for (const name of await fsp.readdir(this.s.workDir)) {
      if (/^job-\d+$/.test(name)) {
        await fsp.rm(path.join(this.s.workDir, name), { recursive: true, force: true });
        this.log.info(`Removed the leftover folder ${name}`);
      }
    }
  }

  /**
   * 1.13.0: the containers of a worker that was ended in the middle of a job. They would go
   * on using the graphics card, and the same job could not start under their name.
   */
  private async removeLeftoverContainers(): Promise<void> {
    const docker = (args: string[]) =>
      runDocker(this.s.dockerPath, [...this.s.dockerPrefixArgs, ...args], 60_000);
    try {
      const names = (await docker(['ps', '-a', '--format', '{{.Names}}']))
        .split(/\r?\n/)
        .filter((n) => /^ttsu-(subplz|tts|ocr)-(\d+|live)$/.test(n));
      if (names.length === 0) return;
      await docker(['rm', '-f', ...names]);
      this.log.info(`Removed what an ended worker left running: ${names.join(', ')}`);
    } catch {
      // Docker isn't up yet (sign-in): then nothing of it runs either.
    }
  }

  /** One round: check in, and run a job if there is one. Returns seconds to wait. */
  async tick(): Promise<number> {
    const started = Date.now();
    let problem: string | null;
    let kinds: JobKind[] = [];
    let engines: string[] = [];
    try {
      ({ problem, kinds, engines } = await this.readiness());
    } catch (err) {
      problem = (err as Error).message;
    }
    if (problem !== this.lastProblem) {
      if (problem) this.log.error(problem);
      else if (this.lastProblem) this.log.info('Docker and the programs are ready');
      this.lastProblem = problem;
    }
    const tts = kinds.some((k) => TTS_KINDS.includes(k));
    const hb = await this.api.heartbeat({
      version: WORKER_VERSION,
      image: this.s.image,
      ttsImage: this.s.ttsImage,
      voiceEngines: engines,
      problem,
      currentJobId: this.currentJobId ?? this.sideJobId,
      currentJobIds: [this.currentJobId, this.sideJobId].filter((id): id is number => id !== null),
      engine: this.engine.report(),
      wait: this.s.idleWaitSeconds,
    });
    // A server before read-aloud answers at once: the old poll interval applies.
    const waited = hb.live !== undefined;
    const again = () => (waited ? Math.max(0, 1 - (Date.now() - started) / 1000) : hb.pollSeconds);
    if (tts) {
      await removeDeletedModels(this.api, this.s.ttsModelsDir, this.log);
    }
    if (kinds.includes('attribute_speakers')) {
      await removeDeletedSpeakerModels(this.api, this.s.speakerModelsDir, this.log);
    }
    // The voice kept loaded: let it go when the keep time is over, on Pause, or when the
    // server doesn't know about it.
    if (
      this.engine.running &&
      (hb.paused || hb.keepVoiceSeconds === 0 || (!hb.live && hb.keepVoiceSeconds == null))
    ) {
      await this.engine.quit(hb.paused ? 'paused' : 'the keep time is over');
    }
    if (hb.paused || kinds.length === 0) return again();
    if (hb.live && tts) {
      await this.live.run();
      return 0;
    }
    const job = await this.api.claim(kinds, this.engine.report());
    if (!job) {
      return kinds.includes('sync_subtitles') && (await this.nameWords()) ? 0 : again();
    }
    // Any other job needs the GPU's memory: the voice is let go first.
    if (job.kind !== 'sentence_audio' && this.engine.running) {
      await this.engine.quit('another job needs the GPU');
    }
    await this.runJob(job);
    return 0;
  }

  /** 1.8.0: writes down the words of one voice clip that has none; false: there was none. */
  private async nameWords(): Promise<boolean> {
    const [voice] = await this.api.wordlessVoices();
    if (!voice) return false;
    // It needs the GPU's memory, like any other job.
    if (this.engine.running) await this.engine.quit('the words of a voice are written down');
    await writeVoiceWords({ voice, s: this.s, api: this.api, log: this.log });
    return true;
  }

  /** Runs until stop(). Network errors are logged and retried. */
  async run(): Promise<void> {
    await this.clearLeftovers();
    this.log.info(`GPU worker ${WORKER_VERSION} started; server ${this.s.serverUrl}`);
    let failures = 0;
    while (!this.stopping) {
      let wait: number;
      try {
        wait = await this.tick();
        failures = 0;
      } catch (err) {
        failures += 1;
        // Log the first failure and then every 20th (the NAS may be off for hours).
        if (failures === 1 || failures % 20 === 0) {
          this.log.error(`Can't reach the server: ${(err as Error).message}`);
        }
        wait = Math.min(300, 15 * failures);
      }
      if (wait > 0 && !this.stopping) await this.sleep(wait * 1000);
    }
    await this.side;
    await this.engine.quit('the worker stops');
  }

  stop(): void {
    this.stopping = true;
    this.wake?.();
    void this.engine.quit('the worker stops');
  }

  /** 1.13.0: ends run() once the job (and the book read beside it) is done. */
  finish(): void {
    this.stopping = true;
    this.wake?.();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        resolve();
      }
      this.wake = () => {
        this.wake = null;
        done();
      };
    });
  }

  /**
   * 1.5.4: while the manga's OCR runs (until `done` resolves), asks every reportSeconds for a
   * book of text pages to read beside it, one at a time.
   */
  private async askBeside(done: Promise<void>): Promise<void> {
    let over = false;
    void done.finally(() => {
      over = true;
    });
    while (!over && !this.stopping) {
      if (!this.side) {
        try {
          const job = await this.api.claim(['ocr_book'], this.engine.report(), 'cpu');
          if (job) {
            this.log.info(`Job ${job.id}: read beside the manga`);
            this.side = this.runTts(job, true).finally(() => {
              this.side = null;
            });
          }
        } catch (err) {
          this.log.error(`Asking for a book to read beside the manga: ${(err as Error).message}`);
        }
      }
      await Promise.race([
        done,
        new Promise((r) => setTimeout(r, this.s.reportSeconds * 1000).unref()),
      ]);
    }
  }

  /** The book read beside a manga, if one is being read (tests). */
  besideRun(): Promise<void> | null {
    return this.side;
  }

  /**
   * WP17: a TTS job (tts.ts); reports a failure, always removes its folder. `side` (1.5.4): a
   * book of text pages read beside a manga.
   */
  private async runTts(job: ClaimedJob, side = false): Promise<void> {
    if (side) this.sideJobId = job.id;
    else this.currentJobId = job.id;
    const jobDir = jobDirFor(this.s.workDir, job.id);
    this.log.info(`Job ${job.id} (${job.kind}): "${job.bookTitle ?? 'voice sample'}"`);
    try {
      await fsp.rm(jobDir, { recursive: true, force: true });
      await fsp.mkdir(jobDir, { recursive: true });
      if (job.kind === 'ocr_book') {
        // Manga part E: the text of an image-only book's pages (ocr.ts).
        try {
          const run = runOcrJob({ job, jobDir, s: this.s, api: this.api, log: this.log });
          if (!side && job.tts?.ocr?.kind === 'manga') {
            const ended = run.then(
              () => undefined,
              () => undefined,
            );
            void this.askBeside(ended);
          }
          await run;
        } catch (err) {
          if (!(err instanceof OcrStopped && err.why === 'yield')) throw err;
          await this.api.release(job.id);
          this.log.info(`Job ${job.id}: made way for read-aloud; it starts again later`);
        }
      } else if (job.kind === 'attribute_speakers') {
        // Session 5: the speaker model (llama.cpp) answers the server's requests.
        await runSpeakerJob({
          job,
          s: this.s,
          api: this.api,
          log: this.log,
          pcUse: this.pcUse,
        });
      } else if (job.kind === 'sentence_audio') {
        // 1.2.0: Enrich's clips are read by the voice kept loaded.
        await runClipsWithEngine({
          job,
          jobDir,
          engine: this.engine,
          api: this.api,
          log: this.log,
          s: this.s,
        });
      } else {
        await runTtsJob({ job, jobDir, s: this.s, api: this.api, log: this.log });
      }
    } catch (err) {
      const stopped = isStopped(err) || err instanceof OcrStopped;
      const message = stopped
        ? 'Stopped'
        : plainError((err as Error).message || String(err), this.s.workDir);
      if (!stopped) this.log.error(`Job ${job.id} failed: ${message}`);
      const tail = (err as { tail?: string }).tail ?? null;
      try {
        await this.api.fail(job.id, {
          error: message,
          logTail: tail ? plainError(tail, this.s.workDir) : null,
        });
      } catch (e) {
        this.log.error(`Job ${job.id}: could not report the failure: ${(e as Error).message}`);
      }
    } finally {
      await fsp.rm(jobDir, { recursive: true, force: true }).catch((e) => {
        this.log.error(`Job ${job.id}: could not remove ${jobDir}: ${(e as Error).message}`);
      });
      if (side) this.sideJobId = null;
      else this.currentJobId = null;
    }
  }

  /** Does one job from download to upload; always removes its folder. */
  async runJob(job: ClaimedJob): Promise<void> {
    if (job.kind !== 'sync_subtitles') {
      await this.runTts(job);
      return;
    }
    this.currentJobId = job.id;
    const jobDir = jobDirFor(this.s.workDir, job.id);
    const bookDir = path.join(jobDir, 'book');
    let audioName = audioNameFor(job.audioFileName, job.audioSize);
    const title = job.bookTitle ?? job.audioFileName;
    this.log.info(`Job ${job.id}: "${title}"`);

    let stage: Stage = 'downloading';
    let progress: number | null = 0;
    let cancelled = false;
    const abort = new AbortController();
    let run: SubplzRun | null = null;
    const report = async () => {
      try {
        const r = await this.api.progress(job.id, { stage, progress, message: null });
        if (r.cancel && !cancelled) {
          cancelled = true;
          this.log.info(`Job ${job.id}: stopped from the reader`);
          abort.abort();
          await run?.stop('cancel');
        }
      } catch (err) {
        // The lease allows missed reports; the next one may get through.
        this.log.error(`Job ${job.id}: progress report failed: ${(err as Error).message}`);
      }
    };
    const timer = setInterval(() => void report(), this.s.reportSeconds * 1000);
    let tail: string | null = null;
    try {
      await fsp.rm(jobDir, { recursive: true, force: true });
      await fsp.mkdir(bookDir, { recursive: true });
      const need =
        job.audioSize + (job.epubSize ?? 0) + Math.round(this.s.minFreeGB * 1024 * 1024 * 1024);
      const free = await this.freeBytes(this.s.workDir);
      if (free !== null && free < need) {
        const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
        throw new Error(`Not enough free space on the PC: ${gb(free)} free, ${gb(need)} needed`);
      }
      await report();
      if (cancelled) throw new Stopped();

      const total = job.audioSize + (job.epubSize ?? 0);
      let epubBytes = 0;
      await this.api.download(
        job.id,
        'epub',
        path.join(bookDir, 'book.epub'),
        (n) => {
          epubBytes = n;
          progress = total > 0 ? DOWNLOAD_SHARE * Math.min(1, n / total) : null;
        },
        abort.signal,
      );
      await this.api.download(
        job.id,
        'audio',
        path.join(bookDir, audioName),
        (n) => {
          progress = total > 0 ? DOWNLOAD_SHARE * Math.min(1, (epubBytes + n) / total) : null;
        },
        abort.signal,
      );
      if (cancelled) throw new Stopped();

      stage = 'syncing';
      // Without the audio's length the transcription share is unknown: no % until matching.
      progress = job.audioSeconds ? DOWNLOAD_SHARE : null;
      const tracker = new SubplzProgress(job.audioSeconds ?? null);
      await report();
      if (cancelled) throw new Stopped();
      const longest = longestPartMinutes(this.s.recognitionMemoryGB) * 60;
      if (job.language && (job.audioSeconds ?? Infinity) > longest) {
        const cut = await cutLongChapters({
          dockerPath: this.s.dockerPath,
          dockerPrefixArgs: this.s.dockerPrefixArgs,
          image: this.s.image,
          jobId: job.id,
          jobDir,
          audioName,
          memoryGB: this.s.recognitionMemoryGB,
        }).catch((err: Error) => {
          // SubPlz may still manage the chapter as it is.
          this.log.error(`Job ${job.id}: could not cut its long chapters: ${err.message}`);
          return null;
        });
        if (cut) {
          audioName = cut;
          this.log.info(`Job ${job.id}: chapters too long for SubPlz were cut, now ${cut}`);
        }
        if (cancelled) throw new Stopped();
      }
      this.log.info(`Job ${job.id}: SubPlz started`);
      const deadline = Date.now() + this.s.maxRunHours * 3600 * 1000;
      const start = () =>
        new SubplzRun({
          dockerPath: this.s.dockerPath,
          dockerPrefixArgs: this.s.dockerPrefixArgs,
          args: subplzArgs({
            jobId: job.id,
            jobDir,
            cacheDir: this.s.cacheDir,
            image: this.s.image,
            language: job.language,
            memoryGB: this.s.recognitionMemoryGB,
          }),
          jobId: job.id,
          maxRunMs: Math.max(1, deadline - Date.now()),
          onLine: (line) => {
            tracker.feed(line);
            const v = jobProgress(tracker.value());
            if (v !== null) progress = v;
          },
        });
      let saved0 = await savedChapters(this.s.cacheDir, audioName);
      run = start();
      let result = await run.done;
      // Past the memory limit (only a book that is not Japanese has one): go on after the
      // chapters it saved, as long as each run adds one.
      while (job.language && result.code === 137 && !result.stopped && !cancelled) {
        const saved = await savedChapters(this.s.cacheDir, audioName);
        if (saved <= saved0) break;
        saved0 = saved;
        this.log.info(`Job ${job.id}: SubPlz used up its memory, goes on after ${saved} chapters`);
        tracker.resume();
        run = start();
        result = await run.done;
      }
      tail = result.tail;
      if (cancelled || result.stopped === 'cancel') throw new Stopped();
      if (result.stopped === 'timeout') {
        throw new Error(`SubPlz ran longer than ${this.s.maxRunHours} hours and was stopped`);
      }
      if (result.code !== 0) {
        const last = result.tail.split('\n').pop() ?? '';
        const why =
          result.code === 137
            ? 'SubPlz was stopped by the system (out of memory?)'
            : `SubPlz failed (exit code ${result.code})`;
        throw new Error(last ? `${why}: ${last}` : why);
      }
      const srt = await this.findResult(bookDir, audioName);
      if (!srt) throw new Error('SubPlz finished without making a subtitle file');

      stage = 'uploading';
      progress = SUBPLZ_END;
      await report();
      if (cancelled) throw new Stopped();
      const data = await fsp.readFile(srt);
      const saved = await this.api.uploadResult(job.id, data);
      if (saved.state === 'done') {
        this.log.info(
          `Job ${job.id}: saved as ${saved.outputName}${saved.linked ? ' and linked' : ''}`,
        );
      } else {
        this.log.error(`Job ${job.id}: the server could not save it: ${saved.error}`);
      }
    } catch (err) {
      const stoppedByUser =
        cancelled || err instanceof Stopped || (err as ServerError).code === 'cancelled';
      const message = stoppedByUser
        ? 'Stopped'
        : plainError((err as Error).message || String(err), this.s.workDir);
      if (!stoppedByUser) this.log.error(`Job ${job.id} failed: ${message}`);
      try {
        await this.api.fail(job.id, {
          error: message,
          logTail: tail ? plainError(tail, this.s.workDir) : null,
        });
      } catch (e) {
        this.log.error(`Job ${job.id}: could not report the failure: ${(e as Error).message}`);
      }
    } finally {
      clearInterval(timer);
      await fsp.rm(jobDir, { recursive: true, force: true }).catch((e) => {
        this.log.error(`Job ${job.id}: could not remove ${jobDir}: ${(e as Error).message}`);
      });
      this.currentJobId = null;
    }
  }

  /** SubPlz writes `<audio name>.srt` next to the audio. */
  private async findResult(bookDir: string, audioName: string): Promise<string | null> {
    const expected = path.join(bookDir, `${path.parse(audioName).name}.srt`);
    if (fs.existsSync(expected)) return expected;
    const other = (await fsp.readdir(bookDir)).find((n) => n.toLowerCase().endsWith('.srt'));
    return other ? path.join(bookDir, other) : null;
  }
}
