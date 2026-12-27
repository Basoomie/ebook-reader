/**
 * Books follow RanobeDB's series (rule A of the series audit, docs/design/series-audit-fixes.md;
 * "Approve, build rule A", 2026-12-01). One pass per Calibre library with its own Off / Preview /
 * On (rdb_series_state, cleanup.db 60). Rules in rules.ts.
 *
 * Phases, each resumable, in slices of about 25 ms:
 *   lists    every RanobeDB series list stage 4 fetched (its stored answers, read off the event
 *            loop), and every series those name as related (side stories, spin-offs: 本好き's
 *            ふぁんぶっく 6581 was never fetched) asked through the fetch queue, theirs too.
 *            Shared by both libraries (rdb_series_lists).
 *   match    each Calibre book of the library matched to an entry by its own title.
 *   decide   the library's facts counted (each series' RanobeDB series, each RanobeDB series'
 *            library name), then each book decided; two books given one number under different
 *            titles both go to review.
 *   propose  one stage-4 series change per book (name and number) under this pass's analysis id
 *            (stage 4's own On never plans them). Never over a series that is the user's, never
 *            again after the user undid one, held while another automatic series change is open.
 *   spot     50 changes drawn across join / move / one name; On only with every one marked and
 *            none wrong.
 *   write    On only: proposed again from the reader's current snapshot (a book whose series
 *            changed since is left), written through stage 4's field batches (Undo per batch);
 *            then stage 4's open review proposals for those books' series are withdrawn (Calibre
 *            now holds RanobeDB's series; stage 4 decides them again from there).
 */
import { isEmptyLook } from '../pipeline/empty-look';
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import { gunzipSync } from 'zlib';
import { proposalCountsByPrefix, proposalCountsByState } from '../proposal-counts';
import type { Stage2Batches } from '../stage2-batches';
import type { Stage4Analysis } from '../stage4/analysis';
import type { FetchQueue } from '../stage4/queue';
import { sidSpotShares } from '../shared-ids/pass';
import { inManga, mangaBooks } from '../format-gate';
import {
  EditionTally,
  ownEditionOf,
  amazonSeriesName,
  type RdbBook,
  RdbTally,
  buildIndex,
  decide,
  entryKey,
  matchTitle,
  parseSeriesAnswer,
  type EntryHit,
  type RdbList,
  type RdbOutcome,
} from './rules';
import { found, listDb } from '../list-search';

export const RDB_PHASES = [
  'lists',
  'related',
  'match',
  'decide',
  'propose',
  'spot',
  'write',
  'done',
] as const;
export type RdbPhase = (typeof RDB_PHASES)[number];
export type RdbMode = 'off' | 'analyse' | 'on';

export const RDB_SPOT_SIZE = 50;
export const RDB_SPOT_MAX_WRONG = 0;
/** Below the daily arrivals' and the stages' own requests. */
export const RDB_FETCH_PRIORITY = -3;
const SLICE_MS = 25;
const FETCH_TRIES = 6;
const FETCH_RETRY_MS = 10 * 60_000;
const FETCH_RETRY_MAX_MS = 2 * 3600_000;
const ANALYSIS_PREFIX = 'rdb-series:';
export const rdbAnalysisId = (run: number): string => `${ANALYSIS_PREFIX}${run}`;
/**
 * The daily pass (one pipeline P3): the card's own steps for a new-arrivals run. The lists are
 * read, every book of the library matched and decided as the card's run does (a book's decision
 * rests on the whole library's counts), under the key `<library>#new`; a change is proposed
 * only for the run's books, under `rdb-series:new:<run>`.
 */
export const RDB_NEW_KEY = '#new';
const NEW_PREFIX = `${ANALYSIS_PREFIX}new:`;
/**
 * The rules' version (rules.ts and this pass's decisions). The daily pass writes only while the
 * card is On and the version the user passed a whole-library spot check under is this one
 * (rdb_series_state.approved_rules); tests/pipeline-p3.test.ts pins the rule files to it.
 * Version 2 (2026-12-21): a number in the series' own subtitle is no volume number (80677 was
 * kept on #0), and a book without an EPUB is matched to no entry (noRanobedbBook).
 */
export const RDB_RULES_VERSION = 2;
/** What forRun answers while its turn's slice is used up (the run's loop comes back). */
export const RDB_PASS_MORE = 'more';
/** The daily pass waits this long for a related series' list; then its books wait for the next run. */
const DAILY_LISTS_WAIT_MS = 30 * 60_000;
const seriesKeyOf = (sid: string) => `series:${sid}`;
const seriesUrl = (sid: string) => `https://ranobedb.org/api/v0/series/${sid}`;
/** The changes this pass writes. */
const CHANGES: RdbOutcome[] = ['join', 'move', 'onename', 'edition'];
/**
 * The write makes its proposals again from the current snapshot under this version: 2 (the first
 * On, 2026-12-01) leaves books without an EPUB, which the write path refuses as "changed in Calibre
 * since the analysis" (131 of 675 paused stage 4).
 */
const WRITE_REBUILD = 2;

export interface RdbProgress {
  run: number;
  /** The rules' version the run was made under (RDB_RULES_VERSION). */
  rules?: number;
  /** The daily pass: the books changes are proposed for (the run's, and those listed before). */
  scope?: string[];
  /** The daily pass: books left to the next run (RanobeDB did not give a related list in time). */
  left?: string[];
  libraryId: string | null;
  phase: RdbPhase;
  cursor: string;
  startedAt: number | null;
  phaseStartedAt: number | null;
  lists: { read: number; total: number; asked: number; answered: number };
  /** noEpub: books left because they have no EPUB (their form is not known). */
  match: { done: number; total: number; matched: number; noEpub?: number };
  decide: { done: number; total: number };
  /** Books by outcome once decided. */
  outcomes: Record<string, number>;
  propose: {
    total: number;
    done: number;
    proposed: number;
    held: number;
    yours: number;
    undone: number;
    changed: number;
    /** The daily pass: other books of the series would change too (the card's Look again). */
    mates?: number;
    /** Books without an EPUB: Calibre's write path never writes them (they get one first). */
    noepub?: number;
  };
  spot: { drawnAt: number | null; size: number };
  write: {
    rebuilt: boolean;
    /** The write's proposals were made again under this version (WRITE_REBUILD). */
    rebuildVersion?: number;
    batches: string[];
    waiting: string | null;
    followed: number;
    finishedAt: number | null;
  };
  times: Record<string, number>;
  longestStepMs: number;
  finishedAt: number | null;
}

export function emptyRdbProgress(run = 1, libraryId: string | null = null): RdbProgress {
  return {
    run,
    libraryId,
    phase: 'lists',
    cursor: '',
    startedAt: null,
    phaseStartedAt: null,
    lists: { read: 0, total: 0, asked: 0, answered: 0 },
    match: { done: 0, total: 0, matched: 0 },
    decide: { done: 0, total: 0 },
    outcomes: {},
    propose: { total: 0, done: 0, proposed: 0, held: 0, yours: 0, undone: 0, changed: 0 },
    spot: { drawnAt: null, size: 0 },
    write: { rebuilt: false, batches: [], waiting: null, followed: 0, finishedAt: null },
    times: {},
    longestStepMs: 0,
    finishedAt: null,
  };
}

export interface RdbState {
  libraryId: string;
  mode: RdbMode;
  progress: RdbProgress;
  pausedReason: string | null;
  pausedDetail: string | null;
  updatedAt: number;
}

export interface RdbSeriesDeps {
  db: Database.Database;
  analysis: Stage4Analysis;
  queue: FetchQueue;
  batches: Stage2Batches;
  libraryId: string;
  /** Stage 4's analysis, one-time passes and AI check are done (its evidence is final). */
  stage4Done: () => boolean;
  /** Why a write must wait now (a batch open, stages 1-3 writing, the safety checks), else null. */
  writeWait: (libraryId: string) => string | null;
  /** The daily pass (one pipeline P3): changes only for a new-arrivals run's books (forRun). */
  scoped?: boolean;
  log?: (m: string) => void;
}

