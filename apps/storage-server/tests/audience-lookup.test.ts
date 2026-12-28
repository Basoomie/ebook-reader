/**
 * Whom a new light novel is for (src/audience-lookup/): a book is filled only when BookLive and
 * both models agree, a request that failed is never an answer, and nothing is filled in Preview.
 * The fetch queue, the AI runner and both databases are the real ones; BookLive and the two
 * providers are stand-ins.
 */
import Database from 'better-sqlite3';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { AnthropicProvider, OpenAiProvider } from '../src/ai/providers';
import { audienceOfRun } from '../src/audience-lookup/report';
import { AudienceLookup, type LookupMode } from '../src/audience-lookup/service';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { migrate } from '../src/db/migrations';
import { cleanupRunner, makeAiCore } from './helpers/ai-env';
import { startAiStandin } from './helpers/ai-standin';
import { makeTempDir } from './helpers/spawn-server';

const DAY = 86_400_000;
const FILL = `<!-- ${'x'.repeat(20_000)} -->`;
const NONE = `<html>${FILL}見つかりませんでした</html>`;
/** A BookLive result list, in the markup of its search page. */
const page = (...hits: { title: string; author: string; shelf: string; category?: string }[]) =>
  `<html>${FILL}<ul>${hits
    .map(
      (h) =>
        `<li class="item clearfix"><h3><a href="/p">${h.title}</a></h3>` +
        `<span class="category-label__text">${h.category ?? 'ラノベ'}</span>` +
        `<a href="/focus/author/a_id/1">${h.author}</a>` +
        `<a href="/search/g_ids/9"><span content="${h.shelf}"></span></a></li>`,
    )
    .join('')}</ul></html>`;
const MEN = '男性向けライトノベル';
const WOMEN = '女性向けライトノベル';

let standin: { anthropicUrl: string; openaiUrl: string; calls: unknown[]; close(): unknown } | null;
afterEach(async () => {
  await standin?.close();
  standin = null;
});

