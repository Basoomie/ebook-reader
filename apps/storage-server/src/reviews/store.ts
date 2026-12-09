/**
 * Book reviews: reading and writing reviews.db's sets (pure SQL, no network).
 */
import type Database from 'better-sqlite3';
import type { ParsedReview, SpoilerKind, TextPart } from './parse';

export type ReviewSite = 'bookmeter' | 'amazon_jp' | 'natively' | 'goodreads' | 'amazon';
export const REVIEW_SITES: readonly ReviewSite[] = [
  'bookmeter',
  'amazon_jp',
  'natively',
  'goodreads',
  'amazon',
];
/** English books' sources (a book of an English library; never a Japanese book's). */
export const ENGLISH_REVIEW_SITES: readonly ReviewSite[] = ['goodreads', 'amazon'];

/** 読書メーター reviews kept per id: the best 30 by ナイス (10 shown, "Show more" twice). */
export const BOOKMETER_KEEP = 30;

export interface StoredReview {
  id: string;
  author: string | null;
  date: string | null;
  stars: number | null;
  nice: number | null;
  favorites: number | null;
  spoiler: SpoilerKind;
  title: string | null;
  text: string;
  parts: TextPart[] | null;
  verified: boolean;
}

export interface StoredSet {
  site: ReviewSite;
  siteId: string;
  state: 'ok' | 'none' | 'gone' | 'error';
  total: number | null;
  readCount: number;
  pagesRead: number;
  pagesWanted: number;
  setting: number | null;
  summary: string | null;
  aspects: string[];
  checkedAt: number;
  fails: number;
  error: string | null;
}

interface SetRow {
  site: ReviewSite;
  site_id: string;
  state: StoredSet['state'];
  total: number | null;
  read_count: number;
  pages_read: number;
  pages_wanted: number;
  setting: number | null;
  summary: string | null;
  aspects_json: string | null;
  checked_at: number;
  fails: number;
  error: string | null;
}

interface ReviewRow {
  review_id: string;
  author: string | null;
  date: string | null;
  stars: number | null;
  nice: number | null;
  favorites: number | null;
  spoiler: SpoilerKind;
  title: string | null;
  text: string;
  parts_json: string | null;
  verified: number;
}

function toSet(r: SetRow): StoredSet {
  let aspects: string[] = [];
  try {
    aspects = r.aspects_json ? (JSON.parse(r.aspects_json) as string[]) : [];
  } catch {
    aspects = [];
  }
  return {
    site: r.site,
    siteId: r.site_id,
    state: r.state,
    total: r.total,
    readCount: r.read_count,
    pagesRead: r.pages_read,
    pagesWanted: r.pages_wanted,
    setting: r.setting,
    summary: r.summary,
    aspects,
    checkedAt: r.checked_at,
    fails: r.fails,
    error: r.error,
  };
}

function toReview(r: ReviewRow): StoredReview {
  let parts: TextPart[] | null = null;
  try {
    parts = r.parts_json ? (JSON.parse(r.parts_json) as TextPart[]) : null;
  } catch {
    parts = null;
  }
  return {
    id: r.review_id,
    author: r.author,
    date: r.date,
    stars: r.stars,
    nice: r.nice,
    favorites: r.favorites,
    spoiler: r.spoiler,
    title: r.title,
    text: r.text,
    parts,
    verified: r.verified === 1,
  };
}

export function readSet(db: Database.Database, site: ReviewSite, siteId: string): StoredSet | null {
  const r = db
    .prepare('SELECT * FROM review_sets WHERE site = ? AND site_id = ?')
    .get(site, siteId) as SetRow | undefined;
  return r ? toSet(r) : null;
}

export function readReviews(
  db: Database.Database,
  site: ReviewSite,
  siteId: string,
): StoredReview[] {
  return (
    db
      .prepare(
        `SELECT review_id, author, date, stars, nice, favorites, spoiler, title, text, parts_json,
                verified
           FROM reviews WHERE site = ? AND site_id = ? ORDER BY rank`,
      )
      .all(site, siteId) as ReviewRow[]
  ).map(toReview);
}

