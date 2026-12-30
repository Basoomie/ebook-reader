/**
 * WP16: the GPU worker's job queue. A job is queued only by the user, from a book's page
 * ("Make subtitles on the PC"); the worker on the user's PC (apps/gpu-worker) asks for work,
 * downloads the book's EPUB and its linked audio file, runs SubPlz exactly like the user's
 * manual runs, and uploads the .srt. The server writes it, through audio-write.ts (new files
 * only), to `<subtitle folder>/_generated/<title>.srt`, indexes it, and links it to the book
 * if the book's link is unchanged since the job was queued.
 *
 * - Before queuing, the subtitle archive is checked for an existing match (decided): a
 *   candidate scoring at least SUBTITLE_ARCHIVE_MATCH_MIN is offered first (409
 *   archive_match); the user can still ask for new subtitles (force).
 * - One job runs at a time. The worker holds it with a lease that its reports extend; if
 *   the PC goes away mid-job the lease runs out and the job goes back to the queue, up to
 *   WORKER_MAX_ATTEMPTS. Queued jobs simply wait while the PC is off.
 * - The pause switch (Settings > Audiobooks) is stored here: a paused worker gets no new job.
 * - Stopping a running job sets a flag the worker sees on its next report; it stops SubPlz
 *   and reports back. Nothing is written for a stopped job.
 *
 * Kinds: 'sync_subtitles' here; WP17's 'generate_audiobook', 'preview_audiobook' and
 * 'voice_sample' (tts-jobs.ts) share the queue, the lease, the pause switch and Stop: they
 * register a handler (registerKind) that prepares what the worker gets when it claims one.
 *
 * Season 2 Phase 12 (decided with the user, 2026-11-15): 'sentence_audio' (Enrich's sentence
 * clips read on the PC, sentence-audio.ts) goes before every other waiting job, and a running
 * audiobook makes way for it after its current chapter (the pause path: the PC stops after
 * the chapter and the job goes back to the queue, then continues after the clips). Only
 * when the PC's last claim asked for 'sentence_audio': an older PC program would otherwise
 * stop the audiobook again and again for clips it can't read.
 *
 * Season 2 Phase 12 session 3, live read-aloud (decided with the user, 2026-11-16;
 * read-aloud.ts): the PC (worker 1.2.0+) keeps one voice process loaded for read-aloud and
 * Enrich clips.
 * - While a read-aloud session needs the PC ("live"), the queue hands out nothing, and a
 *   running audiobook, preview or voice sample is asked to make way at once (`yield`: the PC
 *   stops it and releases it, no attempt used; it continues later from its unfinished
 *   chapter). A running subtitle job is not interrupted.
 * - Afterwards the voice stays loaded for "Keep the voice loaded" minutes after its last use
 *   ("warm"), even when other jobs wait; meanwhile only sentence clips are handed out (the
 *   PC reads them with the loaded voice). Then the PC lets the voice go and the queue goes on.
 * - The worker's idle check-in can wait (`wait`): it is answered as soon as there is work
 *   (a session, a job), so read-aloud and clips don't wait for the 30-s poll.
 *
 * Season 2 Phase 12 session 5, per-character voices (speakers/speaker-jobs.ts):
 * 'attribute_speakers' runs the speaker model on the PC. It yields to read-aloud at once and
 * makes way for sentence clips after its current request, like an audiobook; it continues
 * from the answers it has.
 */
import {
  AUDIO_LANGUAGES,
  audioLanguage,
  LANGUAGE_WORKER_VERSION,
  VOICE_LANGUAGE_WORKER_VERSION,
  VOICE_MODELS_WORKER_VERSION,
  languageLabel,
  whyNot,
} from './book-language';
import { languageSettled } from '../counts/book-languages';
import type Database from 'better-sqlite3';
import {
  askRestart,
  launcherCheckIn,
  type PcPresence,
  pcPresence,
  pendingRestart,
} from './pc-launcher';
import { getLibrary } from '../calibre/libraries';
import { getBookFileFor } from '../catalog/queries';
import type { BookTextRead, BookWordsPut } from './subtitle-text';
import type { WorkerConfig } from '../config';
import { assertNotHeld, AUDIO_FOLDER_JOBS, getHold, isHeld } from './audio-hold';
import { getAudioFolderByRelPath, listSubtitleFiles, type AudioFolder } from './audio-index';
import { getLink, resolveLink, saveLink } from './audio-links';
import { type AudioWriter, subtitleNameCandidates } from './audio-write';
import { rankEntries } from './match';
import { shortenPaths } from './merge-service';
import type { AudioScanService } from './scan-service';
import { subtitleSummary, type SubtitleSummary } from './summary';

export type WorkerJobKind =
  | 'sync_subtitles'
  | 'generate_audiobook'
  | 'preview_audiobook'
  | 'voice_sample'
  | 'sentence_audio'
  | 'attribute_speakers'
  | 'ocr_book';
export type WorkerJobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type WorkerJobStage =
  | 'downloading'
  | 'syncing'
  | 'uploading'
  | 'saving'
  | 'preparing'
  | 'generating'
  | 'assembling';

const ALL_KINDS: WorkerJobKind[] = [
  'sync_subtitles',
  'generate_audiobook',
  'preview_audiobook',
  'voice_sample',
  'sentence_audio',
  'attribute_speakers',
  'ocr_book',
];

export const WORKER_STAGES: WorkerJobStage[] = [
  'downloading',
  'syncing',
  'uploading',
  'saving',
  'preparing',
  'generating',
  'assembling',
];

/**
 * WP17: a job kind other than 'sync_subtitles' (tts-jobs.ts). `claim` gives what the
 * worker needs (sent as `tts`), or why the job can't run (it then fails).
 * `countsAsAttempt`: whether a lease that ran out counts against WORKER_MAX_ATTEMPTS.
 */
export interface WorkerKindHandler {
  /**
   * `wait` (session 4): the job can't run on this PC yet (its program is too old); it stays
   * queued with that message and the next job is looked at.
   */
  claim(job: WorkerJob): { tts: unknown } | { error: string } | { wait: string };
  countsAsAttempt?(job: WorkerJob): boolean;
}

export interface WorkerJob {
  id: number;
  userId: string;
  /** null only for a voice sample (WP17). */
  bookId: string | null;
  bookTitle: string | null;
  kind: WorkerJobKind;
  libraryId: string | null;
  /** The linked audio of a 'sync_subtitles' job (null for the WP17 kinds). */
  audioFolderRelPath: string | null;
  audioFileName: string | null;
  state: WorkerJobState;
  stage: WorkerJobStage | null;
  /** 0..1 of the whole job (the worker works it out), or null when unknown. */
  progress: number | null;
  /** The worker's own line, e.g. "SubPlz: transcribing 3/12". */
  message: string | null;
  cancelRequested: boolean;
  attempts: number;
  /** Root-relative path of the saved subtitle file. */
  outputRelPath: string | null;
  outputName: string | null;
  linked: boolean;
  error: string | null;
  /** The last lines of SubPlz's output when it failed. */
  logTail: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
  /** WP17: the job's settings (voice map v1 for audiobooks), parsed. */
  params: Record<string, unknown> | null;
  /** WP17: the generated audiobook's version (1, 2, …). */
  version: number | null;
  chaptersTotal: number | null;
  chaptersDone: number;
}