export type RdbStep = 'more' | 'wait' | 'idle';

interface BookRow {
  calibre_uuid: string;
  calibre_id: number;
  title: string;
  tkey: string;
  cal_series: string | null;
  cal_index: number | null;
  sid: string | null;
  bid: string | null;
  grp: string | null;
  outcome: string | null;
  name: string | null;
  idx: number | null;
  why: string | null;
  proposed: string | null;
}

/** A book as the page shows it. */
export interface RdbBookView {
  uuid: string;
  calibreId: number;
  title: string;
  series: string | null;
  index: number | null;
  outcome: string | null;
  name: string | null;
  number: number | null;
  why: string | null;
  entry: { sid: string; bid: string; list: string | null; title: string | null } | null;
  proposal: string | null;
}

export function rdbSpotOrderKey(run: number, uuid: string): string {
  return createHash('sha256').update(`rdb-spot:${run}:${uuid}`).digest('hex');
}

export class RdbSeriesPass {
  private readonly db: Database.Database;
  private readonly lib: string;
  /** The key of the pass's own rows (state, books, spot): the library, or the daily pass's. */
  private readonly key: string;
  private readonly scoped: boolean;
  /** The daily pass asks RanobeDB at the daily arrivals' own priority. */
  private readonly prio: number;
  /** Stage 3's last analysis of the library (textHolds), read once per run. */
  private pairs: { run: number; analysis: string | null } | null = null;
  /** The title index over every list, built in slices once the lists are read (memory only). */
  private index: { run: number; built: boolean; cursor: string; lists: RdbList[] } | null = null;
  private titleIndex: Map<string, EntryHit | null> | null = null;
  /** The library's facts for the decisions, counted in slices (memory only). */
  private tally: {
    run: number;
    cursor: string;
    t: RdbTally;
    editions: EditionTally;
    done: boolean;
  } | null = null;
  /** The library's manga (format-gate.ts), read once per run. */
  private manga: { run: number; books: 'all' | Set<string> } | null = null;
  /** The books new arrivals haven't finished with (`arrivalsPending`), read once per run. */
  private pending: { run: number; books: (uuid: string) => boolean } | null = null;
  /** Each series book's own Amazon series (the tally's, memory only). */
  private amazonSeries = new Map<string, string>();

  constructor(private readonly deps: RdbSeriesDeps) {
    this.db = deps.db;
    this.lib = deps.libraryId;
    this.scoped = deps.scoped === true;
    this.key = this.scoped ? `${this.lib}${RDB_NEW_KEY}` : this.lib;
    this.prio = this.scoped ? 0 : RDB_FETCH_PRIORITY;
  }

  private aid(run: number): string {
    return this.scoped ? `${NEW_PREFIX}${run}` : rdbAnalysisId(run);
  }

  // ------------------------------------------------------------ state

