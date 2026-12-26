/**
 * Season 2 Phase 12 session 5 (worker 1.4.0): a speaker job. The speaker model (a GGUF file
 * from the reader's list) runs in llama.cpp's server (speaker-program.ts; in Docker until 1.10.0),
 * listening on 127.0.0.1 only. The server sends one request at a time; this
 * program applies the model's chat template, runs the request and sends the answer back.
 *
 * 1. The model file: `<speakerModelsDir>\<owner>--<repo>\<revision>\<file>` (shared by both
 *    Windows accounts, like the TTS models). Downloaded from Hugging Face when missing
 *    (continued after a break), its size and sha256 checked once (a `.ok` file remembers it).
 * 2. When the PC has room (memory and graphics card), the program starts; until then, and when the
 *    PC fills up while it runs, the job waits and says why.
 * 3. Waits until it has loaded (`/health`), reporting, for at most speakerLoadMaxMinutes.
 * 4. Requests until the server says the run is complete: `/apply-template` (the model's own
 *    chat format) then `/completion` (temperature 0, the request's grammar or JSON schema,
 *    `n_probs` alternatives per token: how sure the model was).
 * 5. Stop: ends at once. Pause, read-aloud, sentence clips: the program is stopped and the
 *    job released; it continues later from the answers the server has.
 * The program is always stopped at the end.
 */
import { createHash } from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import http from 'http';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ClaimedJob, ServerApi, SpeakerClaim, SpeakerRequest } from './api';
import type { WorkerSettings } from './config';
import type { Logger } from './log';
import { cardShare, mustStepAside, type PcUse, readPcUse, SpeakerProgram } from './speaker-program';
import { resumeFrom, type Written } from './speaker-resume';
import { TtsStopped } from './tts';

/** The model's folder and file under the models folder (`owner--repo/revision/file`). */
export function speakerModelPath(m: { repo: string; revision: string; file: string }): string[] {
  const parts = [m.repo.split('/').join('--'), m.revision, m.file];
  if (parts.some((p) => !/^[\w.+-]+$/.test(p) || p === '..' || p === '.')) {
    throw new Error(`Not a model the PC can store: ${m.repo} ${m.file}`);
  }
  return parts;
}

/** A JSON request to llama.cpp's server (node:http: fetch gives up after 300 s). */
function local(
  port: number,
  method: 'GET' | 'POST',
  route: string,
  body: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: route,
        method,
        headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = { text };
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.setTimeout(timeoutMs, () =>
      req.destroy(
        new Error(`The speaker model took longer than ${Math.round(timeoutMs / 60000)} minutes`),
      ),
    );
    req.on('error', reject);
    // Closing the connection also ends the request in llama.cpp's server.
    signal?.addEventListener('abort', () => req.destroy(new Error('Stopped')), { once: true });
    req.end(data);
  });
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(file, { highWaterMark: 4 * 1024 * 1024 }), hash);
  return hash.digest('hex');
}

/**
 * The model file on this PC: downloaded when missing (continuing a `.part`), size and sha256
 * checked once. `report(fraction)` while downloading. Returns its path parts under the
 * models folder.
 */
