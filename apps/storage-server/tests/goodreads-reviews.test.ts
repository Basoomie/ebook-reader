/**
 * Goodreads part B (2026-12-08, design goodreads-hardcover.md): English books' reviews from
 * Goodreads and Amazon US's "Customers say", the language check and the spoiler rule, reviews.db 3,
 * and "What readers say" for English books. Fixtures cut from real cached pages (reviewer names
 * replaced).
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { ENGLISH_BOOK_SITES_VERSION, FetchQueue } from '../src/cleanup/stage4/queue';
import { listUsers } from '../src/db/users';
import {
  fetchCacheFile,
  OPEN_PRIORITY,
  ROUTINE_PRIORITY,
  StoreRatings,
} from '../src/ratings/service';
import { saveRatingSettings } from '../src/ratings/settings';
import { announcesSpoilers, isEnglish } from '../src/reviews/lang';
import { goodreadsParts, parseAmazonUsSummary, parseGoodreadsReviews } from '../src/reviews/parse';
import { cardKeyOf } from '../src/reviews/readers-say';
import {
  ALL_SPECS,
  BATCH_SPECS,
  BATCH_SPECS_EN,
  cardInputs,
  DIRECT_SPECS,
  DIRECT_SPECS_EN,
  freeReviews,
  READERS_SAY_PROMPT,
} from '../src/reviews/readers-say-specs';
import { migrateReviews, openReviewsDb, REVIEWS_MIGRATIONS } from '../src/reviews/reviews-db';
import { BookReviews } from '../src/reviews/service';
import { saveReviewSettings } from '../src/reviews/settings';
import { readReviews, readSet, writeSet, type StoredReview } from '../src/reviews/store';
import { calibreDate, CalibreRoot } from './helpers/calibre-fixture';
import { enableLibrary, type IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';
import { until } from './helpers/wait';

const FIXTURES = path.join(__dirname, 'fixtures', 'book-reviews');
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const GR = '27221494';

describe('the language check (lang.ts)', () => {
  it('keeps English reviews, short ones too, and leaves other languages out', () => {
    expect(isEnglish('I loved this book and the way it was written.')).toBe(true);
    expect(isEnglish('Meh.')).toBe(true);
    expect(isEnglish('Loved it!')).toBe(true);
    expect(isEnglish('5 stars')).toBe(true);
    expect(isEnglish('Scop cu sens, tati, asta este cheia.')).toBe(false);
    expect(isEnglish('Me encantó este libro, es muy bueno pero largo.')).toBe(false);
    expect(isEnglish('Das Buch ist nicht schlecht, aber ich habe es nicht gemocht.')).toBe(false);
    expect(isEnglish('Libro')).toBe(false);
    expect(isEnglish('とても面白かった')).toBe(false);
    expect(isEnglish('★★★★★')).toBe(false);
    expect(isEnglish('')).toBe(false);
    // Measured on every cached review: short English kept, other languages' words dropped.
    expect(isEnglish("Five stars only because six weren't available.")).toBe(true);
    expect(isEnglish('Starts well, becomes trite, ends delusional.')).toBe(true);
    expect(isEnglish('Bardzo mądre to było')).toBe(false);
    expect(
      isEnglish(
        'Enkelt budskap, relativt god historie for å fortelle budskapet. Ingenting nytt her, men underholdende lesing.',
      ),
    ).toBe(false);
    expect(
      isEnglish(
        'Conclusie: je moet verhalen vertellen om je product of dienst te verkopen. Zover was ik al.',
      ),
    ).toBe(false);
  });

  it('blurs announced spoilers, never the verb, and a denial cancels only its own words', () => {
    for (const t of [
      'Spoiler alert: the butler did it.',
      'Minor spoilers below.',
      'This review will contain spoilers.',
      'SPOILERS: he dies',
      'Great book. *spoiler* she lives',
      'Spoilers ahead!',
      'Contains spoilers for book one.',
      'Beware, spoilers and CAPS LOCK OF FURY AHEAD',
      'Slight spoilers in the second half.',
      'There is gonna be spoilery stuff here.',
      "If you don't want to be spoiled for the ending, stop here.",
    ])
      expect(announcesSpoilers(t), t).toBe(true);
    for (const t of [
      'I would spoil it if I said more.',
      'A spoiled prince learns humility.',
      'No spoilers, but the ending is great.',
      'I will try not to spoil anything.',
      'A spoiler-free review: read it.',
      'Without spoilers: it is wonderful.',
      "My notes below aren't spoilery at all.",
    ])
      expect(announcesSpoilers(t), t).toBe(false);
    // A denial in one place, a warning in another: still blurred.
    expect(announcesSpoilers('No spoilers here. Later on: spoiler alert, she dies.')).toBe(true);
  });
});

describe('the parsers (cut from cached pages)', () => {
  it("reads Goodreads' English reviews in its order, with stars, likes and the writer's warning", () => {
    const r = parseGoodreadsReviews(fixture('goodreads-reviews.html'), GR);
    expect(r.onPage).toBe(5);
    expect(r.set.kind).toBe('ok');
    if (r.set.kind !== 'ok') return;
    expect(r.set.total).toBe(10755);
    // The Romanian review is left out; the order is the page's.
    expect(r.set.reviews.map((x) => x.author)).toEqual([
      'Reader 1',
      'Reader 3',
      'Reader 4',
      'Reader 5',
    ]);
    const [first, warned] = r.set.reviews;
    expect(first).toMatchObject({ stars: 1, favorites: 1240, nice: null, spoiler: 'none' });
    expect(first.date).toBe('2016-05-30');
    expect(first.text).not.toMatch(/<br|&quot;/);
    expect(warned.spoiler).toBe('self');
    expect(r.set.reviews.slice(2).every((x) => x.spoiler === 'none')).toBe(true);
  });

  it("takes Goodreads' own spoiler flag, and refuses another edition's page", () => {
    const flagged = fixture('goodreads-reviews.html').replace(
      '"spoilerStatus":false',
      '"spoilerStatus":true',
    );
    const r = parseGoodreadsReviews(flagged, GR);
    expect(r.set.kind === 'ok' && r.set.reviews[0].spoiler).toBe('flag');
    const other = parseGoodreadsReviews(fixture('goodreads-reviews.html'), '555');
    expect(other.set).toEqual({ kind: 'unreadable', why: 'another book' });
    expect(parseGoodreadsReviews('<html>nothing</html>', GR).set.kind).toBe('unreadable');
  });

  it("blurs the passages the writer marked as spoilers, as Natively's parts", () => {
    const mark = (inner: string) =>
      `<input type="checkbox" class="spoiler__control" aria-label="The following text has been marked spoiler." id="x" /><label aria-hidden="true" class="spoiler" for="x">${inner}</label>`;
    expect(goodreadsParts(`It is great. ${mark('He <i>dies</i> at the end.')} Read it.`)).toEqual([
      { text: 'It is great. ', spoiler: false },
      { text: 'He dies at the end.', spoiler: true },
      { text: ' Read it.', spoiler: false },
    ]);
    // A marked picture only: nothing to blur.
    expect(goodreadsParts(`Lovely book.${mark('<img src="a.jpg">')}`)).toEqual([
      { text: 'Lovely book.', spoiler: false },
    ]);
    const html = fixture('goodreads-reviews.html').replace(
      '"text":"',
      String.raw`"text":"I liked the way the story was told. <input type=\"checkbox\" class=\"spoiler__control\" id=\"y\" /><label aria-hidden=\"true\" class=\"spoiler\" for=\"y\">The butler did it.</label> And then: `,
    );
    const r = parseGoodreadsReviews(html, GR);
    if (r.set.kind !== 'ok') throw new Error('unreadable');
    const first = r.set.reviews[0];
    expect(first.spoiler).toBe('parts');
    expect(first.parts!.filter((p) => p.spoiler).map((p) => p.text)).toEqual([
      'The butler did it.',
    ]);
    expect(first.text).toBe(
      first
        .parts!.map((p) => p.text)
        .join('')
        .trim(),
    );
    // Unmarked reviews keep no parts.
    expect(r.set.reviews.slice(1).every((x) => x.parts === null)).toBe(true);
    // A warning in the unmarked words still blurs the whole review.
    const warned = parseGoodreadsReviews(
      html.replace('I liked the way the story was told.', 'Spoilers ahead!'),
      GR,
    );
    expect(warned.set.kind === 'ok' && warned.set.reviews[0].spoiler).toBe('self');
  });

  it('reads Amazon US’s "Customers say" and its topics, never reviews', () => {
    const r = parseAmazonUsSummary('B000000E01', fixture('amazon-us-summary.html'));
    expect(r.kind).toBe('ok');
    if (r.kind !== 'ok') return;
    expect(r.reviews).toEqual([]);
    expect(r.total).toBe(1959);
    expect(r.summary).toMatch(/^Customers praise the book's/);
    expect(r.aspects).toHaveLength(8);
    expect(r.aspects[0]).toBe('36 customers mention "Paper quality"');
    expect(parseAmazonUsSummary('B000000E01', '<html>Robot check</html>').kind).toBe('unreadable');
  });
});

// ------------------------------------------------------------------ reviews.db 3

describe('reviews.db 3', () => {
  it('keeps every row and lets goodreads and amazon in; deleting a set still deletes its reviews', () => {
    const dir = makeTempDir('reviews-mig-');
    try {
      const db = new Database(path.join(dir, 'reviews.db'));
      db.pragma('foreign_keys = ON');
      // Version 2, with rows of every kind.
      for (const m of REVIEWS_MIGRATIONS.filter((x) => x.version <= 2)) {
        db.exec(m.sql);
        db.pragma(`user_version = ${m.version}`);
      }
      const review = (id: string): StoredReview => ({
        id,
        author: 'a',
        date: '2026/11/01',
        stars: null,
        nice: 3,
        favorites: null,
        spoiler: 'parts',
        title: null,
        text: `t ${id}`,
        parts: [{ text: 'x', spoiler: true }],
        verified: false,
      });
      writeSet(db, 'bookmeter', '1', { state: 'ok', total: 2, setting: 1 }, 5, [
        review('r1'),
        review('r2'),
      ]);
      writeSet(db, 'amazon_jp', 'B1', { state: 'ok', summary: 's', aspects: ['a'] }, 6, [
        review('r3'),
      ]);
      const dump = () => ({
        sets: db.prepare('SELECT * FROM review_sets ORDER BY site, site_id').all(),
        reviews: db.prepare('SELECT * FROM reviews ORDER BY site, site_id, rank').all(),
      });
      const before = dump();
      expect(() => writeSet(db, 'goodreads', 'g', { state: 'ok' }, 1, [])).toThrow(/CHECK/);
      migrateReviews(db);
      expect(db.pragma('user_version', { simple: true })).toBe(3);
      expect(dump()).toEqual(before);
      writeSet(db, 'goodreads', 'g', { state: 'ok' }, 1, [review('g1')]);
      writeSet(db, 'amazon', 'B2', { state: 'ok', summary: 'x' }, 1, []);
      expect(readReviews(db, 'goodreads', 'g')).toHaveLength(1);
      // The child keeps its reference to the renamed parent.
      expect(db.pragma('foreign_key_check')).toEqual([]);
      db.prepare("DELETE FROM review_sets WHERE site = 'bookmeter'").run();
      expect(readReviews(db, 'bookmeter', '1')).toEqual([]);
      expect(readReviews(db, 'amazon_jp', 'B1')).toHaveLength(1);
      const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'reviews'").get() as {
        sql: string;
      };
      expect(sql.sql).toMatch(/REFERENCES "?review_sets"? \(site, site_id\)/);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name LIKE 'review%'",
          )
          .all()
          .map((r) => (r as { name: string }).name)
          .filter((n) => !n.startsWith('sqlite_'))
          .sort(),
      ).toEqual(['review_sets_checked', 'reviews_rank']);
      db.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ------------------------------------------------------------------ the service

const envs: IndexerEnv[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  while (closers.length) closers.pop()!();
  while (envs.length) await envs.pop()!.close();
});

const BASE = Date.UTC(2026, 0, 1);

/** Library a (Japanese): Alpha; library b (English): Echo, Fox. */
async function env() {
  const root = new CalibreRoot();
  let i = 0;
  await root.library('a').addBook({
    title: 'Alpha',
    sort: 'Alpha',
    authors: ['Ja'],
    timestamp: calibreDate(new Date(BASE)),
  });
  const en = root.library('b');
  for (const t of ['Echo', 'Fox'])
    await en.addBook({
      title: t,
      sort: t,
      authors: ['En'],
      timestamp: calibreDate(new Date(BASE + ++i * 60_000)),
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
  return { e, id, link };
}

function fetchQueue() {
  const dir = makeTempDir('gr-reviews-queue-');
  const db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
  closers.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const s = getSettings(db).fetch;
  const sites = Object.fromEntries(
    Object.keys(s.sites).map((k) => [k, { ...s.sites[k], intervalSeconds: 0.25 }]),
  );
  updateSettings(db, { fetch: { ...s, sites } });
  return { q: new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch), db };
}

function cacheWith(files: { file: string; html: string }[]) {
  const dir = makeTempDir('gr-reviews-cache-');
  closers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const f of files) {
    const file = path.join(dir, 'cleanup', f.file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, brotliCompressSync(Buffer.from(f.html)));
    fs.utimesSync(file, new Date(BASE), new Date(BASE));
  }
  return dir;
}

