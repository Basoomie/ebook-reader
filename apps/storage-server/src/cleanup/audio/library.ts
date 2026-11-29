/**
 * The audiobook libraries the cleanup knows (WP22a): one pipeline, two libraries. Japanese is the
 * primary library (every stage 0-8, as since WP21a); English has stages 1-5 (analysis only; the
 * build, switch, daily run and library changes are WP22b). Each library's stages are their own
 * rows of audio_stages: Japanese 0-8 as before, English 11-15. Every key the English library
 * makes (book, copy and unit keys) starts with `en:`; the Japanese keys are unchanged byte for
 * byte (they key the AI answers, the review choices and the gates).
 */
export type AudioLibraryKey = 'japanese' | 'english';

export interface AudioLibrary {
  key: AudioLibraryKey;
  /** Shown on the page and in notifications. */
  label: string;
  primary: boolean;
  language: 'ja' | 'en';
  /** audio_stages row = stageBase + stage number. */
  stageBase: number;
  /** Prefix of every book, copy and unit key ('' for Japanese: keys unchanged). */
  keyPrefix: string;
  /** The stage numbers this library has. */
  stages: readonly number[];
  /** Stage 5's AI stage key (ai_items, ai_values). */
  aiStage: string;
}

export const JAPANESE_AUDIO: AudioLibrary = {
  key: 'japanese',
  label: 'Japanese',
  primary: true,
  language: 'ja',
  stageBase: 0,
  keyPrefix: '',
  stages: [0, 1, 2, 3, 4, 5, 6, 7, 8],
  aiStage: 'audio5',
};

export const ENGLISH_AUDIO: AudioLibrary = {
  key: 'english',
  label: 'English',
  primary: false,
  language: 'en',
  stageBase: 10,
  keyPrefix: 'en:',
  stages: [1, 2, 3, 4, 5],
  aiStage: 'audio5en',
};

export const AUDIO_LIBRARIES: readonly AudioLibrary[] = [JAPANESE_AUDIO, ENGLISH_AUDIO];

export function audioLibrary(key: string | null | undefined): AudioLibrary | null {
  if (key === undefined || key === null || key === '') return JAPANESE_AUDIO;
  return AUDIO_LIBRARIES.find((l) => l.key === key) ?? null;
}

/** The audio_stages row of a library's stage. */
export function stageRow(lib: AudioLibrary, stage: number): number {
  return lib.stageBase + stage;
}

/** The library an audio_stages row belongs to, and its stage number there. */
export function stageOfRow(row: number): { library: AudioLibrary; stage: number } {
  if (row >= ENGLISH_AUDIO.stageBase + 1 && row <= ENGLISH_AUDIO.stageBase + 9) {
    return { library: ENGLISH_AUDIO, stage: row - ENGLISH_AUDIO.stageBase };
  }
  return { library: JAPANESE_AUDIO, stage: row };
}

/** A disk-lock owner name of this library (the Japanese names are unchanged). */
export function ownerOf(lib: AudioLibrary, owner: string): string {
  return lib.primary ? owner : `${owner} (${lib.label} library)`;
}
