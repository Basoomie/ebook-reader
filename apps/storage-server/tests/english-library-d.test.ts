/**
 * English books part D: stage 4's English sources and rules (Preview only). The rule set, the
 * requests (part B's addresses), the follow-ups, the changes against Calibre, the gate, and the
 * whole pass through the real fetch queue with a stand-in fetcher.
 */
import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import {
  EN_RULES,
  JA_RULES,
  LANGUAGE_STAGES,
  hasArrivalStage,
  hasStage,
  partialRulesNote,
} from '../src/cleanup/lang/rules';
import { getSettings, updateSettings, EN_STAGE4_GATE_FIELDS } from '../src/cleanup/settings';
import { FetchQueue, ENGLISH_BOOK_SITES_VERSION } from '../src/cleanup/stage4/queue';
import { classifyResponse } from '../src/cleanup/stage4/challenge';
import { setStageMode, getStage } from '../src/cleanup/stages';
import { saveEvidence, EVIDENCE_VERSION } from '../src/cleanup/stage2';
import {
  EnStage4,
  changesOf,
  firstSteps,
  followUps,
  parseSteps,
  requestOf,
} from '../src/cleanup/stage4/en/analysis';
import { EN_STAGE4_FIELDS, type EnDecisions } from '../src/cleanup/stage4/en/rules';
import { judgeField, verdictsEn4 } from '../src/cleanup/stage4/en/gate';
import { englishInputs } from '../src/cleanup/stage4/en/inputs';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import { LibraryFixture } from './helpers/calibre-fixture';
import { addStage2Tables, setStage2Fields } from './helpers/stage2-fixture';
import { makeTempDir } from './helpers/spawn-server';

const answer = (s: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(s)),
  encoding: 'br' as const,
});

describe('English books part D: the rule set', () => {
  it('runs stage 4 for English as Preview only, never in the new arrivals', () => {
    expect(JA_RULES.stages).toEqual(LANGUAGE_STAGES);
    expect(JA_RULES.stage4).toBe('ja');
    expect(JA_RULES.previewOnly).toEqual([]);
    expect(JA_RULES.arrivalStages).toEqual(LANGUAGE_STAGES);
    expect(EN_RULES.stages).toEqual([2, 3, 4]);
    expect(EN_RULES.stage4).toBe('en');
    expect(EN_RULES.previewOnly).toEqual([4]);
    expect(hasStage(EN_RULES, 4)).toBe(true);
    expect(hasArrivalStage(EN_RULES, 4)).toBe(false);
    expect(hasArrivalStage(EN_RULES, 3)).toBe(true);
    for (const s of LANGUAGE_STAGES) expect(hasArrivalStage(JA_RULES, s)).toBe(true);
    expect(partialRulesNote('en', EN_RULES)).toBe(
      'The cleanup has no rules for stage 5 of English books yet: only stages 1, 2, 3 and 4 (stage 4 as Preview only), new arrivals and the safety checks run in this library',
    );
  });

  it('keeps the gate fields of the settings and the rules equal', () => {
    expect([...EN_STAGE4_GATE_FIELDS]).toEqual([...EN_STAGE4_FIELDS]);
  });

  it("sees amazon.com's challenge page, only on Amazon US's sites", () => {
    const page = Buffer.from(
      '<html><form action="/errors_page/validateCaptcha" method="get"></form></html>',
    );
    expect(classifyResponse('amazon-us-dp', 200, page)).toBe('challenge');
    expect(classifyResponse('amazon-us-search', 200, page)).toBe('challenge');
    expect(classifyResponse('openlibrary', 200, page)).toBe('ok');
  });
});

