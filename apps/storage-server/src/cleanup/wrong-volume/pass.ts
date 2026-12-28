/**
 * Ids of another volume (plan approved by the user 2026-11-30, "Approve the plan"; measurement
 * `.tmp-e2e/sdc/wi-report.md`, rules in rules.ts): a book whose ISBN's own record (openBD, the
 * publisher's registration) is another volume of its series loses that ISBN, and the ids that
 * followed it to the same wrong volume (stage 4 looks Natively up by ISBN). Removals only; the
 * book's own ISBN comes back through Store links in a series (its 読書メーター listing's store list),
 * whose guard never adds an ISBN whose record is another volume. One pass per Calibre library with
 * its own Off / Preview / On (wrong_volume_state, cleanup.db 52).
 *
 * Phases, each resumable (cursors and rows in cleanup.db), in slices of about 25 ms:
 *   select   every book of the reader's Calibre snapshot whose ids can be judged: an ISBN with a
 *            series and a number its own title prints (a title that is the series name is 1), or
 *            a format tag and an ISBN, Amazon or Natively id (the kind of edition). Books whose
 *            identifiers are the user's are never looked at.
 *   ask      openBD, one POST per 1,000 ISBNs not read before with their credits (openbd_records),
 *            behind everything else; a refused request is put back in line, never decided from
 *            nothing. Also the Amazon product pages decide asked for (their credits).
 *   decide   rules.ts isbnMisfit; for a wrong ISBN, the book's Natively, BOOK☆WALKER and Amazon ids
 *            whose own stored record prints the same wrong number (followedWrong). Its Amazon and
 *            Natively ids by their own records (id-kind.ts: the other kind of edition, proven by
 *            the credits; cleanup.db 58, `.tmp-e2e/sdc/nk-report.md`), whoever wrote them.
 *   propose  one identifiers change per book (the keys it loses, while it still holds those
 *            values), judged again from the reader's current snapshot, under this pass's analysis
 *            id (stage 4's own On never plans them).
 *   spot     50 removals drawn across the kinds; the user marks each. On needs every one marked
 *            and none wrong.
 *   write    On only: the proposals made again from the reader's current snapshot, then written
 *            through stage 4's field batches (Undo per batch).
 *
 * Never: a book whose identifiers are the user's is touched, a change the user undid is made
 * again, an id is added, a value the book no longer holds is removed.
 */
import { isEmptyLook } from '../pipeline/empty-look';
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { performance } from 'perf_hooks';
import { proposalCountsByPrefix, proposalCountsByState } from '../proposal-counts';
import { ID_PASS_MORE, idsWithout, sidSpotShares } from '../shared-ids/pass';
import type { Stage2Batches } from '../stage2-batches';
import type { Stage4Analysis } from '../stage4/analysis';
import { parseAmazonDp, parseBwDetail } from '../stage4/parse';
import type { FetchQueue } from '../stage4/queue';
import { isbn13From10 } from '../stage4/store-links';
import type { Stage2Book } from '../stage2-snapshot';
import { listingIds, type ListingIds } from '../stage4/bookmeter-proof';
import { pageAuthor, pageOtherForm } from './author';
import {
  listingClash,
  listingOtherKind,
  listingRemovals,
  ownListing,
  savedListings,
} from './listing';
import { absorbNativelySeries, IdKinds } from './id-kind';
import { creditsDiffer } from './kind';
import { absorbOpenbd, openbdRead, openbdRecord, openbdRequest, readerChars } from './openbd';
import type { OpenbdRecord, WvVerdict } from './rules';
import {
  bookKind,
  bookNumber,
  followedWrong,
  hasKindTag,
  isbnMisfit,
  judgeIsbn,
  namedInRecord,
  recordSharedByMates,
  OPENBD_BATCH,
  ownEntryIsbn,
  type OwnEntry,
} from './rules';
import { entryPlace, type RdbEntry } from '../rdb-series/rules';
import { found, listDb } from '../list-search';

/** What the pass found for a book's Amazon or Natively id (its record and why it goes). */
export interface WvIdView {
  title: string | null;
  verdict: string | null;
  why: string | null;
}

/** A book judged: its ISBN's verdict and record, the ids it loses, its other ids' records. */
interface Judged {
  verdict: WvVerdict;
  recordTitle: string | null;
  recordNumber: number | null;
  why: string;
  removals: Record<string, string> | null;
  /** Ids put in a removed one's place (D3: the ISBN RanobeDB lists for the book). */
  adds: Record<string, string> | null;
  ids: Record<string, WvIdView>;
  /** An Amazon id whose product page must be read first (its credits). */
  askPage: string | null;
  /** The ISBN a Natively page names, to read from openBD first (its record decides). */
  askIsbn: string | null;
}

/** Ids a 読書メーター listing gives (its own id, its store list, and Natively found by its ISBN). */
const LISTING_KEYS = [
  'bookmeter',
  'rakuten',
  'honto',
  'ebookjapan',
  'unext',
  'bookwalker',
  'natively',
];

export type WvMode = 'off' | 'analyse' | 'on';
export const WV_PHASES = ['select', 'ask', 'decide', 'propose', 'spot', 'write', 'done'] as const;
export type WvPhase = (typeof WV_PHASES)[number];
/** The ids removed: the ISBN, and those that followed it. */
export const WV_KEYS = ['isbn', 'natively', 'bookwalker', 'amazon_jp'] as const;

export const WV_SPOT_SIZE = 50;
export const WV_SPOT_MAX_WRONG = 0;
/** Behind the daily arrivals, the stages and the other passes (store links -4, ratings -5). */
export const WV_PRIORITY = -4;

const SLICE_MS = 25;
const ROWS = 200;
/** A request openBD kept refusing: put back in line after 10 min, doubled, at most 2 h, 6 times. */
const RETRY_MS = 10 * 60_000;
const RETRY_MAX_MS = 2 * 3600_000;
const TRIES = 6;
const ANALYSIS_PREFIX = 'wrong-volume:';
export const wvAnalysisId = (run: number): string => `${ANALYSIS_PREFIX}${run}`;
/**
 * The daily run's own pass over its books (one pipeline P1): its changes are under
 * `wrong-volume:new:<the arrivals run>`, its rows under the library's id + this.
 */
const NEW_PREFIX = `${ANALYSIS_PREFIX}new:`;
export const WV_NEW_KEY = '#new';
/**
 * The version of this card's rules (rules.ts, kind.ts, id-kind.ts, openbd.ts and the decisions
 * in this file). Bump it with any change to what the card removes or puts back:
 * tests/pipeline-ids.test.ts fails when those files change without it. The daily run writes this
 * card's removals only while this is the version whose whole-library spot check the user passed
 * (the user, 2026-12-13: "approved rules"); after a bump it only lists them.
 * 3 (2026-12-14, the user's "Both"): a BOOK☆WALKER id whose own saved page is another author's
 * book is taken off (author.ts), and every book holding a BOOK☆WALKER id is looked at.
 * 4 (2026-12-16, the user's "Remove, add if proven"): a 読書メーター listing of the same work's
 * other form is taken off with the store ids its store list gave, and the book's own listing put
 * in its place where proven (listing.ts); every book with a kind tag and a listing is looked at.
 */
export const WV_RULES_VERSION = 4;

/** A Calibre ISBN as a 13-digit ISBN (hyphens, spaces and ISBN-10 accepted), else null. */
export function isbn13Of(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = v.replace(/[^0-9Xx]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(d)) return d;
  return d.length === 10 ? isbn13From10(d) : null;
}

/** The book's people as the kind rule compares them: its authors and its illustrators. */
export function peopleOf(book: Stage2Book | null): { authors: string[]; illustrators: string[] } {
  return { authors: book?.authors ?? [], illustrators: book?.illustrators ?? [] };
}

export interface WvProgress {
  run: number;
  /** The rules' version the run was started under (absent: a run from before versions). */
  rules?: number;
  /** The daily run's pass: the books it looks at (the run's, and those it listed before). */
  scope?: string[];
  libraryId: string | null;
  phase: WvPhase;
  /** select: the last Calibre id read; propose: the last uuid. */
  cursor: string;
  startedAt: number | null;
  phaseStartedAt: number | null;
  select: { books: number; total: number; judgeable: number; yours: number };
  ask: { requests: number; answered: number; total: number };
  decide: { done: number; total: number };
  /** Rows by verdict once judged. */
  verdicts: Record<string, number>;
  /** Removals by key. */
  removals: Record<string, number>;
  propose: {
    done: number;
    total: number;
    proposed: number;
    held: number;
    nothing: number;
    yours: number;
    undone: number;
    changed: number;
    /** ISBNs this pass took off before that the rules now judge the book's own: put back. */
    restored?: number;
  };
  spot: { drawnAt: number | null; size: number };
  /** The stored Natively series pages read into natively_kinds before select (by key). */
  nativelySeries?: { cursor: string; pages: number; done: boolean };
  write: { rebuilt: boolean; batches: string[]; waiting: string | null; finishedAt: number | null };
  times: Record<string, number>;
  longestStepMs: number;
  finishedAt: number | null;
}

