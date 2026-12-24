/**
 * What is said in a voice clip, written down on the PC (1.7.0). The voices of languages other
 * than Japanese copy a clip only together with its words. When the PC is idle it asks the server
 * for clips without them, listens to one with SubPlz's recognition (the program that already
 * writes subtitles for these languages) and sends the text; the user can correct it in Settings.
 */
import fsp from 'fs/promises';
import path from 'path';
import type { ServerApi, WordlessVoice } from './api';
import type { WorkerSettings } from './config';
import type { Logger } from './log';
import { SubplzRun, subplzArgs } from './subplz';

/** The text of an .srt file, its lines joined. */
export function srtText(srt: string): string {
  return srt
    .replace(/^\uFEFF/, '')
    .split(/\r?\n\s*\r?\n/)
    .map((cue) =>
      cue
        .split(/\r?\n/)
        .filter((l) => !/^\s*\d+\s*$/.test(l) && !l.includes('-->'))
        .join(' '),
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Writes down one clip's words; a clip that can't be understood is told to the server. */
export async function writeVoiceWords({
  voice,
  s,
  api,
  log,
}: {
  voice: WordlessVoice;
  s: WorkerSettings;
  api: ServerApi;
  log: Logger;
}): Promise<void> {
  const dir = path.join(s.workDir, 'job-0');
  const book = path.join(dir, 'book');
  try {
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.mkdir(book, { recursive: true });
    const name = `voice-${voice.sha256.slice(0, 16)}`;
    await api.wordlessClip(voice.id, path.join(book, `${name}.wav`));
    log.info(`Voice "${voice.name}": writing down what is said in it`);
    const result = await new SubplzRun({
      dockerPath: s.dockerPath,
      dockerPrefixArgs: s.dockerPrefixArgs,
      args: subplzArgs({
        jobId: 0,
        jobDir: dir,
        cacheDir: s.cacheDir,
        image: s.image,
        language: voice.language,
        memoryGB: s.recognitionMemoryGB,
      }),
      jobId: 0,
      maxRunMs: 15 * 60_000,
      onLine: () => undefined,
    }).done;
    if (result.code !== 0) throw new Error(`the recognition failed (exit code ${result.code})`);
    const srt = (await fsp.readdir(book)).find((n) => n.toLowerCase().endsWith('.srt'));
    const words = srt ? srtText(await fsp.readFile(path.join(book, srt), 'utf8')) : '';
    if (!words) throw new Error('no words were heard in it');
    await api.sendVoiceWords(voice.id, { words });
    log.info(`Voice "${voice.name}": its words are saved`);
  } catch (err) {
    const why = (err as Error).message;
    log.error(`Voice "${voice.name}": ${why}`);
    await api.sendVoiceWords(voice.id, { error: why }).catch(() => undefined);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
