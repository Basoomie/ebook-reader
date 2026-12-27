/**
 * More Bookmeter coverage, step 2 (design `bookmeter-coverage.md`, "Decided after the measuring";
 * plan approved by the user 2026-11-23): one pass over stage 4's stored Bookmeter answers for the
 * books without a match, with its own Off / Preview / On (bookmeter_more_state, cleanup.db v30).
 *
 * Phases, in the design's order, each resumable (cursors and rows in cleanup.db):
 *   match   the stored search answer read again from the fetch cache (whole titles from the
 *           cover's alt text) and decided by acceptBookmeter (today's checks, then the chosen
 *           rules); a book whose closest result fails one check waits for the AI check, a book
 *           with no results for the second search (bonus stories and omnibus editions left out).
 *           Today's matches are kept: books with one are never looked at.
 *   ai      Haiku AND Luna asked whether the closest result is the same book (step 1's prompt
 *           bm-near-1, through the shared AI runner and the monthly limit); both yes = a match.
 *   second  Q1 (the title without its subtitle) when it differs from the first query, then Q2
 *           (Q1 with the first author in Bookmeter's author field) when Q1 found no match;
 *           decided by acceptBookmeter only (user: no AI check for these).
 *   stores  every new match's store list (the shared stores:<id> key: one fetched before is free).
 *   propose one identifiers proposal per book: stage 4's own add-only keys (bookmeter, isbn,
 *           rakuten, honto, ebookjapan, unext, bookwalker when none, natively by ISBN) under this
 *           pass's analysis id, so stage 4's own On never plans them.
 *   spot    50 books drawn in proportion to what each source adds; the user marks each one.
 *   write   On only, after the spot check passed (at most 1 wrong): the proposals made again from
 *           the reader's current snapshot, then written through stage 4's batches (Undo per batch).
 *
 * The daily pass (one pipeline P2, scoped) has one more phase, proof, after match: a near miss
 * whose listings' own store lists prove it by bookmeter-proof.ts's two-proof rule is a match
 * without the AI check, and only those are written (phase write, while the card is On and the
 * rule's version is the approved one); every other match is listed.
 *
 * "Look again from the start" (`again()`, 2026-12-23): the whole library, the daily pass's way
 * (phase proof, and only what the daily pass would write is proposed), then its own spot check.
 *
 * The pass's requests go in at priority -1 (the daily new arrivals' searches never wait behind
 * them) and at Bookmeter's own pace (the queue's site settings). Its waiters are its own
 * (bookmeter_more_waiters; stage 4's lookups take every ready row of fetch_waiters). Work is done
 * in slices of about 25 ms, so the server is never held.
 */
import type Database from 'better-sqlite3';
import { proposalCountsByState } from '../proposal-counts';
import { createHash } from 'crypto';
import type { AiCounts, AiItem, AiRunner } from '../../ai/runner';
import { runSpend } from '../../ai/spend';
import type { AiStageSpec } from '../../ai/types';
import { waitIsNote, waitNeedsUser, waitText, type AiWait } from '../../ai/waits';
import { getSettings } from '../settings';
import { loadGold, mapLabeledIds } from '../stage2-gate';
import type { Stage2Batches } from '../stage2-batches';
import { getStage } from '../stages';
import { nfkc } from '../title-rules';
import type { Stage2Book } from '../stage2-snapshot';
import { isEmptyLook } from '../pipeline/empty-look';
import {
  bookmeterAnswers,
  oneTimePassesDone,
  type BookmeterFacts,
  type Stage4Analysis,
} from './analysis';
import {
  BM_PROOF_APPROVED_VERSION,
  BM_PROOF_RULES_VERSION,
  candidatesOf,
  holdsComparableId,
  proofReason,
  proveMatch,
  sameBookInput,
  type ProofCandidate,
  compareIds,
  isbn13Of,
  type ProofKind,
} from './bookmeter-proof';
import { pagesFar, pagesUnknown, type FilePictures } from './bookmeter-pages';
import { plainMatch } from './bookmeter-plain';
import { isbnAlone, otherRelease } from './bookmeter-release';
import { listingEdition } from './listing-edition';
import { chosenDecision, judge, mainTitle, type Check, type Gold } from './bookmeter-rules';
import type { FetchQueue } from './queue';
import {
  BOOKMETER_AUTHOR_LIST_KEY,
  BOOKMETER_PAGE_SIZE,
  BOOKMETER_SEARCH_KEY,
  acceptBookmeter,
  bookmeterAuthorPage,
  bookmeterSearchUrl,
  bookmeterStoresUrl,
  editionNotes,
  parseBookmeterSearch,
  parseBookmeterStores,
  type BookmeterHit,
  type StoreIds,
} from './store-links';
import { found, listDb } from '../list-search';

export const BM_PHASES = [
  'match',
  'proof',
  'ai',
  'second',
  'stores',
  'propose',
  'spot',
  'write',
  'done',
] as const;
export type BmPhase = (typeof BM_PHASES)[number];
export type BmMode = 'off' | 'analyse' | 'on';
export type BmSource = 'rules' | 'ai' | 'second';

/** The spot check's size and its bar (design: 50 books, at most 1 wrong). */
export const SPOT_SIZE = 50;
/** How long a series' answer "one of its matches is far" is kept before it is read again. */
const FAR_SERIES_MS = 30_000;
export const SPOT_MAX_WRONG = 1;
/**
 * The pass's requests wait behind everything else in the queue (the daily new arrivals' first):
 * labeled books' at -1, the others' at -2.
 */
export const BM_PRIORITY = -1;
/** Work per slice before the server gets the event loop back (lesson 3: never hold it). */
const SLICE_MS = 25;
const STAGE_KEY = 'bookmeter-near';

/** The analysis id of the pass's proposals (stage 4's planner takes them by it). */
export function bookmeterAnalysisId(run: number): string {
  return `bookmeter-more:${run}`;
}

/**
 * One pipeline P2, the daily pass: the card's own match, AI check, second search and store lists
 * over the books the daily new-arrivals run hands it. It lists what it finds and writes nothing:
 * its rows live in the card's tables under <library>#new, it makes no proposed change (so no other
 * step ever waits for it), and its AI questions are counted under its own run id.
 */
export const BM_NEW_KEY = '#new';
export function bookmeterNewRunId(run: number): string {
  return `bookmeter-more:new:${run}`;
}
/** What the card shows of the daily pass. */
export interface BmDaily {
  /** The daily pass's own count of passes (null: none started yet). */
  run: number | null;
  phase: BmPhase | 'idle';
  /** Books of the pass at work, and those waiting for the next one. */
  books: number;
  /**
   * Books the last finished pass looked at (the pass's own count, kept in its progress until
   * the next pass starts). Missing while a pass works or before the first one.
   */
  lastBooks?: number;
  queued: number;
  /** Books stage 4 has not finished with (taken up again by the next pass). */
  pending: number;
  /**
   * Matches listed, by where they came from. proof: the two-proof rule's; plain: the same-title
   * rule's (bookmeter-plain.ts; counted out of rules, ai and second). Both are written when On.
   */
  listed: { rules: number; ai: number; second: number; proof: number; plain: number };
  /** The matches written to Calibre by themselves (all daily passes). */
  written: number;
  /**
   * Matches the same-title rule takes that stay listed: two listed books match the one listing
   * (two copies of a volume), and one store record goes to one book only.
   */
  shared: number;
  /** Whether the matches that write by themselves are written now, and why not. */
  writes: 'on' | 'card-not-on' | 'rules-not-approved';
  /** Books looked at with no match. */
  none: number;
  costUsd: number;
  waiting: string | null;
  finishedAt: number | null;
}

// ---------------------------------------------------------------- the AI check (step 1's)

export interface NearEvidence {
  book: {
    title: string;
    fileTitle: string | null;
    calibreTitle: string;
    authors: string[];
    series: string | null;
    number: number | null;
  };
  result: { title: string; authors: string[]; pages: number | null };
  failedCheck: Check;
}

const NEAR_SYSTEM = `You compare a Japanese e-book in a personal library with one search result from Bookmeter (読書メーター), a Japanese book-cataloguing site, and decide whether the result is the same book: the same work AND the same volume AND the same edition (a different volume, a different book in the same series, a collection or omnibus, a different translation, a manga adaptation of a novel, or a special edition such as 大活字/新装版 that the library book is not, are all "no").
Bookmeter's titles usually end with the publisher's label in brackets, e.g. "(電撃文庫 す 9-5)" or "(GAノベル)"; the letters and numbers inside a label are a catalogue code, not a volume number. Bookmeter may list the illustrator or translator as authors, write a name with a space where the book has ・, or use an older kanji form of a name (國/国).
"failedCheck" says which of the automatic checks the result failed: title (the titles differ after cleaning), author (no author name in common), volume (the numbers in the titles differ) or edition (the result names an edition the book does not).
Answer "yes" only when you are confident it is the same book, "no" when it is not, and "unsure" otherwise. Give a short reason.`;

/**
 * The near-miss check exactly as measured in step 1 (scripts/bookmeter-coverage-ai.ts, prompt
 * bm-near-1): stage 4's two models; accepted only when both say yes.
 */
export const NEAR_SPEC: AiStageSpec<NearEvidence, 'primary' | 'secondary'> = {
  stage: STAGE_KEY,
  promptVersion: 'bm-near-1',
  tasks: { primary: 'stage4.primary', secondary: 'stage4.secondary' },
  system: NEAR_SYSTEM,
  userText: (e) => JSON.stringify(e),
  schema: {
    type: 'object',
    properties: {
      same_book: { type: 'string', enum: ['yes', 'no', 'unsure'] },
      reason: { type: 'string' },
    },
    required: ['same_book', 'reason'],
    additionalProperties: false,
  },
  schemaName: 'same_book',
  parseAnswer: (raw) => {
    const r = raw as { same_book?: unknown; reason?: unknown } | null;
    if (!r || !['yes', 'no', 'unsure'].includes(String(r.same_book))) return null;
    return { same_book: r.same_book, reason: typeof r.reason === 'string' ? r.reason : '' };
  },
  evidenceText: (e) => JSON.stringify(e),
};

/**
 * Near misses with several results that each fail only one check (user, 2026-11-23, after the
 * live Preview: shown only the closest, both models took 富士見ミステリー文庫's print edition of
 * Dクラッカーズ・ショートII for the 富士見ファンタジア文庫 e-book whose own entry was among the
 * results). Every such result is shown, with the book's own store titles (they name its label);
 * a match only when both models choose the same result.
 */
export interface NearMultiEvidence {
  book: NearEvidence['book'] & { storeTitles: string[] };
  results: {
    id: string;
    title: string;
    authors: string[];
    pages: number | null;
    failedCheck: Check;
  }[];
}

const NEAR_MULTI_SYSTEM = `You compare a Japanese e-book in a personal library with several search results from Bookmeter (読書メーター), a Japanese book-cataloguing site, and decide which result, if any, is the same book: the same work AND the same volume AND the same edition (a different volume, a different book in the same series, a collection or omnibus, a different translation, a manga adaptation of a novel, or a special edition such as 大活字/新装版 that the library book is not, are all not the same book).
"storeTitles" are the library book's own titles at e-book stores (Amazon, BOOK☆WALKER) when they were found; they usually name its label. A result in another label is another edition of the work (for example a print edition in 富士見ミステリー文庫 when the library book is the 富士見ファンタジア文庫 edition), so it is not the same book; prefer the result whose label agrees with the store titles.
Bookmeter's titles usually end with the publisher's label in brackets, e.g. "(電撃文庫 す 9-5)" or "(GAノベル)"; the letters and numbers inside a label are a catalogue code, not a volume number. Bookmeter may add the series name after the title, list the illustrator or translator as authors, write a name with a space where the book has ・, or use an older kanji form of a name (國/国).
Each result's "failedCheck" says which automatic check it failed: title (the titles differ after cleaning), author (no author name in common), volume (the numbers in the titles differ) or edition (the result names an edition the book does not).
Answer with the "id" of the one result that is the same book only when you are confident; "none" when no result is the same book; "unsure" otherwise. Give a short reason.`;

/** The candidates' check (prompt bm-near-2, its own queue key): both models choose one id. */
export const NEAR_MULTI_SPEC: AiStageSpec<NearMultiEvidence, 'primary' | 'secondary'> = {
  stage: 'bookmeter-near2',
  promptVersion: 'bm-near-2',
  tasks: { primary: 'stage4.primary', secondary: 'stage4.secondary' },
  system: NEAR_MULTI_SYSTEM,
  userText: (e) => JSON.stringify(e),
  schema: {
    type: 'object',
    properties: { match: { type: 'string' }, reason: { type: 'string' } },
    required: ['match', 'reason'],
    additionalProperties: false,
  },
  schemaName: 'bookmeter_match',
  parseAnswer: (raw) => {
    const r = raw as { match?: unknown; reason?: unknown } | null;
    if (!r || typeof r.match !== 'string' || r.match.trim() === '') return null;
    return { match: r.match.trim(), reason: typeof r.reason === 'string' ? r.reason : '' };
  },
  evidenceText: (e) => JSON.stringify(e),
};

/**
 * The near-miss rules' version: 2 = several one-check results go to NEAR_MULTI_SPEC. A Preview
 * finished before it asks those books again once (reaskStep).
 */
export const NEAR_VERSION = 2;
/**
 * The rules a match is listed by (2: never another edition's volume by its page count,
 * bookmeter-pages.ts). A Preview that listed its matches under an earlier version and has not
 * started writing lists them again: its spot check is drawn anew from what is still listed.
 */
export const LIST_RULES = 2;
const MULTI = 'several';
/**
 * The rules the daily pass's write step writes by (2: the same-title rule beside the two-proof
 * rule). A pass that finished its write step under an earlier version runs that step once more.
 */
export const DAILY_WRITE_RULES = 2;

/** What proposing one match came to (`cut`: another edition's volume, bookmeter-pages.ts). */
export type ProposeOutcome =
  | 'proposed'
  | 'held'
  | 'nothing'
  | 'yours'
  | 'gone'
  | 'written'
  | 'cut'
  | 'listed'
  | 'reviewed';

function tally(p: BmProgress, o: ProposeOutcome): void {
  if (o === 'proposed' || o === 'held' || o === 'nothing' || o === 'yours') p.propose[o]++;
  else if (o === 'cut') p.propose.otherCut = (p.propose.otherCut ?? 0) + 1;
  else if (o === 'listed') p.propose.listed = (p.propose.listed ?? 0) + 1;
  else if (o === 'reviewed') p.propose.reviewed = (p.propose.reviewed ?? 0) + 1;
}
/** A match the daily pass and a look again write: proven twice, or by the same-title rule. */
const SELF_WRITING = `(json_extract(hit_json, '$.proof') IS NOT NULL OR json_extract(hit_json, '$.plain') IS NOT NULL)`;
/** The same-title rule's matches (never one proven twice). */
const PLAIN_ONLY = `(json_extract(hit_json, '$.proof') IS NULL AND json_extract(hit_json, '$.plain') IS NOT NULL)`;
/** Phases after the AI check and before any write: a finished Preview there is asked again. */
const REASK_PHASES = new Set<string>(['second', 'stores', 'propose', 'spot']);

