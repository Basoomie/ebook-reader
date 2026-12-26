/**
 * Season 2 Phase 12 session 5: the GPU worker (apps/gpu-worker, 1.4.0) running speaker jobs
 * against a real storage server on a local port, with a stand-in for llama.cpp's program
 * (fixtures/speakers/fake-speaker-program.cjs, answering with the stand-in model; 1.11.0: run
 * directly, no longer in Docker), a set figure for how full the PC is, and a local stand-in for
 * Hugging Face that serves the model file (with Range, for a continued download).
 */
import { createHash, randomBytes } from 'crypto';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerApi, type SpeakerRequest } from '../../gpu-worker/src/api';
import { DEFAULTS, parseSettings, type WorkerSettings } from '../../gpu-worker/src/config';
import { memoryLogger } from '../../gpu-worker/src/log';
import { resumeFrom } from '../../gpu-worker/src/speaker-resume';
import { speakerGrammar } from '../src/audio/speakers/speaker-run';

import {
  cardShare,
  fitTarget,
  mustStepAside,
  type PcUse,
  speakerArgs,
} from '../../gpu-worker/src/speaker-program';
import { speakerModelPath } from '../../gpu-worker/src/speakers';
import { Worker } from '../../gpu-worker/src/worker';
import type { BookScript } from '../src/audio/book-script';
import { hangLimits } from './helpers/limits';
import { HAS_FFMPEG, ttsEnv } from './helpers/tts-env';
import { makeTempDir } from './helpers/spawn-server';
import { HITSUJI, type Track } from './helpers/worker-env';
import { until, untilFile } from './helpers/wait';

const FAKE_DOCKER = path.join(__dirname, 'fixtures', 'speakers', 'fake-speaker-docker.cjs');
const FAKE_PROGRAM = path.join(__dirname, 'fixtures', 'speakers', 'fake-speaker-program.cjs');

/** A PC with room: 60 of 100 GB in use, 30 GB really free, 8 GB of the card free. */
const ROOMY: PcUse = {
  memoryUsedMiB: 60_000,
  memoryLimitMiB: 100_000,
  memoryFreeMiB: 30_000,
  gpuFreeMiB: 8_000,
};

const track: Track = { envs: [], services: [] };
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  delete process.env.FAKE_DOCKER_STATE;
  while (closers.length) await closers.pop()!();
  for (const s of track.services.splice(0)) await s.stop();
  for (const e of track.envs.splice(0)) e.close();
});

const sentence = (text: string, position: number, quote?: number, end = 0) => ({
  text,
  reading: text,
  ruby: [],
  position,
  paragraphEnd: true,
  ...(quote !== undefined ? { parts: [{ start: 0, end, role: 'dialogue' as const, quote }] } : {}),
});
const SCRIPT: BookScript = {
  version: 3,
  characters: 60,
  chapters: [
    {
      index: 0,
      title: '一',
      startCharacter: 0,
      characters: 60,
      sentences: [
        sentence('「行こう」とホロは言った。', 0, 0, 5),
        sentence('「どこへ？」とロレンスは聞いた。', 12, 1, 6),
        sentence('「北へ」', 28, 2, 4),
      ],
    },
  ],
};

/** A free local port (for the fake llama.cpp server). */
async function freePort(): Promise<number> {
  const s = http.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(() => r(null)));
  return port;
}