describe('English books part D: the requests', () => {
  const inputs = englishInputs({
    book: {
      calibreId: 1,
      uuid: 'u',
      title: 'The Way of Kings',
      titleSort: null,
      authors: ['Brandon Sanderson'],
      authorSort: null,
      tags: [],
      hasCover: false,
      path: '',
      filePath: null,
      lastModified: null,
      identifiers: {},
      publisher: null,
      languages: ['eng'],
      illustrators: null,
    },
    file: null,
    sourceName: null,
    series: null,
  });

  it('asks part B’s addresses', () => {
    expect(requestOf('ol-isbn:9780765326355', inputs, 0)?.url).toBe(
      'https://openlibrary.org/isbn/9780765326355.json',
    );
    expect(requestOf('ol-a:/authors/OL1394865A', inputs, 0)?.url).toBe(
      'https://openlibrary.org/authors/OL1394865A.json',
    );
    expect(requestOf('gr-isbn:9780765326355', inputs, 0)?.url).toBe(
      'https://www.goodreads.com/book/isbn/9780765326355',
    );
    expect(requestOf('gb-isbn:9780765326355', inputs, 0)?.url).toBe(
      'https://books.google.com/books?vid=ISBN9780765326355&hl=en',
    );
    expect(requestOf('amz-dp:B003P2WO5E', inputs, 0)).toMatchObject({
      site: 'amazon-us-dp',
      url: 'https://www.amazon.com/dp/B003P2WO5E',
    });
    expect(requestOf('amz-s', inputs, 0)).toMatchObject({
      site: 'amazon-us-search',
      url: 'https://www.amazon.com/s?k=The+Way+of+Kings+Brandon+Sanderson&i=digital-text',
    });
    expect(requestOf('ol-s', inputs, 0)?.url).toBe(
      'https://openlibrary.org/search.json?q=The+Way+of+Kings+Brandon+Sanderson&fields=*&limit=5',
    );
  });

  it('asks Open Library’s search only without an ISBN, and the light novels’ sites only for light novels', () => {
    expect(firstSteps(inputs)).toEqual(['amz-s', 'ol-s']);
    const withIsbn = { ...inputs, isbns: ['9780765326355'] };
    expect(firstSteps(withIsbn)).toEqual([
      'ol-isbn:9780765326355',
      'gr-isbn:9780765326355',
      'gb-isbn:9780765326355',
      'amz-s',
    ]);
    expect(firstSteps({ ...inputs, lightNovel: true })).toContain('rdb');
    expect(firstSteps({ ...inputs, lightNovel: true })).not.toContain('jn-cat:0');
  });

  it('follows up with Open Library’s authors and the search’s Kindle page', () => {
    const ol = JSON.stringify({
      title: 'The Way of Kings',
      authors: [{ key: '/authors/OL1394865A' }],
      isbn_13: ['9780765326355'],
    });
    const search =
      '<div data-component-type="s-search-result"><a href="/dp/B003P2WO5E">x</a><h2 aria-label="The Way of Kings (The Stormlight Archive, Book 1)"></h2><span class="a-size-base">by </span><a>Brandon Sanderson</a><span class="a-letter-space"></span></div>';
    const answers = [
      { step: 'ol-isbn:9780765326355', state: 'done', body: ol, url: '' },
      { step: 'amz-s', state: 'done', body: search, url: '' },
    ];
    const parsed = parseSteps(answers, inputs.facts);
    expect(followUps(answers, parsed, inputs.facts, new Set(answers.map((a) => a.step)))).toEqual([
      'ol-a:/authors/OL1394865A',
      'amz-dp:B003P2WO5E',
    ]);
  });
});

