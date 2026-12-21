/**
 * "What readers say" (2026-12-06): the pure rules (round 3's fixes a-d) and the service on a
 * stand-in provider: the steps, the minimum, learners-only books, writing again only after
 * enough new reviews, a restart going on from stored answers, the monthly limit, Regenerate,
 * translations, the read-ahead and the routes.
 */
import type Database from 'better-sqlite3';
import express from 'express';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiCore } from '../src/ai/core';
import type { CallInput, CallResult, ProviderClient } from '../src/ai/providers';
import { AiRunner } from '../src/ai/runner';
import { ReadersSay, cardKeyOf, dueAgain } from '../src/reviews/readers-say';
import {
  READERS_SAY_TASKS,
  cardInputs,
  freeReviews,
  rewriteTargets,
  samePoint,
  parseCheck,
  shownPoints,
  validCites,
  type ModelReview,
  type WrittenPoint,
} from '../src/reviews/readers-say-specs';
import { openReviewsDb } from '../src/reviews/reviews-db';
import { createReviewsRouter } from '../src/reviews/routes';
import { BookReviews } from '../src/reviews/service';
import { writeSet, type StoredReview } from '../src/reviews/store';
import { makeAiCore } from './helpers/ai-env';
import { makeTempDir } from './helpers/spawn-server';
import { until } from './helpers/wait';

/** The part of a run's wait the drain reads. */
interface AiWaitLike {
  kind: string;
  nextUsd?: number;
}

const MODEL = 'claude-sonnet-5-5';

// ---------------------------------------------------------------------------------------------
// pure rules

const rv = (id: string, site: ModelReview['site'] = 'bookmeter'): ModelReview => ({
  id,
  site,
  reviewId: `r-${id}`,
  stars: null,
  nice: null,
  title: null,
  text: `text ${id}`,
});

