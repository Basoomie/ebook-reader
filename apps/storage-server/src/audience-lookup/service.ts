/**
 * Whom a NEW light novel is for, when the Audience rules find nothing to go on (the user,
 * 2026-12-28: "List and automatic", "Build it"; docs/design/audience-automatic.md). After a daily
 * run, for each such book: one BookLive search (the fetch container); where BookLive answers, two
 * models judge the book without being told its answer; only when all three agree is it filled.
 *
 *   off      nothing is asked
 *   preview  everything is asked and kept, no book is filled
 *   on       the answers fill the books, those of a Preview too
 *
 * One row per book in ttsu.db `audience_lookups`: search → ask → done, resumable. A request or a
 * question that failed is asked again and never counts as an answer; "BookLive doesn't have it" is
 * asked once more after `againDays`. The answers themselves are the Audience's (`fill`).
 */
import type Database from 'better-sqlite3';
import type { AiRunner } from '../ai/runner';
import { waitText } from '../ai/waits';
import type { FetchQueue } from '../cleanup/stage4/queue';
import { booklive, parseHits, searchRequest, type Side } from './booklive';
import { newBooks, readNewBook, type NewBook } from './books';
import { AUDIENCE_ROLES, AUDIENCE_SPEC, type AudienceAnswer } from './prompt';

export type LookupMode = 'off' | 'preview' | 'on';
export interface LookupSettings {
  mode: LookupMode;
  againDays: number;
}

/** The models the lookup was measured with (2026-12-28): others aren't covered by that test. */
export const MEASURED_MODELS = ['claude-sonnet-5-5', 'gpt-6.1-sol'] as const;

const TICK_MS = 5 * 60_000;
/** A failed request is asked again after this long, doubling. */
const RETRY_MIN_MS = 10 * 60_000;
const RETRY_MAX_MS = 6 * 3_600_000;
const DAY_MS = 86_400_000;
/** A search another volume made is good for this long. */
const FRESH_MS = 7 * DAY_MS;
const PRIORITY = 1;
/** Not found at all: asked once more later (a new book can reach the shop after us). */
const NOT_THERE = new Set(['no results', 'other books only']);

export interface LookupRow {
  book_id: string;
  state: 'search' | 'ask' | 'done';
  fresh_after: number;
  tries: number;
  next_at: number;
  again: 0 | 1;
  booklive: Side | null;
  answers: string | null;
  value: Side | null;
  why: string | null;
  run_id: number | null;
  saved_at: number | null;
}

export interface LookupDeps {
  db: Database.Database;
  cleanup: Database.Database;
  queue: FetchQueue;
  runner: AiRunner;
  settings: () => LookupSettings;
  /** Why it can't run now (a key, the fetch container); null = it can. */
  blocked: () => string | null;
  /** The light novels the rules have no clue for; null before the Audience's first run. */
  noClue: () => ReadonlySet<string> | null;
  /** Gives the Audience these books' answers (with what each lookup was told). */
  fill: (answers: { bookId: string; side: Side; note: string }[]) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

export class AudienceLookup {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private busy: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  /** Why nothing moves (a limit, a key), for Settings › Setup and the run's report. */
  waiting: string | null = null;

  constructor(private readonly d: LookupDeps) {
    this.now = d.now ?? Date.now;
    this.log = d.log ?? ((l) => console.log(l));
  }

  start(): void {
    this.stopped = false;
    this.schedule(60_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.tick()
        .catch((err) => console.error('Audience lookup failed (tried again later):', err))
        .finally(() => this.schedule(TICK_MS));
    }, ms);
    this.timer.unref?.();
  }

  tick(): Promise<void> {
    this.busy ??= this.tickOnce().finally(() => (this.busy = null));
    return this.busy;
  }

  /** The books that count as new: those that came since it was first switched on. */
  private since(now: number): number {
    this.d.db
      .prepare('INSERT OR IGNORE INTO audience_lookup_state (id, since) VALUES (1, ?)')
      .run(now);
    return this.d.db
      .prepare('SELECT since FROM audience_lookup_state WHERE id = 1')
      .pluck()
      .get() as number;
  }

  private async tickOnce(): Promise<void> {
    const s = this.d.settings();
    if (s.mode === 'off') {
      this.waiting = null;
      return;
    }
    const now = this.now();
    const since = this.since(now);
    this.waiting = this.d.blocked();
    if (this.waiting) return;
    const put = this.d.db.prepare(
      `INSERT OR IGNORE INTO audience_lookups (book_id, state, fresh_after, run_id, created_at)
       VALUES (?, 'search', ?, ?, ?)`,
    );
    const noClue = this.d.noClue();
    if (!noClue) return;
    for (const b of newBooks(this.d.db, this.d.cleanup, noClue, since, now).ready)
      put.run(b.id, now - FRESH_MS, b.runId, now);
    this.askAgain(s, now);
    for (const r of this.rows('search')) if (r.next_at <= now) this.search(r, now);
    await this.ask(now);
    if (s.mode === 'on') await this.save(noClue, now);
  }

  private rows(state: LookupRow['state']): LookupRow[] {
    return this.d.db
      .prepare('SELECT * FROM audience_lookups WHERE state = ? ORDER BY created_at, book_id')
      .all(state) as LookupRow[];
  }

  private set(id: string, v: Partial<LookupRow> & { done_at?: number }): void {
    const cols = Object.keys(v);
    this.d.db
      .prepare(
        `UPDATE audience_lookups SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE book_id = ?`,
      )
      .run(...Object.values(v), id);
  }

  private done(id: string, value: Side | null, why: string, now: number): void {
    this.set(id, { state: 'done', value, why, done_at: now });
  }