  state(): RdbState {
    this.db
      .prepare(`INSERT OR IGNORE INTO rdb_series_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    const r = this.db
      .prepare('SELECT * FROM rdb_series_state WHERE library_id = ?')
      .get(this.key) as {
      mode: RdbMode;
      progress_json: string;
      paused_reason: string | null;
      paused_detail: string | null;
      updated_at: number;
    };
    const stored = JSON.parse(r.progress_json) as Partial<RdbProgress>;
    return {
      libraryId: this.lib,
      mode: r.mode,
      progress: stored.phase ? { ...emptyRdbProgress(), ...stored } : emptyRdbProgress(),
      pausedReason: r.paused_reason,
      pausedDetail: r.paused_detail,
      updatedAt: r.updated_at,
    };
  }

  private save(p: RdbProgress): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO rdb_series_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    this.db
      .prepare('UPDATE rdb_series_state SET progress_json = ?, updated_at = ? WHERE library_id = ?')
      .run(JSON.stringify(p), Date.now(), this.key);
  }

  /** The rules' version the user passed a whole-library spot check under (null = none yet). */
  approvedRules(): number | null {
    const r = this.db
      .prepare('SELECT approved_rules AS v FROM rdb_series_state WHERE library_id = ?')
      .get(this.lib) as { v: number | null } | undefined;
    return r?.v ?? null;
  }

  setMode(mode: RdbMode): void {
    if (this.scoped) throw new Error('The daily pass follows the card’s setting');
    if (mode === 'on' && !this.spotPassed() && !this.emptyLook())
      throw new Error('On needs the spot check first: every one of its changes marked, none wrong');
    this.db
      .prepare(`INSERT OR IGNORE INTO rdb_series_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    this.db
      .prepare('UPDATE rdb_series_state SET mode = ?, updated_at = ? WHERE library_id = ?')
      .run(mode, Date.now(), this.key);
    // The spot check passed for a run made under today's rules (or its look left nothing to
    // write and nothing waiting): they are the approved ones.
    if (mode === 'on' && this.state().progress.rules === RDB_RULES_VERSION) this.approve();
    this.deps.log?.(`RanobeDB series: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  private approve(): void {
    this.db
      .prepare('UPDATE rdb_series_state SET approved_rules = ? WHERE library_id = ?')
      .run(RDB_RULES_VERSION, this.lib);
  }

  /**
   * The card's whole-library look, made under today's rules, ended with no change listed and
   * none waiting (behind another open change, or for an EPUB): it stands in for the spot check
   * (pipeline/empty-look.ts).
   */
  emptyLook(): boolean {
    if (this.scoped) return false;
    return isEmptyLook(this.state().progress, RDB_RULES_VERSION, this.spotCounts().size);
  }

  /** A new run from the start. Refused while a run's changes are being written. */
  again(): void {
    if (this.scoped) throw new Error('The daily pass runs with each new-arrivals run');
    const p = this.state().progress;
    if (p.phase === 'write') throw new Error('The changes are being written: wait for that to end');
    this.startRun(emptyRdbProgress(p.run + 1, this.lib));
    this.deps.log?.('RanobeDB series: looking again from the start');
  }

  private startRun(fresh: RdbProgress): void {
    const db = this.db;
    fresh.rules = RDB_RULES_VERSION;
    db.transaction(() => {
      // The card's new run withdraws the daily pass's open changes too; the daily pass only its own.
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'series' AND library_id = ?
           AND analysis_id LIKE '${this.scoped ? NEW_PREFIX : ANALYSIS_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
      ).run(this.lib);
      db.prepare('DELETE FROM rdb_series_books WHERE library_id = ?').run(this.key);
      db.prepare('DELETE FROM rdb_series_spot WHERE library_id = ?').run(this.key);
      this.save(fresh);
    })();
    this.index = null;
    this.titleIndex = null;
    this.tally = null;
    this.pairs = null;
  }

  async step(): Promise<RdbStep> {
    const st = this.state();
    if (st.mode === 'off') return 'idle';
    // The daily pass works only for a run's books (forRun), stage 4's own run finished or not.
    if (this.scoped ? !st.progress.scope : !this.deps.stage4Done()) return 'idle';
    const p = st.progress;
    if (!this.scoped && p.libraryId !== this.lib) {
      this.startRun(emptyRdbProgress(p.run + (p.libraryId ? 1 : 0), this.lib));
      return 'more';
    }
    if (p.phase === 'done') return 'idle';
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const phase = p.phase;
    // The reader's snapshot, read a slice at a time before the step is timed (read whole on the
    // main thread it held the thread 3.2 s in the rehearsal of 2026-12-01).
    if (phase === 'related' || phase === 'match' || phase === 'propose' || phase === 'write')
      await this.deps.analysis.loadSnapshotAsync(this.lib);
    const t = performance.now();
    let r: RdbStep;
    try {
      r = await this.phaseStep(st, p);
    } finally {
      const ms = performance.now() - t;
      p.times[phase] = (p.times[phase] ?? 0) + ms;
      if (phase !== 'write' && phase !== 'lists' && ms > p.longestStepMs)
        p.longestStepMs = Math.round(ms);
      this.save(p);
    }
    return r;
  }

  private next(p: RdbProgress, phase: RdbPhase): void {
    this.deps.log?.(`RanobeDB series: ${p.phase} done; ${phase} next`);
    p.phase = phase;
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    if (phase === 'done') p.finishedAt = Date.now();
  }

  private async phaseStep(st: RdbState, p: RdbProgress): Promise<RdbStep> {
    switch (p.phase) {
      case 'lists':
        return this.listsStep(p);
      case 'related':
        return this.relatedStep(p);
      case 'match':
        return this.matchStep(p);
      case 'decide':
        return this.decideStep(p);
      case 'propose':
        return this.proposeStep(st, p);
      case 'spot':
        return this.spotStep(st, p);
      case 'write':
        return this.writeStep(st, p);
      default:
        return 'idle';
    }
  }

  // ------------------------------------------------------------ lists

  /** Stores a series answer and asks for the series it names that nobody asked for. */
  private storeList(sid: string, body: Buffer | null, p: RdbProgress): void {
    let parsed: ReturnType<typeof parseSeriesAnswer> = null;
    try {
      parsed = body ? parseSeriesAnswer(sid, JSON.parse(body.toString('utf8'))) : null;
    } catch {
      parsed = null;
    }
    const now = Date.now();
    if (!parsed) {
      this.db
        .prepare(
          `INSERT INTO rdb_series_lists (sid, state, updated_at) VALUES (?, 'failed', ?)
           ON CONFLICT(sid) DO UPDATE SET state = 'failed', updated_at = excluded.updated_at`,
        )
        .run(sid, now);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO rdb_series_lists (sid, title, books_json, related_json, state, updated_at)
         VALUES (?, ?, ?, ?, 'stored', ?)
         ON CONFLICT(sid) DO UPDATE SET title = excluded.title, books_json = excluded.books_json,
           related_json = excluded.related_json, state = 'stored', updated_at = excluded.updated_at`,
      )
      .run(
        sid,
        parsed.list.title,
        JSON.stringify(parsed.list.books),
        JSON.stringify(parsed.related),
        now,
      );
    for (const r of parsed.related) this.ask(r, p);
  }

  /** Asks for a related series' list (once; a list stored or asked already is left). */
  private ask(sid: string, p: RdbProgress): void {
    const have = this.db.prepare('SELECT state FROM rdb_series_lists WHERE sid = ?').get(sid) as
      | { state: string }
      | undefined;
    if (have) return;
    const q = this.deps.queue.enqueue(
      {
        site: 'ranobedb',
        key: seriesKeyOf(sid),
        url: seriesUrl(sid),
        priority: this.prio,
      },
      null,
    );
    this.db
      .prepare(
        `INSERT INTO rdb_series_lists (sid, state, request_id, tries, updated_at)
         VALUES (?, 'asked', ?, 0, ?) ON CONFLICT(sid) DO NOTHING`,
      )
      .run(sid, q.id, Date.now());
    p.lists.asked++;
  }

  /**
   * Stage 4's stored series answers, a slice at a time by key on (site, key): each read off the
   * event loop and stored; the series they name are asked.
   */
  private async listsStep(p: RdbProgress): Promise<RdbStep> {
    if (p.cursor === '' && p.lists.read === 0)
      p.lists.total = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM fetch_requests WHERE site = 'ranobedb'
               AND key >= 'series:' AND key < 'series;' AND state = 'done'`,
          )
          .get() as { n: number }
      ).n;
    const rows = this.db
      .prepare(
        `SELECT id, key FROM fetch_requests WHERE site = 'ranobedb'
           AND key > ? AND key < 'series;' AND state = 'done'
         ORDER BY key LIMIT 50`,
      )
      .all(p.cursor || 'series:') as { id: number; key: string }[];
    if (!rows.length) {
      this.next(p, 'related');
      return 'more';
    }
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS * 4) break;
      p.cursor = r.key;
      p.lists.read++;
      const sid = r.key.slice('series:'.length);
      const have = this.db.prepare(`SELECT state FROM rdb_series_lists WHERE sid = ?`).get(sid) as
        | { state: string }
        | undefined;
      if (have?.state === 'stored') continue;
      const body = await this.deps.queue.readAnswerAsync(r.id);
      this.storeList(sid, body, p);
    }
    return 'more';
  }

  /** The related series asked: stored as they come (and theirs asked), until none is open. */
  private relatedStep(p: RdbProgress): RdbStep | Promise<RdbStep> {
    const rows = this.db
      .prepare(
        `SELECT l.sid, l.request_id, l.tries, r.state FROM rdb_series_lists l
         LEFT JOIN fetch_requests r ON r.id = l.request_id
         WHERE l.state = 'asked' AND (r.state IS NULL OR r.state IN ('done', 'gone', 'failed'))
         LIMIT 50`,
      )
      .all() as { sid: string; request_id: number | null; tries: number; state: string | null }[];
    if (!rows.length) {
      const open = this.db
        .prepare(`SELECT 1 FROM rdb_series_lists WHERE state = 'asked' LIMIT 1`)
        .get();
      if (open) return 'wait';
      p.match.total = this.deps.analysis.seriesPairBooks(this.lib)?.length ?? 0;
      this.next(p, 'match');
      return 'more';
    }
    return (async () => {
      let moved = false;
      const t0 = performance.now();
      for (const r of rows) {
        if (performance.now() - t0 > SLICE_MS * 4) break;
        if (r.state === null) {
          // Lost from the queue: asked again.
          const q = this.deps.queue.enqueue(
            {
              site: 'ranobedb',
              key: seriesKeyOf(r.sid),
              url: seriesUrl(r.sid),
              priority: this.prio,
            },
            null,
          );
          this.db
            .prepare('UPDATE rdb_series_lists SET request_id = ?, updated_at = ? WHERE sid = ?')
            .run(q.id, Date.now(), r.sid);
          moved = true;
          continue;
        }
        if (r.state === 'queued' || r.state === 'leased') continue;
        moved = true;
        if (r.state === 'failed' && r.tries + 1 < FETCH_TRIES) {
          const wait = Math.min(FETCH_RETRY_MAX_MS, FETCH_RETRY_MS * 2 ** r.tries);
          this.deps.queue.requeue(r.request_id!, this.prio, Date.now(), Date.now() + wait);
          this.db
            .prepare('UPDATE rdb_series_lists SET tries = tries + 1, updated_at = ? WHERE sid = ?')
            .run(Date.now(), r.sid);
          continue;
        }
        p.lists.answered++;
        if (r.state === 'gone') {
          this.db
            .prepare(`UPDATE rdb_series_lists SET state = 'gone', updated_at = ? WHERE sid = ?`)
            .run(Date.now(), r.sid);
          continue;
        }
        const body =
          r.state === 'done' ? await this.deps.queue.readAnswerAsync(r.request_id!) : null;
        this.storeList(r.sid, body, p);
      }
      return moved ? 'more' : 'wait';
    })();
  }

  // ------------------------------------------------------------ match

  /** Builds the title index over every stored list, a page of lists at a time. */
  private buildIndexStep(p: RdbProgress): boolean {
    if (this.titleIndex && this.index?.run === p.run && this.index.built) return true;
    if (!this.index || this.index.run !== p.run)
      this.index = { run: p.run, built: false, cursor: '', lists: [] };
    const rows = this.db
      .prepare(
        `SELECT sid, title, books_json FROM rdb_series_lists
         WHERE state = 'stored' AND sid > ? ORDER BY sid LIMIT 500`,
      )
      .all(this.index.cursor) as { sid: string; title: string; books_json: string }[];
    if (!rows.length) {
      this.titleIndex = buildIndex(this.index.lists);
      this.index.built = true;
      this.index.lists = [];
      return true;
    }
    for (const r of rows)
      this.index.lists.push({
        sid: r.sid,
        title: r.title,
        books: JSON.parse(r.books_json) as RdbList['books'],
      });
    this.index.cursor = rows[rows.length - 1].sid;
    return false;
  }

  private books: {
    stamp: number;
    list: NonNullable<ReturnType<Stage4Analysis['seriesPairBooks']>>;
  } | null = null;

  private libraryBooks() {
    const stamp = this.deps.analysis.snapshotStamp(this.lib);
    if (!this.books || this.books.stamp !== stamp)
      this.books = { stamp, list: this.deps.analysis.seriesPairBooks(this.lib) ?? [] };
    return this.books.list;
  }

  private matchStep(p: RdbProgress): RdbStep {
    if (!this.buildIndexStep(p)) return 'more';
    const all = this.libraryBooks();
    if (p.cursor === '') p.match = { done: 0, total: all.length, matched: 0, noEpub: 0 };
    const start = p.cursor === '' ? 0 : parseInt(p.cursor, 10);
    // RanobeDB lists light novels: a manga is no RanobeDB book (every book of a library the move
    // filled, a book stage 4 decided manga or picture-only, a book tagged so; manga-library's
    // 「勇者パーティーにかわいい子がいたので、告白してみた。（コミック）」 matched the novel's entries).
    if (!this.manga || this.manga.run !== p.run)
      this.manga = { run: p.run, books: mangaBooks(this.db, this.lib) };
    if (!this.pending || this.pending.run !== p.run)
      this.pending = { run: p.run, books: arrivalsPending(this.db, this.lib) };
    if (start >= all.length) {
      p.decide.total = all.length;
      this.tally = null;
      this.next(p, 'decide');
      return 'more';
    }
    const put = this.db.prepare(
      `INSERT OR REPLACE INTO rdb_series_books (library_id, calibre_uuid, calibre_id, title, tkey,
         cal_series, cal_index, sid, bid, grp, outcome, name, idx, why, proposed, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)`,
    );
    const now = Date.now();
    const t0 = performance.now();
    let i = start;
    const manga = this.manga.books;
    const pending = this.pending.books;
    // The daily pass's own books are its run's: read once the index has the run's writes and moves.
    const mine = this.scoped ? new Set(p.scope ?? []) : null;
    this.db.transaction(() => {
      for (; i < all.length; i++) {
        if (i > start && performance.now() - t0 > SLICE_MS) break;
        const b = all[i];
        const left = noRanobedbBook(
          inManga(manga, b.uuid),
          this.deps.analysis.snapshotBook(this.lib, b.uuid),
        );
        if (left === 'no-epub') p.match.noEpub = (p.match.noEpub ?? 0) + 1;
        const hit =
          left || (pending(b.uuid) && !mine?.has(b.uuid))
            ? null
            : matchTitle(this.titleIndex!, b.title);
        if (hit) p.match.matched++;
        put.run(
          this.key,
          b.uuid,
          b.calibreId,
          b.title,
          entryKey(b.title),
          b.series,
          b.index,
          hit?.sid ?? null,
          hit?.bid ?? null,
          hit?.group ?? null,
          now,
        );
      }
    })();
    p.match.done = i;
    p.cursor = String(i);
    return 'more';
  }

  // ------------------------------------------------------------ decide

  private listOf(sid: string): RdbList | null {
    const r = this.db
      .prepare(
        `SELECT sid, title, books_json, related_json FROM rdb_series_lists WHERE sid = ? AND state = 'stored'`,
      )
      .get(sid) as
      | { sid: string; title: string; books_json: string; related_json: string | null }
      | undefined;
    return r
      ? {
          sid: r.sid,
          title: r.title,
          books: JSON.parse(r.books_json) as RdbList['books'],
          related: (JSON.parse(r.related_json ?? '[]') as string[]).length > 0,
        }
      : null;
  }

  private rowsAfter(cursor: string, limit: number): BookRow[] {
    return this.db
      .prepare(
        `SELECT * FROM rdb_series_books WHERE library_id = ? AND calibre_uuid > ?
         ORDER BY calibre_uuid LIMIT ?`,
      )
      .all(this.key, cursor, limit) as BookRow[];
  }

  private asBook(r: BookRow) {
    return {
      uuid: r.calibre_uuid,
      title: r.title,
      series: r.cal_series,
      index: r.cal_index,
      hit: r.sid && r.bid && r.grp ? { sid: r.sid, bid: r.bid, group: r.grp } : null,
      ...((snap) => ({
        rdbId: snap?.identifiers.ranobedb ?? null,
        authors: snap?.authors ?? [],
      }))(this.deps.analysis.snapshotBook(this.lib, r.calibre_uuid)),
      amazonSeries: this.amazonSeries.get(r.calibre_uuid) ?? null,
      wrote: this.wroteOf(r.calibre_uuid),
    };
  }

  /** The pass's own last series write of the book, with the value it replaced. */
  private wroteOf(uuid: string): RdbBook['wrote'] {
    const r = this.db
      .prepare(
        `SELECT old_json, new_json FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'series'
           AND state = 'applied' AND analysis_id LIKE '${ANALYSIS_PREFIX}%'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(this.lib, uuid) as { old_json: string | null; new_json: string | null } | undefined;
    if (!r?.new_json) return null;
    const o = JSON.parse(r.old_json ?? '{}') as { name?: string | null; index?: number | null };
    const n = JSON.parse(r.new_json) as { name?: string | null; index?: number | null };
    if (!n.name) return null;
    return {
      name: n.name,
      index: n.index ?? null,
      fromName: o.name ?? null,
      fromIndex: o.index ?? null,
    };
  }

  private decideStep(p: RdbProgress): RdbStep {
    // 1. The library's facts, counted a page at a time (again after a restart: memory only).
    if (!this.tally || this.tally.run !== p.run) {
      this.amazonSeries.clear();
      this.tally = {
        run: p.run,
        cursor: '',
        t: new RdbTally(),
        editions: new EditionTally(),
        done: false,
      };
    }
    if (!this.tally.done) {
      // 250 a turn: each series book's stage-4 evidence is unzipped for its own Amazon record (R2).
      const rows = this.rowsAfter(this.tally.cursor, 250);
      if (!rows.length) {
        this.tally.done = true;
        p.cursor = '';
        p.decide.done = 0;
        return 'more';
      }
      // Rule B: each series book's imprint by openBD's record of its own ISBN (stored by Ids of
      // another volume; never asked here).
      const label = this.db.prepare(
        `SELECT label FROM openbd_records WHERE isbn = ? AND found = 1`,
      );
      // R2: the children's edition the book's own Amazon record (by its saved ASIN) names, from
      // stage 4's evidence (nothing fetched).
      const evidence = this.db.prepare(
        `SELECT evidence FROM ai_items WHERE stage = 'calibre4' AND item_key = ?`,
      );
      const amazonOf = (uuid: string) => {
        const r = evidence.get(`${this.lib}:${uuid}`) as { evidence: Buffer | null } | undefined;
        if (!r?.evidence) return null;
        try {
          const ev = JSON.parse(gunzipSync(r.evidence).toString('utf8')) as {
            amazon?: { title?: string | null; searched?: boolean; series?: string | null } | null;
          };
          return ev.amazon ?? null;
        } catch {
          return null;
        }
      };
      // Rule B (2026-12-08, 鹿の王): a book with no series in Calibre counts in the series stage 4
      // decided for it (its open series proposal, automatic or in review): 鹿の王's つばさ文庫 1 and
      // 2 had none, so they never joined 「鹿の王(角川つばさ文庫)」 beside its 4.
      const decided = this.db.prepare(
        `SELECT new_json FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'series'
           AND state = 'proposed' ORDER BY id DESC LIMIT 1`,
      );
      const decidedOf = (uuid: string): { name: string; index: number | null } | null => {
        const d = decided.get(this.lib, uuid) as { new_json: string | null } | undefined;
        try {
          const v = d?.new_json
            ? (JSON.parse(d.new_json) as { name?: string | null; index?: number | null })
            : null;
          return v?.name ? { name: v.name, index: v.index ?? null } : null;
        } catch {
          return null;
        }
      };
      for (const r of rows) {
        this.tally.t.add(this.asBook(r));
        const pending = r.cal_series ? null : decidedOf(r.calibre_uuid);
        if (!r.cal_series && !pending) {
          this.tally.editions.addOmnibus({ uuid: r.calibre_uuid, title: r.title });
          continue;
        }
        const amazon = amazonOf(r.calibre_uuid);
        // The series the book's own Amazon record (by its saved ASIN, never a search) lists it in.
        const own = amazon?.searched === false ? amazonSeriesName(amazon.series) : null;
        if (own && r.cal_series) this.amazonSeries.set(r.calibre_uuid, own);
        const isbn = this.deps.analysis.snapshotBook(this.lib, r.calibre_uuid)?.identifiers.isbn;
        this.tally.editions.add({
          uuid: r.calibre_uuid,
          title: r.title,
          series: r.cal_series ?? pending!.name,
          index: r.cal_series ? r.cal_index : pending!.index,
          label: isbn
            ? ((label.get(isbn) as { label: string | null } | undefined)?.label ?? null)
            : null,
          own: ownEditionOf(amazon),
          id: r.calibre_id,
          listed: !!r.bid,
        });
      }
      this.tally.cursor = rows[rows.length - 1].calibre_uuid;
      return 'more';
    }
    // 2. Each book decided.
    const lib = this.tally.t.library();
    const rows = this.rowsAfter(p.cursor, 300);
    if (!rows.length) {
      this.editions(this.tally.editions);
      this.conflicts();
      this.countOutcomes(p);
      p.propose.total = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM rdb_series_books WHERE library_id = ?
               AND outcome IN ('join', 'move', 'onename', 'edition')`,
          )
          .get(this.key) as { n: number }
      ).n;
      this.next(p, 'propose');
      return 'more';
    }
    const set = this.db.prepare(
      `UPDATE rdb_series_books SET outcome = ?, name = ?, idx = ?, why = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const lists = new Map<string, RdbList | null>();
    const now = Date.now();
    const t0 = performance.now();
    this.db.transaction(() => {
      for (const r of rows) {
        if (performance.now() - t0 > SLICE_MS) break;
        p.cursor = r.calibre_uuid;
        p.decide.done++;
        let list: RdbList | null = null;
        if (r.sid) {
          if (!lists.has(r.sid)) lists.set(r.sid, this.listOf(r.sid));
          list = lists.get(r.sid) ?? null;
        }
        const d = decide(this.asBook(r), lib, list);
        set.run(d.outcome, d.name, d.index, d.why, now, this.key, r.calibre_uuid);
      }
    })();
    return 'more';
  }

  /**
   * Rule B over the decided books: a children's imprint's books of a series that also holds the same
   * work in another edition become the edition's own series (rules.ts EditionTally). Never over a
   * change rule A decided (join, move, one name) for the book.
   */
  private editions(t: EditionTally): void {
    const set = this.db.prepare(
      `UPDATE rdb_series_books SET outcome = ?, name = ?, idx = ?, why = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ?
         AND (outcome IS NULL OR outcome NOT IN ('join', 'move', 'onename'))`,
    );
    const now = Date.now();
    this.db.transaction(() => {
      for (const [uuid, d] of t.decide((h, b) => this.textHolds(h, b)))
        set.run(d.outcome, d.name, d.index, d.why, now, this.key, uuid);
    })();
  }

  /** Stage 3's last measure: holder's text holds held's whole (>= 0.9), not the other way (<= 0.75). */
  private textHolds(holderId: number, heldId: number): boolean {
    // Stage 3's last analysis, looked up once per run (it cannot change inside a step).
    const run = this.tally?.run ?? -1;
    if (!this.pairs || this.pairs.run !== run)
      this.pairs = {
        run,
        analysis:
          (
            this.db
              .prepare(
                'SELECT analysis_id AS a FROM content_pairs WHERE library_id = ? ORDER BY id DESC LIMIT 1',
              )
              .get(this.lib) as { a: string | null } | undefined
          )?.a ?? null,
      };
    if (this.pairs.analysis === null) return false;
    // The pair in either order, each by the index's whole key, the lower first book's row first
    // (the index's order). One query with OR read every pair of the analysis: 2 ms a call, and
    // rule B asks for 6,319 pairs in one step (18 s on a copy of 2026-12-15).
    const one = this.db.prepare(
      `SELECT a_id, a_in_b, b_in_a FROM content_pairs INDEXED BY content_pairs_books
       WHERE analysis_id = ? AND a_id = ? AND b_id = ? AND a_in_b IS NOT NULL`,
    );
    const lo = Math.min(holderId, heldId);
    const hi = Math.max(holderId, heldId);
    const r = (one.get(this.pairs.analysis, lo, hi) ?? one.get(this.pairs.analysis, hi, lo)) as
      | { a_id: number; a_in_b: number; b_in_a: number }
      | undefined;
    if (!r) return false;
    const heldIn = r.a_id === heldId ? r.a_in_b : r.b_in_a;
    const holderIn = r.a_id === heldId ? r.b_in_a : r.a_in_b;
    // The held book is a volume of the other edition, not a short, sample or part (at least 35 %
    // of the holder: 鹿の王 文庫 3, 4 are 44-57 % of 下; 魔弾 7, 8 are 28-30 % of a 第3章 set).
    return heldIn >= 0.9 && holderIn <= 0.75 && holderIn >= 0.35;
  }

  /** Two books given one number of one series under different titles: both go to review. */
  private conflicts(): void {
    this.db
      .prepare(
        `UPDATE rdb_series_books SET outcome = 'review',
           why = 'Another book is given the same number of ' || name
         WHERE library_id = ? AND outcome IN ('join', 'move', 'onename', 'edition') AND idx IS NOT NULL
           AND (name, idx) IN (
             SELECT name, idx FROM rdb_series_books
             WHERE library_id = ? AND outcome IN ('join', 'move', 'onename', 'edition') AND idx IS NOT NULL
             GROUP BY name, idx HAVING COUNT(DISTINCT tkey) > 1)`,
      )
      .run(this.key, this.key);
  }

  private countOutcomes(p: RdbProgress): void {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT outcome, COUNT(*) AS n FROM rdb_series_books INDEXED BY rdb_series_books_outcome
         WHERE library_id = ? AND outcome IS NOT NULL GROUP BY outcome`,
      )
      .all(this.key) as { outcome: string; n: number }[])
      out[r.outcome] = r.n;
    p.outcomes = out;
  }

  // ------------------------------------------------------------ proposals

  private isYours(uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field IN ('series', 'series_index')`,
      )
      .get(this.lib, uuid);
  }

  /**
   * The book's series change under the pass's analysis id, from the reader's current snapshot:
   * left when its Calibre series changed since it was decided. Its earlier open row is replaced.
   */
  proposeOne(
    run: number,
    uuid: string,
    inScope?: (uuid: string) => boolean,
  ):
    | 'proposed'
    | 'held'
    | 'yours'
    | 'undone'
    | 'changed'
    | 'noepub'
    | 'gone'
    | 'written'
    | 'mates' {
    const db = this.db;
    const lib = this.lib;
    const key = this.key;
    const r = db
      .prepare(`SELECT * FROM rdb_series_books WHERE library_id = ? AND calibre_uuid = ?`)
      .get(key, uuid) as BookRow | undefined;
    if (!r || !CHANGES.includes(r.outcome as RdbOutcome) || !r.name) return 'gone';
    const book = this.deps.analysis.snapshotBook(lib, uuid);
    if (!book) return 'gone';
    const ex = this.deps.analysis.calibreExtras(lib, book.calibreId);
    const series = ex?.series ?? null;
    const index = ex?.series ? (ex.seriesIndex ?? null) : null;
    const aid = this.aid(run);
    const rows = db
      .prepare(
        `SELECT id, state, class, analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'series'`,
      )
      .all(lib, uuid) as { id: number; state: string; class: string; analysis_id: string | null }[];
    const ours = (x: { analysis_id: string | null }) =>
      (x.analysis_id ?? '').startsWith(ANALYSIS_PREFIX);
    const mine = rows.filter((x) => x.analysis_id === aid);
    if (mine.some((m) => m.state === 'applied' || m.state === 'queued')) return 'written';
    const setOut = db.prepare(
      'UPDATE rdb_series_books SET proposed = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?',
    );
    const now = Date.now();
    let out: 'proposed' | 'held' | 'yours' | 'undone' | 'changed' | 'noepub' | 'mates' = 'proposed';
    if (rows.some((x) => ours(x) && x.state === 'undone')) out = 'undone';
    else if (this.isYours(uuid)) out = 'yours';
    // The write path writes no book without an EPUB (and counts it as changed in Calibre): it
    // waits for one (the "Books without an EPUB" pass).
    else if (!book.filePath) out = 'noepub';
    else if (series !== r.cal_series || (series !== null && index !== r.cal_index)) out = 'changed';
    else if (
      rows.some(
        (x) => !ours(x) && x.class === 'auto' && (x.state === 'proposed' || x.state === 'queued'),
      )
    )
      out = 'held';
    // The daily pass: a book whose series' other books would be renamed or moved with it is
    // listed, never written alone (a series is never left under two names; the card's own run
    // changes them together, behind its spot check).
    else if (inScope && this.matesMove(r, inScope)) out = 'mates';
    db.transaction(() => {
      for (const m of mine)
        if (m.state === 'proposed')
          db.prepare('DELETE FROM proposed_changes WHERE id = ? AND batch_id IS NULL').run(m.id);
      if (out !== 'proposed') {
        setOut.run(out, now, key, uuid);
        return;
      }
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'series', ?, ?, 'rdb-series', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        lib,
        book.calibreId,
        uuid,
        JSON.stringify({ name: series, index }),
        // As Calibre stores it: a full-width space is a plain one there (RanobeDB's titles have them).
        JSON.stringify({ name: (r.name ?? '').replace(/\u3000/gu, ' '), index: r.idx }),
        JSON.stringify({ rdbSeries: { outcome: r.outcome, sid: r.sid, bid: r.bid } }),
        aid,
        now,
        now,
      );
      setOut.run('proposed', now, key, uuid);
    })();
    return out;
  }

