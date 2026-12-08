/**
 * Store ratings (2026-11-25): the saved figures per site and id (ttsu.db `store_ratings`,
 * migration 33) and the pooled columns on `books` (kept by migration 33's triggers; the score's
 * `m`/`c` in `store_rating_params`).
 */
import type Database from 'better-sqlite3';
import { noteFiguresWrite } from '../catalog/catalog-version';
import { BOOK_RATING_SET_43, IS_EN_LANG } from '../db/migrations';
import type { ParsedRating, RatingExtra } from './parse';

export type { RatingExtra };

/** The identifier types ratings are read for (store_ratings.site). */
export type RatingSite =
  | 'amazon_jp'
  | 'bookwalker'
  | 'bookmeter'
  | 'natively'
  | 'goodreads'
  | 'amazon';
export const RATING_SITES: RatingSite[] = [
  'amazon_jp',
  'bookwalker',
  'bookmeter',
  'natively',
  'goodreads',
  'amazon',
];
/** The sites read only for books of an English library (Goodreads, Amazon US; migration 43). */
export const ENGLISH_SITES: RatingSite[] = ['goodreads', 'amazon'];

/**
 * The language group a book's figures belong to: 'en' for a book of an English library (its
 * pooled figure is Goodreads + Amazon US), 'ja' for every other book (migration 33's figures).
 */
export type RatingGroup = 'ja' | 'en';
export const RATING_GROUPS: RatingGroup[] = ['ja', 'en'];

/** The sites the pooled star rating is made of, per language group (migration 43). */
export const POOLED_SITES: Record<RatingGroup, RatingSite[]> = {
  ja: ['amazon_jp', 'bookwalker'],
  en: ['goodreads', 'amazon'],
};

const EN_LIBRARIES = `SELECT id FROM libraries WHERE ${IS_EN_LANG("IFNULL(language, '')")}`;
/**
 * SQL on `books` (its library column `col`): the book is in the group (as migration 43's SET
 * decides it).
 */
export const groupWhere = (g: RatingGroup, col = 'library_id'): string =>
  g === 'en' ? `${col} IN (${EN_LIBRARIES})` : `IFNULL(${col}, '') NOT IN (${EN_LIBRARIES})`;

/** The book's language group. */
export function bookGroup(db: Database.Database, bookId: string): RatingGroup {
  return db.prepare(`SELECT 1 FROM books WHERE id = ? AND ${groupWhere('en')}`).get(bookId)
    ? 'en'
    : 'ja';
}

/** What a saved id must look like (lib/book-links/links.ts idPattern). */
export const SITE_ID_RE: Record<RatingSite, RegExp> = {
  amazon_jp: /^[0-9A-Z]{10}$/,
  bookwalker: /^[0-9a-f-]{36}$/i,
  bookmeter: /^\d+$/,
  natively: /^[0-9a-z]+$/i,
  goodreads: /^\d+$/,
  amazon: /^[0-9A-Z]{10}$/,
};

export interface RatingRow {
  site: RatingSite;
  siteId: string;
  avg: number | null;
  count: number | null;
  reviews: number | null;
  state: 'ok' | 'none' | 'gone' | 'error';
  checkedAt: number;
  fails: number;
  /** Figures shown on the tap only (Goodreads: 1-5 counts, currently reading, want to read). */
  extra: RatingExtra | null;
}

interface DbRow {
  site: RatingSite;
  site_id: string;
  avg: number | null;
  count: number | null;
  reviews: number | null;
  state: RatingRow['state'];
  checked_at: number;
  fails: number;
  extra_json: string | null;
}

const readExtra = (json: string | null): RatingExtra | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as RatingExtra;
  } catch {
    return null;
  }
};

const toRow = (r: DbRow): RatingRow => ({
  site: r.site,
  siteId: r.site_id,
  avg: r.avg,
  count: r.count,
  reviews: r.reviews,
  state: r.state,
  checkedAt: r.checked_at,
  fails: r.fails,
  extra: readExtra(r.extra_json),
});

