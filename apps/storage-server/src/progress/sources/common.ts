/** Small helpers the progress sources share. */
import type Database from 'better-sqlite3';
import { isObj } from '../generic';
import type { ProgressEnv, ProgressWait } from '../types';

export type Obj = Record<string, unknown>;

/** A saved progress_json, or null when it isn't an object. */
export function parse(json: string | null | undefined): Obj | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as unknown;
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

export function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

export function n(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** " (manga-library)": the library's name as Settings shows it (ttsu.db libraries). */
export function libraryName(env: ProgressEnv, id: string | null | undefined): string {
  if (!id) return '';
  const db: Database.Database | null = env.mainDb;
  if (!db) return id;
  try {
    const r = db.prepare('SELECT name, folder FROM libraries WHERE id = ?').get(id) as
      | { name: string | null; folder: string }
      | undefined;
    return r?.name || r?.folder || id;
  } catch {
    return id;
  }
}

export function cleanupLink(libraryId?: string | null): string {
  return libraryId ? `/cleanup?library=${encodeURIComponent(libraryId)}` : '/cleanup';
}

export const AUDIO_LINK = '/cleanup?tab=audiobooks';

/**
 * A card's line that says the job waits, and why (the stages' in-memory lines, the audiobook
 * run's line): every such line names its reason. Any other line is work going on, and a line of
 * work that doesn't move is a stall.
 */
const WAIT_LINE =
  /^(Waiting|Giving the disk|Preview|Paused|The analysis failed|Stage \d+ failed|Not applying|No labeled|A batch is being applied|Choose the library|The Calibre folder|The audiobook folders|The torrents folder|The library folder|The \S+ folder is writable|Not checked yet|Built, checked|Planned\. Waiting|Told Audiobookshelf|Every field left to apply is paused|The fetch container|Done)/;

export function lineWait(line: string | null | undefined): ProgressWait | null {
  if (!line) return null;
  if (!WAIT_LINE.test(line)) return null;
  if (/^Paused/.test(line)) return { reason: 'paused', text: line };
  // Stage 5's labels-only write (cleanup-service apply5) says what Preview still writes, then
  // why it waits: the wait is the second sentence's (a batch being applied is no wait on you).
  const labels = /^Preview: only the label of .+? is written\. (.+)$/.exec(line);
  if (labels) return { reason: lineWait(labels[1])?.reason ?? 'recorded', text: line };
  if (/^Preview/.test(line)) return { reason: 'user', text: line };
  if (/the disk|uses the disk/i.test(line)) return { reason: 'disk_lock', text: line };
  if (/sidecar|container|helper/i.test(line)) return { reason: 'helper', text: line };
  if (/is paused/.test(line)) return { reason: 'gate', text: line };
  if (/batch is being applied|finish writing|removing identical/i.test(line))
    return { reason: 'batch', text: line };
  if (/reader's index|index of the library/i.test(line)) return { reason: 'index', text: line };
  if (/safety checks|folder|Choose the library|Not checked yet/i.test(line))
    return { reason: 'setup', text: line };
  if (/is Off/.test(line)) return { reason: 'stage_off', text: line };
  if (/gate|No labeled/i.test(line)) return { reason: 'gate', text: line };
  if (/^Waiting for (stage|stages)/i.test(line)) return { reason: 'other_run', text: line };
  return { reason: 'recorded', text: line };
}

/**
 * A step asking the models, from the AI runner's counts it saves ({ queued, sent, answered, … }):
 * every question left is out at a provider's batch (answered in the provider's own time; the AI
 * layer cancels and asks again a batch that stalls).
 */
export function aiWait(counts: unknown): ProgressWait | null {
  if (!isObj(counts)) return null;
  const queued = n(counts.queued) ?? 0;
  const sent = n(counts.sent) ?? 0;
  return queued === 0 && sent > 0
    ? { reason: 'ai', text: `${sent.toLocaleString('en-US')} questions out at the provider` }
    : null;
}

/** The AI runner's counts as marks (any answer, send or failure is work). */
export function aiMarks(counts: unknown): string[] {
  if (!isObj(counts)) return [];
  return Object.entries(counts)
    .filter(([, v]) => typeof v === 'number')
    .map(([k, v]) => `ai.${k}=${String(v)}`)
    .sort();
}

/** A stage's or pass's pause (pause_reason / paused_reason): its own alert told the user. */
export function pauseWait(reason: string | null, detail?: string | null): ProgressWait | null {
  return reason ? { reason: 'paused', text: `paused: ${detail ?? reason}` } : null;
}
