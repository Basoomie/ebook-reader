/**
 * Book reviews on the book page (2026-12-02, docs/design/book-reviews.md): the parsers on pages
 * cut from the measurement's real answers (fixtures/book-reviews/), the 読書メーター rounds through
 * a real fetch queue, Amazon through the store ratings' read, Natively through the level's, the
 * read-ahead list and the routes.
 */
import type Database from 'better-sqlite3';
import express from 'express';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { brotliCompressSync } from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { listUsers } from '../src/db/users';
import type { NativelyLevels } from '../src/natively/levels';
import { listProgress } from '../src/progress/registry';
import '../src/progress/sources';
import { StoreRatings } from '../src/ratings/service';
import {
  nativelyParts,
  parseAmazonReviews,
  parseBookmeterReviews,
  parseNativelyWrittenReviews,
  saysSpoiler,
} from '../src/reviews/parse';
import { openReviewsDb } from '../src/reviews/reviews-db';
import { createReviewsRouter } from '../src/reviews/routes';
import { BACKGROUND_PRIORITY, BookReviews, OPEN_PRIORITY } from '../src/reviews/service';
import { bestByNice, pagesWanted, readSet } from '../src/reviews/store';
import { saveReviewSettings } from '../src/reviews/settings';
import { calibreDate, CalibreRoot, type FixtureBook } from './helpers/calibre-fixture';
import { enableLibrary, type IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';
import { until } from './helpers/wait';

const FIXTURES = path.join(__dirname, 'fixtures', 'book-reviews');
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

describe('the parsers (real pages)', () => {
  it("reads Amazon's reviews written in Japan, its AI summary and aspects", () => {
    const html = fixture('amazon-B00CRFBIIY.html');
    // The page also holds reviews from other countries (the measurement: Portuguese, English).
    expect(html).toMatch(/ブラジルでレビュー済み|アメリカ合衆国でレビュー済み/);
    const p = parseAmazonReviews('B00CRFBIIY', html);
    if (p.kind !== 'ok') throw new Error('unreadable');
    expect(p.total).toBe(545);
    expect(p.reviews).toHaveLength(8);
    expect(p.reviews.every((r) => r.stars !== null && r.text.length > 0)).toBe(true);
    expect(p.reviews[0]).toMatchObject({
      id: 'R2SN9JTS1MEHN5',
      author: 'Kindleのお客様',
      date: '2026年5月15日',
      stars: 5,
      title: 'たいへん良いお話でした',
      verified: true,
      spoiler: 'none',
    });
    // "あまり書くとネタバレになりますが": the writer's own warning.
    expect(p.reviews.filter((r) => r.spoiler === 'self').map((r) => r.id)).toEqual([
      'R2LLOEALSRF6WR',
    ]);
    expect(p.summary).toMatch(/^お客様はこの作品について/);
    expect(p.aspects?.length).toBeGreaterThan(0);
    // The same page under another product's ASIN: no review is this book's.
    const other = parseAmazonReviews('B000000000', html);
    expect(other.kind === 'ok' && other.reviews.length).toBe(0);
  });

  it('reads an Amazon page with ratings but no review text, and refuses a page without reviews', () => {
    const p = parseAmazonReviews('B00JIJL5RQ', fixture('amazon-B00JIJL5RQ.html'));
    expect(p).toEqual({ kind: 'ok', total: 3, reviews: [], summary: null, aspects: [] });
    expect(parseAmazonReviews('B00JIJL5RQ', '<html>Robot Check</html>').kind).toBe('unreadable');
  });

  it("reads one page of 読書メーター's review list with its flags", () => {
    const body = fixture('bookmeter-11578024.json');
    const raw = JSON.parse(body) as {
      metadata: { count: number };
      resources: { netabare: { netabare: boolean }; content: string }[];
    };
    const p = parseBookmeterReviews(body);
    if (p.kind !== 'ok') throw new Error('unreadable');
    expect(p.total).toBe(raw.metadata.count);
    expect(p.reviews).toHaveLength(raw.resources.filter((r) => r.content.trim()).length);
    expect(p.reviews.filter((r) => r.spoiler === 'flag')).toHaveLength(
      raw.resources.filter((r) => r.netabare?.netabare).length,
    );
    expect(p.reviews.every((r) => typeof r.nice === 'number' && r.author)).toBe(true);
    expect(parseBookmeterReviews('<html>error</html>').kind).toBe('unreadable');
    expect(parseBookmeterReviews('{"error":"x"}').kind).toBe('unreadable');
  });

  it("reads Natively's written reviews with the writer's spoiler parts", () => {
    const p = parseNativelyWrittenReviews(fixture('natively-b4ca9f0024.html'));
    if (p.kind !== 'ok') throw new Error('unreadable');
    expect(p.total).toBe(3);
    expect(p.reviews.map((r) => r.author)).toEqual(['Soreto', 'noname', 'cat']);
    const marked = p.reviews.find((r) => r.spoiler === 'parts')!;
    expect(marked.parts!.some((x) => x.spoiler)).toBe(true);
    expect(marked.parts!.map((x) => x.text).join('')).toBe(marked.text);
    // A heading inside the review stays its own line.
    expect(marked.text.startsWith('感想\n')).toBe(true);
    expect(parseNativelyWrittenReviews('<html></html>').kind).toBe('unreadable');
  });

  it('splits marked spoilers out of a review', () => {
    expect(
      nativelyParts(
        '<p>Before <span class="spoiler spoiler-hidden"><span>the twist</span></span> after.</p>',
      ),
    ).toEqual([
      { text: 'Before ', spoiler: false },
      { text: 'the twist', spoiler: true },
      { text: ' after.', spoiler: false },
    ]);
  });

  it("takes the writer's own ネタバレ as a warning, not ネタバレなし", () => {
    expect(saysSpoiler('ネタバレ注意。犯人は')).toBe(true);
    expect(saysSpoiler('あまり書くとネタバレになりますが')).toBe(true);
    expect(saysSpoiler('ネタバレなしの感想です')).toBe(false);
    expect(saysSpoiler('ネタバレ無しで書きます')).toBe(false);
    expect(saysSpoiler('ネタバレはありません')).toBe(false);
    expect(saysSpoiler('面白かった')).toBe(false);
  });
});

describe('the rules', () => {
  const r = (id: string, nice: number) =>
    ({
      id,
      author: null,
      date: null,
      stars: null,
      nice,
      favorites: null,
      spoiler: 'none',
      title: null,
      text: id,
      parts: null,
      verified: false,
    }) as const;

  it('keeps the most ナイス, equal ones in the order read, one per review', () => {
    const kept = [r('a', 3), r('b', 1)];
    const page = [r('c', 3), r('a', 3), r('d', 9)];
    expect(bestByNice(kept, page, 3).map((x) => x.id)).toEqual(['d', 'a', 'c']);
  });

  it("reads up to the setting's pages, all of them when the list is shorter", () => {
    expect(pagesWanted(27, 1)).toBe(1);
    expect(pagesWanted(27, 10)).toBe(1);
    expect(pagesWanted(100, 1)).toBe(1);
    expect(pagesWanted(100, 3)).toBe(3);
    expect(pagesWanted(100, 10)).toBe(3);
    expect(pagesWanted(17_597, 0)).toBe(440);
    expect(pagesWanted(0, 0)).toBe(1);
  });
});

// ------------------------------------------------------------------ the service

const envs: IndexerEnv[] = [];
const cleanups: { db: Database.Database; dir: string }[] = [];
const stops: (() => void)[] = [];
afterEach(async () => {
  while (stops.length) stops.pop()!();
  while (cleanups.length) {
    const c = cleanups.pop()!;
    c.db.close();
    fs.rmSync(c.dir, { recursive: true, force: true });
  }
  while (envs.length) await envs.pop()!.close();
});

const BASE = Date.UTC(2026, 0, 1);
const BOOKS: FixtureBook[] = [
  { title: 'Alpha', sort: 'Alpha', authors: ['Amy'] },
  { title: 'Beta', sort: 'Beta', authors: ['Bob'] },
  { title: 'Gamma', sort: 'Gamma', authors: ['Kim'] },
];

async function env() {
  const root = new CalibreRoot();
  const lib = root.library('a');
  for (const [i, b] of BOOKS.entries()) {
    await lib.addBook({ timestamp: calibreDate(new Date(BASE + i * 60_000)), ...b });
  }
  const e = makeIndexerEnv(root.dir);
  envs.push(e);
  await e.indexer.start({ timer: false });
  enableLibrary(e.db, 'a');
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
  return { e, id, link };
}

function fetchQueue() {
  const dir = makeTempDir('reviews-queue-');
  const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
  cleanups.push({ db, dir });
  const s = getSettings(db).fetch;
  const sites = Object.fromEntries(
    Object.keys(s.sites).map((k) => [k, { ...s.sites[k], intervalSeconds: 0.25 }]),
  );
  updateSettings(db, { fetch: { ...s, sites } });
  return { q: new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch), db };
}