describe('the pure rules', () => {
  it('keeps only spoiler-free reviews and removes Natively’s marked parts', () => {
    const base = {
      author: null,
      date: null,
      stars: null,
      nice: 1,
      favorites: null,
      title: null,
      verified: false,
    };
    const out = freeReviews({
      bookmeter: [
        { ...base, id: 'a', spoiler: 'none', text: '良い', parts: null },
        { ...base, id: 'b', spoiler: 'flag', text: '犯人は…', parts: null },
        { ...base, id: 'c', spoiler: 'self', text: 'ネタバレ', parts: null },
      ],
      natively: [
        {
          ...base,
          id: 'n',
          spoiler: 'parts',
          text: 'Easy. The hero dies.',
          parts: [
            { text: 'Easy.', spoiler: false },
            { text: 'The hero dies.', spoiler: true },
          ],
        },
      ],
    });
    expect(out.map((r) => r.id)).toEqual(['B1', 'N1']);
    expect(out[1].text).toBe('Easy.');
    expect(out.map((r) => r.text).join(' ')).not.toContain('dies');
  });

  it('decides the minimum in code (fix d), learners-only books get only the learners’ line', () => {
    const m = { minReviews: 8, minBookmeter: 5, minLearners: 2 };
    const seven = [1, 2, 3, 4]
      .map((i) => rv(`B${i}`))
      .concat([1, 2, 3].map((i) => rv(`A${i}`, 'amazon_jp')));
    expect(cardInputs(seven, m).main).toBe(false);
    expect(cardInputs([...seven, rv('B5')], m).main).toBe(true);
    expect(
      cardInputs(
        [1, 2, 3, 4, 5].map((i) => rv(`B${i}`)),
        m,
      ).main,
    ).toBe(true);
    const learners = cardInputs([rv('N1', 'natively'), rv('N2', 'natively')], m);
    expect(learners).toMatchObject({ main: false, learners: true });
    expect(learners.reviews.map((r) => r.id)).toEqual(['N1', 'N2']);
  });

  it('keeps known cites only; learners cite learners and main points never do', () => {
    const reviews = [rv('B1'), rv('N1', 'natively')];
    expect(
      validCites({ kind: 'liked', text: 'x', cites: ['B1', 'N1', 'B9'] }, reviews)?.cites,
    ).toEqual(['B1']);
    expect(
      validCites({ kind: 'learners', text: 'x', cites: ['B1', 'N1'] }, reviews)?.cites,
    ).toEqual(['N1']);
    expect(validCites({ kind: 'liked', text: 'x', cites: ['B9'] }, reviews)).toBeNull();
  });

  it('never rewrites the overall point (fix a)', () => {
    const points: WrittenPoint[] = [
      { kind: 'overall', text: '好評', cites: ['B1'] },
      { kind: 'liked', text: '絵が綺麗', cites: ['B1'] },
    ];
    const check = {
      points: [
        { i: 0, support: 'partly', spoiler: false, sameAs: '', note: 'n' },
        { i: 1, support: 'no', spoiler: false, sameAs: '', note: 'n' },
      ],
    };
    expect(rewriteTargets(points, check).map((f) => f.i)).toEqual([1]);
  });

  it('drops a rewritten point that repeats one on the card (fix b)', () => {
    expect(samePoint('絵が綺麗で好みだと好評', '絵が綺麗で好みだという声がある')).toBe(true);
    expect(samePoint('絵が綺麗', '展開が急ぎ足')).toBe(false);
    const first: WrittenPoint[] = [
      { kind: 'liked', text: '絵が綺麗で好みだと好評', cites: ['B1'] },
      { kind: 'criticised', text: '展開が急ぎ足', cites: ['B2'] },
    ];
    const check1 = {
      points: [
        { i: 0, support: 'yes', spoiler: false, sameAs: '', note: '' },
        { i: 1, support: 'no', spoiler: false, sameAs: '', note: 'x' },
      ],
    };
    const fixed: WrittenPoint[] = [
      { kind: 'criticised', text: '絵が綺麗で好みだという声がある', cites: ['B1'] },
      { kind: 'suits', text: '学園ものが好きな人向け', cites: ['B3'] },
      { kind: 'liked', text: '会話のテンポが良い', cites: ['B4'] },
    ];
    const check2 = {
      points: [
        { i: 0, support: 'yes', spoiler: false, sameAs: '', note: '' },
        { i: 1, support: 'yes', spoiler: false, sameAs: 'S0', note: '' },
        { i: 2, support: 'yes', spoiler: false, sameAs: '', note: '' },
      ],
    };
    expect(shownPoints(first, check1, fixed, check2).map((p) => p.text)).toEqual([
      '絵が綺麗で好みだと好評',
      '会話のテンポが良い',
    ]);
  });

  it('counts only the cited reviews that back a point', () => {
    const first: WrittenPoint[] = [
      { kind: 'liked', text: '百合に馴染みがなくても楽しめる', cites: ['B1', 'A2'] },
      { kind: 'liked', text: '絵が綺麗', cites: ['B3'] },
      { kind: 'criticised', text: '展開が急ぎ足', cites: ['B4', 'B5'] },
    ];
    const v = (i: number, unbacked: string[]) => ({
      i,
      support: 'yes',
      spoiler: false,
      sameAs: '',
      unbacked,
      note: '',
    });
    const check1 = { points: [v(0, ['A2']), v(1, ['B3']), v(2, [])] };
    expect(shownPoints(first, check1, [], null)).toEqual([
      { kind: 'liked', text: '百合に馴染みがなくても楽しめる', cites: ['B1'] },
      { kind: 'criticised', text: '展開が急ぎ足', cites: ['B4', 'B5'] },
    ]);
    expect(
      parseCheck({ points: [{ i: 0, support: 'yes', unbacked: [' A2 '] }], missing: '' }),
    ).toMatchObject({ points: [{ unbacked: ['A2'] }] });
  });

  it('is due again only after enough new reviews', () => {
    const s = { readersSayRewriteNew: 5, readersSayRewriteShare: 25 };
    const old = Array.from({ length: 30 }, (_, i) => `b:${i}`);
    expect(dueAgain(old, [...old], s)).toBe(false);
    expect(dueAgain(old, [...old.slice(4), 'n1', 'n2', 'n3', 'n4'], s)).toBe(false);
    expect(dueAgain(old, [...old.slice(5), 'n1', 'n2', 'n3', 'n4', 'n5'], s)).toBe(true);
    expect(
      dueAgain(
        ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
        ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'x', 'y'],
        s,
      ),
    ).toBe(true);
  });

  it('keys a card by its sources', () => {
    expect(cardKeyOf({ natively: 'n', bookmeter: '1' })).toBe('bookmeter:1|natively:n');
    expect(cardKeyOf({})).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// the service on a stand-in provider

interface Call {
  schema: string;
  user: string;
}

interface StandIn {
  calls: Call[];
  /** The writer's points (with cites as review ids the test knows). */
  write: (u: string) => { points: WrittenPoint[]; learners: { text: string; cites: string[] } };
  /** A point's verdict by its text. */
  verdict: (text: string) => {
    support: 'yes' | 'partly' | 'no';
    spoiler?: boolean;
    sameAs?: string;
  };
  rewrite: (text: string) => string | null;
  refuse: boolean;
}

function points(u: string): { i: number; text: string }[] {
  const part = u.split("The card's points to judge:\n")[1] ?? '';
  return [...part.matchAll(/^(\d+)\. \([a-z]+\) \[cites [^\]]*\] (.*)$/gm)].map((m) => ({
    i: Number(m[1]),
    text: m[2],
  }));
}

function standIn(s: StandIn): (p: 'anthropic' | 'openai') => ProviderClient {
  return (provider) => ({
    provider,
    listModels: async () => [MODEL],
    call: async (input: CallInput): Promise<CallResult> => {
      const schema = input.schema?.name ?? '';
      s.calls.push({ schema, user: input.user });
      const usage = { input: 3000, output: 600, cacheRead: 0, cacheWrite: 0 };
      if (s.refuse) return { kind: 'blocked', detail: 'refusal', text: null, usage };
      let json: unknown;
      if (schema === 'readers_say_write') json = s.write(input.user);
      else if (schema === 'readers_say_check')
        json = {
          points: points(input.user).map((p) => {
            const v = s.verdict(p.text);
            return {
              i: p.i,
              support: v.support,
              spoiler: !!v.spoiler,
              unbacked: [],
              same_as: v.sameAs ?? '',
              note: v.support === 'yes' ? '' : 'not in the reviews',
            };
          }),
          missing: '',
        };
      else if (schema === 'readers_say_rewrite') {
        const items = [...input.user.matchAll(/^(\d+)\. \(([a-z]+)\) \[cites ([^\]]*)\] (.*)$/gm)];
        json = {
          points: items.map((m) => {
            const t = s.rewrite(m[4]);
            return { i: Number(m[1]), drop: t === null, text: t ?? '', cites: m[3].split(',') };
          }),
        };
      } else if (schema === 'readers_say_translate') {
        const ps = [...input.user.matchAll(/^\d+\. (.*)$/gm)].map((m) => `EN ${m[1]}`);
        json = { points: ps, learners: '' };
      } else throw new Error(`unexpected ${schema}`);
      return { kind: 'answered', text: JSON.stringify(json), json, usage };
    },
    submitBatch: async () => {
      throw new Error('no batches');
    },
    batchStatus: async () => {
      throw new Error('no batches');
    },
    batchResults: async () => [],
    cancelBatch: async () => {},
  });
}

const services: ReadersSay[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.stop();
});

