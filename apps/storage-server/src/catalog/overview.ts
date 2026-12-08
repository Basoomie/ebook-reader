/**
 * The Library's Overview tab on the server (docs/design/library-overview.md). The counting is the
 * web app's own (`apps/web/src/lib/library/overview.ts`), run from the query bundle, so the
 * offline Library counts the same way.
 *
 * Counting reads the whole library (about 1 s on the PC at 63,000 books, more on the NAS), so it
 * runs in the search worker (search-runner.ts `overview`), never on the main thread, and every
 * library choice is counted in that one pass. The answer is kept per user and scope until the
 * book list or your records change; a change of only characters or levels (figures written by the
 * counters) is taken in at most every 10 minutes.
 */
import type Database from 'better-sqlite3';
import { bookListVersion, catalogVersion } from './catalog-version';
import { QUERY_BUNDLE } from './query-parser';
import { globalSetting } from '../sync/global-setting';
import { tagLabelModeOf } from './tag-groups';
import type { TagLabelMode } from './tag-terms';

/** The bundle's types (apps/web/src/lib/library/overview.ts). */
export interface OverviewRow {
  label: string;
  books: number;
  finished: number;
  query: string;
  /** The finished books counted in the row, the most recently finished first. */
  finishedIds: string[];
}

export interface OverviewSeries {
  name: string;
  library: string;
  finished: number;
  total: number;
  query: string;
  bookIds: string[];
  caughtUp: boolean;
}

export interface OverviewData {
  books: number;
  textFormats: { label: string; books: number; query: string }[];
  pictureFormats: { label: string; books: number; query: string }[];
  series: number;
  authors: number;
  counted: number;
  chars: number;
  finished: number;
  reading: number;
  levelKnown: number;
  levels: OverviewRow[];
  yourLevel: number | null;
  yourBand: number | null;
  lengths: OverviewRow[];
  genres: OverviewRow[];
  seriesStarted: number;
  seriesPartway: number;
  seriesCaughtUp: number;
  partway: OverviewSeries[];
  startedSeries: OverviewSeries[];
  bookStates: Record<string, { state: string; day: string }>;
  months: { key: string; added: number; opened: number; query: string; openedIds: string[] }[];
  authorsByBooks: OverviewRow[];
  authorsByFinished: OverviewRow[];
  unreadChars: number;
  unreadCharsAtLevel: number;
  finishedDays: Record<string, string>;
}

interface OverviewBook {
  id: string;
  library: string;
  series: string | null;
  index: number | null;
  chars: number | null;
  level: number | null;
  added: number;
  tags: string[];
  authors: string[];
}

interface OverviewState {
  status: string | null;
  readThroughs: { finished: boolean; finishedOn: string | null; startedOn: string | null }[];
}

interface OverviewBundle {
  libraryOverview(
    books: readonly OverviewBook[],
    states: ReadonlyMap<string, OverviewState>,
    opts: {
      levelBooks: number;
      now: number;
      dayKey: (ms: number) => string;
      tagLabels?: TagLabelMode;
    },
  ): OverviewData;
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(QUERY_BUNDLE) as OverviewBundle;

/** "Your level" from this many recent finished books (synced global setting). */
export const LEVEL_BOOKS_KEY = 'overviewLevelBooks';
export const DEFAULT_LEVEL_BOOKS = 20;

export function levelBooksSetting(db: Database.Database, userId: string): number {
  const raw = globalSetting(db, userId, LEVEL_BOOKS_KEY);
  const n = raw === null || raw.trim() === '' ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : DEFAULT_LEVEL_BOOKS;
}

/** What the search worker counts (search-worker.ts). */
export interface OverviewJob {
  userId: string;
  levelBooks: number;
  now: number;
  timeZone: string;
  /** Only these books (a collection), else the whole library. */
  bookIds: string[] | null;
  /** "Tag names when the view mixes languages" (one tag across languages). */
  tagLabels?: TagLabelMode;
}

export interface OverviewAnswer {
  /** Every library together, then each library with books. */
  all: OverviewData;
  byLibrary: Record<string, OverviewData>;
}

/** YYYY-MM-DD of a moment in a time zone. */
export function zonedDayKey(timeZone: string): (ms: number) => string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  // Months repeat a lot: one formatted day per hour of time is plenty.
  const memo = new Map<number, string>();
  return (ms) => {
    const hour = Math.floor(ms / 3_600_000);
    let key = memo.get(hour);
    if (key === undefined) {
      key = fmt.format(ms);
      if (memo.size > 50_000) memo.clear();
      memo.set(hour, key);
    }
    return key;
  };
}

/** The books the Library shows (queries.ts SQL_BOOK_FROM, copied: see series-figures.ts). */
const BOOK_FROM = `
  FROM books b
  CROSS JOIN book_sources s ON s.book_id = b.id AND s.kind IN ('calibre', 'upload')
  JOIN libraries l ON l.id = b.library_id AND l.enabled = 1
  WHERE s.missing_at IS NULL`;

