/**
 * "What readers say" (2026-12-06, plan `docs/design/what-readers-say.md`): an AI card of what
 * readers think of a book, written from its spoiler-free reviews, on the shared AI layer as the
 * feature "reviews" (its queue in reviews.db; its spending counts toward the one monthly limit
 * and waits in the queue when the limit is reached).
 *
 * - **When**: a book opened in the reviews panel (asked directly, about 20 s) and the reviews'
 *   read-ahead list (by batch, half price, at most `readersSayAheadQueued` at once). Never while
 *   one of the book's sources is still being read (the card would miss reviews).
 * - **Again**: only after `readersSayRewriteNew` new reviews or `readersSayRewriteShare` % more;
 *   a failed card after a day; Regenerate at once (a new round: new AI questions).
 * - **Steps** (readers-say-specs.ts): write → check each point → rewrite the failed ones once →
 *   check those again; only points that pass are shown, at least 2 (else nothing is shown).
 * - **Translations**: the card's language buttons, one direct call per language and card text.
 *
 * Two books with the same review sources share one card (card_key), as they share reviews.
 * A restart goes on from the stored answers (no question is asked twice).
 */
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AiCore } from '../ai/core';
import type { AiRunner } from '../ai/runner';
import type { AiStageSpec, StoredAnswer } from '../ai/types';
import { waitIsNote, type AiWait } from '../ai/waits';
import { plainWait } from '../summaries/plain-words';
import { RunHandle } from '../summaries/run-handle';
import {
  ALL_SPECS,
  BATCH_SPECS,
  BATCH_SPECS_EN,
  DIRECT_SPECS,
  DIRECT_SPECS_EN,
  MIN_SHOWN,
  READERS_SAY_EVIDENCE_VERSION,
  anythingToWrite,
  bookBlock,
  cardInputs,
  freeReviews,
  languageName,
  mainCount,
  rewriteTargets,
  rewrittenPoints,
  shownPoints,
  toCardPoints,
  writtenPoints,
  type CardPoint,
  type ModelReview,
  type ReadersSayRole,
  type ReadersSaySpecs,
  type WrittenPoint,
} from './readers-say-specs';
import type { ReviewSettings } from './settings';
import { readReviews, type ReviewSite } from './store';

const DAY = 86_400_000;
// Goodreads last, so a Japanese book's card key is as before (it never has one).
const SITES = ['bookmeter', 'amazon_jp', 'natively', 'goodreads'] as const;
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const ISO_LANG: Record<string, string> = { jpn: 'ja', eng: 'en', ja: 'ja', en: 'en' };
const baseLang = (l: string) => l.toLowerCase().split('-')[0];

export type CardState = 'queued' | 'writing' | 'ok' | 'none' | 'failed';

export interface ReadersSayView {
  /**
   * off: the setting is off; below: too few spoiler-free reviews; reviews: the book's reviews
   * are still being read; queued/writing: being made (points: an older card, if any);
   * ok: shown; none: made, too few points passed (nothing shown); failed: error (plain words).
   */
  state: 'off' | 'below' | 'reviews' | CardState;
  /** The card's language (the book's). */
  lang: string;
  points: CardPoint[];
  learners: CardPoint | null;
  /** Reviews it was made from (読書メーター + Amazon; learners' reviews counted apart). */
  fromReviews: number;
  fromLearners: number;
  madeAt: number | null;
  /** Why it waits, in plain words (the monthly limit, a busy provider), or null. */
  wait: string | null;
  error: string | null;
}

export interface ReadersSayTranslation {
  lang: string;
  state: 'none' | 'queued' | 'done' | 'failed';
  points: string[] | null;
  learners: string | null;
  error: string | null;
}

interface CardRow {
  card_key: string;
  book_id: string;
  lang: string;
  state: CardState;
  direct: number;
  round: number;
  step: string | null;
  points_json: string | null;
  from_reviews: number | null;
  review_keys_json: string | null;
  reviews_hash: string | null;
  cost_usd: number | null;
  error: string | null;
  asked_at: number;
  made_at: number | null;
}

interface StoredCard {
  points: CardPoint[];
  learners: CardPoint | null;
  fromLearners: number;
}

interface TranslationRow {
  card_key: string;
  lang: string;
  source_hash: string;
  points_json: string | null;
  state: 'queued' | 'done' | 'failed';
  error: string | null;
}

