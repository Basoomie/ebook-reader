/**
 * The audiobook cleanup's stages (WP21a): 0 = the Audiobookshelf snapshot (taken on request),
 * 1 = identity, 2 = books and file health, 3 = duplicates (WP21b), 4 = online sources (WP21c),
 * 5 = metadata decisions (WP21d), 6 = building japanese-new (WP21e-1), 7 = the daily new arrivals
 * (WP21f-1; On adds new books to the library), 8 = the second pass from the Calibre ebooks (WP21g;
 * a phase of stage 7's run; On gives the paired books their genres, tags and series).
 * Stages 1-5 are Off (default) or Preview (`analyse`: analysis only); On is refused. Stage 6 can
 * also be On (WP21e-1): it then builds the new library next to the live one (hard links only;
 * the service checks its conditions first).
 */
import type Database from 'better-sqlite3';
import { JAPANESE_AUDIO, stageOfRow, type AudioLibrary } from './library';

export type AudioStageMode = 'off' | 'analyse' | 'on';

export const AUDIO_STAGE_NAMES: Record<number, string> = {
  0: 'Audiobookshelf snapshot',
  1: 'Identity (which files are copies)',
  2: 'Books and file health',
  3: 'Duplicates (same recording)',
  4: 'Online sources (Audible, kikubon, audiobook.jp)',
  5: 'Metadata (rules and AI setup E)',
  6: 'Build the new library (japanese-new)',
  7: 'New arrivals (daily)',
  8: 'Calibre ebooks: genres, tags and series (second pass)',
  // WP22a: the English library's stages (rows 11-15).
  11: 'Identity (which files are copies)',
  12: 'Books and file health',
  13: 'Duplicates (same recording)',
  14: 'Online sources (Audible US and UK)',
  15: 'Metadata (rules and AI setup E)',
  // WP22b: the English build and daily run (rows 16-17).
  16: 'Build the new library (english-new)',
  17: 'New arrivals (daily)',
  // English part H2: the English ebook pass (row 18).
  18: 'Calibre ebooks: genres, tags and series (second pass)',
};

/** Stages with a mode in this build (stage 0 is taken on request). */
export const AUDIO_ANALYSIS_STAGES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8];
/** Stages that can be switched On (WP21e-1: the build; WP21f-1: the new arrivals; WP21g). */
export const AUDIO_ON_STAGES: readonly number[] = [6, 7, 8];

export interface AudioStageRow {
  stage: number;
  name: string;
  mode: AudioStageMode;
  state: string;
  pauseReason: string | null;
  pauseDetail: string | null;
  pausedAt: number | null;
  progress: Record<string, unknown>;
  updatedAt: number;
}

interface Row {
  stage: number;
  mode: AudioStageMode;
  state: string;
  pause_reason: string | null;
  pause_detail: string | null;
  paused_at: number | null;
  progress_json: string;
  updated_at: number;
}

function toRow(r: Row): AudioStageRow {
  return {
    stage: r.stage,
    name: AUDIO_STAGE_NAMES[r.stage] ?? `Stage ${r.stage}`,
    mode: r.mode,
    state: r.state,
    pauseReason: r.pause_reason,
    pauseDetail: r.pause_detail,
    pausedAt: r.paused_at,
    progress: JSON.parse(r.progress_json) as Record<string, unknown>,
    updatedAt: r.updated_at,
  };
}

/**
 * WP22a: where a stage row lives. The Japanese library's stages are audio_stages as before;
 * another library's (rows 11-15 for English) are audio_library_stages (library, stage).
 */
function loc(row: number): { table: string; where: string; args: (string | number)[] } {
  const { library, stage } = stageOfRow(row);
  return library.primary
    ? { table: 'audio_stages', where: 'stage = ?', args: [row] }
    : {
        table: 'audio_library_stages',
        where: 'library = ? AND stage = ?',
        args: [library.key, stage],
      };
}

