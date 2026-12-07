/**
 * English part H2: the Calibre library an audio library's stage 8 pairs with, from the reader's
 * own setting: the one reader library whose audio folder (libraries.audio_dir) is the audio
 * library's folder (japanese-library <-> japanese, english-library <-> english since part H1).
 * Before H2 the Japanese pass took the Calibre cleanup's target library, which is the same
 * library (japanese-library's audio folder is `japanese`). Two reader libraries naming one audio
 * folder, or none: no target (stage 8 says the library is not set up; it never guesses).
 */
import type Database from 'better-sqlite3';
import { listLibraries, type Library } from '../../calibre/libraries';

const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/^\/+|\/+$/g, '');

export function calibreLibraryForAudio(db: Database.Database, folder: string): Library | null {
  const want = norm(folder);
  if (!want) return null;
  const libs = listLibraries(db).filter((l) => norm(l.audioDir) === want);
  return libs.length === 1 ? libs[0] : null;
}