async function setup() {
  const said: Record<string, string> = {};
  const failing = { on: false };
  standin = await startAiStandin({
    answer: ({ provider, user }: { provider: string; user: string }) => {
      if (failing.on) return { kind: 'error', status: 500 };
      const title = /"title": "([^"]*)"/.exec(user)![1];
      return { kind: 'json', json: { readers: said[`${title} ${provider}`] ?? said[title] } };
    },
  });
  const dir = makeTempDir('audience-lookup');
  const c = initCleanupDatabase(dir);
  if (!c.ok) throw new Error(c.error);
  const cleanup = c.db;
  cleanup.pragma('foreign_keys = OFF');
  const db = new Database(':memory:');
  migrate(db);
  db.pragma('foreign_keys = OFF');
  let now = Date.parse('2026-12-28T12:00:00Z');
  const { core } = makeAiCore({
    keys: { read: () => 'key' },
    providers: (p, key) =>
      p === 'anthropic'
        ? new AnthropicProvider(key, standin!.anthropicUrl)
        : new OpenAiProvider(key, standin!.openaiUrl),
    now: () => now,
    log: () => {},
  });
  core.updateSettings({
    spendLimitUsd: 5,
    modes: { 'claude-sonnet-5-5': 'direct', 'gpt-6.1-sol': 'direct' },
  });
  const runner = cleanupRunner(cleanup, core, { now: () => now, sleep: async () => {} });
  const queue = new FetchQueue(cleanup, dir, () => getSettings(cleanup).fetch);
  const set = { mode: 'on' as LookupMode, againDays: 30, blocked: null as string | null };
  const noClue = new Set<string>();
  const filled: Record<string, string> = {};
  const lookup = new AudienceLookup({
    db,
    cleanup,
    queue,
    runner,
    settings: () => set,
    blocked: () => set.blocked,
    noClue: () => noClue,
    fill: async (answers) => answers.forEach((a) => (filled[a.bookId] = a.side)),
    now: () => now,
    log: () => {},
  });
  const book = (
    id: string,
    o: { series?: number; author?: string | null; tags?: string[] } = {},
  ) => {
    const title = `${id}の長い物語`;
    noClue.add(id);
    db.prepare(
      `INSERT INTO books (id, library_id, title, series_id, added_at, created_at, updated_at)
       VALUES (?, 'lib', ?, ?, 0, ?, 0)`,
    ).run(id, title, o.series ?? null, now);
    if (o.series)
      db.prepare(`INSERT OR IGNORE INTO series (id, name) VALUES (?, ?)`).run(
        o.series,
        `連作${o.series}の物語`,
      );
    db.prepare(
      `INSERT INTO book_sources (id, book_id, kind, library_id, calibre_uuid, created_at, updated_at)
       VALUES (?, ?, 'calibre', 'lib', ?, 0, 0)`,
    ).run(`s${id}`, id, `u${id}`);
    for (const t of ['ライトノベル', ...(o.tags ?? [])]) {
      db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').run(t);
      db.prepare(
        'INSERT INTO book_tags (book_id, tag_id) SELECT ?, id FROM tags WHERE name = ?',
      ).run(id, t);
    }
    if (o.author !== null) {
      const name = o.author ?? '山田太郎';
      db.prepare('INSERT OR IGNORE INTO authors (name) VALUES (?)').run(name);
      db.prepare(
        'INSERT INTO book_authors (book_id, author_id, position) SELECT ?, id, 0 FROM authors WHERE name = ?',
      ).run(id, name);
    }
    db.prepare('INSERT INTO book_audience (book_id, auto) VALUES (?, 4)').run(id);
    const evidence = {
      v: 1,
      title,
      authors: [],
      format: 'light novel',
      description: 'd',
      store_categories: [],
      opening_text: null,
      store_notes: [],
    };
    cleanup
      .prepare(
        `INSERT INTO ai_items (stage, item_key, evidence, evidence_version, evidence_hash, updated_at)
         VALUES ('calibre5', ?, ?, 1, 'h', ?)`,
      )
      .run(`lib:u${id}`, gzipSync(JSON.stringify(evidence)), now);
    return title;
  };
  /** A daily run that read the books, over long enough for the lookup to begin. */
  const run = () => {
    const id = cleanup
      .prepare(
        `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, library_id, started_at, finished_at)
         VALUES ('schedule', 'on', 'done', 'done', 'lib', ?, ?)`,
      )
      .run(now - 1000, now + 1000).lastInsertRowid as number;
    now += 3_600_000;
    return id;
  };
  const asked: string[] = [];
  /** The fetch container answers everything that is due; `status` null = the request failed. */
  const answer = (body: string | ((q: string) => string), status: number | null = 200) => {
    for (let i = 0; i < 40; i++) {
      now += 10_000;
      const { requests } = queue.claim(now, 0, '1.11.1');
      for (const r of requests) {
        const q = new URL(r.url).searchParams.get('keyword')!;
        asked.push(q);
        const text = typeof body === 'string' ? body : body(q);
        queue.report(
          r.id,
          r.leaseToken,
          {
            status,
            ms: 1,
            error: status === null ? 'timeout' : null,
            body: status === null ? null : brotliCompressSync(Buffer.from(text)),
            encoding: 'br',
          } as Parameters<FetchQueue['report']>[2],
          now,
        );
      }
    }
  };
  const tick = async () => {
    for (let i = 0; i < 4; i++) {
      await lookup.tick();
      await runner.settle();
    }
  };
  const why = (id: string) =>
    db.prepare('SELECT why FROM audience_lookups WHERE book_id = ?').pluck().get(id);
  const rows = () => db.prepare('SELECT COUNT(*) FROM audience_lookups').pluck().get();
  return {
    db,
    cleanup,
    queue,
    lookup,
    set,
    noClue,
    filled,
    said,
    failing,
    asked,
    book,
    run,
    answer,
    tick,
    why,
    rows,
    pass: (ms: number) => void (now += ms),
  };
}

