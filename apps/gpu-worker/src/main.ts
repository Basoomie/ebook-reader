/**
 * ッツ Reader GPU worker (WP16), for the user's PC.
 *
 *   node C:\ttsu-worker\app\main.js          run (started by a Windows task, see keep-running)
 *   node C:\ttsu-worker\app\main.js keep-running  make the task that starts it whenever none
 *                                            runs, once per Windows account (install-local
 *                                            does it); `keep-running off` removes it
 *   node C:\ttsu-worker\app\main.js check    test the setup and print what is missing
 *   node C:\ttsu-worker\app\main.js build-tts  build the TTS program's image (WP17), once per
 *                                            Windows account and after each worker update
 *                                            that changes it
 *   node C:\ttsu-worker\app\main.js build-voices  build the program for other languages' voices
 *                                            (1.8.0), once per Windows account
 *   node C:\ttsu-worker\app\main.js build-ocr  build the page reading program's images (manga
 *                                            part E), once per Windows account
 *   node C:\ttsu-worker\app\main.js ocr-models  copy the page readers' models into the fast
 *                                            Docker volume (1.5.4), once per Windows account
 *   node C:\ttsu-worker\app\main.js pull-speakers  download the speaker program (season 2
 *                                            phase 12 session 5, llama.cpp), once per PC
 *
 * Settings: C:\ttsu-worker\config.json (see config.example.json). Only one worker runs at
 * a time (a lock file next to the work folder).
 */
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ServerApi } from './api';
import { ConfigError, configPath, loadSettings, type WorkerSettings } from './config';
import { DiscordPresence } from './discord';
import { installedStamp, keepRunning, keptRunning, takeLock } from './keep-running';
import { fileLogger } from './log';
import { installProgram, programCommand, programInstalled } from './speaker-program';
import { runDocker } from './subplz';
import { Worker, WORKER_VERSION } from './worker';

function lockFile(s: WorkerSettings): string {
  return path.join(path.dirname(s.workDir), 'worker.lock');
}