interface JobRow {
  id: number;
  user_id: string;
  book_id: string | null;
  book_title: string | null;
  kind: WorkerJobKind;
  library_id: string | null;
  audio_folder_rel_path: string | null;
  audio_file_name: string | null;
  link_confirmed_at: number | null;
  state: WorkerJobState;
  stage: WorkerJobStage | null;
  progress: number | null;
  message: string | null;
  cancel_requested: number;
  attempts: number;
  lease_expires_at: number | null;
  output_rel_path: string | null;
  linked: number;
  error: string | null;
  log_tail: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  updated_at: number;
  params: string | null;
  version: number | null;
  chapters_total: number | null;
  chapters_done: number;
  claim_chapters: number | null;
}

/** Manga part E: an OCR job queued to be read beside a manga (`params.lane` 'cpu'). */
function cpuLane(params: string | null): boolean {
  if (!params) return false;
  try {
    return (JSON.parse(params) as { lane?: unknown }).lane === 'cpu';
  } catch {
    return false;
  }
}

/** Manga part E: a manga's OCR in the usual lane. */
function mangaOcr(row: { kind: WorkerJobKind; params: string | null }): boolean {
  if (row.kind !== 'ocr_book' || !row.params || cpuLane(row.params)) return false;
  try {
    return (JSON.parse(row.params) as { kind?: unknown }).kind === 'manga';
  } catch {
    return false;
  }
}

const JOB_SELECT = `SELECT j.*, b.title AS book_title FROM worker_jobs j
  LEFT JOIN books b ON b.id = j.book_id`;

function toJob(r: JobRow): WorkerJob {
  return {
    id: r.id,
    userId: r.user_id,
    bookId: r.book_id,
    bookTitle: r.book_title,
    kind: r.kind,
    libraryId: r.library_id,
    audioFolderRelPath: r.audio_folder_rel_path,
    audioFileName: r.audio_file_name,
    state: r.state,
    stage: r.stage,
    progress: r.progress,
    message: r.message,
    cancelRequested: r.cancel_requested === 1,
    attempts: r.attempts,
    outputRelPath: r.output_rel_path,
    outputName: r.output_rel_path ? r.output_rel_path.split('/').pop()! : null,
    linked: r.linked === 1,
    error: r.error,
    logTail: r.log_tail,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    updatedAt: r.updated_at,
    params: parseParams(r.params),
    version: r.version,
    chaptersTotal: r.chapters_total,
    chaptersDone: r.chapters_done,
  };
}

