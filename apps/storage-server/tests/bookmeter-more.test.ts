/**
 * More Bookmeter coverage, step 2: the whole-title parser, acceptBookmeter's two tiers, and the
 * pass over the stored answers (stage4/bookmeter-more.ts) on a real cleanup.db and fetch queue
 * with a stand-in stage 4 (its decisions) and a stand-in AI runner: every phase, resuming after a
 * restart, Q1 then Q2, add-only proposals that never touch a user field, the spot check's gate
 * before On, the write through stage 4's planner, and the queries' plans.
 */
import type Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLEANUP_SCHEMA_VERSION, openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import type { BookmeterFacts, Stage4Analysis } from '../src/cleanup/stage4/analysis';
import {
  BookmeterMore,
  addedIds,
  bookmeterAnalysisId,
  bookmeterNewRunId,
  bookmeterBar,
  emptyBmProgress,
  spotShares,
  LIST_RULES,
} from '../src/cleanup/stage4/bookmeter-more';
import { pagesFar, pagesUnknown } from '../src/cleanup/stage4/bookmeter-pages';
import {
  BM_PROOF_APPROVED_VERSION,
  BM_PROOF_RULES_VERSION,
} from '../src/cleanup/stage4/bookmeter-proof';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import {
  acceptBookmeter,
  bookmeterSearchUrl,
  parseBookmeterSearch,
  WHOLE_TITLE_REASON,
  type BookmeterHit,
} from '../src/cleanup/stage4/store-links';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'lib1';
const T0 = Date.UTC(2026, 10, 23, 12, 0, 0);

/** A Bookmeter search answer: the list cuts each title, the cover keeps the whole one. */
function searchPage(items: { id: string; whole: string; authors: string[] }[]): string {
  const cut = (t: string) => ([...t].length > 22 ? [...t].slice(0, 22).join('') + '…' : t);
  return (
    '<ul class="books">' +
    items
      .map(
        (b) =>
          `<li class="group__book"><div class="book__thumbnail"><div class="thumbnail__cover"><a href="/books/${b.id}"><img alt="${b.whole.replace(/&/g, '&amp;')}" class="cover__image" src="x" /></a></div></div>` +
          `<div class="detail__title"><a href="/books/${b.id}">${cut(b.whole)}</a></div>` +
          `<ul class="detail__authors">${b.authors.map((a) => `<li><a href="/a">${a}</a></li>`).join('')}</ul>` +
          `<div class="detail__page">200</div></li>`,
      )
      .join('') +
    '</ul>'
  );
}

const storesJson = (isbn: string) =>
  JSON.stringify({
    resources: [
      { alphabet_name: 'kinokuniya', url: `https://www.kinokuniya.co.jp/f/dsg-08-${isbn}` },
      { alphabet_name: 'honto', url: 'https://honto.jp/ebook/pd_12345.html' },
    ],
  });

const answer = (s: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(s)),
  encoding: 'br' as const,
});

interface Book {
  uuid: string;
  id: number;
  title: string;
  authors: string[];
  ids?: Record<string, string>;
  /** Calibre's tags (the same-title rule reads the book's kind from them). */
  tags?: string[];
  kind?: string;
  fmt?: string;
  series?: string | null;
  hits: BookmeterHit[] | undefined;
  /** The book's own store titles (the candidates' question). */
  storeTitles?: string[];
  /** The search's query (stage 4's: the file's title); the decided title when not given. */
  query?: string;
  accepted?: { id: string; reason: string } | null;
  /** What stage 4's asking again found (bookmeter-reask.ts). */
  reask?: unknown;
  search: number | null;
  labeled?: boolean;
}

/** Stage 4 as the pass reads it: each book's decided values and stored answer. */
function standIn(books: Map<string, Book>): Stage4Analysis {
  const facts = (uuid: string): BookmeterFacts | null => {
    const b = books.get(uuid);
    if (!b) return null;
    return {
      book: {
        calibreId: b.id,
        uuid: b.uuid,
        title: b.title,
        authors: b.authors,
        tags: b.tags ?? [],
        identifiers: b.ids ?? {},
      } as never,
      input: {
        title: b.title,
        authors: b.authors,
        own: [b.title],
        chosen: {
          series: b.series ?? null,
          ix: null,
          fmt: b.fmt ?? 'light novel',
          calTitle: b.title,
          opfTitle: b.title,
        },
      },
      kind: b.kind ?? 'full',
      queryTitle: b.query ?? b.title,
      bookmeter: { hits: b.hits, accepted: b.accepted ?? null, reask: b.reask } as never,
      searchRequest: b.search,
      storeTitles: b.storeTitles ?? [],
      asin: null,
    };
  };
  return {
    loadSnapshot: () => undefined,
    bookmeterFacts: (_lib: string, uuid: string) => facts(uuid),
    snapshotBook: (_lib: string, uuid: string) => facts(uuid)?.book ?? null,
    nativelyId: (_asin: string | null, isbn: string | null) =>
      isbn === '9784000000001' ? 'nat1' : null,
    heldElsewhere: () => () => false,
    calibreExtras: (_lib: string, id: number) => ({
      series: [...books.values()].find((b) => b.id === id)?.series ?? null,
    }),
    seriesMates: (_lib: string, id: number) => {
      const series = [...books.values()].find((b) => b.id === id)?.series;
      return series
        ? [...books.values()].filter((b) => b.series === series).map((b) => b.uuid)
        : [];
    },
    // Another volume or the other kind of edition (wrong-volume/kind.ts): none here.
    refusesId: () => () => false,
  } as unknown as Stage4Analysis;
}

/** The AI runner as the pass uses it: answers set per item, asked once. */
class FakeRunner {
  answers = new Map<string, { primary: string; secondary: string }>();
  asked = new Set<string>();
  queued = new Set<string>();
  /** The evidence each item was asked with, and by which question. */
  evidence = new Map<string, { stage: string; evidence: unknown }>();
  putItems(spec: { stage: string }, items: { key: string; evidence: unknown }[]): number {
    for (const i of items) {
      this.queued.add(i.key);
      this.asked.delete(i.key);
      this.evidence.set(i.key, { stage: spec.stage, evidence: i.evidence });
    }
    return items.length;
  }
  enqueue(): number {
    return 0;
  }
  pending(): number {
    return [...this.queued].filter((k) => !this.asked.has(k)).length;
  }
  async step(): Promise<{ pending: number; wait: null; sent: number; answered: number }> {
    const n = this.pending();
    for (const k of this.queued) this.asked.add(k);
    return { pending: 0, wait: null, sent: n, answered: n };
  }
  counts() {
    return { queued: 0, sent: 0, answered: this.asked.size * 2, blocked: 0, invalid: 0, failed: 0 };
  }
  answerOf(spec: { stage: string }, role: 'primary' | 'secondary', key: string) {
    const a = this.answers.get(key);
    if (!a || !this.asked.has(key)) return null;
    // The candidates' question answers with a result's id.
    if (spec.stage === 'bookmeter-near2')
      return { model: role, state: 'answered', answer: { match: a[role], reason: 'r' } };
    return { model: role, state: 'answered', answer: { same_book: a[role], reason: 'r' } };
  }
}

