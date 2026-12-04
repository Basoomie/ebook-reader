/**
 * Manga part E: the OCR settings (ttsu.db ocr_settings, one JSON row; thresholds are settings).
 */
import type Database from 'better-sqlite3';

export interface OcrSettings {
  /** The largest result accepted (MB). */
  resultMaxMb: number;
  /** The most pages one book may have. */
  maxPages: number;
  /**
   * An EPUB counting fewer characters than this holds pictures only: its pages are read, and
   * its count becomes the pages' count, shown as an estimate.
   */
  pictureBookMaxChars: number;
  /** The whole-library run only queues books inside this time of day ('' and '': any time). */
  windowFrom: string;
  windowTo: string;
  /**
   * The time a book takes before 3 have been read that way (seconds), for the time left: alone,
   * and beside the other kind (a manga with a book of text pages read beside it, and the other way).
   */
  mangaSecondsEach: number;
  mangaBesideSecondsEach: number;
  otherSecondsEach: number;
  otherBesideSecondsEach: number;
  /**
   * While a manga is read (the graphics card), the whole-library run reads a book of text pages
   * beside it (NDLOCR-Lite, the processor only; PC program 1.5.4). Measured 2026-12-04 on 6 manga
   * and 17 scans: a manga then takes 853 s instead of 545 s and a scan 315 s instead of 217 s,
   * together about a quarter less time than one after the other; every text the same.
   */
  scansBesideManga: boolean;
}

export const DEFAULT_OCR_SETTINGS: OcrSettings = {
  resultMaxMb: 64,
  maxPages: 3000,
  pictureBookMaxChars: 2000,
  windowFrom: '',
  windowTo: '',
  // Measured on this PC with the real program (2026-12-04, PC program 1.5.4): 6 manga of 133-206
  // pages 545 s on average alone and 853 s with scans read beside them (1.5.3: 688 s); a 202-page
  // scan 217 s alone and 315 s beside a manga (16 runs). The keys were renamed each time the
  // figures changed, so a copy saved with older figures is not used.
  mangaSecondsEach: 545,
  mangaBesideSecondsEach: 853,
  otherSecondsEach: 217,
  otherBesideSecondsEach: 315,
  scansBesideManga: true,
};

export class OcrSettingsError extends Error {}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Checks a change and returns the whole settings. */
export function checkSettings(base: OcrSettings, change: unknown): OcrSettings {
  if (!change || typeof change !== 'object')
    throw new OcrSettingsError('Settings must be an object');
  const c = change as Record<string, unknown>;
  const out: OcrSettings = { ...base };
  const num = (k: keyof OcrSettings, min: number, max: number) => {
    if (c[k] === undefined) return;
    const v = c[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
      throw new OcrSettingsError(`${k} must be a number from ${min} to ${max}`);
    }
    (out[k] as number) = v;
  };
  num('resultMaxMb', 1, 1024);
  num('maxPages', 1, 100_000);
  num('pictureBookMaxChars', 1, 1_000_000);
  num('mangaSecondsEach', 1, 86_400);
  num('mangaBesideSecondsEach', 1, 86_400);
  num('otherSecondsEach', 1, 86_400);
  num('otherBesideSecondsEach', 1, 86_400);
  if (c.scansBesideManga !== undefined) {
    if (typeof c.scansBesideManga !== 'boolean')
      throw new OcrSettingsError('scansBesideManga must be true or false');
    out.scansBesideManga = c.scansBesideManga;
  }
  for (const k of ['windowFrom', 'windowTo'] as const) {
    if (c[k] === undefined) continue;
    const v = c[k];
    if (typeof v !== 'string' || (v !== '' && !HHMM.test(v))) {
      throw new OcrSettingsError(`${k} must be a time like 22:00, or empty`);
    }
    out[k] = v;
  }
  if ((out.windowFrom === '') !== (out.windowTo === '')) {
    throw new OcrSettingsError('Give both times of the window, or neither');
  }
  if (out.windowFrom !== '' && out.windowFrom === out.windowTo) {
    throw new OcrSettingsError('The window must not start and end at the same time');
  }
  return out;
}

export class OcrSettingsStore {
  private cached: OcrSettings | null = null;

  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number = Date.now,
  ) {}

  get(): OcrSettings {
    if (this.cached) return this.cached;
    const row = this.db.prepare('SELECT json FROM ocr_settings WHERE id = 1').get() as
      | { json: string }
      | undefined;
    let s = DEFAULT_OCR_SETTINGS;
    if (row) {
      try {
        s = checkSettings(DEFAULT_OCR_SETTINGS, JSON.parse(row.json));
      } catch {
        s = DEFAULT_OCR_SETTINGS;
      }
    }
    this.cached = s;
    return s;
  }

  update(change: unknown): OcrSettings {
    const next = checkSettings(this.get(), change);
    this.db
      .prepare(
        `INSERT INTO ocr_settings (id, json, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(next), this.now());
    this.cached = next;
    return next;
  }
}
