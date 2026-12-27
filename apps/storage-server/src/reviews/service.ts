/**
 * Book reviews on the book page (2026-12-02, docs/design/book-reviews.md): the best reviews from
 * 読書メーター, Amazon and Natively, kept in reviews.db.
 *
 * - **Amazon**: from the `/dp/<ASIN>` page the store ratings read (StoreRatings calls
 *   `amazonPage` with each page it reads: no request of its own). A book opened with no Amazon
 *   reviews kept reads stage 4's cached page first (no request), else asks the store ratings for
 *   the page ahead of the cleanup (`askNow`, one request feeding both).
 * - **Natively**: from the page the Natively level reads (`nativelyPage`); a book opened with no
 *   Natively reviews kept has its page read at once (`readNow`).
 * - **読書メーター**: its own requests through the cleanup's fetch queue (site `bookmeter`),
 *   `reviews.json` 40 at a time, newest first. A round reads up to the setting's pages (a book
 *   with fewer reviews reads them all) one page at a time and keeps the best 30 by ナイス. A
 *   book opened with nothing kept asks page 0 ahead of the cleanup (priority 100, as the store
 *   covers): the reviews show in seconds; every later page, a refresh of old reviews and the
 *   read-ahead wait behind the cleanup (-5), so the cleanup's 読書メーター work is never held.
 * - **Read ahead** (setting, on): books Reading, next in your series or in a collection, listed
 *   daily, have their 読書メーター reviews read before they are opened.
 * - **Goodreads** (English books, 2026-12-08): the English reviews on the `/book/show/` page the
 *   store ratings read (`goodreadsPage`, no request of its own). A book opened with nothing kept
 *   reads the English cleanup's cached page first (the one its rating was read from:
 *   `savedGoodreadsPages`), else asks the store ratings for the page (only while they fetch
 *   Goodreads: Settings › Store ratings; `goodreadsOff` says when they don't). Its read-ahead
 *   (`readAheadEnglish`, Off after deploy) does the same, behind the cleanup.
 * - **Amazon US** (English books): only "Customers say" from the `/dp/` page the rating reads.
 *
 * Goodreads and Amazon US belong to a book of an English library only (`bookIds`); a Japanese
 * book's sources, cards and reads are as before.
 *
 * Never blocks the book page: everything answers from what is kept; reads happen later.
 */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompress } from 'node:zlib';
import type Database from 'better-sqlite3';
import type { FetchQueue } from '../cleanup/stage4/queue';
import { nextInSeriesIds } from '../catalog/next-in-series';
import type { NativelyLevels } from '../natively/levels';
import {
  englishCacheFiles,
  ROUTINE_PRIORITY,
  stage4CacheFile,
  type StoreRatings,
} from '../ratings/service';
import { bookGroup } from '../ratings/store';
import { setReviewsProgress } from '../progress/sources/reviews';
import type { ReadersSay, ReadersSayProgress } from './readers-say';
import {
  bookmeterReviewsUrl,
  parseAmazonReviews,
  parseAmazonUsSummary,
  parseBookmeterReviews,
  parseGoodreadsReviews,
  parseNativelyWrittenReviews,
  type ParsedSet,
} from './parse';
import { readReviewSettings, saveReviewSettings, type ReviewSettings } from './settings';
import {
  bestByNice,
  pagesWanted,
  readReviews,
  readSet,
  writeSet,
  ENGLISH_REVIEW_SITES,
  REVIEW_SITES,
  type ReviewSite,
  type StoredReview,
  type StoredSet,
} from './store';

const unbrotli = promisify(brotliDecompress);

/** A book opened with nothing kept: page 0 ahead of the cleanup (as the store covers). */
export const OPEN_PRIORITY = 100;
/** Old reviews shown while read again, later pages, the read-ahead: behind the cleanup. */
export const BACKGROUND_PRIORITY = -5;

const DAY = 86_400_000;
const ID_CHUNK = 500;

/** Sources read from a store page the store ratings read (or its cached copy). */
type PageSite = 'amazon_jp' | 'goodreads' | 'amazon';
const PAGE_SITES: readonly ReviewSite[] = ['amazon_jp', 'goodreads', 'amazon'];

export interface ReviewSetView extends StoredSet {
  /** A read is waiting in the fetch queue (or the Natively reader). */
  reading: boolean;
  reviews: StoredReview[];
}