const answer = (body: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(body)),
  encoding: 'br' as const,
});

/** A 読書メーター page: `n` reviews from `from`, ナイス as given (or the review's number). */
function bmPage(total: number, from: number, n: number, nice = (i: number) => i % 7) {
  return JSON.stringify({
    metadata: { sort: 'read_at', order: 'desc', offset: from, limit: 40, count: total },
    resources: Array.from({ length: n }, (_, k) => ({
      id: from + k + 1,
      content: `感想 ${from + k + 1}`,
      created_at: '2026/11/01',
      nice: { count: nice(from + k) },
      netabare: { netabare: (from + k) % 5 === 0 },
      user: { name: `user${from + k}` },
    })),
  });
}

function setup(
  e: IndexerEnv,
  q: FetchQueue | null,
  opts: { cacheDir?: string | null; natively?: Partial<NativelyLevels>; now?: () => number } = {},
) {
  const dir = makeTempDir('reviews-db-');
  const db = openReviewsDb(path.join(dir, 'reviews.db'));
  cleanups.push({ db, dir });
  const ratings = new StoreRatings({
    db: e.db,
    cacheDir: null,
    queue: () => q,
    log: () => {},
    tickMs: 3_600_000,
  });
  stops.push(() => ratings.stop());
  const reviews = new BookReviews({
    db,
    mainDb: e.db,
    queue: () => q,
    cacheDir: opts.cacheDir ?? null,
    natively: (opts.natively as NativelyLevels) ?? null,
    ratings,
    now: opts.now,
    log: () => {},
  });
  ratings.onPage = (site, id, html, at) => {
    if (site === 'amazon_jp') reviews.amazonPage(id, html, at);
  };
  stops.push(() => reviews.stop());
  return { reviews, ratings, db };
}

