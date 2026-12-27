/**
 * Store ids on several books (design `shared-store-ids.md`, plan approved by the user
 * 2026-11-28: "two books carry the same id only when they are the same book, as with series
 * numbers"). One pass per Calibre library with its own Off / Preview / On (shared_ids_state,
 * cleanup.db 44).
 *
 * Phases, each resumable (cursors and rows in cleanup.db), in slices of about 25 ms:
 *   groups  every id value two or more Calibre books of the library hold (the reader's index of
 *           Calibre, ttsu.db book_identifiers by (type, value)), read a slice at a time.
 *   decide  each value from the books' own evidence (rules.ts decideGroup): the same book (left
 *           alone), one book's (the others lose it), a record to look up, or review.
 *   lookup  the value's own record through the cleanup's fetch queue (NDL Search for an ISBN,
 *           Google Books' page for a google id, Amazon's page for an ASIN), then decided again:
 *           the book the record is keeps the value; the record being one other book of the
 *           library, every holder loses it; anything else is review.
 *   propose one identifiers change per book losing a value (only those keys), under this pass's
 *           analysis id (stage 4's own On never plans them).
 *   spot    50 removals drawn across the keys and the ways they were decided; the user marks
 *           each one. On needs every one marked and none wrong.
 *   write   On only: the proposals made again from the reader's current snapshot, then written
 *           through stage 4's field batches (Undo per batch).
 *
 * Never: a value is added, a value no evidence settles is removed, a book whose identifiers are
 * the user's is touched, a value the user undid is removed again.
 */
import { isEmptyLook } from '../pipeline/empty-look';
import type Database from 'better-sqlite3';
import { proposalCountsByPrefix, proposalCountsByState } from '../proposal-counts';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import type { Stage2Batches } from '../stage2-batches';
import type { Stage4Analysis } from '../stage4/analysis';
import type { FetchQueue } from '../stage4/queue';
import { SidChoices } from './choices';
import { lookupRequest, recordTitles } from './records';
import { LOOKUP_SITE, decideGroup, type SidBook, type SidDecision, type SidHow } from './rules';
import { inFound, listDb, whenSearching } from '../list-search';

export const SID_PHASES = [
  'groups',
  'decide',
  'lookup',
  'propose',
  'spot',
  'write',
  'done',
] as const;
export type SidPhase = (typeof SID_PHASES)[number];
export type SidMode = 'off' | 'analyse' | 'on';

/** The spot check: this many removals, and On only with none of them wrong (the user's bar). */
export const SID_SPOT_SIZE = 50;
export const SID_SPOT_MAX_WRONG = 0;
/** Below the daily arrivals' and the stages' own requests (as the ratings' -5/-2). */
export const SID_LOOKUP_PRIORITY = -3;

const SLICE_MS = 25;
/**
 * A lookup the site kept refusing (the queue gave it up) is put back in line this long after,
 * doubled each time, at most `LOOKUP_RETRY_MAX_MS`, this many times; never decided from no record
 * (the user, 2026-11-25: a book quietly left with its wrong link is a wrong link).
 */
const LOOKUP_RETRY_MS = 10 * 60_000;
const LOOKUP_RETRY_MAX_MS = 2 * 3600_000;
const LOOKUP_TRIES = 6;
const GROUP_ROWS = 1000;
const ANALYSIS_PREFIX = 'shared-ids:';
export const sidAnalysisId = (run: number): string => `${ANALYSIS_PREFIX}${run}`;
/**
 * The daily run's own pass over its books (one pipeline P1): its changes are under
 * `shared-ids:new:<the arrivals run>`, its rows under the library's id + this.
 */
const NEW_PREFIX = `${ANALYSIS_PREFIX}new:`;
export const SID_NEW_KEY = '#new';
/** forRun's answer when it has more to do right away (not a wait). */
export const ID_PASS_MORE = 'more';
/**
 * The version of this card's rules (rules.ts, records.ts and the decisions in this file). Bump
 * it with any change to what the card removes: tests/pipeline-ids.test.ts fails when those files
 * change without it. The daily run writes this card's removals only while this is the version
 * whose whole-library spot check the user passed (the user, 2026-12-13: "approved rules");
 * after a bump it only lists them.
 */
export const SID_RULES_VERSION = 3;

export interface SidProgress {
  run: number;
  /** The rules' version the run was started under (absent: a run from before versions). */
  rules?: number;
  /** The daily run's pass: the books whose ids it looks at (the run's, and those listed before). */
  scope?: string[];
  /** The daily run's pass: books of runs it could not look at yet (stage 4 was not done). */
  pending?: string[];
  libraryId: string | null;
  phase: SidPhase;
  /** groups: the last (key, value) read, as JSON; other phases: the last row's key. */
  cursor: string;
  startedAt: number | null;
  phaseStartedAt: number | null;
  groups: { rows: number; totalRows: number; values: number };
  decide: { done: number; total: number };
  lookup: { asked: number; answered: number; total: number };
  /** Values by outcome once decided (same / settled / review). */
  outcomes: Record<string, number>;
  propose: {
    total: number;
    done: number;
    proposed: number;
    held: number;
    nothing: number;
    yours: number;
    undone: number;
  };
  spot: { drawnAt: number | null; size: number };
  write: {
    /**
     * Before writing, every settled value is decided again with today's data (stage 3's answers,
     * the library, the stored records): one whose decision changed since is listed instead and
     * its removals withdrawn (a manga part D1 deploy re-measured stage 3 under a finished
     * Preview, 2026-11-29). `rechecked` once the last value was looked at; `changed` how many.
     */
    rechecked?: boolean;
    recheckCursor?: string;
    changed?: number;
    rebuilt: boolean;
    batches: string[];
    waiting: string | null;
    finishedAt: number | null;
  };
  times: Record<string, number>;
  longestStepMs: number;
  finishedAt: number | null;
}

export function emptySidProgress(run = 1, libraryId: string | null = null): SidProgress {
  return {
    run,
    libraryId,
    phase: 'groups',
    cursor: '',
    startedAt: null,
    phaseStartedAt: null,
    groups: { rows: 0, totalRows: 0, values: 0 },
    decide: { done: 0, total: 0 },
    lookup: { asked: 0, answered: 0, total: 0 },
    outcomes: {},
    propose: { total: 0, done: 0, proposed: 0, held: 0, nothing: 0, yours: 0, undone: 0 },
    spot: { drawnAt: null, size: 0 },
    write: {
      rechecked: false,
      recheckCursor: '',
      changed: 0,
      rebuilt: false,
      batches: [],
      waiting: null,
      finishedAt: null,
    },
    times: {},
    longestStepMs: 0,
    finishedAt: null,
  };
}

export interface SidState {
  libraryId: string;
  mode: SidMode;
  progress: SidProgress;
  pausedReason: string | null;
  pausedDetail: string | null;
  updatedAt: number;
}

