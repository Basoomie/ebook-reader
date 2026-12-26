/**
 * 1.11.0: llama.cpp's server for the speaker model, run directly on Windows. Until 1.10.0 it ran
 * in Docker, where the whole model was kept in the PC's memory (about 14 GB) and the graphics card
 * was nearly full, so other programs stuttered (measured 2026-12-25).
 *
 * - The model file is mapped (`-lm mmap`): Windows doesn't count it as promised memory, but while
 *   the model works it does fill that much of the PC's real memory (12.8 GB, measured 2026-12-25).
 *   So the really free memory is checked as well as the promised one. Loading reads the whole file,
 *   also what then lives on the card: `releaseMemory` gives that back (13.5 -> 8.7 GB).
 * - llama.cpp on Windows doesn't see what other programs use on the card (it says 11.1 GB free
 *   when 7.5 are), so `--fit-target` is worked out from what nvidia-smi says is really free.
 * - Priority below normal: every other program goes first. (At the lowest one it got a third of one
 *   thread on a busy PC and all but stood still, 2026-12-25.) `--cache-ram 0`: it would otherwise keep
 *   every old request, up to 8 GB, and none is asked again.
 * - `-ub 2048`: a request is read in portions, and the parts of the model kept in memory go to the
 *   card once per portion. With the default 512: 68-87 tokens/s, with 2048: 520-620 (busy PC).
 * - Room is checked before it starts (`cardShare`) and while it runs (`mustStepAside`).
 *
 * The program is `<speakerModelsDir>\_program\<build>` (shared by both Windows accounts),
 * downloaded from llama.cpp's GitHub releases by `main.js pull-speakers`, sha256 checked.
 */
import { execFile, spawn, type ChildProcess } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { WorkerSettings } from './config';

export const SPEAKER_BUILD = 'b12428';
/** The same engine as the Docker image before it (12429 changed only a conversion script). */
export const SPEAKER_FILES = [
  {
    name: 'llama-b12428-bin-win-cuda-13.5-x64.zip',
    size: 203_527_671,
    sha256: 'be4e578d533f60065381230cf83fd423a74a792bf743fe655135bd9776524a75',
  },
  {
    name: 'cudart-llama-bin-win-cuda-13.5-x64.zip',
    size: 426_314_199,
    sha256: 'c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba',
  },
];

const run = (file: string, args: string[], timeoutMs = 60_000): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => (err ? reject(err) : resolve(`${stdout}\n${stderr}`)),
    );
  });

export function programDir(s: WorkerSettings): string {
  return path.join(s.speakerModelsDir, '_program', SPEAKER_BUILD);
}

/** The program and the arguments before its own (tests: node and a stand-in script). */
export function programCommand(s: WorkerSettings): { file: string; prefix: string[] } {
  return {
    file: s.speakerProgramPath || path.join(programDir(s), 'llama-server.exe'),
    prefix: s.speakerProgramPrefixArgs,
  };
}

export function programInstalled(s: WorkerSettings): boolean {
  return fs.existsSync(programCommand(s).file);
}