export interface ReadersSayProgress {
  on: boolean;
  /** Read-ahead books with enough reviews, and of them with a card made from today's reviews. */
  listed: number;
  done: number;
  /** Cards being made now. */
  open: number;
  wait: string | null;
  waitKind: string | null;
}

export interface ReadersSayDeps {
  /** reviews.db */
  db: Database.Database;
  /** ttsu.db (books, authors, libraries; read only). */
  main: Database.Database;
  core: AiCore;
  runner: AiRunner;
  settings(): ReviewSettings;
  /** The book's review ids per site. */
  idsOf(bookId: string): Partial<Record<ReviewSite, string>>;
  /** A read of one site's reviews is under way. */
  reading(site: ReviewSite, id: string): boolean;
  now?: () => number;
  log?: (m: string) => void;
  /** Pump interval (ms). */
  intervalMs?: number;
}

export class ReadersSayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

class Stopped extends Error {}

function digest(v: unknown): string {
  return createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 16);
}

/** The key of a book's card: its review sources (two books sharing them share a card). */
export function cardKeyOf(ids: Partial<Record<ReviewSite, string>>): string | null {
  const parts = SITES.filter((s) => ids[s]).map((s) => `${s}:${ids[s]}`);
  return parts.length ? parts.join('|') : null;
}

export function idsOfKey(key: string): Partial<Record<ReviewSite, string>> {
  const out: Partial<Record<ReviewSite, string>> = {};
  for (const p of key.split('|')) {
    const i = p.indexOf(':');
    out[p.slice(0, i) as ReviewSite] = p.slice(i + 1);
  }
  return out;
}

/** A card is due again after enough new reviews (the settings). */
export function dueAgain(
  oldKeys: string[],
  nowKeys: string[],
  s: Pick<ReviewSettings, 'readersSayRewriteNew' | 'readersSayRewriteShare'>,
): boolean {
  const old = new Set(oldKeys);
  const added = nowKeys.filter((k) => !old.has(k)).length;
  if (added === 0) return false;
  if (added >= s.readersSayRewriteNew) return true;
  return oldKeys.length > 0 && added * 100 >= oldKeys.length * s.readersSayRewriteShare;
}

interface Inputs {
  reviews: ModelReview[];
  keys: string[];
  hash: string;
  main: boolean;
  learners: boolean;
  any: boolean;
  reading: boolean;
}

export class ReadersSay {
  private readonly db: Database.Database;
  private readonly main: Database.Database;
  private readonly now: () => number;
  private readonly runs = new Map<string, { h: RunHandle; direct: boolean }>();
  private readonly translating = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  private pumping = false;
  private stopping = false;
  private ahead = { listed: 0, done: 0 };
  private aheadRunning = false;