export interface BookReviewsAnswer {
  sources: Partial<Record<ReviewSite, ReviewSetView>>;
  /** The book's ids per site (a source without reviews yet still says it has an id). */
  ids: Partial<Record<ReviewSite, string>>;
  refreshing: boolean;
  /** An English book with a Goodreads id: why Goodreads can't be asked now (null: it can). */
  goodreadsOff: GoodreadsOff;
}

/** Goodreads isn't asked: its switch in Store ratings is off, or there is no fetch queue. */
export type GoodreadsOff = 'switch' | 'queue' | null;

export interface ReviewsProgress {
  aheadOn: boolean;
  /** Books on the read-ahead list (with a 読書メーター id), and of them read and fresh. */
  listed: number;
  fresh: number;
  /** English books' Goodreads read-ahead: on, ids listed, of them read and fresh. */
  aheadEnglishOn: boolean;
  listedEnglish: number;
  freshEnglish: number;
  /** Why the English read-ahead can't ask Goodreads (null: it can). */
  goodreadsOff: GoodreadsOff;
  /** 読書メーター pages waiting in the fetch queue. */
  waiting: number;
  listedAt: number | null;
  sets: Record<string, number>;
  lastError: string | null;
  /** "What readers say" (null: no AI layer on this server). */
  readersSay: ReadersSayProgress | null;
}

interface Options {
  /** reviews.db */
  db: Database.Database;
  /** ttsu.db (identifiers, statuses, collections; read only). */
  mainDb: Database.Database;
  queue: () => FetchQueue | null;
  /** The cleanup's cache folder (stage 4's cached Amazon pages), or null. */
  cacheDir: string | null;
  natively?: NativelyLevels | null;
  ratings?: StoreRatings | null;
  now?: () => number;
  log?: (line: string) => void;
}

export class BookReviews {
  readonly db: Database.Database;
  readonly mainDb: Database.Database;
  private readonly queue: () => FetchQueue | null;
  private readonly cacheDir: string | null;
  private readonly natively: NativelyLevels | null;
  private readonly ratings: StoreRatings | null;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  private timer: NodeJS.Timeout | null = null;
  private collecting = false;
  /** Cached store pages being read ("<site>:<id>"). */
  private cacheReads = new Set<string>();
  private aheadList: string[] = [];
  /** The read-ahead's English books' Goodreads ids. */
  private aheadGoodreads: string[] = [];
  /** The read-ahead's books (the "What readers say" read-ahead uses them). */
  private aheadBookIds: string[] = [];
  /** "What readers say" (set by readers-say-start.ts when the AI layer is on). */
  readersSay: ReadersSay | null = null;
  /** Whether a model is one of Settings › AI's (set with readersSay). */
  knownModel: (m: string) => boolean = () => true;
  /** Settings › AI's models, for the model picker (set with readersSay). */
  knownModels: () => string[] = () => [];
  private aheadAt: number | null = null;
  private lastAheadRound = 0;
  private lastError: string | null = null;
  private stopped = false;

  constructor(o: Options) {
    this.db = o.db;
    this.mainDb = o.mainDb;
    this.queue = o.queue;
    this.cacheDir = o.cacheDir;
    this.natively = o.natively ?? null;
    this.ratings = o.ratings ?? null;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? ((l) => console.log(l));
  }

  settings(): ReviewSettings {
    return readReviewSettings(this.db);
  }

  saveSettings(patch: unknown): ReviewSettings {
    const before = this.settings();
    const after = saveReviewSettings(this.db, patch, this.knownModel);
    if (
      (after.readAhead && !before.readAhead) ||
      (after.readAheadEnglish && !before.readAheadEnglish) ||
      (after.readersSay && after.readersSayAhead && !(before.readersSay && before.readersSayAhead))
    ) {
      this.aheadAt = null;
      void this.aheadRound();
    }
    return after;
  }

  start(): void {
    this.stopped = false;
    setReviewsProgress(() => this.progress());
    this.timer = setInterval(() => {
      this.collect();
      if (this.now() - this.lastAheadRound >= 10 * 60_000) void this.aheadRound();
    }, 30_000);
    this.timer.unref?.();
    setTimeout(() => void this.aheadRound(), 60_000).unref?.();
  }