export interface SharedIdsDeps {
  db: Database.Database;
  /** ttsu.db (the reader's index of Calibre: book_identifiers, book_sources). */
  main: Database.Database | null;
  analysis: Stage4Analysis;
  queue: FetchQueue;
  batches: Stage2Batches;
  libraryId: string;
  /** Stage 4's analysis, one-time passes and AI check are done (its evidence is final). */
  stage4Done: () => boolean;
  /** Why a write must wait now (a batch open, stages 1-3 writing, the safety checks), else null. */
  writeWait: (libraryId: string) => string | null;
  /**
   * The daily run's pass (one pipeline P1): only the ids of the books it is given (with every
   * book holding them), the same decisions, its own rows, no spot check (it writes only under
   * rules whose spot check the user passed).
   */
  scoped?: boolean;
  log?: (m: string) => void;
}

export type SidStep = 'more' | 'wait' | 'idle';

interface GroupRow {
  key: string;
  value: string;
  holders_json: string;
  outcome: string;
  how: string | null;
  why: string | null;
  keep_json: string | null;
  request_id: number | null;
  record_json: string | null;
}

/** A value on several books, as the page shows it. */
export interface SidGroupView {
  key: string;
  value: string;
  outcome: string;
  how: string | null;
  why: string | null;
  record: string[] | null;
  books: {
    uuid: string;
    calibreId: number | null;
    title: string | null;
    series: string | null;
    number: number | null;
    keeps: boolean;
    /** The book's removal: its proposal's state, when there is one. */
    proposal: string | null;
  }[];
  /** 'elsewhere': the library's book the record is. */
  elsewhere: { uuid: string; calibreId: number | null; title: string | null }[];
}

/** The draw's order: a fixed hash of the run, the book and the key. */
export function sidSpotOrderKey(run: number, uuid: string, key: string): string {
  return createHash('sha256').update(`sid-spot:${run}:${uuid}:${key}`).digest('hex');
}

/** Shares of the spot check per slot, proportional to the removals, every slot at least one. */
export function sidSpotShares(
  counts: Record<string, number>,
  size: number,
): Record<string, number> {
  const slots = Object.keys(counts).filter((s) => counts[s] > 0);
  const out: Record<string, number> = Object.fromEntries(Object.keys(counts).map((s) => [s, 0]));
  const have = slots.reduce((a, s) => a + counts[s], 0);
  if (!have) return out;
  const n = Math.min(size, have);
  // Every slot one first (a rare way of deciding is looked at too), the rest by share.
  for (const s of slots) if (out[s] < n) out[s] = 1;
  let left = n - slots.length;
  if (left <= 0) return out;
  const rest = slots.map((s) => ({ s, x: ((counts[s] - 1) * left) / (have - slots.length || 1) }));
  for (const e of rest) {
    const give = Math.min(counts[e.s] - out[e.s], Math.floor(e.x));
    out[e.s] += give;
  }
  left = n - slots.reduce((a, s) => a + out[s], 0);
  const order = [...rest].sort((a, b) => b.x - Math.floor(b.x) - (a.x - Math.floor(a.x)));
  while (left > 0) {
    let gave = false;
    for (const e of order) {
      if (left <= 0) break;
      if (counts[e.s] > out[e.s]) {
        out[e.s]++;
        left--;
        gave = true;
      }
    }
    if (!gave) break;
  }
  return out;
}

/** The identifiers a book keeps once it loses `remove` (a key only while it holds that value). */
export function idsWithout(
  current: Record<string, string>,
  remove: Record<string, string>,
): { ids: Record<string, string>; removed: Record<string, string> } {
  const ids: Record<string, string> = { ...current };
  const removed: Record<string, string> = {};
  for (const [k, v] of Object.entries(remove))
    if (ids[k] === v) {
      delete ids[k];
      removed[k] = v;
    }
  return { ids, removed };
}

export class SharedIdsPass {
  private readonly db: Database.Database;
  private readonly lib: string;
  /** The key of this pass's own rows (state, groups, removals, spot): the library, or the daily pass's. */
  private readonly key: string;
  private readonly scoped: boolean;

  /** The list of two editions: the user's choices and their write (choices.ts). */
  readonly choices: SidChoices;

  constructor(private readonly deps: SharedIdsDeps) {
    this.db = deps.db;
    this.lib = deps.libraryId;
    this.scoped = !!deps.scoped;
    this.key = this.scoped ? deps.libraryId + SID_NEW_KEY : deps.libraryId;
    this.choices = new SidChoices({
      db: deps.db,
      main: deps.main,
      analysis: deps.analysis,
      batches: deps.batches,
      libraryId: deps.libraryId,
      writeWait: deps.writeWait,
      log: deps.log,
    });
  }

  // ------------------------------------------------------------ state