export function savedRating(
  db: Database.Database,
  site: RatingSite,
  siteId: string,
): RatingRow | null {
  const r = db
    .prepare('SELECT * FROM store_ratings WHERE site = ? AND site_id = ?')
    .get(site, siteId) as DbRow | undefined;
  return r ? toRow(r) : null;
}

/** A region-blocked page's error text and failure count (the due query's daily retries stop at 3). */
export const BLOCKED_ERROR = "sold only in Japan: the store hides it from the VPN's country";
export const BLOCKED_FAILS = 3;

/**
 * Saves an answer. `rating`/`none` replace the figures; `gone` clears them; `unreadable` and
 * errors keep the last good figures and count a failure. `blocked` (the store hides the book from
 * the fetcher's country) is an error that waits at once at the old-book pace: asking again daily
 * can't help. Returns true when a shown figure changed.
 */
export function saveRating(
  db: Database.Database,
  site: RatingSite,
  siteId: string,
  answer: ParsedRating | { kind: 'gone' } | { kind: 'error'; error: string },
  checkedAt: number,
): boolean {
  const before = savedRating(db, site, siteId);
  if (answer.kind === 'blocked') {
    db.prepare(
      `INSERT INTO store_ratings (site, site_id, avg, count, reviews, state, checked_at, error, fails)
       VALUES (?, ?, NULL, NULL, NULL, 'error', ?, ?, ?)
       ON CONFLICT(site, site_id) DO UPDATE SET state = 'error', error = excluded.error,
         checked_at = excluded.checked_at, fails = MAX(fails + 1, excluded.fails)`,
    ).run(site, siteId, checkedAt, BLOCKED_ERROR, BLOCKED_FAILS);
    return false;
  }
  if (answer.kind === 'unreadable' || answer.kind === 'error') {
    const error = answer.kind === 'error' ? answer.error : "the page's rating couldn't be read";
    db.prepare(
      `INSERT INTO store_ratings (site, site_id, avg, count, reviews, state, checked_at, error, fails)
       VALUES (?, ?, NULL, NULL, NULL, 'error', ?, ?, 1)
       ON CONFLICT(site, site_id) DO UPDATE SET state = 'error', error = excluded.error,
         checked_at = excluded.checked_at, fails = fails + 1`,
    ).run(site, siteId, checkedAt, error);
    return false;
  }
  const extra =
    (answer.kind === 'rating' || answer.kind === 'none') && answer.extra
      ? JSON.stringify(answer.extra)
      : null;
  const v =
    answer.kind === 'rating'
      ? { avg: answer.avg, count: answer.count, reviews: answer.reviews, state: 'ok', extra }
      : answer.kind === 'none'
        ? { avg: null, count: 0, reviews: site === 'bookmeter' ? 0 : null, state: 'none', extra }
        : { avg: null, count: null, reviews: null, state: 'gone', extra: null };
  db.prepare(
    `INSERT INTO store_ratings (site, site_id, avg, count, reviews, state, checked_at, error, fails,
       extra_json)
     VALUES (@site, @siteId, @avg, @count, @reviews, @state, @checkedAt, NULL, 0, @extra)
     ON CONFLICT(site, site_id) DO UPDATE SET avg = excluded.avg, count = excluded.count,
       reviews = excluded.reviews, state = excluded.state, checked_at = excluded.checked_at,
       error = NULL, fails = 0, extra_json = excluded.extra_json`,
  ).run({ site, siteId, checkedAt, ...v });
  const changed =
    !before ||
    before.avg !== v.avg ||
    before.count !== v.count ||
    before.reviews !== v.reviews ||
    (before.extra ? JSON.stringify(before.extra) : null) !== v.extra;
  if (changed && site !== 'natively') noteFiguresWrite(db);
  return changed;
}

/** Every saved figure of a book, by site (the ids its links use). */
export function bookRatings(db: Database.Database, bookId: string): Map<RatingSite, RatingRow> {
  const rows = db
    .prepare(
      `SELECT r.* FROM book_identifiers bi
       JOIN store_ratings r ON r.site = bi.type AND r.site_id = bi.value
       WHERE bi.book_id = ?`,
    )
    .all(bookId) as DbRow[];
  return new Map(rows.map((r) => [r.site, toRow(r)]));
}