describe('a new light novel the rules have no clue for', () => {
  it('is filled only when BookLive and both models agree', async () => {
    const t = await setup();
    await t.lookup.tick(); // switched on: what comes from now on is new
    const by: Record<string, string> = {};
    const add = (id: string, shelf: string, o?: Parameters<typeof t.book>[1]) =>
      (by[t.book(id, o)] = shelf);
    add('men', MEN);
    add('women', WOMEN);
    add('disagree', MEN);
    add('unsure', MEN);
    add('heroine', MEN, { tags: ['女性主人公'] });
    add('sister', MEN, { series: 1 });
    t.book('sister2', { series: 1 });
    t.noClue.delete('sister2');
    t.db.prepare("UPDATE book_audience SET mine = 2 WHERE book_id = 'sister2'").run();
    by['連作1の物語'] = MEN;
    t.book('nobody', { author: null });
    t.book('has a clue');
    t.noClue.delete('has a clue');
    for (const [title, v] of [
      ['men', 'men'],
      ['women', 'women'],
      ['disagree', 'men'],
      ['unsure', 'men'],
    ])
      t.said[`${title}の長い物語`] = v;
    t.said['disagreeの長い物語 openai'] = 'women';
    t.said['unsureの長い物語 anthropic'] = 'unclear';
    const run = t.run();
    await t.tick();
    t.answer((q) => {
      const title = Object.keys(by).find((x) => x.startsWith(q))!;
      return page({ title, author: '山田 太郎', shelf: by[title] });
    });
    await t.tick();
    expect(t.filled).toEqual({ men: 'M', women: 'F' });
    expect(['disagree', 'unsure', 'heroine', 'sister', 'nobody', 'has a clue'].map(t.why)).toEqual([
      'a model says otherwise',
      'a model is not sure',
      'men, but only a female lead',
      'a volume says otherwise',
      'no author on record',
      undefined,
    ]);
    // Only the four books BookLive could answer were paid for, and the run's report says it all.
    expect(t.cleanup.prepare('SELECT COUNT(*) FROM ai_requests').pluck().get()).toBe(8);
    const r = audienceOfRun(t.db, t.cleanup, run)!;
    expect(r).toMatchObject({ filled: 2, preview: 0, notKnown: 5, waiting: 0 });
    expect(r.costUsd).toBeGreaterThan(0);
  });

  it('a book there before it was switched on, and one of an unfinished run, are not asked', async () => {
    const t = await setup();
    t.book('old');
    t.run();
    t.set.mode = 'off';
    await t.tick();
    t.set.mode = 'on';
    await t.tick();
    t.book('waiting');
    t.cleanup
      .prepare(
        `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, library_id, started_at)
         VALUES ('now', 'on', 'running', 'read', 'lib', 0)`,
      )
      .run();
    await t.tick();
    expect(t.rows()).toBe(0);
    t.cleanup.prepare("DELETE FROM calibre_arrival_runs WHERE state = 'running'").run();
    t.set.blocked = 'no key';
    t.run();
    await t.tick();
    expect(t.rows()).toBe(0);
    expect(t.lookup.waiting).toBe('no key');
  });

  it('Preview fills nothing; On then uses its answers without asking again', async () => {
    const t = await setup();
    t.set.mode = 'preview';
    await t.tick();
    const title = t.book('a');
    t.said[title] = 'men';
    const run = t.run();
    await t.tick();
    t.answer(page({ title, author: '山田太郎', shelf: MEN }));
    await t.tick();
    expect(t.filled).toEqual({});
    expect(audienceOfRun(t.db, t.cleanup, run)).toMatchObject({ filled: 0, preview: 1 });
    const calls = standin!.calls.length;
    t.set.mode = 'on';
    await t.tick();
    expect(t.filled).toEqual({ a: 'M' });
    expect(standin!.calls).toHaveLength(calls);
  });

  it('a refusal or a failure is asked again; "not there" once more after 30 days', async () => {
    const t = await setup();
    await t.tick();
    const title = t.book('a');
    t.said[title] = 'men';
    t.run();
    await t.tick();
    // The site's "too busy" page is no answer, nor is a 404 that doesn't say "nothing found".
    t.answer('<html>アクセスが集中しています</html>', 404);
    await t.tick();
    expect(t.why('a')).toBeNull();
    t.cleanup.prepare('UPDATE fetch_requests SET state = ?, next_at = 0').run('queued');
    t.queue.resume('booklive');
    t.pass(7 * 3_600_000);
    t.answer(NONE, 404);
    await t.tick();
    expect(t.why('a')).toBe('no results');
    const before = t.asked.length;
    t.pass(29 * DAY);
    await t.tick();
    t.answer(NONE, 404);
    expect(t.asked).toHaveLength(before);
    t.pass(2 * DAY);
    await t.tick();
    t.answer(page({ title, author: '山田太郎', shelf: MEN }));
    // A model that fails is asked again another day, and is no answer meanwhile.
    t.failing.on = true;
    await t.tick();
    expect(t.filled).toEqual({});
    expect(t.why('a')).toBe('no results');
    t.failing.on = false;
    t.pass(DAY);
    await t.tick();
    expect(t.filled).toEqual({ a: 'M' });
  });

  it('a "nothing found" page is read: the book can stand below it, among the closest ones', async () => {
    const t = await setup();
    await t.tick();
    const there = t.book('a');
    const other = t.book('b');
    t.said[there] = 'men';
    t.said[other] = 'men';
    t.run();
    await t.tick();
    const below = page({ title: there, author: '山田太郎', shelf: MEN });
    t.answer((q) => (there.includes(q) ? NONE.replace('</html>', '') + below : NONE), 404);
    await t.tick();
    expect(t.filled).toEqual({ a: 'M' });
    expect(t.why('b')).toBe('no results');
  });

  it('a refusal (403) makes the site wait and pause, and no book loses its turn', async () => {
    const t = await setup();
    await t.tick();
    for (let i = 0; i < 20; i++) t.book(`b${i}`);
    t.run();
    await t.tick();
    for (let i = 0; i < 30; i++) t.answer('<p>アクセスは制限されています。</p>', 403);
    await t.tick();
    // 20 books waiting, 5 hours of refusals: 8 requests, then the pause (which raises the alert).
    expect(t.asked).toHaveLength(8);
    const site = t.cleanup.prepare("SELECT paused_reason FROM fetch_sites WHERE site = 'booklive'");
    expect(site.pluck().get()).toBe('8 refusals in a row');
    expect(t.cleanup.prepare('SELECT DISTINCT state FROM fetch_requests').pluck().all()).toEqual([
      'queued',
    ]);
    expect(t.why('b0')).toBeNull();
  });
});
