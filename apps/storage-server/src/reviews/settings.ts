/**
 * Book reviews: the server's settings (reviews.db `review_settings`, Settings › Library ›
 * Reviews). User settings, never constants (CLAUDE.md).
 */
import type Database from 'better-sqlite3';

/** 読書メーター pages a round reads: 1, 3, 5, 10 (the newest 40/120/200/400) or 0 = all. */
export const BOOKMETER_PAGE_CHOICES = [1, 3, 5, 10, 0] as const;

export interface ReviewSettings {
  /** Pages of 読書メーター's newest reviews a round reads (0 = every page). Default 1 (user). */
  bookmeterPages: number;
  /** Read 読書メーター's reviews of books Reading, next in a series or in a collection ahead. */
  readAhead: boolean;
  /** How old a book's reviews may be before they are read again (days). */
  refreshDays: number;
  /** Read-ahead requests waiting in the fetch queue at once. */
  aheadQueued: number;
}

export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = {
  bookmeterPages: 1,
  readAhead: true,
  refreshDays: 30,
  aheadQueued: 20,
};

export class ReviewSettingsError extends Error {}

function clean(v: unknown, base: ReviewSettings): ReviewSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out = { ...base };
  if (o.bookmeterPages !== undefined) {
    const n = Number(o.bookmeterPages);
    if (!(BOOKMETER_PAGE_CHOICES as readonly number[]).includes(n))
      throw new ReviewSettingsError('bookmeterPages must be 1, 3, 5, 10 or 0 (all)');
    out.bookmeterPages = n;
  }
  if (o.readAhead !== undefined) {
    if (typeof o.readAhead !== 'boolean')
      throw new ReviewSettingsError('readAhead must be true or false');
    out.readAhead = o.readAhead;
  }
  if (o.refreshDays !== undefined) {
    const n = Math.round(Number(o.refreshDays));
    if (!Number.isFinite(n) || n < 1 || n > 365)
      throw new ReviewSettingsError('refreshDays must be 1-365');
    out.refreshDays = n;
  }
  if (o.aheadQueued !== undefined) {
    const n = Math.round(Number(o.aheadQueued));
    if (!Number.isFinite(n) || n < 1 || n > 500)
      throw new ReviewSettingsError('aheadQueued must be 1-500');
    out.aheadQueued = n;
  }
  return out;
}

export function readReviewSettings(db: Database.Database): ReviewSettings {
  const row = db.prepare('SELECT value FROM review_settings WHERE id = 1').get() as
    | { value: string }
    | undefined;
  if (!row) return { ...DEFAULT_REVIEW_SETTINGS };
  try {
    return clean(JSON.parse(row.value), DEFAULT_REVIEW_SETTINGS);
  } catch {
    return { ...DEFAULT_REVIEW_SETTINGS };
  }
}

/** Saves the given fields over the current settings; throws ReviewSettingsError on a bad one. */
export function saveReviewSettings(db: Database.Database, patch: unknown): ReviewSettings {
  const next = clean(patch, readReviewSettings(db));
  db.prepare(
    `INSERT INTO review_settings (id, value) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET value = excluded.value`,
  ).run(JSON.stringify(next));
  return next;
}
