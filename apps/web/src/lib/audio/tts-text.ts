/**
 * @license BSD-3-Clause
 * Copyright (c) 2026, ッツ Reader Authors
 * All rights reserved.
 */

/**
 * WP17: what the page says about audiobooks made on the PC, previews and described
 * voices, in everyday words (no "TTS", "job" or "voice map" on screen).
 */

import { holdWaitText, programAway, timeAgo } from './audio-link';
import type { GpuWorkerStatus, SubtitleJob } from './audio-types';
import type { ListFilter } from '$lib/settings/paged-list';
import type {
  AudiobookJob,
  LanguageVoice,
  TtsModel,
  TtsModelTest,
  VoiceChoice,
  VoicePreset
} from './tts-types';

/** Speech is about this many counted characters per second (measured, WP17 samples). */
export const CHARS_PER_SECOND = 4.8;
/** The same for languages written with spaces (English, measured on
 *  the three voices kept: 12 to 16, by voice). */
export const SPACED_CHARS_PER_SECOND = 14;

export function ttsJobActive(job: AudiobookJob | null | undefined): boolean {
  return !!job && (job.state === 'queued' || job.state === 'running');
}

function percent(p: number | null): string {
  return p === null ? '' : ` · ${Math.floor(Math.max(0, Math.min(1, p)) * 100)} %`;
}