/** Downloads and unpacks the program (about 630 MB, once per PC). */
export async function installProgram(
  s: WorkerSettings,
  say: (line: string) => void,
): Promise<void> {
  const dir = programDir(s);
  const work = `${dir}.new-${process.pid}`;
  await fsp.rm(work, { recursive: true, force: true });
  await fsp.mkdir(work, { recursive: true });
  try {
    for (const f of SPEAKER_FILES) {
      say(`Downloading ${f.name} (${Math.round(f.size / 1e6)} MB)...`);
      const url = `https://github.com/ggml-org/llama.cpp/releases/download/${SPEAKER_BUILD}/${f.name}`;
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`The download failed: HTTP ${res.status}`);
      const hash = createHash('sha256');
      const source = Readable.fromWeb(res.body as import('stream/web').ReadableStream<Uint8Array>);
      source.on('data', (c: Buffer) => hash.update(c));
      const zip = path.join(work, f.name);
      await pipeline(source, fs.createWriteStream(zip));
      if (hash.digest('hex') !== f.sha256) throw new Error(`${f.name} is damaged (sha256 differs)`);
      // Windows' own tar unpacks zip files.
      const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
      await run(tar, ['-xf', zip, '-C', work], 10 * 60_000);
      await fsp.rm(zip, { force: true });
    }
    if (!fs.existsSync(path.join(work, 'llama-server.exe'))) {
      throw new Error('The download has no llama-server.exe');
    }
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.rename(work, dir);
  } finally {
    await fsp.rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** How full the PC is now. */
export interface PcUse {
  /** Memory promised to programs (Windows' "committed"), MiB, and its limit. */
  memoryUsedMiB: number;
  memoryLimitMiB: number;
  /** Real memory free now, MiB (what Windows can hand out at once). */
  memoryFreeMiB: number;
  /** The graphics card's really free memory, MiB. */
  gpuFreeMiB: number;
}

export async function readPcUse(): Promise<PcUse> {
  const [mem, gpu] = await Promise.all([
    run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '$o=Get-CimInstance Win32_OperatingSystem -Property FreeVirtualMemory,TotalVirtualMemorySize,FreePhysicalMemory; "$($o.TotalVirtualMemorySize) $($o.FreeVirtualMemory) $($o.FreePhysicalMemory)"',
    ]),
    run('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits']),
  ]);
  const [total, free, real] = mem.trim().split(/\s+/).map(Number);
  const gpuFreeMiB = Number(gpu.trim().split(/\s+/)[0]);
  if (![total, free, real, gpuFreeMiB].every(Number.isFinite)) {
    throw new Error("The PC's free memory could not be read");
  }
  return {
    memoryUsedMiB: Math.round((total - free) / 1024),
    memoryLimitMiB: Math.round(total / 1024),
    memoryFreeMiB: Math.round(real / 1024),
    gpuFreeMiB,
  };
}

/** What the program needs beside its share of the card (measured: 0.7 to 1.3 GB). */
const BESIDE_CARD_MIB = 1536;
/** The least it needs on the card; the rest of the model then runs on the processor, slower. */
const SMALLEST_SHARE_MIB = 1024;
/** It starts only this far under the limit (%), so it doesn't have to step aside at once. */
const START_ROOM_PERCENT = 1;
/** Under this much free on the card other programs start to stutter: it steps aside. */
const GPU_LOW_MIB = 1024;

const percent = (u: PcUse) => Math.round((100 * u.memoryUsedMiB) / u.memoryLimitMiB);
const FULL = (u: PcUse) => `the PC's memory is ${percent(u)} % full`;
const LOW = (u: PcUse) =>
  `only ${(u.memoryFreeMiB / 1024).toFixed(1)} GB of the PC's memory is free`;
const CARD = "other programs need the graphics card's memory";

/**
 * How much of the graphics card the model may take now (MiB): what is really free less the margin,
 * and no more than the PC's memory has room for (Windows counts the card's share there too). With
 * less it is slower but runs. The part of the model file that isn't on the card must fit in the
 * really free memory, with the other programs' room left over. A text: it can't start, and why.
 */
export function cardShare(s: WorkerSettings, u: PcUse, modelMiB: number): number | string {
  const card = u.gpuFreeMiB - s.speakerGpuMarginMiB;
  const limit = ((s.speakerMemoryMaxPercent - START_ROOM_PERCENT) / 100) * u.memoryLimitMiB;
  const memory = limit - u.memoryUsedMiB - BESIDE_CARD_MIB;
  if (memory < SMALLEST_SHARE_MIB) return FULL(u);
  if (card < SMALLEST_SHARE_MIB) return CARD;
  const share = Math.floor(Math.min(card, memory));
  const beside = Math.max(0, modelMiB - share);
  return u.memoryFreeMiB < beside + s.speakerMemoryFreeMiB ? LOW(u) : share;
}

/** Why the running program must step aside; null while there is room. */
export function mustStepAside(s: WorkerSettings, u: PcUse): string | null {
  if (percent(u) > s.speakerMemoryMaxPercent) return FULL(u);
  if (u.memoryFreeMiB < s.speakerMemoryFreeMiB) return LOW(u);
  return u.gpuFreeMiB < GPU_LOW_MIB ? CARD : null;
}