export async function ensureSpeakerModel(
  s: WorkerSettings,
  model: SpeakerClaim['speakers']['model'],
  report: (fraction: number | null, message: string) => Promise<void>,
  log: Logger,
  signal?: AbortSignal,
): Promise<string[]> {
  const rel = speakerModelPath(model);
  const file = path.join(s.speakerModelsDir, ...rel);
  const ok = `${file}.ok`;
  const marker = `${model.size ?? '?'} ${model.sha256 ?? '?'}`;
  const checked = async () => (await fsp.readFile(ok, 'utf8').catch(() => '')).trim() === marker;
  if (fs.existsSync(file) && (await checked())) return rel;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) {
    const part = `${file}.part`;
    const have = (await fsp.stat(part).catch(() => null))?.size ?? 0;
    const url = `${s.huggingFaceUrl}/${model.repo}/resolve/${model.revision}/${encodeURIComponent(model.file)}`;
    log.info(
      `Downloading the speaker model ${model.repo}/${model.file}${have ? ` (from ${have} bytes)` : ''}`,
    );
    const res = await fetch(url, {
      headers: have ? { Range: `bytes=${have}-` } : {},
      signal,
      redirect: 'follow',
    });
    if (!res.ok || !res.body) throw new Error(`The model download failed: HTTP ${res.status}`);
    const resumed = res.status === 206;
    const total =
      model.size ?? (Number(res.headers.get('content-length')) + (resumed ? have : 0) || null);
    let received = resumed ? have : 0;
    let last = 0;
    const source = Readable.fromWeb(res.body as import('stream/web').ReadableStream<Uint8Array>);
    source.on('data', (c: Buffer) => {
      received += c.length;
      if (Date.now() - last > s.reportSeconds * 1000) {
        last = Date.now();
        void report(
          total ? received / total : null,
          `Downloading the speaker model (${Math.round(received / 1e6)} MB${total ? ` of ${Math.round(total / 1e6)} MB` : ''})`,
        ).catch(() => undefined);
      }
    });
    await pipeline(source, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
    await fsp.rename(part, file);
  }
  const st = await fsp.stat(file);
  if (model.size !== null && st.size !== model.size) {
    await fsp.rm(file, { force: true });
    throw new Error(
      `The speaker model's file has the wrong size (${st.size} bytes, expected ${model.size}); it will be downloaded again`,
    );
  }
  if (model.sha256) {
    await report(null, 'Checking the speaker model file');
    const sha = await sha256Of(file);
    if (sha !== model.sha256) {
      await fsp.rm(file, { force: true });
      throw new Error(
        "The speaker model's file is damaged (sha256 differs); it will be downloaded again",
      );
    }
  }
  await fsp.writeFile(ok, marker);
  return rel;
}

/** Deletes the folders of speaker models removed from the list in the reader. */
export async function removeDeletedSpeakerModels(
  api: ServerApi,
  dir: string,
  log: Logger,
): Promise<void> {
  let removed: { dir: string }[];
  try {
    removed = (await api.speakerModels()).removed;
  } catch {
    return;
  }
  for (const m of removed) {
    const parts = m.dir.split('/');
    if (parts.length !== 2 || parts.some((p) => !/^[\w.+-]+$/.test(p) || p === '..')) continue;
    const target = path.join(dir, ...parts);
    if (!fs.existsSync(target)) continue;
    await fsp.rm(target, { recursive: true, force: true });
    log.info(`Removed the speaker model ${m.dir} (taken off the list in the reader)`);
    await fsp.rmdir(path.dirname(target)).catch(() => undefined);
  }
}

/** The PC filled up during a request: the program steps aside and the answer goes on later. */
class PcFull extends Error {}

/** Between two looks at how full the PC is (each starts two small programs). */
const LOOK_EVERY_MS = 5_000;
/** After stepping aside it starts again once this many looks in a row found room. */
const GOOD_LOOKS = 3;