export interface SetFields {
  state: StoredSet['state'];
  total?: number | null;
  readCount?: number;
  pagesRead?: number;
  pagesWanted?: number;
  setting?: number | null;
  summary?: string | null;
  aspects?: string[] | null;
  error?: string | null;
}

/** Writes a set's row; `reviews` (when given) replace the kept reviews, in that order. */
export function writeSet(
  db: Database.Database,
  site: ReviewSite,
  siteId: string,
  f: SetFields,
  at: number,
  reviews?: ParsedReview[] | StoredReview[],
): void {
  db.transaction(() => {
    const before = readSet(db, site, siteId);
    const failed = f.state === 'error';
    db.prepare(
      `INSERT INTO review_sets (site, site_id, state, total, read_count, pages_read, pages_wanted,
                                setting, summary, aspects_json, checked_at, fails, error)
       VALUES (@site, @siteId, @state, @total, @readCount, @pagesRead, @pagesWanted, @setting,
               @summary, @aspects, @at, @fails, @error)
       ON CONFLICT(site, site_id) DO UPDATE SET
         state = excluded.state, total = excluded.total, read_count = excluded.read_count,
         pages_read = excluded.pages_read, pages_wanted = excluded.pages_wanted,
         setting = excluded.setting, summary = excluded.summary,
         aspects_json = excluded.aspects_json, checked_at = excluded.checked_at,
         fails = excluded.fails, error = excluded.error`,
    ).run({
      site,
      siteId,
      // A failed read keeps what was there (its reviews and figures), marked with the error.
      state: failed && before && before.state !== 'error' ? before.state : f.state,
      total: f.total !== undefined ? f.total : (before?.total ?? null),
      readCount: f.readCount ?? (failed ? (before?.readCount ?? 0) : 0),
      pagesRead: f.pagesRead ?? (failed ? (before?.pagesRead ?? 0) : 0),
      pagesWanted: f.pagesWanted ?? (failed ? (before?.pagesWanted ?? 0) : 0),
      setting: f.setting !== undefined ? f.setting : (before?.setting ?? null),
      summary: f.summary !== undefined ? f.summary : failed ? (before?.summary ?? null) : null,
      aspects:
        f.aspects !== undefined
          ? f.aspects && f.aspects.length
            ? JSON.stringify(f.aspects)
            : null
          : failed && before?.aspects.length
            ? JSON.stringify(before.aspects)
            : null,
      at,
      fails: failed ? (before?.fails ?? 0) + 1 : 0,
      error: failed ? (f.error ?? 'failed') : null,
    });
    if (reviews) {
      db.prepare('DELETE FROM reviews WHERE site = ? AND site_id = ?').run(site, siteId);
      const ins = db.prepare(
        `INSERT OR IGNORE INTO reviews (site, site_id, review_id, rank, author, date, stars, nice,
                                        favorites, spoiler, title, text, parts_json, verified)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      reviews.forEach((r, i) =>
        ins.run(
          site,
          siteId,
          r.id,
          i,
          r.author,
          r.date,
          r.stars,
          r.nice,
          r.favorites,
          r.spoiler,
          r.title,
          r.text,
          r.parts ? JSON.stringify(r.parts) : null,
          r.verified ? 1 : 0,
        ),
      );
    }
  })();
}

/**
 * 読書メーター's best: the kept ones and a new page together (one per review id), most ナイス
 * first; equal ナイス keep the order read (newest first), the kept ones before the new page's.
 */
export function bestByNice(
  kept: (ParsedReview | StoredReview)[],
  page: ParsedReview[],
  keep = BOOKMETER_KEEP,
): (ParsedReview | StoredReview)[] {
  const seen = new Set<string>();
  const all: (ParsedReview | StoredReview)[] = [];
  for (const r of [...kept, ...page]) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    all.push(r);
  }
  return all
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (b.r.nice ?? 0) - (a.r.nice ?? 0) || a.i - b.i)
    .slice(0, keep)
    .map((x) => x.r);
}

/** Pages a round reads: the setting's (0 = all), never more than the list has. */
export function pagesWanted(total: number, setting: number, pageSize = 40): number {
  const pages = Math.max(1, Math.ceil(Math.max(0, total) / pageSize));
  return setting > 0 ? Math.min(setting, pages) : pages;
}