interface Env {
  main: Database.Database;
  rdb: Database.Database;
  core: AiCore;
  reviews: BookReviews;
  rs: ReadersSay;
  stand: StandIn;
  book: string;
  twin: string;
  restart(): ReadersSay;
  drain(): Promise<void>;
  addReviews(
    site: 'bookmeter' | 'amazon_jp' | 'natively',
    n: number,
    o?: { from?: number; spoiler?: StoredReview['spoiler'] },
  ): void;
}

const DEFAULT_WRITE: StandIn['write'] = (u) => {
  const ids = [...u.matchAll(/^\[([BAN]\d+)\]/gm)].map((m) => m[1]);
  const b = ids.filter((i) => !i.startsWith('N'));
  return {
    points: u.includes('MAIN POINTS: yes')
      ? [
          { kind: 'overall', text: '全体として好評', cites: b },
          { kind: 'liked', text: '絵が綺麗だと好評', cites: b.slice(0, 3) },
          { kind: 'liked', text: '会話のテンポが良い', cites: b.slice(3, 5) },
          { kind: 'criticised', text: '主人公が最後に死ぬのが悲しい', cites: b.slice(5, 6) },
          { kind: 'suits', text: '多くの人に勧めたい', cites: b.slice(6, 8) },
        ]
      : [],
    learners: u.includes('LEARNERS LINE: yes')
      ? { text: '学習者には語彙が易しいと好評', cites: ids.filter((i) => i.startsWith('N')) }
      : { text: '', cites: [] },
  };
};