  private askAgain(s: LookupSettings, now: number): void {
    for (const r of this.d.db
      .prepare(
        `SELECT book_id FROM audience_lookups WHERE state = 'done' AND again = 0
           AND why IN (${[...NOT_THERE].map(() => '?').join()}) AND done_at <= ?`,
      )
      .all(...NOT_THERE, now - s.againDays * DAY_MS) as { book_id: string }[])
      this.set(r.book_id, { state: 'search', again: 1, fresh_after: now, tries: 0, next_at: 0 });
  }

  /** One book's BookLive search: asked, waited for, or read. */
  private search(r: LookupRow, now: number): void {
    const b = readNewBook(this.d.db, this.d.cleanup, r.book_id);
    if (!b) return;
    // No author on record: nothing could match, so nothing is asked.
    const noAuthor = booklive(b, []);
    if (noAuthor.why === 'no author on record') return this.done(b.id, null, noAuthor.why, now);
    const q = this.d.queue;
    const { id, state } = q.enqueue({ ...searchRequest(b.q), priority: PRIORITY }, null, now);
    if (state === 'queued' || state === 'leased') return;
    const answered = state === 'done' || state === 'gone';
    const at = this.d.cleanup
      .prepare('SELECT finished_at FROM fetch_requests WHERE id = ?')
      .pluck()
      .get(id) as number | null;
    if (answered && (at ?? 0) < r.fresh_after) return q.requeue(id, PRIORITY, now);
    // "Nothing found" (404) is read too: BookLive still shows the closest books below it, and 34 of
    // the 1,629 measured answers stood there (2026-12-28).
    const page = answered ? q.readAnswer(id) : null;
    if (!page) {
      // Failed, or its page is gone from the cache: asked again, never "not found".
      const next = now + Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(r.tries, 10));
      q.requeue(id, PRIORITY, now, next);
      return this.set(b.id, { tries: r.tries + 1, next_at: next });
    }
    const a = booklive(b, parseHits(page.toString('utf8')));
    if (a.value) this.set(b.id, { state: 'ask', booklive: a.value });
    else this.done(b.id, null, a.why, now);
  }

  /** The two models, for every book BookLive has an answer for. */
  private async ask(now: number): Promise<void> {
    const books = this.rows('ask')
      .map((r) => ({ r, b: readNewBook(this.d.db, this.d.cleanup, r.book_id) }))
      .filter((x): x is { r: LookupRow; b: NewBook } => x.b !== null);
    if (!books.length) return;
    const { runner } = this.d;
    const keys = books.map((x) => x.b.id);
    const have = this.d.cleanup
      .prepare('SELECT 1 FROM ai_items WHERE stage = ? AND item_key = ?')
      .pluck();
    // What a book was asked with stays: its evidence is never swapped under a sent question.
    runner.putItems(
      AUDIENCE_SPEC,
      books
        .filter((x) => !have.get(AUDIENCE_SPEC.stage, x.b.id))
        .map((x) => ({ key: x.b.id, evidence: x.b.evidence, labeled: false })),
      1,
    );
    // A run per day: a question that failed today is asked again tomorrow.
    const runId = `audience-${new Date(now).toISOString().slice(0, 10)}`;
    for (const role of AUDIENCE_ROLES) runner.enqueue(AUDIENCE_SPEC, role, keys, runId);
    // Direct calls end one by one; batches come back in a later tick.
    let step;
    do step = await runner.step(AUDIENCE_SPEC, runId, () => this.stopped);
    while (!step.wait && step.pending && step.sent + step.answered > 0 && !this.stopped);
    if (step.wait) this.waiting = waitText(step.wait);
    for (const { r, b } of books) {
      const got = AUDIENCE_ROLES.map((role) => runner.answerOf(AUDIENCE_SPEC, role, b.id));
      if (got.some((g) => !g || g.state === 'failed')) continue;
      const said = got.map((g) => (g!.answer as AudienceAnswer | null)?.readers ?? null);
      const answers = JSON.stringify(got.map((g, i) => ({ model: g!.model, readers: said[i] })));
      this.set(b.id, { answers });
      const side = r.booklive === 'M' ? 'men' : 'women';
      if (said.some((x) => x === null)) this.done(b.id, null, 'a model gave no answer', now);
      else if (said.every((x) => x === side)) this.done(b.id, r.booklive, 'all three agree', now);
      else if (said.some((x) => x !== side && x !== 'unclear'))
        this.done(b.id, null, 'a model says otherwise', now);
      else this.done(b.id, null, 'a model is not sure', now);
    }
  }

  /** Fills the agreed answers. One that no longer fits (a volume says otherwise) is dropped. */
  private async save(noClue: ReadonlySet<string>, now: number): Promise<void> {
    const out: Parameters<LookupDeps['fill']>[0] = [];
    for (const r of this.d.db
      .prepare('SELECT * FROM audience_lookups WHERE value IS NOT NULL AND saved_at IS NULL')
      .all() as LookupRow[]) {
      const b = readNewBook(this.d.db, this.d.cleanup, r.book_id);
      if (!b) continue;
      if (b.others.some((o) => o !== r.value))
        this.done(b.id, null, 'a volume says otherwise', now);
      else if (!noClue.has(b.id)) this.done(b.id, null, 'it has an answer by now', now);
      else
        out.push({
          bookId: b.id,
          side: r.value as Side,
          note: JSON.stringify({ booklive: r.booklive, models: JSON.parse(r.answers ?? '[]') }),
        });
    }
    if (!out.length) return;
    await this.d.fill(out);
    for (const o of out) this.set(o.bookId, { saved_at: now });
    this.log(`Audience: ${out.length} new light novels filled (BookLive and both models agree)`);
  }
}