  /**
   * Another book outside the daily pass's scope that the pass would rename or move (move, one
   * name, edition) in the series this book is in or goes to.
   */
  private matesMove(r: BookRow, inScope: (uuid: string) => boolean): boolean {
    const names = [r.name, r.cal_series].filter((n): n is string => !!n);
    if (!names.length) return false;
    const marks = names.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid AS u FROM rdb_series_books INDEXED BY rdb_series_books_outcome
         WHERE library_id = ? AND outcome IN ('move', 'onename', 'edition')
           AND (name IN (${marks}) OR cal_series IN (${marks}))`,
      )
      .all(this.key, ...names, ...names) as { u: string }[];
    return rows.some((m) => m.u !== r.calibre_uuid && !inScope(m.u));
  }

  private scopeSet: { run: number; books: Set<string> } | null = null;

  private proposeChunk(p: RdbProgress): boolean {
    if (p.cursor === '')
      p.propose = {
        ...p.propose,
        done: 0,
        proposed: 0,
        held: 0,
        yours: 0,
        undone: 0,
        changed: 0,
        noepub: 0,
        mates: 0,
      };
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM rdb_series_books INDEXED BY rdb_series_books_outcome
         WHERE library_id = ? AND outcome IN ('join', 'move', 'onename', 'edition') AND calibre_uuid > ?
         ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(this.key, p.cursor) as { calibre_uuid: string }[];
    if (!rows.length) return false;
    this.deps.analysis.loadSnapshot(this.lib);
    // The daily pass proposes only for its run's books.
    if (this.scoped && (!this.scopeSet || this.scopeSet.run !== p.run))
      this.scopeSet = { run: p.run, books: new Set(p.scope ?? []) };
    const scope = this.scoped ? this.scopeSet!.books : null;
    const inScope = scope ? (u: string) => scope.has(u) : undefined;
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      p.cursor = r.calibre_uuid;
      if (scope && !scope.has(r.calibre_uuid)) continue;
      p.propose.done++;
      const o = this.proposeOne(p.run, r.calibre_uuid, inScope);
      if (o === 'noepub') p.propose.noepub = (p.propose.noepub ?? 0) + 1;
      else if (o === 'mates') p.propose.mates = (p.propose.mates ?? 0) + 1;
      else if (o in p.propose) (p.propose as unknown as Record<string, number>)[o]++;
    }
    return true;
  }

  private proposeStep(st: RdbState, p: RdbProgress): RdbStep {
    if (this.proposeChunk(p)) return 'more';
    // The daily pass has no spot check of its own: it writes under the card's approved rules.
    if (this.scoped) this.next(p, p.propose.proposed > 0 && st.mode === 'on' ? 'write' : 'done');
    else {
      this.next(p, p.propose.proposed > 0 ? 'spot' : 'done');
      // An On card whose look under today's rules left nothing: the rules are the approved ones.
      if (st.mode === 'on' && isEmptyLook(p, RDB_RULES_VERSION, this.spotCounts().size)) {
        this.approve();
        this.deps.log?.('RanobeDB series: the look listed nothing; its rules are approved');
      }
    }
    return 'more';
  }

  // ------------------------------------------------------------ the spot check

  private spotStep(st: RdbState, p: RdbProgress): RdbStep {
    if (p.spot.drawnAt === null) {
      this.drawSpot(p);
      return 'more';
    }
    if (st.mode === 'on' && this.spotPassed()) {
      this.next(p, 'write');
      return 'more';
    }
    return 'idle';
  }

  drawSpot(p: RdbProgress): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT calibre_uuid, outcome FROM rdb_series_books
         WHERE library_id = ? AND proposed = 'proposed'`,
      )
      .all(this.key) as { calibre_uuid: string; outcome: string }[];
    const by: Record<string, string[]> = {};
    for (const r of rows) (by[r.outcome] ??= []).push(r.calibre_uuid);
    const shares = sidSpotShares(
      Object.fromEntries(Object.entries(by).map(([s, v]) => [s, v.length])),
      RDB_SPOT_SIZE,
    );
    const put = db.prepare(
      `INSERT OR REPLACE INTO rdb_series_spot (library_id, calibre_uuid, position, verdict, decided_at)
       VALUES (?, ?, ?, NULL, NULL)`,
    );
    let pos = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM rdb_series_spot WHERE library_id = ?').run(this.key);
      for (const s of Object.keys(by).sort()) {
        const pick = by[s]
          .map((u) => ({ u, k: rdbSpotOrderKey(p.run, u) }))
          .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
          .slice(0, shares[s] ?? 0);
        for (const { u } of pick) put.run(this.key, u, pos++);
      }
    })();
    p.spot.drawnAt = Date.now();
    p.spot.size = pos;
    this.deps.log?.(`RanobeDB series: the spot check is ready (${pos} changes)`);
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare(
        'SELECT verdict, COUNT(*) AS n FROM rdb_series_spot WHERE library_id = ? GROUP BY verdict',
      )
      .all(this.key) as { verdict: string | null; n: number }[];
    const n = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const size = rows.reduce((a, r) => a + r.n, 0);
    return { size, right: n('right'), wrong: n('wrong'), open: n(null) };
  }

  spotPassed(): boolean {
    const c = this.spotCounts();
    return c.size > 0 && c.open === 0 && c.wrong <= RDB_SPOT_MAX_WRONG;
  }

  setVerdict(uuid: string, verdict: 'right' | 'wrong' | null): void {
    const st = this.state();
    if (st.progress.phase === 'write' || st.progress.phase === 'done')
      throw new Error('The spot check is closed: its changes are being written or were written');
    const r = this.db
      .prepare(
        'UPDATE rdb_series_spot SET verdict = ?, decided_at = ? WHERE library_id = ? AND calibre_uuid = ?',
      )
      .run(verdict, verdict ? Date.now() : null, this.key, uuid);
    if (r.changes === 0) throw new Error('Not one of the spot check’s changes');
    if (st.mode === 'on' && !this.spotPassed()) this.setMode('analyse');
  }

  // ------------------------------------------------------------ writing (On)

  /**
   * Stage 4's own open review proposals for the series of the books this run wrote are withdrawn:
   * Calibre holds RanobeDB's series now and stage 4 decides them again from there.
   */
  private follow(p: RdbProgress): void {
    const r = this.db
      .prepare(
        `DELETE FROM proposed_changes
         WHERE library_id = ? AND stage = 4 AND field = 'series' AND state = 'proposed'
           AND class = 'review' AND batch_id IS NULL
           AND (analysis_id IS NULL OR analysis_id NOT LIKE '${ANALYSIS_PREFIX}%')
           AND calibre_uuid IN (
             SELECT calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_stage
             WHERE stage = 4 AND state = 'applied' AND library_id = ? AND field = 'series'
               AND analysis_id = ?)`,
      )
      .run(this.lib, this.lib, this.aid(p.run));
    p.write.followed += r.changes;
  }

  private async writeStep(st: RdbState, p: RdbProgress): Promise<RdbStep> {
    if (st.mode !== 'on') return 'idle';
    if (!p.write.rebuilt || (p.write.rebuildVersion ?? 1) < WRITE_REBUILD) {
      if (p.write.rebuilt) {
        // Made before this version: made again from the start.
        p.write.rebuilt = false;
        p.cursor = '';
      }
      if (this.proposeChunk(p)) return 'more';
      p.write.rebuilt = true;
      p.write.rebuildVersion = WRITE_REBUILD;
      p.cursor = '';
      return 'more';
    }
    const wait = this.deps.writeWait(this.lib);
    if (wait) {
      p.write.waiting = wait;
      return 'wait';
    }
    const r = await this.deps.batches.plan(this.lib, { analysisId: this.aid(p.run) });
    if (r.batch) {
      p.write.batches.push(r.batch.id);
      p.write.waiting = 'A batch is being applied';
      this.deps.log?.(`RanobeDB series: batch ${r.batch.id} planned`);
      return 'wait';
    }
    if (r.reason && !/nothing/i.test(r.reason)) {
      p.write.waiting = r.reason;
      return 'wait';
    }
    this.follow(p);
    p.write.waiting = null;
    p.write.finishedAt = Date.now();
    this.next(p, 'done');
    return 'more';
  }

  // ------------------------------------------------------------ the page

  private view(r: BookRow, run: number): RdbBookView {
    const list = r.sid
      ? (this.db
          .prepare('SELECT title, books_json FROM rdb_series_lists WHERE sid = ?')
          .get(r.sid) as { title: string | null; books_json: string | null } | undefined)
      : undefined;
    const entry =
      r.sid && r.bid
        ? {
            sid: r.sid,
            bid: r.bid,
            list: list?.title ?? null,
            title:
              (list?.books_json
                ? (JSON.parse(list.books_json) as RdbList['books']).find((e) => e.id === r.bid)
                    ?.title
                : null) ?? null,
          }
        : null;
    const prop = this.db
      .prepare(
        `SELECT state FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'series' AND analysis_id = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(this.lib, r.calibre_uuid, this.aid(run)) as { state: string } | undefined;
    return {
      uuid: r.calibre_uuid,
      calibreId: r.calibre_id,
      title: r.title,
      series: r.cal_series,
      index: r.cal_index,
      outcome: r.outcome,
      name: r.name,
      number: r.idx,
      why: r.why,
      entry,
      proposal: prop?.state ?? (r.proposed && r.proposed !== 'proposed' ? r.proposed : null),
    };
  }

  /** The books of one outcome, a page at a time, by series name and number. */
  listBooks(
    outcome: string,
    offset: number,
    limit: number,
  ): { total: number; items: RdbBookView[] } {
    const ofBook = found.bookOrText(['calibre_uuid'], ['name']);
    const total = (
      listDb(this.db)
        .prepare(
          `SELECT COUNT(*) AS n FROM rdb_series_books INDEXED BY rdb_series_books_outcome
           WHERE library_id = ? AND outcome = ?${ofBook}`,
        )
        .get(this.key, outcome) as { n: number }
    ).n;
    const rows = listDb(this.db)
      .prepare(
        `SELECT * FROM rdb_series_books INDEXED BY rdb_series_books_outcome
         WHERE library_id = ? AND outcome = ?${ofBook}
         ORDER BY name, idx, calibre_uuid LIMIT ? OFFSET ?`,
      )
      .all(this.key, outcome, limit, offset) as BookRow[];
    const run = this.state().progress.run;
    return { total, items: rows.map((r) => this.view(r, run)) };
  }

  listSpot(): { uuid: string; verdict: 'right' | 'wrong' | null; book: RdbBookView | null }[] {
    const rows = this.db
      .prepare(
        `SELECT s.calibre_uuid AS su, s.verdict AS verdict, b.* FROM rdb_series_spot s
         LEFT JOIN rdb_series_books b ON b.library_id = s.library_id AND b.calibre_uuid = s.calibre_uuid
         WHERE s.library_id = ? ORDER BY s.position`,
      )
      .all(this.key) as (BookRow & { su: string; verdict: 'right' | 'wrong' | null })[];
    const run = this.state().progress.run;
    return rows.map((r) => ({
      uuid: r.su,
      verdict: r.verdict,
      book: r.calibre_id !== null && r.calibre_id !== undefined ? this.view(r, run) : null,
    }));
  }

  proposalCounts(run: number): Record<string, number> {
    return proposalCountsByState(this.db, {
      library: this.lib,
      stage: 4,
      analysis: this.aid(run),
      fields: ['series'],
      states: ['proposed', 'queued', 'applied', 'skipped', 'undone'],
    });
  }

  status(now = Date.now()): unknown {
    const st = this.state();
    const p = st.progress;
    const proposals = this.proposalCounts(p.run);
    const listsOpen =
      p.phase === 'related'
        ? (
            this.db
              .prepare(`SELECT COUNT(*) AS n FROM rdb_series_lists WHERE state = 'asked'`)
              .get() as { n: number }
          ).n
        : 0;
    return {
      mode: st.mode,
      pausedReason: st.pausedReason,
      pausedDetail: st.pausedDetail,
      stage4Done: this.deps.stage4Done(),
      progress: p,
      bar: rdbBar(p, now, {
        written: (proposals.applied ?? 0) + (proposals.skipped ?? 0),
        toWrite: (proposals.proposed ?? 0) + (proposals.queued ?? 0),
        listsOpen,
      }),
      proposals,
      spot: this.spotCounts(),
      spotPassed: this.spotPassed(),
      emptyLook: this.emptyLook(),
      spotSize: RDB_SPOT_SIZE,
      rules: { version: RDB_RULES_VERSION, approved: this.approvedRules() },
    };
  }

  // ------------------------------------------------------------ the daily run's pass

  /**
   * The daily pass for a new-arrivals run: the lists read and every book matched and decided as
   * the card's run does it, then a change proposed for the run's books only (with those it listed
   * before and never wrote, and those an earlier run left waiting for a list), and written
   * (`write`: the card is On and today's rules are the approved ones) or left listed. Returns why
   * the run must wait, RDB_PASS_MORE while its turn's slice is used up, or null when this run's
   * part is done.
   */
  async forRun(run: number, uuids: string[], write: boolean): Promise<string | null> {
    if (!this.scoped) throw new Error('forRun is the daily pass’s');
    const st = this.state();
    if (st.progress.run !== run || !st.progress.scope) {
      if (st.progress.phase === 'write' && st.progress.scope)
        return 'An earlier run’s series changes are being written';
      const listed = (
        this.db
          .prepare(
            `SELECT DISTINCT calibre_uuid AS u FROM proposed_changes
             WHERE stage = 4 AND field = 'series' AND library_id = ?
               AND analysis_id LIKE '${NEW_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
          )
          .all(this.lib) as { u: string }[]
      ).map((r) => r.u);
      const scope = [...new Set([...uuids, ...listed, ...(st.progress.left ?? [])])].sort();
      // Nothing to look at: no run of the pass is made (its last one stays on the card).
      if (!scope.length) return null;
      const fresh = emptyRdbProgress(run, this.lib);
      fresh.scope = scope;
      this.startRun(fresh);
    }
    const mode: RdbMode = write ? 'on' : 'analyse';
    if (this.state().mode !== mode)
      this.db
        .prepare('UPDATE rdb_series_state SET mode = ?, updated_at = ? WHERE library_id = ?')
        .run(mode, Date.now(), this.key);
    const t0 = performance.now();
    for (;;) {
      const r = await this.step();
      const p = this.state().progress;
      if (p.phase === 'done') {
        this.release();
        return null;
      }
      if (r === 'wait') {
        if (p.phase === 'write') return p.write.waiting ?? 'Writing the series changes';
        if (Date.now() - (p.phaseStartedAt ?? Date.now()) < DAILY_LISTS_WAIT_MS)
          return 'Waiting for RanobeDB’s answers (its series lists)';
        // RanobeDB keeps a related list back: the run goes on; these books are looked at again
        // with the next run (nothing is decided from an incomplete set of lists).
        p.left = p.scope;
        this.next(p, 'done');
        this.save(p);
        this.release();
        this.deps.log?.(
          `RanobeDB series: the daily pass leaves ${p.scope?.length ?? 0} books to the next run (a series list is still open)`,
        );
        return null;
      }
      if (r === 'idle') return null;
      if (performance.now() - t0 > 200) return RDB_PASS_MORE;
    }
  }

  /** The run's working memory (the title index over every list, the counts) let go. */
  private release(): void {
    this.index = null;
    this.titleIndex = null;
    this.tally = null;
    this.books = null;
    this.scopeSet = null;
    this.amazonSeries.clear();
  }

  /** The daily pass as the card shows it: its last run and what it listed or wrote. */
  daily(): {
    run: number | null;
    phase: RdbPhase;
    books: number;
    listed: number;
    written: number;
    mates: number;
    left: number;
    waiting: string | null;
  } {
    const p = this.state().progress;
    const counts = proposalCountsByPrefix(this.db, {
      library: this.lib,
      stage: 4,
      prefix: NEW_PREFIX,
      field: 'series',
      states: ['proposed', 'queued', 'applied'],
    });
    return {
      run: p.scope ? p.run : null,
      phase: p.phase,
      books: p.scope?.length ?? 0,
      listed: (counts.proposed ?? 0) + (counts.queued ?? 0),
      written: counts.applied ?? 0,
      mates: p.propose.mates ?? 0,
      left: p.left?.length ?? 0,
      waiting: p.phase === 'write' ? p.write.waiting : null,
    };
  }
}