  state(): SidState {
    this.db
      .prepare(`INSERT OR IGNORE INTO shared_ids_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    const r = this.db
      .prepare('SELECT * FROM shared_ids_state WHERE library_id = ?')
      .get(this.key) as {
      mode: SidMode;
      progress_json: string;
      paused_reason: string | null;
      paused_detail: string | null;
      updated_at: number;
    };
    const stored = JSON.parse(r.progress_json) as Partial<SidProgress>;
    return {
      libraryId: this.lib,
      mode: r.mode,
      progress: stored.phase ? { ...emptySidProgress(), ...stored } : emptySidProgress(),
      pausedReason: r.paused_reason,
      pausedDetail: r.paused_detail,
      updatedAt: r.updated_at,
    };
  }

  private save(p: SidProgress): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO shared_ids_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    this.db
      .prepare('UPDATE shared_ids_state SET progress_json = ?, updated_at = ? WHERE library_id = ?')
      .run(JSON.stringify(p), Date.now(), this.key);
  }

  /** This pass's analysis id for a run. */
  aid(run: number): string {
    return this.scoped ? `${NEW_PREFIX}${run}` : sidAnalysisId(run);
  }

  /**
   * The rules' version whose whole-library spot check the user passed (set when the card goes On
   * for a run made under it), or null. The daily run writes only while it is today's version.
   */
  approvedRules(): number | null {
    const r = this.db
      .prepare('SELECT approved_rules AS v FROM shared_ids_state WHERE library_id = ?')
      .get(this.lib) as { v: number | null } | undefined;
    return r?.v ?? null;
  }

  /** Off / Preview / On. On only after the spot check passed. */
  setMode(mode: SidMode): void {
    if (this.scoped) throw new Error('The daily pass follows the card: set the card');
    if (mode === 'on' && !this.spotPassed() && !this.emptyLook())
      throw new Error(
        'On needs the spot check first: every one of its removals marked, none wrong',
      );
    this.db
      .prepare(`INSERT OR IGNORE INTO shared_ids_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    // The spot check passed for a run made under today's rules (or its look listed nothing):
    // they are the approved ones.
    if (mode === 'on' && this.state().progress.rules === SID_RULES_VERSION) this.approve();
    this.db
      .prepare('UPDATE shared_ids_state SET mode = ?, updated_at = ? WHERE library_id = ?')
      .run(mode, Date.now(), this.key);
    this.deps.log?.(`Ids on several books: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  /**
   * A new run from the start (books added or changed since). Refused while a run's removals are
   * being written. What was written stays; the old run's open proposals are removed.
   */
  again(): void {
    if (this.scoped) throw new Error('The daily pass starts with a new-arrivals run');
    const p = this.state().progress;
    if (p.phase === 'write')
      throw new Error('The removals are being written: wait for that to end');
    this.startRun(emptySidProgress(p.run + 1, this.lib));
    this.deps.log?.('Ids on several books: looking again from the start');
  }

  private approve(): void {
    this.db
      .prepare('UPDATE shared_ids_state SET approved_rules = ? WHERE library_id = ?')
      .run(SID_RULES_VERSION, this.key);
  }

  /**
   * The card's whole-library look, made under today's rules, ended having listed no removal:
   * there is nothing to check, so the look stands in for the spot check (as More direct links'
   * does since 2026-12-21: a card whose look lists nothing could never be switched On again
   * after a rules change, so its daily pass only listed).
   */
  emptyLook(): boolean {
    if (this.scoped) return false;
    return isEmptyLook(this.state().progress, SID_RULES_VERSION, this.spotCounts().size);
  }

  private startRun(fresh: SidProgress): void {
    const db = this.db;
    fresh.rules = SID_RULES_VERSION;
    // The whole-library run starts from nothing (the daily pass's open changes too: it decides
    // those values itself); the daily pass removes only its own.
    const mine = this.scoped ? NEW_PREFIX : ANALYSIS_PREFIX;
    db.transaction(() => {
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
           AND analysis_id LIKE '${mine}%' AND state = 'proposed' AND batch_id IS NULL`,
      ).run(this.lib);
      db.prepare('DELETE FROM shared_ids_groups WHERE library_id = ?').run(this.key);
      db.prepare('DELETE FROM shared_ids_removals WHERE library_id = ?').run(this.key);
      db.prepare('DELETE FROM shared_ids_spot WHERE library_id = ?').run(this.key);
      this.save(fresh);
    })();
  }

  /** One step of the pass; 'idle' when there is nothing to do now, 'wait' on the lookups. */
  async step(): Promise<SidStep> {
    // The user's choices on the list of two editions are written whatever the pass's mode (by
    // the card's own pass, not the daily one).
    if (this.deps.main && !this.scoped) {
      const c = await this.choices.step();
      if (c !== 'idle') return c;
    }
    const st = this.state();
    if (st.mode === 'off' || !this.deps.main || !this.deps.stage4Done()) return 'idle';
    const p = st.progress;
    // The daily pass runs only when a new-arrivals run starts it (forRun).
    if (this.scoped && !p.scope) return 'idle';
    if (p.libraryId !== this.lib) {
      this.startRun(emptySidProgress(p.run + (p.libraryId ? 1 : 0), this.lib));
      return 'more';
    }
    if (p.phase === 'done') return 'idle';
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const phase = p.phase;
    // Read before the step is timed: the snapshot (stage 4's own, once per change) and, in slices,
    // stage 3's answers and the title index.
    const recheck = phase === 'write' && st.mode === 'on' && !p.write.rechecked;
    if (phase === 'decide' || phase === 'lookup' || recheck) {
      // The recheck starts from stage 3's answers as they are now, not as cached.
      if (recheck && !p.write.recheckCursor) this.deps.analysis.forgetTextPairs();
      this.deps.analysis.loadSnapshot(this.lib);
      await this.deps.analysis.prepareSharedIds(this.lib);
    }
    const t = performance.now();
    let r: SidStep;
    try {
      r = await this.phaseStep(st, p);
    } finally {
      const ms = performance.now() - t;
      p.times[phase] = (p.times[phase] ?? 0) + ms;
      if (phase !== 'write' && ms > p.longestStepMs) p.longestStepMs = Math.round(ms);
      this.save(p);
    }
    return r;
  }

  private next(p: SidProgress, phase: SidPhase): void {
    this.deps.log?.(`Ids on several books: ${p.phase} done; ${phase} next`);
    p.phase = phase;
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    if (phase === 'done') p.finishedAt = Date.now();
  }

  private async phaseStep(st: SidState, p: SidProgress): Promise<SidStep> {
    switch (p.phase) {
      case 'groups':
        return this.groupsStep(p);
      case 'decide':
        return this.decideStep(p);
      case 'lookup':
        return this.lookupStep(p);
      case 'propose':
        return this.proposeStep(p);
      case 'spot':
        return this.spotStep(st, p);
      case 'write':
        return this.writeStep(st, p);
      default:
        return 'idle';
    }
  }

  // ------------------------------------------------------------ groups

  /**
   * A slice of the reader's index, one key at a time in value order (a range seek on (type,
   * value), then book_sources by book id: the planner's own choice walked every present source
   * of the library for each row, 213 ms a value on the live copy): every value two books or more
   * hold is kept with its books. The last value of a full slice is read again with the next one
   * (its books may go on past the slice).
   */
  /**
   * The daily pass's groups: every id value one of its books holds that another book of the
   * library holds too, with all its holders (the same rows the whole-library read keeps for
   * those values), a few books a step.
   */
  private scopedGroupsStep(p: SidProgress): SidStep {
    const main = this.deps.main!;
    const scope = p.scope ?? [];
    let i = p.cursor ? Number(p.cursor) : 0;
    if (i === 0) p.groups.totalRows = scope.length;
    if (i >= scope.length) {
      p.decide.total = (
        this.db
          .prepare(`SELECT COUNT(*) AS n FROM shared_ids_groups WHERE library_id = ?`)
          .get(this.key) as { n: number }
      ).n;
      this.next(p, 'decide');
      return 'more';
    }
    const ids = main.prepare(
      `SELECT bi.type AS k, bi.value AS v FROM book_sources bs INDEXED BY book_sources_calibre
       JOIN book_identifiers bi ON bi.book_id = bs.book_id
       WHERE bs.library_id = ? AND bs.calibre_uuid = ? AND bs.kind = 'calibre' AND bs.missing_at IS NULL`,
    );
    const holders = main.prepare(
      `SELECT bs.calibre_uuid AS u
       FROM book_identifiers bi INDEXED BY book_identifiers_type_value
       CROSS JOIN book_sources bs INDEXED BY book_sources_book ON bs.book_id = bi.book_id
       WHERE bi.type = ? AND bi.value = ?
         AND bs.kind = 'calibre' AND bs.library_id = ? AND bs.missing_at IS NULL
         AND bs.calibre_uuid IS NOT NULL`,
    );
    const put = this.db.prepare(
      `INSERT OR REPLACE INTO shared_ids_groups (library_id, key, value, holders_json, outcome, updated_at)
       VALUES (?, ?, ?, ?, 'open', ?)`,
    );
    const t0 = performance.now();
    const now = Date.now();
    this.db.transaction(() => {
      for (; i < scope.length; i++) {
        if (i > Number(p.cursor || 0) && performance.now() - t0 > SLICE_MS) break;
        for (const id of ids.all(this.lib, scope[i]) as { k: string; v: string }[]) {
          const us = new Set(
            (holders.all(id.k, id.v, this.lib) as { u: string }[]).map((r) => r.u),
          );
          if (us.size > 1) put.run(this.key, id.k, id.v, JSON.stringify([...us].sort()), now);
        }
        p.groups.rows++;
      }
    })();
    p.groups.values = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM shared_ids_groups WHERE library_id = ?`)
        .get(this.key) as { n: number }
    ).n;
    p.cursor = String(i);
    return 'more';
  }

  private groupsStep(p: SidProgress): SidStep {
    if (this.scoped) return this.scopedGroupsStep(p);
    const main = this.deps.main!;
    if (p.cursor === '' && p.groups.rows === 0)
      p.groups.totalRows = (
        main
          .prepare(
            'SELECT COUNT(*) AS n FROM book_identifiers INDEXED BY book_identifiers_type_value',
          )
          .get() as { n: number }
      ).n;
    const nextKey = (after: string) =>
      (
        main
          .prepare(
            `SELECT type FROM book_identifiers INDEXED BY book_identifiers_type_value
             WHERE type > ? ORDER BY type LIMIT 1`,
          )
          .get(after) as { type: string } | undefined
      )?.type ?? null;
    let [ck, cv] = p.cursor ? (JSON.parse(p.cursor) as [string, string]) : ['', ''];
    if (!p.cursor) {
      const k = nextKey('');
      if (k === null) ck = '';
      else [ck, cv] = [k, ''];
    }
    // Read row by row: past the slice's time, the read stops where the next value begins (a value
    // is read whole), so a cold disk never holds a step (804 ms for 1,000 rows on the NAS right
    // after a 5.5 GB copy, 2026-11-29).
    const rows: { k: string; v: string; u: string }[] = [];
    let stopped = false;
    if (ck) {
      const t0 = performance.now();
      for (const r of main
        .prepare(
          `SELECT bi.type AS k, bi.value AS v, bs.calibre_uuid AS u
           FROM book_identifiers bi INDEXED BY book_identifiers_type_value
           CROSS JOIN book_sources bs INDEXED BY book_sources_book ON bs.book_id = bi.book_id
           WHERE bi.type = ? AND bi.value > ?
             AND bs.kind = 'calibre' AND bs.library_id = ? AND bs.missing_at IS NULL
             AND bs.calibre_uuid IS NOT NULL
           ORDER BY bi.value LIMIT ${GROUP_ROWS}`,
        )
        .iterate(ck, cv, this.lib) as IterableIterator<{ k: string; v: string; u: string }>) {
        if (rows.length && r.v !== rows[rows.length - 1].v && performance.now() - t0 > SLICE_MS) {
          stopped = true;
          break;
        }
        rows.push(r);
      }
    }
    if (!rows.length) {
      // This key is read: on to the next one, or to the decisions when it was the last.
      const k = ck ? nextKey(ck) : null;
      if (k !== null) {
        p.cursor = JSON.stringify([k, '']);
        return 'more';
      }
      p.decide.total = (
        this.db
          .prepare(`SELECT COUNT(*) AS n FROM shared_ids_groups WHERE library_id = ?`)
          .get(this.key) as { n: number }
      ).n;
      this.next(p, 'decide');
      return 'more';
    }
    // Stopped at a value's start: every value read is whole. Stopped by the limit: the last value
    // may go on, so it is read again from its start next time.
    const full = !stopped && rows.length === GROUP_ROWS;
    const last = rows[rows.length - 1];
    // A full slice of one value only: taken whole (no value has 2,000 books; never loops).
    const cut =
      full && !(rows[0].k === last.k && rows[0].v === last.v)
        ? rows.filter((r) => !(r.k === last.k && r.v === last.v))
        : rows;
    const put = this.db.prepare(
      `INSERT OR REPLACE INTO shared_ids_groups (library_id, key, value, holders_json, outcome, updated_at)
       VALUES (?, ?, ?, ?, 'open', ?)`,
    );
    const now = Date.now();
    this.db.transaction(() => {
      let i = 0;
      while (i < cut.length) {
        let j = i;
        const us = new Set<string>();
        while (j < cut.length && cut[j].k === cut[i].k && cut[j].v === cut[i].v) us.add(cut[j++].u);
        if (us.size > 1) {
          put.run(this.key, cut[i].k, cut[i].v, JSON.stringify([...us].sort()), now);
          p.groups.values++;
        }
        i = j;
      }
    })();
    p.groups.rows += cut.length;
    const end = cut[cut.length - 1];
    p.cursor = JSON.stringify([end.k, end.v]);
    return 'more';
  }

  // ------------------------------------------------------------ decide

  private books(holders: string[]): SidBook[] {
    return holders
      .map((u) => this.deps.analysis.sidBook(this.lib, u))
      .filter((b): b is SidBook => !!b);
  }

  /** Records a decision: the group's outcome and the removals it makes. */
  private record(key: string, value: string, d: SidDecision, holders: string[]): void {
    const db = this.db;
    const now = Date.now();
    const a = this.deps.analysis;
    db.transaction(() => {
      if (d.kind === 'settled') {
        db.prepare(
          `UPDATE shared_ids_groups SET outcome = 'settled', how = ?, why = NULL, keep_json = ?, updated_at = ?
           WHERE library_id = ? AND key = ? AND value = ?`,
        ).run(
          d.how,
          JSON.stringify({ keep: d.keep, lose: d.lose, elsewhere: d.elsewhere ?? [] }),
          now,
          this.key,
          key,
          value,
        );
        const put = db.prepare(
          `INSERT OR REPLACE INTO shared_ids_removals (library_id, calibre_uuid, key, value, calibre_id, how, proposed, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
        );
        for (const u of d.lose) {
          const b = a.snapshotBook(this.lib, u);
          if (b) put.run(this.key, u, key, value, b.calibreId, d.how, now);
        }
      } else if (d.kind === 'same' || d.kind === 'review') {
        db.prepare(
          `UPDATE shared_ids_groups SET outcome = ?, how = NULL, why = ?, updated_at = ?
           WHERE library_id = ? AND key = ? AND value = ?`,
        ).run(d.kind, d.kind === 'review' ? d.why : null, now, this.key, key, value);
      }
    })();
    void holders;
  }

  private decideStep(p: SidProgress): SidStep {
    const rows = this.db
      .prepare(
        `SELECT key, value, holders_json FROM shared_ids_groups INDEXED BY shared_ids_groups_outcome
         WHERE library_id = ? AND outcome = 'open' LIMIT 100`,
      )
      .all(this.key) as { key: string; value: string; holders_json: string }[];
    if (!rows.length) {
      p.lookup.total = this.countOutcome('lookup');
      this.tally(p);
      this.next(p, 'lookup');
      return 'more';
    }
    const a = this.deps.analysis;
    a.loadSnapshot(this.lib);
    const pair = a.textPair(this.lib);
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      const holders = JSON.parse(r.holders_json) as string[];
      const d = decideGroup(r.key, r.value, this.books(holders), pair);
      p.decide.done++;
      if (d.kind !== 'lookup') {
        this.record(r.key, r.value, d, holders);
        continue;
      }
      const spec = lookupRequest(r.key, r.value, SID_LOOKUP_PRIORITY);
      if (!spec) {
        this.record(
          r.key,
          r.value,
          { kind: 'review', why: 'Its record cannot be looked up' },
          holders,
        );
        continue;
      }
      const q = this.deps.queue.enqueue(spec, null);
      this.db
        .prepare(
          `UPDATE shared_ids_groups SET outcome = 'lookup', request_id = ?, updated_at = ?
           WHERE library_id = ? AND key = ? AND value = ?`,
        )
        .run(q.id, Date.now(), this.key, r.key, r.value);
      p.lookup.asked++;
    }
    return 'more';
  }

  private countOutcome(outcome: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM shared_ids_groups INDEXED BY shared_ids_groups_outcome
           WHERE library_id = ? AND outcome = ?`,
        )
        .get(this.key, outcome) as { n: number }
    ).n;
  }

  /** The values by outcome (and how), for the card. */
  private tally(p: SidProgress): void {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT outcome, how, COUNT(*) AS n FROM shared_ids_groups INDEXED BY shared_ids_groups_outcome
         WHERE library_id = ? GROUP BY outcome, how`,
      )
      .all(this.key) as { outcome: string; how: string | null; n: number }[])
      out[r.how ? `${r.outcome}:${r.how}` : r.outcome] = r.n;
    p.outcomes = out;
  }

  // ------------------------------------------------------------ lookup

  private lookupStep(p: SidProgress): SidStep {
    const rows = this.db
      .prepare(
        `SELECT g.key, g.value, g.holders_json, g.request_id, g.tries, r.state, r.site
         FROM shared_ids_groups g INDEXED BY shared_ids_groups_outcome
         JOIN fetch_requests r ON r.id = g.request_id
         WHERE g.library_id = ? AND g.outcome = 'lookup' AND r.state IN ('done', 'gone', 'failed')
         LIMIT 50`,
      )
      .all(this.key) as {
      key: string;
      value: string;
      holders_json: string;
      request_id: number;
      tries: number;
      state: string;
      site: string;
    }[];
    if (!rows.length) {
      const open = this.countOutcome('lookup');
      if (open > 0) {
        // A request lost from the queue (deleted, never answered) is asked again.
        const lost = this.db
          .prepare(
            `SELECT g.key, g.value FROM shared_ids_groups g INDEXED BY shared_ids_groups_outcome
             WHERE g.library_id = ? AND g.outcome = 'lookup'
               AND (g.request_id IS NULL OR NOT EXISTS (SELECT 1 FROM fetch_requests r WHERE r.id = g.request_id))
             LIMIT 50`,
          )
          .all(this.key) as { key: string; value: string }[];
        for (const l of lost) {
          const spec = lookupRequest(l.key, l.value, SID_LOOKUP_PRIORITY);
          if (!spec) continue;
          const q = this.deps.queue.enqueue(spec, null);
          this.db
            .prepare(
              `UPDATE shared_ids_groups SET request_id = ?, updated_at = ? WHERE library_id = ? AND key = ? AND value = ?`,
            )
            .run(q.id, Date.now(), this.key, l.key, l.value);
        }
        return lost.length ? 'more' : 'wait';
      }
      this.tally(p);
      p.propose.total = (
        this.db
          .prepare(
            `SELECT COUNT(DISTINCT calibre_uuid) AS n FROM shared_ids_removals WHERE library_id = ?`,
          )
          .get(this.key) as { n: number }
      ).n;
      this.next(p, 'propose');
      return 'more';
    }
    const a = this.deps.analysis;
    a.loadSnapshot(this.lib);
    const pair = a.textPair(this.lib);
    const elsewhere = a.sidElsewhere(this.lib);
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      const holders = JSON.parse(r.holders_json) as string[];
      if (r.state === 'failed' && r.tries + 1 < LOOKUP_TRIES) {
        const wait = Math.min(LOOKUP_RETRY_MAX_MS, LOOKUP_RETRY_MS * 2 ** r.tries);
        this.deps.queue.requeue(r.request_id, SID_LOOKUP_PRIORITY, Date.now(), Date.now() + wait);
        this.db
          .prepare(
            `UPDATE shared_ids_groups SET tries = tries + 1, updated_at = ? WHERE library_id = ? AND key = ? AND value = ?`,
          )
          .run(Date.now(), this.key, r.key, r.value);
        continue;
      }
      let record: string[] | null = null;
      let failed: string | null = null;
      if (r.state === 'gone') record = [];
      else if (r.state === 'failed') failed = 'Its record could not be read';
      else {
        const body = this.deps.queue.readAnswer(r.request_id);
        record = body ? recordTitles(r.site, body) : null;
        if (record === null) failed = 'Its record could not be read';
      }
      this.db
        .prepare(
          `UPDATE shared_ids_groups SET record_json = ? WHERE library_id = ? AND key = ? AND value = ?`,
        )
        .run(record === null ? null : JSON.stringify(record), this.key, r.key, r.value);
      p.lookup.answered++;
      const d: SidDecision = failed
        ? { kind: 'review', why: failed }
        : decideGroup(
            r.key,
            r.value,
            this.books(holders),
            pair,
            record,
            elsewhere,
            r.site !== 'googlebooks',
          );
      // Decided once more without a record (a book changed since): looked up again never loops.
      this.record(
        r.key,
        r.value,
        d.kind === 'lookup' ? { kind: 'review', why: 'Its record was not found' } : d,
        holders,
      );
    }
    return 'more';
  }

  // ------------------------------------------------------------ proposals

  private isYours(uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .get(this.lib, uuid);
  }

  /**
   * The book's identifiers change under the pass's analysis id, from the reader's current
   * snapshot (only the keys it loses, while it still holds those values). Its earlier open row
   * is replaced. Held while another identifiers change of the book is open; never made for a
   * book whose identifiers are the user's, nor after the user undid one of this pass's.
   */
  proposeOne(
    run: number,
    uuid: string,
  ): 'proposed' | 'held' | 'nothing' | 'yours' | 'undone' | 'gone' | 'written' {
    const db = this.db;
    const lib = this.lib;
    const rem = db
      .prepare(
        `SELECT key, value, how FROM shared_ids_removals WHERE library_id = ? AND calibre_uuid = ?`,
      )
      .all(this.key, uuid) as { key: string; value: string; how: SidHow }[];
    const book = this.deps.analysis.snapshotBook(lib, uuid);
    if (!rem.length || !book) return 'gone';
    const aid = this.aid(run);
    const rows = db
      .prepare(
        `SELECT id, state, analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .all(lib, uuid) as { id: number; state: string; analysis_id: string | null }[];
    const ours = (r: { analysis_id: string | null }) =>
      (r.analysis_id ?? '').startsWith(ANALYSIS_PREFIX);
    const mine = rows.filter((r) => r.analysis_id === aid);
    if (mine.some((m) => m.state === 'applied' || m.state === 'queued')) return 'written';
    const setOutcome = db.prepare(
      'UPDATE shared_ids_removals SET proposed = ?, outcome = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?',
    );
    // Undone by the user in any run of this pass: never proposed again.
    if (rows.some((r) => ours(r) && r.state === 'undone')) {
      setOutcome.run(0, 'undone', Date.now(), this.key, uuid);
      return 'undone';
    }
    const other = rows.some(
      (r) => r.analysis_id !== aid && (r.state === 'proposed' || r.state === 'queued'),
    );
    const yours = this.isYours(uuid);
    const { ids, removed } = idsWithout(
      book.identifiers,
      Object.fromEntries(rem.map((r) => [r.key, r.value])),
    );
    const now = Date.now();
    let out: 'proposed' | 'held' | 'nothing' | 'yours' = 'proposed';
    db.transaction(() => {
      for (const m of mine)
        if (m.state === 'proposed')
          db.prepare(
            'DELETE FROM proposed_changes WHERE id = ? AND state = ? AND batch_id IS NULL',
          ).run(m.id, 'proposed');
      if (yours) out = 'yours';
      else if (!Object.keys(removed).length) out = 'nothing';
      else if (other) out = 'held';
      if (out !== 'proposed') {
        setOutcome.run(0, out, now, this.key, uuid);
        return;
      }
      const how: Record<string, SidHow> = {};
      for (const r of rem) if (removed[r.key] === r.value) how[r.key] = r.how;
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'shared-ids', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        lib,
        book.calibreId,
        uuid,
        JSON.stringify(book.identifiers),
        JSON.stringify(ids),
        JSON.stringify({ removed, how }),
        aid,
        now,
        now,
      );
      setOutcome.run(1, 'proposed', now, this.key, uuid);
    })();
    return out;
  }

  private proposeChunk(p: SidProgress): boolean {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT calibre_uuid FROM shared_ids_removals
         WHERE library_id = ? AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(this.key, p.cursor) as { calibre_uuid: string }[];
    if (p.cursor === '')
      p.propose = {
        ...p.propose,
        done: 0,
        proposed: 0,
        held: 0,
        nothing: 0,
        yours: 0,
        undone: 0,
      };
    if (!rows.length) return false;
    this.deps.analysis.loadSnapshot(this.lib);
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      p.cursor = r.calibre_uuid;
      p.propose.done++;
      const o = this.proposeOne(p.run, r.calibre_uuid);
      if (o === 'proposed' || o === 'held' || o === 'nothing' || o === 'yours' || o === 'undone')
        p.propose[o]++;
    }
    return true;
  }

  private proposeStep(p: SidProgress): SidStep {
    if (this.proposeChunk(p)) return 'more';
    // The daily pass has no spot check of its own: On (the card On under approved rules) writes,
    // Preview leaves its changes listed.
    if (this.scoped)
      this.next(p, p.propose.proposed > 0 && this.state().mode === 'on' ? 'write' : 'done');
    else {
      this.next(p, p.propose.proposed > 0 ? 'spot' : 'done');
      // An On card whose look under today's rules listed nothing: the rules are the approved ones.
      if (this.state().mode === 'on' && isEmptyLook(p, SID_RULES_VERSION, this.spotCounts().size)) {
        this.approve();
        this.deps.log?.('Ids on several books: the look listed nothing; its rules are approved');
      }
    }
    return 'more';
  }

  // ------------------------------------------------------------ the spot check

  private spotStep(st: SidState, p: SidProgress): SidStep {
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

  /** Draws the spot check's removals from those proposed, across the keys and the ways decided. */
  drawSpot(p: SidProgress): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT calibre_uuid, key, how FROM shared_ids_removals
         WHERE library_id = ? AND proposed = 1`,
      )
      .all(this.key) as { calibre_uuid: string; key: string; how: string }[];
    const slot = (r: { key: string; how: string }) =>
      `${LOOKUP_SITE[r.key as keyof typeof LOOKUP_SITE] ? r.key : 'store'}:${r.how}`;
    const by: Record<string, { calibre_uuid: string; key: string }[]> = {};
    for (const r of rows) (by[slot(r)] ??= []).push(r);
    const shares = sidSpotShares(
      Object.fromEntries(Object.entries(by).map(([s, v]) => [s, v.length])),
      SID_SPOT_SIZE,
    );
    const put = db.prepare(
      `INSERT OR REPLACE INTO shared_ids_spot (library_id, calibre_uuid, key, position, verdict, decided_at)
       VALUES (?, ?, ?, ?, NULL, NULL)`,
    );
    let pos = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM shared_ids_spot WHERE library_id = ?').run(this.key);
      for (const s of Object.keys(by).sort()) {
        const pick = by[s]
          .map((x) => ({ x, k: sidSpotOrderKey(p.run, x.calibre_uuid, x.key) }))
          .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
          .slice(0, shares[s] ?? 0);
        for (const { x } of pick) put.run(this.key, x.calibre_uuid, x.key, pos++);
      }
    })();
    p.spot.drawnAt = Date.now();
    p.spot.size = pos;
    this.deps.log?.(`Ids on several books: the spot check is ready (${pos} removals)`);
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare(
        'SELECT verdict, COUNT(*) AS n FROM shared_ids_spot WHERE library_id = ? GROUP BY verdict',
      )
      .all(this.key) as { verdict: string | null; n: number }[];
    const n = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const size = rows.reduce((a, r) => a + r.n, 0);
    return { size, right: n('right'), wrong: n('wrong'), open: n(null) };
  }

  /** Every removal of the spot check marked and none wrong. */
  spotPassed(): boolean {
    const c = this.spotCounts();
    return c.size > 0 && c.open === 0 && c.wrong <= SID_SPOT_MAX_WRONG;
  }

  setVerdict(uuid: string, key: string, verdict: 'right' | 'wrong' | null): void {
    const st = this.state();
    if (st.progress.phase === 'write' || st.progress.phase === 'done')
      throw new Error('The spot check is closed: its removals are being written or were written');
    const r = this.db
      .prepare(
        'UPDATE shared_ids_spot SET verdict = ?, decided_at = ? WHERE library_id = ? AND calibre_uuid = ? AND key = ?',
      )
      .run(verdict, verdict ? Date.now() : null, this.key, uuid, key);
    if (r.changes === 0) throw new Error('Not one of the spot check’s removals');
    if (st.mode === 'on' && !this.spotPassed()) this.setMode('analyse');
  }

  // ------------------------------------------------------------ writing (On)

  /**
   * One slice of the recheck before writing: each settled value decided again from today's data
   * and its stored record. A decision that changed is not written: the value is listed (review)
   * and its removals withdrawn, with the open proposals of books left with none.
   */
  private recheckChunk(p: SidProgress): boolean {
    const db = this.db;
    const [ck, cv] = p.write.recheckCursor
      ? (JSON.parse(p.write.recheckCursor) as [string, string])
      : ['', ''];
    const rows = db
      .prepare(
        `SELECT g.key, g.value, g.holders_json, g.record_json, g.how, g.keep_json, r.site
         FROM shared_ids_groups g LEFT JOIN fetch_requests r ON r.id = g.request_id
         WHERE g.library_id = ? AND g.outcome = 'settled' AND (g.key > ? OR (g.key = ? AND g.value > ?))
         ORDER BY g.key, g.value LIMIT 200`,
      )
      .all(this.key, ck, ck, cv) as {
      key: string;
      value: string;
      holders_json: string;
      record_json: string | null;
      how: SidHow;
      keep_json: string;
      site: string | null;
    }[];
    if (!rows.length) return false;
    const a = this.deps.analysis;
    const pair = a.textPair(this.lib);
    const elsewhere = a.sidElsewhere(this.lib);
    const aid = this.aid(p.run);
    const sameSet = (x: string[], y: string[]) =>
      x.length === y.length && [...x].sort().join(',') === [...y].sort().join(',');
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      p.write.recheckCursor = JSON.stringify([r.key, r.value]);
      const holders = JSON.parse(r.holders_json) as string[];
      const record = r.record_json ? (JSON.parse(r.record_json) as string[]) : null;
      const d = decideGroup(
        r.key,
        r.value,
        this.books(holders),
        pair,
        record,
        record ? elsewhere : null,
        r.site !== 'googlebooks',
      );
      const was = JSON.parse(r.keep_json) as { keep: string[]; lose: string[] };
      if (
        d.kind === 'settled' &&
        d.how === r.how &&
        sameSet(d.keep, was.keep) &&
        sameSet(d.lose, was.lose)
      )
        continue;
      p.write.changed = (p.write.changed ?? 0) + 1;
      const now = Date.now();
      db.transaction(() => {
        db.prepare(
          `UPDATE shared_ids_groups SET outcome = 'review', how = NULL, keep_json = NULL,
             why = 'Its decision changed after the spot check: look again from the start', updated_at = ?
           WHERE library_id = ? AND key = ? AND value = ?`,
        ).run(now, this.key, r.key, r.value);
        db.prepare(
          'DELETE FROM shared_ids_removals WHERE library_id = ? AND key = ? AND value = ?',
        ).run(this.key, r.key, r.value);
        for (const u of was.lose) {
          const left = db
            .prepare('SELECT 1 FROM shared_ids_removals WHERE library_id = ? AND calibre_uuid = ?')
            .get(this.key, u);
          // The book's other removals stand: its change made again without this one.
          if (left) {
            this.proposeOne(p.run, u);
            continue;
          }
          db.prepare(
            `DELETE FROM proposed_changes WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'
               AND analysis_id = ? AND state = 'proposed' AND batch_id IS NULL`,
          ).run(this.lib, u, aid);
        }
      })();
      this.deps.log?.(
        `Ids on several books: ${r.key} ${r.value} decided otherwise now; listed, not written`,
      );
    }
    return true;
  }

  private async writeStep(st: SidState, p: SidProgress): Promise<SidStep> {
    if (st.mode !== 'on') return 'idle';
    if (!p.write.rechecked) {
      if (this.recheckChunk(p)) return 'more';
      p.write.rechecked = true;
      this.tally(p);
      if (p.write.changed)
        this.deps.log?.(`Ids on several books: ${p.write.changed} values decided otherwise now`);
      return 'more';
    }
    if (!p.write.rebuilt) {
      if (this.proposeChunk(p)) return 'more';
      p.write.rebuilt = true;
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
      this.deps.log?.(`Ids on several books: batch ${r.batch.id} planned`);
      return 'wait';
    }
    if (r.reason && !/nothing/i.test(r.reason)) {
      p.write.waiting = r.reason;
      return 'wait';
    }
    p.write.waiting = null;
    p.write.finishedAt = Date.now();
    this.next(p, 'done');
    return 'more';
  }

  // ------------------------------------------------------------ the daily run's pass

  /**
   * The daily pass for a new-arrivals run: the ids of the run's books (and of those it listed
   * before and never wrote) decided as the whole-library run decides them, then written
   * (`write`: the card is On and today's rules are the approved ones) or left listed. Returns
   * why the run must wait, or null when this run's part is done.
   */
  async forRun(run: number, uuids: string[], write: boolean): Promise<string | null> {
    if (!this.scoped) throw new Error('forRun is the daily pass’s');
    if (!this.deps.main) return null;
    const st = this.state();
    if (!this.deps.stage4Done()) {
      // Its evidence is stage 4's: never decided from a library stage 4 is still working on (a
      // rules deploy deciding again, a stage set Off). The run is not held for it: its books are
      // kept and looked at with the next run's.
      const p = st.progress;
      p.pending = [...new Set([...(p.pending ?? []), ...uuids])].sort();
      this.save(p);
      this.deps.log?.(
        `Ids on several books: run ${run}'s ${uuids.length} books wait for stage 4's own analysis; looked at with the next run`,
      );
      return null;
    }
    if (st.progress.run !== run || !st.progress.scope) {
      if (st.progress.phase === 'write' && st.progress.scope)
        return 'An earlier run’s id removals are being written';
      const listed = (
        this.db
          .prepare(
            `SELECT DISTINCT calibre_uuid AS u FROM proposed_changes
             WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
               AND analysis_id LIKE '${NEW_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
          )
          .all(this.lib) as { u: string }[]
      ).map((r) => r.u);
      const fresh = emptySidProgress(run, this.lib);
      // Values whose record could not be read last time are looked up again (never left
      // undecided for good because a site was down that day).
      const unread = (
        this.db
          .prepare(
            `SELECT holders_json FROM shared_ids_groups
             WHERE library_id = ? AND outcome = 'review' AND why = 'Its record could not be read'`,
          )
          .all(this.key) as { holders_json: string }[]
      ).flatMap((r) => JSON.parse(r.holders_json) as string[]);
      const mine = new Set(st.progress.scope ?? []);
      fresh.scope = [
        ...new Set([
          ...uuids,
          ...listed,
          ...(st.progress.pending ?? []),
          ...unread.filter((u) => mine.has(u)),
        ]),
      ].sort();
      this.startRun(fresh);
    }
    const mode: SidMode = write ? 'on' : 'analyse';
    if (this.state().mode !== mode)
      this.db
        .prepare('UPDATE shared_ids_state SET mode = ?, updated_at = ? WHERE library_id = ?')
        .run(mode, Date.now(), this.key);
    const t0 = performance.now();
    for (;;) {
      const r = await this.step();
      const p = this.state().progress;
      if (p.phase === 'done') return null;
      if (r === 'wait')
        return p.phase === 'write'
          ? (p.write.waiting ?? 'Writing the id removals')
          : 'Waiting for the ids’ own records (NDL, Google Books, Amazon)';
      if (r === 'idle') return null;
      // A slice of the run's turn: the run's loop comes back for the rest.
      if (performance.now() - t0 > 200) return ID_PASS_MORE;
    }
  }

  /** The daily pass as the card shows it: its last run and what it listed or wrote. */
  daily(): {
    run: number | null;
    phase: SidPhase;
    books: number;
    listed: number;
    written: number;
    review: number;
    waiting: string | null;
  } {
    const p = this.state().progress;
    const counts = proposalCountsByPrefix(this.db, {
      library: this.lib,
      stage: 4,
      prefix: NEW_PREFIX,
      field: 'identifiers',
      states: ['proposed', 'queued', 'applied'],
    });
    return {
      run: p.scope ? p.run : null,
      phase: p.phase,
      books: p.scope?.length ?? 0,
      listed: (counts.proposed ?? 0) + (counts.queued ?? 0),
      written: counts.applied ?? 0,
      review: p.scope ? this.countOutcome('review') : 0,
      waiting: p.phase === 'write' ? p.write.waiting : null,
    };
  }

  // ------------------------------------------------------------ the page

  private view(g: GroupRow, run: number): SidGroupView {
    const a = this.deps.analysis;
    const holders = JSON.parse(g.holders_json) as string[];
    const kept = g.keep_json
      ? (JSON.parse(g.keep_json) as { keep: string[]; lose: string[]; elsewhere: string[] })
      : null;
    const prop = this.db.prepare(
      `SELECT state FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers' AND analysis_id = ?
       ORDER BY id DESC LIMIT 1`,
    );
    const bookOf = (u: string) => {
      const b = a.snapshotBook(this.lib, u);
      const ex = b ? a.calibreExtras(this.lib, b.calibreId) : null;
      return { b, ex };
    };
    return {
      key: g.key,
      value: g.value,
      outcome: g.outcome,
      how: g.how,
      why: g.why,
      record: g.record_json ? (JSON.parse(g.record_json) as string[]) : null,
      books: holders.map((u) => {
        const { b, ex } = bookOf(u);
        const loses = kept?.lose.includes(u) ?? false;
        return {
          uuid: u,
          calibreId: b?.calibreId ?? null,
          title: b?.title ?? null,
          series: ex?.series ?? null,
          number: ex?.series ? (ex.seriesIndex ?? null) : null,
          keeps: !loses,
          proposal: loses
            ? ((prop.get(this.lib, u, this.aid(run)) as { state: string } | undefined)?.state ??
              null)
            : null,
        };
      }),
      elsewhere: (kept?.elsewhere ?? []).map((u) => {
        const { b } = bookOf(u);
        return { uuid: u, calibreId: b?.calibreId ?? null, title: b?.title ?? null };
      }),
    };
  }

  /** The values on several books, a page at a time, by outcome (and optionally key and how). */
  listGroups(
    filter: { outcome: string; key?: string | null; how?: string | null },
    offset: number,
    limit: number,
  ): { total: number; items: SidGroupView[] } {
    const where = ['library_id = ?', 'outcome = ?'];
    const args: unknown[] = [this.key, filter.outcome];
    if (filter.key) {
      where.push('key = ?');
      args.push(filter.key);
    }
    if (filter.how) {
      where.push('how = ?');
      args.push(filter.how);
    }
    const w = `${where.join(' AND ')}${whenSearching(
      ` AND EXISTS (SELECT 1 FROM json_each(holders_json) h WHERE ${inFound('h.value')})`,
    )}`;
    const total = (
      listDb(this.db)
        .prepare(
          `SELECT COUNT(*) AS n FROM shared_ids_groups INDEXED BY shared_ids_groups_outcome WHERE ${w}`,
        )
        .get(...args) as { n: number }
    ).n;
    const rows = listDb(this.db)
      .prepare(
        `SELECT * FROM shared_ids_groups INDEXED BY shared_ids_groups_outcome WHERE ${w}
         ORDER BY key, how, value LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as GroupRow[];
    this.deps.analysis.loadSnapshot(this.lib);
    const run = this.state().progress.run;
    return { total, items: rows.map((r) => this.view(r, run)) };
  }

  /** The spot check's removals in their order: the value's group and the verdict. */
  listSpot(): {
    uuid: string;
    key: string;
    verdict: 'right' | 'wrong' | null;
    group: SidGroupView | null;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT s.calibre_uuid, s.key, s.verdict, g.* FROM shared_ids_spot s
         JOIN shared_ids_removals r ON r.library_id = s.library_id AND r.calibre_uuid = s.calibre_uuid AND r.key = s.key
         LEFT JOIN shared_ids_groups g ON g.library_id = r.library_id AND g.key = r.key AND g.value = r.value
         WHERE s.library_id = ? ORDER BY s.position`,
      )
      .all(this.key) as (GroupRow & { calibre_uuid: string; verdict: 'right' | 'wrong' | null })[];
    this.deps.analysis.loadSnapshot(this.lib);
    const run = this.state().progress.run;
    return rows.map((r) => ({
      uuid: r.calibre_uuid,
      key: r.key,
      verdict: r.verdict,
      group: r.holders_json ? this.view(r, run) : null,
    }));
  }

  /** The pass's proposals by state (written, still to write, set aside). */
  proposalCounts(run: number): Record<string, number> {
    // From the counts cleanup.db 49's triggers keep (2026-11-30: counted on every card poll).
    return proposalCountsByState(this.db, {
      library: this.lib,
      stage: 4,
      analysis: this.aid(run),
      fields: ['identifiers'],
      states: ['proposed', 'queued', 'applied', 'skipped', 'undone'],
    });
  }

  /** The removals by key and how decided, and by what became of their proposal. */
  removalCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT key, how, outcome, COUNT(*) AS n FROM shared_ids_removals INDEXED BY shared_ids_removals_counts
         WHERE library_id = ? GROUP BY key, how, outcome`,
      )
      .all(this.key) as { key: string; how: string; outcome: string | null; n: number }[])
      out[`${r.key}:${r.how}:${r.outcome ?? 'open'}`] = r.n;
    return out;
  }

  /** The card: mode, phase, its bar with the time left, the counts and the spot check. */
  status(now = Date.now()): unknown {
    const st = this.state();
    const p = st.progress;
    const proposals = this.proposalCounts(p.run);
    if (p.phase !== 'groups' && p.phase !== 'decide') this.tally(p);
    return {
      mode: st.mode,
      pausedReason: st.pausedReason,
      pausedDetail: st.pausedDetail,
      stage4Done: this.deps.stage4Done(),
      progress: p,
      bar: sidBar(p, now, {
        written: (proposals.applied ?? 0) + (proposals.skipped ?? 0),
        toWrite: (proposals.proposed ?? 0) + (proposals.queued ?? 0),
        lookupsOpen: p.phase === 'lookup' ? this.countOutcome('lookup') : 0,
      }),
      removals: this.removalCounts(),
      proposals,
      spot: this.spotCounts(),
      spotPassed: this.spotPassed(),
      emptyLook: this.emptyLook(),
      spotSize: SID_SPOT_SIZE,
      rules: { version: SID_RULES_VERSION, approved: this.approvedRules() },
      choices: { progress: this.choices.progress(), count: this.choices.count() },
    };
  }
}