function parseParams(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export class JobRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export interface WorkerStatus extends PcPresence {
  paused: boolean;
  version: string | null;
  image: string | null;
  /** WP17: the TTS program image the worker reported. */
  ttsImage: string | null;
  /** What keeps the worker from working, as it reported it (e.g. Docker not running). */
  problem: string | null;
  /** The audiobook folders are being moved: jobs of these kinds wait (null: none does). */
  hold: { since: number; kinds: string[] } | null;
  /** The user's queued and running jobs, oldest first. */
  jobs: WorkerJob[];
  /** Read-aloud: how long the PC keeps its voice loaded after the last use (minutes). */
  keepLoadedMinutes: number;
  /** The PC's voice process as it last reported it (null: none loaded, or an older PC). */
  engine: EngineState | null;
  /** Until when the loaded voice is kept (ms), or null (not loaded, or in use now). */
  keepVoiceUntil: number | null;
  /** A read-aloud session is using the PC now. */
  live: boolean;
}

export interface HeartbeatInput {
  version?: unknown;
  image?: unknown;
  ttsImage?: unknown;
  problem?: unknown;
  /** The job the worker is working on, or null when idle. */
  currentJobId?: unknown;
  /**
   * Manga part E (worker 1.5.4): every job the worker is working on (a manga and a book of text
   * pages read beside it); replaces currentJobId when present.
   */
  currentJobIds?: unknown;
  /** Read-aloud (worker 1.2.0+): its voice process, or null when none is loaded. */
  engine?: unknown;
  /** 1.8.0: the voice programs on the PC ('irodori', 'audiocpp'). */
  voiceEngines?: unknown;
}

/** The PC's voice process as it reports it (worker 1.2.0+). */
export interface EngineReport {
  state: 'loading' | 'ready';
  source: string;
  revision: string;
}

/** …and since when it is in that state (the server's clock). */
export interface EngineState extends EngineReport {
  since: number;
}

/** What the heartbeat tells the worker. */
export interface HeartbeatAnswer {
  paused: boolean;
  pollSeconds: number;
  /** Read-aloud needs the PC now (worker 1.2.0+: go to /worker/live/next). */
  live: boolean;
  /** How much longer to keep the loaded voice (s); 0 = let it go now; null = nothing to keep. */
  keepVoiceSeconds: number | null;
  keepLoadedMinutes: number;
}

/** Read-aloud (read-aloud.ts) tells the queue whether a session needs the PC now. */
export interface ReadAloudGate {
  needsPc(): boolean;
}

/** The first worker version with the voice process and read-aloud. */
export const LIVE_WORKER_VERSION = '1.2.0';

/** Whether a worker version (e.g. "1.2.0") is at least `min`. */
export function versionAtLeast(version: string | null, min: string): boolean {
  if (!version) return false;
  const a = version.split('.').map((n) => parseInt(n, 10));
  const b = min.split('.').map((n) => parseInt(n, 10));
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = Number.isFinite(a[i]) ? a[i] : 0;
    const y = Number.isFinite(b[i]) ? b[i] : 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** Job kinds a read-aloud session stops at once (the PC kills and releases them). */
const YIELDING_KINDS: WorkerJobKind[] = [
  'generate_audiobook',
  'preview_audiobook',
  'voice_sample',
  // Season 2 Phase 12 session 5: the speaker model needs the GPU too.
  'attribute_speakers',
  // Manga part E: reading a book's pages (it starts again later).
  'ocr_book',
];

/**
 * Long jobs that make way for waiting sentence clips after their current step (the pause
 * path): an audiobook after its chapter, a speaker run after its current request.
 */
const MAKES_WAY_FOR_CLIPS: WorkerJobKind[] = ['generate_audiobook', 'attribute_speakers'];

export const KEEP_LOADED_MAX_MINUTES = 24 * 60;

export interface ProgressInput {
  stage?: unknown;
  progress?: unknown;
  message?: unknown;
}

/** What the worker gets when it claims a job. */
export interface ClaimedJob {
  id: number;
  kind: WorkerJobKind;
  bookTitle: string | null;
  /** The audio file's own name (only its extension matters; the worker uses ASCII names). */
  audioFileName?: string;
  audioSize?: number;
  /** The audio's length as indexed (null while unknown): the worker's whole-job progress. */
  audioSeconds?: number | null;
  epubSize?: number | null;
  /**
   * The language to recognise (SubPlz's `gen`), when the book is in a language that is made that
   * way. Absent for Japanese: the command is exactly as before.
   */
  language?: string;
  /** WP17 kinds: what the TTS run needs (tts-jobs.ts). */
  tts?: unknown;
  /** Report at least this often (seconds), or the job goes back to the queue. */
  leaseSeconds: number;
}

const MAX_TEXT = 2000;
const MAX_LOG_TAIL = 8000;

const text = (v: unknown, max = MAX_TEXT): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null;

/**
 * A SubPlz result the server accepts: UTF-8 (a BOM is fine) with at least one SRT cue.
 * Returns the text without the BOM, or an error message.
 */
export function checkSrt(buf: Buffer): { ok: true; text: string } | { ok: false; error: string } {
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return { ok: false, error: 'The subtitle file is not UTF-8 text' };
  }
  const body = decoded.replace(/^\uFEFF/, '');
  if (!/\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(body)) {
    return { ok: false, error: 'The subtitle file has no subtitles in it' };
  }
  return { ok: true, text: body };
}

export interface SubtitleJobOptions {
  db: Database.Database;
  scan: AudioScanService;
  writer: AudioWriter;
  config: WorkerConfig;
  /** Reads a book's own text for a language that is not Japanese; absent: no such jobs. */
  bookText?: {
    read: (book: { file: string; options: unknown }, timeoutMs: number) => Promise<BookTextRead>;
    put: (given: { text: string; srt: string }, timeoutMs: number) => Promise<BookWordsPut>;
    importOptions: unknown;
    /** The book's EPUB on disk, or null. */
    file: (bookId: string) => string | null;
    timeoutSeconds: number;
  };
  log?: (message: string) => void;
  logError?: (message: string, err?: unknown) => void;
  now?: () => number;
}

export class SubtitleJobService {
  private readonly db: Database.Database;
  private readonly scan: AudioScanService;
  private readonly writer: AudioWriter;
  readonly config: WorkerConfig;
  private readonly log: (message: string) => void;
  private readonly logError: (message: string, err?: unknown) => void;
  private readonly now: () => number;
  /** Results being saved (a second upload of the same job waits for none, it is refused). */
  private readonly saving = new Set<number>();
  private readonly bookText: SubtitleJobOptions['bookText'];
  /** Books tagged with another language, read for their job (or why they can't be). */
  private readonly read = new Map<number, BookTextRead | { error: string }>();
  /** The job whose book is being read: one at a time. */
  private reading: number | null = null;
  /** WP17: handlers of the other job kinds. */
  private readonly kinds = new Map<WorkerJobKind, WorkerKindHandler>();
  /** Read-aloud: whether a session needs the PC now (read-aloud.ts attaches it). */
  private readAloud: ReadAloudGate | null = null;
  /** Idle check-ins waiting for work (answered early by `notify`). */
  private readonly waiters = new Set<() => void>();

  constructor(opts: SubtitleJobOptions) {
    this.db = opts.db;
    this.scan = opts.scan;
    this.writer = opts.writer;
    this.config = opts.config;
    this.log = opts.log ?? console.log;
    this.logError = opts.logError ?? console.error;
    this.now = opts.now ?? Date.now;
    this.bookText = opts.bookText;
  }

  // ---------------------------------------------------------------- reading

  /** WP17: a handler for job kinds other than 'sync_subtitles'. */
  registerKind(kinds: WorkerJobKind[], handler: WorkerKindHandler): void {
    for (const k of kinds) this.kinds.set(k, handler);
  }

  /** WP17: server-side work on a running job (its lease doesn't run out meanwhile). */
  holdSaving(id: number, on: boolean): void {
    if (on) this.saving.add(id);
    else this.saving.delete(id);
  }

  get(id: number): WorkerJob | null {
    const row = this.db.prepare(`${JOB_SELECT} WHERE j.id = ?`).get(id) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  latestForBook(
    userId: string,
    bookId: string,
    kinds: WorkerJobKind[] = ['sync_subtitles'],
  ): WorkerJob | null {
    this.expireLeases();
    const row = this.db
      .prepare(
        `${JOB_SELECT} WHERE j.user_id = ? AND j.book_id = ?
         AND j.kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY j.id DESC LIMIT 1`,
      )
      .get(userId, bookId, ...kinds) as JobRow | undefined;
    return row ? toJob(row) : null;
  }

  private statusRow(): {
    paused: number;
    last_seen_at: number | null;
    worker_version: string | null;
    image: string | null;
    tts_image: string | null;
    problem: string | null;
  } {
    return (
      (this.db.prepare('SELECT * FROM worker_status WHERE id = 1').get() as
        | {
            paused: number;
            last_seen_at: number | null;
            worker_version: string | null;
            image: string | null;
            tts_image: string | null;
            problem: string | null;
          }
        | undefined) ?? {
        paused: 0,
        last_seen_at: null,
        worker_version: null,
        image: null,
        tts_image: null,
        problem: null,
      }
    );
  }

  isPaused(): boolean {
    return this.statusRow().paused === 1;
  }

  // ---------------------------------------------------------------- read-aloud and the voice

  /** Read-aloud (read-aloud.ts) attaches itself. */
  attachReadAloud(gate: ReadAloudGate): void {
    this.readAloud = gate;
  }

  /** Something changed that an idle PC should hear about now (a job, a session, Pause). */
  notify(): void {
    for (const wake of [...this.waiters]) wake();
  }

  /** Waits until `notify` or `ms` (an idle check-in held open). */
  waitForWork(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, ms));
      this.waiters.add(done);
    });
  }

  /** The PC's program version as it last reported it. */
  workerVersion(): string | null {
    return this.statusRow().worker_version;
  }

  /** Whether the PC's program can read aloud (worker 1.2.0+). */
  supportsLive(): boolean {
    return versionAtLeast(this.workerVersion(), LIVE_WORKER_VERSION);
  }

  /** Whether the PC's program is told a book's language (an older one runs Japanese's command). */
  private knowsLanguages(): boolean {
    const version = this.workerVersion();
    return version === null || versionAtLeast(version, LANGUAGE_WORKER_VERSION);
  }

  /**
   * Why the PC can't run a voice program now ('audiocpp': other languages' voices, 1.8.0; none:
   * Irodori's), or null. A PC never seen, or one that doesn't say (before 1.8.0): Irodori only.
   */
  voiceWait(engine: 'audiocpp' | undefined, language = 'ja', newer = false): string | null {
    const raw = this.db
      .prepare('SELECT voice_engines FROM worker_status WHERE id = 1')
      .pluck()
      .get();
    const has = typeof raw === 'string' ? (JSON.parse(raw) as string[]) : ['irodori'];
    if (newer && !versionAtLeast(this.workerVersion(), VOICE_MODELS_WORKER_VERSION))
      return `Waiting for the program on the PC to be updated: this needs version ${VOICE_MODELS_WORKER_VERSION}`;
    if (has.includes(engine ?? 'irodori')) return null;
    if (!engine) return 'Waiting for the TTS program on the PC (build-tts)';
    const name = languageLabel(language);
    return versionAtLeast(this.workerVersion(), VOICE_LANGUAGE_WORKER_VERSION)
      ? `Waiting for the ${name} voices on the PC: run "node main.js build-voices" there once`
      : `Waiting for the program on the PC to be updated: ${name} voices need version ${VOICE_LANGUAGE_WORKER_VERSION}`;
  }

  /** The voice programs the PC says it has (1.8.0; an older one says nothing). */
  private recordVoiceEngines(raw: unknown): void {
    const known = Array.isArray(raw)
      ? JSON.stringify(raw.filter((e) => e === 'irodori' || e === 'audiocpp'))
      : null;
    this.db.prepare('UPDATE worker_status SET voice_engines = ? WHERE id = 1').run(known);
  }

  /** A read-aloud session needs the PC now (and the PC can serve it, and isn't paused). */
  live(): boolean {
    return !!this.readAloud?.needsPc() && this.supportsLive() && !this.isPaused();
  }

  private extraRow(): {
    keep_loaded_minutes: number;
    engine: string | null;
    voice_used_at: number | null;
  } {
    return (
      (this.db
        .prepare(
          'SELECT keep_loaded_minutes, engine, voice_used_at FROM worker_status WHERE id = 1',
        )
        .get() as
        | { keep_loaded_minutes: number; engine: string | null; voice_used_at: number | null }
        | undefined) ?? { keep_loaded_minutes: 10, engine: null, voice_used_at: null }
    );
  }

  keepLoadedMinutes(): number {
    return this.extraRow().keep_loaded_minutes;
  }

  /** Settings > Audiobooks: how long the voice stays loaded after its last use (minutes). */
  setKeepLoaded(minutes: number): void {
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO worker_status (id, paused, keep_loaded_minutes, updated_at) VALUES (1, 0, ?, ?)
         ON CONFLICT (id) DO UPDATE SET keep_loaded_minutes = excluded.keep_loaded_minutes,
           updated_at = excluded.updated_at`,
      )
      .run(minutes, now);
    this.log(`GPU worker: the voice is kept loaded for ${minutes} min after its last use`);
    this.notify();
  }

  /** The loaded voice was used now (read-aloud or a clip): the keep time starts again. */
  touchVoice(): void {
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO worker_status (id, paused, voice_used_at, updated_at) VALUES (1, 0, ?, ?)
         ON CONFLICT (id) DO UPDATE SET voice_used_at = excluded.voice_used_at`,
      )
      .run(now, now);
  }

  /** The PC's voice process as it last reported it. */
  engine(): EngineState | null {
    const raw = this.extraRow().engine;
    if (!raw) return null;
    try {
      const v = JSON.parse(raw) as EngineState;
      return v && (v.state === 'loading' || v.state === 'ready') ? v : null;
    } catch {
      return null;
    }
  }

  /**
   * Stores what the PC says about its voice process (undefined: an older PC, nothing).
   * Returns whether it changed (loading, loaded, let go, another model).
   */
  recordEngine(raw: unknown): boolean {
    if (raw === undefined) return false;
    let next: EngineState | null = null;
    if (raw && typeof raw === 'object') {
      const r = raw as Record<string, unknown>;
      const source = text(r.source, 300);
      const revision = text(r.revision, 100);
      if ((r.state === 'loading' || r.state === 'ready') && source && revision) {
        const prev = this.engine();
        const same =
          prev && prev.state === r.state && prev.source === source && prev.revision === revision;
        next = {
          state: r.state,
          source,
          revision,
          since: same ? prev.since : this.now(),
        };
      }
    }
    const prev = this.engine();
    // A voice just loaded (or another model): its keep time starts now.
    if (next && (!prev || prev.source !== next.source || prev.revision !== next.revision)) {
      this.touchVoice();
    }
    this.db
      .prepare('UPDATE worker_status SET engine = ? WHERE id = 1')
      .run(next ? JSON.stringify(next) : null);
    return (
      (prev?.state ?? null) !== (next?.state ?? null) ||
      prev?.source !== next?.source ||
      prev?.revision !== next?.revision
    );
  }

  /** Until when the loaded voice is kept (ms); null: nothing loaded, or read-aloud uses it. */
  keepVoiceUntil(): number | null {
    if (this.live() || !this.engine()) return null;
    const { keep_loaded_minutes: keep, voice_used_at: used } = this.extraRow();
    return (used ?? 0) + keep * 60_000;
  }

  /** How much longer the PC keeps its voice (s): 0 = let it go now; null = nothing to keep. */
  private keepVoiceSeconds(): number | null {
    if (this.isPaused()) return 0;
    if (this.live()) return this.keepLoadedMinutes() * 60;
    const until = this.keepVoiceUntil();
    if (until === null) return null;
    return Math.max(0, Math.ceil((until - this.now()) / 1000));
  }

  /** The voice is loaded and kept: only sentence clips are handed out meanwhile. */
  private warm(): boolean {
    const s = this.keepVoiceSeconds();
    return !this.live() && s !== null && s > 0;
  }

  /** Whether the idle PC has something to do now (its check-in is answered at once). */
  private workWaiting(): boolean {
    if (this.isPaused()) return false;
    if (this.live()) return true;
    const kinds = this.claimedKinds() ?? ALL_KINDS;
    const allowed = this.warm() ? kinds.filter((k) => k === 'sentence_audio') : kinds;
    if (!allowed.length) return false;
    if (this.db.prepare("SELECT 1 FROM worker_jobs WHERE state = 'running'").get()) return false;
    return !!this.db
      .prepare(
        `SELECT 1 FROM worker_jobs WHERE state = 'queued'
           AND kind IN (${allowed.map(() => '?').join(', ')}) LIMIT 1`,
      )
      .get(...allowed);
  }

  /** The kinds the PC asked for in its last claim (null: it never claimed yet). */
  claimedKinds(): WorkerJobKind[] | null {
    const row = this.db.prepare('SELECT kinds FROM worker_status WHERE id = 1').get() as
      | { kinds: string | null }
      | undefined;
    if (!row?.kinds) return null;
    try {
      const v = JSON.parse(row.kinds) as unknown;
      return Array.isArray(v) ? (v.filter((k) => typeof k === 'string') as WorkerJobKind[]) : null;
    } catch {
      return null;
    }
  }

  /** Whether the PC can read sentence audio (null: not known, it never claimed yet). */
  readsSentenceAudio(): boolean | null {
    const kinds = this.claimedKinds();
    return kinds === null ? null : kinds.includes('sentence_audio');
  }

  /** Sentence audio waits and the PC can read it: a running audiobook makes way. */
  private clipsWaiting(): boolean {
    if (this.readsSentenceAudio() !== true) return false;
    const engines = this.db
      .prepare(
        `SELECT DISTINCT json_extract(params, '$.model.engine') FROM worker_jobs
          WHERE kind = 'sentence_audio' AND state = 'queued'`,
      )
      .pluck()
      .all() as ('audiocpp' | null)[];
    return engines.some((e) => !this.voiceWait(e ?? undefined));
  }

  /** Whether the PC's worker is there, and if not, why. */
  presence(): PcPresence {
    return pcPresence(this.db, this.now(), this.config.offlineSeconds * 1000);
  }

  /** The launcher's check-in, held open like the worker's until a Restart or the time is up. */
  async launcherWait(
    input: Record<string, unknown>,
    waitSeconds: number,
  ): Promise<{ restart: number | null }> {
    const until = Date.now() + waitSeconds * 1000;
    let answer = launcherCheckIn(this.db, this.now(), input);
    while (answer.restart === null && Date.now() < until) {
      await this.waitForWork(until - Date.now());
      answer = { restart: pendingRestart(this.db) };
    }
    return answer;
  }

  /** Settings' Restart: false when nothing on the PC can carry it out. */
  restartWorker(): boolean {
    if (this.presence().launcher !== 'on') return false;
    askRestart(this.db, this.now());
    this.log('GPU worker: restart asked from Settings');
    this.notify();
    return true;
  }

  status(userId: string): WorkerStatus {
    this.expireLeases();
    const s = this.statusRow();
    const jobs = (
      this.db
        .prepare(
          `${JOB_SELECT} WHERE j.user_id = ? AND j.state IN ('queued', 'running')
           ORDER BY (j.state = 'running') DESC, j.id`,
        )
        .all(userId) as JobRow[]
    ).map(toJob);
    const hold = getHold(this.db, 'switch');
    return {
      ...this.presence(),
      paused: s.paused === 1,
      version: s.worker_version,
      image: s.image,
      ttsImage: s.tts_image,
      problem: s.problem,
      hold: hold ? { since: hold.since, kinds: [...AUDIO_FOLDER_JOBS] } : null,
      jobs,
      keepLoadedMinutes: this.keepLoadedMinutes(),
      engine: this.engine(),
      keepVoiceUntil: this.keepVoiceUntil(),
      live: this.live(),
    };
  }

  setPaused(paused: boolean): void {
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO worker_status (id, paused, updated_at) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET paused = excluded.paused, updated_at = excluded.updated_at`,
      )
      .run(paused ? 1 : 0, now);
    this.log(`GPU worker: ${paused ? 'paused' : 'resumed'} from Settings`);
    this.notify();
  }

  // ---------------------------------------------------------------- queuing

  /** Subtitle files of the archive that look like this book's (best first). */
  archiveMatches(bookId: string, libraryId: string, limit = 3): SubtitleSummary[] {
    const book = this.db
      .prepare(
        `SELECT b.title, b.series_index, se.name AS series_name
         FROM books b LEFT JOIN series se ON se.id = b.series_id WHERE b.id = ?`,
      )
      .get(bookId) as
      | { title: string; series_index: number | null; series_name: string | null }
      | undefined;
    if (!book) return [];
    return rankEntries(
      {
        title: book.title,
        seriesName: book.series_name,
        seriesIndex: book.series_name ? book.series_index : null,
      },
      listSubtitleFiles(this.db, libraryId).map((s) => ({ ...s, fileCount: 1 })),
      limit,
    )
      .filter((s) => s.score >= this.config.archiveMatchMin)
      .map((s) => subtitleSummary(s.entry));
  }

  /**
   * Queues "make subtitles" for the user's book: needs a link to one audio file that is
   * there, the book's EPUB, and a subtitle folder for the audiobook's library. Unless
   * `force`, an archive file that looks like the book's is offered first (409).
   */
  enqueue(userId: string, bookId: string, { force = false }: { force?: boolean } = {}): WorkerJob {
    if (!this.scan.status.enabled) {
      throw new JobRequestError(503, 'audio_off', "The server's audiobooks folder isn't available");
    }
    const link = getLink(this.db, userId, bookId);
    const resolved = link ? resolveLink(this.db, link) : null;
    if (!link || !resolved || link.state !== 'linked' || link.folderRelPath === null) {
      throw new JobRequestError(409, 'no_audiobook', 'Link an audiobook to this book first');
    }
    if (!resolved.playable || link.fileName === null) {
      throw new JobRequestError(
        409,
        'not_playable',
        'Link one audio file first (choose a file or merge the files into one)',
      );
    }
    const folder = getAudioFolderByRelPath(this.db, link.folderRelPath) as AudioFolder;
    const language = audioLanguage(this.db, userId, bookId);
    const why = whyNot(language, 'subtitles');
    if (why) throw new JobRequestError(409, 'language_not_supported', why);
    if (AUDIO_LANGUAGES[language].subtitles!.language && !this.knowsLanguages())
      throw new JobRequestError(
        409,
        'pc_too_old',
        `Update the program on your PC first: it can't make subtitles for books in ${languageLabel(language)} yet (it needs version ${LANGUAGE_WORKER_VERSION})`,
      );
    const lib = getLibrary(this.db, folder.libraryId);
    if (!lib || !this.writer.generatedRoots(lib.id).subtitles) {
      throw new JobRequestError(
        409,
        'no_subtitle_dir',
        "This audiobook's library has no subtitle folder on the server",
      );
    }
    const epub = getBookFileFor(this.db, { id: userId }, bookId);
    if (!epub || epub.missing) {
      throw new JobRequestError(409, 'no_epub', "This book's EPUB is not available on the server");
    }
    if (!force) {
      const matches = this.archiveMatches(bookId, lib.id);
      if (matches.length > 0) {
        throw new JobRequestError(
          409,
          'archive_match',
          'The subtitle archive may already have subtitles for this book',
          { candidates: matches },
        );
      }
    }
    // WP21e-2: a job stores the audiobook's path; none is queued while the paths change.
    assertNotHeld(this.db, 'switch');
    const now = this.now();
    const id = this.db.transaction(() => {
      const busy = this.db
        .prepare(
          `SELECT 1 FROM worker_jobs WHERE user_id = ? AND book_id = ? AND kind = 'sync_subtitles'
           AND state IN ('queued', 'running')`,
        )
        .get(userId, bookId);
      if (busy) {
        throw new JobRequestError(409, 'busy', 'Subtitles are being made for this book already');
      }
      return Number(
        this.db
          .prepare(
            `INSERT INTO worker_jobs (user_id, book_id, kind, library_id, audio_folder_rel_path,
               audio_file_name, link_confirmed_at, state, created_at, updated_at)
             VALUES (?, ?, 'sync_subtitles', ?, ?, ?, ?, 'queued', ?, ?)`,
          )
          .run(
            userId,
            bookId,
            lib.id,
            link.folderRelPath,
            link.fileName,
            link.confirmedAt,
            now,
            now,
          ).lastInsertRowid,
      );
    })();
    this.log(`GPU worker: subtitles queued for book ${bookId} (job ${id})`);
    this.notify();
    return this.get(id)!;
  }

  /** Stops a waiting job at once; a running one is stopped by the worker at its next report. */
  cancel(userId: string, id: number): WorkerJob | null {
    this.expireLeases();
    const job = this.get(id);
    if (!job || job.userId !== userId) return null;
    if (job.state === 'queued') {
      this.update(id, { state: 'cancelled', finished_at: this.now(), lease_expires_at: null });
      this.log(`GPU worker: job ${id} cancelled while waiting`);
    } else if (job.state === 'running' && !job.cancelRequested) {
      this.update(id, { cancel_requested: 1 });
      this.log(`GPU worker: job ${id} asked to stop`);
    }
    return this.get(id);
  }

  /** Sets columns of a job (and updated_at). */
  update(id: number, fields: Record<string, unknown>): void {
    const keys = Object.keys(fields);
    this.db
      .prepare(
        `UPDATE worker_jobs SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      )
      .run(...keys.map((k) => fields[k]), this.now(), id);
    // A job left 'running' (done, failed, stopped, back in the queue, or an audiobook put
    // together): an idle PC waiting in its check-in may have work now.
    if (typeof fields.state === 'string' && fields.state !== 'running') {
      queueMicrotask(() => this.notify());
    }
  }

  // ---------------------------------------------------------------- the worker

  /**
   * Running jobs whose worker went quiet: back to the queue, or failed after
   * WORKER_MAX_ATTEMPTS (a stopped one is just cancelled).
   */
  expireLeases(): void {
    const now = this.now();
    const expired = this.db
      .prepare(
        `SELECT id, kind, attempts, cancel_requested FROM worker_jobs
         WHERE state = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?`,
      )
      .all(now) as {
      id: number;
      kind: WorkerJobKind;
      attempts: number;
      cancel_requested: number;
    }[];
    for (const j of expired) {
      if (this.saving.has(j.id)) continue;
      this.requeueOrFail(j, 'The PC stopped responding during the job');
    }
  }

  private requeueOrFail(
    j: { id: number; kind?: WorkerJobKind; attempts: number; cancel_requested: number },
    why: string,
  ): void {
    const now = this.now();
    // WP17: a long job that made progress since it was handed out doesn't lose an attempt.
    const handler = j.kind ? this.kinds.get(j.kind) : undefined;
    if (handler?.countsAsAttempt && j.cancel_requested !== 1) {
      const job = this.get(j.id);
      if (job && !handler.countsAsAttempt(job)) {
        j = { ...j, attempts: Math.max(0, j.attempts - 1) };
        this.update(j.id, { attempts: j.attempts });
      }
    }
    if (j.cancel_requested === 1) {
      this.update(j.id, { state: 'cancelled', finished_at: now, lease_expires_at: null });
      this.log(`GPU worker: job ${j.id} stopped`);
    } else if (j.attempts >= this.config.maxAttempts) {
      this.update(j.id, {
        state: 'failed',
        error: `${why} (${j.attempts} ${j.attempts === 1 ? 'time' : 'times'}).`,
        finished_at: now,
        lease_expires_at: null,
      });
      this.logError(`GPU worker: job ${j.id} failed: ${why}, ${j.attempts} attempt(s)`);
    } else {
      this.update(j.id, {
        state: 'queued',
        stage: null,
        progress: null,
        message: `${why}; it will be tried again.`,
        lease_expires_at: null,
      });
      this.log(`GPU worker: job ${j.id} back in the queue (${why})`);
    }
  }

  /**
   * The idle worker's check-in held open up to `waitSeconds` (worker 1.2.0+): answered at
   * once when there is work (a read-aloud session, a job it can take), else when work comes
   * or the time is up; never past the moment the kept voice should be let go.
   */
  async heartbeatWait(input: HeartbeatInput, waitSeconds: number): Promise<HeartbeatAnswer> {
    const first = this.heartbeat(input);
    if (!(waitSeconds > 0) || this.workWaiting()) return first;
    // The kept voice should go now: answered at once.
    if (first.keepVoiceSeconds === 0 && this.engine()) return first;
    let ms = waitSeconds * 1000;
    if (first.keepVoiceSeconds !== null && first.keepVoiceSeconds > 0) {
      ms = Math.min(ms, first.keepVoiceSeconds * 1000 + 250);
    }
    await this.waitForWork(ms);
    return this.answer();
  }

  private answer(): HeartbeatAnswer {
    return {
      paused: this.isPaused(),
      pollSeconds: this.config.pollSeconds,
      live: this.live(),
      keepVoiceSeconds: this.keepVoiceSeconds(),
      keepLoadedMinutes: this.keepLoadedMinutes(),
    };
  }

  /** The worker's regular check-in when idle (also says whether it is paused). */
  heartbeat(input: HeartbeatInput): HeartbeatAnswer {
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO worker_status (id, paused, last_seen_at, worker_version, image, tts_image, problem, updated_at)
         VALUES (1, 0, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET last_seen_at = excluded.last_seen_at,
           worker_version = excluded.worker_version, image = excluded.image,
           tts_image = excluded.tts_image, problem = excluded.problem,
           updated_at = excluded.updated_at`,
      )
      .run(
        now,
        text(input.version, 100),
        text(input.image, 300),
        text(input.ttsImage, 300),
        text(input.problem, 500),
        now,
      );
    this.recordEngine(input.engine);
    this.recordVoiceEngines(input.voiceEngines);
    // A worker that says it is idle has lost any job it was holding (the PC restarted).
    const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
    const held = new Set<number>(
      Array.isArray(input.currentJobIds)
        ? input.currentJobIds.filter(isId)
        : isId(input.currentJobId)
          ? [input.currentJobId]
          : [],
    );
    const orphans = (
      this.db
        .prepare(
          `SELECT id, kind, attempts, cancel_requested FROM worker_jobs WHERE state = 'running'`,
        )
        .all() as {
        id: number;
        kind: WorkerJobKind;
        attempts: number;
        cancel_requested: number;
      }[]
    ).filter((j) => !held.has(j.id));
    for (const j of orphans) {
      if (this.saving.has(j.id)) continue;
      this.requeueOrFail(j, 'The worker restarted during the job');
    }
    this.expireLeases();
    return this.answer();
  }

  /** The next job for the worker, or null (paused, nothing waiting, or one is running). */
  /**
   * The next job for the worker, or null. `kinds` (WP17): the kinds the PC can run now
   * (its programs); omitted = every kind.
   */
  /**
   * The next job for the PC. Manga part E (worker 1.5.4): `lane` 'cpu' asks for a book of text
   * pages queued to be read beside a manga (`params.lane` 'cpu', NDLOCR-Lite on the processor
   * only), given only while the one job running is a manga's OCR. While such a job runs, the
   * usual claim gives only a manga's OCR (the pair measured: both finish sooner than one after
   * the other); any other job waits until it ends.
   */
  claim(kinds?: WorkerJobKind[], engine?: unknown, lane?: 'cpu'): ClaimedJob | null {
    const now = this.now();
    this.db
      .prepare(
        `INSERT INTO worker_status (id, paused, last_seen_at, kinds, updated_at) VALUES (1, 0, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET last_seen_at = excluded.last_seen_at, kinds = excluded.kinds`,
      )
      .run(now, JSON.stringify(kinds ?? ALL_KINDS), now);
    this.recordEngine(engine);
    this.expireLeases();
    if (this.isPaused()) return null;
    // WP21e-2: no job on the audiobook folders while the audiobook cleanup moves them.
    if (isHeld(this.db, 'switch'))
      kinds = (kinds ?? ALL_KINDS).filter((k) => !AUDIO_FOLDER_JOBS.includes(k));
    // Read-aloud uses the PC now; while the voice is kept loaded only clips are read.
    if (this.live()) return null;
    if (this.warm()) kinds = (kinds ?? ALL_KINDS).filter((k) => k === 'sentence_audio');
    return this.db.transaction((): ClaimedJob | null => {
      const running = this.db
        .prepare("SELECT kind, params FROM worker_jobs WHERE state = 'running'")
        .all() as { kind: WorkerJobKind; params: string | null }[];
      const beside = running.filter((r) => cpuLane(r.params));
      if (lane === 'cpu') {
        if (beside.length > 0 || running.length !== 1 || !mangaOcr(running[0])) return null;
      } else if (running.length > beside.length) return null;
      const rows = this.db
        .prepare(
          `${JOB_SELECT} WHERE j.state = 'queued' ORDER BY (j.kind = 'sentence_audio') DESC,
             (j.kind = 'ocr_book' AND json_extract(j.params, '$.bulk') = 1), j.id`,
        )
        .all() as JobRow[];
      for (const row of rows) {
        if (kinds && !kinds.includes(row.kind)) continue;
        if (lane === 'cpu' ? !cpuLane(row.params) : running.length > 0 && cpuLane(row.params))
          continue;
        // Beside a book of text pages only a manga's OCR starts; anything else waits for it.
        if (lane !== 'cpu' && beside.length > 0 && !mangaOcr(row)) return null;
        if (row.kind !== 'sync_subtitles') {
          const handler = this.kinds.get(row.kind);
          const prepared = handler
            ? handler.claim(toJob(row))
            : { error: 'This server cannot run this kind of job' };
          if ('wait' in prepared) {
            if (row.message !== prepared.wait) this.update(row.id, { message: prepared.wait });
            continue;
          }
          if ('error' in prepared) {
            this.update(row.id, {
              state: 'failed',
              error: prepared.error,
              finished_at: this.now(),
            });
            this.log(`GPU worker: job ${row.id} failed before it started: ${prepared.error}`);
            continue;
          }
          const now = this.now();
          this.update(row.id, {
            state: 'running',
            stage: 'preparing',
            message: null,
            attempts: row.attempts + 1,
            claim_chapters: row.chapters_done,
            lease_expires_at: now + this.config.leaseSeconds * 1000,
            started_at: row.started_at ?? now,
            error: null,
          });
          this.log(
            `GPU worker: job ${row.id} (${row.kind}) handed to the worker (attempt ${row.attempts + 1})`,
          );
          return {
            id: row.id,
            kind: row.kind,
            bookTitle: row.book_title,
            tts: prepared.tts,
            leaseSeconds: this.config.leaseSeconds,
          };
        }
        const files = this.jobFiles(toJob(row));
        if ('error' in files) {
          this.update(row.id, { state: 'failed', error: files.error, finished_at: this.now() });
          this.log(`GPU worker: job ${row.id} failed before it started: ${files.error}`);
          continue;
        }
        const language = this.languageOf(row);
        if (language === 'reading') continue;
        // It would run Japanese's command: the job waits for the PC's update.
        if (typeof language === 'string' && !this.knowsLanguages()) continue;
        if (language !== null && typeof language === 'object') {
          this.read.delete(row.id);
          this.update(row.id, {
            state: 'failed',
            error: language.error,
            finished_at: this.now(),
          });
          this.log(`GPU worker: job ${row.id} failed before it started: ${language.error}`);
          continue;
        }
        const now = this.now();
        this.update(row.id, {
          state: 'running',
          stage: 'downloading',
          progress: 0,
          message: null,
          attempts: row.attempts + 1,
          lease_expires_at: now + this.config.leaseSeconds * 1000,
          started_at: row.started_at ?? now,
          error: null,
        });
        this.log(`GPU worker: job ${row.id} handed to the worker (attempt ${row.attempts + 1})`);
        return {
          id: row.id,
          kind: row.kind,
          bookTitle: row.book_title,
          audioFileName: row.audio_file_name!,
          audioSize: files.audio.size,
          audioSeconds: files.audio.durationSeconds,
          epubSize: files.epubSize,
          ...(language ? { language } : {}),
          leaseSeconds: this.config.leaseSeconds,
        };
      }
      return null;
    })();
  }

  /**
   * The language to recognise for a job, null for the usual command (Japanese's). It is the
   * book's own (book-language.ts): the user's mark, else the tag and the text. Where the tag
   * isn't Japanese and the text wasn't read yet, the book is read first, in the background, one
   * book at a time ('reading'), and the PC hears of the job when that is done. A book tagged
   * with another language that can't be read, or whose language has no subtitles yet, is an
   * error: the job never runs as something else.
   */
  private languageOf(row: JobRow): string | null | 'reading' | { error: string } {
    const { language, unread } = this.jobLanguage(row);
    if (unread && this.bookText) {
      if (this.reading !== null) return 'reading';
      this.reading = row.id;
      void this.readBook(row.book_id!)
        .catch((err) => ({ error: this.plain((err as Error).message) }))
        .then((read) => {
          this.read.set(row.id, read);
          this.reading = null;
          this.notify();
        });
      return 'reading';
    }
    const known = this.read.get(row.id);
    if (known && 'error' in known && AUDIO_LANGUAGES[language]?.subtitles?.language) return known;
    const why = whyNot(language, 'subtitles');
    return why ? { error: why } : AUDIO_LANGUAGES[language].subtitles!.language;
  }

  /** `unread`: the book's text could still say another language and wasn't read. */
  private jobLanguage(row: JobRow): { language: string; unread: boolean } {
    const language = audioLanguage(this.db, row.user_id, row.book_id!);
    if (language === 'ja' || languageSettled(this.db, row.book_id!))
      return { language, unread: false };
    const read = this.read.get(row.id);
    const proven = read && !('error' in read) ? read.language : null;
    return { language: proven ?? language, unread: read === undefined };
  }

  private async readBook(bookId: string): Promise<BookTextRead> {
    const { read, importOptions, file, timeoutSeconds } = this.bookText!;
    const epub = file(bookId);
    if (!epub) throw new Error("The book's EPUB is no longer available");
    return read({ file: epub, options: importOptions }, timeoutSeconds * 1000);
  }

  /**
   * A finished file of a book in another language, with the book's own words in its lines. As
   * it came for any other book, and when this fails (Match still works from it).
   */
  private async inBookWords(job: WorkerJob, srt: string): Promise<string> {
    const row = this.db.prepare(`${JOB_SELECT} WHERE j.id = ?`).get(job.id) as JobRow;
    const { language } = this.jobLanguage(row);
    if (!AUDIO_LANGUAGES[language]?.subtitles?.language || !this.bookText) return srt;
    try {
      // Kept since the job was handed out; read again only after a restart in between.
      const kept = this.read.get(job.id);
      const book = kept && !('error' in kept) ? kept : await this.readBook(job.bookId!);
      const {
        srt: inBook,
        lines,
        inBook: count,
      } = await this.bookText.put({ text: book.text, srt }, this.bookText.timeoutSeconds * 1000);
      this.log(`GPU worker: job ${job.id}: ${count} of ${lines} lines are in the book`);
      return inBook;
    } catch (err) {
      this.logError(
        `GPU worker: job ${job.id}: saved as heard, without the book's words: ${this.plain((err as Error).message)}`,
      );
      return srt;
    }
  }

  /** The job's two inputs as they are now, or why the job can't run. */
  private jobFiles(job: WorkerJob):
    | {
        folder: AudioFolder;
        index: number;
        audio: { size: number; durationSeconds: number | null };
        epubSize: number | null;
      }
    | { error: string } {
    if (job.kind !== 'sync_subtitles' || !job.audioFolderRelPath || !job.bookId) {
      return { error: 'Not a subtitle job' };
    }
    const folder = getAudioFolderByRelPath(this.db, job.audioFolderRelPath);
    if (!folder || folder.missingAt !== null) {
      return { error: 'The audiobook is no longer in the audiobooks folder' };
    }
    const index = folder.files.findIndex((f) => f.name === job.audioFileName);
    if (index < 0) return { error: 'The audio file is no longer in its folder' };
    const epub = getBookFileFor(this.db, { id: job.userId }, job.bookId);
    if (!epub || epub.missing) return { error: "The book's EPUB is no longer available" };
    const file = folder.files[index];
    return {
      folder,
      index,
      audio: { size: file.size, durationSeconds: file.durationSeconds ?? null },
      epubSize: epub.fileSize,
    };
  }

  /** The running job the worker may read files of, or an error for the route. */
  heldJob(id: number): {
    job: WorkerJob;
    folder: AudioFolder;
    index: number;
  } {
    const job = this.get(id);
    if (!job) throw new JobRequestError(404, 'not_found', 'No such job');
    if (job.state !== 'running') {
      throw new JobRequestError(409, 'not_running', 'This job is not running');
    }
    if (job.cancelRequested) {
      throw new JobRequestError(409, 'cancelled', 'This job was stopped');
    }
    const files = this.jobFiles(job);
    if ('error' in files) throw new JobRequestError(410, 'missing', files.error);
    return { job, folder: files.folder, index: files.index };
  }

  /**
   * A progress report; extends the lease. `cancel` tells the worker to stop; `pause` (WP17)
   * that the pause switch is on (a long job stops after its current chapter).
   */
  progress(id: number, input: ProgressInput): { cancel: boolean; pause: boolean; yield: boolean } {
    this.expireLeases();
    const job = this.get(id);
    if (!job) throw new JobRequestError(404, 'not_found', 'No such job');
    if (job.state !== 'running') return { cancel: true, pause: false, yield: false };
    const stage = WORKER_STAGES.includes(input.stage as WorkerJobStage)
      ? (input.stage as WorkerJobStage)
      : job.stage;
    const p =
      typeof input.progress === 'number' && Number.isFinite(input.progress)
        ? Math.min(1, Math.max(0, input.progress))
        : null;
    this.update(id, {
      stage,
      progress: p,
      message: text(input.message, 300),
      lease_expires_at: this.now() + this.config.leaseSeconds * 1000,
    });
    this.db.prepare('UPDATE worker_status SET last_seen_at = ? WHERE id = 1').run(this.now());
    return {
      cancel: job.cancelRequested,
      pause: this.isPaused() || (MAKES_WAY_FOR_CLIPS.includes(job.kind) && this.clipsWaiting()),
      // Read-aloud (worker 1.2.0+): stop now and release, no attempt used.
      yield: YIELDING_KINDS.includes(job.kind) && this.live(),
    };
  }

  /** WP17: the worker paused between chapters: back to the queue, no attempt used. */
  release(id: number): WorkerJob {
    const job = this.get(id);
    if (!job) throw new JobRequestError(404, 'not_found', 'No such job');
    if (job.state !== 'running' || this.saving.has(id)) return job;
    if (job.cancelRequested) return this.fail(id, {});
    const paused = this.isPaused();
    const live = !paused && this.live();
    this.update(id, {
      state: 'queued',
      stage: null,
      message: paused
        ? 'Paused; it continues when the PC is resumed.'
        : live
          ? 'Paused for read-aloud; it continues afterwards.'
          : 'Paused for sentence audio for Anki; it continues next.',
      attempts: Math.max(0, job.attempts - 1),
      lease_expires_at: null,
    });
    this.log(
      live
        ? `GPU worker: job ${id} made way for read-aloud`
        : `GPU worker: job ${id} ${paused ? 'paused' : 'made way for sentence audio'} between chapters`,
    );
    return this.get(id)!;
  }

  /** The worker gave up (or stopped on request). */
  fail(id: number, input: { error?: unknown; logTail?: unknown }): WorkerJob {
    const job = this.get(id);
    if (!job) throw new JobRequestError(404, 'not_found', 'No such job');
    if (job.state !== 'running' || this.saving.has(id)) return job;
    const now = this.now();
    if (job.cancelRequested) {
      this.update(id, { state: 'cancelled', finished_at: now, lease_expires_at: null });
      this.log(`GPU worker: job ${id} stopped`);
    } else {
      const error = this.plain(text(input.error) ?? 'The worker could not finish the job');
      this.update(id, {
        state: 'failed',
        error,
        log_tail: text(input.logTail, MAX_LOG_TAIL),
        finished_at: now,
        lease_expires_at: null,
      });
      this.logError(`GPU worker: job ${id} failed: ${error}`);
    }
    return this.get(id)!;
  }

  /**
   * The finished subtitle file: checked, saved into `<subtitle folder>/_generated/` (a new
   * file, named after the book), indexed, and linked to the book if its link is unchanged.
   */
  async result(id: number, body: Buffer): Promise<WorkerJob> {
    this.expireLeases();
    const job = this.get(id);
    if (!job) throw new JobRequestError(404, 'not_found', 'No such job');
    if (job.state !== 'running' || this.saving.has(id) || job.kind !== 'sync_subtitles') {
      throw new JobRequestError(409, 'not_running', 'This job is not running');
    }
    if (job.cancelRequested) {
      this.fail(id, {});
      throw new JobRequestError(409, 'cancelled', 'This job was stopped; nothing was saved');
    }
    const checked = checkSrt(body);
    if (!checked.ok) {
      this.fail(id, { error: checked.error });
      throw new JobRequestError(400, 'invalid_result', checked.error);
    }
    this.saving.add(id);
    try {
      this.update(id, {
        stage: 'saving',
        // The worker reports the whole job (0..1); saving is its very end.
        progress: 0.99,
        lease_expires_at: this.now() + this.config.leaseSeconds * 1000,
      });
      const srt = await this.inBookWords(job, checked.text);
      this.read.delete(id);
      const title = job.bookTitle ?? (job.audioFileName ?? 'subtitles').replace(/\.[^.]+$/, '');
      const [first, ...fallbackNames] = subtitleNameCandidates(title, job.bookId!);
      let saved: { name: string; relPath: string };
      try {
        saved = await this.writer.createGeneratedFile({
          libraryId: job.libraryId!,
          area: 'subtitles',
          relPath: first,
          fallbackNames,
          source: Buffer.from(srt, 'utf8'),
        });
      } catch (err) {
        const error = `Could not save the subtitles: ${this.plain((err as Error).message)}`;
        this.update(id, {
          state: 'failed',
          error,
          finished_at: this.now(),
          lease_expires_at: null,
        });
        this.logError(`GPU worker: job ${id} failed: ${error}`);
        return this.get(id)!;
      }
      this.update(id, { output_rel_path: saved.relPath });
      let indexed = false;
      try {
        indexed = await this.scan.rescanSubtitleFile(job.libraryId!, saved.relPath);
      } catch (err) {
        this.logError(`GPU worker: could not index ${saved.name}:`, err);
      }
      const linked = indexed && this.autoLink(job, saved.relPath);
      this.update(id, {
        state: 'done',
        stage: null,
        progress: 1,
        linked: linked ? 1 : 0,
        finished_at: this.now(),
        lease_expires_at: null,
      });
      this.log(`GPU worker: job ${id} saved ${saved.relPath}${linked ? ' (linked)' : ''}`);
      return this.get(id)!;
    } finally {
      this.saving.delete(id);
    }
  }

  /** Links the new subtitles only if the book's link is the one the job was queued with. */
  private autoLink(job: WorkerJob, subtitleRelPath: string): boolean {
    const queuedWith = (
      this.db.prepare('SELECT link_confirmed_at FROM worker_jobs WHERE id = ?').get(job.id) as {
        link_confirmed_at: number | null;
      }
    ).link_confirmed_at;
    const current = getLink(this.db, job.userId, job.bookId!);
    if (
      !current ||
      current.state !== 'linked' ||
      current.confirmedAt !== queuedWith ||
      current.folderRelPath !== job.audioFolderRelPath ||
      current.fileName !== job.audioFileName
    ) {
      return false;
    }
    saveLink(
      this.db,
      job.userId,
      { ...current, subtitleState: 'linked', subtitleRelPath, confirmedAt: this.now() },
      // New subtitles, even when the name is the one of an earlier result.
      { newFiles: true },
    );
    return true;
  }

  /** An error for the page: no server folders. */
  private plain(message: string): string {
    return shortenPaths(message, [this.scan.root]);
  }
}