// ---------------------------------------------------------------- state

/** What a book's row remembers of its Bookmeter result. */
export interface BmHit {
  id: string;
  title: string;
  listTitle?: string;
  authors: string[];
  pages: number | null;
  /** acceptBookmeter's reason (a match) or the check the closest result failed (near). */
  reason?: string;
  /** The search it came from (second search: q1 / q2). */
  query?: 'stored' | 'q1' | 'q2';
  /** The ASIN stage 4 identified (Natively's lookup at proposing). */
  asin?: string | null;
  /** The daily pass's two-proof rule (bookmeter-proof.ts): the ids the store list agrees on. */
  proof?: ProofKind[];
  /** The daily pass's same-title rule (bookmeter-plain.ts) takes the match. */
  plain?: true;
  /** Why such a match is listed and not written (bookmeter-release.ts). */
  held?: string;
  /** Several results failing only one check: all of them (NEAR_MULTI_SPEC). */
  candidates?: (BookmeterHit & { failed: Check })[];
}

interface Rate {
  /** When the phase's measuring started and how much was done then. */
  at: number;
  done: number;
}

export interface BmProgress {
  run: number;
  libraryId: string | null;
  /**
   * The card's "Look again from the start" (`again()`). The whole library is looked at with the
   * daily pass's bar, not the first run's (1 wrong in 50): only a match proven twice or by the
   * same-title rule is proposed and written, every other one is listed; none of its spot check
   * may be wrong.
   */
  again?: true;
  phase: BmPhase;
  cursor: string;
  startedAt: number | null;
  phaseStartedAt: number | null;
  /** The books stage 4 proposed (the match phase's total). */
  books: number;
  counts: {
    looked: number;
    /** Books with a match before (kept), the user's store links, a bookmeter id already. */
    before: number;
    yours: number;
    hasId: number;
    /** A look again: books an earlier run or the daily pass wrote a match to (or it was undone). */
    earlier?: number;
    notSearched: number;
    /** Books without results left out of the second search (bonus stories, omnibus editions). */
    leftOut: number;
    rules: number;
    near: number;
    second: number;
    none: number;
  };
  ai: {
    askKey: string | null;
    items: number;
    accepted: number;
    notAccepted: number;
    wait: string | null;
    costUsd: number;
    rate: Rate | null;
  };
  second: { books: number; asked: number; found: number; rate: Rate | null; enqueued: boolean };
  stores: { asked: number; answered: number; failed: number; rate: Rate | null; enqueued: boolean };
  /**
   * `otherCut`: matches not listed because the listing is another edition's volume by its page
   * count (bookmeter-pages.ts). `listed`: a look again's matches that are listed, not written.
   * `reviewed`: stage 4 asked again and a review found that very listing not the book's, or has
   * not judged it yet (bookmeter-reask.ts).
   */
  propose: {
    proposed: number;
    held: number;
    nothing: number;
    yours: number;
    otherCut?: number;
    listed?: number;
    reviewed?: number;
  };
  spot: { drawnAt: number | null; size: number; notified: boolean };
  write: {
    rebuilt: boolean;
    batches: string[];
    waiting: string | null;
    finishedAt: number | null;
    /** The daily pass: DAILY_WRITE_RULES the step ran under, and whether it wrote or listed. */
    rules?: number;
    as?: BmDaily['writes'];
    /**
     * The daily pass: the listed matches were judged by the same-title rule. shared: matches the
     * rule takes that stay listed because two listed books match the one listing.
     */
    plain?: { done: boolean; marked: number; shared?: number };
  };
  labeled: { matches: number; flagged: { calibreId: number; why: string[] }[] } | null;
  /** Milliseconds of work per phase (the NAS timing). */
  times: Record<string, number>;
  finishedAt: number | null;
  /** NEAR_VERSION the near misses were decided with (missing = 1). */
  nearVersion?: number;
  /** LIST_RULES the matches were listed by (missing = 1). */
  listRules?: number;
  /** The one-time re-ask of a finished Preview's near misses (reaskStep). */
  reask?: { cursor: string; asked: number } | null;
  /** The daily pass: the library's books added since the card's own run were taken in once. */
  seeded?: boolean;
  /** The daily pass: its AI spending over every pass so far. */
  spentUsd?: number;
  /**
   * The proof phase (the daily pass, a look again): store lists asked and answered, near misses
   * it proved.
   */
  proof?: {
    enqueued: boolean;
    asked: number;
    answered: number;
    failed: number;
    proven: number;
    rate?: Rate | null;
  };
}

export function emptyBmProgress(run = 1, libraryId: string | null = null): BmProgress {
  return {
    run,
    libraryId,
    phase: 'match',
    cursor: '',
    startedAt: null,
    phaseStartedAt: null,
    books: 0,
    counts: {
      looked: 0,
      before: 0,
      yours: 0,
      hasId: 0,
      notSearched: 0,
      leftOut: 0,
      rules: 0,
      near: 0,
      second: 0,
      none: 0,
    },
    ai: {
      askKey: null,
      items: 0,
      accepted: 0,
      notAccepted: 0,
      wait: null,
      costUsd: 0,
      rate: null,
    },
    second: { books: 0, asked: 0, found: 0, rate: null, enqueued: false },
    stores: { asked: 0, answered: 0, failed: 0, rate: null, enqueued: false },
    propose: { proposed: 0, held: 0, nothing: 0, yours: 0 },
    spot: { drawnAt: null, size: 0, notified: false },
    write: { rebuilt: false, batches: [], waiting: null, finishedAt: null },
    labeled: null,
    times: {},
    finishedAt: null,
    nearVersion: NEAR_VERSION,
    listRules: LIST_RULES,
    reask: null,
  };
}

export interface BmState {
  libraryId: string | null;
  mode: BmMode;
  progress: BmProgress;
  pausedReason: string | null;
  pausedDetail: string | null;
  updatedAt: number;
}

export function getBmState(db: Database.Database, libraryId: string): BmState {
  db.prepare(
    `INSERT OR IGNORE INTO bookmeter_more_state (library_id, updated_at) VALUES (?, 0)`,
  ).run(libraryId);
  const r = db
    .prepare('SELECT * FROM bookmeter_more_state WHERE library_id = ?')
    .get(libraryId) as {
    library_id: string | null;
    mode: BmMode;
    progress_json: string;
    paused_reason: string | null;
    paused_detail: string | null;
    updated_at: number;
  };
  const stored = JSON.parse(r.progress_json) as Partial<BmProgress>;
  const base = emptyBmProgress();
  return {
    libraryId: r.library_id,
    mode: r.mode,
    // A run saved before NEAR_VERSION existed was decided with version 1 (not the default).
    progress: stored.phase
      ? {
          ...base,
          ...stored,
          nearVersion: stored.nearVersion ?? 1,
          listRules: stored.listRules ?? 1,
        }
      : base,
    pausedReason: r.paused_reason,
    pausedDetail: r.paused_detail,
    updatedAt: r.updated_at,
  };
}

function saveProgress(db: Database.Database, libraryId: string, p: BmProgress): void {
  db.prepare(
    `INSERT OR IGNORE INTO bookmeter_more_state (library_id, updated_at) VALUES (?, 0)`,
  ).run(libraryId);
  db.prepare(
    'UPDATE bookmeter_more_state SET progress_json = ?, updated_at = ? WHERE library_id = ?',
  ).run(JSON.stringify(p), Date.now(), libraryId);
}

function setPause(
  db: Database.Database,
  libraryId: string,
  reason: string | null,
  detail: string | null,
): void {
  db.prepare(
    'UPDATE bookmeter_more_state SET paused_reason = ?, paused_detail = ?, updated_at = ? WHERE library_id = ?',
  ).run(reason, detail, Date.now(), libraryId);
}

// ---------------------------------------------------------------- the spot check's draw

/**
 * How many of the spot check's books each source gets: in proportion to what it adds (largest
 * remainder), at least one from every source that added any. Pure.
 */
export function spotShares(
  adds: Partial<Record<BmSource, number>>,
  size = SPOT_SIZE,
): Record<BmSource, number> {
  const sources: BmSource[] = ['rules', 'ai', 'second'];
  const total = sources.reduce((a, s) => a + (adds[s] ?? 0), 0);
  const out: Record<BmSource, number> = { rules: 0, ai: 0, second: 0 };
  if (total === 0) return out;
  const n = Math.min(size, total);
  const exact = sources.map((s) => ({ s, x: ((adds[s] ?? 0) * n) / total }));
  for (const e of exact) out[e.s] = Math.floor(e.x);
  let left = n - sources.reduce((a, s) => a + out[s], 0);
  for (const e of [...exact].sort((a, b) => b.x - Math.floor(b.x) - (a.x - Math.floor(a.x)))) {
    if (left <= 0) break;
    if ((adds[e.s] ?? 0) > out[e.s]) {
      out[e.s]++;
      left--;
    }
  }
  // At least one from every source that added any (taken from the largest share).
  for (const s of sources) {
    if ((adds[s] ?? 0) > 0 && out[s] === 0) {
      const from = sources.filter((x) => x !== s).sort((a, b) => out[b] - out[a])[0];
      if (out[from] > 1) {
        out[from]--;
        out[s]++;
      }
    }
  }
  return out;
}

/** The draw's order: a fixed hash of the run and the book (the same 50 on every server). */
export function spotOrderKey(run: number, uuid: string): string {
  return createHash('sha256').update(`bookmeter-spot:${run}:${uuid}`).digest('hex');
}

// ---------------------------------------------------------------- the pass

export interface BookmeterMoreDeps {
  db: Database.Database;
  analysis: Stage4Analysis;
  queue: FetchQueue;
  runner: AiRunner;
  batches: Stage2Batches;
  /** The library the cleanup works on (null = none chosen). */
  targetLibrary: () => string | null;
  /** Stage 4's AI check is done (the pass reads its decisions' inputs only after it). */
  stage4Done: () => boolean;
  /** Why a write must wait now (a batch open, stages 1-3 writing, the safety checks), else null. */
  writeWait: (libraryId: string) => string | null;
  /** The labeled books' file (stage 4's gate), for the labeled line on the card. */
  referenceFile: () => string | null;
  /** The daily pass (one pipeline P2): see BM_NEW_KEY. */
  scoped?: boolean;
  log?: (m: string) => void;
}

export type BmStep = 'more' | 'wait' | 'idle';

export class BookmeterMore {
  /**
   * Manga part B: the library this pass works on (one instance per library). The key of its rows
   * in the card's tables: the library, or <library>#new for the daily pass.
   */
  private lib(): string {
    const l = this.deps.targetLibrary() ?? '';
    return this.scoped && l ? `${l}${BM_NEW_KEY}` : l;
  }

  private readonly db: Database.Database;
  private readonly scoped: boolean;
  /** Libraries whose backlog the daily pass looked for since the server started. */
  private readonly backlogLooked = new Set<string>();
  constructor(private readonly deps: BookmeterMoreDeps) {
    this.db = deps.db;
    this.scoped = deps.scoped === true;
  }

  /** The AI check's run id (the daily pass's questions are counted apart from the card's). */
  aiRunId(p: BmProgress = this.state().progress): string {
    if (this.scoped) return bookmeterNewRunId(p.run);
    // A look again's questions are counted per library (two libraries may look at once).
    return p.again ? `${bookmeterAnalysisId(p.run)}:${this.lib()}` : bookmeterAnalysisId(p.run);
  }

  state(): BmState {
    return getBmState(this.db, this.lib());
  }