function readBooks(db: Database.Database, bookIds: string[] | null): OverviewBook[] {
  const only = bookIds ? ' AND b.id IN (SELECT value FROM json_each(?))' : '';
  const params = bookIds ? [JSON.stringify(bookIds)] : [];
  const books = new Map<string, OverviewBook>();
  for (const [id, library, series, index, chars, level, added] of db
    .prepare(
      `SELECT b.id, b.library_id, sr.name, b.series_index, b.char_count, b.natively_level, b.added_at
         ${BOOK_FROM.replace('WHERE', 'LEFT JOIN series sr ON sr.id = b.series_id WHERE')}${only}`,
    )
    .raw()
    .iterate(...params) as IterableIterator<
    [string, string, string | null, number | null, number | null, number | null, number]
  >) {
    books.set(id, { id, library, series, index, chars, level, added, tags: [], authors: [] });
  }
  for (const [bookId, name] of db
    .prepare('SELECT bt.book_id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id')
    .raw()
    .iterate() as IterableIterator<[string, string]>) {
    books.get(bookId)?.tags.push(name);
  }
  for (const [bookId, name] of db
    .prepare(
      'SELECT ba.book_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id ORDER BY ba.position',
    )
    .raw()
    .iterate() as IterableIterator<[string, string]>) {
    books.get(bookId)?.authors.push(name);
  }
  return [...books.values()];
}

function readStates(db: Database.Database, userId: string): Map<string, OverviewState> {
  const states = new Map<string, OverviewState>();
  const get = (id: string) => {
    let s = states.get(id);
    if (!s) {
      s = { status: null, readThroughs: [] };
      states.set(id, s);
    }
    return s;
  };
  for (const [id, status] of db
    .prepare(
      `SELECT id, json_extract(data, '$.status') FROM sync_records
        WHERE user_id = ? AND kind = 'book-status' AND deleted_at IS NULL`,
    )
    .raw()
    .iterate(userId) as IterableIterator<[string, string | null]>) {
    get(id).status = status;
  }
  for (const [bookId, finished, finishedOn, startedOn] of db
    .prepare(
      `SELECT book_id, json_extract(data, '$.finished'), json_extract(data, '$.finishedOn'),
              json_extract(data, '$.startedOn')
         FROM sync_records
        WHERE user_id = ? AND kind = 'read-through' AND deleted_at IS NULL AND book_id IS NOT NULL`,
    )
    .raw()
    .iterate(userId) as IterableIterator<[string, number | null, string | null, string | null]>) {
    get(bookId).readThroughs.push({ finished: finished === 1, finishedOn, startedOn });
  }
  return states;
}

/** Counts every library choice in one read (run in the search worker). */
export function computeOverview(db: Database.Database, job: OverviewJob): OverviewAnswer {
  const books = readBooks(db, job.bookIds);
  const states = readStates(db, job.userId);
  const opts = {
    levelBooks: job.levelBooks,
    now: job.now,
    dayKey: zonedDayKey(job.timeZone),
    tagLabels: job.tagLabels,
  };
  const byLib = new Map<string, OverviewBook[]>();
  for (const b of books) {
    const list = byLib.get(b.library) ?? [];
    list.push(b);
    byLib.set(b.library, list);
  }
  const byLibrary: Record<string, OverviewData> = {};
  for (const [lib, list] of byLib) byLibrary[lib] = bundle.libraryOverview(list, states, opts);
  return { all: bundle.libraryOverview(books, states, opts), byLibrary };
}

/** Runs an OverviewJob off the main thread (SearchRunner.overview). */
export interface OverviewWorker {
  overview(job: OverviewJob): Promise<OverviewAnswer>;
}

// ---- The cache (main thread) ---------------------------------------------------------------------

const FIGURES_STALE_MS = 10 * 60_000;
const CACHE_SIZE = 20;

interface Cached {
  key: string;
  figures: string;
  at: number;
  answer: OverviewAnswer;
}

const caches = new WeakMap<Database.Database, Map<string, Cached>>();

function userRev(db: Database.Database, userId: string): number {
  const row = db
    .prepare('SELECT MAX(rev) AS rev FROM sync_records WHERE user_id = ?')
    .get(userId) as { rev: number | null };
  return row.rev ?? 0;
}

/**
 * The Overview for a user and scope (`scopeKey` names the collection; `bookIds` its books, null
 * for the whole library): kept, else counted by the worker (or here, without one).
 */
export async function overviewFor(
  db: Database.Database,
  userId: string,
  scope: { key: string; bookIds: string[] | null },
  timeZone: string,
  worker: OverviewWorker | null,
  now = Date.now(),
): Promise<{ answer: OverviewAnswer; countedAt: number }> {
  const levelBooks = levelBooksSetting(db, userId);
  const day = zonedDayKey(timeZone)(now);
  const key = [
    userId,
    scope.key,
    bookListVersion(db),
    userRev(db, userId),
    levelBooks,
    timeZone,
    day,
  ].join('|');
  const figures = catalogVersion(db);
  let cache = caches.get(db);
  if (!cache) {
    cache = new Map();
    caches.set(db, cache);
  }
  const cacheKey = `${userId}|${scope.key}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.key === key && (hit.figures === figures || now - hit.at < FIGURES_STALE_MS)) {
    return { answer: hit.answer, countedAt: hit.at };
  }
  const job: OverviewJob = {
    userId,
    levelBooks,
    now,
    timeZone,
    bookIds: scope.bookIds,
    tagLabels: tagLabelModeOf(db, userId),
  };
  const answer = worker ? await worker.overview(job) : computeOverview(db, job);
  cache.delete(cacheKey);
  cache.set(cacheKey, { key, figures, at: now, answer });
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
  return { answer, countedAt: now };
}