async function workerEnv(mode = 'ok', leaseSeconds?: number) {
  const t = await ttsEnv(track, { script: SCRIPT, leaseSeconds });
  const server = t.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  closers.push(() => new Promise((r) => server.close(() => r())));
  // Hugging Face's stand-in: the model file, Range answered with 206.
  const model = randomBytes(200_000);
  const sha256 = createHash('sha256').update(model).digest('hex');
  const ranges: string[] = [];
  const hf = http.createServer((req, res) => {
    const range = req.headers.range;
    ranges.push(range ?? '');
    const m = /^bytes=(\d+)-$/.exec(range ?? '');
    if (m) {
      const from = Number(m[1]);
      res.writeHead(206, { 'content-length': model.length - from });
      res.end(model.subarray(from));
    } else {
      res.writeHead(200, { 'content-length': model.length });
      res.end(model);
    }
  });
  hf.listen(0, '127.0.0.1');
  await new Promise((r) => hf.once('listening', r));
  closers.push(() => new Promise((r) => hf.close(() => r())));
  // The model the job uses: this file (the seeded gemma stays for the list).
  const modelId = Number(
    t.e.db
      .prepare(
        `INSERT INTO speaker_models (repo, file, revision, size, sha256, label, is_default, added_at)
         VALUES ('test/tiny-GGUF', 'tiny.gguf', ?, ?, ?, 'Tiny', 0, 1)`,
      )
      .run('a'.repeat(40), model.length, sha256).lastInsertRowid,
  );
  t.speakerModels.setDefault(modelId);
  const state = makeTempDir('spk-docker');
  fs.writeFileSync(path.join(state, 'mode'), mode);
  fs.writeFileSync(path.join(state, 'load-ms'), '150');
  process.env.FAKE_DOCKER_STATE = state;
  const workDir = path.join(makeTempDir('spk-work'), 'work');
  const modelsDir = path.join(makeTempDir('spk-models'), 'ttsu reader speakers');
  const s: WorkerSettings = {
    ...hangLimits(DEFAULTS),
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token: t.worker.Authorization.slice('Bearer '.length),
    workDir,
    logDir: path.join(workDir, '..', 'logs'),
    dockerPath: process.execPath,
    dockerPrefixArgs: [FAKE_DOCKER],
    reportSeconds: 0.05,
    idleWaitSeconds: 0.2,
    speakerModelsDir: modelsDir,
    speakerProgramPath: process.execPath,
    speakerProgramPrefixArgs: [FAKE_PROGRAM],
    speakerPort: await freePort(),
    huggingFaceUrl: `http://127.0.0.1:${(hf.address() as AddressInfo).port}`,
  };
  const log = memoryLogger();
  /** How full the PC is, and how often the worker looked. */
  const pc = { use: ROOMY, looks: 0 };
  const worker = new Worker({
    settings: s,
    api: new ServerApi(s),
    log,
    freeBytes: async () => null,
    pcUse: async () => {
      pc.looks++;
      return pc.use;
    },
  });
  closers.push(async () => worker.engine.kill());
  /**
   * The program's starts: its pid and arguments. Only whole lines: the file is there a moment
   * before its first line, and a line being written is read at the next look.
   */
  const starts = () =>
    fs.existsSync(path.join(state, 'program.jsonl'))
      ? fs
          .readFileSync(path.join(state, 'program.jsonl'), 'utf8')
          .split('\n')
          .slice(0, -1)
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l) as { pid: number; args: string[] })
      : [];
  const running = () =>
    starts().filter(({ pid }) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
  // Any stand-in left (a failed test) is stopped.
  closers.push(async () => running().forEach(({ pid }) => process.kill(pid)));
  const requests = () =>
    fs.existsSync(path.join(state, 'requests.jsonl'))
      ? fs
          .readFileSync(path.join(state, 'requests.jsonl'), 'utf8')
          .split('\n')
          .slice(0, -1)
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l))
      : [];
  const api = (method: 'get' | 'post' | 'put', url: string) =>
    request(t.app)[method](`/api/v1${url}`).set(t.auth);
  const book = t.bookId(HITSUJI);
  const rel = speakerModelPath({
    repo: 'test/tiny-GGUF',
    revision: 'a'.repeat(40),
    file: 'tiny.gguf',
  });
  const modelFile = path.join(modelsDir, ...rel);
  return {
    ...t,
    s,
    worker,
    log,
    pc,
    starts,
    running,
    requests,
    state,
    api,
    book,
    model,
    rel,
    modelFile,
    ranges,
    modelId,
  };
}