  /** Off / Preview / On. On only after the spot check passed. */
  setMode(mode: BmMode): void {
    if (this.scoped) throw new Error('The daily pass follows its card');
    if (mode === 'on' && !this.spotPassed() && !this.emptyLook()) {
      const max = this.maxWrong();
      throw new Error(
        `On needs the spot check first: every one of the ${SPOT_SIZE} books marked, ${max ? `at most ${max}` : 'none'} wrong`,
      );
    }
    this.db
      .prepare(`INSERT OR IGNORE INTO bookmeter_more_state (library_id, updated_at) VALUES (?, 0)`)
      .run(this.lib());
    this.db
      .prepare('UPDATE bookmeter_more_state SET mode = ?, updated_at = ? WHERE library_id = ?')
      .run(mode, Date.now(), this.lib());
    this.deps.log?.(`More Bookmeter matches: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  /**
   * A look again that ended with nothing to write and nothing waiting behind another open change:
   * there is nothing to check, so it stands in for the spot check (pipeline/empty-look.ts).
   */
  emptyLook(): boolean {
    if (this.scoped) return false;
    const p = this.state().progress;
    return (
      p.again === true &&
      isEmptyLook(
        { phase: p.phase, rules: p.listRules, propose: p.propose },
        LIST_RULES,
        this.spotCounts().size,
      )
    );
  }

  /**
   * Looks at the whole library again, the books added since included. Refused while a run's
   * matches are being written. What was written stays; open proposals never written are removed
   * (the daily pass's too: this look covers its books). A book any earlier run or daily pass
   * wrote a match to, or whose match was undone, is left alone; the AI check's stored answers
   * are used again, only a question never answered is asked. See `BmProgress.again`.
   */
  again(): void {
    if (this.scoped) throw new Error('The daily pass runs with each new-arrivals run');
    const p = this.state().progress;
    if (p.phase === 'write') throw new Error('The links are being written: wait for that to end');
    const lib = this.lib();
    const fresh = emptyBmProgress(p.run + 1, lib || null);
    fresh.again = true;
    const db = this.db;
    db.transaction(() => {
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'identifiers' AND library_id = ?
           AND analysis_id LIKE 'bookmeter-more:%' AND state = 'proposed' AND batch_id IS NULL`,
      ).run(lib);
      db.prepare('DELETE FROM bookmeter_more_books WHERE library_id = ?').run(lib);
      db.prepare('DELETE FROM bookmeter_more_waiters WHERE library_id = ?').run(lib);
      db.prepare('DELETE FROM bookmeter_more_spot WHERE library_id = ?').run(lib);
      saveProgress(db, lib, fresh);
      // A pause of the earlier run's AI check says nothing about this one.
      if (this.state().pausedReason === 'ai') setPause(db, lib, null, null);
    })();
    this.farCache.clear();
    this.deps.log?.('More Bookmeter matches: looking again from the start');
  }

  /**
   * Any earlier run of the card, or its daily pass, wrote the book's match, is writing it, or it
   * was undone: the book is never proposed for again.
   */
  private wroteBefore(lib: string, uuid: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers'
           AND state IN ('applied', 'queued', 'undone') AND analysis_id LIKE 'bookmeter-more:%' LIMIT 1`,
      )
      .get(lib, uuid);
  }

  /** One step of the pass; 'idle' when there is nothing to do now. Never throws. */
  async step(shouldStop: () => boolean = () => false): Promise<BmStep> {
    const st = this.state();
    // The daily pass has no switch of its own: the service steps it while its card is not Off.
    if (!this.scoped && st.mode === 'off') return 'idle';
    const lib = this.deps.targetLibrary();
    if (!lib || !this.deps.stage4Done()) return 'idle';
    const p = st.progress;
    if (this.scoped) {
      // Between passes: the next one starts when a daily run handed over books.
      if (p.libraryId !== lib || p.phase === 'done') {
        if (this.startNext(lib, p)) return 'more';
        return this.writeAgain(lib, p) ? 'more' : 'idle';
      }
    } else if (p.libraryId !== lib) {
      // Another library: start over for it (its own books).
      const fresh = emptyBmProgress(p.run + (p.libraryId ? 1 : 0), lib);
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM bookmeter_more_books WHERE library_id = ?').run(lib);
        this.db.prepare('DELETE FROM bookmeter_more_waiters WHERE library_id = ?').run(lib);
        this.db.prepare('DELETE FROM bookmeter_more_spot WHERE library_id = ?').run(lib);
        saveProgress(this.db, this.lib(), fresh);
      })();
      return 'more';
    }
    if (p.phase === 'done') return 'idle';
    if (!this.scoped && p.phase === 'spot' && (p.listRules ?? 1) < LIST_RULES) {
      // Listed under earlier rules and nothing written yet: listed again, the spot check anew.
      this.db.prepare('DELETE FROM bookmeter_more_spot WHERE library_id = ?').run(this.lib());
      p.spot = { drawnAt: null, size: 0, notified: false };
      this.next(p, 'propose');
      this.deps.log?.('More Bookmeter matches: the matches are listed again under the new rules');
    }
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    const t = performance.now();
    let r: BmStep;
    try {
      r =
        (p.nearVersion ?? 1) < NEAR_VERSION && REASK_PHASES.has(p.phase)
          ? this.reaskStep(p, lib)
          : await this.phaseStep(st, p, lib, shouldStop);
    } finally {
      p.times[p.phase] = (p.times[p.phase] ?? 0) + (performance.now() - t);
      saveProgress(this.db, this.lib(), p);
    }
    return r;
  }

  private next(p: BmProgress, phase: BmPhase): void {
    this.deps.log?.(`More Bookmeter matches: ${p.phase} done; ${phase} next`);
    p.phase = phase;
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    if (phase === 'done') p.finishedAt = Date.now();
  }

  private async phaseStep(
    st: BmState,
    p: BmProgress,
    lib: string,
    shouldStop: () => boolean,
  ): Promise<BmStep> {
    switch (p.phase) {
      case 'match':
        return this.matchStep(p, lib);
      case 'proof':
        return this.proofStep(p, lib);
      case 'ai':
        return this.aiStep(p, lib, shouldStop);
      case 'second':
        return this.secondStep(p, lib);
      case 'stores':
        return this.storesStep(p, lib);
      case 'propose':
        return this.proposeStep(p, lib);
      case 'spot':
        return this.spotStep(st, p, lib);
      case 'write':
        return this.scoped ? this.dailyWriteStep(p, lib) : this.writeStep(st, p, lib);
      default:
        return 'idle';
    }
  }

  // ------------------------------------------------------------ match

  private matchStep(p: BmProgress, lib: string): BmStep {
    const db = this.db;
    const a = this.deps.analysis;
    const key = this.lib();
    if (p.cursor === '' && p.counts.looked === 0)
      p.books = this.scoped
        ? (
            db
              .prepare(
                `SELECT COUNT(*) AS n FROM bookmeter_more_queue WHERE library_id = ? AND state = 'scope'`,
              )
              .get(lib) as { n: number }
          ).n
        : (
            db
              .prepare(
                `SELECT COUNT(*) AS n FROM stage4_books WHERE library_id = ? AND state = 'proposed'`,
              )
              .get(lib) as { n: number }
          ).n;
    a.loadSnapshot(lib);
    // The daily pass: its own books, each with stage 4's row when stage 4 proposed for it.
    const rows = this.scoped
      ? (db
          .prepare(
            `SELECT q.calibre_uuid, s.calibre_id, s.labeled FROM bookmeter_more_queue q
             LEFT JOIN stage4_books s ON s.library_id = q.library_id AND s.calibre_uuid = q.calibre_uuid
               AND s.state = 'proposed'
             WHERE q.library_id = ? AND q.state = 'scope' AND q.calibre_uuid > ?
             ORDER BY q.calibre_uuid LIMIT 200`,
          )
          .all(lib, p.cursor) as {
          calibre_uuid: string;
          calibre_id: number | null;
          labeled: number | null;
        }[])
      : (db
          .prepare(
            `SELECT calibre_uuid, calibre_id, labeled FROM stage4_books
             WHERE library_id = ? AND state = 'proposed' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
          )
          .all(lib, p.cursor) as {
          calibre_uuid: string;
          calibre_id: number | null;
          labeled: number | null;
        }[]);
    if (!rows.length) {
      this.next(p, this.scoped || p.again ? 'proof' : 'ai');
      return 'more';
    }
    const yours = db.prepare(
      `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
    );
    const put = db.prepare(
      `INSERT INTO bookmeter_more_books (library_id, calibre_uuid, calibre_id, labeled, state, source, hit_json, failed_check, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET state = excluded.state, source = excluded.source,
         hit_json = excluded.hit_json, failed_check = excluded.failed_check, updated_at = excluded.updated_at`,
    );
    // The daily pass: a book looked at leaves the pass's list; one stage 4 has not proposed for
    // yet waits for the next pass (a book gone from the library does not).
    const looked = db.prepare(
      'DELETE FROM bookmeter_more_queue WHERE library_id = ? AND calibre_uuid = ?',
    );
    const later = db.prepare(
      `UPDATE bookmeter_more_queue SET state = 'pending', updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      p.cursor = r.calibre_uuid;
      if (this.scoped) {
        if (r.calibre_id === null) {
          if (a.snapshotBook(lib, r.calibre_uuid)) later.run(Date.now(), lib, r.calibre_uuid);
          else looked.run(lib, r.calibre_uuid);
          continue;
        }
        looked.run(lib, r.calibre_uuid);
      }
      p.counts.looked++;
      const f = a.bookmeterFacts(lib, r.calibre_uuid);
      if (!f) continue;
      if (f.bookmeter.accepted) {
        p.counts.before++;
        continue;
      }
      if (!f.bookmeter.hits) {
        p.counts.notSearched++;
        continue;
      }
      if (f.book.identifiers.bookmeter) {
        p.counts.hasId++;
        continue;
      }
      if (yours.get(lib, r.calibre_uuid)) {
        p.counts.yours++;
        continue;
      }
      if (p.again && this.wroteBefore(lib, r.calibre_uuid)) {
        p.counts.earlier = (p.counts.earlier ?? 0) + 1;
        continue;
      }
      const d = decideStored(f, this.deps.queue);
      const now = Date.now();
      if (d.state === 'left-out') {
        p.counts.leftOut++;
        continue;
      }
      put.run(
        key,
        r.calibre_uuid,
        r.calibre_id ?? 0,
        r.labeled ?? 0,
        d.state,
        d.state === 'matched' ? 'rules' : null,
        d.hit ? JSON.stringify({ ...d.hit, asin: f.asin }) : null,
        d.failed ?? null,
        now,
      );
      p.counts[d.state === 'matched' ? 'rules' : d.state]++;
    }
    return 'more';
  }

  // ------------------------------------------------------------ the AI check

  private aiKey(): string {
    const s = getSettings(this.db);
    return createHash('sha256')
      .update(
        JSON.stringify([
          NEAR_SPEC.promptVersion,
          NEAR_MULTI_SPEC.promptVersion,
          s.models['stage4.primary'],
          s.models['stage4.secondary'],
          s.ai.labeledOnly,
        ]),
      )
      .digest('hex')
      .slice(0, 16);
  }

  /** Both questions' counts in this run (the card's bar). */
  aiCounts(runId: string): AiCounts {
    const a = this.deps.runner.counts(NEAR_SPEC.stage, runId);
    const b = this.deps.runner.counts(NEAR_MULTI_SPEC.stage, runId);
    return {
      queued: a.queued + b.queued,
      sent: a.sent + b.sent,
      answered: a.answered + b.answered,
      blocked: a.blocked + b.blocked,
      invalid: a.invalid + b.invalid,
      failed: a.failed + b.failed,
    };
  }

  /** The AI check's spending in this run (both questions). */
  aiCost(runId: string): number {
    return (
      runSpend(this.db, NEAR_SPEC.stage, runId).costUsd +
      runSpend(this.db, NEAR_MULTI_SPEC.stage, runId).costUsd
    );
  }

  private async aiStep(p: BmProgress, lib: string, shouldStop: () => boolean): Promise<BmStep> {
    const db = this.db;
    const runner = this.deps.runner;
    const runId = this.aiRunId(p);
    const key = this.aiKey();
    const rowsKey = this.lib();
    if (p.ai.askKey !== key) {
      // The evidence of every near miss, then the questions (labeled books first): one result
      // with step 1's question, several results with the candidates' question.
      const a = this.deps.analysis;
      a.loadSnapshot(lib);
      const rows = db
        .prepare(
          `SELECT calibre_uuid, labeled, hit_json, failed_check FROM bookmeter_more_books
           WHERE library_id = ? AND state = 'near' ORDER BY labeled DESC, calibre_uuid`,
        )
        .all(rowsKey) as {
        calibre_uuid: string;
        labeled: number;
        hit_json: string;
        failed_check: string;
      }[];
      for (let at = 0; at < rows.length; at += 200) {
        const one: AiItem<NearEvidence>[] = [];
        const several: AiItem<NearMultiEvidence>[] = [];
        for (const r of rows.slice(at, at + 200)) {
          const f = a.bookmeterFacts(lib, r.calibre_uuid);
          if (!f) continue;
          const hit = JSON.parse(r.hit_json) as BmHit;
          const item = { key: `${lib}:${r.calibre_uuid}`, labeled: r.labeled === 1 };
          if (r.failed_check === MULTI)
            several.push({ ...item, evidence: nearMultiEvidence(f, hit) });
          else one.push({ ...item, evidence: nearEvidence(f, hit, r.failed_check as Check) });
        }
        if (one.length) {
          runner.putItems(NEAR_SPEC, one, 1);
          const keys = one.map((i) => i.key);
          runner.enqueue(NEAR_SPEC, 'primary', keys, runId);
          runner.enqueue(NEAR_SPEC, 'secondary', keys, runId);
        }
        if (several.length) {
          runner.putItems(NEAR_MULTI_SPEC, several, 1);
          const keys = several.map((i) => i.key);
          runner.enqueue(NEAR_MULTI_SPEC, 'primary', keys, runId);
          runner.enqueue(NEAR_MULTI_SPEC, 'secondary', keys, runId);
        }
        await new Promise((res) => setImmediate(res));
      }
      // Every near miss of the run (a re-ask asks only some of them again).
      p.ai.items = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM bookmeter_more_books WHERE library_id = ? AND failed_check IS NOT NULL`,
          )
          .get(rowsKey) as { n: number }
      ).n;
      p.ai.askKey = key;
      p.ai.rate = null;
    }
    const done = () => {
      const c = this.aiCounts(runId);
      return c.answered + c.blocked + c.invalid + c.failed;
    };
    p.ai.rate ??= { at: Date.now(), done: done() };
    const open = [NEAR_SPEC, NEAR_MULTI_SPEC].filter((s) => runner.pending(s.stage, runId) > 0);
    // Nothing to ask (no near misses, or every answer in): decide at once.
    if (!open.length) return this.aiDecide(p, lib);
    let moved = false;
    let wait: AiWait | null = null;
    let pending = 0;
    for (const spec of open) {
      const r = await runner.step(spec as AiStageSpec<unknown>, runId, shouldStop);
      pending += r.pending;
      if (r.sent > 0 || r.answered > 0) moved = true;
      if (r.wait && !wait) wait = r.wait;
    }
    p.ai.costUsd = this.aiCost(runId);
    if (wait && waitNeedsUser(wait)) {
      p.ai.wait = waitText(wait);
      const st = this.state();
      if (st.pausedReason !== 'ai' || st.pausedDetail !== p.ai.wait) {
        setPause(db, this.lib(), 'ai', p.ai.wait);
        this.deps.log?.(`More Bookmeter matches: ${p.ai.wait}`);
      }
      return 'wait';
    }
    p.ai.wait = wait ? waitText(wait) : null;
    if (!wait && this.state().pausedReason === 'ai') setPause(db, this.lib(), null, null);
    if (pending > 0) return moved && (!wait || waitIsNote(wait)) ? 'more' : 'wait';
    return this.aiDecide(p, lib);
  }

  /**
   * Every question answered (or given up): both models yes = a match (one result); both models
   * the same result's id = that result (several).
   */
  private aiDecide(p: BmProgress, lib: string): BmStep {
    const db = this.db;
    const runner = this.deps.runner;
    const key = this.lib();
    // Every question has its answer: a pause for the AI (the limit, a key) is over.
    if (this.state().pausedReason === 'ai') setPause(db, this.lib(), null, null);
    p.ai.wait = null;
    const near = db
      .prepare(
        `SELECT calibre_uuid, hit_json, failed_check FROM bookmeter_more_books
         WHERE library_id = ? AND state = 'near'`,
      )
      .all(key) as { calibre_uuid: string; hit_json: string; failed_check: string }[];
    const upd = db.prepare(
      `UPDATE bookmeter_more_books SET state = ?, source = ?, hit_json = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ?`,
    );
    db.transaction(() => {
      for (const n of near) {
        const k = `${lib}:${n.calibre_uuid}`;
        const hit = JSON.parse(n.hit_json) as BmHit;
        let chosen: BmHit | null = null;
        if (n.failed_check === MULTI) {
          const m1 = runner.answerOf(NEAR_MULTI_SPEC, 'primary', k)?.answer?.match;
          const m2 = runner.answerOf(NEAR_MULTI_SPEC, 'secondary', k)?.answer?.match;
          const c =
            typeof m1 === 'string' && m1 === m2
              ? hit.candidates?.find((x) => x.id === m1)
              : undefined;
          if (c)
            chosen = {
              ...plainHit(c),
              asin: hit.asin,
              candidates: hit.candidates,
              reason: `both models chose this result of ${hit.candidates?.length ?? 0} (it fails the ${c.failed} check)`,
            };
        } else {
          const a1 = runner.answerOf(NEAR_SPEC, 'primary', k);
          const a2 = runner.answerOf(NEAR_SPEC, 'secondary', k);
          if (a1?.answer?.same_book === 'yes' && a2?.answer?.same_book === 'yes')
            chosen = { ...hit, reason: `both models: the same book (${hit.reason ?? ''})` };
        }
        upd.run(
          chosen ? 'matched' : 'none',
          chosen ? 'ai' : null,
          JSON.stringify(chosen ?? hit),
          Date.now(),
          key,
          n.calibre_uuid,
        );
      }
    })();
    // Counted from the table: a re-ask decides some books again.
    const count = (sql: string) =>
      (
        db
          .prepare(`SELECT COUNT(*) AS n FROM bookmeter_more_books WHERE library_id = ? AND ${sql}`)
          .get(key) as { n: number }
      ).n;
    p.ai.accepted = count(`source = 'ai'`);
    p.ai.notAccepted = count(`state = 'none' AND failed_check IS NOT NULL`);
    this.next(p, 'second');
    return 'more';
  }

  // ------------------------------------------------------------ the one-time re-ask

  /**
   * NEAR_VERSION 2 on a Preview that finished its AI check with version 1: the near misses with
   * several one-check results (accepted or not) are asked again with every candidate; their open
   * proposals and the spot check are set aside, then the pass goes on from the AI step (store
   * lists of new matches, proposals again, a new spot check). Never once writing has started.
   */
  private reaskStep(p: BmProgress, lib: string): BmStep {
    const db = this.db;
    const a = this.deps.analysis;
    a.loadSnapshot(lib);
    const r0 = (p.reask ??= { cursor: '', asked: 0 });
    const rows = db
      .prepare(
        `SELECT calibre_uuid, hit_json FROM bookmeter_more_books
         WHERE library_id = ? AND failed_check IS NOT NULL AND failed_check <> ?
           AND (source = 'ai' OR state = 'none') AND calibre_uuid > ?
         ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(lib, MULTI, r0.cursor) as { calibre_uuid: string; hit_json: string }[];
    if (!rows.length) {
      const aid = bookmeterAnalysisId(p.run);
      db.transaction(() => {
        db.prepare('DELETE FROM bookmeter_more_spot WHERE library_id = ?').run(this.lib());
        // Open proposals of the books asked again (a match chosen now is proposed again).
        db.prepare(
          `DELETE FROM proposed_changes WHERE stage = 4 AND field = 'identifiers' AND analysis_id = ?
             AND state = 'proposed' AND batch_id IS NULL AND library_id = ? AND calibre_uuid IN (
               SELECT calibre_uuid FROM bookmeter_more_books WHERE library_id = ? AND state = 'near')`,
        ).run(aid, lib, lib);
      })();
      this.deps.log?.(
        `More Bookmeter matches: ${r0.asked} near misses with several close results are asked again with every result`,
      );
      p.nearVersion = NEAR_VERSION;
      p.reask = null;
      p.spot = { drawnAt: null, size: 0, notified: false };
      p.stores.enqueued = false;
      p.stores.rate = null;
      p.ai.askKey = null;
      this.next(p, 'ai');
      return 'more';
    }
    const set = db.prepare(
      `UPDATE bookmeter_more_books SET state = 'near', source = NULL, failed_check = ?, hit_json = ?,
         stores_json = NULL, stores_failed = 0, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      r0.cursor = r.calibre_uuid;
      const f = a.bookmeterFacts(lib, r.calibre_uuid);
      if (!f) continue;
      const d = decideStored(f, this.deps.queue);
      if (d.state !== 'near' || d.failed !== MULTI || !d.hit) continue;
      set.run(MULTI, JSON.stringify({ ...d.hit, asin: f.asin }), Date.now(), lib, r.calibre_uuid);
      r0.asked++;
    }
    return 'more';
  }

  // ------------------------------------------------------------ the second search

  private waiter(
    lib: string,
    uuid: string,
    step: 'q1' | 'q2' | 'stores',
    spec: { key: string; url: string; accept: string },
    labeled: boolean,
  ): void {
    const r = this.deps.queue.enqueue(
      {
        site: 'bookmeter',
        key: spec.key,
        url: spec.url,
        accept: spec.accept,
        // Labeled books first among the pass's own (their gate line); both behind the rest.
        priority: labeled ? BM_PRIORITY : BM_PRIORITY - 1,
      },
      null,
    );
    const ready = r.state === 'done' || r.state === 'gone' || r.state === 'failed' ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO bookmeter_more_waiters (request_id, library_id, calibre_uuid, step, ready)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET ready = excluded.ready`,
      )
      .run(r.id, this.lib(), uuid, step, ready);
  }

  private askQuery(
    lib: string,
    uuid: string,
    labeled: boolean,
    f: BookmeterFacts,
    from: 'start' | 'q1',
  ): 'q1' | 'q2' | null {
    const q0 = f.queryTitle;
    const q1 = mainTitle(q0);
    const au = (f.input.authors[0] ?? '').replace(/\s/gu, '');
    if (from === 'start' && q1 && q1 !== q0) {
      this.waiter(
        lib,
        uuid,
        'q1',
        {
          key: `${BOOKMETER_SEARCH_KEY}${q1}`,
          url: bookmeterSearchUrl(q1),
          accept: 'text/html, */*; q=0.01',
        },
        labeled,
      );
      return 'q1';
    }
    // Q2: the first author's listings, page by page (bookmeter-listings.md 8, the user's
    // decision 5: Bookmeter ignores the keyword of a search with the author field, so the search
    // asked before only ever showed the author's 20 most-read books).
    if (au && q1) {
      this.waiter(lib, uuid, 'q2', bookmeterAuthorPage(au, 1), labeled);
      return 'q2';
    }
    return null;
  }

  private secondStep(p: BmProgress, lib: string): BmStep {
    const db = this.db;
    const a = this.deps.analysis;
    const key = this.lib();
    a.loadSnapshot(lib);
    const t0 = performance.now();
    if (!p.second.enqueued) {
      const rows = db
        .prepare(
          `SELECT calibre_uuid, labeled FROM bookmeter_more_books
           WHERE library_id = ? AND state = 'second' AND query_step IS NULL AND calibre_uuid > ?
           ORDER BY calibre_uuid LIMIT 100`,
        )
        .all(key, p.cursor) as { calibre_uuid: string; labeled: number }[];
      if (!rows.length) {
        p.second.enqueued = true;
        p.cursor = '';
        p.second.books = (
          db
            .prepare(
              `SELECT COUNT(*) AS n FROM bookmeter_more_books WHERE library_id = ? AND state = 'second'`,
            )
            .get(key) as { n: number }
        ).n;
        // Answers already in the cache come at once: the pace is measured from the others.
        p.second.rate = { at: Date.now(), done: this.readyWaiters(['q1', 'q2']) };
        return 'more';
      }
      const set = db.prepare(
        `UPDATE bookmeter_more_books SET state = ?, query_step = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
      );
      for (const r of rows) {
        if (performance.now() - t0 > SLICE_MS) break;
        p.cursor = r.calibre_uuid;
        const f = a.bookmeterFacts(lib, r.calibre_uuid);
        const q = f ? this.askQuery(lib, r.calibre_uuid, r.labeled === 1, f, 'start') : null;
        if (q) p.second.asked++;
        set.run(q ? 'second' : 'none', q ?? 'done', Date.now(), key, r.calibre_uuid);
      }
      return 'more';
    }
    // The answers that came back.
    const ready = db
      .prepare(
        `SELECT w.request_id, w.calibre_uuid, w.step, b.labeled, r.state AS rstate, r.key AS rkey
         FROM bookmeter_more_waiters w
         JOIN bookmeter_more_books b ON b.library_id = w.library_id AND b.calibre_uuid = w.calibre_uuid
         JOIN fetch_requests r ON r.id = w.request_id
         WHERE w.ready = 1 AND w.library_id = ? AND w.step IN ('q1', 'q2') LIMIT 50`,
      )
      .all(key) as {
      request_id: number;
      calibre_uuid: string;
      step: 'q1' | 'q2';
      labeled: number;
      rstate: string;
      rkey: string;
    }[];
    const del = db.prepare(
      'DELETE FROM bookmeter_more_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ? AND step = ?',
    );
    const upd = db.prepare(
      `UPDATE bookmeter_more_books SET state = ?, source = ?, hit_json = ?, query_step = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ?`,
    );
    for (const w of ready) {
      if (performance.now() - t0 > SLICE_MS) break;
      del.run(w.request_id, key, w.calibre_uuid, w.step);
      const f = a.bookmeterFacts(lib, w.calibre_uuid);
      if (!f) {
        upd.run('none', null, null, 'done', Date.now(), key, w.calibre_uuid);
        continue;
      }
      const body = w.rstate === 'done' ? this.deps.queue.readAnswer(w.request_id) : null;
      const hits = body ? parseBookmeterSearch(body) : [];
      const acc = hits.length ? acceptBookmeter(hits, f.input) : null;
      if (acc?.hit) {
        p.second.found++;
        upd.run(
          'matched',
          'second',
          JSON.stringify({ ...plainHit(acc.hit), reason: acc.reason, query: w.step, asin: f.asin }),
          'done',
          Date.now(),
          key,
          w.calibre_uuid,
        );
        continue;
      }
      // Q2's next page of the author's listings: while the pages are full, up to the setting.
      const page = Number(w.rkey.slice(w.rkey.lastIndexOf('\n') + 1)) || 1;
      const au = w.rkey.startsWith(BOOKMETER_AUTHOR_LIST_KEY)
        ? w.rkey.slice(BOOKMETER_AUTHOR_LIST_KEY.length, w.rkey.lastIndexOf('\n'))
        : null;
      if (
        w.step === 'q2' &&
        au &&
        hits.length >= BOOKMETER_PAGE_SIZE &&
        page < (getSettings(db).fetch.bookmeterAuthorPages ?? 8)
      ) {
        this.waiter(lib, w.calibre_uuid, 'q2', bookmeterAuthorPage(au, page + 1), w.labeled === 1);
        p.second.asked++;
        upd.run('second', null, null, 'q2', Date.now(), key, w.calibre_uuid);
        continue;
      }
      const q =
        w.step === 'q1' ? this.askQuery(lib, w.calibre_uuid, w.labeled === 1, f, 'q1') : null;
      if (q) p.second.asked++;
      upd.run(q ? 'second' : 'none', null, null, q ?? 'done', Date.now(), key, w.calibre_uuid);
    }
    const open = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_more_books WHERE library_id = ? AND state = 'second'`,
        )
        .get(key) as { n: number }
    ).n;
    if (open === 0) {
      this.next(p, 'stores');
      return 'more';
    }
    return ready.length ? 'more' : 'wait';
  }

  // ------------------------------------------------------------ the store lists

  private storesStep(p: BmProgress, lib: string): BmStep {
    const db = this.db;
    const key = this.lib();
    const t0 = performance.now();
    if (!p.stores.enqueued) {
      const rows = db
        .prepare(
          `SELECT calibre_uuid, labeled, hit_json FROM bookmeter_more_books
           WHERE library_id = ? AND state = 'matched' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
        )
        .all(key, p.cursor) as { calibre_uuid: string; labeled: number; hit_json: string }[];
      if (!rows.length) {
        p.stores.enqueued = true;
        p.cursor = '';
        p.stores.rate = { at: Date.now(), done: this.readyWaiters(['stores']) };
        return 'more';
      }
      db.transaction(() => {
        for (const r of rows) {
          p.cursor = r.calibre_uuid;
          const hit = JSON.parse(r.hit_json) as BmHit;
          this.waiter(
            lib,
            r.calibre_uuid,
            'stores',
            {
              key: `stores:${hit.id}`,
              url: bookmeterStoresUrl(hit.id),
              accept: 'application/json, text/javascript, */*; q=0.01',
            },
            r.labeled === 1,
          );
          p.stores.asked++;
        }
      })();
      return 'more';
    }
    const ready = db
      .prepare(
        `SELECT w.request_id, w.calibre_uuid, r.state AS rstate FROM bookmeter_more_waiters w
         JOIN fetch_requests r ON r.id = w.request_id
         WHERE w.ready = 1 AND w.library_id = ? AND w.step = 'stores' LIMIT 200`,
      )
      .all(key) as { request_id: number; calibre_uuid: string; rstate: string }[];
    const del = db.prepare(
      `DELETE FROM bookmeter_more_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ? AND step = 'stores'`,
    );
    const upd = db.prepare(
      `UPDATE bookmeter_more_books SET state = 'ready', stores_json = ?, stores_failed = ?, updated_at = ?
       WHERE library_id = ? AND calibre_uuid = ?`,
    );
    db.transaction(() => {
      for (const w of ready) {
        if (performance.now() - t0 > SLICE_MS) break;
        del.run(w.request_id, key, w.calibre_uuid);
        const body = w.rstate === 'done' ? this.deps.queue.readAnswer(w.request_id) : null;
        const stores: StoreIds = body ? parseBookmeterStores(body) : {};
        // A list that failed (or is gone) leaves the bookmeter id alone to propose.
        const failed = w.rstate === 'done' ? 0 : 1;
        p.stores.answered++;
        if (failed) p.stores.failed++;
        upd.run(JSON.stringify(stores), failed, Date.now(), key, w.calibre_uuid);
      }
    })();
    const open = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_more_books WHERE library_id = ? AND state = 'matched'`,
        )
        .get(key) as { n: number }
    ).n;
    if (open === 0) {
      // The daily pass: only the matches of the two-proof rule and the same-title rule are
      // written (dailyWriteStep); every other match is listed.
      if (this.scoped) p.spentUsd = (p.spentUsd ?? 0) + p.ai.costUsd;
      this.next(p, this.scoped ? 'write' : 'propose');
      return 'more';
    }
    return ready.length ? 'more' : 'wait';
  }

  // ------------------------------------------------------------ proposals

  /**
   * Why a match written by itself is not proven to be the book's own release, or null. A look
   * again (`strict`) also asks the edition check of a new book's first listing, and does not let
   * the id the match was made by speak for it: that id is what is in question.
   */
  private unprovenRelease(
    lib: string,
    uuid: string,
    hit: BmHit,
    stores: StoreIds,
    strict: boolean,
  ): string | null {
    const f = this.deps.analysis.bookmeterFacts(lib, uuid);
    if (!f) return 'the book was not read';
    const str = (x: unknown): x is string => typeof x === 'string' && x !== '';
    const titles = [f.book.title, f.input.chosen?.opfTitle].filter(str);
    // Its front pages and colophon (bookmeterOwnTexts' last two).
    const text = (f.input.own ?? []).slice(-2).filter(str).join('\n');
    const book = { titles, text };
    const isbn = isbn13Of(stores.isbn);
    const agree =
      hit.proof ??
      compareIds(f.book.identifiers, { stores, isbns: isbn ? [isbn] : [], amazon: null }).agree;
    const why =
      otherRelease(book, hit.title) ??
      (agree.length && agree.every((k) => k === 'isbn')
        ? isbnAlone(book, hit, bookmeterAnswers(f))
        : null);
    if (why || !strict) return why;
    return listingEdition(
      {
        ...book,
        publishers: f.book.publisher ? [f.book.publisher] : [],
        amazonTitle: f.storeTitles[0] ?? null,
        identifiers: {},
        comic: f.book.tags.includes('マンガ'),
        pictures: null,
      },
      { title: hit.title, pages: hit.pages },
      {},
    );
  }

  /**
   * The book's identifiers proposal under the pass's analysis id, from the reader's current
   * snapshot: stage 4's add-only keys (proposals.ts; never an id Calibre already has). Its earlier
   * open row is replaced. Held when another pass's identifiers change of the book is open.
   * `selfOnly` (a look again): a match the daily pass would only list is listed here too.
   */
  proposeOne(lib: string, run: number, uuid: string, selfOnly = false): ProposeOutcome {
    const db = this.db;
    const row = db
      .prepare(
        `SELECT calibre_id, source, hit_json, stores_json FROM bookmeter_more_books
         WHERE library_id = ? AND calibre_uuid = ? AND state = 'ready'`,
      )
      .get(this.scoped ? this.lib() : lib, uuid) as
      | { calibre_id: number; source: BmSource; hit_json: string; stores_json: string | null }
      | undefined;
    const book = this.deps.analysis.snapshotBook(lib, uuid);
    if (!row || !book) return 'gone';
    const aid = this.scoped ? bookmeterNewRunId(run) : bookmeterAnalysisId(run);
    // The daily pass: its changes of every pass count (a book written or undone in an earlier
    // pass is never proposed again).
    const mine = db
      .prepare(
        `SELECT id, state, analysis_id FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers'
           AND ${this.scoped ? "analysis_id LIKE 'bookmeter-more:new:%'" : 'analysis_id = ?'}`,
      )
      .all(...(this.scoped ? [lib, uuid] : [lib, uuid, aid])) as {
      id: number;
      state: string;
      analysis_id: string;
    }[];
    // Written, being written, or undone by the user, in any run or daily pass (never again).
    if (this.wroteBefore(lib, uuid)) return 'written';
    const other = db
      .prepare(
        `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'
           AND state IN ('proposed', 'queued') AND (analysis_id IS NULL OR ${
             this.scoped ? "analysis_id NOT LIKE 'bookmeter-more:new:%'" : 'analysis_id <> ?'
           }) LIMIT 1`,
      )
      .get(...(this.scoped ? [lib, uuid] : [lib, uuid, aid]));
    const yours = db
      .prepare(
        `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers'`,
      )
      .get(lib, uuid);
    const hit = JSON.parse(row.hit_json) as BmHit;
    const stores = (row.stores_json ? JSON.parse(row.stores_json) : {}) as StoreIds;
    // Never an id held by another book, nor one of another volume or the other kind of edition.
    const held = this.deps.analysis.heldElsewhere(lib, uuid);
    const refused = this.deps.analysis.refusesId(lib, book);
    const { ids, added } = addedIds(
      book.identifiers,
      hit.id,
      stores,
      (isbn) => this.deps.analysis.nativelyId(hit.asin ?? null, isbn),
      (k, v) => held(k, v) || refused(k, v),
    );
    // Never a listing that is another edition's volume by its page count (bookmeter-pages.ts).
    const cut = this.otherCut(lib, uuid, book.calibreId, hit.pages);
    const now = Date.now();
    // Never a listing stage 4's asking again holds for a review, or a review found wrong.
    const reviewed = this.reviewHolds(lib, uuid, hit.id);
    // Never by itself a listing that may be another release's (bookmeter-release.ts).
    const unproven =
      hit.proof || hit.plain ? this.unprovenRelease(lib, uuid, hit, stores, selfOnly) : null;
    let out: Exclude<ProposeOutcome, 'gone' | 'written'> = 'proposed';
    if ((unproven ?? undefined) !== hit.held) {
      if (unproven) hit.held = unproven;
      else delete hit.held;
      db.prepare(
        `UPDATE bookmeter_more_books SET hit_json = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
      ).run(JSON.stringify(hit), now, this.scoped ? this.lib() : lib, uuid);
    }
    db.transaction(() => {
      // The earlier open row is replaced; a set-aside row stays (a batch may point at it).
      for (const m of mine)
        if (m.state === 'proposed')
          db.prepare(
            'DELETE FROM proposed_changes WHERE id = ? AND state = ? AND batch_id IS NULL',
          ).run(m.id, 'proposed');
      if (yours) out = 'yours';
      else if (reviewed) out = 'reviewed';
      else if (selfOnly && !hit.proof && !hit.plain) out = 'listed';
      else if (unproven) out = 'listed';
      else if (cut) out = 'cut';
      else if (!Object.keys(added).length) out = 'nothing';
      else if (other) out = 'held';
      if (out !== 'proposed') return;
      db.prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, ?, ?, 'identifiers', ?, ?, ?, ?, 'auto', NULL, 'proposed', ?, ?, ?)`,
      ).run(
        lib,
        book.calibreId,
        uuid,
        JSON.stringify(book.identifiers),
        JSON.stringify(ids),
        Object.keys(added).join(','),
        JSON.stringify({
          added,
          bookmeter: {
            source: hit.proof ? 'proof' : hit.plain ? 'plain' : row.source,
            hit: plainHit(hit),
            reason: hit.reason ?? null,
            ...(hit.proof ? { proof: hit.proof } : {}),
          },
        }),
        aid,
        now,
        now,
      );
    })();
    return out;
  }

  /**
   * Stage 4 asked Bookmeter again for the book, found this very listing, and it waits for a
   * review or a review marked it wrong (bookmeter-reask.ts): it is not this pass's to write.
   */
  private reviewHolds(lib: string, uuid: string, listing: string): boolean {
    const x = this.deps.analysis.bookmeterFacts(lib, uuid)?.bookmeter?.reask;
    return x?.accepted?.id === listing && (x.held === true || x.reviewed?.right === false);
  }

  /** What stage 3 read from the book's file; null when it has not read it (or could not). */
  private filePictures(lib: string, uuid: string): FilePictures | null {
    const r = this.db
      .prepare(
        `SELECT image_only, image_entries FROM text_facts
         WHERE library_id = ? AND calibre_uuid = ? AND error IS NULL`,
      )
      .get(lib, uuid) as { image_only: number; image_entries: number | null } | undefined;
    return r ? { imageOnly: r.image_only === 1, pictures: r.image_entries } : null;
  }

  private farCache = new Map<string, { at: number; far: boolean }>();
  /**
   * Another volume of the book's series has a match (either pass's) whose listing's page count
   * is far from that book's own pictures. Point reads of the series' own books only (a query
   * over every match's file facts took 4.5 s on japanese-library); kept for FAR_SERIES_MS.
   */
  private seriesHasFar(lib: string, calibreId: number): boolean {
    const a = this.deps.analysis;
    const series = a.calibreExtras(lib, calibreId)?.series;
    if (!series) return false;
    const key = `${lib}\n${series}`;
    const c = this.farCache.get(key);
    if (c && Date.now() - c.at < FAR_SERIES_MS) return c.far;
    const match = this.db.prepare(
      `SELECT json_extract(hit_json, '$.pages') AS pages FROM bookmeter_more_books
       WHERE library_id = ? AND calibre_uuid = ? AND state = 'ready' AND hit_json IS NOT NULL`,
    );
    // A written match's page count (its book holds the id now, so a look again has no row of it).
    const wrote = this.db.prepare(
      `SELECT json_extract(evidence_json, '$.bookmeter.hit.pages') AS pages
       FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers'
         AND state = 'applied' AND analysis_id LIKE 'bookmeter-more:%'`,
    );
    let far = false;
    for (const u of a.seriesMates(lib, calibreId)) {
      for (const m of wrote.all(lib, u) as { pages: number | null }[])
        if (pagesFar(this.filePictures(lib, u), m.pages)) far = true;
      for (const k of [lib, `${lib}${BM_NEW_KEY}`]) {
        const m = match.get(k, u) as { pages: number | null } | undefined;
        if (m && pagesFar(this.filePictures(lib, u), m.pages)) far = true;
      }
      if (far) break;
    }
    if (this.farCache.size > 5000) this.farCache.clear();
    this.farCache.set(key, { at: Date.now(), far });
    return far;
  }

  /**
   * The match is another edition's volume by its page count (bookmeter-pages.ts): the book is in
   * a series or a comic, and the listing's pages are far from the file's pictures, or the listing gives no
   * page count and another volume of the series has such a match.
   */
  private otherCut(lib: string, uuid: string, calibreId: number, pages: number | null): boolean {
    // Only a volume can be another cut's volume: a book Calibre holds in a series, or a comic
    // (Calibre's マンガ tag) it holds in none. Any other single book's page count differs from
    // its listing's for other reasons: a digital issue, a picture book, a scan of spreads.
    const series = !!this.deps.analysis.calibreExtras(lib, calibreId)?.series;
    if (!series && !this.deps.analysis.snapshotBook(lib, uuid)?.tags.includes('マンガ'))
      return false;
    const file = this.filePictures(lib, uuid);
    if (pagesFar(file, pages)) return true;
    return series && pagesUnknown(file, pages) && this.seriesHasFar(lib, calibreId);
  }

  private proposeStep(p: BmProgress, lib: string): BmStep {
    // A look again: the listed matches are judged by the same-title rule first.
    if (p.again && this.plainChunk(p, lib)) return 'more';
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM bookmeter_more_books
         WHERE library_id = ? AND state = 'ready' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(lib, p.cursor) as { calibre_uuid: string }[];
    // Counted afresh by each pass (a re-ask proposes every book again).
    if (p.cursor === '') {
      p.propose = { proposed: 0, held: 0, nothing: 0, yours: 0 };
      p.listRules = LIST_RULES;
    }
    if (!rows.length) {
      this.labeledLine(p, lib);
      // A look again that proposes nothing has nothing to check or write.
      this.next(p, p.again && !p.propose.proposed ? 'done' : 'spot');
      return 'more';
    }
    this.deps.analysis.loadSnapshot(lib);
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      p.cursor = r.calibre_uuid;
      const o = this.proposeOne(lib, p.run, r.calibre_uuid, p.again === true);
      tally(p, o);
    }
    return 'more';
  }

  /** The labeled books' new matches and the step-1 checker's flags (judged by eye at stop 3). */
  private labeledLine(p: BmProgress, lib: string): void {
    const file = this.deps.referenceFile();
    if (!file) return;
    try {
      const { gold } = loadGold(file);
      if (!gold) return;
      const byCid = new Map<number, Gold>();
      for (const [gid, cid] of mapLabeledIds(this.db, lib, Object.keys(gold)))
        byCid.set(cid, gold[gid] as unknown as Gold);
      const rows = this.db
        .prepare(
          `SELECT calibre_id, hit_json FROM bookmeter_more_books
           WHERE library_id = ? AND state = 'ready' AND labeled = 1`,
        )
        .all(lib) as { calibre_id: number; hit_json: string }[];
      const flagged: { calibreId: number; why: string[] }[] = [];
      let matches = 0;
      for (const r of rows) {
        const g = byCid.get(r.calibre_id);
        if (!g) continue;
        matches++;
        const h = JSON.parse(r.hit_json) as BmHit;
        const j = judge(
          {
            ...h,
            title: h.listTitle ?? h.title,
            full: h.listTitle !== undefined ? h.title : null,
            edOk: true,
          },
          g,
        );
        if (!j.ok) flagged.push({ calibreId: r.calibre_id, why: j.why });
      }
      p.labeled = { matches, flagged };
    } catch (err) {
      this.deps.log?.(`More Bookmeter matches: the labeled books' line failed: ${String(err)}`);
    }
  }

  // ------------------------------------------------------------ the spot check

  private spotStep(st: BmState, p: BmProgress, lib: string): BmStep {
    if (p.spot.drawnAt === null) {
      this.drawSpot(p, lib);
      return 'more';
    }
    if (st.mode === 'on' && this.spotPassed()) {
      // Judged by the same-title rule again on Calibre's values of today before it writes.
      if (p.again) p.write.plain = undefined;
      this.next(p, 'write');
      return 'more';
    }
    return 'idle';
  }

  /** Draws the 50 (in proportion to what each source adds) from the books proposed. */
  drawSpot(p: BmProgress, lib: string): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT b.calibre_uuid, b.source FROM bookmeter_more_books b
         WHERE b.library_id = ? AND b.state = 'ready' AND EXISTS (
           SELECT 1 FROM proposed_changes c INDEXED BY proposed_changes_book
           WHERE c.library_id = b.library_id AND c.calibre_uuid = b.calibre_uuid AND c.stage = 4
             AND c.field = 'identifiers' AND c.analysis_id = ? AND c.state = 'proposed')`,
      )
      .all(lib, bookmeterAnalysisId(p.run)) as { calibre_uuid: string; source: BmSource }[];
    const by: Record<BmSource, string[]> = { rules: [], ai: [], second: [] };
    for (const r of rows) by[r.source].push(r.calibre_uuid);
    const shares = spotShares({
      rules: by.rules.length,
      ai: by.ai.length,
      second: by.second.length,
    });
    const put = db.prepare(
      `INSERT OR REPLACE INTO bookmeter_more_spot (library_id, calibre_uuid, position, source, verdict, decided_at)
       VALUES (?, ?, ?, ?, NULL, NULL)`,
    );
    let pos = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM bookmeter_more_spot WHERE library_id = ?').run(this.lib());
      for (const s of ['rules', 'ai', 'second'] as BmSource[]) {
        const pick = by[s]
          .map((u) => ({ u, k: spotOrderKey(p.run, u) }))
          .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
          .slice(0, shares[s]);
        for (const x of pick) put.run(lib, x.u, pos++, s);
      }
    })();
    p.spot.drawnAt = Date.now();
    p.spot.size = pos;
    this.deps.log?.(
      `More Bookmeter matches: the spot check is ready (${shares.rules} from the rules, ${shares.ai} from the AI check, ${shares.second} from the second search)`,
    );
  }

  spotCounts(): { size: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare(
        'SELECT verdict, COUNT(*) AS n FROM bookmeter_more_spot WHERE library_id = ? GROUP BY verdict',
      )
      .all(this.lib()) as { verdict: string | null; n: number }[];
    const n = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const size = rows.reduce((a, r) => a + r.n, 0);
    return { size, right: n('right'), wrong: n('wrong'), open: n(null) };
  }

  /** Wrong marks the spot check allows: none in a look again. */
  maxWrong(): number {
    return this.state().progress.again ? 0 : SPOT_MAX_WRONG;
  }

  /** Every book of the spot check marked, at most `maxWrong` wrong. */
  spotPassed(): boolean {
    const c = this.spotCounts();
    return c.size > 0 && c.open === 0 && c.wrong <= this.maxWrong();
  }

  setVerdict(uuid: string, verdict: 'right' | 'wrong' | null): void {
    const st = this.state();
    if (st.mode === 'on' && st.progress.phase === 'write')
      throw new Error('The spot check is closed: its matches are being written');
    const r = this.db
      .prepare(
        'UPDATE bookmeter_more_spot SET verdict = ?, decided_at = ? WHERE library_id = ? AND calibre_uuid = ?',
      )
      .run(verdict, verdict ? Date.now() : null, this.lib(), uuid);
    if (r.changes === 0) throw new Error('Not one of the spot check’s books');
  }

  // ------------------------------------------------------------ writing (On)

  private async writeStep(st: BmState, p: BmProgress, lib: string): Promise<BmStep> {
    if (st.mode !== 'on') return 'idle';
    if (!p.write.rebuilt) {
      if (p.again && this.plainChunk(p, lib)) return 'more';
      // Made again from the reader's current snapshot: a book changed since the Preview gets
      // its old value as Calibre has it now (the planner skips a row whose old differs).
      const rows = this.db
        .prepare(
          `SELECT calibre_uuid FROM bookmeter_more_books
           WHERE library_id = ? AND state = 'ready' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
        )
        .all(lib, p.cursor) as { calibre_uuid: string }[];
      if (!rows.length) {
        p.write.rebuilt = true;
        p.cursor = '';
        return 'more';
      }
      if (p.cursor === '') p.propose = { proposed: 0, held: 0, nothing: 0, yours: 0 };
      this.deps.analysis.loadSnapshot(lib);
      const t0 = performance.now();
      for (const r of rows) {
        if (performance.now() - t0 > SLICE_MS) break;
        p.cursor = r.calibre_uuid;
        const o = this.proposeOne(lib, p.run, r.calibre_uuid, p.again === true);
        tally(p, o);
      }
      return 'more';
    }
    const wait = this.deps.writeWait(lib);
    if (wait) {
      p.write.waiting = wait;
      return 'wait';
    }
    const r = await this.deps.batches.plan(lib, { analysisId: bookmeterAnalysisId(p.run) });
    if (r.batch) {
      p.write.batches.push(r.batch.id);
      p.write.waiting = 'A batch is being applied';
      this.deps.log?.(`More Bookmeter matches: batch ${r.batch.id} planned`);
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

  // ------------------------------------------------------------ the daily pass's proof

  /**
   * The daily pass and a look again (bookmeter-proof.ts): the store list of every candidate listing of each
   * near miss that holds an id to compare (its BOOK☆WALKER id, ISBN or Amazon id), then the
   * two-proof rule. A proven near miss is a match ('ready' with that list: the stores phase has
   * nothing left to read for it) and is not asked about by the AI check; the rest go on as before.
   */
  private proofStep(p: BmProgress, lib: string): BmStep {
    const db = this.db;
    const a = this.deps.analysis;
    const key = this.lib();
    const pr = (p.proof ??= { enqueued: false, asked: 0, answered: 0, failed: 0, proven: 0 });
    a.loadSnapshot(lib);
    const t0 = performance.now();
    if (!pr.enqueued) {
      const rows = db
        .prepare(
          `SELECT calibre_uuid, labeled, hit_json FROM bookmeter_more_books
           WHERE library_id = ? AND state = 'near' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
        )
        .all(key, p.cursor) as { calibre_uuid: string; labeled: number; hit_json: string }[];
      if (!rows.length) {
        pr.enqueued = true;
        // The pace is measured over the lists that had to be asked for (stored ones are at once).
        pr.rate = { at: Date.now(), done: pr.asked - this.openRequests(['stores']) };
        p.cursor = '';
        return 'more';
      }
      db.transaction(() => {
        for (const r of rows) {
          if (performance.now() - t0 > SLICE_MS) break;
          p.cursor = r.calibre_uuid;
          const f = a.bookmeterFacts(lib, r.calibre_uuid);
          if (!f || !holdsComparableId(f.book.identifiers)) continue;
          for (const c of candidatesOf(JSON.parse(r.hit_json) as BmHit)) {
            this.waiter(
              lib,
              r.calibre_uuid,
              'stores',
              {
                key: `stores:${c.id}`,
                url: bookmeterStoresUrl(c.id),
                accept: 'application/json, text/javascript, */*; q=0.01',
              },
              r.labeled === 1,
            );
            pr.asked++;
          }
        }
      })();
      return 'more';
    }
    // Every list answered (or failed) first: a book is decided on all of its listings at once.
    const open = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_more_waiters WHERE library_id = ? AND step = 'stores' AND ready = 0`,
        )
        .get(key) as { n: number }
    ).n;
    if (open > 0) return 'wait';
    const books = db
      .prepare(
        `SELECT DISTINCT w.calibre_uuid, b.hit_json, b.state FROM bookmeter_more_waiters w
         JOIN bookmeter_more_books b ON b.library_id = w.library_id AND b.calibre_uuid = w.calibre_uuid
         WHERE w.library_id = ? AND w.step = 'stores' LIMIT 100`,
      )
      .all(key) as { calibre_uuid: string; hit_json: string; state: string }[];
    if (!books.length) {
      this.next(p, 'ai');
      return 'more';
    }
    const lists = db.prepare(
      `SELECT w.request_id, r.key AS rkey, r.state AS rstate FROM bookmeter_more_waiters w
       JOIN fetch_requests r ON r.id = w.request_id
       WHERE w.library_id = ? AND w.calibre_uuid = ? AND w.step = 'stores'`,
    );
    const drop = db.prepare(
      `DELETE FROM bookmeter_more_waiters WHERE library_id = ? AND calibre_uuid = ? AND step = 'stores'`,
    );
    const proven = db.prepare(
      `UPDATE bookmeter_more_books SET state = 'ready', source = 'rules', hit_json = ?, stores_json = ?,
         stores_failed = 0, updated_at = ? WHERE library_id = ? AND calibre_uuid = ? AND state = 'near'`,
    );
    for (const b of books) {
      if (performance.now() - t0 > SLICE_MS) break;
      const ws = lists.all(key, b.calibre_uuid) as {
        request_id: number;
        rkey: string;
        rstate: string;
      }[];
      drop.run(key, b.calibre_uuid);
      const byId = new Map<string, Buffer | string | null>();
      for (const w of ws) {
        const body = w.rstate === 'done' ? this.deps.queue.readAnswer(w.request_id) : null;
        pr.answered++;
        if (!body) pr.failed++;
        byId.set(w.rkey.slice('stores:'.length), body);
      }
      if (b.state !== 'near') continue;
      const f = a.bookmeterFacts(lib, b.calibre_uuid);
      if (!f) continue;
      const hit = JSON.parse(b.hit_json) as BmHit;
      const cands: ProofCandidate[] = candidatesOf(hit).map((c) => ({
        hit: c,
        body: byId.get(c.id) ?? null,
      }));
      const proof = proveMatch(f.book.identifiers, sameBookInput(f), cands);
      if (!proof) continue;
      pr.proven++;
      const chosen: BmHit = {
        ...plainHit(proof.hit),
        asin: hit.asin,
        candidates: hit.candidates,
        reason: proofReason(proof),
        proof: proof.agree,
      };
      proven.run(
        JSON.stringify(chosen),
        JSON.stringify(proof.stores),
        Date.now(),
        key,
        b.calibre_uuid,
      );
    }
    return 'more';
  }

  /**
   * A finished daily pass runs its write step once more when that step's rules changed since
   * (DAILY_WRITE_RULES), or when it only listed and the matches are written now (the card went On):
   * its self-writing matches don't wait for the next day's books.
   */
  private writeAgain(lib: string, p: BmProgress): boolean {
    if (p.libraryId !== lib || p.phase !== 'done') return false;
    const stale = (p.write.rules ?? 1) < DAILY_WRITE_RULES;
    const nowOn = this.dailyWrites() === 'on' && p.write.as !== undefined && p.write.as !== 'on';
    if (!stale && !nowOn) return false;
    p.phase = 'write';
    p.cursor = '';
    p.phaseStartedAt = Date.now();
    p.finishedAt = null;
    p.propose = { proposed: 0, held: 0, nothing: 0, yours: 0 };
    p.write = { rebuilt: false, batches: [], waiting: null, finishedAt: null };
    saveProgress(this.db, this.lib(), p);
    this.deps.log?.('More Bookmeter matches (new books): the write step runs once more');
    return true;
  }

  /**
   * The daily pass and a look again: every listed match not proven twice is judged by the same-title rule
   * (bookmeter-plain.ts) on the book as the reader's snapshot holds it now, and marked in its hit
   * (unmarked again when the book's title, authors, tags or ids no longer agree). A listing two
   * listed books match is left listed for both: the batch planner gives one store record to one
   * book only (rules28.ts crossBookHolds) and would send both to the Review list. True while it
   * has more to judge.
   */
  private plainChunk(p: BmProgress, lib: string): boolean {
    const pl = (p.write.plain ??= { done: false, marked: 0, shared: 0 });
    if (pl.done) return false;
    const key = this.lib();
    const shared = new Set(
      (
        this.db
          .prepare(
            `SELECT json_extract(hit_json, '$.id') AS id FROM bookmeter_more_books
             WHERE library_id = ? AND state = 'ready' GROUP BY 1 HAVING COUNT(*) > 1`,
          )
          .all(key) as { id: string | number | null }[]
      ).map((r) => String(r.id)),
    );
    // A match already written keeps its mark when a second copy of the book arrives later.
    const written = this.db.prepare(
      `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers'
         AND state IN ('applied', 'queued') AND analysis_id LIKE 'bookmeter-more:%' LIMIT 1`,
    );
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid, hit_json, stores_json FROM bookmeter_more_books
         WHERE library_id = ? AND state = 'ready' AND json_extract(hit_json, '$.proof') IS NULL
           AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(key, p.cursor) as {
      calibre_uuid: string;
      hit_json: string;
      stores_json: string | null;
    }[];
    if (!rows.length) {
      pl.done = true;
      p.cursor = '';
      return true;
    }
    const a = this.deps.analysis;
    a.loadSnapshot(lib);
    const upd = this.db.prepare(
      `UPDATE bookmeter_more_books SET hit_json = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
    );
    const t0 = performance.now();
    for (const r of rows) {
      if (performance.now() - t0 > SLICE_MS) break;
      p.cursor = r.calibre_uuid;
      const hit = JSON.parse(r.hit_json) as BmHit;
      const book = a.snapshotBook(lib, r.calibre_uuid);
      const stores = (r.stores_json ? JSON.parse(r.stores_json) : null) as StoreIds | null;
      let plain = !!book && plainMatch(book, hit, stores);
      if (plain && shared.has(String(hit.id)) && !written.get(lib, r.calibre_uuid)) {
        plain = false;
        pl.shared = (pl.shared ?? 0) + 1;
      }
      if (plain) pl.marked++;
      if (plain === (hit.plain === true)) continue;
      if (plain) hit.plain = true;
      else delete hit.plain;
      upd.run(JSON.stringify(hit), Date.now(), key, r.calibre_uuid);
    }
    return true;
  }

  /** Whether the daily pass writes its self-writing matches now (else it lists them). */
  dailyWrites(): BmDaily['writes'] {
    const lib = this.deps.targetLibrary();
    if (!lib || getBmState(this.db, lib).mode !== 'on') return 'card-not-on';
    return BM_PROOF_RULES_VERSION === BM_PROOF_APPROVED_VERSION ? 'on' : 'rules-not-approved';
  }

  /**
   * The daily pass's write: the two-proof rule's matches (this pass's and any earlier pass's not
   * yet written), proposed again from the reader's current snapshot under this pass's analysis
   * id and written through stage 4's batches, while the card is On and the rule's version is the
   * approved one. Every other match is listed, never proposed.
   */
  private async dailyWriteStep(p: BmProgress, lib: string): Promise<BmStep> {
    if (this.plainChunk(p, lib)) return 'more';
    p.write.rules = DAILY_WRITE_RULES;
    p.write.as = this.dailyWrites();
    if (p.write.as !== 'on') {
      this.next(p, 'done');
      return 'more';
    }
    const key = this.lib();
    if (!p.write.rebuilt) {
      const rows = this.db
        .prepare(
          `SELECT calibre_uuid FROM bookmeter_more_books
           WHERE library_id = ? AND state = 'ready' AND ${SELF_WRITING}
             AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
        )
        .all(key, p.cursor) as { calibre_uuid: string }[];
      if (!rows.length) {
        p.write.rebuilt = true;
        p.cursor = '';
        return 'more';
      }
      if (p.cursor === '') p.propose = { proposed: 0, held: 0, nothing: 0, yours: 0 };
      this.deps.analysis.loadSnapshot(lib);
      const t0 = performance.now();
      for (const r of rows) {
        if (performance.now() - t0 > SLICE_MS) break;
        p.cursor = r.calibre_uuid;
        const o = this.proposeOne(lib, p.run, r.calibre_uuid);
        tally(p, o);
      }
      return 'more';
    }
    if (!p.propose.proposed && !p.write.batches.length) {
      this.next(p, 'done');
      return 'more';
    }
    const wait = this.deps.writeWait(lib);
    if (wait) {
      p.write.waiting = wait;
      return 'wait';
    }
    const r = await this.deps.batches.plan(lib, { analysisId: bookmeterNewRunId(p.run) });
    if (r.batch) {
      p.write.batches.push(r.batch.id);
      p.write.waiting = 'A batch is being applied';
      this.deps.log?.(`More Bookmeter matches (new books): batch ${r.batch.id} planned`);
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

  // ------------------------------------------------------------ the daily pass

  /**
   * The daily new-arrivals run hands over its books (its phase `ids`). Nothing is looked at
   * here: the pass works beside the run, in the card's own loop, and never holds the run.
   */
  noteRun(uuids: string[]): number {
    const lib = this.deps.targetLibrary();
    if (!this.scoped || !lib || !uuids.length) return 0;
    const put = this.db.prepare(
      `INSERT INTO bookmeter_more_queue (library_id, calibre_uuid, state, updated_at)
       VALUES (?, ?, 'queued', ?) ON CONFLICT(library_id, calibre_uuid) DO NOTHING`,
    );
    const now = Date.now();
    let n = 0;
    this.db.transaction(() => {
      for (const u of new Set(uuids)) n += put.run(lib, u, now).changes;
    })();
    return n;
  }

  /**
   * The library's books added since the card's own run started, which that run never saw (taken
   * in once, with the first pass). None when the card has not run for the library.
   */
  private backlog(lib: string): string[] {
    const since = getBmState(this.db, lib).progress.startedAt;
    if (since === null) return [];
    return (
      this.db
        .prepare(
          `SELECT calibre_uuid FROM calibre_known_books
           WHERE library_id = ? AND added_at > ? AND gone_at IS NULL`,
        )
        .all(lib, since) as { calibre_uuid: string }[]
    ).map((r) => r.calibre_uuid);
  }

  /** Starts the next pass when books wait for it: the queued ones and those stage 4 owed. */
  private startNext(lib: string, p: BmProgress): boolean {
    const db = this.db;
    const key = this.lib();
    const waits = db
      .prepare(
        `SELECT 1 FROM bookmeter_more_queue WHERE library_id = ? AND state IN ('queued', 'scope') LIMIT 1`,
      )
      .get(lib);
    // The backlog (books added since the card's own run) starts the first pass by itself: it
    // never waits for a daily run to hand over a book (a run may add none for days).
    // Looked for once per library while idle (later books come with a run's hand-over).
    const look = (p.libraryId !== lib || !p.seeded) && (waits || !this.backlogLooked.has(lib));
    const seed = look ? this.backlog(lib) : [];
    this.backlogLooked.add(lib);
    if (!waits && !seed.length) return false;
    const fresh = emptyBmProgress(p.libraryId === lib ? p.run + 1 : 1, lib);
    fresh.seeded = true;
    fresh.spentUsd = p.libraryId === lib ? (p.spentUsd ?? 0) : 0;
    const now = Date.now();
    db.transaction(() => {
      const put = db.prepare(
        `INSERT INTO bookmeter_more_queue (library_id, calibre_uuid, state, updated_at)
         VALUES (?, ?, 'queued', ?) ON CONFLICT(library_id, calibre_uuid) DO NOTHING`,
      );
      for (const u of seed) put.run(lib, u, now);
      db.prepare(
        `UPDATE bookmeter_more_queue SET state = 'scope', updated_at = ? WHERE library_id = ?`,
      ).run(now, lib);
      // A book looked at again starts from nothing (its earlier row and waiters go).
      db.prepare(
        `DELETE FROM bookmeter_more_books WHERE library_id = ? AND calibre_uuid IN (
           SELECT calibre_uuid FROM bookmeter_more_queue WHERE library_id = ?)`,
      ).run(key, lib);
      db.prepare(
        `DELETE FROM bookmeter_more_waiters WHERE library_id = ? AND calibre_uuid IN (
           SELECT calibre_uuid FROM bookmeter_more_queue WHERE library_id = ?)`,
      ).run(key, lib);
      saveProgress(db, key, fresh);
    })();
    this.deps.log?.(
      `More Bookmeter matches: the daily pass ${fresh.run} starts${seed.length ? ` (with the ${seed.length} books added since the card's run)` : ''}`,
    );
    return true;
  }

  /** The card's lines about new books. */
  daily(): BmDaily | null {
    const lib = this.deps.targetLibrary();
    if (!this.scoped || !lib) return null;
    const st = this.state();
    const p = st.progress;
    const started = p.libraryId === lib;
    const counts = this.bookCounts(this.lib());
    const q: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        'SELECT state, COUNT(*) AS n FROM bookmeter_more_queue WHERE library_id = ? GROUP BY state',
      )
      .all(lib) as { state: string; n: number }[])
      q[r.state] = r.n;
    const working = started && p.phase !== 'done';
    // The two-proof rule's matches (stored as the rules', marked in the hit).
    const proof = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_more_books INDEXED BY bookmeter_more_books_state
           WHERE library_id = ? AND state = 'ready' AND source = 'rules'
             AND json_extract(hit_json, '$.proof') IS NOT NULL`,
        )
        .get(this.lib()) as { n: number }
    ).n;
    // The same-title rule's matches, by the source they are counted out of.
    const plain: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT source, COUNT(*) AS n FROM bookmeter_more_books INDEXED BY bookmeter_more_books_state
         WHERE library_id = ? AND state = 'ready' AND ${PLAIN_ONLY} GROUP BY source`,
      )
      .all(this.lib()) as { source: string | null; n: number }[])
      plain[r.source ?? ''] = r.n;
    return {
      run: started ? p.run : null,
      phase: !started ? 'idle' : p.phase,
      books: working ? p.books : 0,
      ...(started && p.phase === 'done' ? { lastBooks: p.books } : {}),
      queued: q.queued ?? 0,
      pending: q.pending ?? 0,
      listed: {
        rules: (counts['ready:rules'] ?? 0) - proof - (plain.rules ?? 0),
        ai: (counts['ready:ai'] ?? 0) - (plain.ai ?? 0),
        second: (counts['ready:second'] ?? 0) - (plain.second ?? 0),
        proof,
        plain: Object.values(plain).reduce((x, y) => x + y, 0),
      },
      written: (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
             WHERE stage = 4 AND library_id = ? AND state = 'applied' AND field = 'identifiers'
               AND class = 'auto' AND analysis_id >= 'bookmeter-more:new:' AND analysis_id < 'bookmeter-more:new;'`,
          )
          .get(lib) as { n: number }
      ).n,
      shared: started ? (p.write.plain?.shared ?? 0) : 0,
      writes: this.dailyWrites(),
      none: counts.none ?? 0,
      costUsd: started ? (p.spentUsd ?? 0) + (working ? p.ai.costUsd : 0) : 0,
      waiting: working ? (st.pausedDetail ?? p.ai.wait) : null,
      finishedAt: started ? p.finishedAt : null,
    };
  }

  /** What a write of the match would add today, by the card's own guards (nothing is proposed). */
  private wouldAdd(
    lib: string,
    book: Stage2Book,
    hit: BmHit,
    storesJson: string | null,
  ): Record<string, string> {
    const a = this.deps.analysis;
    const held = a.heldElsewhere(lib, book.uuid);
    const refused = a.refusesId(lib, book);
    return addedIds(
      book.identifiers,
      hit.id,
      (storesJson ? JSON.parse(storesJson) : {}) as StoreIds,
      (isbn) => a.nativelyId(hit.asin ?? null, isbn),
      (k, v) => held(k, v) || refused(k, v),
    ).added;
  }

  /** The daily pass's listed matches, a page at a time, each with what it would add. */
  listDaily(
    source: BmSource | 'proof' | 'plain' | null,
    offset: number,
    limit: number,
  ): { total: number; items: BmMatch[] } {
    const lib = this.deps.targetLibrary();
    if (!this.scoped || !lib) return { total: 0, items: [] };
    const key = this.lib();
    const PROOF = `json_extract(hit_json, '$.proof') IS NOT NULL`;
    const where = `library_id = ? AND state = 'ready' ${
      source === 'proof'
        ? `AND source = 'rules' AND ${PROOF}`
        : source === 'plain'
          ? `AND ${PLAIN_ONLY}`
          : source
            ? `AND source = ? AND NOT ${SELF_WRITING}`
            : ''
    }${found.book('calibre_uuid')}`;
    const args: unknown[] =
      source && source !== 'proof' && source !== 'plain' ? [key, source] : [key];
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM bookmeter_more_books WHERE ${where}`)
        .get(...args) as { n: number }
    ).n;
    const rows = listDb(this.db)
      .prepare(
        `SELECT calibre_uuid, hit_json, stores_json FROM bookmeter_more_books WHERE ${where}
         ORDER BY calibre_uuid LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset) as {
      calibre_uuid: string;
      hit_json: string;
      stores_json: string | null;
    }[];
    const a = this.deps.analysis;
    a.loadSnapshot(lib);
    return {
      total,
      items: rows.flatMap((r) => {
        const m = this.matchDetail(lib, 0, r.calibre_uuid, key);
        const book = a.snapshotBook(lib, r.calibre_uuid);
        if (!m || !book) return [];
        const hit = JSON.parse(r.hit_json) as BmHit;
        const self = hit.proof ? ('proof' as const) : hit.plain ? ('plain' as const) : null;
        // A self-writing match once proposed: its change as it stands.
        if (self) {
          const c = this.db
            .prepare(
              `SELECT state, evidence_json FROM proposed_changes INDEXED BY proposed_changes_book
               WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers'
                 AND analysis_id LIKE 'bookmeter-more:new:%' ORDER BY id DESC LIMIT 1`,
            )
            .get(lib, r.calibre_uuid) as { state: string; evidence_json: string } | undefined;
          if (c)
            return [
              {
                ...m,
                source: self,
                proposal: {
                  state: c.state,
                  added:
                    (JSON.parse(c.evidence_json) as { added?: Record<string, string> }).added ?? {},
                  reason: null,
                },
              },
            ];
        }
        // What a write would add today, by the card's own guards (nothing is proposed).
        const added = this.wouldAdd(lib, book, hit, r.stores_json);
        return [
          {
            ...m,
            source: self ?? m.source,
            proposal: { state: 'listed', added, reason: null },
          },
        ];
      }),
    };
  }

  // ------------------------------------------------------------ the page

  /** One match with its evidence (the lists and the spot check). */
  matchDetail(lib: string, run: number, uuid: string, rowKey = lib): BmMatch | null {
    const row = this.db
      .prepare(
        `SELECT calibre_id, labeled, state, source, hit_json, stores_json, stores_failed FROM bookmeter_more_books
         WHERE library_id = ? AND calibre_uuid = ?`,
      )
      .get(rowKey, uuid) as
      | {
          calibre_id: number;
          labeled: number;
          state: string;
          source: BmSource | null;
          hit_json: string | null;
          stores_json: string | null;
          stores_failed: number;
        }
      | undefined;
    if (!row || !row.hit_json) return null;
    const a = this.deps.analysis;
    a.loadSnapshot(lib);
    const f = a.bookmeterFacts(lib, uuid);
    // Calibre's values as the reader's snapshot has them now.
    const cal = a.snapshotBook(lib, uuid);
    const hit = JSON.parse(row.hit_json) as BmHit;
    const k = `${lib}:${uuid}`;
    const ai =
      row.source === 'ai'
        ? (['primary', 'secondary'] as const).map((role) => {
            // Several candidates: the result each model chose; one: its yes or no.
            if (hit.candidates?.length) {
              const x = this.deps.runner.answerOf(NEAR_MULTI_SPEC, role, k);
              const m = (x?.answer?.match as string | undefined) ?? null;
              return {
                model: x?.model ?? null,
                answer:
                  m === null
                    ? null
                    : m === hit.id
                      ? `chose this result (of ${hit.candidates.length})`
                      : `chose ${m}`,
                reason: (x?.answer?.reason as string | undefined) ?? null,
              };
            }
            const x = this.deps.runner.answerOf(NEAR_SPEC, role, k);
            return {
              model: x?.model ?? null,
              answer: (x?.answer?.same_book as string | undefined) ?? null,
              reason: (x?.answer?.reason as string | undefined) ?? null,
            };
          })
        : null;
    const prop = this.db
      .prepare(
        `SELECT state, new_json, evidence_json, review_reason FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND stage = 4 AND field = 'identifiers' AND analysis_id = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(lib, uuid, bookmeterAnalysisId(run)) as
      | {
          state: string;
          new_json: string;
          evidence_json: string | null;
          review_reason: string | null;
        }
      | undefined;
    // A look again lists the matches it does not write, as the daily pass does.
    const again = !this.scoped && this.state().progress.again === true;
    const added = prop?.evidence_json
      ? ((JSON.parse(prop.evidence_json) as { added?: Record<string, string> }).added ?? {})
      : {};
    return {
      uuid,
      calibreId: row.calibre_id,
      labeled: row.labeled === 1,
      source: again ? (hit.proof ? 'proof' : hit.plain ? 'plain' : row.source) : row.source,
      book: {
        calibreTitle: (cal ?? f?.book)?.title ?? null,
        calibreAuthors: (cal ?? f?.book)?.authors ?? [],
        title: f?.input.title ?? null,
        authors: f?.input.authors ?? [],
        series: f?.input.chosen?.series ?? null,
        number: f?.input.chosen?.ix ?? null,
        format: f?.input.chosen?.fmt ?? null,
      },
      result: {
        id: hit.id,
        title: hit.title,
        listTitle: hit.listTitle ?? null,
        authors: hit.authors,
        pages: hit.pages,
        url: `https://bookmeter.com/books/${hit.id}`,
        query: hit.query ?? 'stored',
      },
      reason: hit.held
        ? `${hit.reason ? `${hit.reason}; ` : ''}not written: ${hit.held}`
        : (hit.reason ?? null),
      ai,
      storesFailed: row.stores_failed === 1,
      proposal: prop
        ? { state: prop.state, added, reason: prop.review_reason }
        : again && cal && row.state === 'ready' && (hit.held || (!hit.proof && !hit.plain))
          ? { state: 'listed', added: this.wouldAdd(lib, cal, hit, row.stores_json), reason: null }
          : null,
    };
  }

  /** The new matches, a page at a time (by source), with their evidence. */
  listMatches(
    lib: string,
    run: number,
    source: BmSource | null,
    offset: number,
    limit: number,
  ): { total: number; items: BmMatch[] } {
    const where = `library_id = ? AND state = 'ready' ${source ? 'AND source = ?' : ''}${found.book('calibre_uuid')}`;
    const args: unknown[] = source ? [lib, source] : [lib];
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM bookmeter_more_books WHERE ${where}`)
        .get(...args) as { n: number }
    ).n;
    const uuids = (
      listDb(this.db)
        .prepare(
          `SELECT calibre_uuid FROM bookmeter_more_books WHERE ${where} ORDER BY calibre_uuid LIMIT ? OFFSET ?`,
        )
        .all(...args, limit, offset) as { calibre_uuid: string }[]
    ).map((r) => r.calibre_uuid);
    return {
      total,
      items: uuids.flatMap((u) => {
        const m = this.matchDetail(lib, run, u);
        return m ? [m] : [];
      }),
    };
  }

  /** The spot check's books in their order, each with its verdict. */
  listSpot(lib: string, run: number): (BmMatch & { verdict: 'right' | 'wrong' | null })[] {
    const rows = this.db
      .prepare(
        'SELECT calibre_uuid, verdict FROM bookmeter_more_spot WHERE library_id = ? ORDER BY position',
      )
      .all(lib) as { calibre_uuid: string; verdict: 'right' | 'wrong' | null }[];
    return rows.flatMap((r) => {
      const m = this.matchDetail(lib, run, r.calibre_uuid);
      return m ? [{ ...m, verdict: r.verdict }] : [];
    });
  }

  /** The card's counts: the pass's books by state and source (one covering index). */
  bookCounts(lib: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(
        `SELECT state, source, COUNT(*) AS n FROM bookmeter_more_books INDEXED BY bookmeter_more_books_state
         WHERE library_id = ? GROUP BY state, source`,
      )
      .all(lib) as { state: string; source: string | null; n: number }[])
      out[r.source ? `${r.state}:${r.source}` : r.state] = r.n;
    return out;
  }

  /** The pass's proposals by state (written, still to write, set aside). */
  proposalCounts(lib: string, run: number): Record<string, number> {
    // From the counts cleanup.db 49's triggers keep (2026-11-30: counted on every card poll).
    return proposalCountsByState(this.db, {
      library: lib,
      stage: 4,
      analysis: bookmeterAnalysisId(run),
      fields: ['identifiers'],
      states: ['proposed', 'queued', 'applied', 'skipped', 'undone'],
    });
  }

  /**
   * The write's pace from its last finished batches (at most 5, the waits between them included,
   * so the time left is wall-clock; a restart long ago falls out of the window): the time from
   * the first one's planning to the last one's end, and their items. Null before one finished.
   */
  writePace(batchIds: string[]): { ms: number; items: number } | null {
    const recent = batchIds.slice(-12);
    if (!recent.length) return null;
    const rows = this.db
      .prepare(
        `SELECT created_at, finished_at, item_count FROM batches
         WHERE id IN (${recent.map(() => '?').join(', ')}) AND finished_at IS NOT NULL
         ORDER BY finished_at DESC LIMIT 5`,
      )
      .all(...recent) as { created_at: number; finished_at: number; item_count: number }[];
    if (!rows.length) return null;
    const first = Math.min(...rows.map((r) => r.created_at));
    const items = rows.reduce((a, r) => a + r.item_count, 0);
    return rows[0].finished_at > first && items > 0
      ? { ms: rows[0].finished_at - first, items }
      : null;
  }

  /** The open requests of a phase (its waiters not answered yet). */
  openRequests(steps: ('q1' | 'q2' | 'stores')[]): number {
    const inList = steps.map(() => '?').join(', ');
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_more_waiters WHERE library_id = ? AND ready = 0 AND step IN (${inList})`,
        )
        .get(this.lib(), ...steps) as { n: number }
    ).n;
  }

  private readyWaiters(steps: ('q1' | 'q2' | 'stores')[]): number {
    const inList = steps.map(() => '?').join(', ');
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM bookmeter_more_waiters WHERE library_id = ? AND ready = 1 AND step IN (${inList})`,
        )
        .get(this.lib(), ...steps) as { n: number }
    ).n;
  }

  /** The AI check's batches still at a provider (the card says what it waits for). */
  openAiBatches(): {
    model: string;
    provider: string;
    requests: number;
    submittedAt: number;
    providerStatus: string | null;
    stalled: boolean;
  }[] {
    return (
      this.db
        .prepare(
          `SELECT model, provider, requests, submitted_at, provider_status, error FROM ai_batches
           WHERE state = 'submitted' AND stage IN (?, ?) ORDER BY submitted_at`,
        )
        .all(NEAR_SPEC.stage, NEAR_MULTI_SPEC.stage) as {
        model: string;
        provider: string;
        requests: number;
        submitted_at: number;
        provider_status: string | null;
        error: string | null;
      }[]
    ).map((b) => ({
      model: b.model,
      provider: b.provider,
      requests: b.requests,
      submittedAt: b.submitted_at,
      providerStatus: b.provider_status,
      stalled: (b.error ?? '').startsWith('stalled'),
    }));
  }

  /** Is there work in the queue that only this pass waits on (the fetch helper's alert). */
  hasFetchWork(): boolean {
    return !!this.db.prepare('SELECT 1 FROM bookmeter_more_waiters WHERE ready = 0 LIMIT 1').get();
  }
}

/** A match on the page: the book, Bookmeter's result, why it was accepted, what is added. */
export interface BmMatch {
  uuid: string;
  calibreId: number;
  labeled: boolean;
  /** proof, plain: the daily pass's two-proof and same-title rules (stored under their source). */
  source: BmSource | 'proof' | 'plain' | null;
  book: {
    calibreTitle: string | null;
    calibreAuthors: string[];
    title: string | null;
    authors: string[];
    series: string | null;
    number: number | null;
    format: string | null;
  };
  result: {
    id: string;
    title: string;
    listTitle: string | null;
    authors: string[];
    pages: number | null;
    url: string;
    query: string;
  };
  reason: string | null;
  ai: { model: string | null; answer: string | null; reason: string | null }[] | null;
  storesFailed: boolean;
  proposal: { state: string; added: Record<string, string>; reason: string | null } | null;
}

// ---------------------------------------------------------------- pure parts

/** A stored hit without the pass's own keys. */
function plainHit(h: BookmeterHit | BmHit): BookmeterHit {
  return {
    id: h.id,
    title: h.title,
    ...(h.listTitle !== undefined ? { listTitle: h.listTitle } : {}),
    authors: h.authors,
    pages: h.pages,
  };
}

/**
 * One book's stored search answer decided again: the cached page read with today's parser (the
 * whole titles; the stored hits when the page is gone), acceptBookmeter (today's checks, then
 * the chosen rules); else the closest result when it fails exactly one check (the AI check), or
 * the second search when there were no results (bonus stories and omnibus editions left out).
 */
export function decideStored(
  f: BookmeterFacts,
  queue: Pick<FetchQueue, 'readAnswer'>,
): {
  state: 'matched' | 'near' | 'second' | 'none' | 'left-out';
  hit?: BmHit;
  failed?: Check | typeof MULTI;
} {
  const stored = f.bookmeter.hits ?? [];
  if (!stored.length) {
    const k = f.kind ?? '';
    return k === 'bonus' || k === 'omnibus' ? { state: 'left-out' } : { state: 'second' };
  }
  const body = f.searchRequest !== null ? queue.readAnswer(f.searchRequest) : null;
  const parsed = body ? parseBookmeterSearch(body) : [];
  // The page as it was stored (the same results, now with their whole titles).
  const hits =
    parsed.length === stored.length && parsed.every((h, i) => h.id === stored[i].id)
      ? parsed
      : stored;
  const acc = acceptBookmeter(hits, f.input);
  if (acc.hit) return { state: 'matched', hit: { ...plainHit(acc.hit), reason: acc.reason } };
  const own = (f.input.own ?? [])
    .filter((t): t is string => typeof t === 'string')
    .map((t) => nfkc(t));
  const edOk = (title: string) => !editionNotes(title).some((n) => !own.some((t) => t.includes(n)));
  const decided = chosenDecision(
    hits.map((h) => ({
      ...h,
      title: h.listTitle ?? h.title,
      full: h.listTitle !== undefined ? h.title : null,
    })),
    { ...f.input.chosen!, title: f.input.title, authors: f.input.authors },
    edOk,
  );
  const c = decided.closest;
  // Several results that each fail only one check: the AI check sees all of them.
  const candidates = hits.flatMap((h, i) =>
    decided.failed[i].length === 1 ? [{ ...plainHit(h), failed: decided.failed[i][0] }] : [],
  );
  if (c && c.failed.length === 1 && candidates.length > 1) {
    return {
      state: 'near',
      hit: {
        ...plainHit(hits[c.index]),
        reason: `${candidates.length} results fail only one check`,
        candidates,
      },
      failed: MULTI,
    };
  }
  if (c && c.failed.length === 1) {
    const orig = hits[c.index];
    return {
      state: 'near',
      hit: { ...plainHit(orig), reason: `the closest result fails the ${c.failed[0]} check` },
      failed: c.failed[0],
    };
  }
  return { state: 'none' };
}

/** The AI check's evidence (step 1's, field for field). */
export function nearEvidence(f: BookmeterFacts, hit: BmHit, failed: Check): NearEvidence {
  const c = f.input.chosen!;
  return {
    book: {
      title: f.input.title,
      fileTitle: c.opfTitle ?? null,
      calibreTitle: c.calTitle,
      authors: f.input.authors,
      series: c.series,
      number: c.ix ?? null,
    },
    result: { title: hit.title, authors: hit.authors, pages: hit.pages },
    failedCheck: failed,
  };
}

/** The candidates' question evidence: the book with its store titles, every one-check result. */
export function nearMultiEvidence(f: BookmeterFacts, hit: BmHit): NearMultiEvidence {
  return {
    book: { ...nearEvidence(f, hit, 'title').book, storeTitles: f.storeTitles },
    results: (hit.candidates ?? []).map((c) => ({
      id: c.id,
      title: c.title,
      authors: c.authors,
      pages: c.pages,
      failedCheck: c.failed,
    })),
  };
}

/**
 * Stage 4's own identifiers for a Bookmeter match (proposals.ts): add-only, never an id Calibre
 * already has; BOOK☆WALKER's only when the book has none; Natively's by the ISBN (or the ASIN).
 * Never an id another book of the library holds that is not this book's copy or edition (the
 * user, 2026-11-28: two books carry the same id only when they are the same book).
 */
export function addedIds(
  current: Record<string, string>,
  bookmeterId: string,
  st: StoreIds,
  natively: (isbn: string | null) => string | null,
  heldElsewhere: (key: string, value: string) => boolean = () => false,
): { ids: Record<string, string>; added: Record<string, string> } {
  const ids: Record<string, string> = { ...current };
  const added: Record<string, string> = {};
  const add = (k: string, val: string | null | undefined) => {
    if (!val || ids[k] === val) return;
    if (ids[k] && ids[k] !== val) return;
    if (heldElsewhere(k, val)) return;
    ids[k] = val;
    added[k] = val;
  };
  add('bookmeter', bookmeterId);
  add('isbn', st.isbn);
  add('rakuten', st.rakuten);
  add('honto', st.honto);
  add('ebookjapan', st.ebookjapan);
  add('unext', st.unext);
  if (!ids.bookwalker) add('bookwalker', st.bookwalker);
  add('natively', natively(st.isbn ?? null));
  return { ids, added };
}

/** Is stage 4 finished enough for the pass (its analysis, one-time passes and AI check). */
export function stage4Finished(db: Database.Database, libraryId: string, aiDone: boolean): boolean {
  const p = getStage(db, libraryId, 4).progress as { phase?: string } | null;
  return !!p && p.phase === 'done' && oneTimePassesDone(p as never) && aiDone;
}

// ---------------------------------------------------------------- the card's bar

export interface BmBar {
  phase: BmPhase;
  done: number;
  total: number | null;
  /** The time left; null until there is something to measure from. */
  leftMs: number | null;
  /** True once the pace is this run's own (else counted at Bookmeter's interval, at most). */
  measured: boolean;
}

/** Answers a rate is measured from before it is trusted (as stage 4's time left: eta.ts). */
const MIN_MEASURED = 30;

/**
 * The phase's bar and time left, from what is open now at the pace measured in this phase
 * (WP20 lessons 4). A second-search Q1 that finds nothing asks one Q2: counted at most.
 */
export function bookmeterBar(
  p: BmProgress,
  now: number,
  x: {
    ai: {
      queued: number;
      sent: number;
      answered: number;
      blocked: number;
      invalid: number;
      failed: number;
    };
    /** Questions in batches still at a provider (their answers come all at once, or never). */
    aiInBatches?: number;
    openSearches: number;
    openQ1: number;
    openStores: number;
    intervalSeconds: number;
    /** The write: books written or skipped, all of the run's proposals, the recent batches' pace. */
    write?: { done: number; total: number; pace: { ms: number; items: number } | null };
  },
): BmBar | null {
  const since = (at: number | null) => (at === null ? 0 : Math.max(0, now - at));
  const pace = (rate: { at: number; done: number } | null, done: number) => {
    const n = rate ? done - rate.done : 0;
    return rate && n >= MIN_MEASURED
      ? { ms: since(rate.at) / n, measured: true }
      : { ms: x.intervalSeconds * 1000, measured: false };
  };
  switch (p.phase) {
    case 'match': {
      const done = p.counts.looked;
      const ok = done >= 200 && p.phaseStartedAt !== null;
      return {
        phase: 'match',
        done,
        total: p.books || null,
        leftMs: ok ? (since(p.phaseStartedAt) / done) * Math.max(0, p.books - done) : null,
        measured: ok,
      };
    }
    case 'ai': {
      const done = x.ai.answered + x.ai.blocked + x.ai.invalid + x.ai.failed;
      const total = done + x.ai.queued + x.ai.sent;
      const n = p.ai.rate ? done - p.ai.rate.done : 0;
      const ok = !!p.ai.rate && n >= MIN_MEASURED;
      // A batch at a provider answers all at once (or, stalled, is cancelled and asked again
      // one call each): the measured rate says nothing about it, so only the questions outside
      // batches are timed, and none while only batches are left (found live 2026-11-23: "about
      // 1 min left" for 40 min while gpt-6-luna's batch of 500 sat at OpenAI).
      const rest = Math.max(0, total - done - (x.aiInBatches ?? 0));
      return {
        phase: 'ai',
        done,
        total,
        leftMs: ok && rest > 0 ? (since(p.ai.rate!.at) / n) * rest : null,
        measured: ok,
      };
    }
    case 'second': {
      const done = Math.max(0, p.second.asked - x.openSearches);
      const sp = pace(p.second.rate, done);
      return {
        phase: 'second',
        done,
        total: p.second.asked + x.openQ1,
        leftMs: p.second.enqueued ? (x.openSearches + x.openQ1) * sp.ms : null,
        measured: sp.measured,
      };
    }
    case 'proof': {
      const pr = p.proof;
      if (!pr) return null;
      const done = Math.max(0, pr.asked - x.openStores);
      const sp = pace(pr.rate ?? null, done);
      return {
        phase: 'proof',
        done,
        total: pr.asked,
        leftMs: pr.enqueued ? x.openStores * sp.ms : null,
        measured: sp.measured,
      };
    }
    case 'stores': {
      const sp = pace(p.stores.rate, p.stores.answered);
      return {
        phase: 'stores',
        done: p.stores.answered,
        total: p.stores.asked,
        leftMs: p.stores.enqueued ? x.openStores * sp.ms : null,
        measured: sp.measured,
      };
    }
    case 'write': {
      const w = x.write;
      if (!w) return null;
      const ok = !!w.pace && w.pace.items >= MIN_MEASURED;
      return {
        phase: 'write',
        done: w.done,
        total: w.total,
        leftMs: ok ? (w.pace!.ms / w.pace!.items) * Math.max(0, w.total - w.done) : null,
        measured: ok,
      };
    }
    case 'propose':
      return {
        phase: 'propose',
        done:
          p.propose.proposed +
          p.propose.held +
          p.propose.nothing +
          p.propose.yours +
          (p.propose.otherCut ?? 0) +
          (p.propose.listed ?? 0) +
          (p.propose.reviewed ?? 0),
        total: null,
        leftMs: null,
        measured: false,
      };
    default:
      return null;
  }
}