describe('English books part D: the changes and the gate', () => {
  const d: EnDecisions = {
    title: { title: 'The Way of Kings', from: 'goodreads' },
    authors: { authors: ['Brandon Sanderson'], from: 'goodreads' },
    series: { name: 'The Stormlight Archive', number: 1, from: 'amazon-dp' },
    isbn: { isbn: '9780765326355', from: 'goodreads' },
    publisher: { publisher: 'Tor Books', from: 'goodreads' },
    asin: { asin: 'B003P2WO5E', from: 'amazon-dp' },
    goodreads: { id: '7235533', work: '8134945' },
  };
  const now = {
    title: 'The Way of Kings',
    authors: ['Brandon Sanderson'],
    series: null,
    seriesIndex: null,
    publisher: null,
    identifiers: { isbn: '9780765365279' },
  };

  it('sends a different id to review, never a publisher; a field that is yours never', () => {
    const c = changesOf(d, now, new Set());
    expect(c.map((x) => [x.field, x.review])).toEqual([
      ['series', false],
      ['isbn', true],
      ['asin', false],
      ['goodreads', false],
    ]);
    expect(changesOf(d, now, new Set(['series', 'identifiers'])).map((x) => x.field)).toEqual([
      'isbn',
      'asin',
      'goodreads',
    ]);
    // The same ISBN written as an ISBN-10 is no change.
    const ten = { ...now, identifiers: { isbn: '0765326353' } };
    expect(changesOf(d, ten, new Set()).map((x) => x.field)).not.toContain('isbn');
  });

  it('judges a field against its label, leaving out what the label leaves open', () => {
    const label = {
      id: 'B1',
      half: 'build' as const,
      title: 'The Way of Kings',
      authors: ['Brandon Sanderson'],
      series: 'The Stormlight Archive',
      number: '1',
      publisher: 'Tor',
      isbn_ebook: ['9781429992800'],
      isbn_print: ['9780765326355'],
      kindle_asin: 'B003P2WO5E',
      goodreads: '7235533',
      todo: ['publisher'],
    };
    expect(judgeField('series', d, label)?.right).toBe(true);
    expect(judgeField('isbn', d, label)?.right).toBe(true);
    expect(judgeField('asin', d, label)?.right).toBe(true);
    expect(judgeField('goodreads', d, label)?.right).toBe(true);
    expect(judgeField('publisher', d, label)).toBeNull();
    expect(judgeField('series', d, { ...label, series: null, number: null })?.right).toBe(false);
    // Another edition of the same work on Goodreads, another listing of the same Kindle edition.
    const other = { ...label, goodreads: '1', kindle_asin: 'B000000000' };
    expect(judgeField('goodreads', d, other)?.right).toBe(false);
    expect(judgeField('goodreads', d, { ...other, goodreads_alt: ['7235533'] })?.right).toBe(true);
    expect(judgeField('asin', d, other)?.right).toBe(false);
    expect(judgeField('asin', d, { ...other, kindle_asin_alt: ['B003P2WO5E'] })?.right).toBe(true);
  });

  it('pauses the publisher always and a field below its bar or with too few books', () => {
    const s = getSettings(openCleanupDatabase(':memory:'));
    const v = verdictsEn4(
      {
        title: { n: 30, applied: 30, right: 30, percent: 100 },
        authors: { n: 30, applied: 30, right: 27, percent: 90 },
        series: { n: 5, applied: 5, right: 5, percent: 100 },
        publisher: { n: 30, applied: 30, right: 30, percent: 100 },
      },
      s,
    );
    expect(v.title?.ok).toBe(true);
    expect(v.authors?.ok).toBe(false);
    expect(v.series?.ok).toBe(false);
    expect(v.publisher?.ok).toBe(false);
  });
});