// ---------------------------------------------------------------- the card's bar

export interface RdbBar {
  phase: RdbPhase;
  done: number;
  total: number | null;
  leftMs: number | null;
}

const MIN_MEASURED = 20;

/** The phase's bar and time left, at the pace this phase has had since it started. */
export function rdbBar(
  p: RdbProgress,
  now: number,
  w: { written: number; toWrite: number; listsOpen: number },
): RdbBar {
  const rate = (done: number, total: number): number | null => {
    const ms = now - (p.phaseStartedAt ?? now);
    if (total <= done) return 0;
    if (done < MIN_MEASURED || ms <= 0) return null;
    return Math.round(((total - done) * ms) / done);
  };
  switch (p.phase) {
    case 'lists':
      return {
        phase: p.phase,
        done: p.lists.read,
        total: p.lists.total || null,
        leftMs: p.lists.total ? rate(p.lists.read, p.lists.total) : null,
      };
    case 'related': {
      const total = p.lists.answered + w.listsOpen;
      return {
        phase: p.phase,
        done: p.lists.answered,
        total: total || null,
        leftMs: total ? rate(p.lists.answered, total) : null,
      };
    }
    case 'match':
      return {
        phase: p.phase,
        done: p.match.done,
        total: p.match.total || null,
        leftMs: p.match.total ? rate(p.match.done, p.match.total) : null,
      };
    case 'decide':
      return {
        phase: p.phase,
        done: p.decide.done,
        total: p.decide.total || null,
        leftMs: p.decide.total ? rate(p.decide.done, p.decide.total) : null,
      };
    case 'propose':
      return {
        phase: p.phase,
        done: p.propose.done,
        total: p.propose.total || null,
        leftMs: p.propose.total ? rate(p.propose.done, p.propose.total) : null,
      };
    case 'write': {
      const total = w.written + w.toWrite;
      return { phase: p.phase, done: w.written, total: total || null, leftMs: null };
    }
    default:
      return { phase: p.phase, done: 0, total: null, leftMs: null };
  }
}