/** One library's stage rows (WP22a; the Japanese library's unless another is named). */
export function listAudioStages(
  db: Database.Database,
  library: AudioLibrary = JAPANESE_AUDIO,
): AudioStageRow[] {
  if (library.primary)
    return (db.prepare('SELECT * FROM audio_stages ORDER BY stage').all() as Row[]).map(toRow);
  return (
    db
      .prepare('SELECT * FROM audio_library_stages WHERE library = ? ORDER BY stage')
      .all(library.key) as Row[]
  ).map((r) => toRow({ ...r, stage: library.stageBase + r.stage }));
}

export function getAudioStage(db: Database.Database, stage: number): AudioStageRow {
  const l = loc(stage);
  const r = db.prepare(`SELECT * FROM ${l.table} WHERE ${l.where}`).get(...l.args) as
    | Row
    | undefined;
  if (!r) throw new Error(`No audiobook stage ${stage}`);
  return toRow({ ...r, stage });
}

export function setAudioStageMode(
  db: Database.Database,
  stage: number,
  mode: AudioStageMode,
  now = Date.now(),
): void {
  // WP22a: a row of another library is checked by its own stage number and stage list.
  const { library, stage: n } = stageOfRow(stage);
  if (!AUDIO_ANALYSIS_STAGES.includes(n) || !library.stages.includes(n))
    throw new Error('This stage has no mode');
  // WP22b: every library's stages 6 and 7; English part H2: and stage 8.
  if (mode === 'on' && !AUDIO_ON_STAGES.includes(n))
    throw new Error('Only stages 6 (the build) and 7 (new arrivals) can be switched on');
  const l = loc(stage);
  db.prepare(`UPDATE ${l.table} SET mode = ?, updated_at = ? WHERE ${l.where}`).run(
    mode,
    now,
    ...l.args,
  );
  // Off ends a stage's AI wait (no limit, a key, a model check): it is judged again when the
  // stage is switched back to Preview, so the card shows no old pause while it is off.
  if (mode === 'off')
    db.prepare(
      `UPDATE ${l.table} SET pause_reason = NULL, pause_detail = NULL, paused_at = NULL
       WHERE ${l.where} AND pause_reason = 'ai'`,
    ).run(...l.args);
}

export function updateAudioStage(
  db: Database.Database,
  stage: number,
  changes: { state?: string; progress?: Record<string, unknown> },
  now = Date.now(),
): void {
  const cur = getAudioStage(db, stage);
  const l = loc(stage);
  db.prepare(
    `UPDATE ${l.table} SET state = ?, progress_json = ?, updated_at = ? WHERE ${l.where}`,
  ).run(
    changes.state ?? cur.state,
    JSON.stringify(changes.progress ?? cur.progress),
    now,
    ...l.args,
  );
}

export function pauseAudioStage(
  db: Database.Database,
  stage: number,
  reason: string,
  detail: string | null,
  now = Date.now(),
): void {
  const l = loc(stage);
  db.prepare(
    `UPDATE ${l.table} SET pause_reason = ?, pause_detail = ?, paused_at = ?, updated_at = ?
     WHERE ${l.where}`,
  ).run(reason, detail, now, now, ...l.args);
  tellAudioStagePaused(stage, reason);
}

/**
 * Notifications (N1): told after an audiobook stage pauses, outside the caller's transaction
 * and never able to break it. They read the stage rows themselves (a repeat is no new alert).
 */
const audioStagePauseListeners = new Set<(stage: number, reason: string) => void>();

export function onAudioStagePaused(listener: (stage: number, reason: string) => void): () => void {
  audioStagePauseListeners.add(listener);
  return () => audioStagePauseListeners.delete(listener);
}

function tellAudioStagePaused(stage: number, reason: string): void {
  for (const listener of audioStagePauseListeners) {
    setImmediate(() => {
      try {
        listener(stage, reason);
      } catch {
        // A listener's problem is its own.
      }
    });
  }
}

export function resumeAudioStage(db: Database.Database, stage: number, now = Date.now()): void {
  const l = loc(stage);
  db.prepare(
    `UPDATE ${l.table} SET pause_reason = NULL, pause_detail = NULL, paused_at = NULL,
     updated_at = ? WHERE ${l.where}`,
  ).run(now, ...l.args);
}