describe('More Bookmeter coverage: the parser and acceptBookmeter', () => {
  it('reads the whole title from the cover and keeps the list text', () => {
    const [h] = parseBookmeterSearch(
      searchPage([
        {
          id: '5283950',
          whole: '子ひつじは迷わない 贈るひつじが6ぴき (角川スニーカー文庫)',
          authors: ['玩具堂'],
        },
      ]),
    );
    expect(h.title).toBe('子ひつじは迷わない 贈るひつじが6ぴき (角川スニーカー文庫)');
    expect(h.listTitle).toBe('子ひつじは迷わない 贈るひつじが6ぴき (角…');
  });

  it("falls back to the list's text when the cover has no alt", () => {
    const html =
      '<li class="group__book"><div class="detail__title"><a href="/books/9">短い題名</a></div></li>';
    expect(parseBookmeterSearch(html)[0]).toMatchObject({
      title: '短い題名',
      listTitle: '短い題名',
    });
  });

  const chosen = { series: null, ix: null, fmt: 'light novel', calTitle: '', opfTitle: null };

  it("decides a stored result and the same result parsed now alike (today's tier first)", () => {
    for (const [title, authors, hitTitle] of [
      ['神様のメモ帳2', ['杉井光'], '神様のメモ帳2 (電撃文庫 す 9-5)'],
      ['転生したら剣でした 13', ['棚架ユウ'], '転生したら剣でした 13 (GCノベルズ)'],
      ['転生したら剣でした 13', ['棚架ユウ'], '転生したら剣でした 12 (GCノベルズ)'],
    ] as [string, string[], string][]) {
      const old: BookmeterHit = { id: '1', title: hitTitle, authors: [authors[0]], pages: 1 };
      const now: BookmeterHit = { ...old, listTitle: hitTitle };
      const book = { title, authors, chosen: { ...chosen, calTitle: title } };
      const a = acceptBookmeter([now], book);
      const b = acceptBookmeter([old], book);
      expect([a.hit?.id ?? null, a.reason]).toEqual([b.hit?.id ?? null, b.reason]);
    }
    // A plain match is today's tier's (its reason), not the chosen rules'.
    expect(
      acceptBookmeter(
        [{ id: '2', title: '転生したら剣でした 13 (GCノベルズ)', authors: ['棚架ユウ'], pages: 1 }],
        {
          title: '転生したら剣でした 13',
          authors: ['棚架ユウ'],
          chosen: { ...chosen, calTitle: '' },
        },
      ).reason,
    ).toBe('title, author and volume agree');
  });

  it('accepts a cut title by its whole title (the second tier), with the volume check', () => {
    const hits = parseBookmeterSearch(
      searchPage([
        {
          id: '5',
          whole: '自重しない元勇者の強くて楽しいニューゲーム 5 (ダッシュエックス文庫)',
          authors: ['新木 伸'],
        },
        {
          id: '3',
          whole: '自重しない元勇者の強くて楽しいニューゲーム 3 (ダッシュエックス文庫)',
          authors: ['新木 伸'],
        },
      ]),
    );
    const book = { title: '自重しない元勇者の強くて楽しいニューゲーム 3', authors: ['新木伸'] };
    expect(acceptBookmeter(hits, book).hit).toBeNull(); // no chosen inputs: the first tier only
    const r = acceptBookmeter(hits, { ...book, chosen: { ...chosen, calTitle: book.title } });
    expect(r).toMatchObject({ hit: { id: '3' }, reason: WHOLE_TITLE_REASON });
  });

  it('keeps the volume guard (17961: the decided title lost its number)', () => {
    const hits = parseBookmeterSearch(
      searchPage([
        { id: '1', whole: '捨てられ勇者は帰宅中 (ダッシュエックス文庫)', authors: ['ななみ'] },
      ]),
    );
    const r = acceptBookmeter(hits, {
      title: '捨てられ勇者は帰宅中',
      authors: ['ななみ'],
      chosen: { ...chosen, calTitle: '捨てられ勇者は帰宅中 2' },
    });
    expect(r.hit).toBeNull();
  });

  it('takes a comic label only for a book decided as manga (the comic guard)', () => {
    const hits = parseBookmeterSearch(
      searchPage([
        { id: '1', whole: 'ドラゴンの花嫁 1 (ガンガンコミックスUP!)', authors: ['原作者'] },
      ]),
    );
    const book = { title: 'ドラゴンの花嫁 1', authors: ['原作者'] };
    expect(
      acceptBookmeter(hits, { ...book, chosen: { ...chosen, calTitle: book.title } }).hit,
    ).toBeNull();
    expect(
      acceptBookmeter(hits, { ...book, chosen: { ...chosen, fmt: 'manga', calTitle: book.title } })
        .hit?.id,
    ).toBe('1');
  });

  it('drops the series name Bookmeter appends after the title', () => {
    const hits = parseBookmeterSearch(
      searchPage([
        {
          id: '7',
          whole: '司書とハサミと短い鉛筆2<司書とハサミと短い鉛筆> (電撃文庫)',
          authors: ['ゆうきりん'],
        },
      ]),
    );
    const book = { title: '司書とハサミと短い鉛筆2', authors: ['ゆうきりん'] };
    expect(
      acceptBookmeter(hits, { ...book, chosen: { ...chosen, calTitle: book.title } }).hit?.id,
    ).toBe('7');
  });

  it("asks Q2 with Bookmeter's author field, as step 1 did", () => {
    expect(bookmeterSearchUrl('Temptation2', '作者')).toBe(
      `https://bookmeter.com/search?author=${encodeURIComponent('作者')}&keyword=Temptation2&partial=true&sort=recommended&type=japanese`,
    );
  });
});

describe('More Bookmeter coverage: pure parts', () => {
  it('splits the spot check in proportion, one at least from each source', () => {
    expect(spotShares({ rules: 22749, ai: 5000, second: 300 })).toEqual({
      rules: 40,
      ai: 9,
      second: 1,
    });
    expect(spotShares({ rules: 10 })).toEqual({ rules: 10, ai: 0, second: 0 });
    expect(spotShares({})).toEqual({ rules: 0, ai: 0, second: 0 });
  });

  it('adds ids only, never over one Calibre has; BOOK☆WALKER only when none', () => {
    const r = addedIds(
      { isbn: '9780000000000', bookwalker: 'old' },
      '123',
      { isbn: '9784000000001', honto: '5', bookwalker: 'new' },
      (isbn) => (isbn ? 'nat' : null),
    );
    expect(r.added).toEqual({ bookmeter: '123', honto: '5', natively: 'nat' });
    expect(r.ids).toMatchObject({ isbn: '9780000000000', bookwalker: 'old', bookmeter: '123' });
  });

  it('never adds an id another book of the library holds (one id, one book)', () => {
    const r = addedIds(
      {},
      '123',
      { isbn: '9784000000001', honto: '5' },
      () => null,
      (k, v) => k === 'isbn' && v === '9784000000001',
    );
    expect(r.added).toEqual({ bookmeter: '123', honto: '5' });
  });

  it('times only the questions outside batches; none while only a batch at a provider is left', () => {
    const p = emptyBmProgress(1, LIB);
    p.phase = 'ai';
    p.ai.rate = { at: T0, done: 0 };
    const ai = { queued: 0, sent: 500, answered: 13256, blocked: 0, invalid: 0, failed: 0 };
    const base = { openSearches: 0, openQ1: 0, openStores: 0, intervalSeconds: 5 };
    // Found live: the 500 left were one batch at OpenAI; the old bar said "about 1 min left".
    expect(bookmeterBar(p, T0 + 16 * 60_000, { ...base, ai })?.leftMs).toBeGreaterThan(0);
    expect(bookmeterBar(p, T0 + 16 * 60_000, { ...base, ai, aiInBatches: 500 })?.leftMs).toBeNull();
    // 1,000 asked one call each besides the batch: timed at the measured rate.
    const more = { ...ai, queued: 1000 };
    expect(bookmeterBar(p, T0 + 16 * 60_000, { ...base, ai: more, aiInBatches: 500 })?.leftMs).toBe(
      ((16 * 60_000) / 13256) * 1000,
    );
  });

  it("counts the store lists' time at Bookmeter's pace until 30 answers are measured", () => {
    const p = emptyBmProgress(1, LIB);
    p.phase = 'stores';
    p.stores = { asked: 100, answered: 10, failed: 0, enqueued: true, rate: { at: T0, done: 0 } };
    const x = {
      ai: { queued: 0, sent: 0, answered: 0, blocked: 0, invalid: 0, failed: 0 },
      openSearches: 0,
      openQ1: 0,
      openStores: 90,
      intervalSeconds: 5,
    };
    expect(bookmeterBar(p, T0 + 60_000, x)).toMatchObject({ leftMs: 450_000, measured: false });
    p.stores.answered = 40;
    expect(bookmeterBar(p, T0 + 400_000, { ...x, openStores: 60 })).toMatchObject({
      leftMs: 600_000,
      measured: true,
    });
  });

  it("times the write from its recent batches' pace, none before a batch finished", () => {
    const p = emptyBmProgress(1, LIB);
    p.phase = 'write';
    const x = {
      ai: { queued: 0, sent: 0, answered: 0, blocked: 0, invalid: 0, failed: 0 },
      openSearches: 0,
      openQ1: 0,
      openStores: 0,
      intervalSeconds: 5,
    };
    // Before the proposals are made again: no bar.
    expect(bookmeterBar(p, T0, x)).toBeNull();
    expect(bookmeterBar(p, T0, { ...x, write: { done: 0, total: 27267, pace: null } })).toEqual({
      phase: 'write',
      done: 0,
      total: 27267,
      leftMs: null,
      measured: false,
    });
    // 1,500 written in 3 batches over 270 s: the 25,767 left at 0.18 s each.
    expect(
      bookmeterBar(p, T0, {
        ...x,
        write: { done: 1500, total: 27267, pace: { ms: 270_000, items: 1500 } },
      }),
    ).toMatchObject({ leftMs: (270_000 / 1500) * 25767, measured: true });
  });
});

describe('More Bookmeter coverage: a listing of another edition by its page count', () => {
  const pictures = (n: number | null) => ({ imageOnly: true, pictures: n });
  it('is far when a pictures-only file and the listing differ by a tenth under or 15 % over', () => {
    // 雷火 (角川's 15 volumes in the library) against バーガーSC's 12 and the novel's listing.
    expect(pagesFar(pictures(266), 317)).toBe(true);
    expect(pagesFar(pictures(270), 505)).toBe(true);
    expect(pagesFar(pictures(274), 311)).toBe(true);
    expect(pagesFar(pictures(202), 304)).toBe(true);
    // タブロウ・ゲート I: 秋田書店's file against あすかコミックスDX's thinner volume.
    expect(pagesFar(pictures(194), 149)).toBe(true);
    // The book's own listings: 雷火 8 and 13, a magazine of 106 pictures on 112 pages.
    expect(pagesFar(pictures(266), 266)).toBe(false);
    expect(pagesFar(pictures(266), 264)).toBe(false);
    expect(pagesFar(pictures(106), 112)).toBe(false);
    expect(pagesFar(pictures(90), 100)).toBe(false);
    expect(pagesFar(pictures(89), 100)).toBe(true);
    expect(pagesFar(pictures(114), 100)).toBe(false);
    expect(pagesFar(pictures(115), 100)).toBe(true);
  });
  it('decides nothing for a book with text, an unread file or a listing without a page count', () => {
    expect(pagesFar({ imageOnly: false, pictures: 12 }, 300)).toBe(false);
    expect(pagesFar(null, 300)).toBe(false);
    expect(pagesFar(pictures(null), 300)).toBe(false);
    expect(pagesFar(pictures(0), 300)).toBe(false);
    for (const pages of [null, undefined, 0, 1]) {
      expect(pagesFar(pictures(258), pages)).toBe(false);
      expect(pagesUnknown(pictures(258), pages)).toBe(true);
    }
    expect(pagesUnknown(pictures(258), 186)).toBe(false);
    expect(pagesUnknown({ imageOnly: false, pictures: 12 }, 0)).toBe(false);
    expect(pagesUnknown(null, 0)).toBe(false);
  });
});

