/**
 * The worker's settings: C:\ttsu-worker\config.json (or the file named by
 * TTSU_WORKER_CONFIG). Only serverUrl and token are required; everything else has a
 * default. Thresholds are settings, not fixed values.
 */
import fs from 'fs';
import path from 'path';

/**
 * The SubPlz image, pinned by digest (decided 2026-11-12): kanjieater/subplz:latest as
 * published on 2025-10-24 (no SubPlz image was on the PC to copy the version from).
 * Changed only on purpose, never to "latest".
 */
export const PINNED_IMAGE =
  'kanjieater/subplz@sha256:58cddc13c51789d65edb2b81ef47b2dd76613e54f9c4726cc96d94f2aff7b310';

/**
 * WP17: the TTS program's image, built on this PC from apps/gpu-worker/tts (main.js
 * build-tts; Irodori-TTS pinned to a commit there). Bump the tag when its Dockerfile changes,
 * so every Windows account builds the new one; ttsu_tts.py and kana.py run from the worker's
 * own folder (tts.ts, ttsProgramMount). 2: the `serve` mode (Season 2
 * Phase 12 session 3, the voice kept loaded).
 */
export const TTS_IMAGE = 'ttsu-irodori:3';

/**
 * The voices of languages other than Japanese (audio.cpp, pinned by digest in its Dockerfile),
 * built on this PC from apps/gpu-worker/voices (main.js build-voices). Bump the tag whenever that
 * folder changes.
 */
export const VOICES_IMAGE = 'ttsu-voices:2';

/**
 * Manga part E (1.5.0): the OCR images, built on this PC from apps/gpu-worker/ocr by
 * `main.js build-ocr`. Bump a tag whenever its folder changes.
 */
export const OCR_IMAGE = 'ttsu-ocr:4';
export const NDLOCR_IMAGE = 'ttsu-ocr-ndlocr:4';