describe('English books part D: the pass', () => {
  const LIB = 'english-library';
  let dir: string;
  let db: Database.Database;
  let q: FetchQueue;
  let lib: LibraryFixture;
  let clock = 1_000_000;
  const tick = () => (clock += 60_000);

  beforeEach(async () => {
    dir = makeTempDir('en4-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    const s = getSettings(db).fetch;
    const fast = { enabled: true, intervalSeconds: 0.25, inFlight: 4 };
    updateSettings(db, {
      fetch: {
        ...s,
        sites: {
          ...s.sites,
          'amazon-us-search': fast,
          'amazon-us-dp': fast,
          goodreads: fast,
          openlibrary: fast,
          'googlebooks-en': fast,
        },
      },
    });
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    lib = new LibraryFixture(path.join(dir, 'calibre'), 'lib-uuid');
    lib.init();
    addStage2Tables(lib);
    const id = await lib.addBook({
      uuid: 'u1',
      title: 'The Way of Kings',
      authors: ['Brandon Sanderson'],
      cover: 'none',
    });
    setStage2Fields(lib, id, { languages: ['eng'] });
    saveEvidence(db, LIB, 'u1', {
      v: EVIDENCE_VERSION,
      path: 'x.epub',
      size: 1,
      mtimeMs: 1,
      file: {
        title: 'The Way of Kings',
        creators: [{ name: 'Brandon Sanderson', role: 'aut', fileAs: null }],
        publishers: ['Tor'],
        languages: ['en'],
        identifiers: ['isbn:9780765326355'],
        asin: null,
        cover: null,
      },
      error: null,
      cover: null,
      readAt: 1,
    } as never);
    setStageMode(db, LIB, 4, 'analyse');
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const pages: Record<string, string> = {
    'https://openlibrary.org/isbn/9780765326355.json': JSON.stringify({
      title: 'The Way of Kings',
      authors: [{ key: '/authors/OL1394865A' }],
      publishers: ['Tor'],
      isbn_13: ['9780765326355'],
    }),
    'https://openlibrary.org/authors/OL1394865A.json': JSON.stringify({
      key: '/authors/OL1394865A',
      name: 'Brandon Sanderson',
    }),
    'https://www.amazon.com/s?k=The+Way+of+Kings+Brandon+Sanderson&i=digital-text':
      '<div data-component-type="s-search-result"><a href="/dp/B003P2WO5E">x</a><h2 aria-label="The Way of Kings (The Stormlight Archive, Book 1)"></h2><span class="a-size-base">by </span><a>Brandon Sanderson</a><span class="a-letter-space"></span></div>',
    'https://www.amazon.com/dp/B003P2WO5E':
      '<span id="productTitle">The Way of Kings (The Stormlight Archive, Book 1)</span><div id="bylineInfo"><a class="a-link-normal">Brandon Sanderson</a> <span>(Author)</span></div><div id="rpi-attribute-book_details-series"><span>Book 1 of 5</span><a><span>The Stormlight Archive</span></a></div>',
  };

  /** The stand-in fetcher: answers every queued request by its address (404 when unknown). */
  const fetchAll = () => {
    for (let i = 0; i < 50; i++) {
      const got = q.claim(tick(), 0, ENGLISH_BOOK_SITES_VERSION).requests;
      if (!got.length) return;
      for (const c of got) {
        const body = pages[c.url];
        q.report(c.id, c.leaseToken, body ? answer(body) : answer('not found', 404), clock);
      }
    }
  };

  const pass = () =>
    new EnStage4({
      db,
      queue: q,
      libraryId: LIB,
      snapshotFile: () => lib.dbFile,
      settings: () => getSettings(db).en4,
      labelsFile: () => null,
    });

  it('looks a book up, follows up, decides and records its changes, never in Calibre', async () => {
    const before = fs.readFileSync(lib.dbFile);
    const p = pass();
    for (let i = 0; i < 30; i++) {
      if (await p.step(() => false)) break;
      fetchAll();
    }
    const prog = p.progress()!;
    expect(prog.phase).toBe('done');
    expect(prog.decided).toBe(1);
    const r = p.bookResult('u1')!;
    expect(r.decisions?.series).toEqual({
      name: 'The Stormlight Archive',
      number: 1,
      from: 'amazon-dp',
    });
    // Amazon's page names none of the file's ISBNs: its Kindle id is no proof of this edition.
    expect(r.decisions?.asin ?? null).toBeNull();
    expect(r.changes.map((c) => c.field)).toContain('series');
    // Only the pass's own requests, asked once each, none with a waiter.
    const steps = db
      .prepare('SELECT step FROM en4_requests WHERE library_id = ? ORDER BY step')
      .all(LIB)
      .map((x) => (x as { step: string }).step);
    expect(steps).toEqual([
      'amz-dp:B003P2WO5E',
      'amz-s',
      'gb-isbn:9780765326355',
      'gr-isbn:9780765326355',
      'ol-a:/authors/OL1394865A',
      'ol-isbn:9780765326355',
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM fetch_waiters').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
    expect(fs.readFileSync(lib.dbFile).equals(before)).toBe(true);
    // Deciding again asks nothing again.
    const asked = (db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n;
    p.restart();
    for (let i = 0; i < 10; i++) if (await p.step(() => false)) break;
    expect(p.progress()!.phase).toBe('done');
    expect((db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n).toBe(
      asked,
    );
  });

  it('waits while Amazon US refuses, without failing', async () => {
    const p = pass();
    await p.step(() => false);
    await p.step(() => false);
    const got = q.claim(tick(), 0, ENGLISH_BOOK_SITES_VERSION).requests;
    for (const c of got)
      q.report(
        c.id,
        c.leaseToken,
        c.url.includes('amazon.com')
          ? answer('<form action="/errors_page/validateCaptcha"></form>')
          : answer(pages[c.url] ?? 'nf', pages[c.url] ? 200 : 404),
        clock,
      );
    await p.step(() => false);
    expect(p.progress()!.phase).toBe('lookups');
    expect(p.waitingOnFetcher()).toBe(true);
    expect(getStage(db, LIB, 4).state).not.toBe('failed');
    expect(listFieldPauses(db, LIB, 4)).toEqual([]);
  });

  it('never claims the English sites for an older fetcher or another slot', () => {
    q.enqueue({ site: 'openlibrary', key: 'k', url: 'https://openlibrary.org/x.json' }, null);
    expect(q.claim(tick(), 0, '1.9.1').requests).toEqual([]);
    expect(q.claim(tick(), 1, ENGLISH_BOOK_SITES_VERSION).requests).toEqual([]);
    expect(q.claim(tick(), 0, ENGLISH_BOOK_SITES_VERSION).requests).toHaveLength(1);
  });
});