function setup(e: IndexerEnv, q: FetchQueue | null, cacheDir: string | null) {
  const dir = makeTempDir('gr-reviews-db-');
  const db = openReviewsDb(path.join(dir, 'reviews.db'));
  const ratings = new StoreRatings({
    db: e.db,
    cacheDir,
    queue: () => q,
    log: () => {},
    tickMs: 3_600_000,
  });
  const reviews = new BookReviews({
    db,
    mainDb: e.db,
    queue: () => q,
    cacheDir,
    ratings,
    log: () => {},
  });
  ratings.onPage = (site, sid, html, at, merged) => {
    if (site === 'amazon_jp') reviews.amazonPage(sid, html, at);
    else if (site === 'goodreads') reviews.goodreadsPage(sid, html, at, merged);
    else if (site === 'amazon') reviews.amazonUsPage(sid, html, at);
  };
  closers.push(() => {
    reviews.stop();
    ratings.stop();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { reviews, ratings, db };
}

describe('English books', () => {
  it("reads an opened English book's cached Goodreads and Amazon US pages; a Japanese book's ids stay out", async () => {
    const { e, id, link } = await env();
    link('Echo', 'goodreads', GR);
    link('Echo', 'isbn', '9780000000001');
    link('Echo', 'amazon', 'B000000E01');
    // A Japanese book with English ids: never Goodreads or Amazon US (as its rating).
    link('Alpha', 'goodreads', GR);
    link('Alpha', 'amazon', 'B000000E01');
    link('Alpha', 'bookmeter', '11578024');
    const { q, db: cdb } = fetchQueue();
    const cache = cacheWith([
      {
        file: fetchCacheFile('goodreads', 'isbn:9780000000001'),
        html: fixture('goodreads-reviews.html'),
      },
      {
        file: fetchCacheFile('amazon-us-dp', 'dp:B000000E01'),
        html: fixture('amazon-us-summary.html'),
      },
    ]);
    const { reviews, db } = setup(e, q, cache);
    expect(reviews.bookIds(id('Alpha'))).toEqual({ bookmeter: '11578024' });
    expect(reviews.bookIds(id('Echo'))).toEqual({ goodreads: GR, amazon: 'B000000E01' });

    expect(reviews.forBook(id('Echo'), true)!.refreshing).toBe(true);
    await until(
      'both stores answered',
      () => !!readSet(db, 'goodreads', GR) && !!readSet(db, 'amazon', 'B000000E01'),
    );
    const a = reviews.forBook(id('Echo'), false)!;
    expect(a.refreshing).toBe(false);
    expect(a.sources.goodreads!.reviews).toHaveLength(4);
    expect(a.sources.goodreads).toMatchObject({ state: 'ok', total: 10755, checkedAt: BASE });
    expect(a.sources.amazon).toMatchObject({ state: 'ok', total: 1959, reviews: [] });
    expect(a.sources.amazon!.summary).toMatch(/^Customers praise/);
    // From the cached pages only: no request (and none of the English sites while Store ratings
    // don't fetch them).
    expect(
      cdb.prepare("SELECT COUNT(*) n FROM fetch_requests WHERE site <> 'bookmeter'").get(),
    ).toEqual({ n: 0 });
  });

  it("an English book with nothing cached asks the store ratings' page only while they fetch Goodreads", async () => {
    const { e, id, link } = await env();
    link('Fox', 'goodreads', GR);
    const { q, db: cdb } = fetchQueue();
    const { reviews, ratings } = setup(e, q, null);
    saveRatingSettings(e.db, { refresh: true });
    expect(reviews.forBook(id('Fox'), true)!.refreshing).toBe(false);
    expect(cdb.prepare('SELECT COUNT(*) n FROM fetch_requests').get()).toEqual({ n: 0 });

    saveRatingSettings(e.db, { refresh: true, refreshEnglish: true });
    expect(reviews.forBook(id('Fox'), true)!.refreshing).toBe(true);
    const reqs = cdb.prepare('SELECT site, key, priority FROM fetch_requests').all();
    expect(reqs).toEqual([{ site: 'goodreads', key: `ratings:${GR}`, priority: OPEN_PRIORITY }]);
    // One request feeds the rating and the reviews.
    for (let got = 0; got < 1; ) {
      for (const r of q.claim(Date.now(), 0, ENGLISH_BOOK_SITES_VERSION).requests) {
        q.report(r.id, r.leaseToken, {
          status: 200,
          ms: 10,
          error: null,
          body: brotliCompressSync(Buffer.from(fixture('goodreads-reviews.html'))),
          encoding: 'br' as const,
        });
        got += 1;
      }
      if (got < 1) await new Promise((res) => setTimeout(res, 300));
    }
    // The refresher isn't started here: its answers are collected by hand.
    await (ratings as unknown as { collect(): Promise<void> }).collect();
    const a = reviews.forBook(id('Fox'), false)!;
    expect(a.sources.goodreads!.reviews).toHaveLength(4);
    expect(e.db.prepare("SELECT count FROM store_ratings WHERE site = 'goodreads'").get()).toEqual({
      count: expect.any(Number),
    });
  });

  it("reads the page of an id Goodreads merged into another entry of the same book, never another book's", async () => {
    // Live 2026-12-27: asked for 35011549 (Why We Sleep) Goodreads answers with 36294636.
    const page = (asked: string) =>
      fixture('goodreads-reviews.html')
        .replace(
          `getBookByLegacyId({\\"legacyId\\":\\"${GR}`,
          `getBookByLegacyId({\\"legacyId\\":\\"${asked}`,
        )
        .replace(`"legacyId":${GR}`, '"legacyId":36294636');
    const read = async (title: string, html: string) => {
      const { e, id, link } = await env();
      link('Fox', 'goodreads', '35011549');
      e.db.prepare('UPDATE books SET title = ? WHERE id = ?').run(title, id('Fox'));
      const { q } = fetchQueue();
      const { reviews, ratings } = setup(e, q, null);
      saveRatingSettings(e.db, { refresh: true, refreshEnglish: true });
      const book = e.db
        .prepare('SELECT id FROM books WHERE title = ?')
        .pluck()
        .get(title) as string;
      reviews.forBook(book, true);
      const [r] = q.claim(Date.now(), 0, ENGLISH_BOOK_SITES_VERSION).requests;
      q.report(r.id, r.leaseToken, {
        status: 200,
        ms: 10,
        error: null,
        body: brotliCompressSync(Buffer.from(html)),
        encoding: 'br' as const,
      });
      await (ratings as unknown as { collect(): Promise<void> }).collect();
      return {
        reviews: reviews.forBook(book, false)!.sources.goodreads?.reviews.length ?? 0,
        rating: e.db
          .prepare("SELECT state, count FROM store_ratings WHERE site = 'goodreads'")
          .get(),
      };
    };
    expect(await read('Grit', page('35011549'))).toEqual({
      reviews: 4,
      rating: { state: 'ok', count: 149665 },
    });
    const refused = { reviews: 0, rating: { state: 'error', count: null } };
    expect(await read('Another Book', page('35011549'))).toEqual(refused);
    // A page asked for another id: not Goodreads' answer for this one.
    expect(await read('Grit', page('777'))).toEqual(refused);
  });

  it("finds a saved id's page asked by another ISBN, as its rating does, on open and read ahead", async () => {
    const { e, id, link } = await env();
    link('Echo', 'goodreads', GR);
    link('Echo', 'isbn', '9780000000001');
    link('Fox', 'goodreads', '555');
    const title = e.db.prepare('UPDATE books SET title = ? WHERE id = ?');
    title.run('Grit', id('Echo'));
    const { q, db: cdb } = fetchQueue();
    // The page is under an ISBN the book doesn't carry (2026-12-26: Protocols had a rating from
    // such a page and no reviews).
    const cache = cacheWith([
      {
        file: fetchCacheFile('goodreads', 'isbn:9781501111105'),
        html: fixture('goodreads-reviews.html'),
      },
    ]);
    const opened = setup(e, q, cache);
    const first = opened.reviews.forBook(id('Echo'), true)!;
    expect(first).toMatchObject({ refreshing: true, goodreadsOff: 'switch' });
    await until('the page read', () => !!readSet(opened.db, 'goodreads', GR));
    expect(readReviews(opened.db, 'goodreads', GR)).toHaveLength(4);
    // A book with no page anywhere: nothing read, nothing asked, and the answer says why.
    opened.reviews.forBook(id('Fox'), true);
    await until('looked for', () => !opened.reviews.isReading('goodreads', '555'));
    expect(opened.reviews.forBook(id('Fox'), false)).toMatchObject({
      sources: {},
      refreshing: false,
      goodreadsOff: 'switch',
    });

    // Read ahead, with Goodreads off: the saved page is read all the same.
    const ahead = setup(e, q, cache);
    const user = listUsers(e.db)[0].id;
    e.db
      .prepare(
        `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, rev, data,
                                   received_at)
         VALUES (?, 'book-status', ?, ?, 'd', 1, 1, '{"status":"reading"}', 1)`,
      )
      .run(user, id('Echo'), id('Echo'));
    saveReviewSettings(ahead.db, { readAhead: false, readAheadEnglish: true });
    await ahead.reviews.aheadRound();
    expect(ahead.reviews.progress()).toMatchObject({
      listedEnglish: 1,
      goodreadsOff: 'switch',
    });
    expect(readReviews(ahead.db, 'goodreads', GR)).toHaveLength(4);
    expect(cdb.prepare('SELECT COUNT(*) n FROM fetch_requests').get()).toEqual({ n: 0 });
  });

  it('reads ahead English books behind the cleanup only when switched on and Goodreads is fetched', async () => {
    const { e, id, link } = await env();
    link('Echo', 'goodreads', GR);
    link('Alpha', 'goodreads', '999');
    const { q, db: cdb } = fetchQueue();
    const { reviews } = setup(e, q, null);
    const user = listUsers(e.db)[0].id;
    for (const b of ['Echo', 'Alpha'])
      e.db
        .prepare(
          `INSERT INTO sync_records (user_id, kind, id, book_id, device_id, updated_at, rev, data,
                                     received_at)
           VALUES (?, 'book-status', ?, ?, 'd', 1, ?, '{"status":"reading"}', 1)`,
        )
        .run(user, id(b), id(b), b === 'Echo' ? 1 : 2);
    saveReviewSettings(reviews.db, { readAhead: false });
    const english = () =>
      cdb.prepare("SELECT key, priority FROM fetch_requests WHERE site = 'goodreads'").all();
    // Off (the default after deploy): nothing.
    await reviews.aheadRound();
    expect(english()).toEqual([]);
    expect(reviews.progress()).toMatchObject({ aheadEnglishOn: false });
    // On, while Store ratings don't fetch Goodreads: still nothing.
    reviews.saveSettings({ readAheadEnglish: true });
    await reviews.aheadRound();
    expect(english()).toEqual([]);
    saveRatingSettings(e.db, { refresh: true, refreshEnglish: true });
    await reviews.aheadRound();
    // Echo's id only (Alpha is Japanese), behind the cleanup, not the book page's.
    expect(english()).toEqual([{ key: `ratings:${GR}`, priority: ROUTINE_PRIORITY }]);
    expect(
      e.db.prepare("SELECT urgent FROM store_rating_requests WHERE site = 'goodreads'").all(),
    ).toEqual([{ urgent: 0 }]);
    expect(reviews.isReading('goodreads', GR)).toBe(false);
    expect(reviews.progress()).toMatchObject({
      aheadEnglishOn: true,
      listedEnglish: 1,
      freshEnglish: 0,
      goodreadsOff: null,
    });
    // Answered with a page that gives no reviews (a failed fetch): not asked again within a day.
    e.db.prepare('DELETE FROM store_rating_requests').run();
    cdb.prepare('DELETE FROM fetch_requests').run();
    e.db
      .prepare(
        "INSERT INTO store_ratings (site, site_id, state, checked_at) VALUES ('goodreads', ?, 'error', ?)",
      )
      .run(GR, Date.now());
    await reviews.aheadRound();
    expect(english()).toEqual([]);
  });
});

// ------------------------------------------------------------------ What readers say

describe('What readers say for English books', () => {
  const r = (id: string, spoiler: StoredReview['spoiler'] = 'none'): StoredReview => ({
    id,
    author: 'x',
    date: null,
    stars: 4,
    nice: null,
    favorites: 3,
    spoiler,
    title: null,
    text: `text ${id}`,
    parts: null,
    verified: false,
  });

  it("counts Goodreads' spoiler-free reviews toward the minimum, numbered G…", () => {
    const sets = {
      goodreads: [r('a'), r('b', 'flag'), r('c', 'self'), ...'defghijk'.split('').map((x) => r(x))],
    };
    const free = freeReviews(sets);
    expect(free.map((x) => x.id)).toEqual(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9']);
    const ci = cardInputs(free, { minReviews: 8, minBookmeter: 5, minLearners: 2 });
    expect(ci.main).toBe(true);
    expect(ci.reviews).toHaveLength(9);
    expect(
      cardInputs(free.slice(0, 7), { minReviews: 8, minBookmeter: 5, minLearners: 2 }).main,
    ).toBe(false);
  });

  it("a Japanese book's card key, stages and prompts are as before; English cards ask their own", () => {
    expect(cardKeyOf({ bookmeter: '1', amazon_jp: 'B', natively: 'n' })).toBe(
      'bookmeter:1|amazon_jp:B|natively:n',
    );
    expect(cardKeyOf({ goodreads: GR })).toBe(`goodreads:${GR}`);
    expect([DIRECT_SPECS.write.stage, BATCH_SPECS.check.stage]).toEqual(['rs.write', 'rs.check.b']);
    expect(DIRECT_SPECS.write.promptVersion).toBe(READERS_SAY_PROMPT);
    expect(DIRECT_SPECS.write.system).toMatch(/読書メーター \(B…\)/);
    expect([DIRECT_SPECS_EN.write.stage, BATCH_SPECS_EN.check.stage]).toEqual([
      'rs.write.en',
      'rs.check.b.en',
    ]);
    expect(DIRECT_SPECS_EN.write.promptVersion).toBe('rs2en');
    expect(DIRECT_SPECS_EN.write.system).toMatch(/Goodreads \(G…\)/);
    expect(DIRECT_SPECS_EN.write.system).not.toMatch(/読書メーター/);
    expect(DIRECT_SPECS_EN.check.system).toMatch(/\(ids G…, N…\)/);
    expect(DIRECT_SPECS_EN.check.system).toMatch(/\(many, most, some, a few…\)/);
    // Rewrite and translate are shared.
    expect(DIRECT_SPECS_EN.rewrite.stage).toBe(DIRECT_SPECS.rewrite.stage);
    const stages = ALL_SPECS.map((s) => s.stage);
    expect(new Set(stages).size).toBe(stages.length);
    expect(stages).toEqual(expect.arrayContaining(['rs.write.en', 'rs.write.b.en']));
  });
});