export interface WorkerSettings {
  /** The reader's server (the storage server), e.g. http://192.168.1.5:3081. */
  serverUrl: string;
  /** A GPU worker token (`cli token worker`). */
  token: string;
  /** SubPlz's model cache (decided default folder), mounted at /config (see subplz.ts). */
  cacheDir: string;
  /** Temporary job folders; plain ASCII without spaces (the real paths have neither). */
  workDir: string;
  /** Logs (worker.log, worker.log.1). */
  logDir: string;
  image: string;
  /** The docker command. */
  dockerPath: string;
  /** Tests only: arguments put before docker's own (dockerPath = node, this = a script). */
  dockerPrefixArgs: string[];
  /** 1.13.0: the launcher gives up after this many crashes in a row. */
  maxCrashes: number;
  /** SubPlz is stopped after this long (hours). */
  maxRunHours: number;
  /** Memory SubPlz may use for a book that is not Japanese (GB). */
  recognitionMemoryGB: number;
  /** Free space kept on the work folder's drive besides the job's files (GB). */
  minFreeGB: number;
  /** worker.log is rotated at this size (MB). */
  logMaxMB: number;
  /** How often a running job reports to the server (seconds). */
  reportSeconds: number;
  /** Server requests that take longer fail (seconds); downloads have no limit. */
  requestTimeoutSeconds: number;
  /** WP17: the TTS program's image (built by `main.js build-tts`). */
  ttsImage: string;
  /** The image of the voices for other languages (built by `main.js build-voices`). */
  voicesImage: string;
  /** The Docker volume with its models' fast copies (made by the program itself). */
  voicesFastVolume: string;
  /** WP17: TTS models, shared by every Windows account (one folder per model and version). */
  ttsModelsDir: string;
  /** WP17: sentences per model call (more is faster but needs more GPU memory). */
  ttsBatchSize: number;
  /** WP17: a TTS run that shows no progress for this long is stopped (minutes). */
  ttsChapterMaxMinutes: number;
  /** WP17: model precision on the GPU ('bf16' or 'fp32'). */
  ttsPrecision: string;
  /**
   * Season 2 Phase 12 session 3: how long an idle check-in may wait on the server for work
   * (seconds); the server answers at once when there is some.
   */
  idleWaitSeconds: number;
  /**
   * Read-aloud: a batch the voice process hasn't read within this long stops it (the batch is
   * reported; the next one loads the voice again), seconds.
   */
  liveReadMaxSeconds: number;
  /** 1.11.0: another speaker program than the one main.js pull-speakers installs (tests). */
  speakerProgramPath: string;
  /** Arguments before the speaker program's own (tests run a stand-in with node). */
  speakerProgramPrefixArgs: string[];
  /** 1.11.0: processor threads of the speaker model; it runs below normal priority. */
  speakerThreads: number;
  /** 1.11.0: the speaker model waits, or steps aside, above this share of the PC's memory (%). */
  speakerMemoryMaxPercent: number;
  /**
   * 1.11.0: really free memory (MiB) the speaker model leaves for other programs. Windows doesn't
   * count a mapped model file in the share above, so that one alone let it fill the PC (0 GB free,
   * 2026-12-25).
   */
  speakerMemoryFreeMiB: number;
  /** Session 5: speaker models (GGUF files), shared by every Windows account. */
  speakerModelsDir: string;
  /** Session 5: the local port llama.cpp's server listens on (127.0.0.1 only). */
  speakerPort: number;
  /** Session 5: loading the speaker model may take this long (minutes). */
  speakerLoadMaxMinutes: number;
  /** Session 5: one request to the speaker model may take this long (minutes). */
  speakerRequestMaxMinutes: number;
  /**
   * Session 5: graphics memory (MiB) the speaker model leaves free of what is really free now
   * (speaker-program.ts works out llama.cpp's
   * --fit-target). Too little and Windows swaps the model's memory when other programs draw.
   */
  speakerGpuMarginMiB: number;
  /** Session 5: where models are downloaded from (tests: a local stand-in). */
  huggingFaceUrl: string;
  /** Manga part E: the OCR image (mokuro + the bubble readers, book.py). */
  ocrImage: string;
  /** Manga part E: NDLOCR-Lite's image (scans and art). */
  ndlocrImage: string;
  /** Manga part E: OCR models shared by every Windows account (mounted at /models). */
  ocrModelsDir: string;
  /**
   * Manga part E: a Docker volume holding the page readers' models, mounted at /fast: Qwen3-VL-8B
   * (folder qwen3-vl-8b) and, 1.5.4, copies of PaddleOCR-VL, manga-ocr and the text detector
   * (`main.js ocr-models`). They load in seconds there, a minute or more from a Windows folder.
   */
  ocrFastVolume: string;
  /** Manga part E: an OCR step that shows no progress for this long is stopped (minutes). */
  ocrStepMaxMinutes: number;
  /** Manga part E: processor cores NDLOCR-Lite may use. */
  ndlocrCpus: number;
  /**
   * 1.5.4: manga-ocr readers working on one book's pages at once (each loads its own models,
   * ~0.9 GB of graphics memory). Measured: 2 do 1.5x the work of 1 in the same time, 3 no more.
   */
  ocrMokuroReaders: number;
}

