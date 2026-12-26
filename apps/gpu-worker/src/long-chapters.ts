/**
 * Cuts for very long chapters, for a book that is not Japanese (2026-12-26). SubPlz takes a
 * chapter (or a recording without chapters) in one piece, and its memory grows with the length:
 * 2.0 GB for 30 minutes, 5.3 GB for 90 (measured, `gen`, the pinned image). A chapter that can't
 * fit in the memory limit gets extra chapter marks in the worker's own copy of the audio, each
 * in the longest pause near its place, or where it is quietest. The sound isn't changed, and neither is the user's file.
 */
import { spawn } from 'child_process';
import { promises as fsp } from 'fs';
import path from 'path';
import { containerName } from './subplz';

export type Span = { start: number; end: number };

/** Minutes of sound SubPlz can take in one piece within so much memory. */
export const longestPartMinutes = (memoryGB: number) => Math.max(10, (memoryGB - 0.7) * 17);

/** How far from its even place a cut may move to find a pause (seconds). */
const LOOK_SECONDS = 60;

/** Even places to cut a chapter at, in parts of at most two thirds of the longest; else none. */
export function cutPlaces(c: Span, longestSeconds: number): number[] {
  const length = c.end - c.start;
  if (length <= longestSeconds) return [];
  const parts = Math.ceil(length / ((longestSeconds * 2) / 3));
  return Array.from({ length: parts - 1 }, (_, i) => c.start + (length * (i + 1)) / parts);
}

/** The middle of the longest pause in silencedetect's output (times from `from`), or null. */
export function longestPause(output: string, from: number): number | null {
  let best: { at: number; length: number } | null = null;
  let start: number | null = null;
  for (const m of output.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const t = Number(m[2]);
    if (m[1] === 'start') start = Math.max(0, t);
    else if (start !== null) {
      if (!best || t - start > best.length) best = { at: (start + t) / 2, length: t - start };
      start = null;
    }
  }
  return best && from + best.at;
}

/** The middle of the quietest half second (music under the voice leaves no silence), or null. */
export function quietest(levels: string, from: number): number | null {
  let best: { at: number; level: number } | null = null;
  for (const m of levels.matchAll(
    /pts_time:([\d.]+)\s+lavfi\.astats\.Overall\.RMS_level=(-[\d.]+)/g,
  )) {
    const level = Number(m[2]);
    if (!best || level < best.level) best = { at: Number(m[1]) + 0.25, level };
  }
  return best && from + best.at;
}

export function chapterFile(spans: Span[]): string {
  const ms = (s: number) => Math.round(s * 1000);
  return `;FFMETADATA1\n${spans
    .map((s) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${ms(s.start)}\nEND=${ms(s.end)}\n`)
    .join('')}`;
}

export interface CutOptions {
  dockerPath: string;
  dockerPrefixArgs: string[];
  image: string;
  jobId: number;
  jobDir: string;
  audioName: string;
  memoryGB: number;
}

/** Runs one of the image's ffmpeg programs on the job's folder; what it answers and what it says. */
function tool(o: CutOptions, program: string, args: string[]) {
  return new Promise<{ answer: string; said: string }>((resolve, reject) => {
    const child = spawn(
      o.dockerPath,
      [
        ...o.dockerPrefixArgs,
        'run',
        '--rm',
        '--name',
        containerName(o.jobId),
        '-v',
        `${o.jobDir}:/sync`,
        '--entrypoint',
        program,
        o.image,
        ...args,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    let answer = '';
    let said = '';
    child.stdout.on('data', (d: Buffer) => (answer += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (said += d.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve({ answer, said })
        : reject(new Error(`${program}: ${said.trim().split('\n').pop()}`)),
    );
  });
}

const chaptersOf = (o: CutOptions, file: string) =>
  tool(o, 'ffprobe', ['-v', 'error', '-show_chapters', '-show_format', '-of', 'json', file]);

/**
 * Marks the cuts in the job's audio file and gives its new name; null when nothing was too long.
 * The name says how many parts there are: SubPlz keeps what it heard by file name and chapter
 * number, and a part must never get the words of an uncut chapter.
 */
export async function cutLongChapters(o: CutOptions): Promise<string | null> {
  const file = `/sync/book/${o.audioName}`;
  const longest = longestPartMinutes(o.memoryGB) * 60;
  const probe = JSON.parse((await chaptersOf(o, file)).answer) as {
    chapters?: { start_time: string; end_time: string }[];
    format: { duration: string };
  };
  const marked = (probe.chapters ?? []).map((c) => ({
    start: Number(c.start_time),
    end: Number(c.end_time),
  }));
  const chapters = marked.length ? marked : [{ start: 0, end: Number(probe.format.duration) }];
  const spans: Span[] = [];
  let cuts = false;
  for (const c of chapters) {
    let start = c.start;
    for (const place of cutPlaces(c, longest)) {
      const from = place - LOOK_SECONDS;
      const { said, answer } = await tool(o, 'ffmpeg', [
        '-hide_banner',
        '-nostdin',
        '-ss',
        String(from),
        '-t',
        String(2 * LOOK_SECONDS),
        '-i',
        file,
        '-map',
        '0:a:0',
        '-af',
        'silencedetect=noise=-35dB:d=0.3,aresample=8000,asetnsamples=4000,astats=metadata=1:reset=1,' +
          'ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-',
        '-f',
        'null',
        '-',
      ]);
      const at = longestPause(said, from) ?? quietest(answer, from) ?? place;
      spans.push({ start, end: at });
      start = at;
      cuts = true;
    }
    spans.push({ start, end: c.end });
  }
  if (!cuts) return null;

  const { name, ext } = path.parse(o.audioName);
  const next = `${name}-${spans.length}parts${ext}`;
  await fsp.writeFile(path.join(o.jobDir, 'chapters.txt'), chapterFile(spans));
  await tool(o, 'ffmpeg', [
    '-v',
    'error',
    '-nostdin',
    '-y',
    '-i',
    file,
    '-i',
    '/sync/chapters.txt',
    '-map',
    '0:a:0',
    '-map_chapters',
    '1',
    '-c',
    'copy',
    `/sync/${next}`,
  ]);
  const made = JSON.parse((await chaptersOf(o, `/sync/${next}`)).answer) as {
    chapters?: unknown[];
  };
  // A file type that can't hold chapters stays as it was.
  if (made.chapters?.length !== spans.length) return null;
  await fsp.rename(path.join(o.jobDir, next), path.join(o.jobDir, 'book', next));
  await fsp.rm(path.join(o.jobDir, 'book', o.audioName));
  return next;
}
