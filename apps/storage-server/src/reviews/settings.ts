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
  /**
   * The same for English books' Goodreads pages (2026-12-08; Off after deploy). Asked through
   * the store ratings, so only while Settings › Store ratings fetches Goodreads too.
   */
  readAheadEnglish: boolean;
  /** How old a book's reviews may be before they are read again (days). */
  refreshDays: number;
  /** Read-ahead requests waiting in the fetch queue at once. */
  aheadQueued: number;
  /** "What readers say": write the AI card for books opened in the reviews panel. */
  readersSay: boolean;
  /** Also for the read-ahead list (by batch, half price). */
  readersSayAhead: boolean;
  /** Spoiler-free 読書メーター + Amazon reviews a card needs. */
  readersSayMinReviews: number;
  /** Or this many from 読書メーター alone. */
  readersSayMinBookmeter: number;
  /** Natively reviews for the learners' line. */
  readersSayMinLearners: number;
  /** A card is written again after this many new reviews… */
  readersSayRewriteNew: number;
  /** …or this many percent more. */
  readersSayRewriteShare: number;
  /** Read-ahead cards waiting at the provider at once. */
  readersSayAheadQueued: number;
  /** The model that writes and checks the cards (one of Settings › AI's models). */
  readersSayModel: string;
}

export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = {
  bookmeterPages: 1,
  readAhead: true,
  readAheadEnglish: false,
  refreshDays: 30,
  aheadQueued: 20,
  readersSay: true,
  readersSayAhead: true,
  readersSayMinReviews: 8,
  readersSayMinBookmeter: 5,
  readersSayMinLearners: 2,
  readersSayRewriteNew: 5,
  readersSayRewriteShare: 25,
  readersSayAheadQueued: 20,
  readersSayModel: 'claude-sonnet-5-5',
};

const BOOLS = ['readAhead', 'readAheadEnglish', 'readersSay', 'readersSayAhead'] as const;
const RANGES: Record<string, [number, number]> = {
  refreshDays: [1, 365],
  aheadQueued: [1, 500],
  readersSayMinReviews: [1, 100],
  readersSayMinBookmeter: [1, 100],
  readersSayMinLearners: [1, 50],
  readersSayRewriteNew: [1, 100],
  readersSayRewriteShare: [1, 1000],
  readersSayAheadQueued: [1, 500],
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
  for (const k of BOOLS) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== 'boolean') throw new ReviewSettingsError(`${k} must be true or false`);
    (out as unknown as Record<string, unknown>)[k] = o[k];
  }
  for (const [k, [lo, hi]] of Object.entries(RANGES)) {
    if (o[k] === undefined) continue;
    const n = Math.round(Number(o[k]));
    if (!Number.isFinite(n) || n < lo || n > hi)
      throw new ReviewSettingsError(`${k} must be ${lo}-${hi}`);
    (out as unknown as Record<string, unknown>)[k] = n;
  }
  if (o.readersSayModel !== undefined) {
    if (typeof o.readersSayModel !== 'string' || !/^[\w.:-]{1,100}$/.test(o.readersSayModel))
      throw new ReviewSettingsError('readersSayModel must be a model id');
    out.readersSayModel = o.readersSayModel;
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
export function saveReviewSettings(
  db: Database.Database,
  patch: unknown,
  knownModel: (m: string) => boolean = () => true,
): ReviewSettings {
  const next = clean(patch, readReviewSettings(db));
  if (!knownModel(next.readersSayModel))
    throw new ReviewSettingsError(
      `${next.readersSayModel} is not one of the models in Settings › AI`,
    );
  db.prepare(
    `INSERT INTO review_settings (id, value) VALUES (1, ?)
     ON CONFLICT(id) DO UPDATE SET value = excluded.value`,
  ).run(JSON.stringify(next));
  return next;
}