export function emptyWvProgress(run = 1, libraryId: string | null = null): WvProgress {
  return {
    run,
    libraryId,
    phase: 'select',
    cursor: '',
    startedAt: null,
    phaseStartedAt: null,
    select: { books: 0, total: 0, judgeable: 0, yours: 0 },
    ask: { requests: 0, answered: 0, total: 0 },
    decide: { done: 0, total: 0 },
    verdicts: {},
    removals: {},
    propose: {
      done: 0,
      total: 0,
      proposed: 0,
      held: 0,
      nothing: 0,
      yours: 0,
      undone: 0,
      changed: 0,
    },
    spot: { drawnAt: null, size: 0 },
    write: { rebuilt: false, batches: [], waiting: null, finishedAt: null },
    times: {},
    longestStepMs: 0,
    finishedAt: null,
  };
}

export interface WvState {
  libraryId: string;
  mode: WvMode;
  progress: WvProgress;
  updatedAt: number;
}

export interface WrongVolumeDeps {
  db: Database.Database;
  /** ttsu.db (the reader's character counts: a book's kind is judged by its count too). */
  main: Database.Database | null;
  analysis: Stage4Analysis;
  queue: FetchQueue;
  batches: Stage2Batches;
  libraryId: string;
  /** Why a write must wait now (a batch open, stages 1-3 writing, the safety checks), else null. */
  writeWait: (libraryId: string) => string | null;
  /**
   * The daily run's pass (one pipeline P1): only the books it is given, the same decisions, its
   * own rows, no spot check (it writes only under rules whose spot check the user passed).
   */
  scoped?: boolean;
  log?: (m: string) => void;
}

export type WvStep = 'more' | 'wait' | 'idle';

interface BookRow {
  calibre_uuid: string;
  calibre_id: number;
  isbn: string;
  title: string;
  series: string;
  book_number: number;
  state: string;
  request_id: number | null;
  tries: number;
  verdict: string | null;
  record_title: string | null;
  record_number: number | null;
  why: string | null;
  removals_json: string | null;
  adds_json: string | null;
  ids_json: string | null;
  proposed: number;
  outcome: string | null;
}

/** A removal as the page shows it. */
export interface WvRemovalView {
  uuid: string;
  calibreId: number;
  title: string;
  series: string;
  bookNumber: number;
  /** '' when the book has no ISBN (judged by its Amazon or Natively id). */
  isbn: string;
  recordTitle: string | null;
  recordNumber: number | null;
  why: string | null;
  removals: Record<string, string>;
  /** Ids put in a removed one's place (D3: the ISBN RanobeDB lists for the book). */
  adds: Record<string, string>;
  /** Its Amazon and Natively ids' records, as judged. */
  ids: Record<string, WvIdView>;
  outcome: string | null;
}

/** The draw's order: a fixed hash of the run, the book and the key. */
export function wvSpotOrderKey(run: number, uuid: string, key: string): string {
  return createHash('sha256').update(`wv-spot:${run}:${uuid}:${key}`).digest('hex');
}

export class WrongVolumePass {
  private readonly db: Database.Database;
  private readonly lib: string;
  /** The key of this pass's own rows (state, books, spot): the library, or the daily pass's. */
  private readonly key: string;
  private readonly scoped: boolean;
  /** The snapshot's Calibre ids in order, kept while the snapshot is the same. */
  private ids: { stamp: number; list: number[] } | null = null;
  private readonly kinds: IdKinds;
  /** The ISBNs Natively pages name that this process asked openBD about (once each). */
  private readonly askedIsbns = new Set<string>();
  /** Books waiting for the ISBN their Natively page names (uuid → ISBN), not asked yet. */
  private readonly pendingIsbns = new Map<string, string>();

  constructor(private readonly deps: WrongVolumeDeps) {
    this.db = deps.db;
    this.lib = deps.libraryId;
    this.scoped = !!deps.scoped;
    this.key = this.scoped ? deps.libraryId + WV_NEW_KEY : deps.libraryId;
    this.kinds = new IdKinds(deps.db, deps.queue);
  }

  // ------------------------------------------------------------ state