  constructor(private readonly deps: ReadersSayDeps) {
    this.db = deps.db;
    this.main = deps.main;
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.stopping = false;
    this.deps.core.registerFeature('reviews', 'Review summaries');
    this.deps.core.registerModelUse((model) =>
      this.deps.settings().readersSayModel === model ? ['Review summaries'] : [],
    );
    for (const spec of ALL_SPECS) this.deps.runner.register(spec);
    // A restart: cards being written go on from their stored answers.
    this.db.prepare(`UPDATE reader_cards SET state = 'queued' WHERE state = 'writing'`).run();
    this.timer = setInterval(() => void this.pass(), this.deps.intervalMs ?? 1500);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const { h } of this.runs.values()) {
      h.stopped = true;
      h.wake();
    }
  }

  // ------------------------------------------------------------ the book

  private bookLang(bookId: string): string {
    const b = this.main
      .prepare(
        `SELECT l.language, b.languages FROM books b LEFT JOIN libraries l ON l.id = b.library_id
          WHERE b.id = ?`,
      )
      .get(bookId) as { language: string | null; languages: string | null } | undefined;
    if (b?.language) return b.language;
    try {
      const first = (JSON.parse(b?.languages ?? '[]') as string[])[0];
      if (first && ISO_LANG[first]) return ISO_LANG[first];
    } catch {
      /* not a list */
    }
    return 'ja';
  }

  private bookFacts(
    bookId: string,
  ): { title: string; authors: string[]; description: string | null } | null {
    const b = this.main.prepare('SELECT title, description FROM books WHERE id = ?').get(bookId) as
      | { title: string; description: string | null }
      | undefined;
    if (!b) return null;
    const authors = (
      this.main
        .prepare(
          `SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
            WHERE ba.book_id = ? ORDER BY ba.position`,
        )
        .all(bookId) as { name: string }[]
    ).map((r) => r.name);
    return { title: b.title, authors, description: b.description };
  }

  private inputs(ids: Partial<Record<ReviewSite, string>>, s: ReviewSettings): Inputs {
    const sets: Partial<Record<ReviewSite, ReturnType<typeof readReviews>>> = {};
    let reading = false;
    for (const site of SITES) {
      const id = ids[site];
      if (!id) continue;
      sets[site] = readReviews(this.db, site, id);
      if (this.deps.reading(site, id)) reading = true;
    }
    const ci = cardInputs(freeReviews(sets), {
      minReviews: s.readersSayMinReviews,
      minBookmeter: s.readersSayMinBookmeter,
      minLearners: s.readersSayMinLearners,
    });
    const keys = ci.reviews.map((r) => `${r.site}:${r.reviewId}`).sort();
    return {
      reviews: ci.reviews,
      keys,
      hash: digest(ci.reviews.map((r) => [r.site, r.reviewId, r.text])),
      main: ci.main,
      learners: ci.learners,
      any: anythingToWrite(ci),
      reading,
    };
  }

  private row(key: string): CardRow | null {
    return (
      (this.db.prepare('SELECT * FROM reader_cards WHERE card_key = ?').get(key) as
        | CardRow
        | undefined) ?? null
    );
  }

  /** Whether the card should be (re)written now from these inputs. */
  private due(row: CardRow | null, inp: Inputs, s: ReviewSettings): boolean {
    if (!inp.any || inp.reading) return false;
    if (!row) return true;
    if (row.state === 'queued' || row.state === 'writing') return false;
    // A failed card (or a failed rewrite of a shown one) waits a day.
    if (row.error && this.now() - row.asked_at < DAY) return false;
    if (row.state === 'failed') return true;
    const old = row.review_keys_json ? (JSON.parse(row.review_keys_json) as string[]) : [];
    return dueAgain(old, inp.keys, s);
  }

  private enqueue(key: string, bookId: string, lang: string, direct: boolean, bump: boolean): void {
    this.db
      .prepare(
        `INSERT INTO reader_cards (card_key, book_id, lang, state, direct, round, asked_at)
         VALUES (?, ?, ?, 'queued', ?, 0, ?)
         ON CONFLICT(card_key) DO UPDATE SET book_id = excluded.book_id, lang = excluded.lang,
           state = 'queued', direct = excluded.direct, error = NULL, step = NULL,
           round = round + ?, asked_at = excluded.asked_at`,
      )
      .run(key, bookId, lang, direct ? 1 : 0, this.now(), bump ? 1 : 0);
  }

  /** A read-ahead card being made by batch, raised to direct when its book is opened. */
  private promote(key: string): void {
    const run = this.runs.get(key);
    if (!run || run.direct) return;
    run.h.stopped = true;
    run.h.wake();
    this.deps.runner.withdraw(run.h.runId);
    this.db
      .prepare(`UPDATE reader_cards SET direct = 1, state = 'queued' WHERE card_key = ?`)
      .run(key);
  }

  /**
   * The book's card for the reviews panel; with `ask` (the panel is open) a card that is due is
   * asked for now (directly), and one being made by batch is raised to direct.
   */
  view(bookId: string, ask: boolean): ReadersSayView {
    const s = this.deps.settings();
    const lang = this.bookLang(bookId);
    const base: ReadersSayView = {
      state: 'off',
      lang,
      points: [],
      learners: null,
      fromReviews: 0,
      fromLearners: 0,
      madeAt: null,
      wait: null,
      error: null,
    };
    const ids = this.deps.idsOf(bookId);
    const key = cardKeyOf(ids);
    if (!key) return { ...base, state: 'below' };
    let row = this.row(key);
    const inp = this.inputs(ids, s);
    if (s.readersSay && ask) {
      if (this.due(row, inp, s)) {
        this.enqueue(key, bookId, lang, true, false);
        row = this.row(key);
        void this.pass();
      } else if (row && (row.state === 'queued' || row.state === 'writing') && !row.direct) {
        this.promote(key);
        row = this.row(key);
      }
    }
    const out = this.cardView(row, base);
    if (!row || out.state === 'failed') {
      if (!s.readersSay && !row) return base;
      if (inp.reading) return { ...out, state: 'reviews' };
      if (!inp.any) return { ...out, state: 'below' };
      if (!row) return { ...out, state: s.readersSay ? 'below' : 'off' };
    }
    return out;
  }

  private cardView(row: CardRow | null, base: ReadersSayView): ReadersSayView {
    if (!row) return base;
    const card = row.points_json ? (JSON.parse(row.points_json) as StoredCard) : null;
    const run = this.runs.get(row.card_key);
    const w: AiWait | null = run?.h.wait ?? null;
    return {
      ...base,
      state: row.state,
      lang: row.lang,
      points: card?.points ?? [],
      learners: card?.learners ?? null,
      fromReviews: row.from_reviews ?? 0,
      fromLearners: card?.fromLearners ?? 0,
      madeAt: row.made_at,
      wait: w && !waitIsNote(w) ? plainWait(w) : null,
      error: row.error,
    };
  }

  /** Regenerate: a new card now (new questions), whatever the reviews. */
  regenerate(bookId: string): ReadersSayView {
    const s = this.deps.settings();
    const ids = this.deps.idsOf(bookId);
    const key = cardKeyOf(ids);
    const inp = key ? this.inputs(ids, s) : null;
    if (!key || !inp?.any)
      throw new ReadersSayError(
        409,
        'too_few_reviews',
        'This book has too few reviews for a summary',
      );
    const run = this.runs.get(key);
    if (run) {
      run.h.stopped = true;
      run.h.wake();
      this.deps.runner.withdraw(run.h.runId);
    }
    this.enqueue(key, bookId, this.bookLang(bookId), true, true);
    void this.pass();
    return this.view(bookId, false);
  }

  // ------------------------------------------------------------ the jobs

  async pass(): Promise<void> {
    if (this.pumping || this.stopping) return;
    this.pumping = true;
    try {
      this.startJobs();
      this.startTranslations();
      await this.pump();
    } catch (err) {
      this.deps.log?.(`Review summaries: ${(err as Error).message}`);
    } finally {
      this.pumping = false;
    }
  }

  private startJobs(): void {
    const queued = this.db
      .prepare(`SELECT * FROM reader_cards WHERE state = 'queued' ORDER BY direct DESC, asked_at`)
      .all() as CardRow[];
    for (const r of queued) {
      if (this.runs.has(r.card_key)) continue;
      const runId = `rs:${r.card_key}:${r.round}:${r.direct ? 'd' : 'b'}`;
      const h = new RunHandle(runId);
      this.runs.set(r.card_key, { h, direct: !!r.direct });
      this.db
        .prepare(`UPDATE reader_cards SET state = 'writing' WHERE card_key = ?`)
        .run(r.card_key);
      void this.runCard(r, h)
        .catch((err) => {
          if (err instanceof Stopped || h.stopped) return;
          this.deps.log?.(`Review summaries: ${r.card_key}: ${(err as Error).message}`);
          this.fail(r.card_key, runId, 'The summary couldn’t be written: an unexpected error');
        })
        .finally(() => {
          if (this.runs.get(r.card_key)?.h === h) this.runs.delete(r.card_key);
        });
    }
  }

  private async pump(): Promise<void> {
    const handles = [...this.runs.values()].map((r) => r.h).filter((h) => !h.stopped);
    const waits = new Map<RunHandle, AiWait | null>();
    for (const spec of ALL_SPECS) {
      for (const h of handles) {
        if (h.stopped || this.stopping) continue;
        if (this.deps.runner.pending(spec.stage, h.runId) === 0) continue;
        const r = await this.deps.runner.step(spec, h.runId, () => h.stopped || this.stopping);
        if (!waits.get(h)) waits.set(h, r.wait);
      }
    }
    for (const [runId, h] of this.translationRuns) {
      if (h.stopped || this.stopping) continue;
      if (this.deps.runner.pending(DIRECT_SPECS.translate.stage, runId) === 0) continue;
      const r = await this.deps.runner.step(DIRECT_SPECS.translate, runId, () => h.stopped);
      waits.set(h, r.wait);
    }
    for (const h of [...handles, ...this.translationRuns.values()]) {
      h.wait = waits.get(h) ?? null;
      h.wake();
    }
  }

  /** Asks one question (or reads its stored answer) and waits for the answer. */
  private async ask<E>(
    h: RunHandle,
    spec: AiStageSpec<E, ReadersSayRole>,
    role: ReadersSayRole,
    key: string,
    evidence: E,
  ): Promise<Record<string, unknown>> {
    const runner = this.deps.runner;
    runner.putItems(
      spec as AiStageSpec<E>,
      [{ key, evidence, labeled: false }],
      READERS_SAY_EVIDENCE_VERSION,
    );
    let a: StoredAnswer | null = runner.answerOf(spec, role, key);
    if (!a || a.state === 'failed') {
      runner.enqueue(spec, role, [key], h.runId);
      for (;;) {
        a = runner.answerOf(spec, role, key);
        if (a) break;
        if (h.stopped) throw new Stopped();
        await h.tick();
      }
    }
    if (a.state === 'blocked') throw new Error(`refused:${a.model}`);
    if (a.state !== 'answered' || !a.answer) throw new Error(`unusable:${a.model}:${a.state}`);
    return a.answer;
  }

  private setStep(key: string, step: string): void {
    this.db.prepare('UPDATE reader_cards SET step = ? WHERE card_key = ?').run(step, key);
  }

  private costOf(runId: string): number {
    return (
      (
        this.db
          .prepare('SELECT SUM(cost_usd) AS c FROM ai_requests WHERE run_id = ?')
          .get(runId) as { c: number | null }
      ).c ?? 0
    );
  }

  private fail(key: string, runId: string, why: string): void {
    const row = this.row(key);
    // A rewrite of a shown card that fails keeps the card shown (the note waits a day).
    const card = row?.points_json ? (JSON.parse(row.points_json) as StoredCard) : null;
    const shown = !!card && (mainCount(card.points) >= MIN_SHOWN || !!card.learners);
    this.db
      .prepare(
        `UPDATE reader_cards SET state = ?, error = ?, step = NULL, asked_at = ?,
           cost_usd = COALESCE(cost_usd, 0) + ? WHERE card_key = ?`,
      )
      .run(shown ? 'ok' : 'failed', why, this.now(), this.costOf(runId), key);
  }

  private async runCard(r: CardRow, h: RunHandle): Promise<void> {
    const s = this.deps.settings();
    const ids = idsOfKey(r.card_key);
    const facts = this.bookFacts(r.book_id);
    const inp = this.inputs(ids, s);
    if (!facts || !inp.any) {
      this.db
        .prepare(
          `UPDATE reader_cards SET state = 'none', points_json = NULL, step = NULL, error = NULL,
             made_at = ? WHERE card_key = ?`,
        )
        .run(this.now(), r.card_key);
      return;
    }
    // An English book's card (from Goodreads' reviews) is asked with its own prompts.
    const english = !!ids.goodreads;
    const specs: ReadersSaySpecs = english
      ? r.direct
        ? DIRECT_SPECS_EN
        : BATCH_SPECS_EN
      : r.direct
        ? DIRECT_SPECS
        : BATCH_SPECS;
    const lang = languageName(r.lang);
    const block = bookBlock(facts, inp.reviews);
    const k = `${r.card_key}|r${r.round}|${inp.hash}`;
    const ci = { main: inp.main, learners: inp.learners, reviews: inp.reviews };
    try {
      this.setStep(r.card_key, 'write');
      const written = await this.ask(h, specs.write, 'writer', k, {
        block,
        lang,
        main: inp.main,
        learners: inp.learners,
      });
      const first = writtenPoints(written, ci);
      this.setStep(r.card_key, 'check');
      const check1 = first.length
        ? await this.ask(h, specs.check, 'checker', k, { block, points: first, shown: [] })
        : null;
      const failed = rewriteTargets(first, check1);
      let fixed: WrittenPoint[] = [];
      let check2: Record<string, unknown> | null = null;
      if (failed.length) {
        this.setStep(r.card_key, 'rewrite');
        const rew = await this.ask(h, specs.rewrite, 'writer', k, { block, lang, failed });
        fixed = rewrittenPoints(rew, failed, inp.reviews);
        if (fixed.length)
          // The recheck sees the points already passed (S0, S1…) to name a repeat (fix b).
          check2 = await this.ask(h, specs.check, 'checker', `${k}|again`, {
            block,
            points: fixed,
            shown: shownPoints(first, check1, [], null),
          });
      }
      const shown = shownPoints(first, check1, fixed, check2);
      const main = shown.filter((p) => p.kind !== 'learners');
      const learner = shown.find((p) => p.kind === 'learners') ?? null;
      const enough = main.length >= MIN_SHOWN || (!inp.main && !!learner);
      const card: StoredCard = {
        points: main.length >= MIN_SHOWN ? toCardPoints(main, inp.reviews) : [],
        learners: learner ? toCardPoints([learner], inp.reviews)[0] : null,
        fromLearners: inp.reviews.filter((x) => x.site === 'natively').length,
      };
      if (!enough) card.learners = null;
      if (h.stopped) throw new Stopped();
      this.db
        .prepare(
          `UPDATE reader_cards SET state = ?, points_json = ?, from_reviews = ?,
             review_keys_json = ?, reviews_hash = ?, cost_usd = ?, error = NULL, step = NULL,
             made_at = ? WHERE card_key = ?`,
        )
        .run(
          enough ? 'ok' : 'none',
          JSON.stringify(card),
          inp.reviews.filter((x) => x.site !== 'natively').length,
          JSON.stringify(inp.keys),
          inp.hash,
          this.costOf(h.runId),
          this.now(),
          r.card_key,
        );
    } catch (err) {
      if (err instanceof Stopped || h.stopped) throw err;
      const m = (err as Error).message;
      const why = m.startsWith('refused:')
        ? `The summary couldn’t be written: ${m.slice(8)} refused to write it`
        : m.startsWith('unusable:')
          ? `The summary couldn’t be written: ${m.split(':')[1]} gave no usable answer`
          : `The summary couldn’t be written: ${m}`;
      this.fail(r.card_key, h.runId, why);
    }
  }

  // ------------------------------------------------------------ translations

  private readonly translationRuns = new Map<string, RunHandle>();

  private cardHash(card: StoredCard): string {
    return digest([card.points.map((p) => p.text), card.learners?.text ?? '']);
  }

  /** The card in another language (the language buttons). */
  translation(bookId: string, lang: unknown): ReadersSayTranslation {
    if (typeof lang !== 'string' || !LANG_RE.test(lang))
      throw new ReadersSayError(400, 'invalid', 'lang must be a language code like en or ja');
    const key = cardKeyOf(this.deps.idsOf(bookId));
    const row = key ? this.row(key) : null;
    const out: ReadersSayTranslation = {
      lang,
      state: 'none',
      points: null,
      learners: null,
      error: null,
    };
    if (!row?.points_json) return out;
    const card = JSON.parse(row.points_json) as StoredCard;
    const t = this.db
      .prepare('SELECT * FROM reader_card_translations WHERE card_key = ? AND lang = ?')
      .get(row.card_key, lang) as TranslationRow | undefined;
    if (!t || t.source_hash !== this.cardHash(card)) return out;
    out.state = t.state;
    out.error = t.state === 'failed' ? t.error : null;
    if (t.state === 'done' && t.points_json) {
      const got = JSON.parse(t.points_json) as { points: string[]; learners: string };
      out.points = got.points;
      out.learners = got.learners || null;
    }
    return out;
  }

  /** A language picked: translated now unless today's card is translated (or on its way). */
  translate(bookId: string, lang: unknown): ReadersSayTranslation {
    const cur = this.translation(bookId, lang);
    const l = lang as string;
    const key = cardKeyOf(this.deps.idsOf(bookId));
    const row = key ? this.row(key) : null;
    if (!row?.points_json)
      throw new ReadersSayError(404, 'no_card', 'This book has no review summary');
    if (baseLang(l) === baseLang(row.lang))
      throw new ReadersSayError(400, 'original', 'That is the summary’s own language');
    if (cur.state === 'queued' || cur.state === 'done') return cur;
    const card = JSON.parse(row.points_json) as StoredCard;
    this.db
      .prepare(
        `INSERT INTO reader_card_translations (card_key, lang, source_hash, state, asked_at)
         VALUES (?, ?, ?, 'queued', ?)
         ON CONFLICT(card_key, lang) DO UPDATE SET source_hash = excluded.source_hash,
           state = 'queued', error = NULL, points_json = NULL, asked_at = excluded.asked_at`,
      )
      .run(row.card_key, l, this.cardHash(card), this.now());
    void this.pass();
    return this.translation(bookId, l);
  }

  private startTranslations(): void {
    const queued = this.db
      .prepare(`SELECT * FROM reader_card_translations WHERE state = 'queued'`)
      .all() as TranslationRow[];
    for (const t of queued) {
      const k = `${t.card_key}|${t.lang}`;
      if (this.translating.has(k)) continue;
      const p = this.runTranslation(t)
        .catch((err) => {
          if (this.stopping) return;
          this.db
            .prepare(
              `UPDATE reader_card_translations SET state = 'failed', error = ?
               WHERE card_key = ? AND lang = ? AND state = 'queued'`,
            )
            .run(`Not translated: ${(err as Error).message}`.slice(0, 300), t.card_key, t.lang);
        })
        .finally(() => this.translating.delete(k));
      this.translating.set(k, p);
    }
  }

  private async runTranslation(t: TranslationRow): Promise<void> {
    const row = this.row(t.card_key);
    if (!row?.points_json) {
      this.db
        .prepare('DELETE FROM reader_card_translations WHERE card_key = ? AND lang = ?')
        .run(t.card_key, t.lang);
      return;
    }
    const card = JSON.parse(row.points_json) as StoredCard;
    const hash = this.cardHash(card);
    const runId = `rst:${t.card_key}:${t.lang}`;
    const h = new RunHandle(runId);
    this.translationRuns.set(runId, h);
    try {
      this.deps.runner.askAgain(DIRECT_SPECS.translate.stage, runId);
      const facts = this.bookFacts(row.book_id);
      const a = await this.ask(
        h,
        DIRECT_SPECS.translate,
        'writer',
        `${t.card_key}|${t.lang}|${hash}`,
        {
          from: languageName(row.lang),
          to: languageName(t.lang),
          title: facts?.title ?? '',
          points: card.points.map((p) => p.text),
          learners: card.learners?.text ?? '',
        },
      );
      const got = a as { points: string[]; learners: string };
      if (got.points.length !== card.points.length)
        throw new Error('the translation left out a point');
      this.db
        .prepare(
          `UPDATE reader_card_translations SET state = 'done', points_json = ?, error = NULL,
             made_at = ? WHERE card_key = ? AND lang = ? AND source_hash = ?`,
        )
        .run(JSON.stringify(got), this.now(), t.card_key, t.lang, hash);
    } finally {
      h.stopped = true;
      this.translationRuns.delete(runId);
    }
  }

  // ------------------------------------------------------------ read ahead

  /** The read-ahead: cards for these books by batch, up to the setting's room. In slices. */
  async aheadRound(bookIds: string[]): Promise<void> {
    if (this.aheadRunning || this.stopping) return;
    const s = this.deps.settings();
    if (!s.readersSay || !s.readersSayAhead) {
      this.ahead = { listed: 0, done: 0 };
      return;
    }
    this.aheadRunning = true;
    try {
      let room =
        s.readersSayAheadQueued -
        (
          this.db
            .prepare(
              `SELECT COUNT(*) AS n FROM reader_cards WHERE direct = 0 AND state IN ('queued', 'writing')`,
            )
            .get() as { n: number }
        ).n;
      const seen = new Set<string>();
      let listed = 0;
      let done = 0;
      let sliceAt = Date.now();
      for (const bookId of bookIds) {
        if (this.stopping) return;
        if (Date.now() - sliceAt > 25) {
          await new Promise((r) => setImmediate(r));
          sliceAt = Date.now();
        }
        const ids = this.deps.idsOf(bookId);
        const key = cardKeyOf(ids);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const inp = this.inputs(ids, s);
        // A book whose reviews are still being read waits for them (the reviews' own bar).
        if (!inp.any || inp.reading) continue;
        listed += 1;
        const row = this.row(key);
        if (!this.due(row, inp, s)) {
          // Made (or failed, tried again tomorrow): settled for now.
          if (row && row.state !== 'queued' && row.state !== 'writing') done += 1;
          continue;
        }
        if (room <= 0) continue;
        this.enqueue(key, bookId, this.bookLang(bookId), false, false);
        room -= 1;
      }
      this.ahead = { listed, done };
    } finally {
      this.aheadRunning = false;
    }
  }

  progress(): ReadersSayProgress {
    const s = this.deps.settings();
    const open = [...this.runs.values()];
    const w = open.map((r) => r.h.wait).find((x) => x) ?? null;
    return {
      on: s.readersSay && s.readersSayAhead,
      listed: this.ahead.listed,
      done: this.ahead.done,
      open: open.length,
      wait: w ? plainWait(w) : null,
      waitKind: w?.kind ?? null,
    };
  }
}