describe('speaker worker pieces', () => {
  const s = parseSettings({ serverUrl: 'http://nas:3081', token: `ttsu_${'a'.repeat(30)}` });

  it('builds the exact call and keeps model names to plain folders', () => {
    expect(speakerArgs(s, 'C:\\models\\gemma.gguf', 16384, 7000).join(' ')).toBe(
      '-m C:\\models\\gemma.gguf -c 16384 -fa on -lm mmap --parallel 1 --jinja -rea off ' +
        '--fit-target 7000 --cache-ram 0 --threads 8 -b 2048 -ub 2048 --host 127.0.0.1 --port 8791',
    );
    expect(() => speakerModelPath({ repo: 'a/b c', revision: 'r', file: 'a.gguf' })).toThrow();
    expect(() => speakerModelPath({ repo: 'a/b', revision: '..', file: 'a.gguf' })).toThrow();
  });

  it('takes only its share of the card, less when memory is tight, and says why it waits', () => {
    const use = (percent: number, gpuFreeMiB: number, memoryFreeMiB = 30_000): PcUse => ({
      memoryUsedMiB: percent * 1000,
      memoryLimitMiB: 100_000,
      memoryFreeMiB,
      gpuFreeMiB,
    });
    const model = 13_000;
    // 8,000 MiB really free on the card: 3,072 of them stay free.
    expect(cardShare(s, use(60, 8_000), model)).toBe(4_928);
    // At 83 % only 3,464 fit under 88 % beside the program's own 1,536.
    expect(cardShare(s, use(83, 8_000), model)).toBe(3_464);
    expect(cardShare(s, use(86, 8_000), model)).toBe("the PC's memory is 86 % full");
    expect(cardShare(s, use(50, 4_000), model)).toMatch(/graphics card/);
    // The mapped model fills real memory that the percentage doesn't show: 8,192 stay free.
    // 13,000 less the 4,928 on the card = 8,072 in the PC's memory.
    expect(cardShare(s, use(60, 8_000, 16_264), model)).toBe(4_928);
    expect(cardShare(s, use(60, 8_000, 16_263), model)).toMatch(/only 15.9 GB .* is free/);
    expect(mustStepAside(s, use(60, 8_000, 8_192))).toBeNull();
    expect(mustStepAside(s, use(60, 8_000, 8_191))).toMatch(/only 8.0 GB .* is free/);
    // The program believes 11,106 MiB are free whatever others use.
    expect(11_106 - fitTarget(11_106, 4_928)).toBe(4_928);
    // Running: it steps aside over the limit, or when the card is nearly full.
    expect(mustStepAside(s, use(89, 4_000))).toBeNull();
    expect(mustStepAside(s, use(90, 4_000))).toMatch(/memory is 90 % full/);
    expect(mustStepAside(s, use(50, 1_000))).toMatch(/graphics card/);
  });
});

describe('going on with an unfinished answer', () => {
  const request = (r: Partial<SpeakerRequest>): SpeakerRequest => ({
    seq: 0,
    stage: 's',
    window: 0,
    messages: [],
    nPredict: 100,
    nProbs: 0,
    ...r,
  });
  const cut = (r: SpeakerRequest, ...tokens: string[]) => {
    const got = resumeFrom(
      r,
      tokens.map((text) => ({ text, probs: [] })),
    );
    return got && { kept: got.kept.map((w) => w.text).join(''), root: got.grammar.split('\n')[0] };
  };

  it('keeps whole lines and asks for the others', () => {
    const r = request({ grammar: speakerGrammar([4, 5, 6], [1, 2]) });
    expect(cut(r, 'Q4=', 'C1', '\n', 'Q5=', 'C')).toEqual({
      kept: 'Q4=C1\n',
      root: 'root ::= "Q5=" speaker "\\n" "Q6=" speaker "\\n"?',
    });
    expect(cut(r, 'Q4=', 'C1')).toBeNull();
  });

  it('keeps the thinking, and the lines after it', () => {
    const lines = speakerGrammar([4, 5], [1, 2]).replace(/^root ::= /, 'answers ::= ');
    const grammar = `root ::= [^<]* "</think>" [ \\n]* answers\n${lines}`;
    const r = request({ grammar, think: true });
    expect(cut(r, 'Holo ', 'asks', ' <')).toEqual({
      kept: 'Holo asks',
      root: grammar.split('\n')[0],
    });
    expect(cut(r, 'Holo', '</think>', '\n', 'Q4=', 'C2', '\n', 'Q5')).toEqual({
      kept: 'Holo</think>\nQ4=C2\n',
      root: 'root ::= "Q5=" speaker "\\n"?',
    });
  });

  it('keeps whole list items of a JSON answer, brackets inside names or not', () => {
    const item = {
      type: 'object',
      properties: { name: { type: 'string', maxLength: 9 }, g: { enum: ['m', 'f'] } },
    };
    const r = request({
      jsonSchema: {
        type: 'object',
        properties: {
          list: { type: 'array', maxItems: 3, items: item },
          me: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
        },
      },
    });
    const me =
      '"]" space "," space "\\"me\\"" space ":" space (("true" | "false") space | "null" space) "}" space';
    const a = ['{"list": [', '{"name": "a}]\\"", "g": "m"', '}'];
    expect(cut(r, ...a, ', {"name"')).toEqual({
      kept: a.join(''),
      root: `root ::= space ("," space item){0,2} ${me}`,
    });
    expect(cut(r, ...a, ', ', '{"na')).toEqual({
      kept: a.join('') + ', ',
      root: `root ::= item ("," space item){0,1} ${me}`,
    });
    // The list is finished: its last item is where it goes on.
    expect(cut(r, ...a, '], "me": tr')?.kept).toBe(a.join(''));
    expect(cut(r, '{"list": [', '{"name"')).toBeNull();
  });
});