/**
 * The book's saved id per site (only ids of the form the links use). Goodreads and Amazon US only
 * for a book of an English library: a Japanese book carrying them (Calibre's own metadata download
 * writes both) never reads them (stop 1: 24 and 21 Japanese books).
 */
export function bookSiteIds(db: Database.Database, bookId: string): Map<RatingSite, string> {
  const types =
    bookGroup(db, bookId) === 'en'
      ? `('amazon_jp', 'bookwalker', 'bookmeter', 'natively', 'goodreads', 'amazon')`
      : `('amazon_jp', 'bookwalker', 'bookmeter', 'natively')`;
  const rows = db
    .prepare(`SELECT type, value FROM book_identifiers WHERE book_id = ? AND type IN ${types}`)
    .all(bookId) as { type: RatingSite; value: string }[];
  const out = new Map<RatingSite, string>();
  for (const r of rows) {
    const id = r.value.trim();
    if (SITE_ID_RE[r.type].test(id)) out.set(r.type, id);
  }
  return out;
}

export interface ScoreParams {
  /** The middle the score pulls toward (the median pooled average). */
  m: number;
  /** How many imagined ratings at `m` every book starts with. */
  c: number;
}

/**
 * The score's parameters of a language group: the Japanese ones in store_rating_params (as since
 * migration 33), the English ones in store_rating_groups (migration 43).
 */
export function readScoreParams(db: Database.Database, g: RatingGroup = 'ja'): ScoreParams {
  const r = (
    g === 'ja'
      ? db.prepare('SELECT m, c FROM store_rating_params WHERE id = 1').get()
      : db.prepare("SELECT m, c FROM store_rating_groups WHERE grp = 'en'").get()
  ) as { m: number | null; c: number | null } | undefined;
  return r && r.m != null && r.c != null ? { m: r.m, c: r.c } : { m: 4.1, c: 20 };
}

const writeScoreParams = (db: Database.Database, g: RatingGroup, p: ScoreParams): void => {
  if (g === 'ja') {
    db.prepare('UPDATE store_rating_params SET m = ?, c = ? WHERE id = 1').run(p.m, p.c);
  } else {
    db.prepare("UPDATE store_rating_groups SET m = ?, c = ? WHERE grp = 'en'").run(p.m, p.c);
  }
};

