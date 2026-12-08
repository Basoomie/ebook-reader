/**
 * The Hardcover shelf sync's settings (2026-12-08, design goodreads-hardcover.md part C; Settings
 * › Library › Hardcover). One JSON value in ttsu.db `hardcover_settings`, laid over the defaults.
 * Off after deploy: the checks start when the user switches it on (with a token pasted).
 */
import type Database from 'better-sqlite3';

export interface HardcoverSettings {
  /** The checks: off = nothing is asked (what was applied stays). */
  enabled: boolean;
  /** The reader libraries matched; empty = every English library. */
  libraries: string[];
  /** Read, Currently Reading and Did Not Finish change the reader's statuses. */
  statuses: boolean;
  /** Want to Read as a smart collection (hardcover:wish). */
  wish: boolean;
  /** What changed since the last check, every this many minutes. */
  quickMinutes: number;
  /** Every shelf, every this many hours (removals). */
  fullHours: number;
  /** More changes than this ask first (Review) instead of being applied. */
  askAbove: number;
  /** When the user first applied or skipped the changes: until then every change asks first. */
  reviewedAt: number | null;
  /** The smart collection made for Want to Read (null until made). */
  collectionId: string | null;
}

export const DEFAULT_HARDCOVER_SETTINGS: HardcoverSettings = {
  enabled: false,
  libraries: [],
  statuses: true,
  wish: true,
  quickMinutes: 60,
  fullHours: 24,
  askAbove: 10,
  reviewedAt: null,
  collectionId: null,
};

export class HardcoverSettingsError extends Error {}

const NUMBERS: Partial<Record<keyof HardcoverSettings, [number, number]>> = {
  quickMinutes: [10, 1440],
  fullHours: [1, 168],
  askAbove: [0, 10000],
};
const FLAGS: (keyof HardcoverSettings)[] = ['enabled', 'statuses', 'wish'];

export function readHardcoverSettings(db: Database.Database): HardcoverSettings {
  const row = db.prepare('SELECT json FROM hardcover_settings WHERE id = 1').get() as
    | { json: string }
    | undefined;
  let stored: Record<string, unknown> = {};
  try {
    stored = row ? (JSON.parse(row.json) as Record<string, unknown>) : {};
  } catch {
    stored = {};
  }
  const out: HardcoverSettings = { ...DEFAULT_HARDCOVER_SETTINGS, libraries: [] };
  const o = out as unknown as Record<string, unknown>;
  for (const [key, [min, max]] of Object.entries(NUMBERS) as [string, [number, number]][]) {
    const v = stored[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max) o[key] = v;
  }
  for (const key of FLAGS) if (typeof stored[key] === 'boolean') o[key] = stored[key];
  if (Array.isArray(stored.libraries))
    out.libraries = stored.libraries.filter((l): l is string => typeof l === 'string');
  if (typeof stored.reviewedAt === 'number') out.reviewedAt = stored.reviewedAt;
  if (typeof stored.collectionId === 'string') out.collectionId = stored.collectionId;
  return out;
}

function write(db: Database.Database, s: HardcoverSettings): HardcoverSettings {
  db.prepare(
    `INSERT INTO hardcover_settings (id, json) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
  ).run(JSON.stringify(s));
  return s;
}

/** The user's settings (Settings › Library › Hardcover): the switches, libraries and timings. */
export function saveHardcoverSettings(
  db: Database.Database,
  patch: Record<string, unknown>,
  englishLibraries: string[],
): HardcoverSettings {
  const next = readHardcoverSettings(db);
  const o = next as unknown as Record<string, unknown>;
  for (const [key, v] of Object.entries(patch)) {
    if (FLAGS.includes(key as keyof HardcoverSettings)) {
      if (typeof v !== 'boolean') throw new HardcoverSettingsError(`${key} must be true or false`);
      o[key] = v;
      continue;
    }
    if (key === 'libraries') {
      if (!Array.isArray(v) || v.some((l) => typeof l !== 'string'))
        throw new HardcoverSettingsError('libraries must be a list of library ids');
      for (const l of v as string[])
        if (!englishLibraries.includes(l))
          throw new HardcoverSettingsError(`${l} is not an English library`);
      next.libraries = [...new Set(v as string[])];
      continue;
    }
    const range = NUMBERS[key as keyof HardcoverSettings];
    if (!range) throw new HardcoverSettingsError(`Unknown setting: ${key}`);
    const [min, max] = range;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
      throw new HardcoverSettingsError(`${key} must be a number from ${min} to ${max}`);
    o[key] = v;
  }
  return write(db, next);
}

/** The server's own fields (not the user's to set through the settings route). */
export function setHardcoverInternal(
  db: Database.Database,
  patch: Partial<Pick<HardcoverSettings, 'reviewedAt' | 'collectionId'>>,
): HardcoverSettings {
  return write(db, { ...readHardcoverSettings(db), ...patch });
}