  stop(): void {
    this.stopped = true;
    setReviewsProgress(null);
    this.readersSay?.stop();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The cleanup's fetch queue has new answers. */
  answerArrived(): void {
    this.collect();
  }

  // ------------------------------------------------------------ the book page

  /** The book's review ids per site (Goodreads and Amazon US: a book of an English library). */
  bookIds(bookId: string): Partial<Record<ReviewSite, string>> {
    const rows = this.mainDb
      .prepare(
        `SELECT type, value FROM book_identifiers
          WHERE book_id = ? AND type IN ('bookmeter', 'amazon_jp', 'natively', 'goodreads', 'amazon')`,
      )
      .all(bookId) as { type: ReviewSite; value: string }[];
    const english = rows.some((r) => ENGLISH_REVIEW_SITES.includes(r.type))
      ? bookGroup(this.mainDb, bookId) === 'en'
      : false;
    const ids: Partial<Record<ReviewSite, string>> = {};
    for (const r of rows) {
      if (ENGLISH_REVIEW_SITES.includes(r.type) && !english) continue;
      const v = r.value.trim();
      if (v) ids[r.type] = v;
    }
    return ids;
  }

  private isOld(set: StoredSet | null, s: ReviewSettings): boolean {
    if (!set) return true;
    // A failed read is tried again after a day (three times), then at the setting's pace.
    if (set.state === 'error' && set.fails < 3) return this.now() - set.checkedAt >= DAY;
    if (this.readsMore(set, s)) return true;
    return this.now() - set.checkedAt >= s.refreshDays * DAY;
  }

  /**
   * 読書メーター reviews read with a smaller setting than today's, from a list that has more
   * than was read (user, 2026-12-02): due now, so a raised setting reaches the books already
   * read (the read-ahead behind the cleanup, or the book page when opened). A round still
   * reading, or one that read the whole list, isn't.
   */
  private readsMore(set: StoredSet, s: ReviewSettings): boolean {
    if (set.site !== 'bookmeter' || set.state !== 'ok' || set.total === null) return false;
    if (set.pagesRead < set.pagesWanted || set.readCount >= set.total) return false;
    return pagesWanted(set.total, s.bookmeterPages) > set.pagesWanted;
  }

  /** The book's kept reviews; with `fresh`, missing or old ones are read (answered later). */
  forBook(bookId: string, fresh: boolean): BookReviewsAnswer | null {
    const exists = this.mainDb.prepare('SELECT 1 FROM books WHERE id = ?').get(bookId);
    if (!exists) return null;
    const s = this.settings();
    const ids = this.bookIds(bookId);
    const sources: Partial<Record<ReviewSite, ReviewSetView>> = {};
    let refreshing = false;
    for (const site of REVIEW_SITES) {
      const id = ids[site];
      if (!id) continue;
      const set = readSet(this.db, site, id);
      let reading = this.isReading(site, id);
      if (fresh && !reading && this.isOld(set, s)) reading = this.readSite(site, id, set, s);
      if (reading) refreshing = true;
      if (set) sources[site] = { ...set, reading, reviews: readReviews(this.db, site, id) };
    }
    return { sources, ids, refreshing, goodreadsOff: ids.goodreads ? this.goodreadsOff() : null };
  }

  private goodreadsOff(): GoodreadsOff {
    return this.ratings ? this.ratings.goodreadsOff() : 'queue';
  }

  /** "Read again": every source of the book now, with today's setting. */
  readAgain(bookId: string): BookReviewsAnswer | null {
    const s = this.settings();
    const ids = this.bookIds(bookId);
    for (const site of REVIEW_SITES) {
      const id = ids[site];
      // A 読書メーター read waiting behind the cleanup is raised ahead of it (askBookmeter).
      if (id && (site === 'bookmeter' || !this.isReading(site, id)))
        this.readSite(site, id, null, s, true);
    }
    return this.forBook(bookId, false);
  }

  /** A read of one site's reviews is under way. */
  isReading(site: ReviewSite, id: string): boolean {
    if (site === 'bookmeter')
      return !!this.db.prepare('SELECT 1 FROM bookmeter_requests WHERE site_id = ?').get(id);
    if (PAGE_SITES.includes(site)) {
      if (this.cacheReads.has(`${site}:${id}`)) return true;
      try {
        return !!this.mainDb
          .prepare(
            'SELECT 1 FROM store_rating_requests WHERE site = ? AND site_id = ? AND urgent = 1',
          )
          .get(site, id);
      } catch {
        return false;
      }
    }
    return this.natively?.isWaiting(id) ?? false;
  }

  /** Starts a read of one site's reviews; true when one is under way. */
  private readSite(
    site: ReviewSite,
    id: string,
    set: StoredSet | null,
    s: ReviewSettings,
    now = false,
  ): boolean {
    // Nothing kept yet (or asked by hand): ahead of the cleanup; old ones: behind it.
    const urgent = now || !set;
    if (site === 'bookmeter') {
      const q = this.queue();
      if (!q) return false;
      this.askBookmeter(q, id, 0, urgent ? OPEN_PRIORITY : BACKGROUND_PRIORITY, s);
      return true;
    }
    if (site === 'natively') {
      if (!this.natively) return false;
      this.natively.readNow(id);
      return true;
    }
    const page = site as PageSite;
    // Amazon (Japan): stage 4's cached page first when nothing is kept, else the store ratings'
    // read. Goodreads and Amazon US: the English cleanup's cached pages the same way.
    if (!set && !now && this.cacheDir) {
      const files = this.cachedFiles(page, id).filter((f) => fs.existsSync(f));
      // Goodreads: also a page asked by another ISBN (found by its book, off this thread's path).
      if (files.length || (page === 'goodreads' && this.ratings)) {
        this.cacheReads.add(`${page}:${id}`);
        void this.readCached(page, id, files);
        return true;
      }
    }
    // An English book's page is asked at the store ratings' own open priority (-2), behind the
    // English cleanup's requests; Amazon (Japan) as before.
    return (
      this.ratings?.askNow(page, id, urgent && page === 'amazon_jp' ? OPEN_PRIORITY : undefined) ??
      false
    );
  }

  /** The cleanup's cached pages that may hold a site id's reviews (absolute paths). */
  private cachedFiles(site: PageSite, id: string): string[] {
    if (!this.cacheDir) return [];
    const root = path.join(this.cacheDir, 'cleanup');
    if (site === 'amazon_jp') return [path.join(root, stage4CacheFile('amazon_jp', id))];
    // CROSS JOIN: from the id's books to their ISBNs. Left to choose, SQLite walks every ISBN in
    // the library (520 ms a book on the live data, 2026-12-26; this way 0.4 ms).
    const isbns =
      site === 'goodreads'
        ? (this.mainDb
            .prepare(
              `SELECT DISTINCT i.value FROM book_identifiers g
                 CROSS JOIN book_identifiers i ON i.book_id = g.book_id AND i.type = 'isbn'
                WHERE g.type = 'goodreads' AND g.value = ?`,
            )
            .pluck()
            .all(id) as string[])
        : [];
    return englishCacheFiles(site, id, isbns).map((f) => path.join(root, f));
  }

  /** A site's reviews from one of its page's cached copies. */
  private parsePageOf(site: PageSite, id: string, html: string): ParsedSet {
    if (site === 'amazon_jp') return parseAmazonReviews(id, html);
    if (site === 'amazon') return parseAmazonUsSummary(id, html);
    return parseGoodreadsReviews(html, id).set;
  }

  /** Saves a site's reviews from the first of its cached pages that reads; false: none does. */
  private async readSaved(site: PageSite, id: string, files: string[]): Promise<boolean> {
    const name = site === 'goodreads' ? 'Goodreads' : site === 'amazon' ? 'Amazon US' : 'Amazon';
    for (const file of files) {
      try {
        const [buf, st] = await Promise.all([fs.promises.readFile(file), fs.promises.stat(file)]);
        const html = (await unbrotli(buf)).toString('utf8');
        if (this.stopped) return false;
        const parsed = this.parsePageOf(site, id, html);
        if (parsed.kind === 'ok') {
          this.saveWhole(site, id, parsed, Math.round(st.mtimeMs));
          return true;
        }
      } catch (err) {
        this.lastError = `${name} cached page ${id}: ${(err as Error).message}`;
      }
    }
    return false;
  }

  /** The cached pages a Goodreads id's rating may be read from (absolute, existing). */
  private async goodreadsFiles(id: string): Promise<string[]> {
    if (!this.cacheDir || !this.ratings) return [];
    const root = path.join(this.cacheDir, 'cleanup');
    const files = await this.ratings.savedGoodreadsPages(id);
    return files.map((f) => path.join(root, f)).filter((f) => fs.existsSync(f));
  }

  /** A site's reviews from its cached pages (the first that reads), else the store ratings'. */
  private async readCached(site: PageSite, id: string, files: string[]): Promise<void> {
    try {
      if (await this.readSaved(site, id, files)) return;
      if (site === 'goodreads') {
        const more = (await this.goodreadsFiles(id)).filter((f) => !files.includes(f));
        if (await this.readSaved(site, id, more)) return;
      }
      // An English book's page at the store ratings' own open priority, as in readSite.
      if (!this.stopped)
        this.ratings?.askNow(site, id, site === 'amazon_jp' ? OPEN_PRIORITY : undefined);
    } catch (err) {
      this.lastError = `${site} ${id}: ${(err as Error).message}`;
    } finally {
      this.cacheReads.delete(`${site}:${id}`);
    }
  }

  // ------------------------------------------------------------ pages read elsewhere

  /** An Amazon `/dp/` page the store ratings read (never breaks their read). */
  amazonPage(asin: string, html: string | null, at: number): void {
    try {
      if (html === null) {
        writeSet(this.db, 'amazon_jp', asin, { state: 'gone' }, at, []);
        return;
      }
      const parsed = parseAmazonReviews(asin, html);
      if (parsed.kind === 'ok') this.saveWhole('amazon_jp', asin, parsed, at);
    } catch (err) {
      this.lastError = `Amazon ${asin}: ${(err as Error).message}`;
    }
  }

  /**
   * A Goodreads `/book/show/` page the store ratings read (null: gone). A page of another
   * edition (a redirect) is left alone, as the rating leaves it (`merged`: the saved id merged
   * into that edition, read). Never breaks their read.
   */
  goodreadsPage(id: string, html: string | null, at: number, merged = false): void {
    try {
      if (html === null) {
        writeSet(this.db, 'goodreads', id, { state: 'gone' }, at, []);
        return;
      }
      const parsed = parseGoodreadsReviews(html, id, merged).set;
      if (parsed.kind === 'ok') this.saveWhole('goodreads', id, parsed, at);
    } catch (err) {
      this.lastError = `Goodreads ${id}: ${(err as Error).message}`;
    }
  }

  /** An amazon.com `/dp/` page the store ratings read: its "Customers say" (null: gone). */
  amazonUsPage(asin: string, html: string | null, at: number): void {
    try {
      if (html === null) {
        writeSet(this.db, 'amazon', asin, { state: 'gone' }, at, []);
        return;
      }
      const parsed = parseAmazonUsSummary(asin, html);
      if (parsed.kind === 'ok') this.saveWhole('amazon', asin, parsed, at);
    } catch (err) {
      this.lastError = `Amazon US ${asin}: ${(err as Error).message}`;
    }
  }

  /** A Natively book page the level read (null: the page is gone). Never breaks the level. */
  nativelyPage(id: string, html: string | null, at: number): void {
    try {
      if (html === null) {
        writeSet(this.db, 'natively', id, { state: 'gone' }, at, []);
        return;
      }
      const parsed = parseNativelyWrittenReviews(html);
      if (parsed.kind === 'ok') this.saveWhole('natively', id, parsed, at);
    } catch (err) {
      this.lastError = `Natively ${id}: ${(err as Error).message}`;
    }
  }

  private saveWhole(
    site: ReviewSite,
    id: string,
    parsed: Extract<ParsedSet, { kind: 'ok' }>,
    at: number,
  ): void {
    writeSet(
      this.db,
      site,
      id,
      {
        // Amazon US keeps no reviews: its summary is what it has.
        state: parsed.reviews.length || (site === 'amazon' && parsed.summary) ? 'ok' : 'none',
        total: parsed.total,
        readCount: parsed.reviews.length,
        pagesRead: 1,
        pagesWanted: 1,
        summary: parsed.summary ?? null,
        aspects: parsed.aspects ?? null,
      },
      at,
      parsed.reviews,
    );
  }

  // ------------------------------------------------------------ 読書メーター

  private askBookmeter(
    q: FetchQueue,
    id: string,
    page: number,
    priority: number,
    s: ReviewSettings,
  ): void {
    const now = this.now();
    const pending = this.db
      .prepare('SELECT page, request_id, priority FROM bookmeter_requests WHERE site_id = ?')
      .get(id) as { page: number; request_id: number; priority: number } | undefined;
    if (pending) {
      // Already waiting: raised when asked again ahead of the cleanup.
      const state = q.requestState(pending.request_id);
      if (priority > pending.priority && (state === 'queued' || state === 'leased')) {
        q.requeue(pending.request_id, priority, now);
        this.db
          .prepare('UPDATE bookmeter_requests SET priority = ? WHERE site_id = ?')
          .run(priority, id);
      }
      return;
    }
    const row = q.enqueue(
      {
        site: 'bookmeter',
        key: `reviews:${id}:${page}`,
        url: bookmeterReviewsUrl(id, page),
        accept: 'application/json',
        priority,
      },
      null,
      now,
    );
    if (row.state !== 'queued' && row.state !== 'leased') q.requeue(row.id, priority, now);
    this.db
      .prepare(
        `INSERT INTO bookmeter_requests (site_id, page, request_id, priority, asked_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, page, row.id, priority, now);
    if (page === 0) this.roundSetting.set(id, s.bookmeterPages);
  }

  /** The setting each round started with (a fetch uses the setting at the time it fetches). */
  private readonly roundSetting = new Map<string, number>();

  /** Saves every answered 読書メーター page and asks the next one of its round. */
  collect(): number {
    const q = this.queue();
    if (!q || this.collecting) return 0;
    this.collecting = true;
    let saved = 0;
    try {
      const waiting = this.db
        .prepare('SELECT site_id, page, request_id, priority FROM bookmeter_requests')
        .all() as { site_id: string; page: number; request_id: number; priority: number }[];
      for (const w of waiting) {
        const state = q.requestState(w.request_id);
        if (state === 'queued' || state === 'leased') continue;
        const now = this.now();
        this.db.prepare('DELETE FROM bookmeter_requests WHERE site_id = ?').run(w.site_id);
        if (state === 'done') {
          const body = q.readAnswer(w.request_id);
          const parsed = body
            ? parseBookmeterReviews(body.toString('utf8'))
            : ({ kind: 'unreadable', why: 'no answer' } as const);
          if (parsed.kind === 'ok') this.saveBookmeterPage(q, w.site_id, w.page, parsed, now);
          else
            writeSet(this.db, 'bookmeter', w.site_id, { state: 'error', error: parsed.why }, now);
        } else if (state === 'gone') {
          writeSet(this.db, 'bookmeter', w.site_id, { state: 'gone' }, now, []);
        } else {
          writeSet(
            this.db,
            'bookmeter',
            w.site_id,
            { state: 'error', error: 'the fetch failed' },
            now,
          );
        }
        q.forgetAnswer(w.request_id);
        saved += 1;
      }
    } catch (err) {
      this.lastError = (err as Error).message;
      console.error('Book reviews: reading answers failed:', err);
    } finally {
      this.collecting = false;
    }
    return saved;
  }

  private saveBookmeterPage(
    q: FetchQueue,
    id: string,
    page: number,
    parsed: Extract<ParsedSet, { kind: 'ok' }>,
    now: number,
  ): void {
    const before = readSet(this.db, 'bookmeter', id);
    const total = parsed.total ?? parsed.reviews.length;
    if (page === 0) {
      const setting = this.roundSetting.get(id) ?? this.settings().bookmeterPages;
      this.roundSetting.delete(id);
      const wanted = total > 0 ? pagesWanted(total, setting) : 1;
      writeSet(
        this.db,
        'bookmeter',
        id,
        {
          state: total > 0 && parsed.reviews.length ? 'ok' : 'none',
          total,
          readCount: parsed.reviews.length,
          pagesRead: 1,
          pagesWanted: wanted,
          setting,
        },
        now,
        bestByNice([], parsed.reviews),
      );
      if (wanted > 1) this.askBookmeter(q, id, 1, BACKGROUND_PRIORITY, this.settings());
      return;
    }
    // A later page of the round: chosen again with the kept ones.
    const kept = readReviews(this.db, 'bookmeter', id);
    const pagesRead = page + 1;
    writeSet(
      this.db,
      'bookmeter',
      id,
      {
        state: 'ok',
        total,
        readCount: (before?.readCount ?? 0) + parsed.reviews.length,
        pagesRead,
        pagesWanted: before?.pagesWanted ?? pagesRead,
        setting: before?.setting ?? null,
      },
      // The round's start stays its date (when it was read).
      before?.checkedAt ?? now,
      bestByNice(kept, parsed.reviews),
    );
    if (pagesRead < (before?.pagesWanted ?? 0) && parsed.reviews.length > 0)
      this.askBookmeter(q, id, page + 1, BACKGROUND_PRIORITY, this.settings());
  }

  // ------------------------------------------------------------ read ahead

  /** Book ids of every user's Reading books, next volumes and collection books. */
  private aheadBooks(): string[] {
    const out = new Set<string>();
    const users = this.mainDb.prepare('SELECT id FROM users').all() as { id: string }[];
    for (const { id: user } of users) {
      const reading = this.mainDb
        .prepare(
          `SELECT id FROM sync_records WHERE user_id = ? AND kind = 'book-status'
             AND deleted_at IS NULL AND json_extract(data, '$.status') = 'reading'`,
        )
        .all(user) as { id: string }[];
      for (const r of reading) out.add(r.id);
      for (const b of nextInSeriesIds(this.mainDb, user)) out.add(b);
      const items = this.mainDb
        .prepare(
          `SELECT DISTINCT book_id FROM sync_records WHERE user_id = ? AND kind = 'collection-item'
             AND deleted_at IS NULL AND book_id IS NOT NULL`,
        )
        .all(user) as { book_id: string }[];
      for (const r of items) out.add(r.book_id);
    }
    return [...out];
  }

  private bookmeterIdsOf(books: string[]): string[] {
    const ids = new Set<string>();
    for (let i = 0; i < books.length; i += ID_CHUNK) {
      const chunk = books.slice(i, i + ID_CHUNK);
      const rows = this.mainDb
        .prepare(
          `SELECT value FROM book_identifiers WHERE type = 'bookmeter'
             AND book_id IN (${chunk.map(() => '?').join(',')})`,
        )
        .all(...chunk) as { value: string }[];
      for (const r of rows) if (r.value.trim()) ids.add(r.value.trim());
    }
    return [...ids];
  }

  /** The English books' Goodreads ids among `books`. */
  private goodreadsIdsOf(books: string[]): string[] {
    const ids = new Set<string>();
    for (let i = 0; i < books.length; i += ID_CHUNK) {
      const chunk = books.slice(i, i + ID_CHUNK);
      const rows = this.mainDb
        .prepare(
          `SELECT book_id, value FROM book_identifiers WHERE type = 'goodreads'
             AND book_id IN (${chunk.map(() => '?').join(',')})`,
        )
        .all(...chunk) as { book_id: string; value: string }[];
      for (const r of rows)
        if (r.value.trim() && bookGroup(this.mainDb, r.book_id) === 'en') ids.add(r.value.trim());
    }
    return [...ids];
  }

  /**
   * The English read-ahead: a due Goodreads id with nothing kept is read from its cached page;
   * the others are asked of the store ratings behind the cleanup (not marked as the book page's),
   * up to the setting's room, while they fetch Goodreads. A page the ratings read in the last day
   * that gave no reviews (another edition's, a failed fetch) isn't asked again before a day.
   */
  private async aheadEnglish(s: ReviewSettings): Promise<void> {
    if (!this.ratings) return;
    let waiting = 0;
    try {
      waiting = (
        this.mainDb
          .prepare(
            "SELECT COUNT(*) AS n FROM store_rating_requests WHERE site = 'goodreads' AND urgent = 0",
          )
          .get() as { n: number }
      ).n;
    } catch {
      return;
    }
    let room = s.aheadQueued - waiting;
    const triedAt = this.mainDb
      .prepare("SELECT checked_at FROM store_ratings WHERE site = 'goodreads' AND site_id = ?")
      .pluck();
    for (const id of [...this.aheadGoodreads]) {
      if (this.isReading('goodreads', id)) continue;
      const set = readSet(this.db, 'goodreads', id);
      if (!this.isOld(set, s)) continue;
      if (!set) {
        const read = await this.readSaved('goodreads', id, await this.goodreadsFiles(id));
        if (this.stopped) return;
        if (read) continue;
      }
      if (room <= 0) continue;
      const tried = triedAt.get(id) as number | undefined;
      if (tried !== undefined && this.now() - tried < DAY) continue;
      if (this.ratings.askNow('goodreads', id, ROUTINE_PRIORITY, false)) room -= 1;
    }
  }

  /** One read-ahead round: the list once a day, then the due ids up to the queue's room. */
  async aheadRound(): Promise<void> {
    if (this.stopped) return;
    this.lastAheadRound = this.now();
    try {
      const s = this.settings();
      const q = this.queue();
      const cards = !!this.readersSay && s.readersSay && s.readersSayAhead;
      const english = s.readAheadEnglish && !!this.ratings;
      if ((!s.readAhead || !q) && !cards && !english) return;
      if (this.aheadAt === null || this.now() - this.aheadAt >= DAY) {
        this.aheadBookIds = this.aheadBooks();
        this.aheadList = this.bookmeterIdsOf(this.aheadBookIds);
        this.aheadGoodreads = this.goodreadsIdsOf(this.aheadBookIds);
        this.aheadAt = this.now();
        await new Promise((r) => setImmediate(r));
      }
      // The cards of books whose reviews are in (their reads are never waited for here).
      if (cards) await this.readersSay!.aheadRound(this.aheadBookIds);
      if (english) await this.aheadEnglish(s);
      if (!s.readAhead || !q) return;
      const waiting = (
        this.db
          .prepare('SELECT COUNT(*) AS n FROM bookmeter_requests WHERE priority < ?')
          .get(OPEN_PRIORITY) as { n: number }
      ).n;
      let room = s.aheadQueued - waiting;
      for (const id of this.aheadList) {
        if (room <= 0) break;
        if (this.isReading('bookmeter', id)) continue;
        const set = readSet(this.db, 'bookmeter', id);
        if (!this.isOld(set, s)) continue;
        this.askBookmeter(q, id, 0, BACKGROUND_PRIORITY, s);
        room -= 1;
      }
    } catch (err) {
      this.lastError = `read ahead: ${(err as Error).message}`;
      console.error('Book reviews: the read-ahead round failed:', err);
    }
  }

  progress(): ReviewsProgress {
    const s = this.settings();
    // Read and not due (an error, an old set or one read with a smaller setting counts as not
    // read), in chunks of ids.
    let fresh = 0;
    for (let i = 0; i < this.aheadList.length; i += ID_CHUNK) {
      const chunk = this.aheadList.slice(i, i + ID_CHUNK);
      const ids = (
        this.db
          .prepare(
            `SELECT site_id FROM review_sets WHERE site = 'bookmeter'
               AND site_id IN (${chunk.map(() => '?').join(',')})`,
          )
          .all(...chunk) as { site_id: string }[]
      ).map((r) => r.site_id);
      for (const id of ids) {
        const set = readSet(this.db, 'bookmeter', id);
        if (set && set.state !== 'error' && !this.isOld(set, s)) fresh += 1;
      }
    }
    let freshEnglish = 0;
    for (const id of this.aheadGoodreads) {
      const set = readSet(this.db, 'goodreads', id);
      if (set && set.state !== 'error' && !this.isOld(set, s)) freshEnglish += 1;
    }
    const sets: Record<string, number> = {};
    for (const r of this.db
      .prepare("SELECT site, COUNT(*) AS n FROM review_sets WHERE state = 'ok' GROUP BY site")
      .all() as { site: string; n: number }[])
      sets[r.site] = r.n;
    return {
      aheadOn: s.readAhead,
      listed: this.aheadList.length,
      fresh,
      aheadEnglishOn: s.readAheadEnglish,
      listedEnglish: this.aheadGoodreads.length,
      freshEnglish,
      goodreadsOff: this.goodreadsOff(),
      waiting: (
        this.db.prepare('SELECT COUNT(*) AS n FROM bookmeter_requests').get() as { n: number }
      ).n,
      listedAt: this.aheadAt,
      sets,
      lastError: this.lastError,
      readersSay: this.readersSay?.progress() ?? null,
    };
  }
}