const DEFAULT_VERDICT: StandIn['verdict'] = (t) =>
  t.includes('死ぬ')
    ? { support: 'yes', spoiler: true }
    : t.includes('多く')
      ? { support: 'partly' }
      : t.includes('全体')
        ? { support: 'partly' }
        : { support: 'yes' };

const DEFAULT_REWRITE: StandIn['rewrite'] = (t) =>
  t.includes('死ぬ')
    ? '絵が綺麗だという声がある'
    : t.includes('多く')
      ? '学園ものが好きな人に向く'
      : null;

function setup(o: { limit?: number } = {}): Env {
  const dir = makeTempDir('readers-say');
  const stand: StandIn = {
    calls: [],
    write: DEFAULT_WRITE,
    verdict: DEFAULT_VERDICT,
    rewrite: DEFAULT_REWRITE,
    refuse: false,
  };
  const { core, db: main } = makeAiCore({
    dir,
    keys: { read: () => 'key' },
    providers: standIn(stand),
  });
  core.updateSettings({ spendLimitUsd: o.limit ?? 30, modes: { [MODEL]: 'direct' } });
  const t0 = Date.now();
  main
    .prepare(
      `INSERT INTO libraries (id, folder, name, language, enabled, discovered_at, updated_at) VALUES ('lib1', 'lib', 'Lib', 'ja', 1, ?, ?)`,
    )
    .run(t0, t0);
  main.prepare(`INSERT INTO authors (id, name) VALUES (1, '潮田ナギ')`).run();
  const ids: string[] = [];
  for (const [id, title] of [
    ['book-1', '灯台の夜'],
    ['book-2', '灯台の夜（新装版）'],
    ['book-3', '海の本'],
  ]) {
    main
      .prepare(
        `INSERT INTO books (id, library_id, title, description, added_at, created_at, updated_at)
         VALUES (?, 'lib1', ?, '灯台守の少女の物語。', ?, ?, ?)`,
      )
      .run(id, title, t0, t0, t0);
    main
      .prepare('INSERT INTO book_authors (book_id, author_id, position) VALUES (?, 1, 0)')
      .run(id);
    ids.push(id);
  }
  // book-1 and book-2 share their sources (one card); book-3 has none.
  for (const b of ['book-1', 'book-2'])
    for (const [type, value] of [
      ['bookmeter', '111'],
      ['amazon_jp', 'B000000001'],
      ['natively', 'nat-1'],
    ])
      main
        .prepare('INSERT INTO book_identifiers (book_id, type, value) VALUES (?, ?, ?)')
        .run(b, type, value);
  const rdb = openReviewsDb(path.join(dir, 'reviews.db'));
  const reviews = new BookReviews({ db: rdb, mainDb: main, queue: () => null, cacheDir: null });
  const make = () => {
    const runner = new AiRunner({
      db: rdb,
      core,
      source: 'reviews',
      featureOf: () => 'reviews',
      modelFor: (task) =>
        Object.values(READERS_SAY_TASKS).includes(task) ? reviews.settings().readersSayModel : '',
      sleep: async () => {},
    });
    const rs = new ReadersSay({
      db: rdb,
      main,
      core,
      runner,
      settings: () => reviews.settings(),
      idsOf: (b) => reviews.bookIds(b),
      reading: (site, id) => reviews.isReading(site, id),
      intervalMs: 1e9,
    });
    reviews.readersSay = rs;
    rs.start();
    services.push(rs);
    return rs;
  };
  const sets: Record<string, StoredReview[]> = { bookmeter: [], amazon_jp: [], natively: [] };
  const siteIds = { bookmeter: '111', amazon_jp: 'B000000001', natively: 'nat-1' };
  const env: Env = {
    main,
    rdb,
    core,
    reviews,
    rs: make(),
    stand,
    book: 'book-1',
    twin: 'book-2',
    restart() {
      env.rs.stop();
      env.rs = make();
      return env.rs;
    },
    async drain() {
      await until('no review summary or translation left to write', async () => {
        await env.rs.pass();
        const open = rdb
          .prepare(
            `SELECT (SELECT COUNT(*) FROM reader_cards WHERE state IN ('queued', 'writing')) +
                    (SELECT COUNT(*) FROM reader_card_translations WHERE state = 'queued') AS n`,
          )
          .get() as { n: number };
        if (!open.n) return true;
        // Or every card still open waits at the monthly limit, and the limit is still reached
        // (nothing more happens until it is raised).
        const runs = [
          ...(
            env.rs as unknown as { runs: Map<string, { h: { wait: AiWaitLike | null } }> }
          ).runs.values(),
        ];
        const queued = rdb
          .prepare(`SELECT COUNT(*) AS n FROM reader_cards WHERE state = 'queued'`)
          .get() as { n: number };
        const room = core.room();
        return (
          !queued.n &&
          runs.length > 0 &&
          runs.every(
            (r) =>
              r.h.wait?.kind === 'limit_reached' &&
              room.limitUsd !== null &&
              room.spentUsd + room.reservedUsd + (r.h.wait.nextUsd ?? 0) > room.limitUsd,
          )
        );
      });
    },
    addReviews(site, n, opts = {}) {
      const from = opts.from ?? sets[site].length;
      for (let i = from; i < from + n; i++)
        sets[site].push({
          id: `${site}-${i}`,
          author: null,
          date: null,
          stars: 4,
          nice: 100 - i,
          favorites: null,
          spoiler: opts.spoiler ?? 'none',
          title: null,
          text: `${site} review ${i}: とても面白かった`,
          parts: null,
          verified: false,
        });
      writeSet(
        rdb,
        site,
        siteIds[site],
        { state: 'ok', total: sets[site].length },
        Date.now(),
        sets[site],
      );
    },
  };
  return env;
}