async function check(s: WorkerSettings): Promise<boolean> {
  const api = new ServerApi(s);
  let ok = true;
  const line = (good: boolean, what: string, detail = '') => {
    if (!good) ok = false;
    console.log(`${good ? 'OK  ' : 'FAIL'}  ${what}${detail ? `: ${detail}` : ''}`);
  };
  try {
    const h = await api.health();
    line(h.ok === true, 'Server reachable', `${s.serverUrl} (schema ${h.schemaVersion ?? '?'})`);
  } catch (err) {
    line(false, 'Server reachable', `${s.serverUrl}: ${(err as Error).message}`);
  }
  try {
    const hb = await api.heartbeat({
      version: WORKER_VERSION,
      image: s.image,
      problem: null,
      currentJobId: null,
    });
    line(true, 'Worker token accepted', hb.paused ? 'the worker is paused in Settings' : '');
  } catch (err) {
    line(false, 'Worker token accepted', (err as Error).message);
  }
  const docker = (args: string[], timeout = 60_000) =>
    runDocker(s.dockerPath, [...s.dockerPrefixArgs, ...args], timeout);
  let dockerOk = false;
  try {
    const v = (await docker(['info', '--format', '{{.ServerVersion}}'])).trim();
    dockerOk = true;
    line(true, 'Docker Desktop running', `version ${v}`);
  } catch (err) {
    line(false, 'Docker Desktop running', (err as Error).message);
  }
  let imageOk = false;
  if (dockerOk) {
    try {
      await docker(['image', 'inspect', '--format', '{{.Id}}', s.image]);
      imageOk = true;
      line(true, 'SubPlz image on the PC', s.image);
    } catch {
      line(false, 'SubPlz image on the PC', `run: docker pull ${s.image}`);
    }
  }
  if (imageOk) {
    try {
      const out = await docker(
        [
          'run',
          '--rm',
          '--gpus',
          'all',
          '--entrypoint',
          'python',
          s.image,
          '-c',
          'import torch; print(torch.cuda.is_available())',
        ],
        10 * 60_000,
      );
      line(out.trim().endsWith('True'), 'GPU visible to SubPlz', out.trim().split('\n').pop());
    } catch (err) {
      line(false, 'GPU visible to SubPlz', (err as Error).message);
    }
  }
  // Manga part E: the page reading program's images and its models folder.
  if (dockerOk) {
    for (const image of [s.ocrImage, s.ndlocrImage]) {
      try {
        await docker(['image', 'inspect', '--format', '{{.Id}}', image]);
        line(true, 'Page reading program on the PC', image);
      } catch {
        line(
          false,
          'Page reading program on the PC',
          `${image} missing: run node main.js build-ocr`,
        );
      }
    }
    line(fs.existsSync(s.ocrModelsDir), 'Page reading models folder', s.ocrModelsDir);
    // 1.5.4: the models' copies in the fast volume (without them they load from the folder).
    try {
      await docker([
        'run',
        '--rm',
        '-v',
        `${s.ocrFastVolume}:/fast:ro`,
        '--entrypoint',
        'sh',
        s.ocrImage,
        '-c',
        'test -d /fast/qwen3-vl-8b -a -d /fast/hf/hub/models--PaddlePaddle--PaddleOCR-VL -a -d /fast/manga-ocr-base -a -f /fast/cache/manga-ocr/comictextdetector.pt',
      ]);
      line(true, 'Page reading models in the fast volume', s.ocrFastVolume);
    } catch {
      line(
        false,
        'Page reading models in the fast volume',
        'not all there: run node main.js ocr-models',
      );
    }
  }
  // WP17: the TTS program (its own image, built on this PC) and the shared models folder.
  let ttsOk = false;
  if (dockerOk) {
    try {
      await docker(['image', 'inspect', '--format', '{{.Id}}', s.ttsImage]);
      ttsOk = true;
      line(true, 'TTS program on the PC', s.ttsImage);
    } catch {
      line(false, 'TTS program on the PC', 'run: node main.js build-tts');
    }
  }
  if (ttsOk) {
    try {
      const out = await docker(['run', '--rm', '--gpus', 'all', s.ttsImage, 'check'], 10 * 60_000);
      line(
        /"cuda": true/.test(out),
        'GPU visible to the TTS program',
        out.trim().split('\n').pop(),
      );
    } catch (err) {
      line(false, 'GPU visible to the TTS program', (err as Error).message);
    }
  }
  // 1.8.0: the program for other languages' voices.
  if (dockerOk) {
    try {
      await docker(['image', 'inspect', '--format', '{{.Id}}', s.voicesImage]);
      line(true, "Other languages' voices on the PC", s.voicesImage);
      const out = await docker(
        ['run', '--rm', '--gpus', 'all', s.voicesImage, 'check'],
        10 * 60_000,
      );
      line(/"cuda": true/.test(out), 'GPU visible to that program', out.trim().split('\n').pop());
    } catch {
      line(false, "Other languages' voices on the PC", 'run: node main.js build-voices');
    }
  }
  try {
    fs.mkdirSync(s.ttsModelsDir, { recursive: true });
    const probe = path.join(s.ttsModelsDir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe);
    line(true, 'Models folder', s.ttsModelsDir);
  } catch (err) {
    line(false, 'Models folder', (err as Error).message);
  }
  // 1.11.0: the speaker program (llama.cpp's server for Windows, pinned) and its models folder.
  if (programInstalled(s)) {
    const { file, prefix } = programCommand(s);
    line(true, 'Speaker program on the PC', file);
    const r = spawnSync(file, [...prefix, '--list-devices'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2 * 60_000,
    });
    const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
    line(/CUDA/i.test(out), 'GPU visible to the speaker program', out.split('\n').pop());
  } else {
    line(false, 'Speaker program on the PC', 'run: node main.js pull-speakers');
  }
  try {
    fs.mkdirSync(s.speakerModelsDir, { recursive: true });
    const probe = path.join(s.speakerModelsDir, `.write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe);
    line(true, 'Speaker models folder', s.speakerModelsDir);
  } catch (err) {
    line(false, 'Speaker models folder', (err as Error).message);
  }
  line(fs.existsSync(s.cacheDir), 'Cache folder', s.cacheDir);
  try {
    fs.mkdirSync(s.workDir, { recursive: true });
    line(true, 'Work folder', s.workDir);
  } catch (err) {
    line(false, 'Work folder', (err as Error).message);
  }
  if (process.platform === 'win32') {
    line(
      keptRunning(),
      'Starts again by itself',
      keptRunning() ? '' : 'run: node main.js keep-running',
    );
  }
  return ok;
}

/** Builds an image from a folder next to the app (docker build). */
function buildImage(s: WorkerSettings, folder: string, image: string, note: string) {
  const context = path.join(__dirname, folder);
  if (!fs.existsSync(path.join(context, 'Dockerfile'))) {
    console.error(`No program folder at ${context} (reinstall the worker)`);
    return Promise.resolve(2);
  }
  console.log(`Building ${image} from ${context} (${note})...`);
  return new Promise<number>((resolve) => {
    const child = spawn(s.dockerPath, [...s.dockerPrefixArgs, 'build', '-t', image, context], {
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', (err) => {
      console.error(err.message);
      resolve(1);
    });
    child.on('close', (code) => {
      console.log(
        code === 0 ? `Built ${image}. Check it with: node main.js check` : 'The build failed.',
      );
      resolve(code ?? 1);
    });
  });
}

/** WP17: the TTS program (Japanese). */
const buildTts = (s: WorkerSettings) =>
  buildImage(s, 'tts', s.ttsImage, 'about 10 minutes and 9-10 GB the first time');

/** 1.8.0: the program for other languages' voices. */
const buildVoices = (s: WorkerSettings) =>
  buildImage(s, 'voices', s.voicesImage, 'an 8 GB download the first time');

/**
 * Manga part E: builds the page reading program's images from the ocr folder next to the app:
 * ttsu-ocr-mokuro:1 (the base), the OCR image (mokuro + the bubble readers) and NDLOCR-Lite's.
 * The models are fetched separately (README).
 */
async function buildOcr(s: WorkerSettings): Promise<number> {
  const context = path.join(__dirname, 'ocr');
  if (!fs.existsSync(path.join(context, 'book.py'))) {
    console.error(`No page reading program folder at ${context} (reinstall the worker)`);
    return 2;
  }
  const builds: [string, string][] = [
    ['ttsu-ocr-mokuro:1', 'mokuro/Dockerfile'],
    [s.ocrImage, 'vlm/Dockerfile'],
    [s.ndlocrImage, 'ndlocr/Dockerfile'],
  ];
  for (const [tag, file] of builds) {
    console.log(`Building ${tag} from ${context} (${file})...`);
    const code = await new Promise<number>((resolve) => {
      const child = spawn(
        s.dockerPath,
        [...s.dockerPrefixArgs, 'build', '-t', tag, '-f', path.join(context, file), context],
        { stdio: 'inherit', windowsHide: true },
      );
      child.on('error', (err) => {
        console.error(err.message);
        resolve(1);
      });
      child.on('close', (c) => resolve(c ?? 1));
    });
    if (code !== 0) {
      console.log(`The build of ${tag} failed.`);
      return code;
    }
  }
  console.log('Built the page reading program. Check it with: node main.js check');
  return 0;
}

/**
 * 1.5.4: copies the page readers' models from the models folder into the fast Docker volume
 * (ocr/fast_models.py: each copy checked byte for byte before it is put in place).
 */
function copyOcrModels(s: WorkerSettings): Promise<number> {
  console.log(`Copying the page readers' models into the Docker volume ${s.ocrFastVolume}...`);
  return new Promise((resolve) => {
    const child = spawn(
      s.dockerPath,
      [
        ...s.dockerPrefixArgs,
        'run',
        '--rm',
        '-v',
        `${s.ocrModelsDir}:/models:ro`,
        '-v',
        `${s.ocrFastVolume}:/fast`,
        '--entrypoint',
        'python',
        s.ocrImage,
        '/opt/ttsu/fast_models.py',
      ],
      { stdio: 'inherit', windowsHide: true },
    );
    child.on('error', (err) => {
      console.error(err.message);
      resolve(1);
    });
    child.on('close', (code) => {
      console.log(code === 0 ? 'Done. Check it with: node main.js check' : 'The copy failed.');
      resolve(code ?? 1);
    });
  });
}

/** 1.11.0: downloads the speaker program (llama.cpp for Windows, sha256 checked), once per PC. */
async function pullSpeakers(s: WorkerSettings): Promise<number> {
  try {
    await installProgram(s, (l) => console.log(l));
    console.log('Done. Check it with: node main.js check');
    return 0;
  } catch (err) {
    console.error((err as Error).message);
    return 1;
  }
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'run';
  // Needs no settings: install-local makes the task before config.json is filled in.
  if (command === 'keep-running') {
    const made = keepRunning(path.dirname(__dirname), process.argv[3] !== 'off');
    console.log(made.message);
    process.exit(made.ok ? 0 : 1);
  }
  let settings: WorkerSettings;
  try {
    settings = loadSettings(configPath());
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Config problem: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
  if (command === 'check') {
    process.exit((await check(settings)) ? 0 : 1);
  }
  if (command === 'build-voices') {
    process.exit(await buildVoices(settings));
  }
  if (command === 'build-tts') {
    process.exit(await buildTts(settings));
  }
  if (command === 'build-ocr') {
    process.exit(await buildOcr(settings));
  }
  if (command === 'ocr-models') {
    process.exit(await copyOcrModels(settings));
  }
  if (command === 'pull-speakers') {
    process.exit(await pullSpeakers(settings));
  }
  if (command !== 'run') {
    console.error(
      'Usage: node main.js [run|check|build-tts|build-voices|build-ocr|ocr-models|pull-speakers|keep-running]',
    );
    process.exit(2);
  }
  const log = fileLogger(settings.logDir, settings.logMaxMB);
  const lock = lockFile(settings);
  const { holder, died } = takeLock(lock);
  if (holder !== null) {
    // The Windows task starts one every minute: not worth a line in the log.
    console.log(`Another GPU worker is already running (process ${holder}); this one exits.`);
    process.exit(0);
  }
  if (died) {
    log.error(
      `The last worker (process ${died.pid}, started ${died.since.toISOString()}) ended without stopping: killed, crashed, or the PC was shut down`,
    );
  }
  process.on('uncaughtException', (err) => {
    log.error(`The worker crashed: ${err.stack ?? err.message}`);
    process.exit(1);
  });
  const installed = installedStamp(__dirname);
  const worker = new Worker({
    settings,
    api: new ServerApi(settings),
    log,
    replaced: () => installedStamp(__dirname) !== installed,
  });
  // The Discord status: its own loop, so a job of hours doesn't hold it and it can't hold a job.
  const discord = new DiscordPresence({ api: new ServerApi(settings), log });
  const release = () => {
    try {
      if (fs.readFileSync(lock, 'utf8').trim() === String(process.pid)) fs.rmSync(lock);
    } catch {
      // Already gone.
    }
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) {
    process.on(sig, () => {
      log.info(`${sig}: stopping after the current step`);
      worker.stop();
      discord.stop();
      release();
      // A job in progress is left to its lease on the server; SubPlz is not killed here.
      setTimeout(() => process.exit(0), 2000).unref();
    });
  }
  process.on('exit', release);
  void discord.run().catch((err) => log.error(`Discord status: ${(err as Error).message}`));
  await worker.run();
  // Stopped, or a new version was installed; the Discord status would keep the process.
  discord.stop();
  process.exit(0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