/**
 * Why a book is matched to no RanobeDB entry, or null. RanobeDB lists light novels: a manga is
 * no RanobeDB book ('comic': stage 4 decided it manga or picture-only, or Calibre tags it so).
 * Rules 2: a book without an EPUB is left too ('no-epub'). The cleanup reads a book's form from
 * its EPUB, so nothing says yet whether it is the novel or the manga of the same title and
 * number, and such a book is written only once it has one anyway. The look of 2026-12-21 had
 * matched 87 of them to a novel's entry: of the 45 holding an ISBN, openBD's record of 5 is a
 * comic's (薬屋のひとりごと(12) ビッグガンガンコミックス, 魔王様、リトライ! 1 モンスターコミックス, …) and
 * one is another volume's; the 42 without an ISBN could not be told apart at all.
 */
export function noRanobedbBook(
  manga: boolean,
  book: { tags?: readonly string[]; filePath?: string | null } | null | undefined,
): 'comic' | 'no-epub' | null {
  if (manga || (book?.tags ?? []).some((t) => t === 'マンガ' || t === '画像のみ')) return 'comic';
  return book && !book.filePath ? 'no-epub' : null;
}

/**
 * The books new arrivals haven't finished with: a book the cleanup doesn't know yet (an arrivals
 * run is adding it, or it was added by hand and no run has taken it in), or one whose run hasn't
 * finished. Their format is decided and their manga moved to manga-library only later in that
 * run, so rule A leaves them to the next look (2026-12-07, run 10: run 58 was adding 526 books,
 * and the manga 「追放されるたびに…【電子単行本】 1-4 (ヤングチャンピオン・コミックス)」 and 「仕事帰り、独身の
 * 美人上司に頼まれて 2/3」 joined the novels' series on the novels' numbers). A library the
 * arrivals never recorded (no row) holds none.
 */
export function arrivalsPending(
  db: Database.Database,
  libraryId: string,
): (uuid: string) => boolean {
  const known = new Map<string, boolean>();
  for (const r of db
    .prepare(
      `SELECT k.calibre_uuid AS u,
              (k.origin IN ('baseline', 'move', 'undo')
                OR (k.run_id IS NOT NULL AND r.finished_at IS NOT NULL)) AS done
         FROM calibre_known_books k LEFT JOIN calibre_arrival_runs r ON r.id = k.run_id
        WHERE k.library_id = ? AND k.gone_at IS NULL`,
    )
    .all(libraryId) as { u: string; done: number }[])
    known.set(r.u, r.done === 1);
  if (!known.size) return () => false;
  return (uuid) => known.get(uuid) !== true;
}