/** Runs one speaker job. Throws TtsStopped when stopped from the reader. */
export async function runSpeakerJob({
  job,
  s,
  api,
  log,
  pcUse = readPcUse,
}: {
  job: ClaimedJob;
  s: WorkerSettings;
  api: ServerApi;
  log: Logger;
  /** How full the PC is (tests set it). */
  pcUse?: () => Promise<PcUse>;
}): Promise<void> {
  const claim = job.tts as unknown as SpeakerClaim;
  if (!claim?.speakers?.model) throw new Error('The job has no speaker model');
  let program: SpeakerProgram | null = null;
  const stopProgram = async () => {
    await program?.stop();
    program = null;
  };
  /** The queue's answer: stop now, or make way (pause / read-aloud / clips). */
  const decide = (flags: { cancel: boolean; pause?: boolean; yield?: boolean }) => {
    if (flags.cancel) throw new TtsStopped('Stopped from the reader');
    if (flags.pause || flags.yield) throw new TtsStopped('release');
  };
  const report = async (fraction: number | null, message: string) =>
    decide(await api.progress(job.id, { stage: 'preparing', progress: fraction, message }));
  const sleep = () => new Promise((r) => setTimeout(r, Math.min(1000, s.reportSeconds * 1000)));

  let looked = 0;
  /** Looks in a row at which the PC was too full: a short spike doesn't count. */
  let full = 0;
  /** While the program loads or works: throws PcFull when the PC needs the room. */
  const checkRoom = async (loading?: SpeakerProgram) => {
    if (Date.now() - looked < Math.min(LOOK_EVERY_MS, s.reportSeconds * 1000)) return;
    looked = Date.now();
    await loading?.releaseMemory();
    const why = mustStepAside(s, await pcUse());
    full = why ? full + 1 : 0;
    if (why && full >= 2) {
      full = 0;
      throw new PcFull(why);
    }
  };

  /** Starts the program once the PC has room for it, and waits until it has loaded. */
  const load = async (modelFile: string, again: string | null): Promise<SpeakerProgram> => {
    let waiting: string | null = null;
    let lastReport = 0;
    const tell = async (message: string) => {
      if (Date.now() - lastReport < s.reportSeconds * 1000) return;
      lastReport = Date.now();
      await report(null, message);
    };
    const modelMiB = Math.ceil((await fsp.stat(modelFile)).size / 1024 ** 2);
    let share = cardShare(s, await pcUse(), modelMiB);
    looked = Date.now();
    let good = typeof share === 'string' ? 0 : again ? 1 : GOOD_LOOKS;
    while (typeof share === 'string' || good < GOOD_LOOKS) {
      const why: string = typeof share === 'string' ? share : (waiting ?? again ?? '');
      if (!waiting) log.info(`Job ${job.id}: waiting, ${why}`);
      waiting = why;
      await tell(`Waiting for room on the PC: ${why}. It continues by itself.`);
      await sleep();
      if (Date.now() - looked >= Math.min(LOOK_EVERY_MS, s.reportSeconds * 1000)) {
        share = cardShare(s, await pcUse(), modelMiB);
        looked = Date.now();
        good = typeof share === 'string' ? 0 : good + 1;
      }
    }
    log.info(
      `Job ${job.id}: loading ${claim.speakers.model.label} (up to ${share} MiB on the graphics card)`,
    );
    const started = await SpeakerProgram.start(s, modelFile, claim.speakers.contextSize, share);
    program = started;
    // Loading: llama.cpp answers /health with 503 until the model is in memory.
    const loadUntil = Date.now() + s.speakerLoadMaxMinutes * 60_000;
    lastReport = 0;
    for (;;) {
      if (!started.running) {
        throw new Error(
          'The speaker program stopped while loading the model (not enough memory on the PC?)',
        );
      }
      const h = await local(s.speakerPort, 'GET', '/health', undefined, 5_000).catch(() => null);
      if (h?.status === 200) break;
      if (Date.now() > loadUntil) {
        throw new Error(`The speaker model did not load within ${s.speakerLoadMaxMinutes} minutes`);
      }
      await tell(`Loading the speaker model (${claim.speakers.model.label})`);
      await checkRoom(started);
      await sleep();
    }
    await started.releaseMemory();
    log.info(`Job ${job.id}: the speaker model is loaded`);
    return started;
  };

  const timeoutMs = s.speakerRequestMaxMinutes * 60_000;
  // One request can take minutes when the PC is busy: check in with the server meanwhile
  // (keeps the job's lease; a stop, a pause or read-aloud ends the request at once), and look
  // whether the PC still has room.
  const askWatched = async (request: SpeakerRequest, unfinished: Unfinished) => {
    const stop = new AbortController();
    let stopped: Error | null = null;
    let checking = false;
    const check = async () => {
      decide(await api.speakersWorking(job.id));
      await checkRoom();
    };
    const timer = setInterval(() => {
      if (checking) return;
      checking = true;
      check()
        .catch((err: unknown) => {
          if (err instanceof TtsStopped || err instanceof PcFull) {
            stopped = err;
            stop.abort();
          }
          // Otherwise a missed check: the lease allows it; the next one may get through.
        })
        .finally(() => {
          checking = false;
        });
    }, s.reportSeconds * 1000);
    try {
      return await ask(s.speakerPort, request, timeoutMs, unfinished, stop.signal);
    } catch (err) {
      if (stopped) throw stopped;
      throw err;
    } finally {
      clearInterval(timer);
    }
  };

  try {
    const rel = await ensureSpeakerModel(s, claim.speakers.model, report, log);
    const modelFile = path.join(s.speakerModelsDir, ...rel);
    let unfinished: Unfinished = { request: '', written: [], ms: 0 };
    /** Why it last stepped aside. */
    let aside: string | null = null;
    for (;;) {
      const { request } = await api.speakersNext(job.id);
      if (!request) break;
      const key = JSON.stringify(request);
      if (unfinished.request !== key) unfinished = { request: key, written: [], ms: 0 };
      let answer;
      try {
        if (!program) await load(modelFile, aside);
        answer = await askWatched(request, unfinished);
      } catch (err) {
        if (!(err instanceof PcFull)) throw err;
        log.info(`Job ${job.id}: stepped aside, ${err.message}`);
        aside = err.message;
        await stopProgram();
        continue;
      }
      decide(await api.speakersAnswer(job.id, request.seq, answer));
    }
    log.info(`Job ${job.id}: the speakers are worked out`);
  } catch (err) {
    if (err instanceof TtsStopped && err.message === 'release') {
      await stopProgram();
      await api.speakersRelease(job.id).catch(() => undefined);
      log.info(`Job ${job.id}: made way; it continues later`);
      return;
    }
    throw err;
  } finally {
    await stopProgram();
  }
}

