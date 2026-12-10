/**
 * English books' store ratings (2026-12-08, design goodreads-hardcover.md part A): the Goodreads
 * and Amazon US parsers on pages cut from the English cleanup's cache, migration 43's pooling by
 * the book's language (a Japanese book keeps migration 33's figures exactly, whatever ids it
 * carries), each language's own score middle and spread, the rank and the Rating sort's setting,
 * the first fill from the English cleanup's cached pages, the refresher's English sites, and the
 * book route's group and Goodreads extras.
 */
import type Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { brotliCompressSync } from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { planBooks } from '../src/catalog/queries';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { ENGLISH_BOOK_SITES_VERSION, FetchQueue } from '../src/cleanup/stage4/queue';
import { BOOK_RATING_SET } from '../src/db/migrations';
import { listUsers } from '../src/db/users';
import { parseAmazonUsRating, parseGoodreadsRating } from '../src/ratings/parse';
import {
  goodreadsPageBookId,
  goodreadsPageFacts,
  indexedPageFits,
} from '../src/ratings/goodreads-pages';
import { createRatingsRouter } from '../src/ratings/routes';
import {
  ROUTINE_PRIORITY,
  StoreRatings,
  englishCacheFiles,
  fetchCacheFile,
  isbn13,
} from '../src/ratings/service';
import { readRatingSettings, saveRatingSettings } from '../src/ratings/settings';
import {
  bookGroup,
  measureAmazonShift,
  readAmazonShift,
  recomputeBooks,
  readScoreParams,
  readSpread,
  saveRating,
  savedRating,
  updateScoreParamsAsync,
} from '../src/ratings/store';
import { calibreDate, CalibreRoot } from './helpers/calibre-fixture';
import { enableLibrary, type IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';

const FIXTURES = path.join(__dirname, 'fixtures', 'store-ratings');
const page = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const GR_RATED = '18051504';
const GR_NONE = '93911907';

describe('the English store pages (cut from the cleanup cache)', () => {
  it("reads Goodreads' Work figures and shelves, only for the saved id's own book", () => {
    expect(parseGoodreadsRating(page('goodreads-rating.html'), GR_RATED)).toEqual({
      kind: 'rating',
      avg: 4.24,
      count: 15679,
      reviews: 1168,
      extra: { stars: [268, 630, 2179, 4659, 7943], currentlyReading: 6148, wantToRead: 37249 },
    });
    // Another edition's page (an ISBN page of another book id) is not this id's figure.
    expect(parseGoodreadsRating(page('goodreads-rating.html'), '1')).toEqual({
      kind: 'unreadable',
    });
    expect(parseGoodreadsRating(page('goodreads-none.html'), GR_NONE)).toEqual({
      kind: 'none',
      extra: { stars: [0, 0, 0, 0, 0], currentlyReading: 0, wantToRead: 0 },
    });
    expect(parseGoodreadsRating(page('goodreads-gone.html'), GR_RATED)).toEqual({
      kind: 'unreadable',
    });
  });

  it("reads Amazon US's own figures", () => {
    expect(parseAmazonUsRating(page('amazon-us-rating.html'))).toEqual({
      kind: 'rating',
      avg: 4,
      count: 1959,
      reviews: null,
    });
    // Another product's stars on a page without the book's rating block.
    expect(page('amazon-us-none.html')).toMatch(/4\.6 out of 5 stars/);
    expect(parseAmazonUsRating(page('amazon-us-none.html'))).toEqual({ kind: 'none' });
    expect(parseAmazonUsRating('<html>Sorry</html>')).toEqual({ kind: 'unreadable' });
    // The Japanese parser never reads the English page, nor the English one a Japanese page.
    expect(parseAmazonUsRating(page('amazon-rated-1.html'))).not.toMatchObject({ kind: 'rating' });
  });

  it('finds the cached pages by the English cleanup request keys', () => {
    expect(isbn13('0-14-118280-6')).toBe('9780141182803');
    expect(isbn13('9780804139304')).toBe('9780804139304');
    expect(isbn13('abc')).toBeNull();
    expect(englishCacheFiles('amazon', 'B00J6YBOFQ', [])).toEqual([
      fetchCacheFile('amazon-us-dp', 'dp:B00J6YBOFQ'),
    ]);
    expect(englishCacheFiles('goodreads', '7', ['0141182806'])).toEqual([
      fetchCacheFile('goodreads', 'show:7'),
      fetchCacheFile('goodreads', 'isbn:0141182806'),
      fetchCacheFile('goodreads', 'isbn:9780141182803'),
    ]);
  });
});

// ------------------------------------------------------------------ two libraries

const envs: IndexerEnv[] = [];
const cleanups: { db: Database.Database; dir: string }[] = [];
const services: StoreRatings[] = [];
afterEach(async () => {
  while (services.length) services.pop()!.stop();
  while (cleanups.length) {
    const c = cleanups.pop()!;
    c.db.close();
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
  while (envs.length) await envs.pop()!.close();
});

const BASE = Date.UTC(2026, 0, 1);

/** Library a (Japanese): Alpha, Beta, Gamma; library b (English): Echo, Fox, Golf, Hotel. */
async function env() {
  const root = new CalibreRoot();
  const ja = root.library('a');
  const en = root.library('b');
  let i = 0;
  for (const t of ['Alpha', 'Beta', 'Gamma'])
    await ja.addBook({
      title: t,
      sort: t,
      authors: ['Ja'],
      timestamp: calibreDate(new Date(BASE + i++ * 60_000)),
    });
  for (const t of ['Echo', 'Fox', 'Golf', 'Hotel'])
    await en.addBook({
      title: t,
      sort: t,
      authors: ['En'],
      timestamp: calibreDate(new Date(BASE + i++ * 60_000)),
    });
  const e = makeIndexerEnv(root.dir);
  envs.push(e);
  await e.indexer.start({ timer: false });
  enableLibrary(e.db, 'a');
  enableLibrary(e.db, 'b', 'en');
  await e.indexer.tick();
  const ids = new Map(
    (e.db.prepare('SELECT id, title FROM books').all() as { id: string; title: string }[]).map(
      (r) => [r.title, r.id],
    ),
  );
  const id = (title: string) => ids.get(title)!;
  const link = (title: string, type: string, value: string) =>
    e.db
      .prepare('INSERT OR REPLACE INTO book_identifiers (book_id, type, value) VALUES (?, ?, ?)')
      .run(id(title), type, value);
  const mirror = (title: string) =>
    e.db
      .prepare(
        `SELECT rating_x10 AS x10, rating_count AS count, rating_score AS score, readers,
                rating_rank AS rank FROM books WHERE id = ?`,
      )
      .get(id(title)) as {
      x10: number | null;
      count: number | null;
      score: number | null;
      readers: number | null;
      rank: number | null;
    };
  return { e, id, link, mirror };
}

const rated = (avg: number, count: number) =>
  ({ kind: 'rating', avg, count, reviews: null }) as const;

/** Migration 33's figures of a book, worked out with its own SET (the Japanese side's truth). */
function migration33Figures(db: Database.Database, bookId: string) {
  const sets = BOOK_RATING_SET.replace(/\r\n/g, '\n')
    .split(/,\n {2}(?=[a-z0-9_]+ = \()/)
    .map((p) => /^\s*([a-z0-9_]+) = (\([\s\S]*\))\s*$/.exec(p)!)
    .map((m) => `${m[2]} AS ${m[1]}`);
  return db.prepare(`SELECT ${sets.join(', ')} FROM books WHERE id = ?`).get(bookId);
}

describe('pooling by the book language (migration 43)', () => {
  it('pools Goodreads + Amazon US for English books only; Japanese books keep migration 33', async () => {
    const { e, id, link, mirror } = await env();
    // An English book: both English sites, and a Japanese id that never counts for it.
    link('Echo', 'goodreads', '100');
    link('Echo', 'amazon', 'B000000E01');
    link('Echo', 'amazon_jp', 'B000000J01');
    // A Japanese book carrying English ids (Calibre's own metadata download writes them).
    link('Alpha', 'amazon_jp', 'B000000J02');
    link('Alpha', 'goodreads', '200');
    link('Alpha', 'amazon', 'B000000E02');
    link('Alpha', 'bookmeter', '300');
    saveRating(e.db, 'goodreads', '100', { ...rated(4, 300), extra: { currentlyReading: 5 } }, 1);
    saveRating(e.db, 'amazon', 'B000000E01', rated(5, 100), 1);
    saveRating(e.db, 'amazon_jp', 'B000000J01', rated(1, 1000), 1);
    saveRating(e.db, 'amazon_jp', 'B000000J02', rated(4.5, 50), 1);
    saveRating(e.db, 'goodreads', '200', rated(1, 9999), 1);
    saveRating(e.db, 'amazon', 'B000000E02', rated(1, 9999), 1);
    saveRating(e.db, 'bookmeter', '300', { kind: 'rating', avg: null, count: 77, reviews: 1 }, 1);
    // Amazon US's 5 on Goodreads' scale: 5 − 0.48 (the default shift) = 4.52.
    // (20 × 4.1 + 4 × 300 + 4.52 × 100) / 420 = 4.1286; (4 × 300 + 4.52 × 100) / 400 = 4.13;
    // readers = Goodreads' ratings.
    expect(mirror('Echo')).toMatchObject({ x10: 41, count: 400, score: 4129, readers: 300 });
    const m33 = migration33Figures(e.db, id('Alpha')) as Record<string, number | null>;
    expect(mirror('Alpha')).toMatchObject({
      x10: m33.rating_x10,
      count: m33.rating_count,
      score: m33.rating_score,
      readers: m33.readers,
    });
    expect(mirror('Alpha')).toMatchObject({ x10: 45, count: 50, readers: 77 });
    expect(savedRating(e.db, 'goodreads', '100')?.extra).toEqual({ currentlyReading: 5 });
    expect(bookGroup(e.db, id('Echo'))).toBe('en');
    expect(bookGroup(e.db, id('Alpha'))).toBe('ja');
  });

  it("puts Amazon US on Goodreads' scale: the measured shift, the default below enough books", async () => {
    const { e, link, mirror } = await env();
    // Amazon US − Goodreads: Echo 1.0, Fox 0.5, Golf 0.4 (median 0.5); Hotel has Amazon US only.
    for (const [book, gr, am, g, a] of [
      ['Echo', '1', 'B000000E01', 4, 5],
      ['Fox', '2', 'B000000E02', 4, 4.5],
      ['Golf', '3', 'B000000E03', 3, 3.4],
    ] as const) {
      link(book, 'goodreads', gr);
      link(book, 'amazon', am);
      saveRating(e.db, 'goodreads', gr, rated(g, 100), 1);
      saveRating(e.db, 'amazon', am, rated(a, 100), 1);
    }
    link('Hotel', 'amazon', 'B000000E04');
    saveRating(e.db, 'amazon', 'B000000E04', rated(4.6, 100), 1);
    // A Japanese book's English ids never count toward the shift.
    link('Alpha', 'goodreads', '9');
    link('Alpha', 'amazon', 'B000000E09');
    saveRating(e.db, 'goodreads', '9', rated(1, 100), 1);
    saveRating(e.db, 'amazon', 'B000000E09', rated(5, 100), 1);

    expect(measureAmazonShift(e.db)).toBeNull(); // 3 books, below SHIFT_MIN_BOOKS
    expect(measureAmazonShift(e.db, 1)).toBe(0.5);
    // Until measured, 0.48 stands in: Hotel's 4.6 is 4.12 on Goodreads' scale.
    expect(readAmazonShift(e.db)).toBeNull();
    expect(mirror('Hotel')).toMatchObject({ x10: 41, count: 100 });
    await updateScoreParamsAsync(e.db, 20);
    expect(readAmazonShift(e.db)).toBeNull();

    // A measured shift is saved and every English book worked out again with it.
    e.db.prepare("UPDATE store_rating_groups SET shift = 0.5 WHERE grp = 'en'").run();
    recomputeBooks(e.db, '1 = 1');
    expect(mirror('Hotel')).toMatchObject({ x10: 41 }); // 4.1
    expect(mirror('Echo')).toMatchObject({ x10: 43 }); // (4 + 4.5) / 2 = 4.25
  });

  it("works each language's middle and spread out on its own books; the rank orders as the score", async () => {
    const { e, link, mirror } = await env();
    link('Alpha', 'amazon_jp', 'B000000J01');
    link('Beta', 'amazon_jp', 'B000000J02');
    link('Gamma', 'amazon_jp', 'B000000J03');
    saveRating(e.db, 'amazon_jp', 'B000000J01', rated(4.2, 100), 1);
    saveRating(e.db, 'amazon_jp', 'B000000J02', rated(4.4, 100), 1);
    saveRating(e.db, 'amazon_jp', 'B000000J03', rated(4.6, 100), 1);
    link('Echo', 'goodreads', '1');
    link('Fox', 'goodreads', '2');
    link('Golf', 'goodreads', '3');
    link('Hotel', 'goodreads', '4');
    saveRating(e.db, 'goodreads', '1', rated(3.6, 1000), 1);
    saveRating(e.db, 'goodreads', '2', rated(3.9, 1000), 1);
    saveRating(e.db, 'goodreads', '3', rated(4.1, 1000), 1);
    saveRating(e.db, 'goodreads', '4', rated(4.5, 1000), 1);
    const jaBefore = readScoreParams(e.db, 'ja');
    expect(await updateScoreParamsAsync(e.db, 20)).toBe(true);
    // Japanese: the median of the Japanese books only (4.4), never the English ones.
    expect(readScoreParams(e.db, 'ja')).toEqual({ m: 4.4, c: 20 });
    expect(jaBefore).toEqual({ m: 4.1, c: 20 });
    // English: its own median (the upper middle of 3.6, 3.9, 4.1, 4.5).
    expect(readScoreParams(e.db, 'en')).toEqual({ m: 4.1, c: 20 });
    expect(readSpread(e.db, 'ja')).not.toBeNull();
    expect(readSpread(e.db, 'en')).not.toBeNull();
    // A good English book ranks with a good Japanese one, though its stars are lower.
    expect(mirror('Hotel').score!).toBeLessThan(mirror('Gamma').score!);
    expect(mirror('Hotel').rank!).toBeGreaterThan(mirror('Beta').rank!);
    // Within a language the rank orders exactly as the score.
    const order = (by: 'score' | 'rank', titles: string[]) =>
      [...titles].sort((a, b) => mirror(b)[by]! - mirror(a)[by]!);
    expect(order('rank', ['Echo', 'Fox', 'Golf', 'Hotel'])).toEqual(
      order('score', ['Echo', 'Fox', 'Golf', 'Hotel']),
    );
    expect(order('rank', ['Alpha', 'Beta', 'Gamma'])).toEqual(
      order('score', ['Alpha', 'Beta', 'Gamma']),
    );
    // Nothing moved: no second write.
    expect(await updateScoreParamsAsync(e.db, 20)).toBe(false);
  });

  it('sorts Rating by the rank unless the setting says stars, each on its index', async () => {
    const { e, link } = await env();
    link('Gamma', 'amazon_jp', 'B000000J03');
    link('Beta', 'amazon_jp', 'B000000J02');
    link('Hotel', 'goodreads', '4');
    link('Fox', 'goodreads', '2');
    link('Echo', 'goodreads', '1');
    saveRating(e.db, 'amazon_jp', 'B000000J03', rated(4.6, 1000), 1);
    saveRating(e.db, 'amazon_jp', 'B000000J02', rated(4.2, 1000), 1);
    saveRating(e.db, 'goodreads', '4', rated(4.3, 1000), 1);
    saveRating(e.db, 'goodreads', '2', rated(3.9, 1000), 1);
    saveRating(e.db, 'goodreads', '1', rated(3.6, 1000), 1);
    await updateScoreParamsAsync(e.db, 20);
    const user = listUsers(e.db)[0];
    const titles = (dir: 'asc' | 'desc') => {
      const plan = planBooks(e.db, user, { sort: { key: 'rating', dir }, limit: 5 });
      const rows = e.db.prepare(plan.sql).all(...plan.params);
      return (plan.finish(rows) as { books: { title: string }[] }).books.map((b) => b.title);
    };
    const explain = (dir: 'asc' | 'desc') => {
      const plan = planBooks(e.db, user, { sort: { key: 'rating', dir }, limit: 2 });
      return (
        e.db.prepare(`EXPLAIN QUERY PLAN ${plan.sql}`).all(...plan.params) as { detail: string }[]
      )[0].detail;
    };
    // Scores (each language's own middle: Japanese 4.6, English 3.9): Gamma 4600, Hotel 4292,
    // Beta 4208, Fox 3900, Echo 3606. Within each language (mean and mean deviation): Hotel
    // +1.50, Gamma +1, Fox -0.14, Beta -1, Echo -1.36.
    expect(titles('desc')).toEqual(['Hotel', 'Gamma', 'Fox', 'Beta', 'Echo']);
    expect(titles('asc')).toEqual(['Echo', 'Beta', 'Fox', 'Gamma', 'Hotel']);
    expect(explain('desc')).toBe('SCAN b USING INDEX books_sort_rank_desc');
    expect(explain('asc')).toBe('SCAN b USING INDEX books_sort_rank_asc');
    // By stars (the setting, as the device writes it).
    e.db
      .prepare(
        `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, rev, data,
           received_at)
         VALUES (?, 'setting', 'global:ratingSortAcrossLanguages', NULL, 'd1', 1, 999999, ?, 1)`,
      )
      .run(user.id, JSON.stringify({ value: 'stars' }));
    expect(titles('desc')).toEqual(['Gamma', 'Hotel', 'Beta', 'Fox', 'Echo']);
    expect(explain('desc')).toBe('SCAN b USING INDEX books_sort_rating_desc');
  });
});

// ------------------------------------------------------------------ first fill and refresher

function cacheWith(files: { file: string; html: string }[]) {
  const dir = makeTempDir('ratings-en-cache-');
  for (const f of files) {
    const file = path.join(dir, 'cleanup', f.file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, brotliCompressSync(Buffer.from(f.html)));
    fs.utimesSync(file, new Date(BASE), new Date(BASE));
  }
  return dir;
}

function fetchQueue() {
  const dir = makeTempDir('ratings-en-queue-');
  const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
  cleanups.push({ db, dir });
  const s = getSettings(db).fetch;
  const sites = Object.fromEntries(
    Object.keys(s.sites).map((k) => [k, { ...s.sites[k], intervalSeconds: 0.25 }]),
  );
  updateSettings(db, { fetch: { ...s, sites } });
  const q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
  return { q, db, dir };
}

function ratingsService(db: Database.Database, cacheDir: string | null, q: FetchQueue | null) {
  const s = new StoreRatings({
    db,
    cacheDir,
    queue: () => q,
    log: () => {},
    tickMs: 3_600_000,
    paceMinAnswers: 2,
  });
  services.push(s);
  return s;
}

describe("the first fill (the English cleanup's cached pages)", () => {
  it("reads Goodreads by an ISBN page of the saved id's book and Amazon US by dp:", async () => {
    const { e, link, mirror } = await env();
    link('Echo', 'goodreads', GR_RATED);
    link('Echo', 'isbn', '9780000000001');
    link('Echo', 'amazon', 'B000000E01');
    // Fox's ISBN page is another edition (GR_RATED's book): not Fox's figure.
    link('Fox', 'goodreads', '555');
    link('Fox', 'isbn', '9780000000001');
    // A Japanese book's Goodreads id is never read.
    link('Alpha', 'goodreads', GR_NONE);
    const cache = cacheWith([
      {
        file: fetchCacheFile('goodreads', 'isbn:9780000000001'),
        html: page('goodreads-rating.html'),
      },
      {
        file: fetchCacheFile('amazon-us-dp', 'dp:B000000E01'),
        html: page('amazon-us-rating.html'),
      },
      { file: fetchCacheFile('goodreads', `show:${GR_NONE}`), html: page('goodreads-none.html') },
    ]);
    const s = ratingsService(e.db, cache, null);
    await s.firstFill();
    expect(savedRating(e.db, 'goodreads', GR_RATED)).toMatchObject({
      avg: 4.24,
      count: 15679,
      state: 'ok',
      checkedAt: BASE,
      extra: { currentlyReading: 6148, wantToRead: 37249 },
    });
    expect(savedRating(e.db, 'amazon', 'B000000E01')).toMatchObject({ avg: 4, count: 1959 });
    expect(savedRating(e.db, 'goodreads', '555')).toBeNull();
    expect(savedRating(e.db, 'goodreads', GR_NONE)).toBeNull();
    expect(mirror('Echo')).toMatchObject({ count: 15679 + 1959, readers: 15679 });
    fs.rmSync(cache, { recursive: true, force: true });
  });
});

/** The rated fixture page's book (work 25335080). */
const PLACEBO = 'You Are the Placebo: Making Your Mind Matter';
const retitle = (db: Database.Database, from: string, to: string) =>
  db.prepare('UPDATE books SET title = ? WHERE title = ?').run(to, from);

describe("the first fill finds a saved id's page wherever part D asked it (2026-12-09)", () => {
  it("keeps each page's book, work and title", () => {
    expect(goodreadsPageFacts(page('goodreads-rating.html'))).toEqual({
      id: GR_RATED,
      work: '25335080',
      title: PLACEBO,
    });
    expect(goodreadsPageFacts('<html>no data</html>')).toBeNull();
  });

  it("takes a page found only by its book when the book's own facts agree with it", () => {
    const facts = { id: '1', work: 'W1', title: 'How to Win Friends and Influence People' };
    // A page at the book's own keys (its Calibre ISBNs) decides by the work.
    expect(indexedPageFits(facts, ['W1'], ['Anything'])).toBe(true);
    expect(indexedPageFits(facts, ['W2'], [facts.title])).toBe(false);
    // An own page with no readable work (a page shell) is no evidence: the title decides.
    expect(indexedPageFits(facts, [null], [facts.title])).toBe(true);
    expect(indexedPageFits(facts, [null], ['Another Book'])).toBe(false);
    // No own page: the title is the book's, with or without a subtitle naming no other edition.
    expect(indexedPageFits(facts, [], ['How To Win Friends & Influence People'])).toBe(true);
    expect(
      indexedPageFits(
        { ...facts, title: 'Rest: Why You Get More Done (Series, #2)' },
        [],
        ['Rest'],
      ),
    ).toBe(true);
    expect(
      indexedPageFits(
        { ...facts, title: facts.title + ': Updated For the Next Generation of Leaders' },
        [],
        [facts.title],
      ),
    ).toBe(false);
    expect(
      indexedPageFits(
        { ...facts, title: 'The Elements of Style, Fourth Edition' },
        [],
        ['The Elements of Style Illustrated'],
      ),
    ).toBe(false);
    expect(indexedPageFits({ ...facts, title: 'Restless' }, [], ['Rest'])).toBe(false);
    expect(indexedPageFits({ ...facts, title: null }, [], [facts.title])).toBe(false);
  });

  it('reads the forms Goodreads writes a title in (2026-12-10)', () => {
    const page = (title: string) => ({ id: '1', work: 'W1', title });
    // A leading article and "and"/"&" aside.
    expect(
      indexedPageFits(page('Secret Door to Success'), [], ['The Secret Door to Success']),
    ).toBe(true);
    // A main title written twice, and the one place Goodreads cut the title short.
    const dark =
      'Dark Psychology and Manipulation: Discover 40 Covert Emotional Manipulation Techniques, Mind Control, Brainwashing. Learn How to Analyze People, NLP Secret & Science of Persuasion to Influence Anyone';
    expect(
      indexedPageFits(
        page(
          'Dark Psychology and Manipulation: Dark Psychology and Manipulation: Discover 40 Covert Emotional Manipulation Techniques, Mind Control & Brainwashing. ... & Science of Persuasion to Influence Anyone',
        ),
        [],
        [dark],
      ),
    ).toBe(true);
    // A cut whose words left out name another edition, or whose ends aren't the book's.
    expect(
      indexedPageFits(
        page('Dark Psychology ... Persuasion to Influence Anyone'),
        [],
        ['Dark Psychology: Revised and Updated Edition. Persuasion to Influence Anyone'],
      ),
    ).toBe(false);
    expect(
      indexedPageFits(page('Dark Psychology ... Persuasion to Influence Everyone'), [], [dark]),
    ).toBe(false);
    // Cut in two places: held.
    expect(indexedPageFits(page('Dark Psychology ... Techniques ... Anyone'), [], [dark])).toBe(
      false,
    );
  });

  it("holds a page another work than the book's own ISBN page is", async () => {
    const { e, link } = await env();
    // Reality Transurfing 4 carried volume 5's id: its own ISBN's page is another work.
    retitle(e.db, 'Echo', PLACEBO);
    link('Echo', 'goodreads', GR_RATED);
    link('Echo', 'isbn', '9780000000888');
    const cache = cacheWith([
      {
        file: fetchCacheFile('goodreads', 'isbn:9781111111111'),
        html: page('goodreads-rating.html'),
      },
      {
        file: fetchCacheFile('goodreads', 'isbn:9780000000888'),
        html: page('goodreads-none.html'),
      },
    ]);
    const s = ratingsService(e.db, cache, null);
    await s.firstFill();
    expect(savedRating(e.db, 'goodreads', GR_RATED)).toBeNull();
    fs.rmSync(cache, { recursive: true, force: true });
  });

  it("holds a page whose title is not the book's", async () => {
    const { e, link } = await env();
    link('Echo', 'goodreads', GR_RATED);
    const cache = cacheWith([
      {
        file: fetchCacheFile('goodreads', 'isbn:9781111111111'),
        html: page('goodreads-rating.html'),
      },
    ]);
    const s = ratingsService(e.db, cache, null);
    await s.firstFill();
    expect(savedRating(e.db, 'goodreads', GR_RATED)).toBeNull();
    fs.rmSync(cache, { recursive: true, force: true });
  });

  it('names each cached page by its own book', () => {
    expect(goodreadsPageBookId(page('goodreads-rating.html'))).toBe(GR_RATED);
    expect(goodreadsPageBookId(page('goodreads-none.html'))).toBe(GR_NONE);
    expect(goodreadsPageBookId('<html>no data</html>')).toBeNull();
  });

  it("reads a page asked by an ISBN the book does not carry, never another book's page", async () => {
    const { e, link, mirror } = await env();
    // Echo's page was asked by an ISBN another record gave (not in Calibre): its own book's page.
    retitle(e.db, 'Echo', PLACEBO);
    link('Echo', 'goodreads', GR_RATED);
    link('Echo', 'isbn', '9780000000777');
    // Fox carries an id whose page is nowhere: the other book's page is never its figure.
    link('Fox', 'goodreads', '555');
    const cache = cacheWith([
      {
        file: fetchCacheFile('goodreads', 'isbn:9781111111111'),
        html: page('goodreads-rating.html'),
      },
    ]);
    const s = ratingsService(e.db, cache, null);
    await s.firstFill();
    expect(savedRating(e.db, 'goodreads', GR_RATED)).toMatchObject({
      avg: 4.24,
      count: 15679,
      state: 'ok',
    });
    expect(savedRating(e.db, 'goodreads', '555')).toBeNull();
    expect(mirror('Echo')).toMatchObject({ readers: 15679 });
    fs.rmSync(cache, { recursive: true, force: true });
  });

  it('takes in a page cached after the last look', async () => {
    const { e, link } = await env();
    retitle(e.db, 'Echo', PLACEBO);
    link('Echo', 'goodreads', GR_RATED);
    const cache = cacheWith([]);
    const s = ratingsService(e.db, cache, null);
    await s.firstFill();
    expect(savedRating(e.db, 'goodreads', GR_RATED)).toBeNull();
    const file = path.join(cache, 'cleanup', fetchCacheFile('goodreads', 'isbn:9782222222222'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, brotliCompressSync(Buffer.from(page('goodreads-rating.html'))));
    await s.firstFill();
    expect(savedRating(e.db, 'goodreads', GR_RATED)).toMatchObject({ count: 15679 });
    fs.rmSync(cache, { recursive: true, force: true });
  });
});

describe('the refresher: English sites for English books only', () => {
  it('asks Goodreads and Amazon US through their queue sites, behind the cleanup', async () => {
    const { e, id, link } = await env();
    link('Echo', 'goodreads', GR_RATED);
    link('Echo', 'amazon', 'B000000E01');
    link('Alpha', 'goodreads', '999');
    link('Alpha', 'amazon', 'B000000E09');
    const { q, db: cdb } = fetchQueue();
    saveRatingSettings(e.db, { refresh: true, newBookWaitHours: 0 });
    const s = ratingsService(e.db, null, q);
    s.start();
    await s.tick();
    // The Japanese stores' refresher on, the English switch off (as after deploy): nothing asked
    // of Goodreads or Amazon US, not even for a book page opened.
    const english = () =>
      cdb
        .prepare(
          `SELECT COUNT(*) n FROM fetch_requests WHERE site IN ('goodreads', 'amazon-us-dp')`,
        )
        .get() as { n: number };
    expect(english().n).toBe(0);
    s.forBook(id('Echo'), true);
    expect(s.askNow('goodreads', GR_RATED)).toBe(false);
    expect(english().n).toBe(0);
    const before = readRatingSettings(e.db);
    saveRatingSettings(e.db, { refreshEnglish: true });
    await s.settingsChanged(before, readRatingSettings(e.db));
    await s.tick();
    const reqs = cdb
      .prepare('SELECT site, key, url, priority FROM fetch_requests ORDER BY site')
      .all() as { site: string; key: string; url: string; priority: number }[];
    expect(reqs).toEqual([
      {
        site: 'amazon-us-dp',
        key: 'ratings:B000000E01',
        url: 'https://www.amazon.com/dp/B000000E01',
        priority: ROUTINE_PRIORITY,
      },
      {
        site: 'goodreads',
        key: `ratings:${GR_RATED}`,
        url: `https://www.goodreads.com/book/show/${GR_RATED}`,
        priority: ROUTINE_PRIORITY,
      },
    ]);
    for (let got = 0; got < 2; ) {
      // The English sites go only to the main fetcher (slot 0) at its version (part D).
      for (const r of q.claim(Date.now(), 0, ENGLISH_BOOK_SITES_VERSION).requests) {
        const html = page(
          r.site === 'goodreads' ? 'goodreads-rating.html' : 'amazon-us-rating.html',
        );
        q.report(r.id, r.leaseToken, {
          status: 200,
          ms: 10,
          error: null,
          body: brotliCompressSync(Buffer.from(html)),
          encoding: 'br' as const,
        });
        got += 1;
      }
      if (got < 2) await new Promise((res) => setTimeout(res, 300));
    }
    await s.tick();
    expect(savedRating(e.db, 'goodreads', GR_RATED)).toMatchObject({ count: 15679 });
    expect(savedRating(e.db, 'amazon', 'B000000E01')).toMatchObject({ count: 1959 });

    // The route: the group, and Goodreads' shelves; a Japanese book shows no English site.
    saveRating(e.db, 'goodreads', '999', rated(2, 5), 1);
    const app = express();
    app.use(createRatingsRouter(s));
    const echo = (await request(app).get(`/ratings/book/${id('Echo')}`)).body;
    expect(echo.group).toBe('en');
    expect(echo.sites.goodreads.extra).toMatchObject({ currentlyReading: 6148 });
    expect(echo.sites.amazon).toMatchObject({ avg: 4, count: 1959 });
    const alpha = (await request(app).get(`/ratings/book/${id('Alpha')}`)).body;
    expect(alpha.group).toBe('ja');
    expect(alpha.sites).toEqual({});
  });
});