/** The median pooled average (x10 / 10) of a group's rated books, or null with none. */
export function medianPooledAverage(db: Database.Database, g: RatingGroup = 'ja'): number | null {
  const where = `rating_x10 IS NOT NULL AND ${groupWhere(g)}`;
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM books WHERE ${where}`).get() as { n: number }).n;
  if (n === 0) return null;
  const r = db
    .prepare(
      `SELECT rating_x10 AS v FROM books WHERE ${where} ORDER BY rating_x10 LIMIT 1 OFFSET ?`,
    )
    .get(Math.floor(n / 2)) as { v: number };
  return r.v / 10;
}

/** Book rowids per slice of the async median and score update (a few ms each on the PC). */
const BOOK_ROWS_PER_SLICE = 2000;

const nextTurn = () => new Promise<void>((r) => setImmediate(r));

const maxBookRow = (db: Database.Database): number =>
  (db.prepare('SELECT MAX(rowid) AS m FROM books').get() as { m: number | null }).m ?? 0;

/** One column of a group's books, read in slices of book rowids (a turn between them). */
async function groupColumnAsync(
  db: Database.Database,
  g: RatingGroup,
  column: 'rating_x10' | 'rating_score',
): Promise<number[]> {
  const slice = db
    .prepare(
      `SELECT ${column} FROM books WHERE rowid > ? AND rowid <= ? AND ${column} IS NOT NULL
       AND ${groupWhere(g)}`,
    )
    .pluck();
  const values: number[] = [];
  const max = maxBookRow(db);
  for (let from = 0; from < max; from += BOOK_ROWS_PER_SLICE * 5) {
    for (const v of slice.all(from, from + BOOK_ROWS_PER_SLICE * 5) as number[]) values.push(v);
    await nextTurn();
  }
  return values;
}

/**
 * medianPooledAverage read in slices of book rowids, a turn of the event loop between them: the
 * same median (2026-11-26: the two whole-table reads took 0.2 s on the PC, over 0.5 s on the NAS,
 * after every first fill).
 */
export async function medianPooledAverageAsync(
  db: Database.Database,
  g: RatingGroup = 'ja',
): Promise<number | null> {
  const values = await groupColumnAsync(db, g, 'rating_x10');
  if (values.length === 0) return null;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.floor(sorted.length / 2)] / 10;
}

/** Where a group's scores sit: the mean score and the mean absolute deviation from it. */
export interface ScoreSpread {
  mu: number;
  mad: number;
}

export function readSpread(db: Database.Database, g: RatingGroup): ScoreSpread | null {
  const r = db.prepare('SELECT mu, mad FROM store_rating_groups WHERE grp = ?').get(g) as
    | { mu: number | null; mad: number | null }
    | undefined;
  return r && r.mu != null && r.mad != null ? { mu: r.mu, mad: r.mad } : null;
}

const spreadOf = (scores: number[]): ScoreSpread | null => {
  if (scores.length === 0) return null;
  let sum = 0;
  for (const v of scores) sum += v;
  const mu = sum / scores.length;
  let dev = 0;
  for (const v of scores) dev += Math.abs(v - mu);
  return { mu, mad: dev / scores.length };
};

/**
 * How far the spread may move before the ranks are worked out again. Every book's rank uses the
 * stored spread (the triggers read it too), so the order within a group stays exactly the score's;
 * the spread only places the groups against each other, where a 2 % move changes nothing a reader
 * sees, and moving it on every refresh would rewrite every book's rank daily.
 */
export const SPREAD_TOLERANCE = 0.02;

export function spreadMoved(stored: ScoreSpread | null, next: ScoreSpread | null): boolean {
  if (!next || next.mad <= 0) return false;
  if (!stored || stored.mad <= 0) return true;
  return (
    Math.abs(next.mu - stored.mu) > SPREAD_TOLERANCE * stored.mad ||
    Math.abs(next.mad - stored.mad) > SPREAD_TOLERANCE * stored.mad
  );
}

const writeSpread = (db: Database.Database, g: RatingGroup, s: ScoreSpread): void => {
  db.prepare('UPDATE store_rating_groups SET mu = ?, mad = ? WHERE grp = ?').run(s.mu, s.mad, g);
};

/** Recomputes a group's rated books in slices of book rowids (each its own short write). */
async function recomputeGroupAsync(db: Database.Database, g: RatingGroup): Promise<void> {
  const max = maxBookRow(db);
  for (let from = 0; from < max; from += BOOK_ROWS_PER_SLICE) {
    recomputeBooks(
      db,
      `rowid > ? AND rowid <= ? AND (rating_count IS NOT NULL OR readers IS NOT NULL)
       AND ${groupWhere(g)}`,
      [from, from + BOOK_ROWS_PER_SLICE],
    );
    await nextTurn();
  }
}

/** Books with both Goodreads and Amazon US needed before their own shift replaces the default. */
export const SHIFT_MIN_BOOKS = 20;
/** The shift is saved again (and the English books worked out again) when it moves more than this. */
export const SHIFT_TOLERANCE = 0.01;

/** The English group's stored shift (null: not worked out yet, the default stands in). */
export function readAmazonShift(db: Database.Database): number | null {
  const r = db.prepare("SELECT shift FROM store_rating_groups WHERE grp = 'en'").get() as
    | { shift: number | null }
    | undefined;
  return r?.shift ?? null;
}

/**
 * How many stars Amazon US rates above Goodreads: the median of (Amazon US − Goodreads) over the
 * English books rated on both, or null below SHIFT_MIN_BOOKS. Read from the Goodreads ratings
 * (a few hundred rows) through the identifiers' (type, value) index.
 */
export function measureAmazonShift(
  db: Database.Database,
  minBooks = SHIFT_MIN_BOOKS,
): number | null {
  const diffs = db
    .prepare(
      `SELECT MIN(a.avg) - MIN(gr.avg) AS d
       FROM store_ratings gr
       JOIN book_identifiers bg ON bg.type = 'goodreads' AND bg.value = gr.site_id
       JOIN books b ON b.id = bg.book_id AND ${groupWhere('en', 'b.library_id')}
       JOIN book_identifiers ba ON ba.book_id = b.id AND ba.type = 'amazon'
       JOIN store_ratings a ON a.site = 'amazon' AND a.site_id = ba.value
       WHERE gr.site = 'goodreads' AND gr.avg IS NOT NULL AND gr.count > 0
         AND a.avg IS NOT NULL AND a.count > 0
       GROUP BY b.id`,
    )
    .pluck()
    .all() as number[];
  if (diffs.length < minBooks) return null;
  const sorted = Float64Array.from(diffs).sort();
  const mid = sorted.length >> 1;
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(median * 1000) / 1000;
}

/**
 * Each language group's score parameters (m the median of its own books' pooled averages, c the
 * setting) and spread, worked out again in slices; a group whose parameters or spread changed has
 * its books' figures worked out again (each slice its own short write; the sort is mixed for the
 * second it takes). The Japanese median counts only Japanese books, so English books never move a
 * Japanese score.
 */
export async function updateScoreParamsAsync(db: Database.Database, c: number): Promise<boolean> {
  let any = false;
  for (const g of RATING_GROUPS) {
    let shifted = false;
    if (g === 'en') {
      // First: the shift changes the English averages, so the median and spread follow it.
      const shift = measureAmazonShift(db);
      const stored = readAmazonShift(db);
      if (shift !== null && (stored === null || Math.abs(shift - stored) > SHIFT_TOLERANCE)) {
        db.prepare("UPDATE store_rating_groups SET shift = ? WHERE grp = 'en'").run(shift);
        await recomputeGroupAsync(db, g);
        shifted = true;
      }
    }
    const m = await medianPooledAverageAsync(db, g);
    const now = readScoreParams(db, g);
    const next = { m: m ?? now.m, c };
    let changed = shifted;
    if (next.m !== now.m || next.c !== now.c) {
      writeScoreParams(db, g, next);
      await recomputeGroupAsync(db, g);
      changed = true;
    }
    const spread = spreadOf(await groupColumnAsync(db, g, 'rating_score'));
    if (spreadMoved(readSpread(db, g), spread)) {
      writeSpread(db, g, spread as ScoreSpread);
      await recomputeGroupAsync(db, g);
      changed = true;
    }
    any ||= changed;
  }
  if (any) noteFiguresWrite(db);
  return any;
}

/**
 * Sets the Japanese score's parameters and works every Japanese book's score out again (one
 * statement) when they changed, then the Japanese spread. `m` null = the median of the saved
 * Japanese ratings.
 */
export function updateScoreParams(
  db: Database.Database,
  c: number,
  m: number | null = medianPooledAverage(db),
): boolean {
  const now = readScoreParams(db);
  const next = { m: m ?? now.m, c };
  if (next.m === now.m && next.c === now.c) return false;
  db.transaction(() => {
    writeScoreParams(db, 'ja', next);
    recomputeBooks(db, `rating_count IS NOT NULL AND ${groupWhere('ja')}`);
    const scores = db
      .prepare(
        `SELECT rating_score FROM books WHERE rating_score IS NOT NULL AND ${groupWhere('ja')}`,
      )
      .pluck()
      .all() as number[];
    const spread = spreadOf(scores);
    if (spreadMoved(readSpread(db, 'ja'), spread)) {
      writeSpread(db, 'ja', spread as ScoreSpread);
      recomputeBooks(db, `rating_count IS NOT NULL AND ${groupWhere('ja')}`);
    }
  })();
  noteFiguresWrite(db);
  return true;
}

/** Recomputes the rating columns of the books matching `where` (SQL on `books`). */
export function recomputeBooks(
  db: Database.Database,
  where: string,
  params: unknown[] = [],
): number {
  return db.prepare(`UPDATE books SET ${BOOK_RATING_SET_43} WHERE ${where}`).run(...params).changes;
}