/** POST /completion, streamed: every token goes into `written` as it comes. */
function complete(
  port: number,
  body: Record<string, unknown>,
  written: Written[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify({ ...body, stream: true }));
    let done = false;
    const failed = (why: string) => reject(new Error(`The speaker model failed: ${why}`));
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/completion',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': data.length },
      },
      (res) => {
        let rest = '';
        res.setEncoding('utf8');
        const event = (line: string) => {
          if (!line.startsWith('data: ') && !line.startsWith('error: ')) return;
          const text = line.slice(line.indexOf(' ') + 1);
          if (text === '[DONE]') return;
          const e = JSON.parse(text) as {
            content?: string;
            stop?: boolean;
            completion_probabilities?: unknown[];
            error?: { message?: string };
            message?: string;
          };
          if (e.error || line.startsWith('error: ')) {
            throw new Error(e.error?.message ?? e.message ?? 'no reason given');
          }
          if (e.content) written.push({ text: e.content, probs: e.completion_probabilities ?? [] });
          if (e.stop) done = true;
        };
        res.on('data', (c: string) => {
          rest += c;
          if (res.statusCode !== 200) return;
          const lines = rest.split('\n');
          rest = lines.pop() ?? '';
          try {
            for (const l of lines) event(l.trimEnd());
          } catch (err) {
            failed((err as Error).message);
            req.destroy();
          }
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode !== 200) {
            let why = `HTTP ${res.statusCode}`;
            try {
              why = (JSON.parse(rest) as { error?: { message?: string } }).error?.message ?? why;
            } catch {
              // not JSON: the status says enough
            }
            failed(why);
          } else if (done) resolve();
          else failed('it stopped in the middle of an answer');
        });
      },
    );
    req.setTimeout(timeoutMs, () =>
      req.destroy(
        new Error(`The speaker model took longer than ${Math.round(timeoutMs / 60000)} minutes`),
      ),
    );
    req.on('error', reject);
    signal?.addEventListener('abort', () => req.destroy(new Error('Stopped')), { once: true });
    req.end(data);
  });
}

/** What an answer cut off by a full PC had written (in memory; a restart asks again). */
interface Unfinished {
  request: string;
  written: Written[];
  ms: number;
}

/** One request: the model's chat format, then the completion with its grammar. */
async function ask(
  port: number,
  r: SpeakerRequest,
  timeoutMs: number,
  unfinished: Unfinished,
  signal?: AbortSignal,
): Promise<{ content: string; probs?: unknown; ms: number }> {
  const t0 = Date.now();
  const tpl = await local(
    port,
    'POST',
    '/apply-template',
    {
      messages: r.messages,
      ...(r.think ? { chat_template_kwargs: { enable_thinking: true } } : {}),
    },
    60_000,
  );
  const prompt = (tpl.json as { prompt?: unknown })?.prompt;
  if (tpl.status !== 200 || typeof prompt !== 'string') {
    throw new Error(`The speaker program could not format a request (HTTP ${tpl.status})`);
  }
  const resume = resumeFrom(r, unfinished.written);
  const written = resume?.kept ?? [];
  unfinished.written = written;
  const body: Record<string, unknown> = {
    prompt: prompt + written.map((w) => w.text).join(''),
    n_predict: Math.max(64, r.nPredict - written.length),
    temperature: 0,
    cache_prompt: true,
    n_probs: r.nProbs,
  };
  if (resume) body.grammar = resume.grammar;
  else if (r.grammar) body.grammar = r.grammar;
  else if (r.jsonSchema) body.json_schema = r.jsonSchema;
  try {
    await complete(port, body, written, timeoutMs, signal);
  } finally {
    unfinished.ms += Date.now() - t0;
  }
  return {
    content: written.map((w) => w.text).join(''),
    ...(r.nProbs > 0 ? { probs: written.flatMap((w) => w.probs) } : {}),
    ms: unfinished.ms,
  };
}