export const DEFAULTS: Omit<WorkerSettings, 'serverUrl' | 'token'> = {
  cacheDir: 'C:\\Data\\Japanese\\Books\\SyncCache',
  workDir: 'C:\\ttsu-worker\\work',
  logDir: 'C:\\ttsu-worker\\logs',
  image: PINNED_IMAGE,
  dockerPath: 'docker',
  dockerPrefixArgs: [],
  maxCrashes: 5,
  maxRunHours: 8,
  recognitionMemoryGB: 6,
  minFreeGB: 5,
  logMaxMB: 5,
  reportSeconds: 10,
  requestTimeoutSeconds: 30,
  ttsImage: TTS_IMAGE,
  voicesImage: VOICES_IMAGE,
  voicesFastVolume: 'ttsu-voice-models',
  ttsModelsDir: 'C:\\Data\\LLM\\Models\\ttsu-reader-tts',
  ttsBatchSize: 8,
  ttsChapterMaxMinutes: 120,
  ttsPrecision: 'bf16',
  idleWaitSeconds: 25,
  liveReadMaxSeconds: 120,
  speakerProgramPath: '',
  speakerProgramPrefixArgs: [] as string[],
  speakerThreads: 8,
  speakerMemoryMaxPercent: 89,
  speakerMemoryFreeMiB: 8192,
  speakerModelsDir: 'C:\\Data\\LLM\\Models\\ttsu-reader-speakers',
  speakerPort: 8791,
  speakerLoadMaxMinutes: 30,
  speakerRequestMaxMinutes: 10,
  // 1.11.0: 3 GB really free. The 4 GB before were counted from what llama.cpp believed was free.
  speakerGpuMarginMiB: 3072,
  huggingFaceUrl: 'https://huggingface.co',
  ocrImage: OCR_IMAGE,
  ndlocrImage: NDLOCR_IMAGE,
  ocrModelsDir: 'C:\\Data\\LLM\\Models\\ttsu-reader-ocr',
  ocrFastVolume: 'ttsu-ocr-models',
  ocrStepMaxMinutes: 60,
  ndlocrCpus: 8,
  ocrMokuroReaders: 2,
};

export class ConfigError extends Error {}

/** Plain ASCII, no spaces: a path Docker and SubPlz take as it is. */
export function isPlainPath(p: string): boolean {
  return /^[A-Za-z0-9:\\/._-]+$/.test(p);
}

function num(raw: Record<string, unknown>, key: keyof WorkerSettings, min: number): number {
  const v = raw[key];
  const fallback = DEFAULTS[key as keyof typeof DEFAULTS] as number;
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) {
    throw new ConfigError(`${key} must be a number of at least ${min}`);
  }
  return v;
}

function str(raw: Record<string, unknown>, key: keyof WorkerSettings): string {
  const v = raw[key];
  const fallback = DEFAULTS[key as keyof typeof DEFAULTS] as string;
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v !== 'string') throw new ConfigError(`${key} must be text`);
  return v.trim();
}

