/**
 * Settings › Notifications › Discord status (docs/design/discord-status.md), stored on the
 * server: one JSON value in ttsu.db notification_settings under its own key.
 */
import type Database from 'better-sqlite3';

export type TitleMode = 'always' | 'unblurred' | 'never';

export interface DiscordStatusSettings {
  enabled: boolean;
  /** The user's Discord application (its name is what "Playing" shows). Not a secret. */
  applicationId: string;
  /** unblurred: a book the cover rules blur shows "Reading" in place of its title. */
  title: TitleMode;
  /** The book's cover (a store's public address) in place of the application's icon. */
  showCover: boolean;
  showSpeed: boolean;
  speedAfterMinutes: number;
  hideAfterPauseMinutes: number;
  updateSeconds: number;
  expireSeconds: number;
  /** Whose reading shows: the user who switched it on (another user's never does). */
  ownerId: string | null;
}

export const DEFAULT_DISCORD_STATUS_SETTINGS: DiscordStatusSettings = {
  enabled: false,
  applicationId: '',
  title: 'unblurred',
  showCover: false,
  showSpeed: true,
  speedAfterMinutes: 5,
  hideAfterPauseMinutes: 5,
  updateSeconds: 60,
  expireSeconds: 180,
  ownerId: null,
};

export const DISCORD_STATUS_LIMITS = {
  speedAfterMinutes: [0, 60],
  hideAfterPauseMinutes: [1, 60],
  updateSeconds: [15, 600],
  expireSeconds: [30, 3600],
} as const;

export class DiscordSettingsError extends Error {}

/** Merges a whole or partial object over `base`; throws a plain message for a bad value. */
export function mergeDiscordStatusSettings(
  base: DiscordStatusSettings,
  input: unknown,
): DiscordStatusSettings {
  const out = { ...base };
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const key of ['enabled', 'showCover', 'showSpeed'] as const) {
    if (i[key] === undefined) continue;
    if (typeof i[key] !== 'boolean') throw new DiscordSettingsError('A switch must be on or off');
    out[key] = i[key] as boolean;
  }
  if (i.applicationId !== undefined) {
    const v = typeof i.applicationId === 'string' ? i.applicationId.trim() : null;
    if (v === null || (v !== '' && !/^\d{17,20}$/.test(v))) {
      throw new DiscordSettingsError(
        'The application ID is a number of 17 to 20 digits (Discord’s developer page, General Information)',
      );
    }
    out.applicationId = v;
  }
  if (i.title !== undefined) {
    if (!['always', 'unblurred', 'never'].includes(i.title as string)) {
      throw new DiscordSettingsError('The title must be always, unblurred or never');
    }
    out.title = i.title as TitleMode;
  }
  for (const [key, [min, max]] of Object.entries(DISCORD_STATUS_LIMITS)) {
    const n = i[key];
    if (n === undefined) continue;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) {
      throw new DiscordSettingsError(`Use a whole number from ${min} to ${max}`);
    }
    out[key as keyof typeof DISCORD_STATUS_LIMITS] = n;
  }
  if (out.expireSeconds < out.updateSeconds * 2) {
    throw new DiscordSettingsError(
      'A device is forgotten too soon: use at least twice the time between updates',
    );
  }
  if (out.enabled && !out.applicationId) out.enabled = false;
  return out;
}

const KEY = 'discordStatus';
const HELPER_KEY = 'discordStatusHelperSeen';

function readRow(db: Database.Database, key: string): unknown {
  const row = db.prepare('SELECT value_json FROM notification_settings WHERE key = ?').get(key) as
    | { value_json: string }
    | undefined;
  return row ? JSON.parse(row.value_json) : null;
}

function writeRow(db: Database.Database, key: string, value: unknown, now: number): void {
  db.prepare(
    `INSERT INTO notification_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(key, JSON.stringify(value), now);
}

export function readDiscordStatusSettings(db: Database.Database): DiscordStatusSettings {
  try {
    const stored = readRow(db, KEY) as Partial<DiscordStatusSettings> | null;
    const s = mergeDiscordStatusSettings(DEFAULT_DISCORD_STATUS_SETTINGS, stored);
    return { ...s, ownerId: typeof stored?.ownerId === 'string' ? stored.ownerId : null };
  } catch {
    return { ...DEFAULT_DISCORD_STATUS_SETTINGS };
  }
}

export function writeDiscordStatusSettings(
  db: Database.Database,
  settings: DiscordStatusSettings,
  now = Date.now(),
): void {
  writeRow(db, KEY, settings, now);
}

/** Whether a PC worker that knows the Discord status was ever in touch (Settings › Setup). */
export function discordHelperEverSeen(db: Database.Database): boolean {
  return readRow(db, HELPER_KEY) !== null;
}

export function noteDiscordHelperSeen(db: Database.Database, now = Date.now()): void {
  writeRow(db, HELPER_KEY, true, now);
}