  state(): WvState {
    this.db
      .prepare(`INSERT OR IGNORE INTO wrong_volume_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    const r = this.db
      .prepare('SELECT * FROM wrong_volume_state WHERE library_id = ?')
      .get(this.key) as { mode: WvMode; progress_json: string; updated_at: number };
    const stored = JSON.parse(r.progress_json) as Partial<WvProgress>;
    return {
      libraryId: this.lib,
      mode: r.mode,
      progress: stored.phase ? { ...emptyWvProgress(), ...stored } : emptyWvProgress(),
      updatedAt: r.updated_at,
    };
  }

  private save(p: WvProgress): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO wrong_volume_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.key);
    this.db
      .prepare(
        'UPDATE wrong_volume_state SET progress_json = ?, updated_at = ? WHERE library_id = ?',
      )
      .run(JSON.stringify(p), Date.now(), this.key);
  }

  /** This pass's analysis id for a run. */
  aid(run: number): string {
    return this.scoped ? `${NEW_PREFIX}${run}` : wvAnalysisId(run);
  }

  /**
   * The rules' version whose whole-library spot check the user passed (set when the card goes On
   * for a run made under it), or null. The daily run writes only while it is today's version.
   */
  approvedRules(): number | null {
    const r = this.db
      .prepare('SELECT approved_rules AS v FROM wrong_volume_state WHERE library_id = ?')
      .get(this.lib) as { v: number | null } | undefined;
    return r?.v ?? null;
  }

  /** Off / Preview / On. On only after the spot check passed. */
  setMode(mode: WvMode): void {
    if (this.scoped) throw new Error('The daily pass follows the card: set the card');
    if (mode === 'on' && !this.spotPassed() && !this.emptyLook())
      throw new Error(
        'On needs the spot check first: every one of its removals marked, none wrong',
      );
    this.state();
    // The spot check passed for a run made under today's rules (or its look left nothing to
    // write and nothing waiting): they are the approved ones.
    if (mode === 'on' && this.state().progress.rules === WV_RULES_VERSION) this.approve();
    this.db
      .prepare('UPDATE wrong_volume_state SET mode = ?, updated_at = ? WHERE library_id = ?')
      .run(mode, Date.now(), this.key);
    this.deps.log?.(`Ids of another volume: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  private approve(): void {
    this.db
      .prepare('UPDATE wrong_volume_state SET approved_rules = ? WHERE library_id = ?')
      .run(WV_RULES_VERSION, this.key);
  }

  /**
   * The card's whole-library look, made under today's rules, ended with no removal listed, no
   * ISBN put back and none waiting behind another open change: it stands in for the spot check
   * (pipeline/empty-look.ts).
   */
  emptyLook(): boolean {
    if (this.scoped) return false;
    return wvEmptyLook(this.state().progress, this.spotCounts().size);
  }

  /** A new run from the start (books added or changed since). Refused while writing. */
  again(): void {
    if (this.scoped) throw new Error('The daily pass starts with a new-arrivals run');
    const p = this.state().progress;
    if (p.phase === 'write')
      throw new Error('The removals are being written: wait for that to end');
    this.startRun(emptyWvProgress(p.run + 1, this.lib));
    this.deps.log?.('Ids of another volume: looking again from the start');
  }

  private startRun(fresh: WvProgress): void {
    const db = this.db;
    fresh.rules = WV_RULES_VERSION;
    // The whole-library run starts from nothing (the daily pass's open changes too: it judges
    // those books itself); the daily pass removes only its own.
    const mine = this.scoped ? NEW_PREFIX : ANALYSIS_PREFIX;
    db.transaction(() => {
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
           AND analysis_id LIKE '${mine}%' AND state = 'proposed' AND batch_id IS NULL`,
      ).run(this.lib);
      db.prepare('DELETE FROM wrong_volume_books WHERE library_id = ?').run(this.key);
      db.prepare('DELETE FROM wrong_volume_spot WHERE library_id = ?').run(this.key);
      this.save(fresh);
    })();
  }

  /** One step of the pass; 'idle' when there is nothing to do now, 'wait' on the requests. */
  async step(): Promise<WvStep> {
    const st = this.state();
    if (st.mode === 'off') return 'idle';
    const p = st.progress;
    // The daily pass runs only when a new-arrivals run starts it (forRun).
    if (this.scoped && !p.scope) return 'idle';
    if (p.libraryId !== this.lib) {
      this.startRun(emptyWvProgress(p.run + (p.libraryId ? 1 : 0), this.lib));
      return 'more';
    }
    if (p.phase === 'done') return 'idle';
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const phase = p.phase;
    // Read before the step is timed: the reader's snapshot (stage 4's own, once per change).
    if (phase === 'select' || phase === 'decide' || phase === 'propose' || phase === 'write')
      this.deps.analysis.loadSnapshot(this.lib);
    // D3 checks an ISBN it would put in against the library (heldElsewhere): stage 3's answers
    // read in slices first (built on the first check, it held the thread 1.4 s, 2026-12-02).
    if (phase === 'decide' || phase === 'propose' || phase === 'write')
      await this.deps.analysis.prepareSharedIds(this.lib);
    const t = performance.now();
    let r: WvStep;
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

  private next(p: WvProgress, phase: WvPhase): void {
    this.deps.log?.(`Ids of another volume: ${p.phase} done; ${phase} next`);
    p.phase = phase;
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    if (phase === 'done') p.finishedAt = Date.now();
  }

  private async phaseStep(st: WvState, p: WvProgress): Promise<WvStep> {
    switch (p.phase) {
      case 'select':
        return this.selectStep(p);
      case 'ask':
        return this.askStep(p);
      case 'decide':
        return this.decideStep(p);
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

  private isYours(uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .get(this.lib, uuid);
  }

  // ------------------------------------------------------------ select

  private snapshotIds(): number[] {
    const a = this.deps.analysis;
    const stamp = a.snapshotStamp(this.lib);
    if (this.ids?.stamp !== stamp || this.scoped) {
      const snap = a.loadSnapshot(this.lib);
      const list = this.scoped
        ? (this.state().progress.scope ?? [])
            .map((u) => a.snapshotBook(this.lib, u)?.calibreId)
            .filter((id): id is number => id !== undefined && snap.books.has(id))
            .sort((x, y) => x - y)
        : [...snap.books.keys()].sort((x, y) => x - y);
      this.ids = { stamp, list };
    }
    return this.ids.list;
  }

  /**
   * Every stored Natively series page into natively_kinds first (each entry's type and credits):
   * the Natively ids store links took from a series page are typed only there, and its rows of
   * an earlier run are gone (the rehearsal of 2026-11-30: 20 such ids were not judged). A few
   * pages a step, by key.
   */
  private indexNativelySeries(p: WvProgress): void {
    const s = (p.nativelySeries ??= { cursor: 'series:', pages: 0, done: false });
    const rows = this.db
      .prepare(
        `SELECT id, key FROM fetch_requests WHERE site = 'natively' AND key > ? AND key < 'series;'
           AND state = 'done' ORDER BY key LIMIT 8`,
      )
      .all(s.cursor) as { id: number; key: string }[];
    if (!rows.length) {
      s.done = true;
      return;
    }
    const t0 = performance.now();
    for (const [i, r] of rows.entries()) {
      if (i > 0 && performance.now() - t0 > SLICE_MS) break;
      s.cursor = r.key;
      const body = this.deps.queue.readAnswer(r.id);
      if (body) {
        absorbNativelySeries(this.db, body.toString('utf8'));
        s.pages++;
      }
    }
  }

  private selectStep(p: WvProgress): WvStep {
    if (!p.nativelySeries?.done) {
      this.indexNativelySeries(p);
      return 'more';
    }
    const a = this.deps.analysis;
    const ids = this.snapshotIds();
    const snap = a.loadSnapshot(this.lib);
    if (p.cursor === '') p.select.total = ids.length;
    const after = p.cursor ? Number(p.cursor) : -1;
    // The first id after the cursor (the list is sorted).
    let lo = 0;
    let hi = ids.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ids[mid] <= after) lo = mid + 1;
      else hi = mid;
    }
    if (lo >= ids.length) {
      p.ask.total = (
        this.db
          .prepare(`SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ?`)
          .get(this.key) as { n: number }
      ).n;
      this.next(p, 'ask');
      return 'more';
    }
    const put = this.db.prepare(
      `INSERT OR IGNORE INTO wrong_volume_books (library_id, calibre_uuid, calibre_id, isbn, title, series, book_number, state, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    );
    const t0 = performance.now();
    this.db.transaction(() => {
      for (let i = lo; i < ids.length; i++) {
        // At least one book a step, however slow the step's start was.
        if (i > lo && performance.now() - t0 > SLICE_MS) break;
        const b = snap.books.get(ids[i]);
        p.cursor = String(ids[i]);
        p.select.books++;
        if (!b) continue;
        const isbn = isbn13Of(b.identifiers.isbn);
        const series = a.calibreExtras(this.lib, b.calibreId)?.series ?? null;
        const nb = bookNumber(b.title, series);
        // Judged by its ISBN's record (another book, another part or volume: every book with an
        // ISBN since the series audit, 2026-12-01) or by its kind of edition (a format tag and an
        // ISBN, Amazon or Natively id; its character count is read when it is decided).
        const byVolume = !!isbn;
        const byKind =
          hasKindTag(b.tags ?? []) &&
          (!!isbn || !!b.identifiers.amazon_jp || !!b.identifiers.natively);
        // Rules 3: or by its BOOK☆WALKER page's author (author.ts).
        const byAuthor = !!b.identifiers.bookwalker;
        // Rules 4: or by its 読書メーター listing's own ISBN (listing.ts).
        const byListing = hasKindTag(b.tags ?? []) && !!b.identifiers.bookmeter;
        if (!byVolume && !byKind && !byAuthor && !byListing) continue;
        if (this.isYours(b.uuid)) {
          p.select.yours++;
          continue;
        }
        put.run(
          this.key,
          b.uuid,
          b.calibreId,
          isbn ?? '',
          b.title,
          series ?? '',
          nb ?? 0,
          Date.now(),
        );
        p.select.judgeable++;
      }
    })();
    return 'more';
  }

  // ------------------------------------------------------------ ask

  private askStep(p: WvProgress): WvStep {
    const db = this.db;
    const t0 = performance.now();
    // Open rows: those whose ISBN was read before are answered at once; the rest asked in one
    // POST of up to OPENBD_BATCH ISBNs.
    const open = db
      .prepare(
        `SELECT calibre_uuid, isbn FROM wrong_volume_books WHERE library_id = ? AND state = 'open'
         ORDER BY calibre_uuid LIMIT ${OPENBD_BATCH}`,
      )
      .all(this.key) as { calibre_uuid: string; isbn: string }[];
    if (open.length) {
      const set = db.prepare(
        `UPDATE wrong_volume_books SET state = ?, request_id = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
      );
      // A book without an ISBN, or whose ISBN was read with its credits, needs no request.
      const ask = open.filter((r) => r.isbn !== '' && !openbdRead(db, r.isbn));
      const q = ask.length
        ? this.deps.queue.enqueue(
            openbdRequest(
              ask.map((r) => r.isbn),
              WV_PRIORITY,
            ),
            null,
          )
        : null;
      if (q) p.ask.requests++;
      db.transaction(() => {
        for (const r of open)
          if (q && ask.includes(r)) set.run('asked', q.id, Date.now(), this.key, r.calibre_uuid);
          else {
            set.run('answered', null, Date.now(), this.key, r.calibre_uuid);
            p.ask.answered++;
          }
      })();
      return 'more';
    }
    // Answered requests: every ISBN they named into openbd_records, their rows answered;
    // refused: put back in line (never decided from nothing).
    const reqs = db
      .prepare(
        `SELECT DISTINCT b.request_id AS id, r.state AS rstate, r.site AS site, MAX(b.tries) AS tries
         FROM wrong_volume_books b JOIN fetch_requests r ON r.id = b.request_id
         WHERE b.library_id = ? AND b.state = 'asked' AND r.state IN ('done', 'gone', 'failed')
         GROUP BY b.request_id LIMIT 20`,
      )
      .all(this.key) as { id: number; rstate: string; site: string; tries: number }[];
    // At least one request a step: the slice is measured from the step's start, and reading the
    // waiting list alone took longer than a slice with 28,652 books asked (the rehearsal of
    // 2026-11-30: the step went on without absorbing anything).
    for (const [i, r] of reqs.entries()) {
      if (i > 0 && performance.now() - t0 > SLICE_MS) break;
      if (r.rstate === 'failed' && r.tries + 1 < TRIES) {
        const wait = Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** r.tries);
        this.deps.queue.requeue(r.id, WV_PRIORITY, Date.now(), Date.now() + wait);
        db.prepare(
          `UPDATE wrong_volume_books SET tries = tries + 1, updated_at = ? WHERE library_id = ? AND request_id = ? AND state = 'asked'`,
        ).run(Date.now(), this.key, r.id);
        continue;
      }
      // An Amazon product page (its credits, asked by decide) is stored by the queue itself; a
      // page never read leaves that id unproven (decide judges the book without it).
      const ok =
        r.site === 'amazon-dp'
          ? true
          : r.rstate === 'done' && absorbOpenbd(db, this.deps.queue, r.id);
      const n = db
        .prepare(
          `UPDATE wrong_volume_books SET state = ?, updated_at = ? WHERE library_id = ? AND request_id = ? AND state = 'asked'`,
        )
        .run(ok ? 'answered' : 'refused', Date.now(), this.key, r.id).changes;
      p.ask.answered += n;
    }
    const waiting = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state = 'asked'`,
        )
        .get(this.key) as { n: number }
    ).n;
    if (waiting) return reqs.length ? 'more' : 'wait';
    // Back from decide (Amazon pages it asked for): the books already judged count as done.
    p.decide.total =
      p.decide.done +
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state IN ('answered', 'refused')`,
          )
          .get(this.key) as { n: number }
      ).n;
    this.next(p, 'decide');
    return 'more';
  }

  // ------------------------------------------------------------ decide

  /** The reader's character count of a book (null: not counted, or not in the reader). */
  private charsOf(uuid: string): number | null {
    return readerChars(this.deps.main, this.lib, uuid);
  }

  /**
   * The other books of the book's series in this library (the reader's index, by the series
   * index: a handful of rows) with the title their own ISBN's openBD record carries.
   */
  private seriesMates(
    uuid: string,
  ): { isbn: string; number: number | null; recordTitle: string }[] {
    const main = this.deps.main;
    if (!main) return [];
    const rows = main
      .prepare(
        `SELECT m.title AS title, se.name AS series, i.value AS isbn
         FROM book_sources s
         JOIN books b ON b.id = s.book_id
         JOIN series se ON se.id = b.series_id
         JOIN books m ON m.series_id = b.series_id AND m.id <> b.id
         JOIN book_sources ms ON ms.book_id = m.id AND ms.kind = 'calibre' AND ms.library_id = s.library_id
           AND ms.missing_at IS NULL
         JOIN book_identifiers i ON i.book_id = m.id AND i.type = 'isbn'
         WHERE s.kind = 'calibre' AND s.library_id = ? AND s.calibre_uuid = ?`,
      )
      .all(this.lib, uuid) as { title: string; series: string; isbn: string }[];
    const out: { isbn: string; number: number | null; recordTitle: string }[] = [];
    for (const r of rows) {
      const isbn = isbn13Of(r.isbn);
      const rec = isbn ? openbdRecord(this.db, isbn) : null;
      if (isbn && rec)
        out.push({ isbn, number: bookNumber(r.title, r.series), recordTitle: rec.title });
    }
    return out;
  }

  /** The book's ISBN against its record: another volume, or the other kind of edition. */
  private misfit(
    uuid: string,
    title: string,
    series: string | null,
    book: Stage2Book | null,
    rec: OpenbdRecord | null,
  ): ReturnType<typeof isbnMisfit> {
    return isbnMisfit(
      {
        title,
        series: series || null,
        tags: book?.tags ?? [],
        chars: this.charsOf(uuid),
        ...peopleOf(book),
      },
      rec,
    );
  }

  /**
   * The book judged: its ISBN against openBD's record (another volume, or the other kind of
   * edition: then the ids that followed it), its Amazon and Natively ids against their own
   * records (the other kind of edition, proven by the credits; kind.ts).
   */
  private judgeBook(
    uuid: string,
    isbn: string,
    title: string,
    series: string | null,
    bookNum: number,
    book: Stage2Book | null,
  ): Judged {
    const ids = book?.identifiers ?? {};
    const removals: Record<string, string> = {};
    const adds: Record<string, string> = {};
    const views: Record<string, WvIdView> = {};
    let verdict: WvVerdict = 'unknown';
    let why = 'nothing to judge';
    let recordTitle: string | null = null;
    let recordNumber: number | null = null;
    if (isbn) {
      const rec = openbdRecord(this.db, isbn);
      let j = this.misfit(uuid, title, series, book, rec ?? null);
      // Rules 2: two cases where the record's title alone is no proof (rules.ts).
      let noProof = false;
      if (j.verdict === 'wrong' && !j.kind && rec) {
        const named = j.recordNumber === null && namedInRecord(title, rec.notes ?? null);
        const shared =
          j.recordNumber !== null &&
          recordSharedByMates(rec, j.recordNumber, this.seriesMates(uuid));
        if (named || shared) {
          noProof = true;
          j = {
            ...j,
            verdict: 'unknown',
            why: named
              ? "the record's own text names this title"
              : 'openBD gives several ISBNs of the series this same title',
          };
        }
      }
      // Rules 2: a manga printed in a 文庫 edition (のぞき屋 in 小学館文庫, 凹村戦争 in ハヤカワ
      // 文庫, 2026-12-13): the label says text, but the record credits everyone the manga does.
      // Its own edition, never taken off. A novel's record lacks the manga's artist (小隊).
      if (
        j.verdict === 'wrong' &&
        j.kind &&
        rec &&
        bookKind(book?.tags ?? [], this.charsOf(uuid)) === 'manga' &&
        creditsDiffer('manga', peopleOf(book), rec.credits) === false
      ) {
        noProof = true;
        j = {
          ...j,
          verdict: 'unknown',
          why: `${j.why}, but its record credits everyone the manga does`,
        };
      }
      verdict = j.verdict;
      why = j.why;
      recordTitle = rec?.title ?? null;
      recordNumber = j.recordNumber;
      // D3: the title prints no number; the book's own RanobeDB entry settles which side is
      // wrong (rules.ts ownEntryIsbn).
      // Also over a "right" that only the kind of edition gave (isbnMisfit: a novel's ISBN on a
      // novel says nothing of the volume); a record that is the book's own volume never meets
      // D3's conditions.
      if (j.verdict !== 'wrong' && rec && !noProof) {
        const d3 = ownEntryIsbn(
          { title, series, index: this.seriesIndexOf(book) },
          isbn,
          rec,
          this.ownEntry(uuid),
        );
        if (d3) {
          verdict = 'wrong';
          why = d3.why;
          recordNumber = d3.recordNumber;
          if (ids.isbn) removals.isbn = ids.isbn;
          if (d3.add && !this.deps.analysis.heldElsewhere(this.lib, uuid)('isbn', d3.add))
            adds.isbn = d3.add;
        }
      }
      if (j.verdict === 'wrong') {
        if (ids.isbn) removals.isbn = ids.isbn;
        if (j.kind) {
          // The other kind of edition: the ids its 読書メーター listing gave in the same change
          // as the ISBN (the novel's listing on a manga, the manga's on a novel), while held.
          for (const [k, v] of Object.entries(this.addedWithIsbn(uuid, ids.isbn)))
            if (LISTING_KEYS.includes(k) && ids[k] === v) removals[k] = v;
        } else if (j.recordNumber !== null) {
          for (const key of ['natively', 'bookwalker', 'amazon_jp'] as const) {
            const v = ids[key];
            if (v && followedWrong(this.idRecordTitle(key, v), series, j.recordNumber, bookNum))
              removals[key] = v;
          }
        }
      }
    }
    // The Amazon and Natively ids by their own records (whoever wrote them).
    let askPage: string | null = null;
    let askIsbn: string | null = null;
    const kind = bookKind(book?.tags ?? [], this.charsOf(uuid));
    if (kind) {
      const who = { kind, ...peopleOf(book) };
      if (ids.amazon_jp) {
        const a = this.kinds.amazonKind(who, ids.amazon_jp);
        if (a.verdict) views.amazon_jp = { title: a.title, verdict: a.verdict, why: a.why };
        if (a.verdict === 'wrong') removals.amazon_jp = ids.amazon_jp;
        else if (a.verdict === 'unproven' && !a.page) askPage = ids.amazon_jp;
      }
      if (ids.natively) {
        const n = this.kinds.nativelyKind(who, ids.natively);
        if (n.verdict) views.natively = { title: n.title, verdict: n.verdict, why: n.why };
        if (n.verdict === 'wrong') removals.natively = ids.natively;
        else if (n.askIsbn && !this.askedIsbns.has(n.askIsbn)) askIsbn = n.askIsbn;
      }
      if (verdict !== 'wrong') {
        const idWrong = Object.values(views).find((v) => v.verdict === 'wrong');
        if (idWrong) {
          verdict = 'wrong';
          why = idWrong.why ?? why;
        } else if (
          verdict === 'unknown' &&
          Object.values(views).some((v) => v.verdict === 'fits')
        ) {
          verdict = 'right';
          why = 'the same kind of edition';
        }
      }
    }
    // Rules 3: its BOOK☆WALKER id by its own saved page's author (whoever wrote it).
    if (ids.bookwalker && !removals.bookwalker) {
      const b = this.bookwalkerAuthor(uuid, ids, book, kind);
      if (b) {
        views.bookwalker = b;
        removals.bookwalker = ids.bookwalker;
        if (verdict !== 'wrong') {
          verdict = 'wrong';
          why = b.why ?? why;
        }
      }
    }
    // Rules 4: its 読書メーター listing when that is the same work's other form (its own ISBN,
    // listing.ts), with the store ids its store list gave; the book's own listing in its place
    // where proven. Only saved answers are read.
    if (ids.bookmeter && kind && book && !removals.bookmeter) {
      const l = this.listingOf(ids.bookmeter);
      const kb = { tags: book.tags ?? [], chars: this.charsOf(uuid), ...peopleOf(book) };
      const c = l
        ? listingClash(
            kb,
            isbn13Of(ids.isbn),
            l,
            (i) => openbdRecord(this.db, i) ?? null,
            (i) => !this.askedIsbns.has(i) && !openbdRead(this.db, i),
            () => this.bwPageOtherForm(l.stores.bookwalker, kind, book.authors),
          )
        : null;
      if (c && 'ask' in c) askIsbn ??= c.ask;
      else if (c && l) {
        Object.assign(removals, listingRemovals(ids, ids.bookmeter, l));
        const own = this.ownListingOf(uuid, book, kind, ids, removals);
        if (own) adds.bookmeter = own.id;
        const line = own ? `${c.why}; the book's own: ${own.id} (${own.why})` : c.why;
        views.bookmeter = { title: c.title, verdict: 'wrong', why: line };
        if (verdict !== 'wrong') {
          verdict = 'wrong';
          why = c.why;
        }
      }
    }
    return {
      verdict,
      recordTitle,
      recordNumber,
      why,
      removals: verdict === 'wrong' ? removals : null,
      adds: verdict === 'wrong' && Object.keys(adds).length ? adds : null,
      ids: views,
      askPage,
      askIsbn,
    };
  }

  /**
   * The book's BOOK☆WALKER id when its own saved page is another author's book (author.ts): the
   * page's title and authors, and why it goes. Null when the page was never saved, is empty,
   * names one of the book's authors or says nothing of who wrote it.
   */
  private bookwalkerAuthor(
    uuid: string,
    ids: Record<string, string>,
    book: Stage2Book | null,
    kind: 'text' | 'manga' | null = null,
  ): WvIdView | null {
    if (!book || !ids.bookwalker) return null;
    const r = this.db
      .prepare(
        `SELECT id FROM fetch_requests WHERE site = 'bookwalker' AND key = ? AND state = 'done'`,
      )
      .get(`https://bookwalker.jp/de${ids.bookwalker}/`) as { id: number } | undefined;
    const body = r ? this.deps.queue.readAnswer(r.id) : null;
    if (!body) return null;
    let page: ReturnType<typeof parseBwDetail>;
    try {
      page = parseBwDetail(body);
    } catch {
      return null;
    }
    if (!page.title) return null;
    // Copies, so the page they were cut from isn't kept alive by them.
    const title = Buffer.from(page.title, 'utf8').toString('utf8');
    // The names the book's own other records credit (read only for a page about to go).
    const j =
      pageAuthor(book.authors, page).verdict === 'wrong'
        ? pageAuthor(book.authors, page, this.otherCredits(uuid, ids))
        : null;
    if (j?.verdict !== 'wrong') {
      // The same work's other form (the manga's page on the novel, the novel's on the manga).
      const o = pageOtherForm(kind, book.authors, page);
      if (!o) return null;
      const people = Buffer.from(o.names.join('、'), 'utf8').toString('utf8');
      return {
        title: `${title} (${people}; this book is by ${book.authors.join('、')})`,
        verdict: 'wrong',
        why: `its BOOK☆WALKER page is ${o.form === 'comic' ? 'the manga' : 'the novel'} of this work (${people})`,
      };
    }
    const who = Buffer.from(j.names.join('、'), 'utf8').toString('utf8');
    // The spot check shows this line alone: it names both sides, so the user can judge it.
    return {
      title: `${title} (${who}; this book is by ${book.authors.join('、')})`,
      verdict: 'wrong',
      why: `its BOOK☆WALKER page is another author's book (${who})`,
    };
  }

  /** The people the book's own other records credit: openBD's of its ISBN, its Amazon product. */
  private otherCredits(uuid: string, ids: Record<string, string>): string[] {
    const out: string[] = [];
    const isbn = isbn13Of(ids.isbn);
    const rec = isbn ? openbdRecord(this.db, isbn) : null;
    if (rec?.credits) out.push(...rec.credits);
    const prod = this.deps.analysis.loadOnline?.(this.lib, uuid)?.amazon?.product as
      | { asin?: string | null; authors?: { name?: string | null }[] | null }
      | null
      | undefined;
    if (prod?.authors && (!ids.amazon_jp || !prod.asin || prod.asin === ids.amazon_jp))
      for (const a of prod.authors) if (a?.name) out.push(a.name);
    return out;
  }

  /** The book's Calibre series number (null without a series). */
  private seriesIndexOf(book: Stage2Book | null): number | null {
    if (!book) return null;
    const ex = this.deps.analysis.calibreExtras(this.lib, book.calibreId);
    return ex?.series ? (ex.seriesIndex ?? null) : null;
  }

  /**
   * The RanobeDB entry the book's own title matches (the "Series from RanobeDB" pass, rule A)
   * with its place and the ISBNs RanobeDB lists for it (stage 4's stored answer for that same
   * entry). Null when either is missing.
   */
  private ownEntry(uuid: string): OwnEntry | null {
    const r = this.db
      .prepare(
        `SELECT b.sid, b.bid, l.title, l.books_json FROM rdb_series_books b
         JOIN rdb_series_lists l ON l.sid = b.sid
         WHERE b.library_id = ? AND b.calibre_uuid = ? AND b.bid IS NOT NULL`,
      )
      .get(this.lib, uuid) as
      | { sid: string; bid: string; title: string | null; books_json: string | null }
      | undefined;
    if (!r || !r.books_json) return null;
    const place = entryPlace(
      { sid: r.sid, title: r.title ?? '', books: JSON.parse(r.books_json) as RdbEntry[] },
      r.bid,
    );
    if (place === null) return null;
    const ev = this.deps.analysis.loadOnline(this.lib, uuid) as unknown as {
      ranobedb?: { book?: { id?: unknown; isbn13?: unknown[] } };
    } | null;
    const b = ev?.ranobedb?.book;
    if (!b || String(b.id) !== r.bid || !Array.isArray(b.isbn13)) return null;
    return { place, isbns: b.isbn13.map(String) };
  }

  /** The ids added in the same applied identifiers change that added this ISBN. */
  private addedWithIsbn(uuid: string, isbn: string | undefined): Record<string, string> {
    if (!isbn) return {};
    for (const r of this.db
      .prepare(
        `SELECT old_json, new_json FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers' AND state = 'applied'
         ORDER BY created_at, id`,
      )
      .all(this.lib, uuid) as { old_json: string | null; new_json: string | null }[]) {
      const o = JSON.parse(r.old_json ?? '{}') as Record<string, string>;
      const n = JSON.parse(r.new_json ?? '{}') as Record<string, string>;
      if (n.isbn === isbn && o.isbn !== isbn)
        return Object.fromEntries(Object.entries(n).filter(([k, v]) => o[k] !== v));
    }
    return {};
  }

  /** A saved answer by its site and key (null: never fetched, or gone). */
  private storedAnswer(site: string, key: string): Buffer | null {
    const r = this.db
      .prepare(`SELECT id FROM fetch_requests WHERE site = ? AND key = ? AND state = 'done'`)
      .get(site, key) as { id: number } | undefined;
    return r ? this.deps.queue.readAnswer(r.id) : null;
  }

  /** A 読書メーター listing's saved store list, read (null: never saved). */
  private listingOf(id: string): ListingIds | null {
    const body = this.storedAnswer('bookmeter', `stores:${id}`);
    return body ? listingIds(body) : null;
  }

  /** The saved BOOK☆WALKER page of a listing's store list is the other form (author.ts). */
  private bwPageOtherForm(
    bw: string | undefined,
    kind: 'text' | 'manga',
    authors: string[],
  ): boolean {
    const body = bw ? this.storedAnswer('bookwalker', `https://bookwalker.jp/de${bw}/`) : null;
    if (!body) return false;
    try {
      return pageOtherForm(kind, authors, parseBwDetail(body)) !== null;
    } catch {
      return false;
    }
  }

  /** The book's own listing among the saved answers, once its wrong one is off (listing.ts). */
  private ownListingOf(
    uuid: string,
    book: Stage2Book,
    kind: 'text' | 'manga',
    ids: Record<string, string>,
    removals: Record<string, string>,
  ): { id: string; why: string } | null {
    const f = this.deps.analysis.bookmeterFacts(this.lib, uuid);
    if (!f) return null;
    const kept = Object.fromEntries(Object.entries(ids).filter(([k, v]) => removals[k] !== v));
    const hits = savedListings(
      f,
      (k) => this.storedAnswer('bookmeter', k),
      (id) => this.deps.queue.readAnswer(id),
    ).filter((h) => h.id !== ids.bookmeter);
    const held = this.deps.analysis.heldElsewhere(this.lib, uuid);
    const kb = { tags: book.tags ?? [], chars: this.charsOf(uuid), ...peopleOf(book) };
    return ownListing(
      { kind, authors: book.authors, kept, facts: f },
      hits,
      (id) => this.listingOf(id),
      (id, l) =>
        held('bookmeter', id) ||
        (!!l &&
          listingOtherKind(kb, isbn13Of(kept.isbn), l, (i) => openbdRecord(this.db, i) ?? null)),
    );
  }

  /** The title of an id's own stored record (Natively's page, BOOK☆WALKER's, Amazon's). */
  private idRecordTitle(key: string, value: string): string | null {
    if (key === 'natively') {
      const r = this.db
        .prepare('SELECT title FROM natively_books WHERE natively_id = ?')
        .get(value) as { title: string | null } | undefined;
      return r?.title ?? null;
    }
    const site = key === 'bookwalker' ? 'bookwalker' : key === 'amazon_jp' ? 'amazon-dp' : null;
    if (!site) return null;
    const reqKey = site === 'bookwalker' ? `https://bookwalker.jp/de${value}/` : value;
    const r = this.db
      .prepare(`SELECT id FROM fetch_requests WHERE site = ? AND key = ? AND state = 'done'`)
      .get(site, reqKey) as { id: number } | undefined;
    const body = r ? this.deps.queue.readAnswer(r.id) : null;
    if (!body) return null;
    try {
      const t = site === 'bookwalker' ? parseBwDetail(body).title : parseAmazonDp(body).title;
      // A copy, so the page it was cut from isn't kept alive by it.
      return t ? Buffer.from(t, 'utf8').toString('utf8') : null;
    } catch {
      return null;
    }
  }

  private decideStep(p: WvProgress): WvStep {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT * FROM wrong_volume_books WHERE library_id = ? AND state IN ('answered', 'refused')
         LIMIT ${ROWS}`,
      )
      .all(this.key) as BookRow[];
    if (!rows.length) {
      this.flushIsbnAsks(p);
      // Amazon pages asked for their credits, ISBNs Natively pages name: read them, then judge
      // those books again.
      const asked = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state = 'asked'`,
          )
          .get(this.key) as { n: number }
      ).n;
      if (asked) {
        this.next(p, 'ask');
        return 'more';
      }
      this.tally(p);
      p.propose.total = p.verdicts.wrong ?? 0;
      this.next(p, 'propose');
      return 'more';
    }
    const a = this.deps.analysis;
    const set = db.prepare(
      `UPDATE wrong_volume_books SET state = 'judged', verdict = ?, record_title = ?, record_number = ?,
         why = ?, removals_json = ?, ids_json = ?, adds_json = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const toAsk = db.prepare(
      `UPDATE wrong_volume_books SET state = 'asked', request_id = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const t0 = performance.now();
    db.transaction(() => {
      for (const [i, r] of rows.entries()) {
        if (i > 0 && performance.now() - t0 > SLICE_MS) break;
        if (r.state === 'refused' && r.isbn !== '' && !openbdRead(db, r.isbn)) {
          p.decide.done++;
          set.run(
            'unknown',
            null,
            null,
            'openBD never answered',
            null,
            null,
            null,
            Date.now(),
            this.key,
            r.calibre_uuid,
          );
          continue;
        }
        const book = a.snapshotBook(this.lib, r.calibre_uuid);
        const j = this.judgeBook(
          r.calibre_uuid,
          r.isbn,
          r.title,
          r.series || null,
          r.book_number,
          book,
        );
        if (j.askPage && r.state !== 'refused') {
          // Its Amazon id's product page is read once (the credits decide it); a page that
          // can't be read leaves the id unproven.
          const q = this.deps.queue.enqueue(
            {
              site: 'amazon-dp',
              key: j.askPage,
              url: `https://www.amazon.co.jp/dp/${j.askPage}`,
              priority: WV_PRIORITY,
            },
            null,
          );
          if (q.state === 'queued' || q.state === 'leased') {
            toAsk.run(q.id, Date.now(), this.key, r.calibre_uuid);
            continue;
          }
        }
        if (j.askIsbn && r.state !== 'refused') {
          // Waits for the ISBN its Natively page names: asked with the others (flushIsbnAsks).
          this.pendingIsbns.set(r.calibre_uuid, j.askIsbn);
          toAsk.run(null, Date.now(), this.key, r.calibre_uuid);
          continue;
        }
        p.decide.done++;
        set.run(
          j.verdict,
          j.recordTitle,
          j.recordNumber,
          j.why,
          j.removals ? JSON.stringify(j.removals) : null,
          Object.keys(j.ids).length ? JSON.stringify(j.ids) : null,
          j.adds ? JSON.stringify(j.adds) : null,
          Date.now(),
          this.key,
          r.calibre_uuid,
        );
      }
    })();
    if (this.pendingIsbns.size >= OPENBD_BATCH) this.flushIsbnAsks(p);
    return 'more';
  }

