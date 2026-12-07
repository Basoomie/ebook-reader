/**
 * Stage 3's inputs from outside the audiobook roots (WP21b). Kept out of `cleanup/audio/`, whose
 * modules reach the file system only through that folder's one read-only module.
 *
 * - The labeled pairs of the reference sample (labels.json), read from
 *   `<DB_DIR>/cleanup/reference-sample/audio/labels.json` unless Settings names another file
 *   (plan section 1: the reference sample lives beside Calibre's in appdata).
 * - The audio files the reader wrote into the library (merges, WP15f), from ttsu.db's
 *   `audio_writes`: they never compete in stage 3 (design section 7).
 */
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { getSettings } from './settings';

export const AUDIO_LABELS_FILENAME = 'labels.json';

export function defaultAudioLabelsFile(dbDir: string): string {
  return path.join(dbDir, 'cleanup', 'reference-sample', 'audio', AUDIO_LABELS_FILENAME);
}

export function audioLabelsReader(
  cleanupDb: Database.Database,
  dbDir: string | null,
): () => { text: string | null; error: string | null } {
  return () => {
    const configured = getSettings(cleanupDb).gate.audiobookPairsFile;
    const file = configured || (dbDir ? defaultAudioLabelsFile(dbDir) : '');
    if (!file) return { text: null, error: 'No database folder: the labeled pairs can’t be found' };
    try {
      return { text: fs.readFileSync(file, 'utf8'), error: null };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return {
        text: null,
        error:
          code === 'ENOENT'
            ? `The labeled pairs are not there: ${file}`
            : `${file}: ${(err as Error).message}`,
      };
    }
  };
}

/**
 * WP22a: the English library's labels (books and copy pairs, the same form as the Japanese
 * library's): `<DB_DIR>/cleanup/reference-sample/audio-en/labels.json`, unless Settings names
 * another file.
 */
export function defaultEnglishLabelsFile(dbDir: string): string {
  return path.join(dbDir, 'cleanup', 'reference-sample', 'audio-en', AUDIO_LABELS_FILENAME);
}

export function englishLabelsReader(
  cleanupDb: Database.Database,
  dbDir: string | null,
): () => { text: string | null; error: string | null } {
  return () => {
    const configured = getSettings(cleanupDb).gate.audiobookEnLabelsFile;
    const file = configured || (dbDir ? defaultEnglishLabelsFile(dbDir) : '');
    if (!file)
      return { text: null, error: 'No database folder: the English labels can’t be found' };
    try {
      return { text: fs.readFileSync(file, 'utf8'), error: null };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return {
        text: null,
        error:
          code === 'ENOENT'
            ? `The English labels are not there: ${file}`
            : `${file}: ${(err as Error).message}`,
      };
    }
  };
}

export const EBOOK_LABELS_FILENAME = 'ebook-pairs.json';

/** Stage 8 (WP21g): the labeled audiobook-ebook pairs (the gate's file). */
export function ebookLabelsReader(
  cleanupDb: Database.Database,
  dbDir: string | null,
  /** English part H2: the English library's own labels (audio-en/ebook-pairs.json). */
  library: 'japanese' | 'english' = 'japanese',
): () => { text: string | null; error: string | null } {
  return () => {
    const gate = getSettings(cleanupDb).gate;
    const configured =
      library === 'english' ? gate.audiobookEnEbookPairsFile : gate.audiobookEbookPairsFile;
    const folder = library === 'english' ? 'audio-en' : 'audio';
    const file =
      configured ||
      (dbDir ? path.join(dbDir, 'cleanup', 'reference-sample', folder, EBOOK_LABELS_FILENAME) : '');
    if (!file)
      return { text: null, error: 'No database folder: the labeled ebook pairs can’t be found' };
    try {
      return { text: fs.readFileSync(file, 'utf8'), error: null };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return {
        text: null,
        error:
          code === 'ENOENT'
            ? `The labeled ebook pairs are not there: ${file}`
            : `${file}: ${(err as Error).message}`,
      };
    }
  };
}

/**
 * Library paths (relative to the cleanup's library root, e.g. `作者/本/本 (merged).m4b`) of
 * audio files the reader wrote. The reader's paths are relative to AUDIOBOOKS_DIR
 * (media/audiobooks), so only those under the library's folder count, without that first part.
 *
 * The library's folder is the reader's own name for it (`libraries.audio_dir`, `japanese`), not
 * the mount's (WP21f-1, known bug from WP21e-2: CLEANUP_AUDIO_LIBRARY_DIR is
 * `/cleanup-audio/library` on the NAS, so the mount's last part `library` never matched).
 */
export function readerLibraryFolder(mainDb: Database.Database, libraryDir: string): string {
  const mount = path.basename(libraryDir);
  try {
    const dirs = (
      mainDb.prepare(`SELECT audio_dir FROM libraries WHERE audio_dir IS NOT NULL`).all() as {
        audio_dir: string;
      }[]
    )
      .map((r) => r.audio_dir.replace(/^\/+|\/+$/g, ''))
      .filter((d) => d && !d.includes('/'));
    if (dirs.includes(mount)) return mount;
    if (dirs.length === 1) return dirs[0];
    if (dirs.includes('japanese')) return 'japanese';
  } catch {
    // no libraries table (tests): the mount's name
  }
  return mount;
}

export function readerWrittenFiles(
  mainDb: Database.Database,
  libraryDir: string,
  /** WP22b: the library's own folder (the English library: english), not found from the mount. */
  folder?: string,
): () => string[] {
  return () => {
    try {
      const libraryFolder = folder ?? readerLibraryFolder(mainDb, libraryDir);
      const rows = mainDb
        .prepare(
          `SELECT final_rel_path FROM audio_writes WHERE state = 'done' AND final_rel_path IS NOT NULL`,
        )
        .all() as { final_rel_path: string }[];
      const prefix = `${libraryFolder}/`;
      return rows
        .map((r) => r.final_rel_path)
        .filter((p) => p.startsWith(prefix))
        .map((p) => p.slice(prefix.length));
    } catch {
      return [];
    }
  };
}

/**
 * WP21e-1: a short hash of the reader's audio links and its audiobook folders (path, present or
 * not, generated or not), taken before and after stage 6's build: the build must change neither.
 * The scan's own bookkeeping (seen times, durations) is left out: it changes on every scan.
 */
export function readerAudioState(mainDb: Database.Database): () => string | null {
  return () => {
    try {
      const links = mainDb
        .prepare(
          `SELECT user_id, book_id, state, folder_rel_path, file_name, subtitle_rel_path,
                  subtitle_state, source FROM audio_links ORDER BY user_id, book_id`,
        )
        .all();
      const folders = mainDb
        .prepare(
          `SELECT library_id, rel_path, missing_at IS NULL AS present, generated FROM audio_folders
           ORDER BY library_id, rel_path`,
        )
        .all();
      return createHash('sha256')
        .update(JSON.stringify({ links, folders }))
        .digest('hex')
        .slice(0, 16);
    } catch {
      return null;
    }
  };
}
