/**
 * WP21f-1: whether the library has been switched to the built one (WP21e-2). Once it has,
 * stage 6 is frozen (its plan, manifest and move list are history; a new analysis of stages
 * 1-5 never plans again or pauses it) and new books are added by stage 7. Its own module, so
 * stage 6, stage 7 and stage 3 can ask without importing the switch.
 *
 * WP22b: one row per library (`audio_switch.id` = the library's `stateId`: Japanese 1, English
 * 2); the Japanese library's default keeps every caller's answer as before.
 */
import type Database from 'better-sqlite3';
import { JAPANESE_AUDIO, type AudioLibrary } from './library';

export function librarySwitched(
  db: Database.Database,
  lib: AudioLibrary = JAPANESE_AUDIO,
): boolean {
  const row = db.prepare('SELECT state FROM audio_switch WHERE id = ?').get(lib.stateId) as
    | { state: string }
    | undefined;
  return row?.state === 'switched' || row?.state === 'deleted';
}