  /**
   * The ISBNs Natively pages name, gathered across decide's steps and asked in requests of up
   * to OPENBD_BATCH (a request per step had made 722 tiny ones in the rehearsal of 2026-11-30);
   * each asked once a run (an ISBN that can't be read leaves the Natively id judged by Natively
   * alone). Rows still waiting with no request (gathered before a restart) are judged again.
   */
  private flushIsbnAsks(p: WvProgress): void {
    const db = this.db;
    const pending = [...this.pendingIsbns];
    this.pendingIsbns.clear();
    const setReq = db.prepare(
      `UPDATE wrong_volume_books SET request_id = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ? AND state = 'asked'`,
    );
    const back = db.prepare(
      `UPDATE wrong_volume_books SET state = 'answered', updated_at = ? WHERE library_id = ? AND calibre_uuid = ? AND state = 'asked'`,
    );
    db.transaction(() => {
      for (let i = 0; i < pending.length; i += OPENBD_BATCH) {
        const part = pending.slice(i, i + OPENBD_BATCH);
        for (const [, isbn] of part) this.askedIsbns.add(isbn);
        const q = this.deps.queue.enqueue(
          openbdRequest(
            part.map(([, isbn]) => isbn),
            WV_PRIORITY,
          ),
          null,
        );
        if (q.state === 'queued' || q.state === 'leased') {
          for (const [uuid] of part) setReq.run(q.id, Date.now(), this.key, uuid);
          p.ask.requests++;
        } else {
          if (q.state === 'done') absorbOpenbd(db, this.deps.queue, q.id);
          for (const [uuid] of part) back.run(Date.now(), this.key, uuid);
        }
      }
      // Waiting with no request: gathered before a restart.
      db.prepare(
        `UPDATE wrong_volume_books SET state = 'answered', updated_at = ?
         WHERE library_id = ? AND state = 'asked' AND request_id IS NULL`,
      ).run(Date.now(), this.key);
    })();
  }