const schemas = (e: Env) => e.stand.calls.map((c) => c.schema);

describe('What readers say on a stand-in provider', () => {
  it('writes nothing below the minimum and costs nothing', async () => {
    const e = setup();
    e.addReviews('bookmeter', 4);
    e.addReviews('bookmeter', 3, { spoiler: 'flag' });
    expect(e.rs.view(e.book, true).state).toBe('below');
    await e.drain();
    expect(e.stand.calls).toHaveLength(0);
    expect(e.rs.view('book-3', true).state).toBe('below');
  });

  it('writes, checks, rewrites and shows only points that pass (fixes a and b)', async () => {
    const e = setup();
    e.addReviews('bookmeter', 6);
    e.addReviews('amazon_jp', 3);
    e.addReviews('bookmeter', 2, { spoiler: 'flag' });
    expect(e.rs.view(e.book, false).state).toBe('below');
    expect(e.rs.view(e.book, true).state).toMatch(/queued|writing/);
    await e.drain();
    const v = e.rs.view(e.book, false);
    expect(v.state).toBe('ok');
    // overall (partly): dropped, never rewritten; the spoiler rewritten into a repeat: dropped;
    // "多く" rewritten and passed.
    expect(v.points.map((p) => p.text)).toEqual([
      '絵が綺麗だと好評',
      '会話のテンポが良い',
      '学園ものが好きな人に向く',
    ]);
    expect(v.points[0].cites).toEqual([
      { site: 'bookmeter', reviewId: 'bookmeter-0' },
      { site: 'bookmeter', reviewId: 'bookmeter-1' },
      { site: 'bookmeter', reviewId: 'bookmeter-2' },
    ]);
    expect(v.fromReviews).toBe(9);
    expect(v.lang).toBe('ja');
    expect(schemas(e)).toEqual([
      'readers_say_write',
      'readers_say_check',
      'readers_say_rewrite',
      'readers_say_check',
    ]);
    const rewrite = e.stand.calls[2].user;
    expect(rewrite).not.toContain('全体として好評');
    // The flagged reviews were never given to the models; the description was.
    expect(e.stand.calls[0].user).not.toContain('bookmeter review 7');
    expect(e.stand.calls[0].user).toContain('灯台守の少女の物語。');
    expect(e.stand.calls[0].user).toContain('WRITE IN: Japanese');
    // The recheck sees the points already passed (S0…).
    expect(e.stand.calls[3].user).toContain('S0. (liked) 絵が綺麗だと好評');
    // The twin with the same sources shares the card.
    expect(e.rs.view(e.twin, true).points).toHaveLength(3);
    await e.drain();
    expect(e.stand.calls).toHaveLength(4);
  });

  it('shows nothing when fewer than 2 points pass', async () => {
    const e = setup();
    e.stand.verdict = (t) => (t.includes('絵') ? { support: 'yes' } : { support: 'no' });
    e.stand.rewrite = () => null;
    e.addReviews('bookmeter', 8);
    e.rs.view(e.book, true);
    await e.drain();
    const v = e.rs.view(e.book, true);
    expect(v.state).toBe('none');
    expect(v.points).toEqual([]);
  });

  it('writes only the learners’ line for a book with learner reviews only', async () => {
    const e = setup();
    e.addReviews('natively', 3);
    e.rs.view(e.book, true);
    await e.drain();
    const v = e.rs.view(e.book, false);
    expect(v.state).toBe('ok');
    expect(v.points).toEqual([]);
    expect(v.learners?.text).toBe('学習者には語彙が易しいと好評');
    expect(v.learners?.cites.every((c) => c.site === 'natively')).toBe(true);
    expect(e.stand.calls[0].user).toContain('MAIN POINTS: no');
  });

  it('waits for reviews still being read', async () => {
    const e = setup();
    e.addReviews('bookmeter', 8);
    e.rdb
      .prepare(
        `INSERT INTO bookmeter_requests (site_id, page, request_id, priority, asked_at) VALUES ('111', 0, 1, 100, 0)`,
      )
      .run();
    expect(e.rs.view(e.book, true).state).toBe('reviews');
    await e.drain();
    expect(e.stand.calls).toHaveLength(0);
  });

  it('writes again only after enough new reviews, and Regenerate at once', async () => {
    const e = setup();
    e.addReviews('bookmeter', 30);
    e.rs.view(e.book, true);
    await e.drain();
    const before = e.stand.calls.length;
    e.addReviews('bookmeter', 4);
    e.rs.view(e.book, true);
    await e.drain();
    expect(e.stand.calls.length).toBe(before);
    e.addReviews('bookmeter', 1);
    const updating = e.rs.view(e.book, true);
    // The old card stays shown while the new one is written.
    expect(updating.points).toHaveLength(3);
    await e.drain();
    expect(e.stand.calls.length).toBe(before * 2);
    e.rs.regenerate(e.book);
    await e.drain();
    expect(e.stand.calls.length).toBe(before * 3);
  });

  it('goes on from the stored answers after a restart', async () => {
    const e = setup();
    e.addReviews('bookmeter', 8);
    e.rs.view(e.book, true);
    // Only the write is answered before the restart.
    await e.rs.pass();
    await until('waiting while !e.stand.calls.length', () => e.stand.calls.length);
    const asked = e.stand.calls.length;
    expect(asked).toBeGreaterThanOrEqual(1);
    e.restart();
    await e.drain();
    expect(e.rs.view(e.book, false).state).toBe('ok');
    expect(schemas(e).filter((s) => s === 'readers_say_write')).toHaveLength(1);
  });

  it('waits at the monthly limit, in plain words', async () => {
    const e = setup({ limit: 0.000001 });
    e.addReviews('bookmeter', 8);
    e.rs.view(e.book, true);
    await e.drain();
    const v = e.rs.view(e.book, true);
    expect(v.state).toBe('writing');
    expect(v.wait).toContain('monthly AI spending limit');
    expect(e.stand.calls).toHaveLength(0);
    e.core.updateSettings({ spendLimitUsd: 30 });
    await e.drain();
    expect(e.rs.view(e.book, false).state).toBe('ok');
  });

  it('says a refusal in plain words and tries again only after a day', async () => {
    const e = setup();
    e.stand.refuse = true;
    e.addReviews('bookmeter', 8);
    e.rs.view(e.book, true);
    await e.drain();
    const v = e.rs.view(e.book, true);
    expect(v.state).toBe('failed');
    expect(v.error).toMatch(/refused to write it/);
    const n = e.stand.calls.length;
    e.stand.refuse = false;
    e.rs.view(e.book, true);
    await e.drain();
    expect(e.stand.calls.length).toBe(n);
  });

  it('translates the card for the language buttons', async () => {
    const e = setup();
    e.addReviews('bookmeter', 8);
    e.rs.view(e.book, true);
    await e.drain();
    expect(e.rs.translation(e.book, 'en').state).toBe('none');
    expect(() => e.rs.translate(e.book, 'ja')).toThrow(/own language/);
    expect(e.rs.translate(e.book, 'en').state).toBe('queued');
    await e.drain();
    const t = e.rs.translation(e.book, 'en');
    expect(t.state).toBe('done');
    expect(t.points?.[0]).toBe('EN 絵が綺麗だと好評');
  });

  it('writes the read-ahead list’s cards by batch, up to the setting', async () => {
    const e = setup();
    e.addReviews('bookmeter', 8);
    e.reviews.saveSettings({ readersSayAheadQueued: 1 });
    await e.rs.aheadRound([e.book, e.twin, 'book-3']);
    const row = e.rdb.prepare('SELECT direct, state FROM reader_cards').all();
    expect(row).toEqual([{ direct: 0, state: 'queued' }]);
    await e.drain();
    expect(e.rdb.prepare('SELECT DISTINCT stage FROM ai_requests ORDER BY stage').all()).toEqual([
      { stage: 'rs.check.b' },
      { stage: 'rs.rewrite.b' },
      { stage: 'rs.write.b' },
    ]);
    await e.rs.aheadRound([e.book, e.twin, 'book-3']);
    expect(e.rs.progress()).toMatchObject({ listed: 1, done: 1 });
    e.reviews.saveSettings({ readersSayAhead: false });
    await e.rs.aheadRound([e.book]);
    expect(e.rs.progress().on).toBe(false);
  });

  it('answers through the routes', async () => {
    const e = setup();
    e.addReviews('bookmeter', 8);
    const app = express();
    app.use(express.json());
    app.use(createReviewsRouter(e.reviews));
    app.use(
      (
        err: { status?: number; code?: string },
        _req: unknown,
        res: express.Response,
        _next: unknown,
      ) => {
        res.status(err.status ?? 500).json({ code: err.code });
      },
    );
    const first = await request(app).get(`/reviews/book/${e.book}/readers-say?ask=1`);
    expect(first.status).toBe(200);
    expect(['queued', 'writing']).toContain(first.body.state);
    await e.drain();
    const ok = await request(app).get(`/reviews/book/${e.book}/readers-say`);
    expect(ok.body.points).toHaveLength(3);
    expect((await request(app).get('/reviews/book/nope/readers-say')).status).toBe(404);
    const tr = await request(app)
      .post(`/reviews/book/${e.book}/readers-say/translation`)
      .send({ lang: 'en' });
    expect(tr.body.state).toBe('queued');
    const regen = await request(app).post(`/reviews/book/book-3/readers-say`);
    expect(regen.status).toBe(409);
    const bad = await request(app).put('/reviews/settings').send({ readersSayMinReviews: 0 });
    expect(bad.status).toBe(400);
  });
});
