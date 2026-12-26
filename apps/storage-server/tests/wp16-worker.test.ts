/**
 * WP16: the GPU worker (apps/gpu-worker) against a real storage server on a local port,
 * with a fake `docker` (tests/fixtures/wp16/fake-docker.cjs) in place of Docker Desktop
 * and SubPlz. Checks the exact `docker run` call, the plain ASCII job folder, progress
 * reports, failures with SubPlz's last lines, stopping (docker kill), the time limit,
 * Docker problems, pause, and that the job folder is always removed.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import type { AddressInfo } from 'net';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerApi } from '../../gpu-worker/src/api';
import {
  ConfigError,
  DEFAULTS,
  isPlainPath,
  parseSettings,
  PINNED_IMAGE,
  type WorkerSettings,
} from '../../gpu-worker/src/config';
import { memoryLogger } from '../../gpu-worker/src/log';
import {
  cutPlaces,
  longestPartMinutes,
  longestPause,
  quietest,
} from '../../gpu-worker/src/long-chapters';
import { LineSplitter, subplzArgs, SubplzProgress, Tail } from '../../gpu-worker/src/subplz';
import {
  audioNameFor,
  jobProgress,
  plainError,
  Worker,
  WORKER_VERSION,
} from '../../gpu-worker/src/worker';
import type { AudioScanService } from '../src/audio/scan-service';
import type { WorkerConfig } from '../src/config';
import { hangLimits } from './helpers/limits';
import type { IndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';
import { HITSUJI, HITSUJI_FOLDER, jobEnv, type JobEnv, SPY } from './helpers/worker-env';
import { until } from './helpers/wait';

const FAKE_DOCKER = path.join(__dirname, 'fixtures', 'wp16', 'fake-docker.cjs');

const envs: IndexerEnv[] = [];
const services: AudioScanService[] = [];
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  delete process.env.FAKE_DOCKER_MODE;
  delete process.env.FAKE_DOCKER_STATE;
  while (closers.length) await closers.pop()!();
  while (services.length) await services.pop()!.stop();
  while (envs.length) await envs.pop()!.close();
});

const TOKEN = `ttsu_${'a'.repeat(43)}`;

describe('worker settings and helpers', () => {
  it('fills in the defaults and refuses a bad config', () => {
    const s = parseSettings({ serverUrl: 'http://192.168.1.5:3081/', token: TOKEN });
    expect(s).toMatchObject({
      serverUrl: 'http://192.168.1.5:3081',
      cacheDir: 'C:\\Data\\Japanese\\Books\\SyncCache',
      workDir: 'C:\\ttsu-worker\\work',
      image: PINNED_IMAGE,
      maxRunHours: 8,
    });
    expect(PINNED_IMAGE).toBe(
      'kanjieater/subplz@sha256:58cddc13c51789d65edb2b81ef47b2dd76613e54f9c4726cc96d94f2aff7b310',
    );
    expect(() => parseSettings({ serverUrl: 'nas', token: TOKEN })).toThrow(ConfigError);
    expect(() => parseSettings({ serverUrl: 'http://x', token: 'abc' })).toThrow(/worker token/);
    // The work folder must be plain: the real folders have spaces and Japanese characters.
    expect(() =>
      parseSettings({ serverUrl: 'http://x', token: TOKEN, workDir: 'C:\\本 の\\work' }),
    ).toThrow(/plain path/);
    // The cache folder may be anything (it is one docker argument).
    expect(
      parseSettings({ serverUrl: 'http://x', token: TOKEN, cacheDir: 'D:\\My Books\\同期' })
        .cacheDir,
    ).toBe('D:\\My Books\\同期');
    expect(() =>
      parseSettings({ serverUrl: 'http://x', token: TOKEN, maxRunHours: 'eight' }),
    ).toThrow(/maxRunHours/);
    expect(isPlainPath(DEFAULTS.workDir)).toBe(true);
  });

  it('builds exactly the manual SubPlz call, plus only a container name', () => {
    expect(
      subplzArgs({
        jobId: 12,
        jobDir: 'C:\\ttsu-worker\\work\\job-12',
        cacheDir: 'C:\\Data\\Japanese\\Books\\SyncCache',
        image: PINNED_IMAGE,
      }),
    ).toEqual([
      'run',
      '--rm',
      '--gpus',
      'all',
      '--name',
      'ttsu-subplz-12',
      '-v',
      'C:\\ttsu-worker\\work\\job-12:/sync',
      '-v',
      'C:\\Data\\Japanese\\Books\\SyncCache:/config',
      PINNED_IMAGE,
      'sync',
      '-d',
      '/sync/book',
    ]);
  });

  it('only has a book in another language written down, within its memory limit', () => {
    const base = {
      jobId: 12,
      jobDir: 'C:\\ttsu-worker\\work\\job-12',
      cacheDir: 'C:\\Data\\Japanese\\Books\\SyncCache',
      image: PINNED_IMAGE,
    };
    const japanese = subplzArgs(base);
    expect(subplzArgs({ ...base, memoryGB: 6 })).toEqual(japanese);
    const english = subplzArgs({ ...base, language: 'en', memoryGB: 6 });
    expect(english.slice(-6)).toEqual([
      PINNED_IMAGE,
      'gen',
      '-d',
      '/sync/book',
      '--language',
      'en',
    ]);
    expect(english.join(' ')).toContain('--memory 6g --memory-swap 6g');
    // Anything that is not a plain language code never reaches the command line.
    expect(subplzArgs({ ...base, language: 'en --model large' })).toEqual(japanese);
    expect(subplzArgs({ ...base, language: '' })).toEqual(japanese);
  });

  it('cuts only a chapter that needs more memory than SubPlz gets, in a pause', () => {
    const longest = longestPartMinutes(6) * 60;
    expect(cutPlaces({ start: 0, end: 88 * 60 }, longest)).toEqual([]);
    const places = cutPlaces({ start: 600, end: 600 + 10 * 3600 }, longest);
    const ends = [600, ...places, 600 + 10 * 3600];
    expect(Math.max(...ends.slice(1).map((e, i) => e - ends[i]))).toBeLessThanOrEqual(3600);
    const heard =
      'silence_start: 3.1\nsilence_end: 3.5 | silence_duration: 0.4\n' +
      'silence_start: 70\nsilence_end: 72 | silence_duration: 2\nsilence_start: 119';
    expect(longestPause(heard, 1000)).toBe(1071);
    expect(longestPause('nothing', 1000)).toBeNull();
    // Music under the voice: no silence, so the quietest half second.
    const level = (at: number, db: number) =>
      `frame:1 pts:1 pts_time:${at}\nlavfi.astats.Overall.RMS_level=${db}\n`;
    expect(quietest(level(0, -21.5) + level(40, -27.1) + level(90, -22), 1000)).toBe(1040.25);
    expect(quietest('', 1000)).toBeNull();
  });

  it('turns SubPlz lines into one progress for the whole run', () => {
    // Lines as the pinned image prints them (from a real run, 2026-11-12).
    const at = (msg: string, level = 'TQDM') =>
      `\u001b[32m2026-11-12 20:28:32\u001b[0m | ${level.padEnd(8)} | P:1 | ${msg}`;
    const p = new SubplzProgress(1000);
    p.feed(at('0%|          | 0/3087 [00:00<?, ?it/s]')); // reading the book: ignored
    expect(p.value()).toBeNull();
    p.feed(at('Transcribe:  50%|#####     | 200.00/400.00 [00:35<00:14, 46.52sec/s]'));
    expect(p.value()).toBeCloseTo(0.2 * 0.95);
    p.feed(at('[A'));
    p.feed(at('Transcribe: 100%|##########| 400.00/400.00 [00:35<00:00, 46.52sec/s]'));
    expect(p.value()).toBeCloseTo(0.4 * 0.95);
    // The next chapter's bar starts at 0: the whole run keeps going up.
    p.feed(at('Transcribe:   1%|          | 4.52/600.00 [00:00<02:18,  6.44sec/s]'));
    expect(p.value()).toBeCloseTo(((400 + 4.52) / 1000) * 0.95);
    p.feed(at('Transcribe:  50%|#####     | 300.00/600.00 [00:10<00:10, 45.00sec/s]'));
    expect(p.value()).toBeCloseTo(0.7 * 0.95);
    // A chapter's after-bar in " seconds" (no "Transcribe:") changes nothing.
    p.feed(at('第一章: 100%|##########| 400/400 [00:00<00:00, 9.99k seconds/s]'));
    expect(p.value()).toBeCloseTo(0.7 * 0.95);
    p.feed(at("✅ Transcription successful with model 'tiny' on 'cuda'.", 'SUCCESS'));
    expect(p.value()).toBeCloseTo(0.95);
    p.feed(at('100%|##########| 1/1 [00:00<00:00,  5.79it/s]')); // one item: ignored
    expect(p.value()).toBeCloseTo(0.95);
    p.feed(at('0%|          | 0/8 [00:00<?, ?it/s]'));
    p.feed(at(' 50%|#####     | 4/8 [00:22<00:25,  6.41s/it]'));
    expect(p.value()).toBeCloseTo(0.975);
    p.feed(at('100%|##########| 8/8 [00:40<00:00,  5.00s/it]'));
    expect(p.value()).toBeCloseTo(1);
    // Without the audio's length: nothing until matching.
    const q = new SubplzProgress(null);
    q.feed(at('Transcribe:  50%|#####     | 200.00/400.00 [00:35<00:14, 46.52sec/s]'));
    expect(q.value()).toBeNull();
    q.feed(at("✅ Transcription successful with model 'tiny' on 'cuda'.", 'SUCCESS'));
    expect(q.value()).toBeCloseTo(0.95);
    // Whole job: download up to 2 %, SubPlz up to 98 %.
    expect(jobProgress(0)).toBeCloseTo(0.02);
    expect(jobProgress(1)).toBeCloseTo(0.98);
    expect(jobProgress(null)).toBeNull();
    const lines: string[] = [];
    const split = new LineSplitter((l) => lines.push(l));
    split.push('a\r\nb');
    split.push('\rc\n\nd');
    expect(lines).toEqual(['a', 'b', 'c']);
  });

  it('keeps the last lines of output', () => {
    const tail = new Tail(3);
    tail.push('a\nb\n 10%|█|\r 20%|██|\r');
    tail.push(' 30%|███|\nc\nd');
    expect(tail.text()).toBe(' 30%|███|\nc\nd');
    // Plain ASCII, the file's own extension, and one name per audiobook (SubPlz's cache).
    const a = audioNameFor('羊と鋼の森 [B0X].M4B', 1000);
    expect(a).toMatch(/^audio-[0-9a-f]{16}\.m4b$/);
    expect(audioNameFor('羊と鋼の森 [B0X].M4B', 1000)).toBe(a);
    expect(audioNameFor('羊と鋼の森 [B0X].M4B', 1001)).not.toBe(a);
    expect(audioNameFor('羊と鋼の森 [B0Y].M4B', 1000)).not.toBe(a);
    expect(audioNameFor('01.mp3', 5)).toMatch(/^audio-[0-9a-f]{16}\.mp3$/);
    expect(audioNameFor('01.flac', 5)).toMatch(/^audio-[0-9a-f]{16}\.m4b$/);
    expect(plainError('ENOENT C:\\ttsu-worker\\work\\job-3\\book', 'C:\\ttsu-worker\\work')).toBe(
      'ENOENT <work folder>\\job-3\\book',
    );
  });
});

/** A storage server on a local port, the book linked, a worker on the fake docker. */
async function workerEnv(
  mode: string,
  {
    config = {},
    settings = {},
  }: { config?: Partial<WorkerConfig>; settings?: Partial<WorkerSettings> } = {},
) {
  const t = await jobEnv({ envs, services }, config);
  const server = t.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  closers.push(() => new Promise((r) => server.close(() => r())));
  const port = (server.address() as AddressInfo).port;
  const state = makeTempDir('wp16-docker');
  process.env.FAKE_DOCKER_MODE = mode;
  process.env.FAKE_DOCKER_STATE = state;
  const workDir = path.join(makeTempDir('wp16-work'), 'work');
  const s: WorkerSettings = {
    ...hangLimits(DEFAULTS),
    // Any file that is there: no speaker job runs here.
    speakerProgramPath: process.execPath,
    serverUrl: `http://127.0.0.1:${port}`,
    token: t.worker.Authorization.slice('Bearer '.length),
    cacheDir: path.join(makeTempDir('wp16-cache'), 'Sync Cache 同期'),
    workDir,
    logDir: path.join(workDir, '..', 'logs'),
    dockerPath: process.execPath,
    dockerPrefixArgs: [FAKE_DOCKER],
    reportSeconds: 0.05,
    // Season 2 Phase 12 session 3 (1.2.0): the idle check-in waits on the server; short here.
    idleWaitSeconds: 0.2,
    ...settings,
  };
  const sent: { path: string; body: any }[] = [];
  const recordingFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (init?.body && typeof init.body === 'string') {
      sent.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    }
    return fetch(input, init);
  };
  const api = new ServerApi({ ...s, fetchImpl: recordingFetch });
  const log = memoryLogger();
  const worker = new Worker({ settings: s, api, log, freeBytes: async () => null });
  const calls = () =>
    fs.existsSync(path.join(state, 'calls.jsonl'))
      ? fs
          .readFileSync(path.join(state, 'calls.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as string[])
      : [];
  return { ...t, s, api, worker, log, sent, calls, state };
}

async function queued(t: JobEnv): Promise<number> {
  expect((await t.linkAudio(HITSUJI, HITSUJI_FOLDER)).status).toBe(200);
  const res = await t.queue(HITSUJI);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body.job.id;
}

async function waitFor<T>(fn: () => Promise<T> | T, ok: (v: T) => boolean) {
  let last: T | undefined;
  await until(
    'the awaited value',
    async () => {
      last = await fn();
      return ok(last);
    },
    { every: 50 },
  ).catch((err: Error) => {
    throw new Error(`${err.message}; last value ${JSON.stringify(last)}`);
  });
  return last as T;
}

describe('the worker against the server', () => {
  it('runs a job: ASCII job folder, the exact docker call, upload, link, clean-up', async () => {
    const t = await workerEnv('progress');
    const id = await queued(t);
    expect(await t.worker.tick()).toBe(0);

    const job = await t.latest(HITSUJI);
    expect(job, JSON.stringify(t.log.lines)).toMatchObject({ state: 'done', linked: true });
    const rel = `japanese-srt/_generated/${HITSUJI}.srt`;
    const saved = fs.readFileSync(path.join(t.root, rel), 'utf8');
    // The fake SubPlz lists what it found in /sync/book: plain names only.
    expect(saved).toMatch(/\naudio-[0-9a-f]{16}\.m4b,book\.epub\n/);
    expect((await t.link(HITSUJI)).subtitleRelPath).toBe(rel);

    const run = t.calls().find((c) => c[0] === 'run')!;
    expect(run).toEqual(
      subplzArgs({
        jobId: id,
        jobDir: path.join(t.s.workDir, `job-${id}`),
        cacheDir: t.s.cacheDir,
        image: PINNED_IMAGE,
      }),
    );
    // WP17: image checks (SubPlz, then the TTS program; 1.7.0: other languages' voices).
    expect(t.calls().map((c) => c[0])).toEqual([
      'info',
      'image',
      'image',
      'image',
      'image',
      'image',
      'run',
    ]);
    // Reports: downloading up to 1, then SubPlz's own percentages, then uploading.
    const reports = t.sent.filter((x) => x.path.endsWith('/progress')).map((x) => x.body);
    expect(reports.some((r) => r.stage === 'downloading')).toBe(true);
    expect(reports.some((r) => r.stage === 'syncing' && r.progress >= 0.3)).toBe(true);
    // One progress for the whole job: it only goes up, and downloading stays under 2 %.
    const values = reports.map((r) => r.progress).filter((v) => v !== null);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(reports.filter((r) => r.stage === 'downloading').every((r) => r.progress <= 0.02)).toBe(
      true,
    );
    expect(reports.some((r) => r.stage === 'uploading' && r.progress === 0.98)).toBe(true);
    expect(reports.some((r) => r.stage === 'uploading')).toBe(true);
    const hb = t.sent.find((x) => x.path.endsWith('/heartbeat'))!.body;
    expect(hb).toMatchObject({ version: WORKER_VERSION, image: PINNED_IMAGE, problem: null });
    // Nothing left on the PC.
    expect(fs.readdirSync(t.s.workDir)).toEqual([]);
    // Idle: nothing to do (1.2.0: the check-in waited on the server; at most a second more).
    expect(await t.worker.tick()).toBeLessThanOrEqual(1);
  });

  it("never gives a book the transcript SubPlz cached for another book's audio", async () => {
    // Found 2026-11-12: every audio was `audio.m4b`, and SubPlz's cache (one transcript per
    // file name and chapter) gave the second book the first book's chapter.
    const t = await workerEnv('ok');
    await queued(t);
    await t.worker.tick();
    expect(await t.latest(HITSUJI)).toMatchObject({ state: 'done', linked: true });
    const spyFolder = 'japanese/_Unknown/スパイ教室/Vol 2 - スパイ教室02 《愛娘》のグレーテ';
    expect((await t.linkAudio(SPY, spyFolder)).status).toBe(200);
    // That book has archive subtitles: make new ones anyway.
    expect((await t.queue(SPY, { force: true })).status).toBe(202);
    await t.worker.tick();
    expect(await t.latest(SPY)).toMatchObject({ state: 'done', linked: true });

    const transcript = (rel: string) =>
      /transcript: (.*)/.exec(fs.readFileSync(path.join(t.root, rel), 'utf8'))![1];
    /** What the fake SubPlz "transcribes" from an audio file: its hash. */
    const heard = (folder: string) => {
      const dir = path.join(t.root, folder);
      const m4b = fs.readdirSync(dir).find((f) => f.endsWith('.m4b'))!;
      const hash = createHash('sha256').update(fs.readFileSync(path.join(dir, m4b)));
      return `audio ${hash.digest('hex').slice(0, 16)}`;
    };
    const hitsujiSrt = (await t.link(HITSUJI)).subtitleRelPath;
    const spySrt = (await t.link(SPY)).subtitleRelPath;
    expect(heard(spyFolder)).not.toBe(heard(HITSUJI_FOLDER));
    expect(transcript(hitsujiSrt)).toBe(heard(HITSUJI_FOLDER));
    expect(transcript(spySrt)).toBe(heard(spyFolder));
    // Two cached transcripts, one per audiobook.
    expect(fs.readdirSync(path.join(t.s.cacheDir, 'cache'))).toHaveLength(2);

    // The same audiobook again (e.g. a retry) reuses its own transcript.
    expect((await t.queue(HITSUJI, { force: true })).status).toBe(202);
    await t.worker.tick();
    expect(await t.latest(HITSUJI)).toMatchObject({ state: 'done' });
    expect(fs.readdirSync(path.join(t.s.cacheDir, 'cache'))).toHaveLength(2);
    expect(fs.readdirSync(t.s.workDir)).toEqual([]);
  });

  it('reports SubPlz failures with its last lines and cleans up', async () => {
    for (const [mode, error] of [
      ['fail', 'SubPlz failed (exit code 1): ValueError: no text'],
      ['oom', 'SubPlz was stopped by the system (out of memory?)'],
      ['nosrt', 'SubPlz finished without making a subtitle file'],
    ] as const) {
      const t = await workerEnv(mode);
      await queued(t);
      await t.worker.tick();
      const job = await t.latest(HITSUJI);
      expect(job, mode).toMatchObject({ state: 'failed', error });
      if (mode === 'fail') expect(job.logTail).toContain('Traceback');
      expect(fs.readdirSync(t.s.workDir), mode).toEqual([]);
      expect(fs.existsSync(path.join(t.root, 'japanese-srt', '_generated')), mode).toBe(false);
    }
  });

  it('goes on after the saved chapters when a book in English passes the memory limit', async () => {
    for (const [language, runs, state] of [
      ['en', 3, 'done'],
      [undefined, 1, 'failed'],
    ] as const) {
      const t = await workerEnv('oom-chapters');
      const claim = t.api.claim.bind(t.api);
      t.api.claim = async (...a: Parameters<typeof claim>) => {
        const c = await claim(...a);
        if (c) Object.assign(c, { language, audioSeconds: 1000 });
        return c;
      };
      await queued(t);
      await t.worker.tick();
      expect(await t.latest(HITSUJI), String(language)).toMatchObject({ state });
      expect(t.calls().filter((c) => c[0] === 'run')).toHaveLength(runs);
    }
  });

  it('stops SubPlz with docker kill when the job is stopped in the reader', async () => {
    const t = await workerEnv('hang');
    const id = await queued(t);
    const running = t.worker.tick();
    await waitFor(
      () => t.latest(HITSUJI),
      (j) => j.stage === 'syncing',
    );
    await waitFor(
      () => fs.existsSync(path.join(t.state, `ttsu-subplz-${id}.pid`)),
      (v) => v,
    );
    await request(t.app).post(`/api/v1/audio/subtitle-jobs/${id}/cancel`).set(t.auth);
    await running;
    expect(await t.latest(HITSUJI)).toMatchObject({ state: 'cancelled' });
    expect(t.calls()).toContainEqual(['kill', `ttsu-subplz-${id}`]);
    expect(fs.readdirSync(t.s.workDir)).toEqual([]);
  });

  it('stops SubPlz after the time limit', async () => {
    const t = await workerEnv('hang', { settings: { maxRunHours: 0.0003 } });
    const id = await queued(t);
    await t.worker.tick();
    const job = await t.latest(HITSUJI);
    expect(job.state).toBe('failed');
    expect(job.error).toMatch(/ran longer than 0.0003 hours/);
    expect(t.calls()).toContainEqual(['kill', `ttsu-subplz-${id}`]);
  });

  it('takes no job while Docker or the image is missing, or while paused', async () => {
    for (const [mode, problem] of [
      ['no-docker', 'Docker Desktop is not running on the PC'],
      [
        'no-image',
        // WP17: every program is missing in this mode (session 5: the speaker program too).
        `The SubPlz image is not on the PC (docker pull ${PINNED_IMAGE}); The TTS program is not on the PC (node main.js build-tts); The speaker program is not on the PC (node main.js pull-speakers); The page reading program is not on the PC (node main.js build-ocr)`,
      ],
    ] as const) {
      const t = await workerEnv(mode);
      if (mode === 'no-image') t.s.speakerProgramPath = path.join(__dirname, 'not-there.exe');
      await queued(t);
      expect(await t.worker.tick()).toBeLessThanOrEqual(1);
      expect((await t.latest(HITSUJI)).state).toBe('queued');
      const status = await t.status();
      expect(status).toMatchObject({ online: true, problem });
      expect(t.calls().some((c) => c[0] === 'run')).toBe(false);
    }
    const t = await workerEnv('ok');
    await queued(t);
    await request(t.app).put('/api/v1/gpu-worker/paused').set(t.auth).send({ paused: true });
    await t.worker.tick();
    expect((await t.latest(HITSUJI)).state).toBe('queued');
    expect((await t.status()).problem).toBeNull();
  });

  it('removes job folders left by an earlier run, and only those', async () => {
    const t = await workerEnv('ok');
    fs.mkdirSync(path.join(t.s.workDir, 'job-99', 'book'), { recursive: true });
    fs.writeFileSync(path.join(t.s.workDir, 'job-99', 'book', 'audio.m4b'), 'x');
    fs.writeFileSync(path.join(t.s.workDir, 'notes.txt'), 'mine');
    await t.worker.clearLeftovers();
    expect(fs.readdirSync(t.s.workDir)).toEqual(['notes.txt']);
  });
});