  private tally(p: WvProgress): void {
    const v: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT verdict, COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state = 'judged' GROUP BY verdict`,
      )
      .all(this.key) as { verdict: string; n: number }[])
      v[r.verdict] = r.n;
    p.verdicts = v;
    const k: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT removals_json FROM wrong_volume_books INDEXED BY wrong_volume_books_verdict
         WHERE library_id = ? AND verdict = 'wrong'`,
      )
      .all(this.key) as { removals_json: string | null }[])
      for (const key of Object.keys(JSON.parse(r.removals_json ?? '{}')))
        k[key] = (k[key] ?? 0) + 1;
    p.removals = k;
  }

  // ------------------------------------------------------------ propose

  /**
   * The book's identifiers change under the pass's analysis id, from the reader's current
   * snapshot: the ISBN judged again from the book's title and series now (a book renamed since,
   * or holding another ISBN now, is left alone), the keys it loses while it still holds those
   * values. Held while another identifiers change of the book is open; never made for a book
   * whose identifiers are the user's, nor after the user undid one of this pass's.
   */
  proposeOne(
    run: number,
    uuid: string,
  ): 'proposed' | 'held' | 'nothing' | 'yours' | 'undone' | 'changed' | 'gone' | 'written' {
    const db = this.db;
    const lib = this.lib;
    const row = db
      .prepare(`SELECT * FROM wrong_volume_books WHERE library_id = ? AND calibre_uuid = ?`)
      .get(this.key, uuid) as BookRow | undefined;
    const book = this.deps.analysis.snapshotBook(lib, uuid);
    const aid = this.aid(run);
    const rows = db
      .prepare(
        `SELECT id, state, analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .all(lib, uuid) as { id: number; state: string; analysis_id: string | null }[];
    const mine = rows.filter((r) => r.analysis_id === aid);
    const dropMine = () => {
      for (const m of mine)
        if (m.state === 'proposed')
          db.prepare(
            'DELETE FROM proposed_changes WHERE id = ? AND state = ? AND batch_id IS NULL',
          ).run(m.id, 'proposed');
    };
    if (!row || row.verdict !== 'wrong' || !book) {
      dropMine();
      return 'gone';
    }
    if (mine.some((m) => m.state === 'applied' || m.state === 'queued')) return 'written';
    const ours = (r: { analysis_id: string | null }) =>
      (r.analysis_id ?? '').startsWith(ANALYSIS_PREFIX);
    const setOutcome = db.prepare(
      'UPDATE wrong_volume_books SET proposed = ?, outcome = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?',
    );
    if (rows.some((r) => ours(r) && r.state === 'undone')) {
      dropMine();
      setOutcome.run(0, 'undone', Date.now(), this.key, uuid);
      return 'undone';
    }
    // Judged again from the book as it is now.
    const series = this.deps.analysis.calibreExtras(lib, book.calibreId)?.series ?? null;
    const now13 = isbn13Of(book.identifiers.isbn) ?? '';
    const again =
      now13 === row.isbn
        ? this.judgeBook(uuid, now13, book.title, series, bookNumber(book.title, series) ?? 0, book)
        : null;
    const sameRemovals = (x: Record<string, string> | null, y: Record<string, string>) =>
      !!x &&
      Object.keys(x).length === Object.keys(y).length &&
      Object.entries(x).every(([k, v]) => y[k] === v);
    if (
      !again ||
      again.verdict !== 'wrong' ||
      again.recordNumber !== row.record_number ||
      again.why !== row.why ||
      !sameRemovals(
        again.removals,
        JSON.parse(row.removals_json ?? '{}') as Record<string, string>,
      ) ||
      JSON.stringify(again.adds ?? {}) !== JSON.stringify(JSON.parse(row.adds_json ?? '{}'))
    ) {
      dropMine();
      setOutcome.run(0, 'changed', Date.now(), this.key, uuid);
      return 'changed';
    }
    const other = rows.some(
      (r) => r.analysis_id !== aid && (r.state === 'proposed' || r.state === 'queued'),
    );
    const { ids, removed } = idsWithout(
      book.identifiers,
      JSON.parse(row.removals_json ?? '{}') as Record<string, string>,
    );
    // D3: the book's own ISBN (RanobeDB's) in the removed one's place, only where none is left.
    const added: Record<string, string> = {};
    for (const [k, v] of Object.entries(
      JSON.parse(row.adds_json ?? '{}') as Record<string, string>,
    ))
      if (removed[k] !== undefined && ids[k] === undefined) {
        ids[k] = v;
        added[k] = v;
      }
    const now = Date.now();
    let out: 'proposed' | 'held' | 'nothing' | 'yours' = 'proposed';
    db.transaction(() => {
      dropMine();
      if (this.isYours(uuid)) out = 'yours';
      else if (!Object.keys(removed).length) out = 'nothing';
      else if (other) out = 'held';
      if (out !== 'proposed') {
        setOutcome.run(0, out, now, this.key, uuid);
        return;
      }
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'wrong-volume', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        lib,
        book.calibreId,
        uuid,
        JSON.stringify(book.identifiers),
        JSON.stringify(ids),
        JSON.stringify({
          removed,
          ...(Object.keys(added).length ? { added } : {}),
          record: row.record_title,
          recordNumber: row.record_number,
          bookNumber: row.book_number,
          why: row.why,
          ids: row.ids_json ? (JSON.parse(row.ids_json) as Record<string, WvIdView>) : undefined,
        }),
        aid,
        now,
        now,
      );
      setOutcome.run(1, 'proposed', now, this.key, uuid);
    })();
    return out;
  }

  private proposeChunk(p: WvProgress): boolean {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM wrong_volume_books INDEXED BY wrong_volume_books_verdict
         WHERE library_id = ? AND verdict = 'wrong' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT ${ROWS}`,
      )
      .all(this.key, p.cursor) as { calibre_uuid: string }[];
    if (p.cursor === '')
      p.propose = {
        done: 0,
        total: p.verdicts.wrong ?? 0,
        proposed: 0,
        held: 0,
        nothing: 0,
        yours: 0,
        undone: 0,
        changed: 0,
      };
    if (!rows.length) return false;
    const t0 = performance.now();
    this.db.transaction(() => {
      for (const [i, r] of rows.entries()) {
        if (i > 0 && performance.now() - t0 > SLICE_MS) break;
        p.cursor = r.calibre_uuid;
        p.propose.done++;
        const o = this.proposeOne(p.run, r.calibre_uuid);
        if (o !== 'gone' && o !== 'written') p.propose[o]++;
      }
    })();
    return true;
  }

  private proposeStep(p: WvProgress): WvStep {
    if (this.proposeChunk(p)) return 'more';
    p.propose.restored = this.restore(p.run);
    const any = p.propose.proposed + p.propose.restored > 0;
    // The daily pass has no spot check of its own: On (the card On under approved rules) writes,
    // Preview leaves its changes listed.
    if (this.scoped) this.next(p, any && this.state().mode === 'on' ? 'write' : 'done');
    else {
      this.next(p, any ? 'spot' : 'done');
      // An On card whose look under today's rules left nothing: the rules are the approved ones.
      if (this.state().mode === 'on' && wvEmptyLook(p, this.spotCounts().size)) {
        this.approve();
        this.deps.log?.('Ids of another volume: the look listed nothing; its rules are approved');
      }
    }
    return 'more';
  }

  /**
   * ISBNs this pass took off (any run) that the rules now judge the book's own, proposed back:
   * run 2 took off the novels' own ISBNs of 小説 機動戦士ガンダム 水星の魔女 and 小説 暁のヨナ,
   * printed under comic labels (the rehearsal of 2026-11-30). Only while the book holds no ISBN,
   * its record is read and is neither another volume nor the other kind (proven or by its label),
   * no other book holds it, the identifiers are not yours and no other change of them is open; a
   * change the user undid is never made again. Each is a row with outcome 'restore' (verdict
   * right) and an identifiers proposal under this run's analysis id. Returns how many.
   */
  restore(run: number): number {
    const db = this.db;
    const lib = this.lib;
    const a = this.deps.analysis;
    const aid = this.aid(run);
    const taken = db
      .prepare(
        `SELECT calibre_uuid AS u, json_extract(evidence_json, '$.removed.isbn') AS isbn, MAX(id) AS id
         FROM proposed_changes WHERE stage = 4 AND library_id = ? AND field = 'identifiers'
           AND analysis_id LIKE '${ANALYSIS_PREFIX}%' AND state = 'applied'
           AND json_extract(evidence_json, '$.removed.isbn') IS NOT NULL
         GROUP BY calibre_uuid, isbn`,
      )
      .all(lib) as { u: string; isbn: string; id: number }[];
    const scope = this.scoped ? new Set(this.state().progress.scope ?? []) : null;
    // Made again from the start each time (from the book as it is now).
    db.transaction(() => {
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND library_id = ? AND field = 'identifiers'
           AND analysis_id = ? AND state = 'proposed' AND batch_id IS NULL
           AND json_extract(evidence_json, '$.restored') = 1`,
      ).run(lib, aid);
      db.prepare(
        `UPDATE wrong_volume_books SET proposed = 0 WHERE library_id = ? AND outcome = 'restore'`,
      ).run(this.key);
    })();
    let n = 0;
    const held = typeof a.heldElsewhere === 'function' ? a.heldElsewhere.bind(a) : null;
    for (const t of taken) {
      if (scope && !scope.has(t.u)) continue;
      const book = a.snapshotBook(lib, t.u);
      if (!book || book.identifiers.isbn) continue;
      const isbn = isbn13Of(t.isbn);
      if (!isbn) continue;
      const rec = openbdRecord(db, isbn);
      if (!rec) continue;
      const series = a.calibreExtras(lib, book.calibreId)?.series ?? null;
      const j = this.misfit(t.u, book.title, series, book, rec);
      if (j.verdict === 'wrong' || j.unproven) continue;
      // Rules 2: an ISBN taken off as another volume's (by its record's number, D3's RanobeDB
      // entry included) goes back only when its record IS the book's volume. "Can't tell" or
      // "the same kind of edition" is no reason: a Look again after D3's write proposed back 17
      // other volumes' ISBNs (the proof run of 2026-12-13).
      const byNumber = (
        db
          .prepare(
            `SELECT json_extract(evidence_json, '$.recordNumber') AS n FROM proposed_changes WHERE id = ?`,
          )
          .get(t.id) as { n: number | null } | undefined
      )?.n;
      if (
        byNumber !== null &&
        byNumber !== undefined &&
        judgeIsbn({ title: book.title, series, chars: this.charsOf(t.u) }, rec).verdict !== 'right'
      )
        continue;
      const rows = db
        .prepare(
          `SELECT id, state, analysis_id, json_extract(evidence_json, '$.restored') AS restored
           FROM proposed_changes INDEXED BY proposed_changes_book
           WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
        )
        .all(lib, t.u) as {
        id: number;
        state: string;
        analysis_id: string | null;
        restored: number | null;
      }[];
      // A put-back undone, or already written: never again.
      if (rows.some((r) => r.restored && (r.state === 'undone' || r.state === 'applied'))) continue;
      const mineOpen = rows.filter(
        (r) => r.analysis_id === aid && r.restored && r.state === 'proposed',
      );
      const other = rows.some(
        (r) =>
          !(r.analysis_id === aid && r.restored) &&
          (r.state === 'proposed' || r.state === 'queued'),
      );
      if (other || this.isYours(t.u) || held?.(lib, t.u)('isbn', isbn)) continue;
      const now = Date.now();
      db.transaction(() => {
        for (const m of mineOpen)
          db.prepare(
            "DELETE FROM proposed_changes WHERE id = ? AND state = 'proposed' AND batch_id IS NULL",
          ).run(m.id);
        db.prepare(
          `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
             evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
           VALUES (4, ?, ?, ?, 'identifiers', ?, ?, 'wrong-volume', ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
        ).run(
          lib,
          book.calibreId,
          t.u,
          JSON.stringify(book.identifiers),
          JSON.stringify({ ...book.identifiers, isbn }),
          JSON.stringify({ added: { isbn }, restored: 1, record: rec.title, why: j.why }),
          aid,
          now,
          now,
        );
        db.prepare(
          `INSERT OR REPLACE INTO wrong_volume_books (library_id, calibre_uuid, calibre_id, isbn, title, series,
             book_number, state, verdict, record_title, why, proposed, outcome, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'judged', 'right', ?, ?, 1, 'restore', ?)`,
        ).run(
          this.key,
          t.u,
          book.calibreId,
          isbn,
          book.title,
          series ?? '',
          bookNumber(book.title, series) ?? 0,
          rec.title,
          `put back: ${j.why}`,
          now,
        );
      })();
      n++;
    }
    if (n) this.deps.log?.(`Ids of another volume: ${n} ISBN(s) this pass took off put back`);
    return n;
  }

  // ------------------------------------------------------------ the spot check

  private spotStep(st: WvState, p: WvProgress): WvStep {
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

  /** Draws the spot check's removals from those proposed, across the kinds. */
  drawSpot(p: WvProgress): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT calibre_uuid, removals_json FROM wrong_volume_books INDEXED BY wrong_volume_books_verdict
         WHERE library_id = ? AND verdict = 'wrong' AND proposed = 1`,
      )
      .all(this.key) as { calibre_uuid: string; removals_json: string | null }[];
    const by: Record<string, { uuid: string; key: string }[]> = {};
    for (const r of rows)
      for (const key of Object.keys(JSON.parse(r.removals_json ?? '{}')))
        (by[key] ??= []).push({ uuid: r.calibre_uuid, key });
    const shares = sidSpotShares(
      Object.fromEntries(Object.entries(by).map(([s, v]) => [s, v.length])),
      WV_SPOT_SIZE,
    );
    const put = db.prepare(
      `INSERT OR REPLACE INTO wrong_volume_spot (library_id, calibre_uuid, key, position, verdict, decided_at)
       VALUES (?, ?, ?, ?, NULL, NULL)`,
    );
    // Every ISBN put back is checked too (there are few).
    const restores = db
      .prepare(
        `SELECT calibre_uuid FROM wrong_volume_books WHERE library_id = ? AND outcome = 'restore' AND proposed = 1
         ORDER BY calibre_uuid`,
      )
      .all(this.key) as { calibre_uuid: string }[];
    let pos = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM wrong_volume_spot WHERE library_id = ?').run(this.key);
      for (const r of restores) put.run(this.key, r.calibre_uuid, 'restore', pos++);
      for (const s of Object.keys(by).sort()) {
        const pick = by[s]
          .map((x) => ({ x, k: wvSpotOrderKey(p.run, x.uuid, x.key) }))
          .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
          .slice(0, shares[s] ?? 0);
        for (const { x } of pick) put.run(this.key, x.uuid, x.key, pos++);
      }
    })();
    p.spot.drawnAt = Date.now();
    p.spot.size = pos;
    this.deps.log?.(`Ids of another volume: the spot check is ready (${pos} removals)`);
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare(
        'SELECT verdict, COUNT(*) AS n FROM wrong_volume_spot WHERE library_id = ? GROUP BY verdict',
      )
      .all(this.key) as { verdict: string | null; n: number }[];
    const n = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const size = rows.reduce((a, r) => a + r.n, 0);
    return { size, right: n('right'), wrong: n('wrong'), open: n(null) };
  }

  /** Every removal of the spot check marked and none wrong. */
  spotPassed(): boolean {
    const c = this.spotCounts();
    return c.size > 0 && c.open === 0 && c.wrong <= WV_SPOT_MAX_WRONG;
  }

  setVerdict(uuid: string, key: string, verdict: 'right' | 'wrong' | null): void {
    const st = this.state();
    if (st.progress.phase === 'write' || st.progress.phase === 'done')
      throw new Error('The spot check is closed: its removals are being written or were written');
    const r = this.db
      .prepare(
        'UPDATE wrong_volume_spot SET verdict = ?, decided_at = ? WHERE library_id = ? AND calibre_uuid = ? AND key = ?',
      )
      .run(verdict, verdict ? Date.now() : null, this.key, uuid, key);
    if (r.changes === 0) throw new Error('Not one of the spot check’s removals');
    if (st.mode === 'on' && !this.spotPassed()) this.setMode('analyse');
  }

  // ------------------------------------------------------------ writing (On)

  private async writeStep(st: WvState, p: WvProgress): Promise<WvStep> {
    if (st.mode !== 'on') return 'idle';
    if (!p.write.rebuilt) {
      if (this.proposeChunk(p)) return 'more';
      p.propose.restored = this.restore(p.run);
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
      this.deps.log?.(`Ids of another volume: batch ${r.batch.id} planned`);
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
   * The daily pass for a new-arrivals run: the run's books (and those it listed before and never
   * wrote) judged as the whole-library run judges them, then written (`write`: the card is On
   * and today's rules are the approved ones) or left listed. Returns why the run must wait, or
   * null when this run's part is done.
   */
  async forRun(run: number, uuids: string[], write: boolean): Promise<string | null> {
    if (!this.scoped) throw new Error('forRun is the daily pass’s');
    const st = this.state();
    if (st.progress.run !== run || !st.progress.scope) {
      if (st.progress.phase === 'write' && st.progress.scope)
        return 'An earlier run’s id removals are being written';
      // Books it listed before and never wrote are judged again with this run's.
      const listed = (
        this.db
          .prepare(
            `SELECT DISTINCT calibre_uuid AS u FROM proposed_changes
             WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
               AND analysis_id LIKE '${NEW_PREFIX}%' AND state = 'proposed' AND batch_id IS NULL`,
          )
          .all(this.lib) as { u: string }[]
      ).map((r) => r.u);
      // Books openBD never answered for last time are asked again (never left unjudged for good
      // because openBD was down that day).
      const unanswered = (
        this.db
          .prepare(
            `SELECT calibre_uuid AS u FROM wrong_volume_books
             WHERE library_id = ? AND verdict = 'unknown' AND why = 'openBD never answered'`,
          )
          .all(this.key) as { u: string }[]
      ).map((r) => r.u);
      const fresh = emptyWvProgress(run, this.lib);
      fresh.scope = [...new Set([...uuids, ...listed, ...unanswered])].sort();
      this.startRun(fresh);
    }
    const mode: WvMode = write ? 'on' : 'analyse';
    if (this.state().mode !== mode)
      this.db
        .prepare('UPDATE wrong_volume_state SET mode = ?, updated_at = ? WHERE library_id = ?')
        .run(mode, Date.now(), this.key);
    const t0 = performance.now();
    for (;;) {
      const r = await this.step();
      const p = this.state().progress;
      if (p.phase === 'done') return null;
      if (r === 'wait')
        return p.phase === 'write'
          ? (p.write.waiting ?? 'Writing the id removals')
          : 'Waiting for the ids’ own records (openBD, Amazon)';
      if (r === 'idle') return null;
      // A slice of the run's turn: the run's loop comes back for the rest.
      if (performance.now() - t0 > 200) return ID_PASS_MORE;
    }
  }

  /** The daily pass as the card shows it: its last run and what it listed or wrote. */
  daily(): {
    run: number | null;
    phase: WvPhase;
    books: number;
    listed: number;
    written: number;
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
      waiting: p.phase === 'write' ? p.write.waiting : null,
    };
  }

  // ------------------------------------------------------------ the page

  private viewOf(r: BookRow): WvRemovalView {
    return {
      uuid: r.calibre_uuid,
      calibreId: r.calibre_id,
      title: r.title,
      series: r.series,
      bookNumber: r.book_number,
      isbn: r.isbn,
      recordTitle: r.record_title,
      recordNumber: r.record_number,
      why: r.why,
      removals: JSON.parse(r.removals_json ?? '{}') as Record<string, string>,
      adds: JSON.parse(r.adds_json ?? '{}') as Record<string, string>,
      ids: JSON.parse(r.ids_json ?? '{}') as Record<string, WvIdView>,
      outcome: r.outcome,
    };
  }

  /** The removals (verdict wrong) or the books left as they are, a page at a time. */
  list(wrong: boolean, offset: number, limit: number): { total: number; items: WvRemovalView[] } {
    const where = `library_id = ? AND state = 'judged' AND verdict = '${wrong ? 'wrong' : 'unknown'}'${found.book('calibre_uuid')}`;
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM wrong_volume_books WHERE ${where}`)
        .get(this.key) as {
        n: number;
      }
    ).n;
    const items = (
      listDb(this.db)
        .prepare(
          `SELECT * FROM wrong_volume_books WHERE ${where} ORDER BY series, book_number, calibre_uuid LIMIT ? OFFSET ?`,
        )
        .all(this.key, limit, offset) as BookRow[]
    ).map((r) => this.viewOf(r));
    return { total, items };
  }

  listSpot(): { key: string; verdict: 'right' | 'wrong' | null; book: WvRemovalView }[] {
    const rows = this.db
      .prepare(
        `SELECT s.key AS spot_key, s.verdict AS spot_verdict, b.* FROM wrong_volume_spot s
         JOIN wrong_volume_books b ON b.library_id = s.library_id AND b.calibre_uuid = s.calibre_uuid
         WHERE s.library_id = ? ORDER BY s.position`,
      )
      .all(this.key) as (BookRow & { spot_key: string; spot_verdict: 'right' | 'wrong' | null })[];
    return rows.map((r) => ({ key: r.spot_key, verdict: r.spot_verdict, book: this.viewOf(r) }));
  }

  /** The pass's proposals by state (written, still to write, set aside). */
  proposalCounts(run: number): Record<string, number> {
    return proposalCountsByState(this.db, {
      library: this.lib,
      stage: 4,
      analysis: this.aid(run),
      fields: ['identifiers'],
      states: ['proposed', 'queued', 'applied', 'skipped', 'undone'],
    });
  }

  /** The card: mode, phase, its bar, the counts and the spot check. */
  status(now = Date.now()): unknown {
    const st = this.state();
    const p = st.progress;
    const proposals = this.proposalCounts(p.run);
    const open =
      p.phase === 'ask'
        ? (
            this.db
              .prepare(
                `SELECT COUNT(*) AS n FROM wrong_volume_books WHERE library_id = ? AND state IN ('open', 'asked')`,
              )
              .get(this.key) as { n: number }
          ).n
        : 0;
    return {
      mode: st.mode,
      progress: p,
      bar: wvBar(p, now, {
        written: (proposals.applied ?? 0) + (proposals.skipped ?? 0),
        toWrite: (proposals.proposed ?? 0) + (proposals.queued ?? 0),
        askOpen: open,
      }),
      proposals,
      spot: { ...this.spotCounts(), passed: this.spotPassed() },
      emptyLook: this.emptyLook(),
      spotSize: WV_SPOT_SIZE,
      rules: { version: WV_RULES_VERSION, approved: this.approvedRules() },
    };
  }
}

/** An empty look of this card: an ISBN it puts back is a change it lists, as a removal is. */
function wvEmptyLook(p: WvProgress, spotSize: number): boolean {
  return isEmptyLook(
    {
      ...p,
      propose: { ...p.propose, proposed: p.propose.proposed + (p.propose.restored ?? 0) },
    },
    WV_RULES_VERSION,
    spotSize,
  );
}

// ---------------------------------------------------------------- the card's bar

export interface WvBar {
  phase: WvPhase;
  done: number;
  total: number | null;
  /** The time left; null until there is something to measure from. */
  leftMs: number | null;
}

const MIN_MEASURED = 50;

/** The phase's bar and time left, at the pace this phase has had since it started. */
export function wvBar(
  p: WvProgress,
  now: number,
  w: { written: number; toWrite: number; askOpen: number },
): WvBar {
  const rate = (done: number, total: number): number | null => {
    const ms = now - (p.phaseStartedAt ?? now);
    if (total <= done) return 0;
    if (done < MIN_MEASURED || ms <= 0) return null;
    return Math.round(((total - done) * ms) / done);
  };
  const bar = (done: number, total: number): WvBar => ({
    phase: p.phase,
    done,
    total: total || null,
    leftMs: total ? rate(done, total) : null,
  });
  switch (p.phase) {
    case 'select':
      return bar(p.select.books, p.select.total);
    case 'ask':
      return bar(Math.max(0, p.ask.total - w.askOpen), p.ask.total);
    case 'decide':
      return bar(p.decide.done, p.decide.total);
    case 'propose':
      return bar(p.propose.done, p.propose.total);
    case 'write': {
      const total = w.written + w.toWrite;
      return { phase: p.phase, done: w.written, total: total || null, leftMs: null };
    }
    default:
      return { phase: p.phase, done: 0, total: null, leftMs: null };
  }
}
