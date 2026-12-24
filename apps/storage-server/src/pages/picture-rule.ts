/**
 * The picture-book rule's two numbers: synced global settings (web: Settings › Reader › Picture
 * books, lib/picture-reader/picture-settings.ts), read here as `global:<key>` like the other
 * thresholds the server uses (catalog/series-figures.ts). Unset or out of range: the default.
 */
import type Database from 'better-sqlite3';
import { globalSetting } from '../sync/global-setting';
import { DEFAULT_PICTURE_RULE, MAX_RULE_CHARS, type PictureRule } from './book-pages';

export const PICTURE_RULE_KEYS: Record<keyof PictureRule, string> = {
  minSharePercent: 'pictureBookMinSharePercent',
  maxChars: 'pictureBookMaxChars',
};

/** Each number's allowed range (the web's fields use the same). */
export const PICTURE_RULE_LIMITS: Record<keyof PictureRule, { min: number; max: number }> = {
  minSharePercent: { min: 50, max: 100 },
  maxChars: { min: 0, max: MAX_RULE_CHARS },
};

export function pictureRule(db: Database.Database, userId: string): PictureRule {
  const out = { ...DEFAULT_PICTURE_RULE };
  for (const key of Object.keys(PICTURE_RULE_KEYS) as (keyof PictureRule)[]) {
    const raw = globalSetting(db, userId, PICTURE_RULE_KEYS[key]);
    const n = raw === null || raw.trim() === '' ? NaN : Number(raw);
    const { min, max } = PICTURE_RULE_LIMITS[key];
    if (Number.isFinite(n) && n >= min && n <= max) out[key] = n;
  }
  return out;
}