/** "9 h 40 min", "25 min", "under a minute". */
export function durationText(seconds: number): string {
  const min = Math.round(seconds / 60);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** The book's length read aloud, roughly. */
export function audioLengthText(characters: number, language = 'ja'): string {
  const rate = language === 'ja' ? CHARS_PER_SECOND : SPACED_CHARS_PER_SECOND;
  return `about ${durationText(characters / rate)} of audio`;
}

/** Why a waiting job waits (any kind of job on the PC). */
export function ttsWaitText(
  job: { id: number; kind?: string },
  worker: GpuWorkerStatus | null,
  now: number
): string {
  if (!worker || !worker.available) return 'Waiting for the PC…';
  const held = holdWaitText({ kind: job.kind ?? '' }, worker, now);
  if (held) return held;
  if (worker.paused) return 'Waiting: the PC is paused (Settings > Audiobooks).';
  const away = programAway(worker.away);
  if (away) return `Waiting: ${away}.`;
  if (!worker.online) {
    return worker.lastSeenAt
      ? `Waiting for the PC to be switched on (last seen ${timeAgo(worker.lastSeenAt, now)}).`
      : 'Waiting for the PC. The program on the PC has not checked in yet.';
  }
  if (worker.problem) return `Waiting: ${worker.problem.replace(/\.$/, '')}.`;
  if ((worker.jobs ?? []).some((j) => j.state === 'running' && j.id !== job.id)) {
    return 'Waiting for another job on the PC to finish…';
  }
  return 'Waiting for the PC to start…';
}

const what = (job: AudiobookJob) =>
  job.kind === 'voice_sample'
    ? 'the voice sample'
    : job.kind === 'preview_audiobook'
      ? 'the preview'
      : job.kind === 'sentence_audio'
        ? 'sentence audio for Anki'
        : job.kind === 'attribute_speakers'
          ? 'the list of who speaks'
          : 'the audiobook';

/** One line on an audiobook, preview or voice sample being made. */
export function audiobookJobText(
  job: AudiobookJob,
  worker: GpuWorkerStatus | null,
  now: number
): string {
  const thing = what(job);
  switch (job.state) {
    case 'queued': {
      const wait = ttsWaitText(job, worker, now);
      const done =
        job.kind === 'generate_audiobook' && job.chaptersDone > 0 && job.chaptersTotal
          ? `${job.chaptersDone} of ${job.chaptersTotal} chapters done. `
          : '';
      // The server's own explanation (a sentence, e.g. "…; it will be tried again."), not a
      // progress line left from before ("Chapter 3 of 12").
      const why = job.message && /\.$/.test(job.message) && !done ? `${job.message} ` : '';
      return `${done}${why}${wait}`;
    }
    case 'running':
      if (job.cancelRequested) return 'Stopping…';
      switch (job.stage) {
        case 'assembling':
          return 'Putting the audiobook together on the server…';
        case 'saving':
          return 'Saving into the audiobooks folder…';
        case 'preparing':
          return `The PC is getting ready to make ${thing}…`;
        default: {
          const line = job.message ?? 'Reading';
          const since = job.startedAt ? ` Started ${timeAgo(job.startedAt, now)}.` : '';
          return job.kind === 'generate_audiobook'
            ? `${line}${percent(job.progress)}.${since}`
            : `Making ${thing}: ${line.toLowerCase()}…`;
        }
      }
    case 'done':
      if (job.kind === 'preview_audiobook') return 'The preview is ready.';
      if (job.kind === 'sentence_audio') return 'The sentence audio is ready.';
      if (job.kind === 'voice_sample')
        return 'The sample is ready. Listen, then keep it or try again.';
      return job.linked
        ? `Audiobook made${job.version && job.version > 1 ? ` (version ${job.version})` : ''}. This book now uses it, with its subtitles.`
        : 'Audiobook made, but this book’s audiobook was changed meanwhile, so it was not chosen. Pick it with Change in the Audiobook row (it is marked Generated).';
    case 'cancelled':
      return job.kind === 'generate_audiobook'
        ? 'Making the audiobook was stopped. Nothing was added to the audiobooks folder.'
        : `Making ${thing} was stopped.`;
    case 'failed':
      return job.kind === 'generate_audiobook'
        ? `Making the audiobook failed: ${(job.error ?? 'unknown error').replace(/\.$/, '')}. Nothing was added to the audiobooks folder.`
        : `Making ${thing} failed: ${(job.error ?? 'unknown error').replace(/\.$/, '')}.`;
  }
}

/**
 * The voices a job read with, from its voice map (v1: one narrator; v2, Season 2 Phase 12
 * session 4: the narration voice, and the dialogue voice when it has its own).
 */
export function jobVoices(
  params: AudiobookJob['params']
): { narration: string; dialogue: string | null } | null {
  if (!params) return null;
  if (params.mapVersion === 1) return { narration: params.narrator.name, dialogue: null };
  const narration = params.voices[params.roles.narration]?.name ?? '';
  const dialogue =
    params.roles.dialogue !== params.roles.narration
      ? (params.voices[params.roles.dialogue]?.name ?? null)
      : null;
  return { narration, dialogue };
}

/**
 * “Voice “A”” or “Voice “A”, dialogue “B”” (a job's settings line); session 5 adds the
 * character voices (“, voices for 3 characters”).
 */
export function jobVoicesText(params: AudiobookJob['params']): string {
  const v = jobVoices(params);
  if (!v) return '';
  const base = v.dialogue
    ? `Voice “${v.narration}”, dialogue “${v.dialogue}”`
    : `Voice “${v.narration}”`;
  const c = params && params.mapVersion === 2 ? (params.speakers?.characters ?? 0) : 0;
  return c ? `${base}, voices for ${c} ${c === 1 ? 'character' : 'characters'}` : base;
}

/** The name of a job in Settings' list of waiting and running jobs. */
export function workerJobTitle(job: SubtitleJob | AudiobookJob): string {
  if (job.kind === 'voice_sample') {
    const { params } = job as AudiobookJob;
    if (params?.mapVersion === 2 && params.test) return `Trying the model “${params.model.label}”`;
    return `Voice sample “${jobVoices((job as AudiobookJob).params)?.narration ?? ''}”`;
  }
  const title = job.bookTitle ?? ('audioFileName' in job ? job.audioFileName : '') ?? '';
  if (job.kind === 'preview_audiobook') return `${title} (preview)`;
  if (job.kind === 'sentence_audio') {
    const n = (job as AudiobookJob).chaptersTotal ?? 1;
    return `${title} (sentence audio for Anki${n > 1 ? `, ${n} sentences` : ''})`;
  }
  if (job.kind === 'attribute_speakers') return `${title} (finding who speaks)`;
  return title;
}

/** One line on any job of the PC (Settings > Audiobooks). */
export function isTtsJob(job: SubtitleJob | AudiobookJob): job is AudiobookJob {
  return job.kind !== 'sync_subtitles';
}

/** "Your recording · 24 s" / "Described · 21 s"; `language` in front when there are several. */
export function voiceDetails(v: VoicePreset, language = ''): string {
  const made = `${v.kind === 'clip' ? 'Your recording' : 'Described'} · ${Math.round(v.clipSeconds)} s`;
  return language ? `${language} · ${made}` : made;
}

/** The filter that shows every language. */
export const ALL = 'all';

const JAPANESE = ['ja'];

/** "English"; the code itself when it has no name. */
export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export const voiceLanguage = (v: Pick<VoicePreset, 'language'>) => v.language ?? 'ja';
export const modelLanguages = (m: Pick<TtsModel, 'languages'>) => m.languages ?? JAPANESE;
export const modelDefaultFor = (m: Pick<TtsModel, 'defaultFor' | 'isDefault'>) =>
  m.defaultFor ?? (m.isDefault ? JAPANESE : []);

/**
 * The languages the voice settings speak of: those with a voice or a default voice. Another
 * language the PC could read takes no room until the user has a voice for it.
 */
export function languagesInUse(all: LanguageVoice[], voices: VoicePreset[]): LanguageVoice[] {
  return all.filter((l) => l.choice || voices.some((v) => voiceLanguage(v) === l.language));
}

/** The dialogue voice of a language's line in Settings; "—" when the language has no voice. */
export function dialogueVoiceText(
  choice: Pick<VoiceChoice, 'dialogueVoiceId' | 'dialogueVoiceName'> | null
): string {
  if (!choice) return '—';
  if (!choice.dialogueVoiceId) return 'Same as the voice';
  return choice.dialogueVoiceName ?? 'A deleted voice';
}

/** The quote marks the dialogue voice reads, as the book prints them. */
export const quoteMarks = (language: string) => (language === 'ja' ? '「」' : '“ ”');

/** Models that can copy a voice preset (unknown counts as yes). */
export const modelsForVoices = (models: TtsModel[], language = 'ja') => {
  const usable = models.filter(
    (m) => m.supportsClip !== false && modelLanguages(m).includes(language)
  );
  // The language's default first (the server's list is Japanese's order).
  return [
    ...usable.filter((m) => modelDefaultFor(m).includes(language)),
    ...usable.filter((m) => !modelDefaultFor(m).includes(language))
  ];
};

/** Models that can make a voice from a description (unknown counts as yes). */
export const modelsForDescriptions = (models: TtsModel[], language = 'ja') =>
  models.filter((m) => m.supportsDescription !== false && modelLanguages(m).includes(language));

/** A language filter's chips: "All", then Japanese, English and the others by name. */
export function languageFilters<T>(
  languages: Iterable<string>,
  of: (item: T) => string[]
): ListFilter<T>[] {
  const first = ['en', 'ja'];
  const codes = [...new Set(languages)].sort(
    (a, b) => first.indexOf(b) - first.indexOf(a) || languageName(a).localeCompare(languageName(b))
  );
  return [
    { id: ALL, label: 'All', test: () => true },
    ...codes.map((code) => ({
      id: code,
      label: languageName(code),
      test: (item: T) => of(item).includes(code)
    }))
  ];
}

/** "English", "Japanese, English", "9 languages". */
export const shortLanguages = (codes: string[]) =>
  codes.length > 2 ? `${codes.length} languages` : codes.map(languageName).join(', ');

/** "2.7 GB", "128 MB". */
export const downloadText = (bytes: number) =>
  bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

/** How the test of a model being added stands. */
export function modelTestText(
  test: TtsModelTest,
  worker: GpuWorkerStatus | null,
  now: number
): string {
  const { job } = test;
  if (test.failed) return `Not added: ${(test.error ?? 'the test failed').replace(/\.$/, '')}.`;
  if (!job) return 'Waiting for the PC…';
  if (job.state === 'queued') return audiobookJobText(job, worker, now);
  const doing = job.message ? ` ${job.message.replace(/[.…]$/, '')}…` : '';
  return `Your PC is trying it with a sentence in ${languageName(test.language)}.${doing}`;
}

/** "Aratako/Irodori-TTS-v4.1-Small · 2b28324d" */
export function modelSourceText(m: TtsModel): string {
  return `${m.source} · ${m.revision.slice(0, 8)}`;
}