/** Checks a parsed config.json and fills in the defaults. */
export function parseSettings(raw: unknown): WorkerSettings {
  if (!raw || typeof raw !== 'object') throw new ConfigError('config.json must be an object');
  const r = raw as Record<string, unknown>;
  const serverUrl = typeof r.serverUrl === 'string' ? r.serverUrl.trim().replace(/\/+$/, '') : '';
  if (!/^https?:\/\/[^/]+/.test(serverUrl)) {
    throw new ConfigError('serverUrl must be the server address, e.g. http://192.168.1.5:3081');
  }
  const token = typeof r.token === 'string' ? r.token.trim() : '';
  if (!/^ttsu_[A-Za-z0-9_-]{20,}$/.test(token)) {
    throw new ConfigError(
      'token must be a GPU worker token (made on the NAS with: cli token worker "PC GPU worker")',
    );
  }
  const workDir = str(r, 'workDir');
  if (!isPlainPath(workDir)) {
    throw new ConfigError(
      `workDir must be a plain path without spaces or other special characters: ${workDir}`,
    );
  }
  const prefix = r.dockerPrefixArgs;
  if (
    prefix !== undefined &&
    !(Array.isArray(prefix) && prefix.every((a) => typeof a === 'string'))
  ) {
    throw new ConfigError('dockerPrefixArgs must be a list of text');
  }
  const programPrefix = r.speakerProgramPrefixArgs;
  if (
    programPrefix !== undefined &&
    !(Array.isArray(programPrefix) && programPrefix.every((a) => typeof a === 'string'))
  ) {
    throw new ConfigError('speakerProgramPrefixArgs must be a list of text');
  }
  return {
    serverUrl,
    token,
    cacheDir: str(r, 'cacheDir'),
    workDir,
    logDir: str(r, 'logDir'),
    image: str(r, 'image'),
    dockerPath: str(r, 'dockerPath'),
    dockerPrefixArgs: (prefix as string[] | undefined) ?? [],
    maxCrashes: Math.round(num(r, 'maxCrashes', 1)),
    maxRunHours: num(r, 'maxRunHours', 0.001),
    recognitionMemoryGB: num(r, 'recognitionMemoryGB', 1),
    minFreeGB: num(r, 'minFreeGB', 0),
    logMaxMB: num(r, 'logMaxMB', 0.01),
    reportSeconds: num(r, 'reportSeconds', 0.05),
    requestTimeoutSeconds: num(r, 'requestTimeoutSeconds', 1),
    ttsImage: str(r, 'ttsImage'),
    voicesImage: str(r, 'voicesImage'),
    voicesFastVolume: str(r, 'voicesFastVolume'),
    ttsModelsDir: str(r, 'ttsModelsDir'),
    ttsBatchSize: Math.max(1, Math.round(num(r, 'ttsBatchSize', 1))),
    ttsChapterMaxMinutes: num(r, 'ttsChapterMaxMinutes', 0.01),
    idleWaitSeconds: Math.min(60, num(r, 'idleWaitSeconds', 0)),
    liveReadMaxSeconds: num(r, 'liveReadMaxSeconds', 1),
    speakerProgramPath: str(r, 'speakerProgramPath'),
    speakerProgramPrefixArgs: (programPrefix as string[] | undefined) ?? [],
    speakerThreads: Math.max(1, Math.round(num(r, 'speakerThreads', 1))),
    speakerMemoryMaxPercent: Math.min(100, num(r, 'speakerMemoryMaxPercent', 1)),
    speakerMemoryFreeMiB: Math.round(num(r, 'speakerMemoryFreeMiB', 0)),
    speakerModelsDir: str(r, 'speakerModelsDir'),
    speakerPort: Math.round(num(r, 'speakerPort', 1024)),
    speakerLoadMaxMinutes: num(r, 'speakerLoadMaxMinutes', 0.01),
    speakerRequestMaxMinutes: num(r, 'speakerRequestMaxMinutes', 0.01),
    speakerGpuMarginMiB: Math.round(num(r, 'speakerGpuMarginMiB', 0)),
    huggingFaceUrl: str(r, 'huggingFaceUrl').replace(/\/+$/, ''),
    ocrImage: str(r, 'ocrImage'),
    ndlocrImage: str(r, 'ndlocrImage'),
    ocrModelsDir: str(r, 'ocrModelsDir'),
    ocrFastVolume: str(r, 'ocrFastVolume'),
    ocrStepMaxMinutes: num(r, 'ocrStepMaxMinutes', 0.01),
    ndlocrCpus: Math.max(1, Math.round(num(r, 'ndlocrCpus', 1))),
    ocrMokuroReaders: Math.max(1, Math.round(num(r, 'ocrMokuroReaders', 1))),
    ttsPrecision: ((p) => {
      if (p !== 'bf16' && p !== 'fp32') throw new ConfigError('ttsPrecision must be bf16 or fp32');
      return p;
    })(str(r, 'ttsPrecision')),
  };
}

/** The config file: TTSU_WORKER_CONFIG, else config.json next to the app folder. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.TTSU_WORKER_CONFIG || path.join(__dirname, '..', 'config.json');
}

export function loadSettings(file: string): WorkerSettings {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new ConfigError(`No config file at ${file} (copy config.example.json and fill it in)`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new ConfigError(`${file} is not valid JSON: ${(err as Error).message}`);
  }
  return parseSettings(raw);
}
