/**
 * The audiobook libraries the cleanup knows (WP22a): one pipeline, two libraries. Japanese is the
 * primary library (every stage 0-8, as since WP21a); English has stages 1-8 (WP22a analysed it,
 * WP22b builds it, switches it and runs its daily new arrivals and library changes; English part
 * H2 adds stage 8, the ebook pass, with english-library's ebooks). Each library's stages are their
 * own rows: Japanese 0-8 in audio_stages as before, English 11-18 in audio_library_stages. Every book and copy key the
 * English library makes starts with `en:`; the Japanese keys are unchanged byte for byte (they
 * key the AI answers, the review choices and the gates).
 *
 * WP22b: the folder names of a library (its torrents and media folder, the build's staging
 * folders, the old library's name after the switch), the tags its metadata.json writes and its
 * row in the one-row-per-library state tables are fields here, so the build, the switch and the
 * daily run are one code path; the Japanese values are exactly the names that code used before.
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
  /** Its folder under torrents/audiobooks and media/audiobooks. */
  folder: string;
  /** The folders stage 6 builds into, under media/audiobooks (null: the library has none). */
  buildFolders: { main: string; ai: string | null };
  /** The same areas after the switch (the build folders renamed). */
  liveFolders: { main: string; ai: string | null };
  /** The live library's name after the switch, until it is deleted. */
  oldFolder: string;
  /** metadata.json's tags for a dramatization and for several narrators. */
  tags: { drama: string; multiNarrator: string };
  /** Its row in the one-row-per-library tables (audio_switch, audio_covers_state). */
  stateId: number;
  /** Which series names a book's folder (build-plan.ts `folderSeries`). */
  folderSeries: 'first' | 'umbrella';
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
  folder: 'japanese',
  buildFolders: { main: 'japanese-new', ai: 'japanese-generated-new' },
  liveFolders: { main: 'japanese', ai: 'japanese-generated' },
  oldFolder: 'japanese-old',
  tags: { drama: 'ドラマCD', multiNarrator: '複数ナレーター' },
  stateId: 1,
  folderSeries: 'first',
};

export const ENGLISH_AUDIO: AudioLibrary = {
  key: 'english',
  label: 'English',
  primary: false,
  language: 'en',
  stageBase: 10,
  keyPrefix: 'en:',
  // English part H2: stage 8 (row 18), paired with the Calibre library whose audio folder is
  // `english` (english-library since part H1).
  stages: [1, 2, 3, 4, 5, 6, 7, 8],
  aiStage: 'audio5en',
  folder: 'english',
  // No AI books in the English library (WP22b): one area.
  buildFolders: { main: 'english-new', ai: null },
  liveFolders: { main: 'english', ai: null },
  oldFolder: 'english-old',
  // The user, WP22a decision 4 and WP22b planning (2026-11-30).
  tags: { drama: 'Dramatized', multiNarrator: 'Multiple Narrators' },
  stateId: 2,
  // WP22b: a book in several series is filed under the umbrella series (every Discworld novel
  // in Discworld/, not by the store's order of its sub-series).
  folderSeries: 'umbrella',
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

/** The library a stage-7 run, a switch row or a key belongs to, by its key. */
export function libraryOf(key: string | null | undefined): AudioLibrary {
  return audioLibrary(key) ?? JAPANESE_AUDIO;
}

/** A disk-lock owner name of this library (the Japanese names are unchanged). */
export function ownerOf(lib: AudioLibrary, owner: string): string {
  if (lib.primary) return owner;
  // The owner names say the Japanese folders (japanese-new): another library names its own.
  return `${owner.replace(/japanese-new/g, lib.buildFolders.main)} (${lib.label} library)`;
}