// ---------------------------------------------------------------- the card's bar

export interface SidBar {
  phase: SidPhase;
  done: number;
  total: number | null;
  /** The time left; null until there is something to measure from. */
  leftMs: number | null;
}

const MIN_MEASURED = 50;

/**
 * The phase's bar and time left: what is open, at the pace this phase has had since it started
 * (WP20 lessons 4: from what is open).
 */
export function sidBar(
  p: SidProgress,
  now: number,
  w: { written: number; toWrite: number; lookupsOpen: number },
): SidBar {
  const rate = (done: number, total: number): number | null => {
    const ms = now - (p.phaseStartedAt ?? now);
    if (total <= done) return 0;
    if (done < MIN_MEASURED || ms <= 0) return null;
    return Math.round(((total - done) * ms) / done);
  };
  switch (p.phase) {
    case 'groups':
      return {
        phase: p.phase,
        done: p.groups.rows,
        total: p.groups.totalRows || null,
        leftMs: p.groups.totalRows ? rate(p.groups.rows, p.groups.totalRows) : null,
      };
    case 'decide':
      return {
        phase: p.phase,
        done: p.decide.done,
        total: p.decide.total || null,
        leftMs: p.decide.total ? rate(p.decide.done, p.decide.total) : null,
      };
    case 'lookup': {
      const total = p.lookup.total;
      const done = Math.max(0, total - w.lookupsOpen);
      return {
        phase: p.phase,
        done,
        total: total || null,
        leftMs: total ? rate(done, total) : null,
      };
    }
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