describe('More Bookmeter coverage: the pass', () => {
  let dir: string;
  let db: Database.Database;
  let q: FetchQueue;
  let books: Map<string, Book>;
  let runner: FakeRunner;
  let planned: string[];
  let add: (b: Omit<Book, 'search'> & { page?: string }) => void;
  /** Dクラッカーズ・ショートII as found live: two results fail only the title check. */
  const pageM = searchPage([
    {
      id: '81',
      whole: 'Dクラッカーズ・ショート 2 (富士見ミステリー文庫 7-8)',
      authors: ['あざの 耕平'],
    },
    {
      id: '82',
      whole:
        'Dクラッカーズ・ショートII　過日―roots―（富士見ファンタジア文庫） Dクラッカーズショート',
      authors: ['あざの 耕平,村崎 久都'],
    },
  ]);
  const addM = (uuid: string, id: number) =>
    add({
      uuid,
      id,
      title: 'Dクラッカーズ・ショートII 過日─roots─',
      authors: ['あざの耕平'],
      hits: parseBookmeterSearch(pageM).map((h) => ({
        ...h,
        title: h.listTitle!,
        listTitle: undefined,
      })),
      page: pageM,
      storeTitles: ['Dクラッカーズ・ショートII　過日―roots―（富士見ファンタジア文庫）'],
    });
  let clock = Date.now();
  /** The fetcher's clock: a second per claim, so Bookmeter's pace never holds a test. */
  const tick = () => (clock += 1000);

  const store = (key: string, body: string) => {
    const r = q.enqueue({ site: 'bookmeter', key, url: `https://bookmeter.com/x?${key}` }, null);
    for (;;) {
      const c = q.claim(tick()).requests.find((x) => x.id === r.id);
      if (!c) break;
      q.report(c.id, c.leaseToken, answer(body), clock);
    }
    return r.id;
  };

  const pass = (scoped = false) =>
    new BookmeterMore({
      db,
      analysis: standIn(books),
      queue: q,
      runner: runner as never,
      batches: {
        plan: async (_lib: string, o: { analysisId?: string }) => {
          const n = db
            .prepare(
              `UPDATE proposed_changes SET state = 'applied' WHERE analysis_id = ? AND state = 'proposed'`,
            )
            .run(o.analysisId).changes;
          if (!n) return { batch: null, reason: 'Nothing left to write' };
          planned.push(String(o.analysisId));
          return { batch: { id: 'b1' }, reason: null };
        },
      } as never,
      targetLibrary: () => LIB,
      stage4Done: () => true,
      writeWait: () => null,
      referenceFile: () => null,
      scoped,
    });

  /** Answers every queued Bookmeter request (the fetcher), by its address. */
  const fetchAll = (by: (url: string) => string) => {
    for (let i = 0; i < 50; i++) {
      const got = q.claim(tick()).requests;
      if (!got.length) return;
      for (const c of got) q.report(c.id, c.leaseToken, answer(by(c.url)), clock);
    }
  };

  const runUntil = async (p: BookmeterMore, stop: (phase: string) => boolean) => {
    for (let i = 0; i < 500; i++) {
      if (stop(p.state().progress.phase)) return;
      const r = await p.step();
      if (r === 'idle' || r === 'wait') return;
    }
  };

  beforeEach(() => {
    dir = makeTempDir('bm-more-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    const s = getSettings(db).fetch;
    updateSettings(db, {
      fetch: {
        ...s,
        sites: { ...s.sites, bookmeter: { enabled: true, intervalSeconds: 0.25, inFlight: 4 } },
      },
    });
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    runner = new FakeRunner();
    planned = [];
    books = new Map();
    add = (b) => {
      const search = b.page !== undefined ? store(`search-jp:${b.query ?? b.title}`, b.page) : null;
      books.set(b.uuid, { ...b, search });
      db.prepare(
        `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, pending, updated_at)
         VALUES (?, ?, ?, 'a1', ?, 'proposed', 0, 0)`,
      ).run(LIB, b.uuid, b.id, b.labeled ? 1 : 0);
    };
    const pageA = searchPage([
      {
        id: '5',
        whole: '自重しない元勇者の強くて楽しいニューゲーム 5 (ダッシュエックス文庫)',
        authors: ['新木 伸'],
      },
      {
        id: '3',
        whole: '自重しない元勇者の強くて楽しいニューゲーム 3 (ダッシュエックス文庫)',
        authors: ['新木 伸'],
      },
    ]);
    // a: a cut title the whole title matches (the rules).
    add({
      uuid: 'a',
      id: 1,
      title: '自重しない元勇者の強くて楽しいニューゲーム 3',
      authors: ['新木伸'],
      ids: { isbn: '9780000000000' },
      hits: parseBookmeterSearch(pageA).map((h) => ({
        ...h,
        title: h.listTitle!,
        listTitle: undefined,
      })),
      page: pageA,
      labeled: true,
    });
    // b, c: the closest result fails one check (the author): the AI check.
    for (const [uuid, id] of [
      ['b', 2],
      ['c', 3],
    ] as const) {
      const page = searchPage([
        { id: `9${id}`, whole: `ドラゴンブラッド ${id} (MF文庫J)`, authors: ['別人'] },
      ]);
      add({
        uuid,
        id,
        title: `ドラゴンブラッド ${id}`,
        authors: ['伊上円'],
        hits: parseBookmeterSearch(page),
        page,
      });
    }
    runner.answers.set(`${LIB}:b`, { primary: 'yes', secondary: 'yes' });
    runner.answers.set(`${LIB}:c`, { primary: 'yes', secondary: 'no' });
    // d: no results: Q1 (no subtitle) finds nothing, Q2 (with the author) finds it.
    add({
      uuid: 'd',
      id: 4,
      title: 'Temptation2',
      query: 'Temptation2 ～甘い罠～',
      authors: ['作者 名'],
      hits: [],
      page: searchPage([]),
    });
    // e: a bonus story with no results: left out of the second search.
    add({
      uuid: 'e',
      id: 5,
      title: '特典SS',
      authors: ['x'],
      kind: 'bonus',
      hits: [],
      page: searchPage([]),
    });
    // f: matched before (kept); g: store links the user edited; h: a Bookmeter id already.
    add({
      uuid: 'f',
      id: 6,
      title: 'f',
      authors: ['x'],
      hits: [],
      accepted: { id: '1', reason: 'r' },
      page: searchPage([]),
    });
    add({
      uuid: 'g',
      id: 7,
      title: 'ドラゴンブラッド 7',
      authors: ['伊上円'],
      hits: [],
      page: searchPage([]),
    });
    add({
      uuid: 'h',
      id: 8,
      title: 'h',
      authors: ['x'],
      ids: { bookmeter: '1' },
      hits: [],
      page: searchPage([]),
    });
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since) VALUES (?, 'g', 'identifiers', '{}', 'edit', 0)`,
    ).run(LIB);
    db.prepare(
      `INSERT INTO bookmeter_more_state (library_id, mode, updated_at) VALUES (?, 'analyse', 0)
       ON CONFLICT(library_id) DO UPDATE SET mode = 'analyse'`,
    ).run(LIB);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // ---- one pipeline P2: the daily pass (it lists, never writes)

  /** The fetcher's answers of the whole-run test: Q2 finds d, the store lists by listing. */
  const answerAll = () =>
    fetchAll((url) =>
      url.includes('external_book_stores')
        ? storesJson(url.includes('/3/') ? '9784000000001' : '9784000000002')
        : url.includes('author=%E4%BD%9C%E8%80%85%E5%90%8D')
          ? searchPage([{ id: '44', whole: 'Temptation2 (蜜夢文庫)', authors: ['作者 名'] }])
          : searchPage([]),
    );
  const runDaily = async (p: BookmeterMore) => {
    for (let i = 0; i < 40; i++) {
      await runUntil(p, () => false);
      if (p.daily()?.phase === 'done') return;
      answerAll();
    }
  };
  const rowsOf = (key: string) =>
    db
      .prepare(
        `SELECT calibre_uuid AS u, state, source FROM bookmeter_more_books WHERE library_id = ? ORDER BY calibre_uuid`,
      )
      .all(key) as { u: string; state: string; source: string | null }[];

  it('the daily pass lists what the card’s own steps find for the run’s books, and proposes nothing', async () => {
    // p: a book stage 4 has not proposed for yet; zz: a book that is not in the library.
    books.set('p', { uuid: 'p', id: 20, title: 'p', authors: ['x'], hits: [], search: null });
    db.prepare(
      `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, pending, updated_at)
       VALUES (?, 'p', 20, 'a1', 0, 'waiting', 0, 0)`,
    ).run(LIB);
    const d = pass(true);
    expect(d.daily()).toMatchObject({ run: null, phase: 'idle', queued: 0 });
    expect(await d.step()).toBe('idle'); // nothing handed over: nothing starts
    expect(d.noteRun(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'p', 'zz', 'a'])).toBe(10);
    expect(d.daily()).toMatchObject({ run: null, queued: 10 });
    expect(d.daily()).not.toHaveProperty('lastBooks');
    await runDaily(d);

    // The card's own decisions for the same books (the whole-library test's a, b and d).
    expect(rowsOf(`${LIB}#new`)).toEqual([
      { u: 'a', state: 'ready', source: 'rules' },
      { u: 'b', state: 'ready', source: 'ai' },
      { u: 'c', state: 'none', source: null },
      { u: 'd', state: 'ready', source: 'second' },
    ]);
    expect(d.state().progress.counts).toMatchObject({
      before: 1,
      yours: 1,
      hasId: 1,
      leftOut: 1,
      rules: 1,
      near: 2,
      second: 1,
    });
    expect(d.daily()).toMatchObject({
      run: 1,
      phase: 'done',
      queued: 0,
      pending: 1,
      listed: { rules: 1, ai: 1, second: 1 },
      none: 1,
      // The finished pass still says how many books it looked at (the 10 handed over).
      books: 0,
      lastBooks: 10,
    });
    // Nothing is proposed, so nothing can be written and no other step waits for these books.
    expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM bookmeter_more_waiters').get()).toEqual({ n: 0 });
    // The list: each match with what a write would add today.
    const list = d.listDaily(null, 0, 20);
    expect(list.total).toBe(3);
    expect(list.items.map((m) => [m.uuid, m.result.id, m.proposal])).toEqual([
      [
        'a',
        '3',
        {
          state: 'listed',
          added: { bookmeter: '3', honto: '12345', natively: 'nat1' },
          reason: null,
        },
      ],
      ['b', '92', expect.objectContaining({ state: 'listed' })],
      ['d', '44', expect.objectContaining({ state: 'listed' })],
    ]);
    expect(d.listDaily('ai', 0, 20).items.map((m) => m.uuid)).toEqual(['b']);
    // The card itself is untouched, and has no switch through the daily pass.
    expect(rowsOf(LIB)).toEqual([]);
    expect(pass().state().progress).toMatchObject({ phase: 'match', startedAt: null });
    expect(() => d.setMode('on')).toThrow(/follows its card/);
  });

  it('the card’s whole-library run and the daily pass keep their rows and their answers apart', async () => {
    const d = pass(true);
    d.noteRun(['a', 'b', 'c', 'd']);
    const w = pass();
    // Both at work at once: each takes only its own answers from the queue.
    for (let i = 0; i < 40; i++) {
      await runUntil(d, () => false);
      await runUntil(w, (ph) => ph === 'spot');
      if (d.daily()?.phase === 'done' && w.state().progress.phase === 'spot') break;
      answerAll();
    }
    expect(d.daily()).toMatchObject({ phase: 'done', listed: { rules: 1, ai: 1, second: 1 } });
    expect(w.state().progress.phase).toBe('spot');
    const ready = (key: string) =>
      rowsOf(key)
        .filter((r) => r.state === 'ready')
        .map((r) => [r.u, r.source]);
    expect(ready(LIB)).toEqual(ready(`${LIB}#new`));
    // Only the card's own run proposes.
    expect(
      db
        .prepare('SELECT calibre_uuid AS u, analysis_id AS a FROM proposed_changes ORDER BY 1')
        .all(),
    ).toEqual(['a', 'b', 'd'].map((u) => ({ u, a: bookmeterAnalysisId(1) })));
    expect(db.prepare('SELECT COUNT(*) AS n FROM bookmeter_more_waiters').get()).toEqual({ n: 0 });
  });

  it('the daily pass writes a near miss its listing’s own store list proves, only while the card is On', async () => {
    const BW = '0f3c1d2e-1111-4222-8333-944455556666';
    // k: a near miss holding a BOOK☆WALKER id its one listing's store list names, the authors and
    // volume agreeing. m: the same, but the listing is another author's book of the same title.
    for (const [uuid, id, listing, author] of [
      ['k', 30, '71', '伊上 円'],
      ['m', 31, '72', '永嶋 恵美'],
    ] as const) {
      books.set(uuid, {
        uuid,
        id,
        title: 'ドラゴンブラッド 9',
        authors: ['伊上円'],
        ids: { bookwalker: BW },
        hits: [],
        search: null,
      });
      db.prepare(
        `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, failed_check, updated_at)
         VALUES (?, ?, ?, 0, 'near', NULL, ?, 'title', 0)`,
      ).run(
        `${LIB}#new`,
        uuid,
        id,
        JSON.stringify({
          id: listing,
          title: 'ドラゴンブラッド 9 竜の血',
          authors: [author],
          pages: 200,
        }),
      );
    }
    db.prepare(
      `INSERT INTO bookmeter_more_state (library_id, progress_json, updated_at) VALUES (?, ?, 0)`,
    ).run(
      `${LIB}#new`,
      JSON.stringify({ ...emptyBmProgress(1, LIB), phase: 'proof', seeded: true }),
    );
    const lists = () =>
      fetchAll((url) =>
        url.includes('external_book_stores')
          ? JSON.stringify({
              resources: [{ alphabet_name: 'bookwalker', url: `https://bookwalker.jp/de${BW}/` }],
            })
          : searchPage([]),
      );
    const d = pass(true);
    for (let i = 0; i < 20 && d.daily()?.phase !== 'done'; i++) {
      await runUntil(d, () => false);
      lists();
    }
    // The card is in Preview: the proven match is listed, nothing is proposed.
    expect(rowsOf(`${LIB}#new`)).toEqual([
      { u: 'k', state: 'ready', source: 'rules' },
      { u: 'm', state: 'none', source: null },
    ]);
    expect(runner.evidence.has(`${LIB}:k`)).toBe(false); // never asked the AI check
    expect(runner.evidence.has(`${LIB}:m`)).toBe(true);
    expect(d.daily()).toMatchObject({
      listed: { proof: 1, rules: 0 },
      written: 0,
      writes: 'card-not-on',
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
    const listed = d.listDaily('proof', 0, 20).items;
    expect(listed.map((x) => [x.uuid, x.source, x.proposal?.state])).toEqual([
      ['k', 'proof', 'listed'],
    ]);
    expect(listed[0].reason).toMatch(/BOOK☆WALKER id/);
    expect(d.listDaily('rules', 0, 20).total).toBe(0);

    // The card On: the next pass writes it (and only it) through stage 4 by its own analysis id.
    db.prepare(`UPDATE bookmeter_more_state SET mode = 'on' WHERE library_id = ?`).run(LIB);
    // Only under the rules version that was measured and approved (bookmeter-proof.ts): under a
    // newer one the card On still only lists.
    const approved = BM_PROOF_RULES_VERSION === BM_PROOF_APPROVED_VERSION;
    expect(d.dailyWrites()).toBe(approved ? 'on' : 'rules-not-approved');
    d.noteRun(['b']);
    for (let i = 0; i < 20 && (d.daily()?.run !== 2 || d.daily()?.phase !== 'done'); i++) {
      await runUntil(d, () => false);
      answerAll();
    }
    if (!approved) {
      expect(planned).toEqual([]);
      expect(db.prepare(`SELECT COUNT(*) AS n FROM proposed_changes`).get()).toEqual({ n: 0 });
      expect(d.daily()).toMatchObject({ written: 0, writes: 'rules-not-approved' });
      return;
    }
    expect(planned).toEqual([bookmeterNewRunId(2)]);
    expect(
      db.prepare(`SELECT calibre_uuid AS u, state, new_json FROM proposed_changes`).all(),
    ).toEqual([
      { u: 'k', state: 'applied', new_json: JSON.stringify({ bookwalker: BW, bookmeter: '71' }) },
    ]);
    expect(d.daily()).toMatchObject({ listed: { proof: 1, ai: 1 }, written: 1, writes: 'on' });
    expect(d.listDaily('proof', 0, 20).items[0].proposal?.state).toBe('applied');

    // Undone by the user: never proposed again by a later pass.
    db.prepare(`UPDATE proposed_changes SET state = 'undone'`).run();
    d.noteRun(['c']);
    for (let i = 0; i < 20 && (d.daily()?.run !== 3 || d.daily()?.phase !== 'done'); i++) {
      await runUntil(d, () => false);
      answerAll();
    }
    expect(db.prepare(`SELECT COUNT(*) AS n FROM proposed_changes`).get()).toEqual({ n: 1 });
    expect(planned).toHaveLength(1);
  });

  it('a listed match of the same title, number and author is written by itself; the others stay listed', async () => {
    // Three matches a finished pass listed under the write rules of before (the AI check's and
    // the second search's): s is the book's own listing, t another split of the work (三国志（八）
    // against 新潮文庫's (8)), n the manga of the novel.
    const listed = [
      [
        's',
        40,
        'NEEDLESS 4',
        '今井神',
        'マンガ',
        'ai',
        'NEEDLESS 4 (ヤングジャンプコミックス)',
        '今井 神',
      ],
      ['t', 41, '三国志（八）', '吉川英治', '小説', 'ai', '三国志(8)(新潮文庫)', '吉川 英治'],
      [
        'n',
        42,
        '剣士 5',
        '柑橘ゆすら',
        'ライトノベル',
        'second',
        '剣士 5 (ヤングジャンプコミックス)',
        '柑橘 ゆすら',
      ],
    ] as const;
    for (const [uuid, id, title, author, tag, source, listing, listed_by] of listed) {
      books.set(uuid, { uuid, id, title, authors: [author], tags: [tag], hits: [], search: null });
      db.prepare(
        `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, stores_json, updated_at)
         VALUES (?, ?, ?, 0, 'ready', ?, ?, '{}', 0)`,
      ).run(
        `${LIB}#new`,
        uuid,
        id,
        source,
        JSON.stringify({ id: String(id + 100), title: listing, authors: [listed_by], pages: 200 }),
      );
    }
    db.prepare(
      `INSERT INTO bookmeter_more_state (library_id, progress_json, updated_at) VALUES (?, ?, 0)`,
    ).run(
      `${LIB}#new`,
      JSON.stringify({ ...emptyBmProgress(3, LIB), phase: 'done', seeded: true, finishedAt: 1 }),
    );
    db.prepare(
      `INSERT INTO bookmeter_more_state (library_id, mode, updated_at) VALUES (?, 'analyse', 0)
       ON CONFLICT(library_id) DO UPDATE SET mode = 'analyse'`,
    ).run(LIB);
    const d = pass(true);
    // The card in Preview: the finished pass runs its write step once more and only lists.
    await runUntil(d, () => false);
    expect(d.daily()).toMatchObject({
      phase: 'done',
      listed: { plain: 1, ai: 1, second: 1, rules: 0, proof: 0 },
      written: 0,
      writes: 'card-not-on',
    });
    expect(
      d.listDaily('plain', 0, 20).items.map((x) => [x.uuid, x.source, x.proposal?.state]),
    ).toEqual([['s', 'plain', 'listed']]);
    expect(d.listDaily('ai', 0, 20).items.map((x) => x.uuid)).toEqual(['t']);
    expect(d.listDaily(null, 0, 20).total).toBe(3);
    expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
    expect(await d.step()).toBe('idle'); // once only

    // The card On: the listed match is written now, without waiting for the next day's books.
    db.prepare(`UPDATE bookmeter_more_state SET mode = 'on' WHERE library_id = ?`).run(LIB);
    const approved = BM_PROOF_RULES_VERSION === BM_PROOF_APPROVED_VERSION;
    await runUntil(d, () => false);
    if (!approved) {
      expect(planned).toEqual([]);
      expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
      return;
    }
    await runUntil(d, () => false);
    expect(planned).toEqual([bookmeterNewRunId(3)]);
    expect(
      db
        .prepare(
          `SELECT calibre_uuid AS u, state, new_json, evidence_json AS e FROM proposed_changes`,
        )
        .all(),
    ).toEqual([
      {
        u: 's',
        state: 'applied',
        new_json: JSON.stringify({ bookmeter: '140' }),
        e: expect.stringContaining('"source":"plain"'),
      },
    ]);
    expect(d.daily()).toMatchObject({
      phase: 'done',
      listed: { plain: 1, ai: 1, second: 1 },
      written: 1,
    });
    expect(d.listDaily('plain', 0, 20).items[0].proposal?.state).toBe('applied');
    expect(await d.step()).toBe('idle');
    expect(planned).toHaveLength(1);
  });

  it('two listed copies of one volume matching the one listing both stay listed', async () => {
    for (const [uuid, id] of [
      ['s1', 50],
      ['s2', 51],
    ] as const) {
      books.set(uuid, {
        uuid,
        id,
        title: 'NEEDLESS 4',
        authors: ['今井神'],
        tags: ['マンガ'],
        hits: [],
        search: null,
      });
      db.prepare(
        `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, stores_json, updated_at)
         VALUES (?, ?, ?, 0, 'ready', 'ai', ?, '{}', 0)`,
      ).run(
        `${LIB}#new`,
        uuid,
        id,
        JSON.stringify({
          id: '494338',
          title: 'NEEDLESS 4 (ヤングジャンプコミックス)',
          authors: ['今井 神'],
          pages: 208,
        }),
      );
    }
    db.prepare(
      `INSERT INTO bookmeter_more_state (library_id, progress_json, updated_at) VALUES (?, ?, 0)`,
    ).run(
      `${LIB}#new`,
      JSON.stringify({ ...emptyBmProgress(3, LIB), phase: 'done', seeded: true, finishedAt: 1 }),
    );
    db.prepare(
      `INSERT INTO bookmeter_more_state (library_id, mode, updated_at) VALUES (?, 'on', 0)
       ON CONFLICT(library_id) DO UPDATE SET mode = 'on'`,
    ).run(LIB);
    const d = pass(true);
    await runUntil(d, () => false);
    expect(d.daily()).toMatchObject({
      phase: 'done',
      listed: { plain: 0, ai: 2 },
      shared: 2,
      written: 0,
    });
    expect(planned).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
  });

  it('the first pass takes in the books added since the card’s run; a later pass takes up what stage 4 owed', async () => {
    // The card ran at 1,000: a came with a daily run after it, b was in the library before.
    db.prepare(`UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?`).run(
      JSON.stringify({ ...emptyBmProgress(1, LIB), phase: 'done', startedAt: 1000 }),
      LIB,
    );
    const known = db.prepare(
      `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at) VALUES (?, ?, ?, ?, ?)`,
    );
    known.run(LIB, 1, 'a', 'import', 2000);
    known.run(LIB, 2, 'b', 'baseline', 500);
    books.set('p', { uuid: 'p', id: 20, title: 'p', authors: ['x'], hits: [], search: null });
    db.prepare(
      `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, pending, updated_at)
       VALUES (?, 'p', 20, 'a1', 0, 'waiting', 0, 0)`,
    ).run(LIB);
    const d = pass(true);
    d.noteRun(['c', 'p']);
    await runDaily(d);
    expect(rowsOf(`${LIB}#new`).map((r) => [r.u, r.state])).toEqual([
      ['a', 'ready'],
      ['c', 'none'],
    ]);
    expect(d.daily()).toMatchObject({ run: 1, phase: 'done', pending: 1 });

    // The next day's run: stage 4 has proposed for p meanwhile; the books of before are not
    // taken in a second time (b never, a keeps its row).
    db.prepare(`UPDATE stage4_books SET state = 'proposed' WHERE calibre_uuid = 'p'`).run();
    known.run(LIB, 9, 'd', 'import', 3000);
    expect(await d.step()).toBe('idle'); // nothing new handed over: p waits
    d.noteRun(['b']);
    await runDaily(d);
    expect(d.daily()).toMatchObject({ run: 2, phase: 'done', pending: 0, queued: 0 });
    expect(d.state().progress.counts.looked).toBe(2); // b and p
    expect(rowsOf(`${LIB}#new`).map((r) => [r.u, r.state])).toEqual([
      ['a', 'ready'],
      ['b', 'ready'],
      ['c', 'none'],
      ['p', 'none'], // looked at now: no result, no second search finds it
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
  });

  it('the first pass starts with the books added since the card’s run even when no daily run handed any over', async () => {
    // Found after P2's deploy: the backlog waited for a run that added a book, and the next runs
    // were to add none.
    db.prepare(`UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?`).run(
      JSON.stringify({ ...emptyBmProgress(1, LIB), phase: 'done', startedAt: 1000 }),
      LIB,
    );
    const known = db.prepare(
      `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at) VALUES (?, ?, ?, ?, ?)`,
    );
    known.run(LIB, 1, 'a', 'import', 2000);
    known.run(LIB, 2, 'b', 'baseline', 500);
    const d = pass(true);
    await runDaily(d);
    expect(rowsOf(`${LIB}#new`).map((r) => [r.u, r.state])).toEqual([['a', 'ready']]);
    expect(d.daily()).toMatchObject({ run: 1, phase: 'done' });
    // Taken in once: with nothing handed over and nothing new, no second pass starts.
    expect(await d.step()).toBe('idle');
    expect(d.daily()).toMatchObject({ run: 1 });
  });

  it('starts no daily pass before the card has run, nor with no book added since its run', async () => {
    expect(await pass(true).step()).toBe('idle'); // the card never ran: no backlog
    db.prepare(`UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?`).run(
      JSON.stringify({ ...emptyBmProgress(1, LIB), phase: 'done', startedAt: 1000 }),
      LIB,
    );
    db.prepare(
      `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at) VALUES (?, 2, 'b', 'baseline', 500)`,
    ).run(LIB);
    const d = pass(true); // a fresh start looks again
    expect(await d.step()).toBe('idle'); // only a book from before the card's run
    expect(rowsOf(`${LIB}#new`)).toEqual([]);
    // Looked for once: a book added later waits for a run's hand-over (no query every round).
    db.prepare(
      `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at) VALUES (?, 3, 'c', 'import', 2000)`,
    ).run(LIB);
    expect(await d.step()).toBe('idle');
    d.noteRun(['c']);
    await runDaily(d);
    expect(rowsOf(`${LIB}#new`).map((r) => r.u)).toEqual(['c']);
  });

  it('never lists a match to another edition’s volume by its page count, nor one without a count in such a series', () => {
    const ready = (
      uuid: string,
      id: number,
      title: string,
      series: string | null,
      hit: { id: string; title: string; pages: number | null },
      file: { imageOnly: boolean; pictures: number } | null,
      key = LIB,
      tags = ['マンガ'],
    ) => {
      books.set(uuid, {
        uuid,
        id,
        title,
        authors: ['藤原カムイ'],
        tags,
        series,
        hits: [],
        search: null,
      });
      db.prepare(
        `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, stores_json, updated_at)
         VALUES (?, ?, ?, 0, 'ready', 'rules', ?, '{}', 0)`,
      ).run(key, uuid, id, JSON.stringify({ ...hit, authors: ['藤原 カムイ'] }));
      if (file)
        db.prepare(
          `INSERT INTO text_facts (library_id, calibre_id, calibre_uuid, file_path, chars, image_entries, image_only)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          LIB,
          id,
          uuid,
          `${uuid}.epub`,
          file.imageOnly ? 0 : 90000,
          file.pictures,
          file.imageOnly ? 1 : 0,
        );
    };
    const pics = (n: number) => ({ imageOnly: true, pictures: n });
    // 雷火, 角川's 15 volumes: 5 against バーガーSC (317 pages), 8 against its own listing, 14
    // against スコラSC's listing with no page count.
    ready(
      'r05',
      105,
      '雷火 (5)',
      '雷火',
      { id: '41232', title: '雷火 5 (バーガーSC)', pages: 317 },
      pics(266),
    );
    ready(
      'r08',
      108,
      '雷火（8）',
      '雷火',
      { id: '11977191', title: '雷火　（8）', pages: 266 },
      pics(266),
    );
    ready(
      'r14',
      114,
      '雷火 (14)',
      '雷火',
      { id: '155795', title: '雷火 14 (スコラSC)', pages: 0 },
      pics(258),
    );
    // Another series: no page count and no far match beside it.
    ready(
      'x01',
      201,
      'NEEDLESS 4',
      'NEEDLESS',
      { id: '494338', title: 'NEEDLESS 4 (ヤングジャンプコミックス)', pages: 0 },
      pics(200),
    );
    // A book with text, and a book whose file stage 3 has not read.
    ready(
      't01',
      301,
      '物語 1',
      '物語',
      { id: '700', title: '物語 1 (文庫)', pages: 300 },
      { imageOnly: false, pictures: 12 },
    );
    ready('s01', 250, '画集', null, { id: '600', title: '画集', pages: 43 }, pics(22), LIB, [
      '画像のみ',
    ]);
    // A comic Calibre holds in no series is a volume all the same.
    ready('c02', 251, '愛蔵版 2', null, { id: '601', title: '愛蔵版 2', pages: 388 }, pics(195));
    ready('n01', 302, '物語 2', '物語', { id: '701', title: '物語 2 (文庫)', pages: 300 }, null);
    // A series whose far match is the daily pass's.
    ready(
      'd02',
      402,
      '百鬼夜行抄 10巻',
      '百鬼夜行抄',
      { id: '576312', title: '百鬼夜行抄 10 (ソノラマコミック文庫)', pages: 258 },
      pics(207),
      `${LIB}#new`,
    );
    ready(
      'd03',
      403,
      '百鬼夜行抄 11巻',
      '百鬼夜行抄',
      { id: '576313', title: '百鬼夜行抄 11 (ソノラマコミック文庫)', pages: null },
      pics(205),
    );

    const p = pass();
    // An open change of an earlier look is taken back when the match is held.
    expect(p.proposeOne(LIB, 7, 'r08')).toBe('proposed');
    db.prepare(
      `UPDATE proposed_changes SET calibre_uuid = 'r05', calibre_id = 105 WHERE calibre_uuid = 'r08'`,
    ).run();
    const out = Object.fromEntries(
      ['r05', 'r08', 'r14', 'x01', 's01', 'c02', 't01', 'n01', 'd03'].map((u) => [
        u,
        p.proposeOne(LIB, 7, u),
      ]),
    );
    expect(out).toEqual({
      r05: 'cut',
      r08: 'proposed',
      r14: 'cut',
      x01: 'proposed',
      s01: 'proposed',
      c02: 'cut',
      t01: 'proposed',
      n01: 'proposed',
      d03: 'cut',
    });
    expect(
      (
        db
          .prepare(
            `SELECT calibre_uuid FROM proposed_changes WHERE field = 'identifiers' ORDER BY calibre_uuid`,
          )
          .all() as { calibre_uuid: string }[]
      ).map((r) => r.calibre_uuid),
    ).toEqual(['n01', 'r08', 's01', 't01', 'x01']);
    // The daily pass holds its own far match too (nothing it could write by itself).
    expect(pass(true).proposeOne(LIB, 7, 'd02')).toBe('cut');
  });

  it('a Preview listed under the earlier rules lists its matches again, with a new spot check', async () => {
    const p = pass();
    for (let i = 0; i < 6; i++)
      db.prepare(
        `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, stores_json, updated_at)
         VALUES (?, ?, ?, 0, 'ready', 'rules', ?, '{}', 0)`,
      ).run(
        LIB,
        'b' + i,
        60 + i,
        JSON.stringify({ id: String(i), title: 't', authors: [], pages: i === 0 ? 200 : null }),
      );
    for (let i = 0; i < 6; i++)
      books.set('b' + i, {
        ...books.get('b')!,
        uuid: 'b' + i,
        id: 60 + i,
        ids: {},
        series: 'S' + i,
      });
    const st = p.state().progress;
    st.libraryId = LIB;
    st.phase = 'propose';
    db.prepare('UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify(st),
      LIB,
    );
    await runUntil(p, (ph) => ph === 'spot');
    await p.step(); // draws
    const listed = () =>
      (
        db
          .prepare(
            `SELECT calibre_uuid FROM proposed_changes WHERE state = 'proposed' ORDER BY calibre_uuid`,
          )
          .all() as { calibre_uuid: string }[]
      ).map((r) => r.calibre_uuid);
    const spot = () =>
      db
        .prepare('SELECT calibre_uuid, verdict FROM bookmeter_more_spot ORDER BY position')
        .all() as {
        calibre_uuid: string;
        verdict: string | null;
      }[];
    expect(listed()).toEqual(['b0', 'b1', 'b2', 'b3', 'b4', 'b5']);
    for (const s of spot()) p.setVerdict(s.calibre_uuid, 'right');
    expect(p.state().progress.listRules).toBe(LIST_RULES);

    // As the server before stored it: no listing rules recorded. Stage 3 has read b0's file:
    // pictures only, 120 of them against the listing's 200 pages.
    const old = p.state().progress;
    delete old.listRules;
    db.prepare('UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify(old),
      LIB,
    );
    db.prepare(
      `INSERT INTO text_facts (library_id, calibre_id, calibre_uuid, file_path, chars, image_entries, image_only)
       VALUES (?, 60, 'b0', 'b0.epub', 0, 120, 1)`,
    ).run(LIB);
    const again = pass();
    await runUntil(again, () => false);
    const now = again.state().progress;
    expect(now.phase).toBe('spot');
    expect(now.listRules).toBe(LIST_RULES);
    expect(now.propose).toMatchObject({ proposed: 5, otherCut: 1 });
    expect(listed()).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);
    expect(
      spot()
        .map((s) => s.calibre_uuid)
        .sort(),
    ).toEqual(['b1', 'b2', 'b3', 'b4', 'b5']);
    expect(spot().every((s) => s.verdict === null)).toBe(true);
    // Once only: the marks of the new spot check stay.
    for (const s of spot()) again.setVerdict(s.calibre_uuid, 'right');
    await runUntil(again, () => false);
    expect(again.state().progress.phase).toBe('spot');
    expect(spot().every((s) => s.verdict === 'right')).toBe(true);
  });

  it('is cleanup.db v30 with its tables, Off by default', () => {
    expect(CLEANUP_SCHEMA_VERSION).toBeGreaterThanOrEqual(30);
    const fresh = openCleanupDatabase(path.join(dir, 'fresh.db'));
    expect(new BookmeterMore({ db: fresh, targetLibrary: () => 'x' } as never).state().mode).toBe(
      'off',
    );
    fresh.close();
  });

  it('runs every phase, resumes after a restart, and proposes add-only store links', async () => {
    let p = pass();
    await runUntil(p, (ph) => ph !== 'match');
    const s1 = p.state().progress;
    expect(s1.counts).toMatchObject({
      before: 1,
      yours: 1,
      hasId: 1,
      leftOut: 1,
      rules: 1,
      near: 2,
      second: 1,
    });

    // A restart between phases: a new instance goes on from cleanup.db.
    p = pass();
    await runUntil(p, (ph) => ph === 'second');
    expect(p.state().progress.ai).toMatchObject({ accepted: 1, notAccepted: 1 });

    await runUntil(p, () => false); // asks Q1 and waits for it
    const first = q.claim(tick()).requests;
    expect(first.map((r) => decodeURIComponent(r.url))).toEqual([
      expect.stringContaining('author=&keyword=Temptation2'),
    ]);
    q.report(first[0].id, first[0].leaseToken, answer(searchPage([])), clock);
    p = pass(); // and again while a search is out
    await runUntil(p, () => false);
    fetchAll((url) =>
      url.includes('author=%E4%BD%9C%E8%80%85%E5%90%8D')
        ? searchPage([{ id: '44', whole: 'Temptation2 (蜜夢文庫)', authors: ['作者 名'] }])
        : searchPage([]),
    );
    await runUntil(p, (ph) => ph === 'stores');
    expect(p.state().progress.second).toMatchObject({ asked: 2, found: 1 });

    await runUntil(p, () => false); // the store lists go out
    fetchAll((url) => storesJson(url.includes('/3/') ? '9784000000001' : '9784000000002'));
    await runUntil(p, (ph) => ph === 'spot');

    const props = db
      .prepare(
        `SELECT calibre_uuid, old_json, new_json, source, analysis_id FROM proposed_changes WHERE field = 'identifiers' ORDER BY calibre_uuid`,
      )
      .all() as {
      calibre_uuid: string;
      old_json: string;
      new_json: string;
      source: string;
      analysis_id: string;
    }[];
    expect(props.map((r) => r.calibre_uuid)).toEqual(['a', 'b', 'd']);
    expect(props.every((r) => r.analysis_id === bookmeterAnalysisId(1))).toBe(true);
    const a = props[0];
    expect(JSON.parse(a.old_json)).toEqual({ isbn: '9780000000000' });
    // Calibre's ISBN stays; Natively by the store list's ISBN, as stage 4 does.
    expect(JSON.parse(a.new_json)).toEqual({
      isbn: '9780000000000',
      bookmeter: '3',
      honto: '12345',
      natively: 'nat1',
    });
    expect(JSON.parse(props[1].new_json)).toMatchObject({ bookmeter: '92', isbn: '9784000000002' });
  });

  it('asks every candidate when several results fail one check; both models must choose the same one', async () => {
    addM('m', 9);
    addM('n', 10);
    runner.answers.set(`${LIB}:m`, { primary: '82', secondary: '82' });
    runner.answers.set(`${LIB}:n`, { primary: '82', secondary: '81' });
    const p = pass();
    await runUntil(p, (ph) => ph === 'second');
    const ev = runner.evidence.get(`${LIB}:m`) as {
      stage: string;
      evidence: { book: { storeTitles: string[] }; results: { id: string; failedCheck: string }[] };
    };
    expect(ev.stage).toBe('bookmeter-near2');
    expect(ev.evidence.results.map((r) => [r.id, r.failedCheck])).toEqual([
      ['81', 'title'],
      ['82', 'title'],
    ]);
    expect(ev.evidence.book.storeTitles[0]).toContain('富士見ファンタジア文庫');
    const row = (u: string) =>
      db
        .prepare(
          `SELECT state, source, failed_check, hit_json FROM bookmeter_more_books WHERE calibre_uuid = ?`,
        )
        .get(u) as { state: string; source: string | null; failed_check: string; hit_json: string };
    expect(row('m')).toMatchObject({ state: 'matched', source: 'ai', failed_check: 'several' });
    expect(JSON.parse(row('m').hit_json).id).toBe('82');
    // The models disagree: no match.
    expect(row('n')).toMatchObject({ state: 'none', source: null });
    // Single-result near misses keep step 1's question.
    expect(runner.evidence.get(`${LIB}:b`)?.stage).toBe('bookmeter-near');
  });

  it('asks a finished Preview again once: several candidates, their proposals and the spot check set aside', async () => {
    addM('m', 9);
    runner.answers.set(`${LIB}:m`, { primary: '82', secondary: '82' });
    const p = pass();
    // As the live Preview left it: m accepted by step 1's question (the closest, the print edition).
    db.prepare(
      `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, failed_check, stores_json, updated_at)
       VALUES (?, 'm', 9, 0, 'ready', 'ai', ?, 'title', '{"isbn":"9784829162156"}', 0)`,
    ).run(
      LIB,
      JSON.stringify({
        id: '81',
        title: 'Dクラッカーズ・ショート 2',
        authors: ['あざの 耕平'],
        pages: 410,
      }),
    );
    expect(p.proposeOne(LIB, 1, 'm')).toBe('proposed');
    db.prepare(
      `INSERT INTO bookmeter_more_spot (library_id, calibre_uuid, position, source) VALUES (?, 'm', 0, 'ai')`,
    ).run(LIB);
    // Saved as the live Preview was, before the version existed (no nearVersion field).
    const st: Partial<ReturnType<typeof emptyBmProgress>> & ReturnType<typeof emptyBmProgress> = {
      ...emptyBmProgress(1, LIB),
      phase: 'spot' as const,
    };
    delete st.nearVersion;
    st.spot = { drawnAt: Date.now(), size: 1, notified: false };
    st.second.enqueued = true;
    st.stores.enqueued = true;
    db.prepare('UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify(st),
      LIB,
    );
    await runUntil(p, () => false); // re-ask, AI, second, stores (waits for the new store list)
    expect(p.state().progress.nearVersion).toBe(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM bookmeter_more_spot').get()).toEqual({ n: 0 });
    expect(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE calibre_uuid = 'm' AND state = 'proposed'`,
        )
        .get(),
    ).toEqual({ n: 0 });
    fetchAll(() => storesJson('9784000000082'));
    await runUntil(p, (ph) => ph === 'spot');
    await p.step(); // draws again
    const prop = db
      .prepare(
        `SELECT new_json FROM proposed_changes WHERE calibre_uuid = 'm' AND state = 'proposed'`,
      )
      .get() as { new_json: string };
    expect(JSON.parse(prop.new_json)).toMatchObject({ bookmeter: '82', isbn: '9784000000082' });
    expect(db.prepare('SELECT calibre_uuid FROM bookmeter_more_spot').all()).toEqual([
      { calibre_uuid: 'm' },
    ]);
  });

  it('rebuilds a row stage 4 deleted, holds a book with another open change, never re-proposes an undone one', async () => {
    const p = pass();
    // Straight to proposals: a ready book.
    db.prepare(
      `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, stores_json, updated_at)
       VALUES (?, 'b', 2, 0, 'ready', 'ai', ?, '{}', 0)`,
    ).run(LIB, JSON.stringify({ id: '92', title: 't', authors: [], pages: null }));
    expect(p.proposeOne(LIB, 1, 'b')).toBe('proposed');
    db.prepare(`DELETE FROM proposed_changes`).run();
    expect(p.proposeOne(LIB, 1, 'b')).toBe('proposed');
    expect(db.prepare(`SELECT COUNT(*) AS n FROM proposed_changes`).get()).toEqual({ n: 1 });
    db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, 2, 'b', 'identifiers', '{}', '{}', 'x', 'auto', 'proposed', 'other', 0, 0)`,
    ).run(LIB);
    expect(p.proposeOne(LIB, 1, 'b')).toBe('held');
    db.prepare(`DELETE FROM proposed_changes WHERE analysis_id = 'other'`).run();
    expect(p.proposeOne(LIB, 1, 'b')).toBe('proposed');
    db.prepare(`UPDATE proposed_changes SET state = 'undone'`).run();
    expect(p.proposeOne(LIB, 1, 'b')).toBe('written');
    // A field that became the user's is never proposed (and the v29 trigger sets aside a row).
    db.prepare(`DELETE FROM proposed_changes`).run();
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since) VALUES (?, 'b', 'identifiers', '{}', 'edit', 0)`,
    ).run(LIB);
    expect(p.proposeOne(LIB, 1, 'b')).toBe('yours');
  });

  it('allows On only after the spot check passed, then writes through stage 4 by its own analysis id', async () => {
    const p = pass();
    for (let i = 0; i < 6; i++)
      db.prepare(
        `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, stores_json, updated_at)
         VALUES (?, ?, 2, 0, 'ready', ?, ?, '{}', 0)`,
      ).run(
        LIB,
        'b' + i,
        i < 4 ? 'rules' : 'ai',
        JSON.stringify({ id: String(i), title: 't', authors: [], pages: null }),
      );
    for (let i = 0; i < 6; i++) books.set('b' + i, { ...books.get('b')!, uuid: 'b' + i, ids: {} });
    const st = p.state().progress;
    st.libraryId = LIB;
    st.phase = 'propose';
    db.prepare('UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify(st),
      LIB,
    );
    await runUntil(p, (ph) => ph === 'spot');
    await p.step(); // draws
    expect(p.spotCounts()).toEqual({ size: 6, right: 0, wrong: 0, open: 6 });
    expect(() => p.setMode('on')).toThrow(/spot check/);
    const spot = db
      .prepare('SELECT calibre_uuid, source FROM bookmeter_more_spot ORDER BY position')
      .all() as { calibre_uuid: string; source: string }[];
    expect(spot.filter((s) => s.source === 'ai')).toHaveLength(2);
    p.setVerdict(spot[0].calibre_uuid, 'wrong');
    p.setVerdict(spot[1].calibre_uuid, 'wrong');
    for (const s of spot.slice(2)) p.setVerdict(s.calibre_uuid, 'right');
    expect(p.spotPassed()).toBe(false); // two wrong
    p.setVerdict(spot[1].calibre_uuid, 'right');
    expect(p.spotPassed()).toBe(true);
    p.setMode('on');
    await runUntil(p, (ph) => ph === 'done');
    for (let i = 0; i < 20 && p.state().progress.phase !== 'done'; i++) await p.step();
    expect(planned).toEqual([bookmeterAnalysisId(1)]);
    expect(p.state().progress.phase).toBe('done');
    expect(() => p.setVerdict(spot[0].calibre_uuid, 'right')).not.toThrow();
  });

  // ---- "Look again from the start" (2026-12-23)

  const BW = '0f3c1d2e-1111-4222-8333-944455556666';
  /** A book whose stored search has one result that fails one check (a near miss). */
  const near = (
    uuid: string,
    id: number,
    o: Partial<Book> & { listing: string; by: string; more?: string; whole?: string },
  ) => {
    const page = searchPage([
      {
        id: o.listing,
        whole: `${o.whole ?? `${o.title ?? `竜の本 ${id}`}${o.more ?? ''}`} (MF文庫J)`,
        authors: [o.by],
      },
    ]);
    add({
      uuid,
      id,
      title: o.title ?? `竜の本 ${id}`,
      authors: o.authors ?? ['伊上円'],
      ids: o.ids,
      tags: o.tags,
      reask: o.reask,
      hits: parseBookmeterSearch(page),
      page,
    });
  };
  const finish = async (p: BookmeterMore, bw = '') => {
    for (let i = 0; i < 40; i++) {
      await runUntil(p, (ph) => ph === 'done');
      if (['spot', 'done'].includes(p.state().progress.phase)) {
        await p.step();
        return;
      }
      fetchAll((url) =>
        url.includes('external_book_stores')
          ? bw && /\/7[13]\//.test(url)
            ? JSON.stringify({
                resources: [{ alphabet_name: 'bookwalker', url: `https://bookwalker.jp/de${bw}/` }],
              })
            : storesJson('9784000000002')
          : searchPage([]),
      );
    }
  };
  const written = (uuid: string, id: number, state: string, analysis: string) =>
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source, class, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', '{}', '{"bookmeter":"9"}', 'bookmeter', 'auto', ?, ?, 0, 0)`,
      )
      .run(LIB, id, uuid, state, analysis);
  const openRows = () =>
    db
      .prepare(
        `SELECT calibre_uuid AS u, new_json AS n FROM proposed_changes WHERE state = 'proposed' ORDER BY calibre_uuid`,
      )
      .all() as { u: string; n: string }[];

  it('a look again proposes only what is proven or of the same title; the rest is listed, undone and written books left alone', async () => {
    const same = (uuid: string, id: number, more: Partial<Book> = {}) => {
      const page = searchPage([
        { id: String(id + 500), whole: `剣の本 ${id} (MF文庫J)`, authors: ['伊上 円'] },
      ]);
      add({
        uuid,
        id,
        title: `剣の本 ${id}`,
        authors: ['伊上円'],
        tags: ['ライトノベル'],
        hits: parseBookmeterSearch(page),
        page,
        ...more,
      });
    };
    // k: proven by its listing's own store list; m: accepted by the AI check only.
    near('k', 30, { listing: '71', by: '伊上 円', more: ' 竜の血', ids: { bookwalker: BW } });
    // c1: another edition under a subtitle of its own, holding the listing's id.
    near('c1', 33, {
      title: '竜の本 33 白き山の王の物語',
      whole: '竜の本 33 赤い空と青い海',
      listing: '73',
      by: '伊上 円',
      ids: { bookwalker: BW },
    });
    near('m', 31, { listing: '72', by: '永嶋 恵美' });
    runner.answers.set(`${LIB}:m`, { primary: 'yes', secondary: 'yes' });
    // s: the book's own title, number and author; the same for the others, which must not be written:
    // u undone in an earlier run, v undone in the daily pass, x a listing a review found wrong,
    // y one waiting for its review, z a book whose store links the user edited.
    same('s', 40);
    same('u', 41);
    same('v', 42);
    same('x', 43, {
      reask: { accepted: { id: '543' }, held: false, reviewed: { right: false, why: 'w', at: 1 } },
    });
    same('y', 44, { reask: { accepted: { id: '544' }, held: true } });
    same('z', 45);
    written('u', 41, 'undone', bookmeterAnalysisId(1));
    written('v', 42, 'undone', bookmeterNewRunId(1));
    db.prepare(
      `INSERT INTO user_fields (library_id, calibre_uuid, field, value_json, source, since) VALUES (?, 'z', 'identifiers', '{}', 'edit', 0)`,
    ).run(LIB);
    // The daily pass's rows stay; its open change goes (this look covers its books).
    db.prepare(
      `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, updated_at) VALUES (?, 's', 40, 0, 'none', 0)`,
    ).run(`${LIB}#new`);
    written('s', 40, 'proposed', bookmeterNewRunId(1));

    const p = pass();
    p.again();
    expect(p.state()).toMatchObject({ mode: 'analyse', progress: { run: 2, again: true } });
    expect(openRows()).toEqual([]);
    expect(rowsOf(`${LIB}#new`)).toHaveLength(1);
    await finish(p, BW);

    expect(openRows().map((r) => r.u)).toEqual(['k', 's']);
    expect(JSON.parse(openRows()[0].n)).toMatchObject({ bookwalker: BW, bookmeter: '71' });
    expect(JSON.parse(openRows()[1].n)).toMatchObject({ bookmeter: '540' });
    const pr = p.state().progress;
    expect(pr.counts.earlier).toBe(2); // u and v: never looked at again
    expect(rowsOf(LIB).map((r) => r.u)).not.toContain('u');
    expect(rowsOf(LIB).map((r) => r.u)).not.toContain('v');
    expect(pr.propose).toMatchObject({ proposed: 2, reviewed: 2 });
    // Listed for the reader, with what it would add, and never proposed.
    const m = p.listMatches(LIB, pr.run, 'ai', 0, 50).items.find((x) => x.uuid === 'm');
    expect(m?.proposal?.state).toBe('listed');
    expect(m?.proposal?.added.bookmeter).toBe('72');
    expect(runner.evidence.has(`${LIB}:k`)).toBe(false);
    const c1 = p.listMatches(LIB, pr.run, 'rules', 0, 50).items.find((x) => x.uuid === 'c1');
    expect(c1?.proposal?.state).toBe('listed'); // proven, but another release's
    expect(c1?.reason).toMatch(/not written: /);

    // Its spot check allows no wrong one, and On writes under this run's own id.
    expect(p.spotCounts().size).toBe(2);
    p.setVerdict('k', 'right');
    p.setVerdict('s', 'wrong');
    expect(p.spotPassed()).toBe(false);
    expect(() => p.setMode('on')).toThrow(/none wrong/);
    p.setVerdict('s', 'right');
    p.setMode('on');
    for (let i = 0; i < 40 && p.state().progress.phase !== 'done'; i++) await p.step();
    expect(planned).toEqual([bookmeterAnalysisId(2)]);
    expect(
      db
        .prepare(
          `SELECT calibre_uuid AS u FROM proposed_changes WHERE state = 'applied' ORDER BY calibre_uuid`,
        )
        .all(),
    ).toEqual([{ u: 'k' }, { u: 's' }]);

    // A second look finds nothing new to write: it ends without a spot check, and stays On.
    p.again();
    expect(p.state().mode).toBe('on');
    await finish(p, BW);
    expect(p.state().progress).toMatchObject({ phase: 'done', propose: { proposed: 0 } });
    expect(openRows()).toEqual([]);
    expect(p.spotCounts().size).toBe(0);
    expect(p.emptyLook()).toBe(true);
    expect(planned).toHaveLength(1);
  });

  it('is refused while its matches are being written, and on the daily pass', () => {
    const p = pass();
    const st = { ...p.state().progress, libraryId: LIB, phase: 'write' };
    db.prepare('UPDATE bookmeter_more_state SET progress_json = ? WHERE library_id = ?').run(
      JSON.stringify(st),
      LIB,
    );
    expect(() => p.again()).toThrow(/being written/);
    expect(p.state().progress.run).toBe(1);
    expect(() => pass(true).again()).toThrow(/daily pass/);
  });

  it("the store lists of a look again's proof have a bar, timed at Bookmeter's pace", () => {
    const p = { ...emptyBmProgress(2, LIB), phase: 'proof' as const, again: true as const };
    p.proof = { enqueued: true, asked: 300, answered: 0, failed: 0, proven: 0 };
    const zero = { queued: 0, sent: 0, answered: 0, blocked: 0, invalid: 0, failed: 0 };
    const x = { ai: zero, openSearches: 0, openQ1: 0, openStores: 100, intervalSeconds: 5 };
    expect(bookmeterBar(p, 0, x)).toEqual({
      phase: 'proof',
      done: 200,
      total: 300,
      leftMs: 500_000,
      measured: false,
    });
  });

  it("marks the pass's waiters ready when the queue gets the answer or gives up", () => {
    const r = q.enqueue(
      { site: 'bookmeter', key: 'stores:1', url: 'https://bookmeter.com/s' },
      null,
    );
    db.prepare(
      `INSERT INTO bookmeter_more_waiters (request_id, library_id, calibre_uuid, step, ready) VALUES (?, ?, 'u', 'stores', 0)`,
    ).run(r.id, LIB);
    const [c] = q.claim(tick()).requests;
    q.report(c.id, c.leaseToken, answer('{}'), clock);
    expect(db.prepare('SELECT ready FROM bookmeter_more_waiters').get()).toEqual({ ready: 1 });
  });

  it("measures the write's pace from its last 5 finished batches", () => {
    expect(pass().writePace([])).toBeNull();
    const add = db.prepare(
      `INSERT INTO batches (id, stage, library_id, kind, state, item_count, created_at, finished_at, updated_at)
       VALUES (?, 4, ?, 'apply', ?, 500, ?, ?, 0)`,
    );
    const ids: string[] = [];
    // Batch 0 long before a restart; then one batch every 100 s; the last one still applying.
    add.run('w0', LIB, 'applied', 0, 50_000);
    ids.push('w0');
    for (let i = 1; i <= 6; i++) {
      add.run(`w${i}`, LIB, 'applied', 10_000_000 + (i - 1) * 100_000, 10_000_000 + i * 100_000);
      ids.push(`w${i}`);
    }
    add.run('w7', LIB, 'claimed', 10_600_000, null);
    ids.push('w7');
    expect(pass().writePace(ids.slice(0, 1))).toEqual({ ms: 50_000, items: 500 });
    // w2-w6: from w2's planning to w6's end.
    expect(pass().writePace(ids)).toEqual({ ms: 500_000, items: 2500 });
  });

  it('reads its polled counts by index (no scan of a table that grows with the pass)', () => {
    const plan = (sql: string) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
        .map((r) => r.detail)
        .join(' | ');
    expect(
      plan(
        `SELECT state, source, COUNT(*) AS n FROM bookmeter_more_books INDEXED BY bookmeter_more_books_state WHERE library_id = 'x' GROUP BY state, source`,
      ),
    ).toMatch(/COVERING INDEX bookmeter_more_books_state/);
    expect(
      plan(
        `SELECT COUNT(*) AS n FROM bookmeter_more_waiters WHERE ready = 0 AND step IN ('stores')`,
      ),
    ).toMatch(/INDEX bookmeter_more_waiters_step/);
    expect(
      plan(
        `SELECT w.request_id FROM bookmeter_more_waiters w WHERE w.ready = 1 AND w.step = 'stores' LIMIT 200`,
      ),
    ).not.toMatch(/^SCAN w$/);
    expect(
      plan(
        `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts WHERE stage = 4 AND library_id = 'x' AND state = 'applied' AND field = 'identifiers' AND analysis_id = 'y'`,
      ),
    ).toMatch(/COVERING INDEX proposed_changes_counts/);
  });
});