/** Answers every queued request with `pages(site, url)` (waits out the sites' pace). */
async function answerAll(
  q: FetchQueue,
  pages: (site: string, url: string) => string,
  status = 200,
): Promise<number> {
  const db = (q as unknown as { db: Database.Database }).db;
  let n = 0;
  await until('every request answered', () => {
    for (const c of q.claim().requests) {
      q.report(c.id, c.leaseToken, answer(pages(c.site, c.url), status));
      n += 1;
    }
    const left = db
      .prepare("SELECT COUNT(*) AS n FROM fetch_requests WHERE state IN ('queued', 'leased')")
      .get() as { n: number };
    return left.n === 0;
  });
  return n;
}

function requests(cdb: Database.Database) {
  return cdb
    .prepare('SELECT site, key, url, accept, priority, state FROM fetch_requests ORDER BY id')
    .all() as {
    site: string;
    key: string;
    url: string;
    accept: string | null;
    priority: number;
    state: string;
  }[];
}

describe('the book page', () => {
  it('reads every source of a book opened with nothing kept, 読書メーター ahead of the cleanup', async () => {
    const { e, id, link } = await env();
    link('Alpha', 'bookmeter', '11578024');
    link('Alpha', 'amazon_jp', 'B00CRFBIIY');
    link('Alpha', 'natively', 'b4ca9f0024');
    const { q, db: cdb } = fetchQueue();
    const asked: string[] = [];
    const { reviews, ratings, db } = setup(e, q, {
      natively: { readNow: (x: string) => void asked.push(x), isWaiting: () => false },
    });

    const first = reviews.forBook(id('Alpha'), true)!;
    expect(first.refreshing).toBe(true);
    expect(first.sources).toEqual({});
    expect(first.ids).toEqual({
      bookmeter: '11578024',
      amazon_jp: 'B00CRFBIIY',
      natively: 'b4ca9f0024',
    });
    expect(asked).toEqual(['b4ca9f0024']);
    expect(requests(cdb).map((r) => [r.site, r.key, r.priority, r.accept])).toEqual([
      ['bookmeter', 'reviews:11578024:0', OPEN_PRIORITY, 'application/json'],
      ['amazon-dp', 'ratings:B00CRFBIIY', OPEN_PRIORITY, null],
    ]);
    expect(requests(cdb)[0].url).toBe(
      'https://bookmeter.com/books/11578024/reviews.json?offset=0&limit=40',
    );
    // Asked again while it waits: nothing new.
    expect(reviews.forBook(id('Alpha'), true)!.refreshing).toBe(true);
    expect(requests(cdb)).toHaveLength(2);

    await answerAll(q, (site) =>
      site === 'bookmeter' ? fixture('bookmeter-11578024.json') : fixture('amazon-B00CRFBIIY.html'),
    );
    expect(reviews.collect()).toBe(1);
    await (ratings as unknown as { collect(): Promise<void> }).collect();
    // Natively's page, as the level's reader passes it on.
    reviews.nativelyPage('b4ca9f0024', fixture('natively-b4ca9f0024.html'), Date.now());

    const a = reviews.forBook(id('Alpha'), true)!;
    expect(a.refreshing).toBe(false);
    const bm = a.sources.bookmeter!;
    expect(bm.state).toBe('ok');
    expect(bm.total).toBe(27);
    expect(bm.pagesRead).toBe(1);
    expect(bm.pagesWanted).toBe(1);
    expect(bm.setting).toBe(1);
    const nices = bm.reviews.map((r) => r.nice!);
    expect([...nices].sort((x, y) => y - x)).toEqual(nices);
    expect(nices[0]).toBe(30);
    expect(a.sources.amazon_jp!.reviews).toHaveLength(8);
    expect(a.sources.amazon_jp!.summary).toMatch(/^お客様は/);
    expect(a.sources.natively!.reviews).toHaveLength(3);
    // The rating was saved by the same read.
    expect(
      e.db.prepare("SELECT count FROM store_ratings WHERE site = 'amazon_jp'").get(),
    ).toBeTruthy();
    // Every answer read was forgotten (the cache doesn't grow).
    const files = (
      cdb.prepare('SELECT cache_file FROM fetch_requests').all() as { cache_file: string | null }[]
    ).filter((r) => r.cache_file && fs.existsSync(r.cache_file));
    expect(files).toEqual([]);
    expect(readSet(db, 'bookmeter', '11578024')!.fails).toBe(0);
  });

  it('reads Amazon from stage 4’s cached page when it has one (no request)', async () => {
    const { e, id, link } = await env();
    link('Alpha', 'amazon_jp', 'B00CRFBIIY');
    const { q, db: cdb } = fetchQueue();
    const cache = makeTempDir('reviews-cache-');
    cleanups.push({ db: { close() {} } as unknown as Database.Database, dir: cache });
    const { stage4CacheFile } = await import('../src/ratings/service');
    const file = path.join(cache, 'cleanup', stage4CacheFile('amazon_jp', 'B00CRFBIIY'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, brotliCompressSync(Buffer.from(fixture('amazon-B00CRFBIIY.html'))));
    const { reviews } = setup(e, q, { cacheDir: cache });
    expect(reviews.forBook(id('Alpha'), true)!.refreshing).toBe(true);
    await until(
      'waiting while !reviews.forBook(id("Alpha"), false)!.sources.amazon_jp',
      () => !!reviews.forBook(id('Alpha'), false)!.sources.amazon_jp,
    );
    expect(reviews.forBook(id('Alpha'), false)!.sources.amazon_jp!.reviews).toHaveLength(8);
    expect(requests(cdb)).toHaveLength(0);
  });

  it("reads up to the setting's pages one at a time, later pages behind the cleanup", async () => {
    const { e, id, link } = await env();
    link('Beta', 'bookmeter', '500');
    const { q, db: cdb } = fetchQueue();
    const { reviews, db } = setup(e, q);
    saveReviewSettings(db, { bookmeterPages: 3 });
    reviews.forBook(id('Beta'), true);
    const pageOf = (url: string) => Number(new URL(url).searchParams.get('offset')) / 40;
    const serve = () =>
      answerAll(q, (_s, url) => {
        const p = pageOf(url);
        return bmPage(110, p * 40, p === 2 ? 30 : 40, (i) => (i === 85 ? 99 : i % 7));
      });
    await serve();
    reviews.collect();
    let set = readSet(db, 'bookmeter', '500')!;
    expect([set.pagesRead, set.pagesWanted, set.readCount]).toEqual([1, 3, 40]);
    expect(requests(cdb).at(-1)).toMatchObject({
      key: 'reviews:500:1',
      priority: BACKGROUND_PRIORITY,
    });
    // The setting changed mid-round: this round keeps its own.
    saveReviewSettings(db, { bookmeterPages: 1 });
    await serve();
    reviews.collect();
    await serve();
    reviews.collect();
    set = readSet(db, 'bookmeter', '500')!;
    expect([set.pagesRead, set.pagesWanted, set.readCount, set.setting]).toEqual([3, 3, 110, 3]);
    expect(requests(cdb)).toHaveLength(3);
    const kept = reviews.forBook(id('Beta'), false)!.sources.bookmeter!.reviews;
    expect(kept).toHaveLength(30);
    // The best of every page: review 86 (page 2) had the most ナイス.
    expect(kept[0]).toMatchObject({ id: '86', nice: 99 });
    expect(kept.filter((r) => r.spoiler === 'flag').length).toBeGreaterThan(0);
  });

  it('a raised setting reads again the books read with less, not those read whole', async () => {
    const { e, id, link } = await env();
    link('Beta', 'bookmeter', '500');
    link('Gamma', 'bookmeter', '600');
    const user = listUsers(e.db)[0].id;
    e.db
      .prepare(
        `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, rev, data,
                                   received_at)
         VALUES (?, 'book-status', ?, ?, 'd', 1, 1, '{"status":"reading"}', 1)`,
      )
      .run(user, id('Beta'), id('Beta'));
    const { q, db: cdb } = fetchQueue();
    const { reviews, db } = setup(e, q);
    reviews.forBook(id('Beta'), true);
    reviews.forBook(id('Gamma'), true);
    await answerAll(q, (_s, url) =>
      url.includes('/500/') ? bmPage(110, 0, 40) : bmPage(12, 0, 12),
    );
    reviews.collect();
    expect(reviews.forBook(id('Beta'), true)!.refreshing).toBe(false);
    expect(reviews.forBook(id('Gamma'), true)!.refreshing).toBe(false);
    const before = requests(cdb).length;

    saveReviewSettings(db, { bookmeterPages: 3 });
    await reviews.aheadRound();
    expect(reviews.progress()).toMatchObject({ listed: 1, fresh: 0 });
    // Beta (40 of 110 read) is asked again behind the cleanup; Gamma (12 of 12) is not.
    // The first round's request rows are put back in line, none added.
    expect(requests(cdb)).toHaveLength(before);
    expect(
      requests(cdb)
        .filter((r) => r.state === 'queued')
        .map((r) => [r.key, r.priority]),
    ).toEqual([['reviews:500:0', BACKGROUND_PRIORITY]]);
    const shown = reviews.forBook(id('Beta'), true)!;
    expect(shown.refreshing).toBe(true);
    expect(shown.sources.bookmeter!.reviews).toHaveLength(30);
    expect(reviews.forBook(id('Gamma'), true)!.refreshing).toBe(false);

    await answerAll(q, (_s, url) => {
      const p = Number(new URL(url).searchParams.get('offset')) / 40;
      return bmPage(110, p * 40, p === 2 ? 30 : 40);
    });
    reviews.collect();
    await answerAll(q, (_s, url) => {
      const p = Number(new URL(url).searchParams.get('offset')) / 40;
      return bmPage(110, p * 40, p === 2 ? 30 : 40);
    });
    reviews.collect();
    await answerAll(q, (_s, url) => {
      const p = Number(new URL(url).searchParams.get('offset')) / 40;
      return bmPage(110, p * 40, p === 2 ? 30 : 40);
    });
    reviews.collect();
    const set = readSet(db, 'bookmeter', '500')!;
    expect([set.pagesRead, set.pagesWanted, set.readCount, set.setting]).toEqual([3, 3, 110, 3]);
    expect(reviews.forBook(id('Beta'), true)!.refreshing).toBe(false);
    expect(reviews.progress()).toMatchObject({ listed: 1, fresh: 1 });
    // Lowered again: what was read stays (nothing asked).
    const n = requests(cdb).length;
    saveReviewSettings(db, { bookmeterPages: 1 });
    await reviews.aheadRound();
    expect(requests(cdb)).toHaveLength(n);
  });

  it('reads old reviews again behind the cleanup, and Read again ahead of it', async () => {
    const { e, id, link } = await env();
    link('Beta', 'bookmeter', '500');
    const { q, db: cdb } = fetchQueue();
    let now = BASE;
    const { reviews } = setup(e, q, { now: () => now });
    reviews.forBook(id('Beta'), true);
    await answerAll(q, () => bmPage(3, 0, 3));
    reviews.collect();
    now += 10 * 86_400_000;
    expect(reviews.forBook(id('Beta'), true)!.refreshing).toBe(false);
    now += 25 * 86_400_000;
    const old = reviews.forBook(id('Beta'), true)!;
    // Shown while read again.
    expect(old.refreshing).toBe(true);
    expect(old.sources.bookmeter!.reviews).toHaveLength(3);
    expect(requests(cdb).at(-1)).toMatchObject({ state: 'queued', priority: BACKGROUND_PRIORITY });
    // Read again: raised ahead of the cleanup.
    reviews.readAgain(id('Beta'));
    expect(requests(cdb).at(-1)).toMatchObject({ state: 'queued', priority: OPEN_PRIORITY });
  });

  it('keeps the last good reviews when a page fails, and records gone pages', async () => {
    const { e, id, link } = await env();
    link('Beta', 'bookmeter', '500');
    link('Gamma', 'bookmeter', '600');
    const { q } = fetchQueue();
    let now = BASE;
    const { reviews, db } = setup(e, q, { now: () => now });
    reviews.forBook(id('Beta'), true);
    await answerAll(q, () => bmPage(3, 0, 3));
    reviews.collect();
    reviews.readAgain(id('Beta'));
    await answerAll(q, () => '<html>maintenance</html>');
    now += 1000;
    reviews.collect();
    const set = readSet(db, 'bookmeter', '500')!;
    expect([set.state, set.fails, set.total]).toEqual(['ok', 1, 3]);
    expect(reviews.forBook(id('Beta'), false)!.sources.bookmeter!.reviews).toHaveLength(3);

    reviews.forBook(id('Gamma'), true);
    await answerAll(q, () => '', 404);
    reviews.collect();
    expect(readSet(db, 'bookmeter', '600')!.state).toBe('gone');
  });
});

describe('read ahead', () => {
  it('reads the books Reading or in a collection behind the cleanup, a few at a time', async () => {
    const { e, id, link } = await env();
    link('Alpha', 'bookmeter', '100');
    link('Beta', 'bookmeter', '200');
    link('Gamma', 'bookmeter', '300');
    const user = listUsers(e.db)[0].id;
    let rev = 1;
    const record = (kind: string, rid: string, bookId: string, data: object) =>
      e.db
        .prepare(
          `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, rev, data,
                                     received_at)
           VALUES (?, ?, ?, ?, 'd', 1, ?, ?, 1)`,
        )
        .run(user, kind, rid, bookId, rev++, JSON.stringify(data));
    record('book-status', id('Alpha'), id('Alpha'), { status: 'reading' });
    record('collection-item', `c1:${id('Beta')}`, id('Beta'), {});
    const { q, db: cdb } = fetchQueue();
    const { reviews, db } = setup(e, q);
    saveReviewSettings(db, { aheadQueued: 1 });
    await reviews.aheadRound();
    expect(requests(cdb).map((r) => [r.key, r.priority])).toEqual([
      [expect.stringMatching(/^reviews:(100|200):0$/), BACKGROUND_PRIORITY],
    ]);
    expect(reviews.progress()).toMatchObject({ aheadOn: true, listed: 2, fresh: 0, waiting: 1 });

    reviews.start();
    const entries = listProgress({ cleanupDb: null, mainDb: null, now: Date.now() });
    expect(entries.find((x) => x.key === 'reviews:ahead')).toMatchObject({
      done: 0,
      total: 2,
      wait: { reason: 'fetch' },
    });
    await answerAll(q, () => bmPage(2, 0, 2));
    reviews.collect();
    await reviews.aheadRound();
    await answerAll(q, () => bmPage(2, 0, 2));
    reviews.collect();
    expect(reviews.progress()).toMatchObject({ listed: 2, fresh: 2, waiting: 0 });
    expect(
      listProgress({ cleanupDb: null, mainDb: null, now: Date.now() }).find(
        (x) => x.key === 'reviews:ahead',
      ),
    ).toBeUndefined();
    // Off: nothing more is asked.
    saveReviewSettings(db, { readAhead: false });
    reviews.readAgain(id('Gamma'));
    const before = requests(cdb).length;
    await reviews.aheadRound();
    expect(requests(cdb)).toHaveLength(before);
  });
});

describe('the routes', () => {
  it('answers a book, 404 for another, and checks the settings', async () => {
    const { e, id, link } = await env();
    link('Alpha', 'bookmeter', '100');
    const { reviews } = setup(e, null);
    const app = express();
    app.use(express.json());
    app.use(createReviewsRouter(reviews));
    app.use(
      (
        err: { status?: number; message: string },
        _req: unknown,
        res: express.Response,
        _n: unknown,
      ) => res.status(err.status ?? 500).json({ error: err.message }),
    );
    const ok = await request(app).get(`/reviews/book/${id('Alpha')}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      sources: {},
      ids: { bookmeter: '100' },
      refreshing: false,
      goodreadsOff: null,
    });
    expect((await request(app).get('/reviews/book/nope')).status).toBe(404);
    expect((await request(app).put('/reviews/settings').send({ bookmeterPages: 4 })).status).toBe(
      400,
    );
    const saved = await request(app).put('/reviews/settings').send({ bookmeterPages: 0 });
    expect(saved.body.settings.bookmeterPages).toBe(0);
    const progress = await request(app).get('/reviews/progress');
    expect(progress.body).toMatchObject({ settings: { bookmeterPages: 0, readAhead: true } });
    expect(
      (
        await request(
          express()
            .use(createReviewsRouter(null))
            .use((err: { status?: number }, _q: unknown, res: express.Response, _n: unknown) =>
              res.status(err.status ?? 500).end(),
            ),
        ).get('/reviews/progress')
      ).status,
    ).toBe(503);
  });
});