describe.skipIf(!HAS_FFMPEG)('the worker running speaker jobs (1.4.0)', () => {
  it('downloads and checks the model, runs every request, saves; the program goes', async () => {
    const t = await workerEnv();
    const run = await t.api('post', `/books/${t.book}/speakers/run`).send({});
    expect(run.body.job.params.model.file).toBe('tiny.gguf');
    expect(await t.worker.tick()).toBe(0);
    const o = (await t.api('get', `/books/${t.book}/speakers`)).body;
    expect(o.job, t.log.lines.join('\n')).toMatchObject({ state: 'done' });
    expect(o.characters.map((c: { name: string; quotes: number }) => [c.name, c.quotes])).toEqual([
      ['ホロ', 2],
      ['ロレンス', 1],
    ]);
    // The model: downloaded once, its sha256 checked (the .ok file), no .part left.
    expect(fs.readFileSync(t.modelFile).equals(t.model)).toBe(true);
    expect(fs.existsSync(`${t.modelFile}.ok`)).toBe(true);
    expect(fs.existsSync(`${t.modelFile}.part`)).toBe(false);
    // The exact call, then the program is gone.
    expect(t.starts().map((c) => c.args)).toEqual([
      speakerArgs(t.s, t.modelFile, 16384, fitTarget(11_106, ROOMY.gpuFreeMiB - 3072)),
    ]);
    expect(t.running()).toEqual([]);
    // Temperature 0; probabilities asked for the speakers only.
    const req = t.requests();
    expect(req.every((r: { temperature: number }) => r.temperature === 0)).toBe(true);
    expect(
      req
        .filter((r: { n_probs: number }) => r.n_probs > 0)
        .every((r: { grammar: boolean }) => r.grammar),
    ).toBe(true);
    // A second run uses the file as it is (no download).
    const before = t.ranges.length;
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    await t.worker.tick();
    expect(t.ranges.length).toBe(before);
  });

  it('continues a broken download; a damaged file is deleted and the job fails', async () => {
    const t = await workerEnv();
    fs.mkdirSync(path.dirname(t.modelFile), { recursive: true });
    fs.writeFileSync(`${t.modelFile}.part`, t.model.subarray(0, 50_000));
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    await t.worker.tick();
    expect(t.ranges).toEqual(['bytes=50000-']);
    expect((await t.api('get', `/books/${t.book}/speakers`)).body.job.state).toBe('done');
    // A file whose bytes are wrong (no .ok yet): checked, deleted, failed with the reason.
    fs.rmSync(`${t.modelFile}.ok`);
    const bad = Buffer.from(t.model);
    bad[10] ^= 0xff;
    fs.writeFileSync(t.modelFile, bad);
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    await t.worker.tick();
    const job = (await t.api('get', `/books/${t.book}/speakers`)).body.job;
    expect(job).toMatchObject({ state: 'failed' });
    expect(job.error).toMatch(/damaged/);
    expect(fs.existsSync(t.modelFile)).toBe(false);
    // Run again: downloaded afresh and done.
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    await t.worker.tick();
    expect((await t.api('get', `/books/${t.book}/speakers`)).body.job.state).toBe('done');
  });

  it('makes way when paused and continues; Stop ends it; the program goes each time', async () => {
    const t = await workerEnv();
    // The second request is never finished: the run can't end before the pause reaches it.
    fs.writeFileSync(path.join(t.state, 'hold-from'), '2');
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    const ticking = t.worker.tick();
    // Pause once the first request is answered.
    await until('the first request answered', () => t.requests().length === 2);
    await t.api('put', '/gpu-worker/paused').send({ paused: true });
    await ticking;
    fs.rmSync(path.join(t.state, 'hold-from'));
    let job = (await t.api('get', `/books/${t.book}/speakers`)).body.job;
    expect(job).toMatchObject({ state: 'queued', attempts: 0 });
    const answered = t.requests().length;
    expect(t.running()).toEqual([]);
    // Resumed: it continues from the answers it has (no request asked twice).
    await t.api('put', '/gpu-worker/paused').send({ paused: false });
    await t.worker.tick();
    job = (await t.api('get', `/books/${t.book}/speakers`)).body.job;
    expect(job.state).toBe('done');
    // This book is one window of each stage: 3 requests in all. An answered one is not asked
    // again; the one the pause cut short is (at most one more).
    const prompts = t.requests().map((r) => JSON.stringify(r.prompt));
    expect(new Set(prompts).size).toBe(3);
    expect(prompts.length).toBeLessThanOrEqual(4);
    expect(answered).toBeLessThan(3);
    // Stop while it runs (its first request is never finished).
    fs.writeFileSync(path.join(t.state, 'hold-from'), String(prompts.length + 1));
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    const second = t.worker.tick();
    await until('the second run asking', () => t.requests().length >= prompts.length + 1);
    const id = (await t.api('get', `/books/${t.book}/speakers`)).body.job.id;
    await t.api('post', `/audio/subtitle-jobs/${id}/cancel`).send({});
    await second;
    expect((await t.api('get', `/books/${t.book}/speakers`)).body.job.state).toBe('cancelled');
    expect(t.running()).toEqual([]);
  });

  it('a request longer than the lease keeps the job; a pause ends a request at once', async () => {
    // The live run (2026-11-17): a busy PC took minutes per request and the job was given up
    // as "The PC stopped responding". The PC checks in while it waits on the model.
    const t = await workerEnv('ok', 1);
    const lease = () =>
      t.e.db
        .prepare("SELECT lease_expires_at FROM worker_jobs WHERE state = 'running'")
        .pluck()
        .get() as number | undefined;
    fs.writeFileSync(path.join(t.state, 'hold-from'), '1');
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    const working = t.worker.tick();
    await untilFile(path.join(t.state, 'held-1'));
    // The server's clock moves only here: 1.8 s pass during the request, 0.6 s at a time, each
    // once a check-in renewed the 1 s lease. The worker looks at the PC's room after each
    // check-in, so the second look after a step comes after a check-in made since that step.
    for (let step = 0; step < 3; step++) {
      t.tick(600);
      const looks = t.pc.looks;
      await until('a check-in renewing the lease', () => lease() === t.now() + 1000, {
        gone: () => (t.pc.looks >= looks + 2 ? 'the PC went on without checking in' : null),
      });
    }
    fs.writeFileSync(path.join(t.state, 'finish-held'), '');
    await working;
    let job = (await t.api('get', `/books/${t.book}/speakers`)).body.job;
    expect(job).toMatchObject({ state: 'done', attempts: 1 });
    expect(t.requests().length).toBe(3);
    // Paused during a long request: the request ends now (not after its 20 s), back to the queue.
    // An hour a request: a pause that waited for the requests in flight would never come back,
    // and the test fails at its hang limit; no clock is needed.
    fs.writeFileSync(path.join(t.state, 'request-ms'), '3600000');
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    const ticking = t.worker.tick();
    await until('four requests in flight', () => t.requests().length >= 4);
    await t.api('put', '/gpu-worker/paused').send({ paused: true });
    await ticking;
    job = (await t.api('get', `/books/${t.book}/speakers`)).body.job;
    expect(job).toMatchObject({ state: 'queued', attempts: 0 });
    expect(t.running()).toEqual([]);
  });

  it('waits while the PC is full, steps aside when it fills up, and continues by itself', async () => {
    const t = await workerEnv();
    t.pc.use = { ...ROOMY, memoryUsedMiB: 88_000 };
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    const ticking = t.worker.tick();
    const job = async () => (await t.api('get', `/books/${t.book}/speakers`)).body.job;
    await until('the page says why it waits', async () =>
      /Waiting for room on the PC: the PC's memory is 88 % full/.test((await job()).message ?? ''),
    );
    expect(t.starts()).toEqual([]);
    // Room: it starts. The first request is answered; the second one is held.
    fs.writeFileSync(path.join(t.state, 'hold-from'), '2');
    t.pc.use = ROOMY;
    await until('the second request asked', () => t.requests().length === 2);
    t.pc.use = { ...ROOMY, gpuFreeMiB: 500 };
    await until('the program gone', () => t.running().length === 0);
    await until('the page says why', async () =>
      /other programs need the graphics card/.test((await job()).message ?? ''),
    );
    fs.rmSync(path.join(t.state, 'hold-from'));
    t.pc.use = ROOMY;
    await ticking;
    expect(await job()).toMatchObject({ state: 'done', attempts: 1 });
    // The held request was asked again; the answered one was not.
    const prompts = t.requests().map((r) => r.prompt);
    expect(prompts.length).toBe(4);
    expect(prompts[2]).toBe(prompts[1]);
    expect(new Set(prompts).size).toBe(3);
    expect(t.running()).toEqual([]);
  });

  it('steps aside while the model is still loading, too', async () => {
    const t = await workerEnv();
    fs.writeFileSync(path.join(t.state, 'load-ms'), '600000');
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    const ticking = t.worker.tick();
    await until('the program loading', () => t.starts().length === 1);
    t.pc.use = { ...ROOMY, memoryUsedMiB: 95_000 };
    await until('the program gone', () => t.running().length === 0);
    fs.writeFileSync(path.join(t.state, 'load-ms'), '150');
    t.pc.use = ROOMY;
    await ticking;
    const { job } = (await t.api('get', `/books/${t.book}/speakers`)).body;
    expect(job).toMatchObject({ state: 'done', attempts: 1 });
  });

  it('goes on with an unfinished answer after stepping aside, with the same result', async () => {
    const run = async (t: Awaited<ReturnType<typeof workerEnv>>) => {
      await t.api('post', `/books/${t.book}/speakers/run`).send({});
      return t.worker.tick();
    };
    const result = (t: Awaited<ReturnType<typeof workerEnv>>) =>
      t.e.db
        .prepare('SELECT stage, answer FROM speaker_steps WHERE seq >= 0 ORDER BY seq')
        .all() as { stage: string; answer: string }[];
    const whole = await workerEnv();
    await run(whole);
    const t = await workerEnv();
    fs.writeFileSync(path.join(t.state, 'hold-from'), '3');
    fs.writeFileSync(path.join(t.state, 'hold-after'), '0.6');
    const ticking = run(t);
    // The part of the third answer is with the worker: only then is there something to go on with.
    await untilFile(path.join(t.state, 'held-3'));
    t.pc.use = { ...ROOMY, gpuFreeMiB: 500 };
    await until('the program gone', () => t.running().length === 0);
    fs.rmSync(path.join(t.state, 'hold-from'));
    t.pc.use = ROOMY;
    await ticking;
    const [asked, again] = t
      .requests()
      .slice(2)
      .map((r) => r.prompt);
    expect(again.slice(asked.length)).toMatch(/^(Q\d+=\S+\n)+$/);
    expect(result(t)).toEqual(result(whole));
  });

  it('says why: the model did not load; the speaker program missing', async () => {
    const t = await workerEnv('load-fail');
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    await t.worker.tick();
    const job = (await t.api('get', `/books/${t.book}/speakers`)).body.job;
    expect(job).toMatchObject({ state: 'failed' });
    expect(job.error).toMatch(/stopped while loading/);
    t.s.speakerProgramPath = path.join(t.state, 'not-there.exe');
    const r = await t.worker.readiness();
    expect(r.kinds).not.toContain('attribute_speakers');
    expect(r.problem).toMatch(/speaker program is not on the PC \(node main\.js pull-speakers\)/);
  });

  it('deletes the files of speaker models removed in the reader', async () => {
    const t = await workerEnv();
    await t.api('post', `/books/${t.book}/speakers/run`).send({});
    await t.worker.tick();
    expect(fs.existsSync(t.modelFile)).toBe(true);
    await request(t.app).delete(`/api/v1/speaker-models/${t.modelId}`).set(t.auth);
    await t.worker.tick();
    expect(fs.existsSync(path.dirname(t.modelFile))).toBe(false);
  });
});