/** `--fit-target`: the program keeps this much of what it believes is free out of its share. */
export function fitTarget(believedFreeMiB: number, shareMiB: number): number {
  return Math.max(0, believedFreeMiB - shareMiB);
}

/** The program's arguments (also checked by the tests). */
export function speakerArgs(
  s: WorkerSettings,
  modelFile: string,
  contextSize: number,
  fitMiB: number,
): string[] {
  return [
    ...['-m', modelFile, '-c', String(contextSize), '-fa', 'on', '-lm', 'mmap'],
    ...['--parallel', '1', '--jinja', '-rea', 'off', '--fit-target', String(fitMiB)],
    ...['--cache-ram', '0', '--threads', String(s.speakerThreads)],
    ...['-b', '2048', '-ub', '2048'],
    ...['--host', '127.0.0.1', '--port', String(s.speakerPort)],
  ];
}

const pidFile = (s: WorkerSettings) => path.join(s.workDir, 'speaker-program.pid');

/** Ends a program left by a worker that was cut off (only when that pid still is one). */
export async function stopLeftoverProgram(s: WorkerSettings): Promise<boolean> {
  const pid = Number(await fsp.readFile(pidFile(s), 'utf8').catch(() => ''));
  if (!pid) return false;
  await fsp.rm(pidFile(s), { force: true });
  if (process.platform !== 'win32') return false;
  const out = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']).catch(() => '');
  if (!out.toLowerCase().includes('"llama-server.exe"')) return false;
  try {
    process.kill(pid);
  } catch {
    // it ended by itself in the meantime
  }
  return true;
}

export class SpeakerProgram {
  private constructor(
    private readonly child: ChildProcess,
    private readonly s: WorkerSettings,
  ) {}

  static async start(
    s: WorkerSettings,
    modelFile: string,
    contextSize: number,
    shareMiB: number,
  ): Promise<SpeakerProgram> {
    await stopLeftoverProgram(s);
    const { file, prefix } = programCommand(s);
    const devices = await run(file, [...prefix, '--list-devices'], 2 * 60_000);
    const believed = Number(/(\d+) MiB free/.exec(devices)?.[1]);
    if (!Number.isFinite(believed)) {
      throw new Error('The speaker program does not see the graphics card');
    }
    const fit = fitTarget(believed, shareMiB);
    // Its own log, of the latest start only (speeds, and why a start failed).
    await fsp.mkdir(s.logDir, { recursive: true });
    const out = fs.openSync(path.join(s.logDir, 'speaker-program.log'), 'w');
    const child = spawn(file, [...prefix, ...speakerArgs(s, modelFile, contextSize, fit)], {
      windowsHide: true,
      stdio: ['ignore', out, out],
    });
    fs.closeSync(out);
    child.on('error', () => undefined);
    if (child.pid) {
      try {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // it ended already: the caller sees it isn't running
      }
      await fsp.mkdir(s.workDir, { recursive: true });
      await fsp.writeFile(pidFile(s), String(child.pid));
    }
    return new SpeakerProgram(child, s);
  }

  get running(): boolean {
    return !!this.child.pid && this.child.exitCode === null && this.child.signalCode === null;
  }

  /**
   * Gives the memory it isn't using back to the PC: Windows takes everything out of the program and
   * it gets back only what it touches again. No answer changes; it costs a few seconds, so once
   * after loading (and at each look while loading), not while it works.
   */
  async releaseMemory(): Promise<void> {
    if (process.platform !== 'win32' || !this.running) return;
    await run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type -Name P -Namespace W -MemberDefinition '[DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(System.IntPtr h);'; [void][W.P]::EmptyWorkingSet((Get-Process -Id ${this.child.pid}).Handle)`,
    ]).catch(() => undefined);
  }

  async stop(): Promise<void> {
    if (this.running) {
      const gone = new Promise((r) => this.child.once('exit', r));
      this.child.kill('SIGKILL');
      await gone;
    }
    await fsp.rm(pidFile(this.s), { force: true });
  }
}
