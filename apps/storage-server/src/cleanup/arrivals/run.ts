/**
 * The Calibre library's new arrivals (WP20g, plan sections 10 and 11; plan approved 2026-11-22):
 * books added by hand in Calibre and EPUBs imported from the source folders, through stages 1-5
 * with the cleanup's own rules, gates and guards.
 *
 * A run, its phases resumable and each with its bar (the run's progress in calibre_arrival_runs):
 *
 *   scan      each source folder walked (read only), the catalog brought up to date
 *   archives  zip/rar/7z and split sets listed and their EPUBs unpacked into _extracted/ by the
 *             linking sidecar (in Preview too)
 *   identify  each new settled EPUB read (title and authors as its OPF says them; an EPUB the
 *             reader's import can't open is "Not imported"); other formats listed. Hashed only
 *             when its size is one of a file you removed (else when compare or an add needs it)
 *   compare   each against the library: identical files (stage 1's file_facts), the same text
 *             (compare.ts: stage 3's reader, index and rules), the better copy (stage 3's order)
 *   plan      what would be added. Preview ends its import here; a folder's first run is a
 *             Preview whatever the mode; runs that start after it add when the card is On
 *   add       (On) add batches through the apply sidecar (calibredb add)
 *   index     the reader's index shows the added books; each added EPUB checked against its file
 *   stages    the run's books (added now, and books added by hand in Calibre once settled)
 *             through stage 1 → stage 3 → their removals → stage 2 → its write → stage 4 (the
 *             lookups, the AI check with J, one spelling and the order of their series) → its
 *             write → stage 5 → its write, each write through the stage's own batch planner with
 *             the run's analysis id; in Preview the proposals are made and nothing is written
 *   check     every field written compared with Calibre's metadata.db (the reader's snapshot)
 *   report    the run's summary, the digest line, an alert when it found new review items
 *
 * Re-run, don't fork: every decision is the stages' own code (stage passes, compare.ts, stage 4's
 * arrivalView, stage4-ai.ts, stage5-pass.ts). Where the Calibre version differs from the
 * audiobooks' stage 7: the stages are run on the run's books instead of re-analysing the library
 * (53,000 books: a re-analysis stats every EPUB and measures every pair again), duplicates are
 * decided before a file is added, and writes go in the cleanup's stage order with the reader's
 * index between them.
 */
import { dropRefused } from '../stage5/en/holds';
import { canonicalTags, currentTagNames } from '../stage5/tag-names';
import Database from 'better-sqlite3';
import type { PagesState } from '../../ocr/ocr-jobs';
import type { MokuroDoc } from '../../ocr/ocr-text';
import fs from 'fs';
import path from 'path';
import { snapshotFile } from '../../calibre/indexer';
import { getLibrary } from '../../calibre/libraries';
import { resolveInside, statFile } from '../../calibre/source-fs';
import type { Stage3Reader } from '../../counts/book-text-worker';
import type { Stage3Lang } from '../stage3-lang';
import type { AiRunner } from '../../ai/runner';
import { DISK_OWNERS, type DiskLock } from '../disk-lock';
import { readFileMetadata } from '../file-metadata';
import { getSettings, type ArrivalPair } from '../settings';
import { loopLagMs } from '../loop-lag';
import {
  hashSourceFile,
  Pacer,
  readSnapshotBooks,
  readSnapshotBooksAsync,
  readSnapshotPresence,
  type SnapshotBook,
} from '../stage1';
import type { Stage2Analysis } from '../stage2';
import type { Stage2Batches } from '../stage2-batches';
import { readBack, type WrittenChange } from './read-back';
import { COPY_GONE, type BatchService } from '../batches';
import { calibreNameBytes, NAME_MAX_BYTES } from '../stage2-rules';
import { fitTitle, UNKNOWN_ID } from '../title-fit';
import { namesFromTwin, twinNames, twinNeeded, type FileNames } from './edition-names';
import { getStage } from '../stages';
import type { Stage4Analysis, Stage4Progress } from '../stage4/analysis';
import { arrivalAnalysisId } from '../stage4/analysis';
import { clockNow, nextScheduledRun, scheduledRunDue } from '../audio/arrivals-schedule';
import { ArrivalBatches } from './add-batches';
import { BookArchives } from './archives';
import { classifyName, CONVERTED, lookAgain, settled, sniffFormat, walkSource } from './catalog';
import {
  ArrivalConversions,
  CONVERT_SIDECAR_VERSION,
  type ConvertJob,
  type UnitRow,
} from './convert';
import { versionAtLeast, type FetchQueue } from '../stage4/queue';
import {
  coverDistance,
  IDENTIFY_VERSION,
  identifyStep,
  frontAndBackPages,
  pagesIsbnStep,
  identityKeys,
  libraryIdentity,
  storeHashes,
  nameKey,
  oneSpelling,
  volumeKey,
  type Identity,
  type IdentifyState,
  type LibraryManga,
} from './identify-pictures';
import { groupUnits, neededOthers } from './measure-plan';
import {
  BOOKS_PER_COMPARE,
  buildLibraryLookup,
  candidatePairsOf,
  copyNewSketches,
  copySketchAs,
  dropCrossSketches,
  dropNewSketches,
  judgePair,
  libraryQuality,
  measurePairs,
  qualityOfFile,
  readNewText,
  saveLibraryText,
  type CompareDeps,
  type MeasuredPair,
  type NewText,
  type Quality,
} from './compare';
import {
  addCopyReview,
  askDetail,
  askVerdict,
  chooseForFile,
  libraryChoices,
  pairOf,
  progressMoves,
  reopenSkippedStep,
  type BookChoice,
} from './choices';
import { questionGroup } from './question-groups';
import { SourcePacer, hashSource, insideSources, lstatSource, sourcesWritable } from './sources-fs';
import {
  ensureLibraryPictures,
  matchNewPictures,
  readLibraryPictures,
  type NewPictureBook,
  type PictureLibrary,
  type PictureVerdictOf,
} from './pictures';
import { epubPageHashes, sameInTwoLayouts } from './layouts';
import { otherScanVerdict } from './other-scan';
import { openStage3Cache } from '../stage3';
import { DEFAULT_PICTURE_RULES } from '../stage3-pictures';
import type { ImageFact } from '../stage3-rules';
import type { PageHashes } from './extras';
import {
  hasReaderData,
  libraryHashesOfSize,
  proposeStage3Removal,
  stage1Pass,
  stage2Pass,
  statBooks,
  type PassDeps,
  type PassReview,
} from './stage-passes';
import { ArrivalStage4Ai, emptyArrivalAi, type ArrivalAiProgress, type JGate } from './stage4-ai';
import { ArrivalStage5, emptyStage5Pass, type Stage5PassProgress } from './stage5-pass';
import { SiteTags } from '../stage5/site-tags';
import { MangaCatalogs } from '../stage5/catalogs/store';
import { MOVE_STAGE } from '../field-stages';
import type { MovePass } from '../move/pass';
import type { LangMovePass } from '../move/lang-pass';
import { getLangMoveState, langMoveArrivalsAnalysisId } from '../move/lang-state';
import { waitsForCount } from '../move/select';
import { INHERIT_WRITING, type InheritPass } from '../inherit/pass';
import { ID_PASS_MORE } from '../shared-ids/pass';
import { checkArrivalIsbns, type ArrivalIsbnState } from '../stage4/arrival-isbns';
import type { WaitReason } from '../../progress/types';
import { clearStep, restoreStep, saveStep, showStep, waitFor } from './step-line';
import { getMoveState, moveArrivalsAnalysisId } from '../move/state';
import { isMangaLibrary } from '../format-gate';
import type { EnStage4 } from '../stage4/en/analysis';
import { emptyEn4ArrivalAi, type En4Ai, type En4ArrivalAi } from '../stage4/en/ai-step';
import type { En4Write, En4WriteProgress } from '../stage4/en/write';
import { emptyEn5ArrivalView, type En5, type En5ArrivalView } from '../stage5/en/step';

/** English books part I: an English library's stages, as the run uses them. */
export interface EnglishStages {
  en4: EnStage4;
  en4Ai: En4Ai | null;
  en4Write: En4Write | null;
  en5: En5 | null;
}

/** English books part I: an English run's stages 4 and 5 of its own books. */
export interface EnRunProgress {
  /** Stage 4 read the run's books again after its stage-2 write was in the reader's snapshot. */
  read4?: boolean;
  /** The lookups' states of the run's books when they were done. */
  lookups?: { decided: number; errors: number };
  ai4?: En4ArrivalAi;
  /** The stage-4 proposals of the run's books (under the run's analysis). */
  proposed4?: {
    books: number;
    auto: Record<string, number>;
    review: Record<string, number>;
    held: En4WriteProgress['held'];
  };
  s5?: En5ArrivalView;
  /** Why the run proposed no stage-5 change (null: it did). */
  s5Note?: string | null;
}

/** The names shown on /cleanup's disk line (a run is one library's at a time). */
export const DISK_OWNER: string = DISK_OWNERS.calibreArrivals;
/** The linking sidecar's archive batches hold the disk under their own name. */
export const ARCHIVE_OWNER: string = DISK_OWNERS.calibreArrivalsArchives;

export type RunPhase =
  | 'scan'
  | 'archives'
  | 'convert'
  | 'identify'
  | 'compare'
  | 'confirm'
  | 'plan'
  | 'add'
  | 'index'
  | 'stage1'
  | 'stage3'
  | 'removals'
  | 'inherit'
  | 'language'
  | 'stage2'
  | 'write2'
  | 'stage4'
  | 'ai'
  | 'write4'
  | 'stage5'
  | 'write5'
  | 'check'
  | 'move'
  | 'langmove'
  | 'ids'
  | 'report'
  | 'done';

/** Stage 1's parts on the run's books: their files' sizes, then the library's of those sizes. */
const STAGE1_PARTS = ['stat', 'match'] as const;
/** The AI step's parts while the models answer: the first pair, then the stronger pair. */
const AI_PARTS = ['cheap', 'strong'] as const;
/** Stage 4's parts on the run's books: reading their files, then the online lookups. */
const STAGE4_PARTS = ['read', 'lookups'] as const;

/**
 * WP20g run 7 (2026-11-26): a run's books that stage 4 never read (the read was cut by a restart
 * before stage4Read existed) go through stages 4-5 and the move in a new run of their own, which
 * starts at stage 4 (stages 1-3 and 2's write were done for them in the first run). One time, by
 * `cli cleanup arrivals-continue <run>`; refused while a run goes on.
 */
export function continueArrivalsStage4(
  db: Database.Database,
  fromRunId: number,
  present: (libraryId: string) => Map<number, string>,
): { runId: number; books: number } {
  // One run at a time across the libraries (manga part B).
  const going = db
    .prepare('SELECT current_run FROM calibre_arrivals_state WHERE current_run IS NOT NULL LIMIT 1')
    .get() as { current_run: number } | undefined;
  if (going) throw new Error(`Run ${going.current_run} is going on`);
  const from = db
    .prepare('SELECT state, mode, progress_json FROM calibre_arrival_runs WHERE id = ?')
    .get(fromRunId) as { state: string; mode: string; progress_json: string } | undefined;
  if (!from || from.state !== 'done' || from.mode !== 'on')
    throw new Error(`Run ${fromRunId} is not a finished On run`);
  const fp = JSON.parse(from.progress_json) as RunProgress;
  if (!fp.libraryId) throw new Error('The run has no library');
  // Manga part B: the run's own library's state row.
  const state = db
    .prepare('SELECT mode FROM calibre_arrivals_state WHERE library_id = ?')
    .get(fp.libraryId) as { mode: string } | undefined;
  if (!state) throw new Error('No new-arrivals state');
  if (state.mode !== 'on') throw new Error('New arrivals must be On');
  const books = present(fp.libraryId);
  const read = new Set(
    (
      db
        .prepare('SELECT calibre_uuid FROM stage4_books WHERE analysis_id = ?')
        .all(arrivalAnalysisId(fromRunId)) as { calibre_uuid: string }[]
    ).map((r) => r.calibre_uuid),
  );
  const pick = (ids: number[]) =>
    ids.filter((id) => {
      const uuid = books.get(id);
      return uuid !== undefined && !read.has(uuid);
    });
  const p = emptyProgress();
  p.phase = 'stage4';
  p.libraryId = fp.libraryId;
  p.pairs = fp.pairs.map((x) => ({ ...x, firstRun: false }));
  p.scope = { import: pick(fp.scope.import), hand: pick(fp.scope.hand) };
  p.followUp = `stage4:${fromRunId}`;
  p.indexSeen = true;
  const n = p.scope.import.length + p.scope.hand.length;
  if (!n) throw new Error(`Every book of run ${fromRunId} was read by stage 4`);
  const runId = db.transaction(() => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, started_at, progress_json, library_id)
           VALUES ('now', 'on', 'running', 'stage4', ?, ?, ?)`,
        )
        .run(Date.now(), JSON.stringify(p), fp.libraryId).lastInsertRowid,
    );
    db.prepare(
      'UPDATE calibre_arrivals_state SET current_run = ?, updated_at = ? WHERE library_id = ? AND current_run IS NULL',
    ).run(id, Date.now(), fp.libraryId);
    return id;
  })();
  return { runId, books: n };
}

/** The key of the step the bar counts: its phase and its part or compare stage. */
export function paceKey(p: RunProgress): string {
  return `${p.phase}:${p.phase === 'compare' && p.cmp ? p.cmp.stage : (p.part?.name ?? '')}`;
}

/** The bar's done count (bytes when the step counts bytes). */
export function barDone(p: RunProgress): number {
  const c = p.counts[p.phase];
  if (!c) return 0;
  return c.bytesTotal !== undefined && c.bytesTotal > 0 ? (c.bytesDone ?? 0) : c.done;
}

export const PACE_WINDOW_MS = 60 * 60_000;

/** Keeps a mark of the step's done count about every minute, for the last hour and one before. */
export function notePace(p: RunProgress, now = Date.now()): void {
  if (p.waitingSince !== undefined) return;
  const key = paceKey(p);
  if (!p.pace || p.pace.key !== key) p.pace = { key, marks: [] };
  const marks = p.pace.marks;
  const last = marks[marks.length - 1];
  const done = barDone(p);
  if (last && done < last[1]) marks.length = 0;
  if (!last || now - last[0] >= 60_000 || done < last[1]) marks.push([now, done]);
  while (marks.length > 2 && now - marks[1][0] >= PACE_WINDOW_MS) marks.shift();
}

export const RUN_PHASES: readonly RunPhase[] = [
  'scan',
  'archives',
  'convert',
  'identify',
  'compare',
  'confirm',
  'plan',
  'add',
  'index',
  'stage1',
  'stage3',
  'removals',
  'inherit',
  'language',
  'stage2',
  'write2',
  'stage4',
  'ai',
  'write4',
  'stage5',
  'write5',
  'check',
  'move',
  'langmove',
  'ids',
  'report',
  'done',
];

/** A phase's own count of what it has done and has in all (for the bar). */
export interface PhaseCount {
  done: number;
  total: number;
  /** Bytes for the reading phases (the time left goes by bytes there). */
  bytesDone?: number;
  bytesTotal?: number;
}

/** The compare phase's stages (each resumable from the catalog). */
export type CompareStage =
  | 'library'
  | 'identical'
  | 'text'
  | 'pairs'
  | 'measure'
  | 'pictures'
  | 'decide';
/** The compare step's parts in the order they run (the card shows "part N of 6"). */
export const COMPARE_STAGES: CompareStage[] = [
  'library',
  'identical',
  'text',
  'pairs',
  'measure',
  'pictures',
  'decide',
];

/** What the compare phase keeps in a new file's catalog row (facts_json). */
export interface CompareFacts {
  title?: string | null;
  text?: {
    chars: number;
    importChars: number;
    kind: NewText['kind'];
    marker: string | null;
    imageOnly: boolean;
    error: string | null;
    ruby: number;
    toc: number;
    samples: number;
    fileTitle: string | null;
    vertical: boolean | null;
    imageEntries: number;
  };
  /** Candidate pairs this book owns (the other copy's key). */
  cands?: number[];
  /**
   * Library pairs measured while the book was read (the library lookup): the library books
   * measured and their verdicts. Only those the whole index proposes count (`covered`).
   */
  early?: { measured: number[]; verdicts: MeasuredPair[] };
  /** The candidates whose verdict came from `early` (not measured again). */
  covered?: number[];
  verdicts?: MeasuredPair[];
  measured?: boolean;
  compared?: boolean;
  /** Manga part B: the other libraries this file was checked against, and those verdicts. */
  crossChecked?: string[];
  crossVerdicts?: (MeasuredPair & { library: string })[];
  [k: string]: unknown;
}

/** A catalog file the run added to Calibre. */
interface AddedFile {
  id: number;
  sha256: string;
  size: number;
  /** When the add phase ended (every index-step check of the book came after it). */
  decided_at: number;
  facts_json: string | null;
}

export interface RunProgress {
  phase: RunPhase;
  phaseStartedAt: number;
  phaseStartDone: number;
  /** Time spent per phase (ms), waits for the disk left out. */
  times: Record<string, number>;
  counts: Partial<Record<RunPhase, PhaseCount>>;
  waiting: string | null;
  /**
   * The wait the line names, with its reason and since when (step-line.ts waitFor; null while
   * work goes on). The stall alert leaves a recorded wait alone (run-stall-alert.md).
   */
  wait?: { reason: WaitReason; since: number } | null;
  pairs: { key: string; source: string; libraryId: string; firstRun: boolean }[];
  libraryId: string | null;
  /**
   * Manga part B: the other libraries a new copy is checked against (identical files, same
   * text). Absent in a run made before (it checks its own library only, as it did).
   */
  otherLibraries?: string[];
  /**
   * English books part A (Q18 (a)): those of otherLibraries in another language (or with no
   * rules), checked for identical files only, never for the same text or pictures. Absent when
   * every other library shares the run's language (as every run made before).
   */
  identicalOnly?: string[];
  /** The run's books (Calibre ids) by where they came from. */
  scope: { import: number[]; hand: number[] };
  /** Pairs measured in compare: file id -> the library copy it lost to or beat. */
  betterOf: Record<string, { calibreId: number; uuid: string; pair: Record<string, unknown> }>;
  /** The compare phase's stage and its own start (the bar's pace). */
  cmp?: {
    stage: CompareStage;
    cursor: number;
    startedAt: number;
    startDone: number;
    /** Manga part D1: every library's picture books have page facts for the index. */
    picLibraries?: boolean;
    /**
     * The library books the pictures part reads first (counted on the bar, with its time left),
     * and the new picture books' count it puts back afterwards.
     */
    picLibTotal?: number;
    /** Each library's books still to read after its last call (a call cut short counts them). */
    picLibLeft?: number[];
    picNewTotal?: number;
  };
  /**
   * Manga part B: the check against the other libraries after the run's own (p.otherLibraries):
   * which library, its part, the cursor, and its candidate pairs (new book, library book).
   */
  cross?: {
    at: number;
    stage: 'library' | 'identical' | 'text' | 'measure' | 'decide';
    cursor: number;
    pairs?: { a: number; b: number }[];
  };
  /**
   * The part of another phase that runs in parts counted on their own (stage 1's file sizes,
   * then its same-size books; the AI's first pair, then the stronger pair), with its own start
   * (the bar's pace). WP20g run 7, 2026-11-25: steps without a count showed no time left and
   * the bar jumped from step to step.
   */
  part?: { name: string; index: number; count: number; startedAt: number; startDone: number };
  /**
   * Since when the run waits for another stage's analysis. The bar shows no time left meanwhile,
   * and the wait is taken out of the pace when the run goes on (WP20g, 2026-11-24: a two-hour
   * wait for stage 2 showed "about 82 h left").
   */
  waitingSince?: number;
  /** The add step planned its batches (before: it reads the books to add, counted on the bar). */
  addPlanned?: boolean;
  /** The index step saw every added book in the reader's snapshot (its slices skip the check). */
  indexSeen?: boolean;
  reviews: number;
  stage4: Stage4Progress | null;
  ai: ArrivalAiProgress | null;
  s5: Stage5PassProgress | null;
  /** English books part I: an English run's stages 4 and 5 (absent for every other run). */
  en?: EnRunProgress;
  jGate: JGate | null;
  /** Batches the run planned per stage (ids), and what they wrote. */
  /** Why a run started besides its trigger: 'settle' (files waiting to settle have settled). */
  followUp?: string;
  /** The folders (pair keys) this run read to the end: a follow-up run then looks only at the waiting files. */
  walked?: string[];
  /**
   * What the run waited for before a write: per phase, the safety checks that failed (their
   * labels, every one seen during the wait) and from when to when.
   */
  checkWaits?: Partial<Record<RunPhase, { failing: string[]; since: number; until: number }>>;
  writes: Record<
    string,
    {
      batches: string[];
      applied: number;
      failed: number;
      /** Proposed but not written: a field paused by its gate (held as for the cleanup). */
      held?: number;
      heldWhy?: string | null;
    }
  >;
  check: { fields: number; same: number; differ: { calibreId: number; field: string }[] } | null;
  /**
   * S5_REDO_VERSION this run's held stage-5 changes were proposed again at (2026-12-06: the
   * library's stage 5 had deleted them; arrivals runs 23-46 of manga-library had written none).
   */
  s5Redo?: number;
  /**
   * Manga part A: the run's books tagged マンガ or 画像のみ after stage 5's tags were written,
   * moved to the manga library in the same run (its card's mode: Preview lists, On moves).
   */
  move?: {
    tagged: number;
    auto: number;
    held: Record<string, number>;
    batches: string[];
    moved: number;
    note: string | null;
  } | null;
  /** When the move step began waiting for the reader to count the run's tagged books. */
  moveCountWaitSince?: number | null;
  /**
   * Move books by language: the run's books read and decided before stage 2 (the user's answer
   * to Q6). With the move On, the books it moves are left out of this library's stages 2-5
   * (`skip`) and moved in the same run (phase langmove); in Preview they are only counted and go
   * through the stages here. Null: the move is Off, or the library takes no part.
   */
  /** One pipeline P1: the run's new ISBNs judged by their openBD records before the write. */
  isbns?: ArrivalIsbnState;
  /** One pipeline P1: how many of the id cards' daily passes this run has finished. */
  idsDone?: number;
  lang?: {
    checked: number;
    auto: string[];
    skip: boolean;
    review: number;
    already: number;
    other: Record<string, number>;
    proposed: boolean;
    batches: string[];
    moved: number;
    note: string | null;
  } | null;
  /**
   * Stage 4 has read every book of the run (WP20g run 7, 2026-11-26: the read was one pass with
   * no record of its end, and a restart in it left ~10,000 books unread and never looked up).
   */
  stage4Read?: boolean;
  /**
   * The step's done count over the last hour (time, done), for the bar's time left from the
   * recent pace (WP20g run 10, 2026-11-26: stage 4's lookups said "1 h 57 min" for two hours,
   * the average since the part's start counting the first, fast books with saved answers).
   */
  pace?: { key: string; marks: [number, number][] };
  cost: number;
}

/**
 * How long the check step waits for a copy of Calibre's metadata.db that holds the run's last
 * write, after that write; then it says what the copy shows (a run never waits for good).
 */
const READ_BACK_WAIT_MS = 10 * 60_000;

/** How many kept copies a run's report names; the total is always given. */
const KEPT_CHANGED_NAMED = 100;

export interface RunReport {
  mode: 'analyse' | 'on';
  outcomes: Record<string, number>;
  formats: Record<string, number>;
  added: number;
  hand: number;
  written: Record<string, number>;
  held?: Record<string, number>;
  reviews: number;
  newReview: number;
  bestGuesses: number;
  existingSeriesChanges: number;
  aiCost: number;
  check: RunProgress['check'];
  /**
   * Copies the run was to remove and kept, because the copy or the one it was matched with was
   * changed meanwhile (the user, 2026-12-25: "keep that one book and name it in the report").
   * Absent when there are none; `books` holds the first KEPT_CHANGED_NAMED.
   */
  keptChanged?: { total: number; books: { calibreId: number; title: string; why: string }[] };
  /** The safety checks the run waited for, per phase (absent when it waited for none). */
  checkWaits?: RunProgress['checkWaits'];
  /**
   * English books part I: the run's changes still proposed per stage (automatic and review), so
   * a Preview shows what On would write. Only in an English run's report.
   */
  proposed?: Record<string, { auto: number; review: number }>;
  /** Estimates for On (Preview): books to add, the AI's cost and the time. */
  estimate: { books: number; aiUsd: number; seconds: number } | null;
  /** Move books by language: the run's books checked, to move (moved in an On run), for review. */
  language?: {
    checked: number;
    toMove: number;
    moved: number;
    review: number;
    note: string | null;
  };
}

export interface ArrivalsDeps {
  cleanup: Database.Database;
  main: Database.Database;
  calibreDir: string | null;
  cacheDir: string;
  /** CLEANUP_BOOK_SOURCES_DIR: /mnt/disk1/data/torrents, read only (null = the import is off). */
  sourcesDir: string | null;
  /** CALIBRE_DISK_DIR: the libraries' root on disk1's own path, read only (null = calibreDir). */
  calibreDiskDir?: string | null;
  diskLock: DiskLock;
  batches: BatchService;
  /** Manga part B: each library's own stage 2 and stage 4 (CleanupService.lp()). */
  stage2: (libraryId: string) => Stage2Analysis | null;
  stage2Batches: Stage2Batches;
  stage4Batches: Stage2Batches;
  stage5Batches: Stage2Batches;
  /** Replaced books (inherit/pass.ts): this library's pass, or null. */
  inherit?: (libraryId: string) => InheritPass | null;
  /**
   * One pipeline P1: the id cards' daily passes for a library ("Ids of another volume", then
   * "Ids on several books"), in the order they run. Each judges the run's books as its card's
   * whole-library run does; `forRun` answers why the run must wait, ID_PASS_MORE when it has
   * more to do right away, or null when its part is done (also when its card is Off).
   */
  idPasses?: (
    libraryId: string,
  ) => { name: string; forRun: (run: number, uuids: string[]) => Promise<string | null> }[];
  analysis4: (libraryId: string) => Stage4Analysis | null;
  runner: AiRunner;
  /** The reader processes; with a library, those of its language's text (part C). */
  reader: (libraryId?: string) => Stage3Reader;
  counterBuild: string;
  /** English books part C: the build id a library's text is read with (else `counterBuild`). */
  counterBuildOf?: (libraryId: string) => string;
  /** English books part C: a library's language rules for stage 3 (Japanese without it). */
  stage3Lang?: (libraryId: string) => Stage3Lang;
  /**
   * English books part C: whether the library's language has rules for a stage (stages 4 and 5
   * come with parts D-F for English). A run passes the steps of a stage without rules; without
   * this every stage is there, as before.
   */
  hasStage?: (libraryId: string, stage: number) => boolean;
  /**
   * English books part C: whether the library's language has the passes (the manga move among
   * them). Without this every library has them, as before.
   */
  hasPasses?: (libraryId: string) => boolean;
  /**
   * English books part I: an English library's stages 4 and 5 (stage4/en, stage5/en), which the
   * run uses for its own books in place of the Japanese ones; null for every other library.
   */
  english?: (libraryId: string) => EnglishStages | null;
  targetLibrary: () => string | null;
  /**
   * Manga part B: the Calibre libraries the cleanup works on, the primary one first (each has its
   * own runs, mode and baseline; one run at a time across them). Absent: the primary one only.
   */
  libraries?: () => string[];
  /**
   * English books part A: every library the cleanup works on (a new copy is checked against each
   * for identical files), and whether two of them share their language's rules (the same text
   * and pictures are checked only then: Q18 (a)). Absent: the libraries above, all one language.
   */
  allLibraries?: () => string[];
  sameText?: (a: string, b: string) => boolean;
  /** Whether a stage's own analysis is running (an arrivals run never overlaps one). */
  libraryBusy: () => string | null;
  /** Asks the reader's index to copy metadata.db at once (books were added). */
  wantIngest: (libraryId: string) => void;
  /** Whether the linking sidecar has been seen lately (archives wait for it). */
  linkSidecarOnline: () => boolean;
  /**
   * The user's fields of a copy that a better new copy replaces are copied onto it (calibre
   * metadata editing): returns the edit's batch, or null.
   */
  carry?: (libraryId: string, fromUuid: string, toUuid: string) => string | null;
  /** The source folders must be mounted read-only (tests on a writable temp folder: false). */
  requireReadOnlySources?: boolean;
  /** The safety checks (stage 0) every write waits for, as the stages' own writes do. */
  checksPass?: (libraryId: string) => { ok: boolean; failing: string[] };
  /**
   * Manga part A: the move pass (its card's mode and target) and why its write must wait now.
   * Without it the run has no move phase (it goes from the check to the report).
   */
  move?: () => {
    pass: MovePass;
    writeWait: (lib: string, target: string) => string | null;
  } | null;
  /**
   * Move books by language: its pass and why its write must wait now. Without it the run has no
   * language check (stage 2 follows the inherit step, the report the manga move).
   */
  langMove?: () => {
    pass: LangMovePass;
    writeWait: (lib: string, target: string) => string | null;
  } | null;
  /** Manga part C: the cleanup's fetch queue (a converted book's identification asks the stores). */
  queue?: FetchQueue;
  /**
   * Manga part E 12b: the PC's page reading (OcrJobService), or null where there is none: a held
   * picture book's first and last pages are read for a printed ISBN.
   */
  ocrPages?: () => OcrPages | null;
  log?: (m: string) => void;
}

/** What 12b uses of the OCR jobs (ocr/ocr-jobs.ts). */
export interface OcrPages {
  requestPages(key: string, pages: { name: string; data: Buffer }[]): Promise<number>;
  pagesState(key: string): PagesState;
  store: { pagesResult(rel: string): MokuroDoc | null };
}

interface StateRow {
  mode: 'off' | 'analyse' | 'on';
  pause_reason: string | null;
  pause_detail: string | null;
  paused_at: number | null;
  last_scheduled_day: string | null;
  run_now: number;
  current_run: number | null;
  baseline_at: number | null;
  hand_checked_at: number | null;
}

interface RunRow {
  id: number;
  /** Manga part B (v38): the library the run works on. */
  library_id: string | null;
  trigger: 'schedule' | 'now' | 'hand';
  mode: 'analyse' | 'on';
  state: 'running' | 'done' | 'failed' | 'stopped';
  phase: RunPhase;
  started_at: number;
  progress_json: string;
}

export class RunStop extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}

export function pairKeyOf(p: ArrivalPair): string {
  return `${p.id}|${p.source}`;
}

function emptyProgress(): RunProgress {
  const now = Date.now();
  return {
    phase: 'scan',
    phaseStartedAt: now,
    phaseStartDone: 0,
    times: {},
    counts: {},
    waiting: null,
    pairs: [],
    libraryId: null,
    scope: { import: [], hand: [] },
    betterOf: {},
    reviews: 0,
    stage4: null,
    ai: null,
    s5: null,
    jGate: null,
    writes: {},
    check: null,
    cost: 0,
  };
}

const yieldNow = () => new Promise<void>((r) => setImmediate(r));

/** Library books measured with a new book while its text is read (the rest wait for the
 * measure stage; a compare request reads at most 8 books, the new one included). */
const EARLY_MAX_BOOKS = 7;

/**
 * Manga part C held books (plan A, 2026-12-01): picture books still new and not added from an
 * earlier run are compared again with each run's new ones. Before, a run compared its new books
 * with the libraries and each other only: a folder read in run 19 and its own zip read in run 20
 * (the same 236 pages) never met, and both were held as "the same volume". A book compared under
 * an older version is compared again once.
 */
export const ARRIVAL_PICTURES_VERSION = 2;
/**
 * Earlier On runs whose stage 5 held changes (a paused field) are proposed again once from their
 * stored decisions, before a later On run writes what earlier runs held (heldAnalyses): the
 * library's stage 5 had deleted them (2026-12-06, manga books without a format tag).
 */
export const S5_REDO_VERSION = 2;
// 2 (2026-12-08): proposed again with the library's automatic format where stage 4's own decide
// had taken the run's format proposals over (version 1 proposed run 58's 805 held changes with
// no format: 801 manga lost マンガ), and the held changes of a manga outside the manga library
// written with their terms (stage5/hold.ts, the user's A1).

/**
 * The earlier On runs of a library whose held stage-5 changes are proposed again (S5_REDO_VERSION):
 * each run's stage-4 view and the books with no change of the run written, queued or undone;
 * `done()` records the run as done. Shared with the rehearsal (scripts/s5-hold-rehearse.ts).
 */
export function heldRuns5(
  db: Database.Database,
  libraryId: string,
  runId: number,
): { runId: number; view: Stage4Progress; uuids: string[]; done: () => void }[] {
  const runs = db
    .prepare(
      `SELECT id, progress_json FROM calibre_arrival_runs
       WHERE library_id = ? AND mode = 'on' AND state = 'done' AND id <> ? ORDER BY id`,
    )
    .all(libraryId, runId) as { id: number; progress_json: string }[];
  const settled = db.prepare(
    `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND field = 'tags' AND stage = 5
       AND analysis_id = ? AND state NOT IN ('proposed', 'skipped') LIMIT 1`,
  );
  const books = db.prepare(
    `SELECT calibre_uuid FROM stage4_books WHERE analysis_id = ? AND state = 'proposed' ORDER BY calibre_id`,
  );
  const out = [];
  for (const r of runs) {
    const p = JSON.parse(r.progress_json) as RunProgress;
    if ((p.s5Redo ?? 0) >= S5_REDO_VERSION) continue;
    if (!p.stage4 || !((p.writes?.s5?.held ?? 0) > 0)) continue;
    const aid = arrivalAnalysisId(r.id);
    const uuids = (books.all(p.stage4.analysisId) as { calibre_uuid: string }[])
      .map((x) => x.calibre_uuid)
      .filter((u) => !settled.get(libraryId, u, aid));
    out.push({
      runId: r.id,
      view: p.stage4,
      uuids,
      done: () => {
        p.s5Redo = S5_REDO_VERSION;
        db.prepare('UPDATE calibre_arrival_runs SET progress_json = ? WHERE id = ?').run(
          JSON.stringify(p),
          r.id,
        );
      },
    });
  }
  return out;
}

/**
 * The earlier On runs of a library with manga decided before the catalogs answered
 * (stage5-pass.ts `late`); `save()` keeps what a later run finished of them.
 */
export function lateRuns5(
  db: Database.Database,
  libraryId: string,
  runId: number,
): { runId: number; view: Stage4Progress; s5: Stage5PassProgress; save: () => void }[] {
  const runs = db
    .prepare(
      `SELECT id, progress_json FROM calibre_arrival_runs
       WHERE library_id = ? AND mode = 'on' AND state = 'done' AND id <> ?
         AND json_array_length(progress_json, '$.s5.late') > 0 ORDER BY id`,
    )
    .all(libraryId, runId) as { id: number; progress_json: string }[];
  return runs.flatMap((r) => {
    const p = JSON.parse(r.progress_json) as RunProgress;
    if (!p.stage4 || !p.s5) return [];
    return {
      runId: r.id,
      view: p.stage4,
      s5: p.s5,
      save: () => {
        db.prepare('UPDATE calibre_arrival_runs SET progress_json = ? WHERE id = ?').run(
          JSON.stringify(p),
          r.id,
        );
      },
    };
  });
}

/**
 * The compare's reading and measuring keep every reader process busy for up to this long under
 * one hold of the disk lock (a new book starts as soon as one finishes), then let the books in
 * flight finish; they stop sooner when another job waits for the disk. Batches of a fixed count
 * left the processes idle while each batch's slowest book finished (WP20g stop 2: 120-640 % CPU).
 */
const STREAM_MS = 5 * 60_000;
/** How many questions one call of an answer to many takes. */
const ANSWER_PAGE = 200;
/** How often the bar's progress is saved while the reading or measuring goes on. */
const PROGRESS_SAVE_MS = 15_000;

/**
 * Runs `fn` on the items with up to `limit` in flight, the next item as soon as one finishes
 * (stage 3's pipeline, not groups that wait for their slowest). False when stopped on the way;
 * a job that throws makes the whole call throw.
 */
export async function inPool<T>(
  items: T[],
  limit: number,
  shouldStop: () => boolean,
  fn: (item: T) => Promise<void>,
): Promise<boolean> {
  let next = 0;
  let stopped = false;
  const lane = async () => {
    while (next < items.length) {
      if (shouldStop()) {
        stopped = true;
        return;
      }
      await fn(items[next++]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return !stopped;
}

/** A run without new books goes from one write to the next (the stages have no books). */
const NEXT_WRITE = { write2: 'write4', write4: 'write5', write5: 'check' } as const;

/**
 * Manga part B: the keys a hand-added book's sketch takes under another library (negative, apart
 * from the source files' -id keys, which stay far below this).
 */
const HAND_CROSS_KEY = 1_000_000_000;

/**
 * A file name's title and author, for a file whose own are unusable: "[author] title". A bracket
 * holding a sentence is story text, not a name, and is dropped.
 */
export function namesFromFile(base: string): { title: string; author: string | null } {
  const m = /^\[([^\]]*)\]\s*(.+)$/.exec(base);
  if (!m) return { title: base, author: null };
  const name = m[1].trim();
  const isName = name !== '' && [...name].length <= 30 && !/[、。,.!?！？「」]/.test(name);
  return { title: m[2], author: isName ? name : null };
}

export class BookArrivals {
  readonly addBatches: ArrivalBatches;
  readonly archives: BookArchives;
  /** Manga part C: picture books converted on import (convert.ts). */
  readonly conversions: ArrivalConversions;
  /** Stage 4's AI check and stage 5 for new books, per library (made on first use). */
  private readonly ai4s = new Map<string, ArrivalStage4Ai | null>();
  private readonly s5s = new Map<string, ArrivalStage5 | null>();
  private stepping = false;
  /** The run the step works on (withDisk saves its recorded wait for the disk). */
  private stepRunId: number | null = null;
  private stopRequested = false;
  private readonly log: (m: string) => void;

  private readonly settleCheckedAt = new Map<string, number>();
  /**
   * Each library's snapshot books, kept while its snapshot file is unchanged (2026-11-26: read
   * afresh by every step of stage 4, 2.5 s each time on the NAS, the server stalled all run long).
   */
  private readonly snapshots = new Map<string, { key: string; books: Map<number, SnapshotBook> }>();
  /** The compare stage's pace was started in this process. */
  /** The library lookup file this process built, per run (null: the reader has none). */
  private lookup: { run: number; file: string | null } | null = null;
  /** The sizes two or more new files share (the identical stage's hash-on-need), per run. */
  private sharedSizes: { run: number; sizes: Set<number> } | null = null;
  private cmpPaced = false;

  constructor(private readonly deps: ArrivalsDeps) {
    this.log = deps.log ?? (() => {});
    this.addBatches = new ArrivalBatches(deps.cleanup);
    this.archives = new BookArchives(deps.cleanup, (key) => this.rootOf(key));
    this.conversions = new ArrivalConversions({
      db: deps.cleanup,
      cacheDir: deps.cacheDir,
      sourcePath: (pairKey, rel) => this.sourcePath(pairKey, rel),
      reader: () => deps.reader(),
      log: this.log,
    });
    this.addBatches.itemExtras = (fileId) => this.addExtras(fileId);
  }

  /** The library's stage 4 analysis, its arrival view saved in the run (never over its progress). */
  private a4(libraryId: string): Stage4Analysis | null {
    const a4 = this.deps.analysis4(libraryId);
    if (a4 && !this.ai4s.has(libraryId)) {
      a4.setArrivalSink((p) => this.saveStage4View(p));
      this.ai4s.set(
        libraryId,
        new ArrivalStage4Ai({
          db: this.deps.cleanup,
          runner: this.deps.runner,
          analysis: a4,
          log: this.log,
        }),
      );
      this.s5s.set(
        libraryId,
        new ArrivalStage5({
          db: this.deps.cleanup,
          runner: this.deps.runner,
          analysis: a4,
          catalogs: this.deps.queue ? new MangaCatalogs(this.deps.cleanup, this.deps.queue) : null,
          sites: this.deps.queue ? new SiteTags(this.deps.cleanup, this.deps.queue) : null,
          seriesBehind: (lib) => !!this.deps.batches.awaitingIngest(4, lib),
        }),
      );
    }
    return a4;
  }

  private ai4Of(libraryId: string): ArrivalStage4Ai | null {
    return this.a4(libraryId) ? (this.ai4s.get(libraryId) ?? null) : null;
  }

  private s5Of(libraryId: string): ArrivalStage5 | null {
    return this.a4(libraryId) ? (this.s5s.get(libraryId) ?? null) : null;
  }

  /** The libraries whose arrivals run, the primary one first. */
  libraries(): string[] {
    const libs = this.deps.libraries?.() ?? [];
    if (libs.length) return libs;
    const primary = this.deps.targetLibrary();
    return primary ? [primary] : [];
  }

  /**
   * The library a call is about: the one named, else the current run's, else the primary one
   * ('' when there is none: its state reads as Off).
   */
  private libOr(libraryId?: string | null): string {
    if (libraryId) return libraryId;
    const r = this.db
      .prepare(
        'SELECT library_id FROM calibre_arrivals_state WHERE current_run IS NOT NULL LIMIT 1',
      )
      .get() as { library_id: string } | undefined;
    return r?.library_id ?? this.deps.targetLibrary() ?? '';
  }
  /** The Calibre library a source folder pair adds to. */
  private pairLibrary(pairKey: string): string {
    const r = this.db
      .prepare('SELECT library_id FROM calibre_arrival_pairs WHERE pair_key = ?')
      .get(pairKey) as { library_id: string } | undefined;
    return r?.library_id ?? '';
  }

  private get db(): Database.Database {
    return this.deps.cleanup;
  }

  // ---------------------------------------------------------------- state

  /** A library's state (its row is made on first read: Off). */
  state(libraryId?: string | null): StateRow {
    const lib = this.libOr(libraryId);
    // A row the migration could not give a library (no ttsu.db to ask) is the first library's.
    if (
      lib !== '' &&
      !this.db.prepare('SELECT 1 FROM calibre_arrivals_state WHERE library_id = ?').get(lib)
    )
      this.db
        .prepare("UPDATE calibre_arrivals_state SET library_id = ? WHERE library_id = ''")
        .run(lib);
    this.db
      .prepare(
        'INSERT OR IGNORE INTO calibre_arrivals_state (library_id, updated_at) VALUES (?, 0)',
      )
      .run(lib);
    return this.db
      .prepare('SELECT * FROM calibre_arrivals_state WHERE library_id = ?')
      .get(lib) as StateRow;
  }

  private setState(
    fields: Partial<Record<keyof StateRow, unknown>>,
    libraryId?: string | null,
  ): void {
    const keys = Object.keys(fields);
    if (!keys.length) return;
    const lib = this.libOr(libraryId);
    this.state(lib);
    this.db
      .prepare(
        `UPDATE calibre_arrivals_state SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @now WHERE library_id = @lib`,
      )
      .run({ ...fields, now: Date.now(), lib });
  }

  /** The source folder of a pair, relative to the sources mount (and to the sidecar's torrents/). */
  rootOf(pairKey: string): string | null {
    const p = this.db
      .prepare('SELECT source FROM calibre_arrival_pairs WHERE pair_key = ?')
      .get(pairKey) as { source: string } | undefined;
    return p?.source ?? null;
  }

  /** Why the import can't run (the run still checks the books added by hand). */
  importProblem(): string | null {
    if (!this.deps.sourcesDir)
      // The page shows this as it is: plain words (the server's setting: CLEANUP_BOOK_SOURCES_DIR).
      return 'The download folders are not connected to the server';
    if (!fs.existsSync(this.deps.sourcesDir))
      return `The source folders are missing: ${this.deps.sourcesDir}`;
    return null;
  }

  setMode(mode: 'off' | 'analyse' | 'on', libraryId?: string | null): void {
    const lib = this.libOr(libraryId);
    this.setState({ mode }, lib);
    if (mode === 'off') {
      // Off stops the run that is going too (WP20g stop 2: it went on while Off).
      const run = this.currentRun();
      if (run && this.runLibrary(run) === lib) {
        this.stopRequested = true;
        this.finish(run.id, run.p, 'stopped', 'Stopped: new arrivals set Off');
      }
    }
  }

  /** Run now: queued behind a run of another library (one run at a time). */
  requestRun(libraryId?: string | null): void {
    const lib = this.libOr(libraryId);
    const s = this.state(lib);
    if (s.mode === 'off') throw new Error('New arrivals are Off: set Preview or On first');
    if (s.current_run !== null) throw new Error('A run is going on');
    this.setState({ run_now: 1 }, lib);
  }

  /**
   * Stops the current run where it is (its batches already handed out finish on their own).
   * With a library: only when the run is that library's (one run goes at a time across the
   * libraries, and a library's card must not stop another library's run).
   */
  stopRun(libraryId?: string | null): void {
    const run = this.currentRun();
    if (!run) return;
    const lib = this.runLibrary(run);
    if (libraryId && lib !== libraryId) return;
    this.stopRequested = true;
    this.finish(run.id, run.p, 'stopped', 'Stopped on the page');
    // Nothing starts again by itself (WP20g stop 2: a scheduled run that was due started at
    // once): the due scheduled run counts as done; follow-ups wait for the next run.
    const a = getSettings(this.db).arrivals;
    const now = Date.now();
    if (
      scheduledRunDue(
        now,
        { arrivalsTime: a.time, arrivalsQuietStart: a.quietStart, arrivalsQuietEnd: a.quietEnd },
        this.state(lib).last_scheduled_day,
        this.zone(),
      )
    )
      this.setState({ last_scheduled_day: clockNow(now, this.zone()).day }, lib);
  }

  /** The latest run was stopped (on the page or by Off): only a scheduled run or Run now next. */
  private lastStopped(libraryId: string): boolean {
    const r = this.db
      .prepare(
        'SELECT state FROM calibre_arrival_runs WHERE library_id = ? ORDER BY id DESC LIMIT 1',
      )
      .get(libraryId) as { state: string } | undefined;
    return r?.state === 'stopped';
  }

  resume(libraryId?: string | null): void {
    this.setState({ pause_reason: null, pause_detail: null, paused_at: null }, libraryId);
  }

  private pause(reason: string, detail: string, libraryId: string): void {
    this.setState(
      {
        pause_reason: reason,
        pause_detail: detail.slice(0, 1000),
        paused_at: Date.now(),
      },
      libraryId,
    );
    this.log(`New arrivals paused (${reason}): ${detail}`);
  }

  /** The pairs as set, each recorded on first sight (a changed folder is a new pair). */
  private syncPairs(target: string, now = Date.now()): RunProgress['pairs'] {
    const s = getSettings(this.db);
    const out: RunProgress['pairs'] = [];
    for (const p of s.arrivals.pairs) {
      const key = pairKeyOf(p);
      this.db
        .prepare(
          `INSERT INTO calibre_arrival_pairs (pair_key, pair_id, source, library_id, created_at)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT(pair_key) DO NOTHING`,
        )
        .run(key, p.id, p.source, p.libraryId, now);
      const r = this.db
        .prepare('SELECT * FROM calibre_arrival_pairs WHERE pair_key = ?')
        .get(key) as { first_done_at: number | null };
      // Manga part B: a run takes its own library's pairs (each library has its runs).
      if (p.libraryId !== target) continue;
      out.push({
        key,
        source: p.source,
        libraryId: p.libraryId,
        firstRun: r.first_done_at === null,
      });
    }
    return out;
  }

  // ---------------------------------------------------------------- runs

  /**
   * The new arrivals are done with the books the reader's index first saw before this time
   * (series-arrivals.md 3.2), across the cleanup's libraries (manga part B: the earliest of
   * theirs, so a book is never taken as done while any library's run is open). Per library:
   * Off: every book (Infinity); a run open: none (-Infinity); else that library's last run's
   * end (the run that added a book, or the one that took in a book added by hand, ended after
   * it was seen). Read only.
   */
  doneBefore(): number {
    let out = Infinity;
    for (const lib of this.libraries()) {
      const s = this.db
        .prepare('SELECT mode, current_run FROM calibre_arrivals_state WHERE library_id = ?')
        .get(lib) as { mode: string; current_run: number | null } | undefined;
      if (!s || s.mode === 'off') continue;
      if (s.current_run !== null) return -Infinity;
      const r = this.db
        .prepare('SELECT MAX(finished_at) AS at FROM calibre_arrival_runs WHERE library_id = ?')
        .get(lib) as { at: number | null };
      out = Math.min(out, r.at ?? -Infinity);
    }
    return out;
  }

  /** The run going on, of whichever library (one at a time). */
  currentRun(): (RunRow & { p: RunProgress }) | null {
    const s = this.db
      .prepare(
        'SELECT current_run FROM calibre_arrivals_state WHERE current_run IS NOT NULL LIMIT 1',
      )
      .get() as { current_run: number } | undefined;
    if (!s) return null;
    const r = this.db
      .prepare('SELECT * FROM calibre_arrival_runs WHERE id = ?')
      .get(s.current_run) as RunRow | undefined;
    return r ? { ...r, p: JSON.parse(r.progress_json) as RunProgress } : null;
  }

  /** A run's library: its own (a run made before manga part B: the progress's, else the primary). */
  runLibrary(run: { library_id?: string | null; p: RunProgress }): string {
    return run.library_id ?? run.p.libraryId ?? this.deps.targetLibrary() ?? '';
  }

  private save(runId: number, p: RunProgress): void {
    notePace(p);
    this.db
      .prepare('UPDATE calibre_arrival_runs SET phase = ?, progress_json = ? WHERE id = ?')
      .run(p.phase, JSON.stringify(p), runId);
  }

  private saveStage4View(view: Stage4Progress): void {
    const run = this.currentRun();
    if (!run || view.analysisId !== arrivalAnalysisId(run.id)) return;
    run.p.stage4 = view;
    this.save(run.id, run.p);
  }

  private next(runId: number, p: RunProgress, phase: RunPhase): void {
    const t = Date.now();
    p.times[p.phase] = (p.times[p.phase] ?? 0) + (t - p.phaseStartedAt);
    p.phase = phase;
    p.phaseStartedAt = t;
    p.phaseStartDone = 0;
    clearStep(p);
    delete p.part;
    this.save(runId, p);
  }

  /** This phase's part (a new part counts from its own start). */
  private setPart(p: RunProgress, name: string, parts: readonly string[]): void {
    if (parts.length < 2) return;
    if (p.part?.name === name) return;
    p.part = {
      name,
      index: Math.max(0, parts.indexOf(name)),
      count: parts.length,
      startedAt: Date.now(),
      startDone: 0,
    };
  }

  private lastPassSave = 0;

  /** A long pass's progress into the phase's count, saved at most every 5 s for the card. */
  private passProgress(
    runId: number,
    p: RunProgress,
    parts: readonly string[],
    name: string,
    done: number,
    total: number,
  ): void {
    this.setPart(p, name, parts);
    const c = this.count(p, p.phase);
    c.done = done;
    c.total = total;
    const t = Date.now();
    if (t - this.lastPassSave >= 5000) {
      this.lastPassSave = t;
      this.save(runId, p);
    }
  }

  /** The run's changes of these stages written so far, of those it will write (class auto). */
  private writeCount(
    p: RunProgress,
    phase: RunPhase,
    stages: number[],
    libraryId: string,
    runId: number,
  ): void {
    const rows = this.db
      .prepare(
        `SELECT state, COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage IN (${stages.map(() => '?').join(', ')}) AND library_id = ? AND analysis_id = ?
           AND class = 'auto' GROUP BY state`,
      )
      .all(...stages, libraryId, arrivalAnalysisId(runId)) as { state: string; n: number }[];
    const c = this.count(p, phase);
    c.total = rows.reduce((a, r) => a + r.n, 0);
    c.done = rows
      .filter((r) => r.state !== 'proposed' && r.state !== 'queued')
      .reduce((a, r) => a + r.n, 0);
  }

  /** The time zone the schedule uses (blank: the server's). */
  zone(): string | undefined {
    return getSettings(this.db).arrivals.timeZone || undefined;
  }

  nextRunAt(libraryId?: string | null, now = Date.now()): number | null {
    const s = this.state(libraryId);
    if (s.mode === 'off') return null;
    const a = getSettings(this.db).arrivals;
    return nextScheduledRun(
      now,
      { arrivalsTime: a.time, arrivalsQuietStart: a.quietStart, arrivalsQuietEnd: a.quietEnd },
      s.last_scheduled_day,
      this.zone(),
    );
  }

  /** Starts a run when one is due: Run now, the daily time, or books added by hand settled. */
  maybeStart(target: string | null = this.deps.targetLibrary(), now = Date.now()): number | null {
    if (!target || !this.deps.calibreDir) return null;
    const s = this.state(target);
    if (s.mode === 'off' || s.pause_reason || s.current_run !== null) return null;
    // One run at a time across the libraries.
    if (this.currentRun()) return null;
    const a = getSettings(this.db).arrivals;
    const sched = {
      arrivalsTime: a.time,
      arrivalsQuietStart: a.quietStart,
      arrivalsQuietEnd: a.quietEnd,
    };
    let trigger: RunRow['trigger'] | null = null;
    let followUp: string | null = null;
    if (s.run_now) trigger = 'now';
    else if (scheduledRunDue(now, sched, s.last_scheduled_day, this.zone())) trigger = 'schedule';
    else if (
      !this.lastStopped(target) &&
      (s.hand_checked_at === null || now - s.hand_checked_at >= a.handCheckMinutes * 60_000) &&
      this.handSettled(target, now).length > 0
    )
      trigger = 'hand';
    // Files waiting to settle that have settled since: a follow-up run looks at them now instead
    // of at the next day's run (checked at most once a minute).
    else if (!this.lastStopped(target) && now - (this.settleCheckedAt.get(target) ?? 0) >= 60_000) {
      this.settleCheckedAt.set(target, now);
      if (this.settledWaiting(target, now)) {
        trigger = 'now';
        followUp = 'settle';
      }
    }
    if (s.hand_checked_at === null || now - s.hand_checked_at >= a.handCheckMinutes * 60_000)
      this.setState({ hand_checked_at: now }, target);
    if (!trigger) return null;
    const busy = this.deps.libraryBusy();
    if (busy) return null;
    const mode = s.mode === 'on' ? 'on' : 'analyse';
    const p = emptyProgress();
    p.libraryId = target;
    // Manga part B: a run made now checks new copies against the other libraries too (a run made
    // before has no such field and works as it did: run 7).
    p.otherLibraries = (this.deps.allLibraries?.() ?? this.libraries()).filter((l) => l !== target);
    const identicalOnly = p.otherLibraries.filter(
      (l) => !!this.deps.sameText && !this.deps.sameText(target, l),
    );
    if (identicalOnly.length) p.identicalOnly = identicalOnly;
    if (followUp) p.followUp = followUp;
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO calibre_arrival_runs (trigger, mode, state, phase, started_at, progress_json, library_id)
           VALUES (?, ?, 'running', 'scan', ?, ?, ?)`,
        )
        .run(trigger, mode, now, JSON.stringify(p), target).lastInsertRowid,
    );
    this.setState(
      {
        current_run: id,
        run_now: 0,
        ...(trigger === 'schedule' ? { last_scheduled_day: clockNow(now, this.zone()).day } : {}),
      },
      target,
    );
    this.log(
      `New arrivals: run ${id} started (${followUp ? 'files settled' : trigger}, ${mode === 'on' ? 'On' : 'Preview'})`,
    );
    return id;
  }

  stop(): void {
    this.stopRequested = true;
  }

  // ---------------------------------------------------------------- books added by hand

  /**
   * An added book's EPUB hashed in Calibre: kept in stage 1's file_facts as stage 1 would keep it
   * (path, size, mtime, SHA-256), so stage 1's pass reuses it instead of reading the file again.
   */
  private keepLibraryHash(
    libraryId: string,
    b: SnapshotBook,
    st: { size: number; mtimeMs: number },
    sha256: string,
  ): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO file_facts (library_id, calibre_id, calibre_uuid, file_path, size, mtime_ms,
           calibre_last_modified, sha256, stat_at, hashed_at, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(library_id, calibre_id) DO UPDATE SET calibre_uuid = excluded.calibre_uuid,
           file_path = excluded.file_path, size = excluded.size, mtime_ms = excluded.mtime_ms,
           calibre_last_modified = excluded.calibre_last_modified, sha256 = excluded.sha256,
           stat_at = excluded.stat_at, hashed_at = excluded.hashed_at, error = NULL`,
      )
      .run(
        libraryId,
        b.calibreId,
        b.uuid,
        b.filePath,
        st.size,
        st.mtimeMs,
        b.lastModified,
        sha256,
        now,
        now,
      );
  }

  /** The run's added books (Calibre id) and the catalog file each came from (by primary key). */
  private addedFiles(runId: number): Map<number, AddedFile> {
    const rows = this.db
      .prepare(
        `SELECT i.calibre_id, f.id, f.sha256, f.size, f.decided_at, f.facts_json FROM calibre_arrival_batch_items i
         JOIN calibre_arrival_batches b ON b.id = i.batch_id
         JOIN calibre_arrival_files f ON f.id = i.file_id
         WHERE b.run_id = ? AND b.kind = 'add' AND i.state = 'added' AND i.calibre_id IS NOT NULL
         ORDER BY f.id`,
      )
      .all(runId) as (AddedFile & { calibre_id: number })[];
    const m = new Map<number, AddedFile>();
    for (const r of rows) if (!m.has(r.calibre_id)) m.set(r.calibre_id, r);
    return m;
  }

  /** A book of the scope not among the run's add items (none expected): the catalog scanned. */
  private addedFileByScan(calibreId: number): AddedFile | undefined {
    return this.db
      .prepare(
        `SELECT id, sha256, size, decided_at, facts_json FROM calibre_arrival_files WHERE json_extract(facts_json, '$.addedAs.calibreId') = ?`,
      )
      .get(calibreId) as AddedFile | undefined;
  }

  /** A snapshot file as it is now (a new snapshot is renamed over it: a new key). */
  private snapshotKey(file: string): string | null {
    try {
      const st = fs.statSync(file);
      return `${st.mtimeMs}|${st.size}|${st.ino}${currentTagNames().version}`;
    } catch {
      return null;
    }
  }

  private snapshotBooks(libraryId: string): Map<number, SnapshotBook> {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    const key = this.snapshotKey(file);
    const hit = this.snapshots.get(libraryId);
    if (key !== null && hit?.key === key) return hit.books;
    const books = readSnapshotBooks(file);
    if (key !== null) this.snapshots.set(libraryId, { key, books });
    return books;
  }

  /** Reads a changed snapshot ahead, in slices (the step's own reads then find it read). */
  private async loadSnapshotBooks(libraryId: string): Promise<void> {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    const key = this.snapshotKey(file);
    if (key === null || this.snapshots.get(libraryId)?.key === key) return;
    const books = await readSnapshotBooksAsync(file);
    this.snapshots.set(libraryId, { key, books });
  }

  /**
   * The baseline (every book present before the first run) and the books added since: a book not
   * known is new (added by hand), unless an Undo brought it back.
   */
  private recordNewBooks(libraryId: string, now = Date.now()): void {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    if (!fs.existsSync(file)) return;
    const presence = readSnapshotPresence(file);
    // Manga part B: each library's own baseline (its first look), never another library's.
    const s = this.state(libraryId);
    const ins = this.db.prepare(
      `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(library_id, calibre_id) DO NOTHING`,
    );
    if (s.baseline_at === null) {
      this.db.transaction(() => {
        for (const [uuid, b] of presence) ins.run(libraryId, b.calibreId, uuid, 'baseline', now);
      })();
      this.setState({ baseline_at: now }, libraryId);
      return;
    }
    const known = new Set(
      (
        this.db
          .prepare('SELECT calibre_id FROM calibre_known_books WHERE library_id = ?')
          .all(libraryId) as { calibre_id: number }[]
      ).map((r) => r.calibre_id),
    );
    const restored = new Set(
      (
        this.db
          .prepare(
            `SELECT restored_uuid FROM undo_records WHERE library_id = ? AND restored_uuid IS NOT NULL`,
          )
          .all(libraryId) as { restored_uuid: string }[]
      ).map((r) => r.restored_uuid),
    );
    this.db.transaction(() => {
      for (const [uuid, b] of presence) {
        if (known.has(b.calibreId)) continue;
        ins.run(libraryId, b.calibreId, uuid, restored.has(uuid) ? 'undo' : 'hand', now);
      }
    })();
  }

  /**
   * Books added by hand, unchanged in Calibre for the settle time, not in a run yet. A book an
   * EPUB was converted for (format) and a book moved here by language (lang-move) are taken in the
   * same way: the library's own stages decide them afresh.
   */
  handSettled(libraryId: string, now = Date.now()): SnapshotBook[] {
    this.recordNewBooks(libraryId, now);
    const minutes = getSettings(this.db).arrivals.handCheckMinutes;
    const rows = this.db
      .prepare(
        `SELECT calibre_id, added_at FROM calibre_known_books INDEXED BY calibre_known_books_waiting
         WHERE library_id = ? AND origin IN ('hand', 'format', 'lang-move') AND run_id IS NULL`,
      )
      .all(libraryId) as { calibre_id: number; added_at: number }[];
    // Books a Preview run took in were only shown: the first On run takes them in again and
    // analyses them as they are then (a Preview's proposals are never written later).
    if (this.state(libraryId).mode === 'on')
      rows.push(
        ...(this.db
          .prepare(
            `SELECT k.calibre_id, k.added_at FROM calibre_known_books k INDEXED BY calibre_known_books_waiting
             JOIN calibre_arrival_runs r ON r.id = k.run_id
             WHERE k.library_id = ? AND k.origin IN ('hand', 'format', 'lang-move') AND k.run_id IS NOT NULL AND r.mode = 'analyse'`,
          )
          .all(libraryId) as { calibre_id: number; added_at: number }[]),
      );
    if (!rows.length) return [];
    const books = this.snapshotBooks(libraryId);
    return rows
      .filter((r) => now - r.added_at >= minutes * 60_000)
      .map((r) => books.get(r.calibre_id))
      .filter((b): b is SnapshotBook => {
        if (!b) return false;
        const lm = b.lastModified ? Date.parse(b.lastModified.replace(' ', 'T')) : NaN;
        return !Number.isFinite(lm) || now - lm >= minutes * 60_000;
      });
  }

  // ---------------------------------------------------------------- the step

  /** One unit of the current run. Returns 'more' (call again), 'wait' or 'idle'. Never throws. */
  async step(): Promise<'more' | 'wait' | 'idle'> {
    if (this.stepping) return 'wait';
    this.stepping = true;
    this.stopRequested = false;
    const shouldStop = () => this.stopRequested;
    let run = this.currentRun();
    // No run goes on while Off (a run started before Off was set is stopped here too).
    if (run && this.state(this.runLibrary(run)).mode === 'off') {
      this.finish(run.id, run.p, 'stopped', 'Stopped: new arrivals set Off');
      this.stepping = false;
      return 'idle';
    }
    try {
      if (!run) {
        let id: number | null = null;
        // A library whose Run now was pressed goes first (one run at a time across them).
        const libs = this.libraries();
        const asked = libs.filter((l) => this.state(l).run_now);
        for (const lib of [...asked, ...libs.filter((l) => !asked.includes(l))]) {
          // The books added by hand are looked up in the snapshot: read ahead in slices.
          if (this.deps.calibreDir) await this.loadSnapshotBooks(lib);
          id = this.maybeStart(lib);
          if (id !== null) break;
        }
        if (id === null) return 'idle';
        run = this.currentRun()!;
      }
      const p = run.p;
      this.stepRunId = run.id;
      const r = await this.phaseStep(run, p, shouldStop);
      this.save(run.id, p);
      return r;
    } catch (err) {
      if (run) {
        const p = run.p;
        const stop = err instanceof RunStop;
        const msg = (err as Error).message ?? String(err);
        this.finish(run.id, p, 'failed', msg);
        this.pause(stop ? (err as RunStop).reason : 'failed', msg, this.runLibrary(run));
      }
      this.log(`New arrivals: ${(err as Error).message}`);
      return 'idle';
    } finally {
      this.deps.diskLock.release(DISK_OWNER);
      this.stepping = false;
    }
  }

  private async withDisk<T>(
    p: RunProgress,
    fn: () => Promise<T>,
    shouldStop: () => boolean,
  ): Promise<T | null> {
    if (!this.deps.diskLock.tryAcquire(DISK_OWNER, 'calibre')) {
      // The wait for the disk is recorded (and saved) while it lasts: the stall alert leaves it
      // alone. The step's own line comes back once the disk is the run's.
      const before = saveStep(p);
      const holder = this.deps.diskLock.state().holder?.owner;
      waitFor(p, 'disk_lock', `Waiting for the disk${holder ? `: ${holder} is using it` : ''}`);
      if (this.stepRunId !== null) this.save(this.stepRunId, p);
      const ok = await this.deps.diskLock.acquire(DISK_OWNER, 'calibre', shouldStop);
      restoreStep(p, before);
      if (!ok) return null;
    }
    try {
      return await fn();
    } finally {
      this.deps.diskLock.release(DISK_OWNER);
    }
  }

  private count(p: RunProgress, phase: RunPhase): PhaseCount {
    return (p.counts[phase] ??= { done: 0, total: 0 });
  }

  private async phaseStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait' | 'idle'> {
    const libraryId = p.libraryId ?? this.runLibrary(run);
    if (!libraryId || !this.deps.calibreDir)
      throw new RunStop('setup', 'The library to clean is not chosen');
    p.libraryId = libraryId;
    const lib = getLibrary(this.deps.main, libraryId);
    if (!lib) throw new RunStop('setup', 'The library is not in the reader any more');
    const libDir = path.join(this.deps.calibreDir, lib.folder);
    await this.loadSnapshotBooks(libraryId);
    const settings = getSettings(this.db);
    const busy = this.deps.libraryBusy();
    if (busy && p.phase !== 'scan' && p.phase !== 'archives') {
      waitFor(p, 'library_busy', `Waiting for ${busy}`);
      p.waitingSince ??= Date.now();
      return 'wait';
    }
    if (p.waitingSince !== undefined) {
      // The wait is not this phase's work: its pace counts from as far on as the wait took.
      const waited = Date.now() - p.waitingSince;
      p.phaseStartedAt += waited;
      if (p.cmp) p.cmp.startedAt += waited;
      if (p.part) p.part.startedAt += waited;
      if (p.pace) for (const m of p.pace.marks) m[0] += waited;
      delete p.waitingSince;
    }
    // A stage set Off is not run for the arrivals either: the run waits for it (as the
    // audiobooks' stage 7 waits for its stages).
    const stageOf: Partial<Record<RunPhase, number>> = {
      stage1: 1,
      stage3: 3,
      stage2: 2,
      write2: 2,
      stage4: 4,
      ai: 4,
      write4: 4,
      stage5: 5,
      write5: 5,
    };
    const st = stageOf[p.phase];
    // A stage the library's language has no rules for is not waited for: its steps are passed.
    if (st !== undefined && st >= 4 && this.deps.hasStage && !this.deps.hasStage(libraryId, st)) {
      this.next(run.id, p, st === 4 ? 'stage5' : 'check');
      return 'more';
    }
    // A run without new books only writes what earlier runs held: a stage that is Off is passed.
    if (st !== undefined && this.emptyScope(p) && /^write/.test(p.phase)) {
      if (getStage(this.db, libraryId, st).mode === 'off') {
        this.next(run.id, p, NEXT_WRITE[p.phase as 'write2' | 'write4' | 'write5']);
        return 'more';
      }
    } else if (st !== undefined && getStage(this.db, libraryId, st).mode === 'off') {
      waitFor(p, 'stage_off', `Waiting: stage ${st} is Off (set it to Preview or On)`);
      return 'wait';
    }
    switch (p.phase) {
      case 'scan': {
        p.pairs = this.syncPairs(libraryId);
        if (this.importProblem() || !p.pairs.length) {
          this.next(run.id, p, 'identify');
          return 'more';
        }
        if (
          this.deps.requireReadOnlySources !== false &&
          this.deps.sourcesDir &&
          (await sourcesWritable(this.deps.sourcesDir))
        )
          throw new RunStop(
            'setup',
            'The source folders are mounted writable: mount them read-only',
          );
        const c = this.count(p, 'scan');
        c.total = p.pairs.length;
        for (const pair of p.pairs.slice(c.done)) {
          const root = insideSources(this.deps.sourcesDir!, pair.source) as string;
          if (!fs.existsSync(root)) {
            showStep(p, `The source folder ${pair.source} is missing`);
            c.done++;
            continue;
          }
          // A follow-up run looks only at the files that were waiting to settle.
          const again = p.followUp === 'settle' && this.lookAgainEnough(run, libraryId, pair.key);
          const settleMs = settings.arrivals.settleMinutes * 60_000;
          const t = await this.withDisk(
            p,
            () =>
              again
                ? lookAgain(this.db, pair.key, root, { shouldStop, settleMs })
                : walkSource(this.db, pair.key, root, { shouldStop }),
            shouldStop,
          );
          if (!t) return 'wait';
          c.done++;
          c.bytesTotal = (c.bytesTotal ?? 0) + t.bytes;
          // Read to its end only without a problem (a folder that couldn't be read, an empty share).
          if (!t.errors.length) (p.walked ??= []).push(pair.key);
          this.log(
            again
              ? `New arrivals: ${pair.source}: looked again at the ${t.files} files that waited, ${t.newVersions} changed since`
              : `New arrivals: ${pair.source}: ${t.files} files, ${t.newVersions} new or changed`,
          );
        }
        this.next(run.id, p, 'archives');
        return 'more';
      }
      case 'archives': {
        const settleMs = settings.arrivals.settleMinutes * 60_000;
        const now = Date.now();
        if (p.phaseStartDone === 0) {
          this.archives.sync(
            p.pairs.map((x) => x.key),
            (r) => settled(r, now, settleMs),
          );
          p.phaseStartDone = 1;
        }
        const o = this.archives.open();
        const c = this.count(p, 'archives');
        c.total = Math.max(c.total, o.list + o.extract + c.done);
        if (o.list + o.extract === 0) {
          this.next(run.id, p, 'convert');
          return 'more';
        }
        if (!this.linkReady()) {
          waitFor(
            p,
            'helper',
            'Waiting for the linking sidecar (ttsu-cleanup-link) to unpack the archives',
          );
          return 'wait';
        }
        c.done = c.total - (o.list + o.extract);
        showStep(p, `Unpacking archives: ${o.list} to list, ${o.extract} entries to unpack`);
        return 'wait';
      }
      case 'convert':
        return this.convertStep(run, p, shouldStop);
      case 'identify':
        return this.identifyStep(run, p, libraryId, shouldStop);
      case 'compare':
        return this.compareStep(run, p, libraryId, libDir, shouldStop);
      case 'confirm':
        return this.confirmStep(run, p, libraryId, shouldStop);
      case 'plan': {
        // The files skipped before today's rules, a page a step, once for each library.
        if (p.libraryId) {
          const r = reopenSkippedStep(this.db, {
            libraryId: p.libraryId,
            runId: run.id,
            pairKeys: p.pairs.map((x) => x.key),
            books: this.libraryOfRuns(p.libraryId),
          });
          if (r.asked || r.added)
            this.log(
              `New arrivals: of the files skipped before, ${r.asked} are yours to decide and ${r.added} are other editions to add`,
            );
          if (!r.done) return 'more';
        }
        this.planStep(run, p);
        // Preview adds nothing; the books added by hand are taken in at the index step.
        this.next(run.id, p, run.mode === 'on' ? 'add' : 'index');
        return 'more';
      }
      case 'add':
        return this.addStep(run, p, libraryId, shouldStop);
      case 'index':
        return this.indexStep(run, p, libraryId, libDir, shouldStop);
      case 'stage1': {
        const scope = this.scopeBooks(p, libraryId);
        if (!scope.length) {
          this.next(run.id, p, 'stage2');
          return 'more';
        }
        const books = this.snapshotBooks(libraryId);
        const res = await this.withDisk(
          p,
          () =>
            stage1Pass(
              this.passDeps(run.id, libraryId, libDir, p, STAGE1_PARTS),
              scope,
              books,
              shouldStop,
            ),
          shouldStop,
        );
        if (!res) return 'wait';
        this.addReviews(run.id, res.reviews);
        this.count(p, 'stage1').total = scope.length;
        this.count(p, 'stage1').done = scope.length;
        this.next(run.id, p, 'stage3');
        return 'more';
      }
      case 'stage3':
        return this.stage3Step(run, p, libraryId, libDir, shouldStop);
      case 'removals': {
        if (run.mode !== 'on') {
          this.next(run.id, p, 'inherit');
          return 'more';
        }
        const id = arrivalAnalysisId(run.id);
        this.writeCount(p, 'removals', [1, 3], libraryId, run.id);
        const c = this.count(p, 'removals');
        if (c.done < c.total && this.checksWait(p)) return 'wait';
        for (const stage of [1, 3] as const) {
          const r =
            stage === 1
              ? await this.deps.batches.planStage1(libraryId, shouldStop, id)
              : await this.deps.batches.planStage3(libraryId, shouldStop, id);
          if (r.batch) {
            (p.writes[`s${stage}`] ??= { batches: [], applied: 0, failed: 0 }).batches.push(
              r.batch.id,
            );
            waitFor(p, 'batch', `Removing copies (stage ${stage})`);
            return 'wait';
          }
          if (r.reason) {
            waitFor(p, 'recorded', r.reason);
            return 'wait';
          }
        }
        if (this.deps.batches.open()) {
          waitFor(p, 'batch', 'A batch is being applied');
          return 'wait';
        }
        this.next(run.id, p, 'inherit');
        return 'more';
      }
      case 'inherit': {
        // Replaced books: the kept copies get the old records' values they lack (series, store
        // ids, …) before stages 2-5 read them (run 7 lost them: inherit/pass.ts).
        const pass = run.mode === 'on' ? (this.deps.inherit?.(libraryId) ?? null) : null;
        const why = pass ? await pass.forRun(run.id) : null;
        if (why) {
          waitFor(p, why === INHERIT_WRITING ? 'batch' : 'recorded', why);
          return 'wait';
        }
        this.next(run.id, p, 'language');
        return 'more';
      }
      case 'language':
        return this.languageStep(run, p, libraryId, shouldStop);
      case 'stage2': {
        const uuids = this.stageUuids(p, libraryId);
        const stage2 = this.deps.stage2(libraryId);
        if (stage2 && uuids.length) {
          const n = await this.withDisk(
            p,
            () =>
              stage2Pass(
                this.passDeps(run.id, libraryId, libDir, p, ['read']),
                stage2,
                uuids,
                shouldStop,
              ),
            shouldStop,
          );
          if (n === null) return 'wait';
          this.count(p, 'stage2').done = uuids.length;
          this.count(p, 'stage2').total = uuids.length;
        }
        // English: what an earlier On run held is decided again with today's rules first (Preview
        // runs too, so the values can be checked before a run writes them).
        if (stage2?.decidesHeldAgain) {
          for (const { analysisId, uuids: held } of this.heldOpen2(libraryId, run.id)) {
            showStep(p, `Deciding again the stage-2 changes run ${analysisId.slice(9)} held`);
            const n = await this.withDisk(
              p,
              () =>
                stage2Pass(
                  { ...this.passDeps(run.id, libraryId, libDir, p, ['read']), analysisId },
                  stage2,
                  held,
                  shouldStop,
                ),
              shouldStop,
            );
            if (n === null) return 'wait';
            if (shouldStop()) return 'more';
          }
          clearStep(p);
        }
        this.next(run.id, p, 'write2');
        return 'more';
      }
      case 'write2':
        return this.writeStep(run, p, libraryId, 2, this.emptyScope(p) ? 'write4' : 'stage4');
      case 'stage4': {
        const en = this.deps.english?.(libraryId) ?? null;
        if (en) return this.enStage4Step(run, p, libraryId, en, shouldStop);
        return this.stage4Step(run, p, libraryId, shouldStop);
      }
      case 'ai': {
        const en = this.deps.english?.(libraryId) ?? null;
        if (en) return this.enAiStep(run, p, libraryId, en, shouldStop);
        return this.aiStep(run, p, libraryId, shouldStop);
      }
      case 'write4': {
        // One pipeline P1: the ISBNs the run's changes would add are judged by their own openBD
        // records first (stage4/arrival-isbns.ts).
        const a4 = this.a4(libraryId);
        if (run.mode === 'on' && a4 && p.stage4 && this.deps.queue && !p.isbns?.done) {
          const st = (p.isbns ??= {});
          const r = checkArrivalIsbns(
            { db: this.db, queue: this.deps.queue, analysis: a4 },
            p.stage4,
            st,
          );
          this.save(run.id, p);
          if (r === 'wait') {
            waitFor(p, 'fetch', "Waiting for openBD's records of the new books' ISBNs");
            return 'wait';
          }
          if (st.refused || st.unanswered)
            this.deps.log?.(
              `New arrivals: run ${run.id}: ${st.refused ?? 0} ISBN(s) of another volume or kind not added (openBD); ${st.unanswered ?? 0} openBD never answered`,
            );
        }
        return this.writeStep(run, p, libraryId, 4, this.emptyScope(p) ? 'write5' : 'stage5');
      }
      case 'stage5': {
        const en = this.deps.english?.(libraryId) ?? null;
        if (en) return this.enStage5Step(run, p, libraryId, en, shouldStop);
        const uuids = this.stage4Uuids(p);
        const s5 = this.s5Of(libraryId);
        if (!s5 || !p.stage4 || !uuids.length) {
          this.next(run.id, p, 'write5');
          return 'more';
        }
        p.s5 ??= emptyStage5Pass();
        const r = await s5.step(p.stage4, p.s5, uuids, shouldStop);
        p.cost = (p.ai?.cost ?? 0) + (p.s5.cost ?? 0);
        const c5 = this.count(p, 'stage5');
        // Two questions a book while the models answer, then the books decided.
        c5.total = p.s5.phase === 'models' ? p.s5.keys.length * 2 : uuids.length;
        c5.done =
          p.s5.phase === 'models'
            ? p.s5.pending === undefined
              ? 0
              : Math.max(0, c5.total - p.s5.pending)
            : p.s5.decided;
        if (p.s5.phase === 'catalogs' && p.s5.works) {
          c5.total = new Set(Object.values(p.s5.works)).size;
          c5.done = p.s5.worksDone ?? 0;
        }
        if (r === 'done' && p.s5.late?.length)
          this.deps.log?.(
            `New arrivals: run ${run.id}: ${p.s5.late.length} new manga without their genres yet (the catalogs did not answer in time); the next run finishes them`,
          );
        if (p.s5.wait) waitFor(p, p.s5.waitFor ?? 'recorded', p.s5.wait);
        else clearStep(p);
        if (r === 'done') this.next(run.id, p, 'write5');
        return r === 'done' ? 'more' : r;
      }
      case 'write5':
        return this.writeStep(run, p, libraryId, 5, 'check');
      case 'ids':
        return this.idsStep(run, p, libraryId);
      case 'check':
        return this.checkStep(run, p, libraryId);
      case 'move':
        return this.moveStep(run, p, libraryId, shouldStop);
      case 'langmove':
        return this.langMoveStep(run, p, libraryId, shouldStop);
      case 'report': {
        this.finish(run.id, p, 'done', null);
        return 'idle';
      }
      default:
        return 'idle';
    }
  }

  private passDeps(
    runId: number,
    libraryId: string,
    libDir: string,
    p?: RunProgress,
    parts: readonly string[] = [],
  ): PassDeps {
    return {
      progress: p
        ? (name, done, total) => this.passProgress(runId, p, parts, name, done, total)
        : undefined,
      cleanup: this.db,
      main: this.deps.main,
      libraryId,
      libDir,
      analysisId: arrivalAnalysisId(runId),
      carry: this.deps.carry
        ? (from: string, to: string) => this.deps.carry!(libraryId, from, to)
        : undefined,
    };
  }

  /** The build id a library's stage-3 text facts carry (a word library: the words bundle's). */
  private buildOf(libraryId: string): string {
    return this.deps.counterBuildOf?.(libraryId) ?? this.deps.counterBuild;
  }

  private compareDeps(
    libraryId: string,
    libDir: string,
    books?: Map<number, SnapshotBook>,
  ): CompareDeps {
    const b = books ?? this.snapshotBooks(libraryId);
    return {
      cleanup: this.db,
      cacheDir: this.deps.cacheDir,
      libraryId,
      libDir,
      reader: this.deps.reader(libraryId),
      lang: this.deps.stage3Lang?.(libraryId),
      books: b,
      log: this.log,
    };
  }

  // ---------------------------------------------------------------- identify

  private sourcePath(pairKey: string, rel: string): string {
    // Manga part C: a converted book's EPUB waits in the server's cache, never under /torrents.
    const conv = new RegExp(`^${CONVERTED}/(\\d+)\\.epub$`).exec(rel);
    if (conv) return this.conversions.storeFile(conv[1], 'epub');
    const root = this.rootOf(pairKey);
    if (!root || !this.deps.sourcesDir) throw new Error('The source folder is not known');
    return insideSources(insideSources(this.deps.sourcesDir, root) as string, rel) as string;
  }

  private async identifyStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait' | 'idle'> {
    const settings = getSettings(this.db);
    const settleMs = settings.arrivals.settleMinutes * 60_000;
    const keys = p.pairs.map((x) => x.key);
    const c = this.count(p, 'identify');
    if (!keys.length) {
      this.next(run.id, p, 'compare');
      return 'more';
    }
    const ph = keys.map(() => '?').join(', ');
    if (p.phaseStartDone === 0) {
      this.markRemovedByYou(libraryId);
      p.phaseStartDone = 1;
    }
    // Book formats and silent kinds first (no reading).
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE calibre_arrival_files SET outcome = 'not_imported', run_id = ?, decided_at = ?,
           detail = COALESCE(detail, 'Only EPUB is imported')
         WHERE pair_key IN (${ph}) AND kind = 'book' AND outcome = 'pending' AND gone_at IS NULL`,
      )
      .run(run.id, now, ...keys);
    this.db
      .prepare(
        `UPDATE calibre_arrival_files SET outcome = 'skipped', run_id = ?, decided_at = ?,
           detail = 'An archive: its EPUBs are unpacked into _extracted/'
         WHERE pair_key IN (${ph}) AND kind IN ('archive', 'volume') AND outcome = 'pending' AND gone_at IS NULL`,
      )
      .run(run.id, now, ...keys);
    // Files not settled yet wait, all at once (a folder's first look sees every file for the first
    // time: WP20g stop 2, 98,572 EPUBs): "seen for the first time" or "changed lately".
    if (p.phaseStartDone === 1) {
      this.db
        .prepare(
          `UPDATE calibre_arrival_files SET outcome = 'waiting', run_id = ?, decided_at = ?,
             detail = CASE WHEN mtime_ms > ? THEN 'Changed in the last minutes (waits to settle)'
               ELSE 'Seen for the first time (looked at once unchanged for the settle time)' END
           WHERE outcome = 'pending' AND pair_key IN (${ph}) AND kind = 'epub' AND gone_at IS NULL
             AND (first_seen_at > ? OR mtime_ms > ?)`,
        )
        .run(run.id, now, now - settleMs, ...keys, now - settleMs, now - settleMs);
      p.phaseStartDone = 2;
    }
    const pending = this.db
      .prepare(
        `SELECT id, pair_key, rel_path, size, mtime_ms, first_seen_at, archive_id, unit_id, outcome FROM calibre_arrival_files
         INDEXED BY calibre_arrival_files_outcome
         WHERE outcome IN ('pending', 'waiting') AND pair_key IN (${ph}) AND kind = 'epub' AND gone_at IS NULL
           AND NOT (outcome = 'waiting' AND run_id IS ?)
         ORDER BY id LIMIT 50`,
      )
      .all(...keys, run.id) as {
      id: number;
      pair_key: string;
      rel_path: string;
      size: number;
      mtime_ms: number;
      first_seen_at: number;
      archive_id: number | null;
      unit_id: number | null;
      outcome: string;
    }[];
    const todo = pending.filter((f) => settled(f, now, settleMs));
    // Files not settled stay 'waiting' (looked at again next run); none left to read: next.
    const set = this.db.prepare(
      `UPDATE calibre_arrival_files SET outcome = ?, sha256 = COALESCE(?, sha256), hashed_at = COALESCE(?, hashed_at),
         detail = ?, facts_json = COALESCE(?, facts_json), run_id = ?, decided_at = ? WHERE id = ?`,
    );
    // Marked with this run, so the next slice reads the files after them.
    for (const f of pending)
      if (!todo.includes(f))
        set.run(
          'waiting',
          null,
          null,
          'Changed in the last minutes (waits to settle)',
          null,
          run.id,
          now,
          f.id,
        );
    if (!pending.length) {
      this.next(run.id, p, 'compare');
      return 'more';
    }
    // A slice with nothing settled: on to the next slice (they were marked with this run).
    if (!todo.length) return 'more';
    if (c.total === 0) {
      // The files this step reads: new ones and those an earlier run left waiting, once settled
      // (counting only 'pending' showed "550 of 12" when a first run's waiting files settled:
      // manga-library, 2026-11-28).
      const t = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
           WHERE outcome IN ('pending', 'waiting') AND pair_key IN (${ph}) AND kind = 'epub' AND gone_at IS NULL
             AND NOT (outcome = 'waiting' AND run_id IS ?)
             AND first_seen_at <= ? AND mtime_ms <= ?`,
        )
        .get(...keys, run.id, now - settleMs, now - settleMs) as { n: number };
      // Counted by files: the OPF is read, not the whole file.
      c.total = c.done + t.n;
    }
    const pacer = new SourcePacer(settings.pacing.readMbPerSecond * 1024 * 1024);
    // Files you removed, by size: only a file of one of these sizes is hashed here (the rest
    // are hashed when the comparison or an add needs it; WP20g stop 2: hashing every file read
    // 988 GB for nothing).
    const removed = new Map<number, Set<string>>();
    for (const r of this.db
      .prepare(
        `SELECT size, sha256 FROM calibre_arrival_files WHERE outcome = 'removed_by_you' AND sha256 IS NOT NULL`,
      )
      .all() as { size: number; sha256: string }[])
      removed.set(r.size, (removed.get(r.size) ?? new Set()).add(r.sha256));
    const res = await this.withDisk(
      p,
      async () => {
        for (const f of todo) {
          if (shouldStop()) return false;
          const file = this.sourcePath(f.pair_key, f.rel_path);
          const st = await lstatSource(file);
          // An unpacked file's mtime is when the sidecar wrote it (its row settles with its archive).
          if (
            !st ||
            st.size !== f.size ||
            (f.archive_id === null && f.unit_id === null && st.mtimeMs !== f.mtime_ms)
          ) {
            set.run(
              'waiting',
              null,
              null,
              'Changed since it was seen',
              null,
              run.id,
              Date.now(),
              f.id,
            );
            continue;
          }
          let h: { sha256: string } | null = null;
          if (removed.has(f.size)) {
            h = await hashSource(file, pacer, shouldStop);
            if (!h) return false;
          }
          c.done++;
          if (h && removed.get(f.size)!.has(h.sha256)) {
            set.run(
              'removed_by_you',
              h.sha256,
              Date.now(),
              'You removed this book from Calibre',
              null,
              run.id,
              Date.now(),
              f.id,
            );
            continue;
          }
          let facts: {
            title: string | null;
            authors: string[];
            nameBytes: number;
            addTitle?: string;
            fit?: { step: string; rules: string[] };
            addAuthors?: string[];
            placeholderTitle?: boolean;
          } | null = null;
          let problem: string | null = null;
          let storyOnly = false;
          try {
            // Manga part C: a converted book's EPUB carries calibre's placeholder title; its
            // names (folder or file) give the title, the volume and the people.
            const conv = f.unit_id !== null ? this.convertedFacts(f.id) : null;
            const meta = conv ? null : await readFileMetadata(file, { text: false, cover: false });
            // Story text where the author should be: the names come from the file's name.
            const named = meta?.storyAuthor
              ? namesFromFile(path.posix.basename(f.rel_path, '.epub'))
              : null;
            const title =
              conv?.title ??
              meta?.title ??
              named?.title ??
              path.posix.basename(f.rel_path, '.epub');
            storyOnly = !!named && !meta?.title && named.title.includes('。');
            let authors =
              conv?.authors ??
              (meta?.creators ?? [])
                .filter((x: { role?: string | null }) => !x.role || x.role === 'aut')
                .map((x: { name: string }) => x.name);
            const addAuthors = named && !authors.length ? [named.author ?? 'Unknown'] : undefined;
            authors = addAuthors ?? authors;
            // The id is not known before the add: the longest one the library can reach soon (worst case).
            facts = {
              title,
              authors,
              nameBytes: calibreNameBytes(UNKNOWN_ID, title, authors[0] ?? 'Unknown'),
              ...(addAuthors ? { addAuthors, addTitle: title } : {}),
              ...(meta?.placeholderTitle ? { placeholderTitle: true } : {}),
            };
            // Names Calibre's import would make too long for the disk (it would keep a record
            // without the file): the title the add gives instead, fitted (title-fit.ts). A title
            // that fits is added as the file has it (user, 2026-11-22).
            if (facts.nameBytes > NAME_MAX_BYTES) {
              const fit = fitTitle(title, {
                calibreId: UNKNOWN_ID,
                firstAuthor: authors[0] ?? 'Unknown',
                authors,
              });
              if (fit.step !== 'none' && fit.step !== 'author_too_long') {
                facts.addTitle = fit.title;
                facts.fit = { step: fit.step, rules: fit.rules };
                facts.nameBytes = fit.bytesAfter;
              }
            }
          } catch (err) {
            problem = `The reader can't open it: ${(err as Error).message}`.slice(0, 300);
          }
          // Nor is the file's name a title when it is a sentence itself: never added under one.
          if (facts && storyOnly) {
            set.run(
              'not_imported',
              h?.sha256 ?? null,
              h ? Date.now() : null,
              'Its title and author are both text from the story',
              null,
              run.id,
              Date.now(),
              f.id,
            );
            continue;
          }
          if (problem || !facts) {
            set.run(
              'unreadable',
              h?.sha256 ?? null,
              h ? Date.now() : null,
              problem,
              null,
              run.id,
              Date.now(),
              f.id,
            );
            continue;
          }
          if (facts.fit && (facts.fit.step === 'shortened' || facts.fit.step === 'cut')) {
            this.db
              .prepare(
                `INSERT OR REPLACE INTO calibre_title_fits (arrival_file_id, library_id, stage, original,
                   written, step, rules_json, created_at, updated_at)
                 VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)`,
              )
              .run(
                f.id,
                this.pairLibrary(f.pair_key),
                facts.title ?? '',
                facts.addTitle,
                facts.fit.step,
                JSON.stringify(facts.fit.rules),
                Date.now(),
                Date.now(),
              );
          }
          if (facts.nameBytes > NAME_MAX_BYTES) {
            // Only a first author too long on its own is left (bad data): held, as before.
            set.run(
              'too_long',
              h?.sha256 ?? null,
              h ? Date.now() : null,
              "The first author is too long for a folder name in Calibre's library",
              JSON.stringify(facts),
              run.id,
              Date.now(),
              f.id,
            );
            this.addReview(run.id, `too_long:${f.id}`, 'too_long', f.id, null, null, {
              title: facts.title,
            });
            continue;
          }
          set.run(
            'pending',
            h?.sha256 ?? null,
            h ? Date.now() : null,
            null,
            JSON.stringify(facts),
            run.id,
            Date.now(),
            f.id,
          );
          // Read: handed to compare from here.
          this.db
            .prepare(`UPDATE calibre_arrival_files SET outcome = 'new' WHERE id = ?`)
            .run(f.id);
        }
        return true;
      },
      shouldStop,
    );
    if (res === null || res === false) return 'wait';
    await yieldNow();
    return 'more';
  }

  /**
   * Deleted on purpose stays deleted (decided 2026-11-17): a book the import added that is gone
   * from Calibre without the cleanup removing it (a stage-1/3 batch, an add's Undo) was removed
   * by you; its file (and any file with the same SHA-256) is never added again.
   */
  markRemovedByYou(libraryId: string): number {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    if (!fs.existsSync(file)) return 0;
    const presence = readSnapshotPresence(file);
    const present = new Set([...presence.values()].map((x) => x.calibreId));
    const rows = this.db
      .prepare(
        `SELECT id, calibre_id, calibre_uuid FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
         WHERE outcome = 'added' AND (calibre_library_id = ? OR calibre_library_id IS NULL)`,
      )
      // Manga part B: the books added to this library only (another library's are not in its
      // snapshot and were never removed).
      .all(libraryId) as { id: number; calibre_id: number; calibre_uuid: string }[];
    const byCleanup = this.db.prepare(
      `SELECT 1 FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND field = 'book' AND state = 'applied' LIMIT 1`,
    );
    const undone = this.db.prepare(
      `SELECT 1 FROM calibre_arrival_batch_items i JOIN calibre_arrival_batches b ON b.id = i.batch_id
       WHERE b.kind = 'undo_add' AND i.calibre_uuid = ? AND i.state = 'removed' LIMIT 1`,
    );
    const set = this.db.prepare(
      `UPDATE calibre_arrival_files SET outcome = ?, detail = ?, decided_at = ? WHERE id = ?`,
    );
    let n = 0;
    const now = Date.now();
    this.db.transaction(() => {
      for (const r of rows) {
        if (present.has(r.calibre_id)) continue;
        if (byCleanup.get(libraryId, r.calibre_uuid)) continue;
        if (undone.get(r.calibre_uuid)) {
          set.run('undone', 'Taken out again by Undo (not added again by itself)', now, r.id);
          continue;
        }
        set.run(
          'removed_by_you',
          'You removed this book from Calibre: it is never added again',
          now,
          r.id,
        );
        n++;
      }
    })();
    return n;
  }

  // ---------------------------------------------------------------- compare

  /** A copy's quality facts for judgePair (new books from their file, library books stage 3's). */
  private qualityOf(
    cd: CompareDeps,
    news: Map<number, NewText>,
    qCache: Map<number, Quality | null>,
    srcPacer: SourcePacer,
  ): (k: number) => Promise<Quality | null> {
    return async (k: number) => {
      if (qCache.has(k)) return qCache.get(k)!;
      const n = news.get(k);
      const q = n
        ? await qualityOfFile(n.file, {
            calibreId: k,
            chars: n.chars,
            ruby: n.ruby,
            tocEntries: n.toc,
            customTags: 0,
            addedAt: Date.now(),
            pacer: srcPacer,
            cache: this.db,
          })
        : await libraryQuality(cd, k, srcPacer);
      qCache.set(k, q);
      return q;
    };
  }

  /**
   * The new EPUBs compared with the library, in slices that keep their results in the catalog
   * (facts_json), so a restart goes on where it stopped and the bar counts every book (WP20g
   * stop 2: 98,572 EPUBs, one uninterrupted call that counted nothing until its end). Stages:
   *   library    library books stages 1 and 3 never read (ensureLibraryFacts)
   *   identical  identical to a library EPUB (stage 1's hashes), then identical among themselves
   *   text       each new book's text and sketch (stage 3's reader), kept as facts.text
   *   pairs      the candidate index over every sketch; each pair kept with one of its new books
   *   measure    each new book's pairs measured and judged; verdicts kept with the new books
   *   decide     each new book's outcome from its verdicts
   */
  private async compareStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    libDir: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait' | 'idle'> {
    const keys = p.pairs.map((x) => x.key);
    if (!keys.length) {
      this.next(run.id, p, 'plan');
      return 'more';
    }
    const ph = keys.map(() => '?').join(', ');
    if (!p.cmp) {
      this.reopenPictureBooks(keys);
      p.cmp = { stage: 'library', cursor: 0, startedAt: Date.now(), startDone: 0 };
    }
    const cmp = p.cmp;
    const c = this.count(p, 'compare');
    // The bar's pace from this stage's start in this process (a restart begins a new pace).
    if (!this.cmpPaced) {
      cmp.startedAt = Date.now();
      cmp.startDone = c.done;
      this.cmpPaced = true;
    }
    const stage = (next: CompareStage, done: number, total: number) => {
      Object.assign(cmp, { stage: next, cursor: 0, startedAt: Date.now(), startDone: done });
      c.done = done;
      c.total = total;
    };
    const books = this.snapshotBooks(libraryId);
    const cd = this.compareDeps(libraryId, libDir, books);
    const pd = this.passDeps(run.id, libraryId, libDir);
    const settings = getSettings(this.db);
    const srcPacer = new SourcePacer(settings.pacing.readMbPerSecond * 1024 * 1024);
    type Row = {
      id: number;
      pair_key: string;
      rel_path: string;
      size: number;
      sha256: string | null;
      facts_json: string | null;
    };
    const facts = (r: { facts_json: string | null }) =>
      (r.facts_json ? JSON.parse(r.facts_json) : {}) as CompareFacts;
    const setFacts = this.db.prepare(
      'UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?',
    );
    const rows = (where: string, limit: number, ...args: unknown[]) =>
      this.db
        .prepare(
          `SELECT id, pair_key, rel_path, size, sha256, facts_json FROM calibre_arrival_files
           INDEXED BY calibre_arrival_files_outcome
           WHERE outcome = 'new' AND pair_key IN (${ph}) AND gone_at IS NULL
             AND json_extract(facts_json, '$.compared') IS NULL ${where}
           ORDER BY id LIMIT ${limit}`,
        )
        .all(...keys, ...args) as Row[];
    const countNew = (where = '') =>
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
             WHERE outcome = 'new' AND pair_key IN (${ph}) AND gone_at IS NULL
             AND json_extract(facts_json, '$.compared') IS NULL ${where}`,
          )
          .get(...keys) as { n: number }
      ).n;
    const newText = (r: Row): NewText => {
      const t = facts(r).text!;
      return {
        key: -r.id,
        file: this.sourcePath(r.pair_key, r.rel_path),
        chars: t.chars,
        importChars: t.importChars,
        kind: t.kind,
        marker: t.marker,
        imageOnly: t.imageOnly,
        ruby: t.ruby,
        toc: t.toc,
        vertical: t.vertical,
        imageEntries: [],
        fileTitle: t.fileTitle,
        samples: t.samples,
        error: t.error,
      };
    };
    const slice = async <T>(fn: () => Promise<T>) => this.withDisk(p, fn, shouldStop);

    if (cmp.stage === 'library') {
      // Counted on the bar: the books read of those found without facts.
      let libSaved = 0;
      const ok = await slice(() =>
        this.ensureLibraryFacts(cd, pd, books, srcPacer, shouldStop, (done, total) => {
          c.done = done;
          c.total = total;
          if (total > 0) showStep(p, 'Reading library books stages 1 and 3 have not read yet');
          if (Date.now() - libSaved >= PROGRESS_SAVE_MS) {
            libSaved = Date.now();
            this.save(run.id, p);
          }
        }),
      );
      if (ok === null || ok === false) return 'wait';
      stage('identical', 0, countNew());
      return 'more';
    }

    if (cmp.stage === 'identical') {
      const libPacer = new Pacer(settings.pacing.readMbPerSecond * 1024 * 1024);
      const set = this.db.prepare(
        `UPDATE calibre_arrival_files SET outcome = 'identical', detail = ?, calibre_id = ?, calibre_uuid = ?,
           decided_at = ? WHERE id = ?`,
      );
      const part = rows('AND id > ?', 200, cmp.cursor);
      // A file needs its SHA-256 only when a library EPUB or another new file has its size. The
      // new files' shared sizes are read once per run and process (one pass over the new files,
      // not one per file).
      if (this.sharedSizes?.run !== run.id)
        this.sharedSizes = {
          run: run.id,
          sizes: new Set(
            (
              this.db
                .prepare(
                  `SELECT size FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
                   WHERE outcome = 'new' AND pair_key IN (${ph}) AND gone_at IS NULL
                     AND json_extract(facts_json, '$.compared') IS NULL
                   GROUP BY size HAVING COUNT(*) > 1`,
                )
                .all(...keys) as { size: number }[]
            ).map((r) => r.size),
          ),
        };
      const shared = this.sharedSizes.sizes;
      const setSha = this.db.prepare(
        'UPDATE calibre_arrival_files SET sha256 = ?, hashed_at = ? WHERE id = ?',
      );
      if (!part.length) {
        // Identical among themselves: the first of each SHA-256 stays.
        const dupes = this.db
          .prepare(
            `SELECT id, sha256 FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
             WHERE outcome = 'new' AND pair_key IN (${ph}) AND gone_at IS NULL AND sha256 IS NOT NULL
             AND json_extract(facts_json, '$.compared') IS NULL ORDER BY id`,
          )
          .all(...keys) as { id: number; sha256: string }[];
        const first = new Map<string, number>();
        const now = Date.now();
        this.db.transaction(() => {
          for (const d of dupes) {
            const f = first.get(d.sha256);
            if (f === undefined) first.set(d.sha256, d.id);
            else set.run(`The same file as ${f} in this run`, null, null, now, d.id);
          }
        })();
        stage('text', countNew(`AND json_extract(facts_json, '$.text') IS NOT NULL`), countNew());
        return 'more';
      }
      showStep(p, 'Looking for identical copies in the library');
      // The bar moves during the batch (a batch of 200 can take many minutes when the library's
      // books of the same sizes were never hashed: manga-library's first run, 2026-11-28). Each
      // file's result is written as it is decided, so the saved cursor is safe to resume from.
      let savedAt = Date.now();
      this.save(run.id, p);
      const ok = await slice(async () => {
        for (const f of part) {
          if (shouldStop()) return false;
          const same = await libraryHashesOfSize(pd, books, f.size, libPacer, shouldStop);
          if (shouldStop()) return false;
          let sha = f.sha256;
          if (!sha && (same.length || shared.has(f.size))) {
            const file = this.sourcePath(f.pair_key, f.rel_path);
            const st = await lstatSource(file);
            const h =
              st && st.size === f.size ? await hashSource(file, srcPacer, shouldStop) : null;
            if (!h && shouldStop()) return false;
            if (h) {
              sha = h.sha256;
              setSha.run(sha, Date.now(), f.id);
            }
          }
          const hit = sha ? same.find((x) => x.sha256 === sha) : undefined;
          if (hit)
            set.run(
              `The same file as Calibre book ${hit.calibreId}`,
              hit.calibreId,
              books.get(hit.calibreId)!.uuid,
              Date.now(),
              f.id,
            );
          cmp.cursor = f.id;
          c.done++;
          if (Date.now() - savedAt >= PROGRESS_SAVE_MS) {
            savedAt = Date.now();
            this.save(run.id, p);
          }
        }
        return true;
      });
      if (ok === null || ok === false) return 'wait';
      return 'more';
    }

    // Several books in flight across the reader processes, as stage 3 reads them (textWorkers ×
    // 2; WP20g stop 2: one at a time used one of six processes).
    const inFlight = Math.max(1, settings.duplicates.textWorkers) * 2;
    // No new book once the stream's time is up, another job waits for the disk, or the run stops.
    const streamEnd = Date.now() + STREAM_MS;
    const endStream = () =>
      shouldStop() ||
      Date.now() > streamEnd ||
      this.deps.diskLock.state().waiting.some((w) => w.owner !== DISK_OWNER);
    let savedAt = Date.now();
    const saveNow = () => {
      if (Date.now() - savedAt < PROGRESS_SAVE_MS) return;
      savedAt = Date.now();
      this.save(run.id, p);
    };

    if (cmp.stage === 'text') {
      const part = rows(`AND json_extract(facts_json, '$.text') IS NULL`, inFlight * 40);
      if (!part.length) {
        stage('pairs', 0, 0);
        return 'more';
      }
      // The library's lookup, once per run and process (a reader process reads it from the
      // file): each book is measured against its library candidates while its text is open.
      if (this.lookup?.run !== run.id) {
        showStep(p, 'Preparing the lookup of the library books');
        const file = path.join(cd.cacheDir, `arrivals-lookup-${libraryId}`);
        let built: { books: number } | null = null;
        try {
          built = await buildLibraryLookup(cd, file);
        } catch (err) {
          this.log?.(`new arrivals: no library lookup (${(err as Error).message})`);
        }
        this.lookup = { run: run.id, file: built ? file : null };
        return 'more';
      }
      const lookupFile = this.lookup.file;
      showStep(
        p,
        `Reading the new books and measuring them against the library (${c.done.toLocaleString('en-US')} of ${c.total.toLocaleString('en-US')})`,
      );
      const qCache = new Map<number, Quality | null>();
      const ok = await slice(() =>
        inPool(part, inFlight, endStream, async (f) => {
          const old = facts(f);
          const t = await readNewText(
            cd,
            -f.id,
            this.sourcePath(f.pair_key, f.rel_path),
            [old.title ?? null],
            srcPacer,
            lookupFile ? { index: lookupFile, maxBooks: EARLY_MAX_BOOKS } : null,
          );
          old.text = {
            chars: t.chars,
            importChars: t.importChars,
            kind: t.kind,
            marker: t.marker,
            imageOnly: t.imageOnly,
            error: t.error,
            ruby: t.ruby,
            toc: t.toc,
            samples: t.samples,
            fileTitle: t.fileTitle,
            vertical: t.vertical,
            imageEntries: t.imageEntries.length,
          };
          if (t.early && !t.error) {
            // Judged as the measure stage judges a library pair (the same functions, the book
            // as the measure stage builds it from these facts).
            const own = newText({ ...f, facts_json: JSON.stringify(old) });
            const news = new Map<number, NewText>([[-f.id, own]]);
            const quality = this.qualityOf(cd, news, qCache, srcPacer);
            const verdicts: MeasuredPair[] = [];
            for (const m of t.early.pairs)
              verdicts.push(await judgePair(cd, -f.id, m.b, m, news, quality));
            old.early = { measured: t.early.pairs.map((m) => m.b), verdicts };
          }
          // Kept as each book is read (a restart reads only the books not kept yet).
          setFacts.run(JSON.stringify(old), f.id);
          c.done++;
          saveNow();
        }),
      );
      // false: the stream ended (its time, another job's turn at the disk, or a stop).
      if (ok === null || shouldStop()) return 'wait';
      return 'more';
    }

    if (cmp.stage === 'pairs') {
      const all = rows('', 1_000_000);
      // One step over every new book's sketch (the candidate index): counted as its books.
      c.done = 0;
      c.total = all.length;
      if (all.length) showStep(p, 'Finding the library books with the same text');
      this.save(run.id, p);
      const news = all.map(newText);
      const pairs = await candidatePairsOf(cd, news);
      // Each pair kept with one new book (the first new key), measured once.
      const own = new Map<number, number[]>();
      for (const pr of pairs) {
        const owner = pr.a < 0 ? pr.a : pr.b;
        const other = owner === pr.a ? pr.b : pr.a;
        own.set(owner, [...(own.get(owner) ?? []), other]);
      }
      // A library pair measured while the book was read counts only when the whole index
      // proposes it (the lookup finds at least those, sometimes more); the rest is measured in
      // the measure stage as before. A book with every pair covered is measured already.
      this.db.transaction(() => {
        for (const r of all) {
          const fx = facts(r);
          const cands = own.get(-r.id) ?? [];
          const early = new Set(fx.early?.measured ?? []);
          const covered = cands.filter((o) => o > 0 && early.has(o));
          const inCovered = new Set(covered);
          fx.cands = cands;
          fx.covered = covered;
          fx.verdicts = (fx.early?.verdicts ?? []).filter((v) => inCovered.has(v.otherKey));
          if (cands.length > 0 && covered.length === cands.length) fx.measured = true;
          else delete fx.measured;
          setFacts.run(JSON.stringify(fx), r.id);
        }
      })();
      stage(
        'measure',
        0,
        countNew(
          `AND json_array_length(facts_json, '$.cands') > 0 AND json_extract(facts_json, '$.measured') IS NULL`,
        ),
      );
      return 'more';
    }

    if (cmp.stage === 'measure') {
      const byId = this.db.prepare(
        `SELECT id, pair_key, rel_path, size, sha256, facts_json FROM calibre_arrival_files WHERE id = ?`,
      );
      // Settled: a new book with a verdict that the other copy is as good or better. Its outcome
      // is a duplicate named by its first such verdict; later verdicts only come after it
      // (measure-plan.ts), so pairs between settled books, or of a settled book and a library
      // book, are not measured (WP20g, 2026-11-24: 27,240 of 101,644 pairs at the start).
      const settled = (key: number) => {
        if (key > 0) return false;
        const r = byId.get(-key) as Row | undefined;
        return !!r && (facts(r).verdicts ?? []).some((v) => v.keep === 'other');
      };
      // The plan over every owner still to measure (read in pages, the server answering between
      // them): owners grouped with the copies they share, so each file is read once per group.
      // Grouped over all of them, not a page: the copies of a book are often far apart in the
      // catalog (on the live run's 55,932 owners: 54 % of the readings against 72 % by pages).
      const owners: { owner: number; others: number[] }[] = [];
      const known = new Map<number, boolean>();
      const settledNow = (key: number) => {
        let v = known.get(key);
        if (v === undefined) known.set(key, (v = settled(key)));
        return v;
      };
      for (let after = 0; ; ) {
        const page = rows(
          `AND json_array_length(facts_json, '$.cands') > 0
             AND json_extract(facts_json, '$.measured') IS NULL AND id > ?`,
          2000,
          after,
        );
        if (!page.length) break;
        for (const f of page) {
          const fx = facts(f);
          const covered = new Set(fx.covered ?? []);
          const others = (fx.cands ?? []).filter((o) => !covered.has(o));
          owners.push({ owner: f.id, others: neededOthers(f.id, others, settledNow) });
        }
        after = page[page.length - 1].id;
        await yieldNow();
        if (shouldStop()) return 'wait';
      }
      if (!owners.length) {
        stage('pictures', 0, countNew(`AND json_extract(facts_json, '$.text.imageOnly') = 1`));
        return 'more';
      }
      showStep(
        p,
        `Measuring the pairs with the same text (${c.done.toLocaleString('en-US')} of ${c.total.toLocaleString('en-US')} books)`,
      );
      const qCache = new Map<number, Quality | null>();
      const units = groupUnits(owners, BOOKS_PER_COMPARE);
      const ok = await slice(() =>
        inPool(units, inFlight, endStream, async (u) => {
          // Settled again now: other units finish meanwhile.
          const pairs0 = u.pairs.filter((pr) => !(settled(pr.a) && (pr.b > 0 || settled(pr.b))));
          const news = new Map<number, NewText>();
          for (const pr of pairs0)
            for (const k of [pr.a, pr.b])
              if (k < 0 && !news.has(k)) {
                const r = byId.get(-k) as Row | undefined;
                if (r && facts(r).text) news.set(k, newText(r));
              }
          const pairs = pairs0.filter((pr) => news.has(pr.a) && (pr.b > 0 || news.has(pr.b)));
          const measured = pairs.length ? await measurePairs(cd, news, pairs) : [];
          const quality = this.qualityOf(cd, news, qCache, srcPacer);
          const add = new Map<number, MeasuredPair[]>();
          for (const m of measured) {
            if (!m.m) continue;
            for (const k of [m.pair.a, m.pair.b].filter((x) => news.has(x))) {
              const other = k === m.pair.a ? m.pair.b : m.pair.a;
              add.set(k, [
                ...(add.get(k) ?? []),
                await judgePair(cd, k, other, m.m, news, quality),
              ]);
            }
          }
          // The verdicts and the owners' "measured" marks in one transaction: units finish out
          // of order, and a restart measures again only the owners not marked (never twice).
          this.db.transaction(() => {
            for (const [k, vs] of add) {
              const r = byId.get(-k) as Row;
              const fx = facts(r);
              fx.verdicts = [...(fx.verdicts ?? []), ...vs];
              setFacts.run(JSON.stringify(fx), r.id);
            }
            for (const id of u.owners) {
              const own = facts(byId.get(id) as Row);
              own.measured = true;
              setFacts.run(JSON.stringify(own), id);
            }
          })();
          c.done += u.owners.length;
          saveNow();
        }),
      );
      // false: the stream ended (its time, another job's turn at the disk, or a stop).
      if (ok === null || shouldStop()) return 'wait';
      return 'more';
    }

    if (cmp.stage === 'pictures') {
      const r = await this.picturesStage(run, p, libraryId, libDir, books, srcPacer, {
        rows,
        facts,
        setFacts,
        slice,
        endStream,
        inFlight,
        saveNow,
        count: c,
      });
      if (r !== 'done') return r;
      stage('decide', 0, countNew(`AND json_extract(facts_json, '$.compared') IS NULL`));
      return 'more';
    }

    // decide
    const part = rows(`AND json_extract(facts_json, '$.compared') IS NULL`, 500);
    if (!part.length) {
      // Manga part B: then against the other libraries (a run made before has none: run 7).
      if ((p.otherLibraries ?? []).length) {
        const r = await this.crossStep(run, p, keys, shouldStop);
        if (r !== 'done') return r;
      }
      p.cmp = undefined;
      this.next(run.id, p, 'confirm');
      return 'more';
    }
    showStep(
      p,
      `Deciding each new book (${c.done.toLocaleString('en-US')} of ${c.total.toLocaleString('en-US')})`,
    );
    const set = this.db.prepare(
      `UPDATE calibre_arrival_files SET outcome = ?, detail = ?, calibre_id = ?, calibre_uuid = ?,
         facts_json = ?, decided_at = ?, run_id = ${run.id} WHERE id = ?`,
    );
    for (const f of part) {
      const fx = facts(f);
      const vs = fx.verdicts ?? [];
      fx.compared = true;
      const factsPlus = JSON.stringify(fx);
      const lostTo = vs.find((v) => v.keep === 'other');
      const tie = lostTo ? undefined : askVerdict(vs, f.id);
      const beat = vs.filter((v) => v.keep === 'new' && v.otherKey > 0);
      // Manga part D1: the same pages as a library book with no copy clearly better: not added
      // until you choose (a copy found only by its pages is never added by itself).
      const toLook = vs.find(
        (v) =>
          v.basis === 'pictures' && v.cls === 'review' && v.otherKey > 0 && books.get(v.otherKey),
      );
      const what = (v: MeasuredPair) => (v.basis === 'pictures' ? 'pages' : 'text');
      if (tie) {
        const b = tie.otherKey > 0 ? books.get(tie.otherKey) : undefined;
        const calibreId = b ? tie.otherKey : null;
        set.run(
          'better_review',
          askDetail(tie),
          calibreId,
          b?.uuid ?? null,
          factsPlus,
          Date.now(),
          f.id,
        );
        addCopyReview(this.db, {
          runId: run.id,
          fileId: f.id,
          calibreId,
          uuid: b?.uuid ?? null,
          detail: {
            pair: pairOf(tie),
            title: b?.title ?? null,
            ...(b ? {} : { partnerFileId: -tie.otherKey }),
          },
        });
      } else if (lostTo) {
        const isLib = lostTo.otherKey > 0;
        const b = isLib ? books.get(lostTo.otherKey) : null;
        set.run(
          'duplicate',
          isLib
            ? `The same ${what(lostTo)} as Calibre book ${lostTo.otherKey}, which is as good or better (${lostTo.reason})`
            : `The same ${what(lostTo)} as ${-lostTo.otherKey} in this run, which is as good or better`,
          isLib ? lostTo.otherKey : null,
          b?.uuid ?? null,
          factsPlus,
          Date.now(),
          f.id,
        );
      } else if (beat.length && books.get(beat[0].otherKey)) {
        const target = beat[0];
        const b = books.get(target.otherKey)!;
        const pair = {
          aInB: target.aInB,
          bInA: target.bInA,
          cls: target.cls,
          rule: target.rule,
          reason: target.reason,
          best: target.best,
        };
        if (hasReaderData(pd, b.uuid) && !progressMoves(target.cls)) {
          set.run(
            'better_review',
            `Better than Calibre book ${target.otherKey}, which has your reading data`,
            target.otherKey,
            b.uuid,
            factsPlus,
            Date.now(),
            f.id,
          );
          this.addReview(
            run.id,
            `better:${f.id}:${b.uuid}`,
            'better_copy',
            f.id,
            target.otherKey,
            b.uuid,
            {
              pair,
              title: b.title,
            },
          );
        } else {
          // The pair stays with the file: the run that adds it (maybe a later one) proposes
          // the older copy's removal from it.
          set.run(
            'better',
            `Better than Calibre book ${target.otherKey} (${target.reason}); added, then the older copy is removed`,
            target.otherKey,
            b.uuid,
            JSON.stringify({ ...fx, better: pair }),
            Date.now(),
            f.id,
          );
          p.betterOf[String(f.id)] = { calibreId: target.otherKey, uuid: b.uuid, pair };
        }
      } else if (toLook) {
        const b = books.get(toLook.otherKey)!;
        set.run(
          'better_review',
          `The same pages as Calibre book ${toLook.otherKey}: ${toLook.reason}`,
          toLook.otherKey,
          b.uuid,
          factsPlus,
          Date.now(),
          f.id,
        );
        this.addReview(
          run.id,
          `better:${f.id}:${b.uuid}`,
          'better_copy',
          f.id,
          toLook.otherKey,
          b.uuid,
          {
            pair: {
              aInB: toLook.aInB,
              bInA: toLook.bInA,
              cls: toLook.cls,
              rule: toLook.rule,
              reason: toLook.reason,
              best: toLook.best,
              basis: 'pictures',
            },
            title: b.title,
          },
        );
      } else {
        set.run('new', null, null, null, factsPlus, Date.now(), f.id);
      }
      c.done++;
    }
    await yieldNow();
    return 'more';
  }

  /**
   * Manga part B (answer 3 at stop 0): the files still new after their own library's check are
   * checked against each other library: identical files (stage 1's hashes of that library), then
   * the same text (that library's candidate index and stage 3's measure and best copy). A file
   * that is a copy of a book there is recorded (identical or duplicate), never added; a file
   * better than that library's copy goes to review (nothing is removed from one library because
   * of a book in another). Resumable: the part and the cursor are kept in the run.
   */
  /**
   * Manga part D1, the compare's "pictures" part: every library's picture books given page
   * facts (read where stage 3 has none), then each new picture book's pages read, then all of
   * them matched at once against every library and each other; the verdicts go with the files
   * (own library and new files: verdicts; another library: crossVerdicts) for the decide steps.
   */
  private async picturesStage(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    libDir: string,
    books: Map<number, SnapshotBook>,
    srcPacer: SourcePacer,
    h: {
      rows: (
        where: string,
        limit: number,
        ...args: unknown[]
      ) => { id: number; pair_key: string; rel_path: string; facts_json: string | null }[];
      facts: (r: { facts_json: string | null }) => CompareFacts;
      setFacts: Database.Statement;
      slice: <T>(fn: () => Promise<T>) => Promise<T | null>;
      endStream: () => boolean;
      inFlight: number;
      saveNow: () => void;
      count: PhaseCount;
    },
  ): Promise<'more' | 'wait' | 'done'> {
    void run;
    const cmp = p.cmp!;
    const reader = this.deps.reader();
    const libs: PictureLibrary[] = [{ libraryId, libDir, books }];
    for (const other of p.otherLibraries ?? []) {
      if ((p.identicalOnly ?? []).includes(other)) continue;
      const row = getLibrary(this.deps.main, other);
      if (!row || !this.deps.calibreDir || !fs.existsSync(snapshotFile(this.deps.cacheDir, other)))
        continue;
      libs.push({
        libraryId: other,
        libDir: path.join(this.deps.calibreDir, row.folder),
        books: this.snapshotBooks(other),
      });
    }
    // 1. The libraries' picture books (stage 3 read most of them; the rest now, 200 at a time),
    // from disk1's own path where it is mounted (CALIBRE_DISK_DIR), waiting while the server is
    // slow to answer (pacing.pauseAtLagMs).
    if (!cmp.picLibraries) {
      const diskDir = this.deps.calibreDiskDir ?? null;
      const calibreDir = this.deps.calibreDir;
      for (const l of libs)
        if (diskDir && calibreDir) {
          const rel = path.relative(calibreDir, l.libDir);
          if (rel && !rel.startsWith('..') && !path.isAbsolute(rel))
            l.readDir = path.join(diskDir, rel);
        }
      const lagMs = getSettings(this.db).pacing.pauseAtLagMs;
      const pause = () => lagMs > 0 && loopLagMs() > lagMs;
      let cut = false;
      const left = await h.slice(async () => {
        let n = 0;
        let pending = 0;
        for (const [i, l] of libs.entries()) {
          if (cut) {
            // The stream ended in an earlier library: this one's books are counted next turn.
            n += cmp.picLibLeft?.[i] ?? 0;
            continue;
          }
          const r = await ensureLibraryPictures(
            this.db,
            this.deps.cacheDir,
            reader,
            l,
            srcPacer,
            h.endStream,
            { limit: 200, pause },
          );
          if (r === null) return null;
          if (r.stopped) cut = true;
          (cmp.picLibLeft ??= [])[i] = r.left;
          n += r.left;
          pending += r.pending;
        }
        // The bar counts these reads (its own start, so the time left is their pace).
        if (cmp.picLibTotal === undefined) {
          cmp.picNewTotal = h.count.total;
          cmp.picLibTotal = pending;
          cmp.startedAt = Date.now();
          cmp.startDone = 0;
        }
        h.count.total = Math.max(cmp.picLibTotal, n);
        h.count.done = h.count.total - n;
        return n;
      });
      // Counted once the first slice has read (null: the disk went to another job first).
      if (cmp.picLibTotal !== undefined && h.count.total > 0)
        showStep(
          p,
          `Reading the library's picture books stage 3 has not read yet (${h.count.done.toLocaleString('en-US')} of ${h.count.total.toLocaleString('en-US')})`,
        );
      // A call the stream's end cut short waits its turn as before (its reads are kept).
      if (left === null || cut || this.stopRequested) return 'wait';
      if (left > 0) return 'more';
      cmp.picLibraries = true;
      if (cmp.picLibTotal !== undefined) {
        h.count.done = 0;
        h.count.total = cmp.picNewTotal ?? 0;
        cmp.startedAt = Date.now();
        cmp.startDone = 0;
      }
      return 'more';
    }
    // 2. The new picture books' pages (kept by path, size and mtime).
    const part = h.rows(
      `AND json_extract(facts_json, '$.text.imageOnly') = 1 AND json_extract(facts_json, '$.pictures') IS NULL`,
      h.inFlight * 20,
    );
    if (part.length) {
      showStep(
        p,
        `Reading the new picture books' pages (${h.count.done.toLocaleString('en-US')} of ${h.count.total.toLocaleString('en-US')})`,
      );
      const ok = await h.slice(() =>
        inPool(part, h.inFlight, h.endStream, async (f) => {
          const fx = h.facts(f);
          const q = await qualityOfFile(this.sourcePath(f.pair_key, f.rel_path), {
            calibreId: -f.id,
            chars: fx.text?.chars ?? 0,
            ruby: 0,
            tocEntries: 0,
            customTags: 0,
            addedAt: null,
            pacer: srcPacer,
            cache: this.db,
          });
          // 'read' (the pages are in calibre_arrival_quality) or 'unreadable' (no picture check).
          fx.pictures = q ? 'read' : 'unreadable';
          h.setFacts.run(JSON.stringify(fx), f.id);
          h.count.done++;
          h.saveNow();
        }),
      );
      if (ok === null || this.stopRequested) return 'wait';
      return 'more';
    }
    // 3. All of them matched at once (the index of every library's pages, in a reader process).
    const all: { id: number; pair_key: string; rel_path: string; facts_json: string | null }[] = [];
    for (let after = 0; ; ) {
      const page = h.rows(
        `AND json_extract(facts_json, '$.pictures') = 'read' AND id > ?`,
        2000,
        after,
      );
      if (!page.length) break;
      all.push(...page);
      after = page[page.length - 1].id;
    }
    if (!all.length) return 'done';
    // One step over all of them (the index of every library's pages): counted as its books.
    h.count.done = 0;
    h.count.total = all.length;
    showStep(
      p,
      `Comparing the new picture books' pages with the libraries' (${all.length.toLocaleString('en-US')} books)`,
    );
    h.saveNow();
    const news: NewPictureBook[] = [];
    for (const f of all) {
      const fx = h.facts(f);
      const q = await qualityOfFile(this.sourcePath(f.pair_key, f.rel_path), {
        calibreId: -f.id,
        chars: 0,
        ruby: 0,
        tocEntries: 0,
        customTags: 0,
        addedAt: null,
        pacer: srcPacer,
        cache: this.db,
      });
      if (!q) continue;
      news.push({
        key: -f.id,
        titles: [
          fx.title ?? '',
          fx.text?.fileTitle ?? '',
          path.posix.basename(f.rel_path, '.epub'),
        ].filter(Boolean),
        pictures: q.images,
      });
    }
    const byLib = new Map(libs.map((l) => [l.libraryId, l]));
    const verdicts = await h.slice(() =>
      matchNewPictures(this.db, this.deps.cacheDir, reader, libs, news, (lib, id) =>
        readLibraryPictures(this.db, this.deps.cacheDir, reader, byLib.get(lib)!, id, srcPacer),
      ),
    );
    if (verdicts === null) return 'wait';
    // Plan C: two new copies of one volume that only differ by joined two-page spreads are the
    // same content in two layouts: both stay (never a copy of each other; their pair no longer
    // held as "the same volume"). Their pages are read again for the spreads' halves.
    const fileOfKey = new Map(all.map((f) => [-f.id, f]));
    const layoutPages = new Map<number, PageHashes[] | null>();
    const pagesOf = async (key: number) => {
      if (!layoutPages.has(key)) {
        const f = fileOfKey.get(key);
        layoutPages.set(
          key,
          f
            ? await epubPageHashes(this.sourcePath(f.pair_key, f.rel_path)).catch(() => null)
            : null,
        );
      }
      return layoutPages.get(key) ?? null;
    };
    const sameBits = getSettings(this.db).convert.extraSameBits;
    for (const [key, vs] of verdicts)
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i];
        if (v.rule !== 'pictures:pages_split' || v.library !== null || key > v.otherKey) continue;
        const [pa, pb] = [await pagesOf(key), await pagesOf(v.otherKey)];
        if (!pa || !pb || !sameInTwoLayouts(pa, pb, sameBits)) continue;
        const layout = {
          cls: 'never' as const,
          rule: 'pictures:layout',
          reason: 'The same pages in two layouts (one joins the two-page spreads): both stay',
          keep: null,
          best: null,
        };
        vs[i] = { ...v, ...layout };
        const back = verdicts.get(v.otherKey) ?? [];
        const j = back.findIndex((x) => x.otherKey === key && x.rule === 'pictures:pages_split');
        if (j >= 0) back[j] = { ...back[j], ...layout };
      }
    this.db.transaction(() => {
      for (const f of all) {
        const fx = h.facts(f);
        const vs: PictureVerdictOf[] = verdicts.get(-f.id) ?? [];
        const own = vs.filter((v) => v.library === null || v.library === libraryId);
        const cross = vs.filter((v) => v.library !== null && v.library !== libraryId);
        fx.verdicts = [...(fx.verdicts ?? []), ...own];
        fx.crossVerdicts = [
          ...(fx.crossVerdicts ?? []),
          ...cross.map((v) => ({ ...v, library: v.library! })),
        ];
        fx.pictures = 'matched';
        fx.picturesV = ARRIVAL_PICTURES_VERSION;
        h.setFacts.run(JSON.stringify(fx), f.id);
      }
    })();
    this.log?.(
      `new arrivals: ${news.length} picture books compared by their pages (${[...verdicts.values()].reduce((a, v) => a + v.length, 0)} pairs)`,
    );
    return 'done';
  }

  private async crossStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    keys: string[],
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait' | 'done'> {
    const others = p.otherLibraries ?? [];
    p.cross ??= { at: 0, stage: 'library', cursor: 0 };
    const x = p.cross;
    const nextLibrary = () => {
      x.at++;
      x.stage = 'library';
      x.cursor = 0;
      delete x.pairs;
    };
    if (x.at >= others.length) return 'done';
    const lib = others[x.at];
    const onlyIdentical = (p.identicalOnly ?? []).includes(lib);
    const row = getLibrary(this.deps.main, lib);
    if (!row || !this.deps.calibreDir || !fs.existsSync(snapshotFile(this.deps.cacheDir, lib))) {
      nextLibrary();
      return 'more';
    }
    const name = row.name || row.folder;
    const libDir = path.join(this.deps.calibreDir, row.folder);
    const books = this.snapshotBooks(lib);
    const cd = this.compareDeps(lib, libDir, books);
    const pd = this.passDeps(run.id, lib, libDir);
    const settings = getSettings(this.db);
    const srcPacer = new SourcePacer(settings.pacing.readMbPerSecond * 1024 * 1024);
    const ph = keys.map(() => '?').join(', ');
    type Row = {
      id: number;
      pair_key: string;
      rel_path: string;
      size: number;
      sha256: string | null;
      facts_json: string | null;
    };
    const facts = (r: { facts_json: string | null }) =>
      (r.facts_json ? JSON.parse(r.facts_json) : {}) as CompareFacts;
    // The files of this run's folders still new after their own check, not checked against lib.
    const still = (after: number, limit: number) =>
      (
        this.db
          .prepare(
            `SELECT id, pair_key, rel_path, size, sha256, facts_json FROM calibre_arrival_files
             INDEXED BY calibre_arrival_files_outcome
             WHERE outcome = 'new' AND pair_key IN (${ph}) AND gone_at IS NULL AND id > ?
               AND json_extract(facts_json, '$.compared') = 1
             ORDER BY id LIMIT ${limit}`,
          )
          .all(...keys, after) as Row[]
      ).filter((r) => !(facts(r).crossChecked ?? []).includes(lib));
    const setFacts = this.db.prepare(
      'UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?',
    );
    const slice = async <T>(fn: () => Promise<T>) => this.withDisk(p, fn, shouldStop);
    // The bar counts each part of this check on its own (the compare phase's count).
    const c = this.count(p, 'compare');
    const stillCount = () => still(0, 1_000_000).length;

    if (x.stage === 'library') {
      // No file of this run left to check against it: nothing to read (run 11, 2026-11-28: a
      // run with no new files read every unread book of manga-library before moving on).
      const anyLeft = () => {
        let after = 0;
        for (;;) {
          const page = this.db
            .prepare(
              `SELECT id, facts_json FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
               WHERE outcome = 'new' AND pair_key IN (${ph}) AND gone_at IS NULL AND id > ?
                 AND json_extract(facts_json, '$.compared') = 1 ORDER BY id LIMIT 500`,
            )
            .all(...keys, after) as { id: number; facts_json: string | null }[];
          if (!page.length) return false;
          if (page.some((r) => !(facts(r).crossChecked ?? []).includes(lib))) return true;
          after = page[page.length - 1].id;
        }
      };
      if (!anyLeft()) {
        nextLibrary();
        return 'more';
      }
      // English books part A: identical files need no text of that library (hashed when asked).
      if (onlyIdentical) {
        x.stage = 'identical';
        x.cursor = 0;
        c.done = 0;
        c.total = stillCount();
        return 'more';
      }
      let libSaved = 0;
      const ok = await slice(() =>
        this.ensureLibraryFacts(cd, pd, books, srcPacer, shouldStop, (done, total) => {
          c.done = done;
          c.total = total;
          if (total > 0)
            showStep(p, `Reading the books of ${name} that stages 1 and 3 have not read yet`);
          if (Date.now() - libSaved >= PROGRESS_SAVE_MS) {
            libSaved = Date.now();
            this.save(run.id, p);
          }
        }),
      );
      if (ok === null || ok === false) return 'wait';
      x.stage = 'identical';
      x.cursor = 0;
      c.done = 0;
      c.total = stillCount();
      return 'more';
    }

    if (x.stage === 'identical') {
      const part = still(x.cursor, 200);
      if (!part.length) {
        // English books part A: another language's library: straight to deciding (no text).
        x.stage = onlyIdentical ? 'decide' : 'text';
        x.cursor = 0;
        return 'more';
      }
      if (c.total < c.done + part.length) c.total = c.done + stillCount();
      showStep(p, `Looking for identical copies in ${name}`);
      const libPacer = new Pacer(settings.pacing.readMbPerSecond * 1024 * 1024);
      const set = this.db.prepare(
        `UPDATE calibre_arrival_files SET outcome = 'identical', detail = ?, calibre_id = ?,
           calibre_uuid = ?, calibre_library_id = ?, decided_at = ?, run_id = ? WHERE id = ?`,
      );
      const setSha = this.db.prepare(
        'UPDATE calibre_arrival_files SET sha256 = ?, hashed_at = ? WHERE id = ?',
      );
      const ok = await slice(async () => {
        for (const r of part) {
          if (shouldStop()) return false;
          const same = await libraryHashesOfSize(pd, books, r.size, libPacer, shouldStop);
          let sha = r.sha256;
          if (!sha && same.length) {
            const file = this.sourcePath(r.pair_key, r.rel_path);
            const st = await lstatSource(file);
            const h =
              st && st.size === r.size ? await hashSource(file, srcPacer, shouldStop) : null;
            if (!h && shouldStop()) return false;
            if (h) {
              sha = h.sha256;
              setSha.run(sha, Date.now(), r.id);
            }
          }
          const hit = sha ? same.find((s) => s.sha256 === sha) : undefined;
          if (hit)
            set.run(
              `The same file as ${name} book ${hit.calibreId}`,
              hit.calibreId,
              books.get(hit.calibreId)!.uuid,
              lib,
              Date.now(),
              run.id,
              r.id,
            );
          x.cursor = r.id;
          c.done++;
        }
        return true;
      });
      if (ok === null || ok === false) return 'wait';
      return 'more';
    }

    const newText = (r: Row): NewText => {
      const t = facts(r).text!;
      return {
        key: -r.id,
        file: this.sourcePath(r.pair_key, r.rel_path),
        chars: t.chars,
        importChars: t.importChars,
        kind: t.kind,
        marker: t.marker,
        imageOnly: t.imageOnly,
        ruby: t.ruby,
        toc: t.toc,
        vertical: t.vertical,
        imageEntries: [],
        fileTitle: t.fileTitle,
        samples: t.samples,
        error: t.error,
      };
    };

    if (x.stage === 'text') {
      const all = still(0, 1_000_000).filter((r) => facts(r).text && !facts(r).text!.error);
      // One step over their sketches (the other library's index): counted as its books.
      c.done = 0;
      c.total = all.length;
      if (all.length) showStep(p, `Finding the books of ${name} with the same text`);
      this.save(run.id, p);
      const news = all.map(newText);
      // The new books' sketches are under the run's own library; the other library's index
      // compares them once they are under it too (dropped again when the run finishes).
      copyNewSketches(
        cd,
        p.libraryId ?? '',
        news.map((n) => n.key),
      );
      const pairs = news.length ? await candidatePairsOf(cd, news) : [];
      // Only a new book with a book of that library: two new books were compared already.
      x.pairs = pairs.filter((pr) => pr.a < 0 !== pr.b < 0);
      x.stage = 'measure';
      x.cursor = 0;
      return 'more';
    }

    if (x.stage === 'measure') {
      const pairs = x.pairs ?? [];
      if (x.cursor >= pairs.length) {
        x.stage = 'decide';
        x.cursor = 0;
        return 'more';
      }
      c.done = x.cursor;
      c.total = pairs.length;
      showStep(
        p,
        `Measuring the pairs with the same text in ${name} (${x.cursor} of ${pairs.length})`,
      );
      const chunk = pairs.slice(x.cursor, x.cursor + 20);
      const byId = this.db.prepare(
        'SELECT id, pair_key, rel_path, size, sha256, facts_json FROM calibre_arrival_files WHERE id = ?',
      );
      const ok = await slice(async () => {
        const news = new Map<number, NewText>();
        for (const pr of chunk)
          for (const k of [pr.a, pr.b])
            if (k < 0 && !news.has(k)) {
              const r = byId.get(-k) as Row | undefined;
              if (r && facts(r).text) news.set(k, newText(r));
            }
        const measured = await measurePairs(
          cd,
          news,
          chunk.filter((pr) => news.has(pr.a < 0 ? pr.a : pr.b)),
        );
        const quality = this.qualityOf(cd, news, new Map(), srcPacer);
        const add = new Map<number, (MeasuredPair & { library: string })[]>();
        for (const m of measured) {
          if (!m.m) continue;
          const k = m.pair.a < 0 ? m.pair.a : m.pair.b;
          const other = k === m.pair.a ? m.pair.b : m.pair.a;
          const v = await judgePair(cd, k, other, m.m, news, quality);
          add.set(k, [...(add.get(k) ?? []), { ...v, library: lib }]);
        }
        this.db.transaction(() => {
          for (const [k, vs] of add) {
            const r = byId.get(-k) as Row;
            const fx = facts(r);
            fx.crossVerdicts = [...(fx.crossVerdicts ?? []), ...vs];
            setFacts.run(JSON.stringify(fx), r.id);
          }
        })();
        return true;
      });
      if (ok === null || ok === false) return 'wait';
      x.cursor += chunk.length;
      this.save(run.id, p);
      return 'more';
    }

    // decide: each file still new, by its verdicts against this library.
    const part = still(x.cursor, 500);
    if (!part.length) {
      nextLibrary();
      return 'more';
    }
    if (x.cursor === 0 || c.total < c.done + part.length) {
      c.done = 0;
      c.total = stillCount();
    }
    showStep(p, `Deciding each new book against ${name}`);
    const set = this.db.prepare(
      `UPDATE calibre_arrival_files SET outcome = ?, detail = ?, calibre_id = ?, calibre_uuid = ?,
         calibre_library_id = ?, facts_json = ?, decided_at = ?, run_id = ? WHERE id = ?`,
    );
    this.db.transaction(() => {
      for (const r of part) {
        const fx = facts(r);
        const vs = (fx.crossVerdicts ?? []).filter((v) => v.library === lib);
        fx.crossChecked = [...(fx.crossChecked ?? []), lib];
        const json = JSON.stringify(fx);
        const lostTo = vs.find((v) => v.keep === 'other');
        const tie = lostTo ? undefined : askVerdict(vs, r.id);
        const beat =
          vs.find((v) => v.keep === 'new' && books.get(v.otherKey)) ??
          (tie && books.get(tie.otherKey) ? tie : undefined) ??
          // Manga part D1: the same pages with no copy clearly better: review, never added.
          vs.find((v) => v.basis === 'pictures' && v.cls === 'review' && books.get(v.otherKey));
        const named = lostTo;
        if (named && books.get(named.otherKey)) {
          set.run(
            'duplicate',
            `The same ${named.basis === 'pictures' ? 'pages' : 'text'} as ${name} book ${named.otherKey}, which is as good or better (${named.reason})`,
            named.otherKey,
            books.get(named.otherKey)!.uuid,
            lib,
            json,
            Date.now(),
            run.id,
            r.id,
          );
        } else if (beat) {
          const b = books.get(beat.otherKey)!;
          set.run(
            'better_review',
            beat === tie
              ? `The same text as ${name} book ${beat.otherKey}, and you decide: ${beat.best?.reason}`
              : `Better than ${name} book ${beat.otherKey} (${beat.reason}): a copy in the other library is never replaced by itself`,
            beat.otherKey,
            b.uuid,
            lib,
            json,
            Date.now(),
            run.id,
            r.id,
          );
          this.addReview(
            run.id,
            `cross:${r.id}:${b.uuid}`,
            'cross_copy',
            r.id,
            beat.otherKey,
            b.uuid,
            {
              pair: {
                aInB: beat.aInB,
                bInA: beat.bInA,
                cls: beat.cls,
                rule: beat.rule,
                reason: beat.reason,
                best: beat.best,
              },
              title: b.title,
              library: lib,
              libraryName: name,
            },
            lib,
          );
        } else setFacts.run(json, r.id);
        x.cursor = r.id;
      }
    })();
    c.done += part.length;
    return 'more';
  }

  /**
   * The library's books without stage 1's file facts or stage 3's text facts (books added since
   * those stages' analyses) are stated and read now, so a new file is compared with every book.
   * At most 2,000 a run (the rest the next run); false when stopped.
   */
  private async ensureLibraryFacts(
    cd: CompareDeps,
    pd: PassDeps,
    books: Map<number, SnapshotBook>,
    pacer: SourcePacer,
    shouldStop: () => boolean,
    /** The bar: books stat'ed and read, of those found without facts. */
    progress?: (done: number, total: number) => void,
  ): Promise<boolean> {
    const has = (table: string) =>
      new Set(
        (
          this.db
            .prepare(`SELECT calibre_id FROM ${table} WHERE library_id = ?`)
            .all(pd.libraryId) as { calibre_id: number }[]
        ).map((r) => r.calibre_id),
      );
    const facts = has('file_facts');
    const noFacts = [...books.values()].filter((b) => !facts.has(b.calibreId)).slice(0, 2000);
    progress?.(0, noFacts.length);
    if (noFacts.length) await statBooks(pd, noFacts);
    const text = has('text_facts');
    const noText = [...books.values()].filter((b) => !text.has(b.calibreId)).slice(0, 2000);
    const total = noFacts.length + noText.length;
    let done = noFacts.length;
    progress?.(done, total);
    for (const b of noText) {
      if (shouldStop()) return false;
      progress?.(done++, total);
      const file = resolveInside(pd.libDir, b.filePath) as string;
      const st = await statFile(file);
      if (!st) continue;
      const t = await readNewText(cd, b.calibreId, file, [b.title], pacer);
      saveLibraryText(
        cd,
        {
          calibreId: b.calibreId,
          uuid: b.uuid,
          title: b.title,
          filePath: b.filePath,
          lastModified: b.lastModified,
        },
        st,
        this.buildOf(pd.libraryId),
        t,
      );
    }
    return true;
  }

  // ---------------------------------------------------------------- plan, add, index

  private planStep(run: RunRow & { p: RunProgress }, p: RunProgress): void {
    const now = Date.now();
    for (const pair of p.pairs) {
      // A folder's first run (its Preview) is done once every file in it was looked at; from
      // then on it stays done (files a later download leaves waiting don't undo it). Runs that
      // start after that add from the folder when the card is On (WP20g stop 2: the first look
      // marked 98,572 EPUBs as waiting; "Add these" removed by the user, On is the go-ahead).
      const row = this.db
        .prepare('SELECT first_done_at FROM calibre_arrival_pairs WHERE pair_key = ?')
        .get(pair.key) as { first_done_at: number | null } | undefined;
      if (row?.first_done_at != null) continue;
      if (this.waitingFiles(pair.key) > 0) {
        this.db
          .prepare(
            'UPDATE calibre_arrival_pairs SET first_run_id = COALESCE(first_run_id, ?) WHERE pair_key = ?',
          )
          .run(run.id, pair.key);
        continue;
      }
      this.db
        .prepare(
          `UPDATE calibre_arrival_pairs SET first_run_id = COALESCE(first_run_id, ?), first_done_at = ?
           WHERE pair_key = ?`,
        )
        .run(run.id, now, pair.key);
    }
  }

  /** A folder's books and archives not looked at yet (waiting to settle, or not read yet). */
  waitingFiles(pairKey: string): number {
    // Manga part C: picture books not converted (or checked) yet keep the folder's first run open.
    const o = this.conversions.open([pairKey]);
    const files = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
           WHERE outcome IN ('pending', 'waiting') AND pair_key = ? AND gone_at IS NULL
             AND kind IN ('epub', 'archive', 'volume')`,
        )
        .get(pairKey) as { n: number }
    ).n;
    return o.waiting + o.queued + o.converting + o.check + files;
  }

  /**
   * Whether a follow-up run may look only at a folder's waiting files: the library's run before it
   * read the folder to its end (it did not stop or fail on the way, and the folder is not new since),
   * and the folder doesn't convert picture books (a page that came since must hold its volume back).
   */
  private lookAgainEnough(run: RunRow, libraryId: string, key: string): boolean {
    if (this.convertingPairs([key]).length) return false;
    const before = this.db
      .prepare(
        `SELECT json_extract(progress_json, '$.walked') AS walked FROM calibre_arrival_runs
         WHERE library_id = ? AND id < ? ORDER BY id DESC LIMIT 1`,
      )
      .get(libraryId, run.id) as { walked: string | null } | undefined;
    return !!before?.walked && (JSON.parse(before.walked) as string[]).includes(key);
  }

  /**
   * Whether some file of a folder set up now, waiting to settle, has settled (a follow-up run
   * looks at it; a folder no longer set up never starts one).
   */
  private settledWaiting(libraryId: string, now: number): boolean {
    const a = getSettings(this.db).arrivals;
    const keys = a.pairs.filter((x) => x.libraryId === libraryId).map((x) => `${x.id}|${x.source}`);
    if (!keys.length) return false;
    const settleMs = a.settleMinutes * 60_000;
    return !!this.db
      .prepare(
        `SELECT 1 FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
         WHERE outcome IN ('pending', 'waiting') AND pair_key IN (${keys.map(() => '?').join(', ')})
           AND gone_at IS NULL AND kind IN ('epub', 'archive', 'volume')
           AND first_seen_at <= ? AND mtime_ms <= ? LIMIT 1`,
      )
      .get(...keys, now - settleMs, now - settleMs);
  }

  /**
   * The files a run adds: new and better copies of folders whose first run (a Preview) finished
   * before this run started; a folder's first run never adds, whatever the mode.
   */
  private filesToAdd(run: RunRow & { p: RunProgress }, p: RunProgress): number[] {
    const ready = p.pairs
      .map((x) => x.key)
      .filter((k) => {
        const r = this.db
          .prepare('SELECT first_done_at FROM calibre_arrival_pairs WHERE pair_key = ?')
          .get(k) as { first_done_at: number | null } | undefined;
        return r?.first_done_at != null && r.first_done_at < run.started_at;
      });
    if (!ready.length) return [];
    const ph = ready.map(() => '?').join(', ');
    // Manga part C: a converted picture book is added only while its folder converts (user,
    // 2026-11-30: switching "Convert picture books" off keeps them out until it is on again).
    const conv = this.convertingPairs(ready);
    const cph = conv.length ? conv.map(() => '?').join(', ') : "''";
    return (
      this.db
        .prepare(
          `SELECT id FROM calibre_arrival_files WHERE outcome IN ('new', 'better') AND pair_key IN (${ph})
             AND gone_at IS NULL AND json_extract(facts_json, '$.compared') IS NOT NULL
             AND (unit_id IS NULL OR pair_key IN (${cph}))
           AND json_extract(facts_json, '$.held') IS NULL AND id NOT IN (SELECT file_id FROM calibre_arrival_batch_items i
               JOIN calibre_arrival_batches b ON b.id = i.batch_id WHERE b.kind = 'add' AND i.state <> 'failed')
           ORDER BY id`,
        )
        .all(...ready, ...conv) as { id: number }[]
    ).map((r) => r.id);
  }

  /**
   * Why a write (an add, a removal, a field write) must wait: the safety checks. Asked only when
   * there is something to write.
   */
  private checksWait(p: RunProgress): boolean {
    const c = this.checksOf(p);
    if (c && !c.ok) {
      waitFor(p, 'setup', `Waiting for the safety checks: ${c.failing.join('; ')}`);
      // Kept in the run: a wait of two hours (run 108, 2026-12-25) could not be explained later.
      const now = Date.now();
      const w = ((p.checkWaits ??= {})[p.phase] ??= { failing: [], since: now, until: now });
      w.until = now;
      const more = c.failing.filter((x) => !w.failing.includes(x));
      if (more.length) {
        w.failing.push(...more);
        this.log(`New arrivals: ${p.phase} waits for the safety checks: ${more.join('; ')}`);
      }
      return true;
    }
    return false;
  }

  private checksOf(p: RunProgress): { ok: boolean; failing: string[] } | undefined {
    return this.deps.checksPass?.(p.libraryId ?? this.deps.targetLibrary() ?? '');
  }

  private checksOk(p: RunProgress): boolean {
    return this.checksOf(p)?.ok !== false;
  }

  private async addStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const c = this.count(p, 'add');
    // Planned once the adds are planned (a run saved before says so by its count). Before that the
    // bar counts the books read to be added.
    p.addPlanned ??= c.total > 0;
    const plan = !p.addPlanned && !this.addBatches.busy(run.id);
    let ids = plan ? this.filesToAdd(run, p) : [];
    if (plan && !ids.length) {
      this.next(run.id, p, 'index');
      return 'more';
    }
    if (!p.addPlanned && this.checksWait(p)) return 'wait';
    if (plan) {
      // A book is hashed when it is added (the sidecar checks the copy it is sent against it,
      // and the check step the library's copy), in slices under the disk lock.
      const unhashed = this.db
        .prepare(
          `SELECT id, pair_key, rel_path, size, mtime_ms, archive_id FROM calibre_arrival_files
           WHERE id IN (SELECT value FROM json_each(?)) AND sha256 IS NULL ORDER BY id LIMIT 50`,
        )
        .all(JSON.stringify(ids)) as {
        id: number;
        pair_key: string;
        rel_path: string;
        size: number;
        mtime_ms: number;
        archive_id: number | null;
      }[];
      if (unhashed.length) {
        const left = (
          this.db
            .prepare(
              `SELECT COUNT(*) AS n FROM calibre_arrival_files
               WHERE id IN (SELECT value FROM json_each(?)) AND sha256 IS NULL`,
            )
            .get(JSON.stringify(ids)) as { n: number }
        ).n;
        c.total = ids.length;
        c.done = ids.length - left;
        showStep(p, 'Reading the books to add');
        const pacer = new SourcePacer(getSettings(this.db).pacing.readMbPerSecond * 1024 * 1024);
        const setSha = this.db.prepare(
          'UPDATE calibre_arrival_files SET sha256 = ?, hashed_at = ? WHERE id = ?',
        );
        const changed = this.db.prepare(
          `UPDATE calibre_arrival_files SET outcome = 'waiting', detail = 'Changed since it was seen',
             run_id = ?, decided_at = ? WHERE id = ?`,
        );
        const ok = await this.withDisk(
          p,
          async () => {
            for (const f of unhashed) {
              if (shouldStop()) return false;
              const file = this.sourcePath(f.pair_key, f.rel_path);
              const st = await lstatSource(file);
              // As identify: an unpacked file's mtime is when the sidecar wrote it.
              if (
                !st ||
                st.size !== f.size ||
                (f.archive_id === null && st.mtimeMs !== f.mtime_ms)
              ) {
                // Looked at again (identify, compare) by the next run.
                changed.run(run.id, Date.now(), f.id);
                continue;
              }
              const h = await hashSource(file, pacer, shouldStop);
              if (!h) return false;
              setSha.run(h.sha256, Date.now(), f.id);
            }
            return true;
          },
          shouldStop,
        );
        if (ok === null || ok === false) return 'wait';
        return 'more';
      }
      ids = this.filesToAdd(run, p);
      if (!ids.length) {
        this.next(run.id, p, 'index');
        return 'more';
      }
      this.nameFromTwins(libraryId, ids);
      this.addBatches.planAdds(run.id, libraryId, ids);
      c.total = ids.length;
      c.done = 0;
      p.addPlanned = true;
    }
    const counts = this.addBatches.counts(run.id);
    c.done = (counts.added ?? 0) + (counts.failed ?? 0);
    if (this.addBatches.busy(run.id)) {
      showStep(p, 'Adding books to Calibre (the apply sidecar)');
      return 'wait';
    }
    // Every item ended: the catalog takes the results.
    const rows = this.db
      .prepare(
        `SELECT i.file_id, i.state, i.calibre_id, i.calibre_uuid, i.detail FROM calibre_arrival_batch_items i
         JOIN calibre_arrival_batches b ON b.id = i.batch_id WHERE b.run_id = ? AND b.kind = 'add'`,
      )
      .all(run.id) as {
      file_id: number;
      state: string;
      calibre_id: number | null;
      calibre_uuid: string | null;
      detail: string | null;
    }[];
    const now = Date.now();
    this.db.transaction(() => {
      for (const r of rows) {
        if (r.state === 'added' && r.calibre_id !== null && r.calibre_uuid) {
          this.db
            .prepare(
              `UPDATE calibre_arrival_files SET outcome = CASE WHEN outcome = 'better' THEN 'better' ELSE 'added' END,
                 calibre_id = CASE WHEN outcome = 'better' THEN calibre_id ELSE ? END,
                 calibre_uuid = CASE WHEN outcome = 'better' THEN calibre_uuid ELSE ? END,
                 facts_json = json_set(COALESCE(facts_json, '{}'), '$.addedAs', json(?)), decided_at = ? WHERE id = ?`,
            )
            .run(
              r.calibre_id,
              r.calibre_uuid,
              JSON.stringify({ calibreId: r.calibre_id, uuid: r.calibre_uuid }),
              now,
              r.file_id,
            );
          this.db
            .prepare(
              `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, file_id, added_at, run_id)
               VALUES (?, ?, ?, 'import', ?, ?, ?)
               ON CONFLICT(library_id, calibre_id) DO UPDATE SET origin = 'import', file_id = excluded.file_id,
                 run_id = excluded.run_id`,
            )
            .run(libraryId, r.calibre_id, r.calibre_uuid, r.file_id, now, run.id);
          p.scope.import.push(r.calibre_id);
        } else if (r.state === 'failed') {
          this.addReview(run.id, `add_failed:${r.file_id}`, 'add_failed', r.file_id, null, null, {
            detail: r.detail,
          });
        }
      }
    })();
    this.deps.wantIngest(libraryId);
    this.next(run.id, p, 'index');
    return 'more';
  }

  private async indexStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    libDir: string,
    shouldStop: () => boolean = () => false,
  ): Promise<'more' | 'wait'> {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    if (p.scope.import.length && !p.indexSeen) {
      const presence = fs.existsSync(file) ? readSnapshotPresence(file) : new Map();
      const ids = new Set([...presence.values()].map((x: { calibreId: number }) => x.calibreId));
      const missing = p.scope.import.filter((id) => !ids.has(id));
      if (missing.length) {
        this.deps.wantIngest(libraryId);
        waitFor(
          p,
          'index',
          `Waiting for the reader's library index to show the ${missing.length} added books`,
        );
        return 'wait';
      }
      p.indexSeen = true;
    }
    // The added books: each one's EPUB checked against the file it came from, and its text facts
    // carried over (stage 3 compares later arrivals with it). In slices with a bar; a book already
    // checked (inCalibre, written in the same synchronous step as its text) is not read again.
    // Each book's catalog file comes from the run's own add items (WP20g run 7: a lookup per book
    // scanned the whole catalog, 1.85 s each at 194,351 rows, the server blocked meanwhile).
    const added = this.addedFiles(run.id);
    const books = this.snapshotBooks(libraryId);
    const cd = this.compareDeps(libraryId, libDir, books);
    const settings = getSettings(this.db);
    const pacer = new Pacer(settings.pacing.readMbPerSecond * 1024 * 1024);
    const c = this.count(p, 'index');
    c.total = p.scope.import.length;
    c.done = 0;
    const sliceEnd = Date.now() + 30_000;
    let open = 0;
    for (const id of p.scope.import) {
      const f = added.get(id) ?? this.addedFileByScan(id);
      if (!f) {
        c.done++;
        continue;
      }
      const facts = f.facts_json ? JSON.parse(f.facts_json) : {};
      const b = books.get(id);
      const checked = facts.inCalibre as
        | { sameBytes: boolean; sha256: string | null; mtimeMs?: number | null }
        | undefined;
      // Checked before its hash was kept for stage 1 (run 7, before this change): kept now when the
      // file has not changed since the add phase ended (every check came after that).
      if (checked && (checked.mtimeMs !== undefined || !checked.sha256 || !b)) {
        c.done++;
        continue;
      }
      if (!b) {
        c.done++;
        continue;
      }
      if (Date.now() > sliceEnd || shouldStop()) {
        open++;
        continue;
      }
      const epub = resolveInside(libDir, b.filePath);
      if (checked) {
        const st = await statFile(epub);
        const kept = !!st && st.size === f.size && st.mtimeMs <= f.decided_at;
        if (kept) this.keepLibraryHash(libraryId, b, st, checked.sha256!);
        this.db
          .prepare(
            `UPDATE calibre_arrival_files SET facts_json = json_set(facts_json, '$.inCalibre.mtimeMs', ?) WHERE id = ?`,
          )
          .run(kept ? st.mtimeMs : null, f.id);
        c.done++;
        continue;
      }
      const st = await statFile(epub);
      const h = st ? await hashSourceFile(epub, pacer) : null;
      const after = h ? await statFile(epub) : null;
      // The hash is kept for stage 1 (its file_facts) only when the file did not change while read:
      // stage 1 then never reads the added books again (WP20g run 7: 430 GB, about 3 hours).
      const stable = !!st && !!after && after.size === st.size && after.mtimeMs === st.mtimeMs;
      const same = !!h && h.sha256 === f.sha256;
      if (stable && h) this.keepLibraryHash(libraryId, b, st, h.sha256);
      this.db
        .prepare(
          `UPDATE calibre_arrival_files SET facts_json = json_set(COALESCE(facts_json, '{}'), '$.inCalibre', json(?)) WHERE id = ?`,
        )
        .run(
          JSON.stringify({
            sameBytes: same,
            sha256: h?.sha256 ?? null,
            mtimeMs: stable ? st.mtimeMs : null,
          }),
          f.id,
        );
      if (st && facts.text) {
        saveLibraryText(
          cd,
          {
            calibreId: id,
            uuid: b.uuid,
            title: b.title,
            filePath: b.filePath,
            lastModified: b.lastModified,
          },
          st,
          this.buildOf(libraryId),
          {
            ...facts.text,
            key: -f.id,
            file: epub,
            imageEntries: [],
            error: facts.text.error ?? null,
          } as NewText,
          -f.id,
        );
      }
      c.done++;
    }
    if (open) {
      showStep(
        p,
        `Checking the added books in Calibre: ${c.done.toLocaleString('en-US')} of ${c.total.toLocaleString('en-US')}`,
      );
      this.save(run.id, p);
      return 'more';
    }
    // The added files' sketches now live under their Calibre ids.
    dropNewSketches(
      cd,
      p.scope.import.flatMap((id) => {
        const f = added.get(id) ?? this.addedFileByScan(id);
        return f ? [-f.id] : [];
      }),
    );
    // The books added by hand, settled: in this run's scope.
    const hand = this.handSettled(libraryId);
    const now = Date.now();
    for (const b of hand) {
      this.db
        .prepare(
          'UPDATE calibre_known_books SET run_id = ?, settled_at = ? WHERE library_id = ? AND calibre_id = ?',
        )
        .run(run.id, now, libraryId, b.calibreId);
      p.scope.hand.push(b.calibreId);
    }
    const ins = this.db.prepare(
      `INSERT INTO calibre_arrival_books (run_id, library_id, calibre_id, calibre_uuid, origin, file_id)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(run_id, library_id, calibre_id) DO NOTHING`,
    );
    for (const id of p.scope.import) {
      const b = books.get(id);
      if (b) ins.run(run.id, libraryId, id, b.uuid, 'import', null);
    }
    for (const b of hand) ins.run(run.id, libraryId, b.calibreId, b.uuid, 'hand', null);
    // No new book in Calibre: stages 1-5 have nothing to do (and nothing waits for them); an On
    // run still writes the changes earlier runs held (a field paused by its gate, resumed since).
    // English held changes are decided again first (the stage-2 step), in Preview runs too.
    const redecide =
      !!this.deps.stage2(libraryId)?.decidesHeldAgain &&
      getStage(this.db, libraryId, 2).mode !== 'off' &&
      this.heldOpen2(libraryId, run.id).length > 0;
    this.next(
      run.id,
      p,
      !this.emptyScope(p)
        ? 'stage1'
        : redecide
          ? 'stage2'
          : run.mode === 'on' &&
              ([2, 4, 5].some((st) => this.heldAnalyses(st, libraryId, run.id).length) ||
                // Earlier runs' stage-5 changes still to propose again (S5_REDO_VERSION): the old
                // library step had deleted them, so nothing is open until the write step's redo
                // (2026-12-06: run 50 found no new file and never reached it).
                heldRuns5(this.db, libraryId, run.id).length > 0 ||
                lateRuns5(this.db, libraryId, run.id).length > 0)
            ? 'write2'
            : 'check',
    );
    return 'more';
  }

  private scopeBooks(p: RunProgress, libraryId: string): SnapshotBook[] {
    const books = this.snapshotBooks(libraryId);
    return [...p.scope.import, ...p.scope.hand]
      .map((id) => books.get(id))
      .filter((b): b is SnapshotBook => !!b);
  }

  private scopeUuids(p: RunProgress, libraryId: string): string[] {
    return this.scopeBooks(p, libraryId).map((b) => b.uuid);
  }

  /**
   * The run's books this library's stages 2-5 decide: every book but those the move by language
   * moves in this run (with that move On; they are decided by the English library's stages).
   */
  private stageUuids(p: RunProgress, libraryId: string): string[] {
    const all = this.scopeUuids(p, libraryId);
    if (!p.lang?.skip || !p.lang.auto.length) return all;
    const out = new Set(p.lang.auto);
    return all.filter((u) => !out.has(u));
  }

  // ---------------------------------------------------------------- stage 3

  private async stage3Step(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    libDir: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const books = this.snapshotBooks(libraryId);
    const pd = this.passDeps(run.id, libraryId, libDir);
    const facts = (id: number) =>
      this.db
        .prepare(
          'SELECT size, mtime_ms, sha256 FROM file_facts WHERE library_id = ? AND calibre_id = ?',
        )
        .get(libraryId, id) as
        | { size: number; mtime_ms: number; sha256: string | null }
        | undefined;
    const withFile = async (b: SnapshotBook) => {
      await statBooks(pd, [b]);
      let f = facts(b.calibreId);
      if (f && !f.sha256) {
        await libraryHashesOfSize(pd, books, f.size, new Pacer(0), shouldStop);
        f = facts(b.calibreId);
      }
      return f?.sha256 ? { ...b, sha256: f.sha256, size: f.size, mtimeMs: f.mtime_ms } : null;
    };
    // The copies stage 1 removes in this run are not stage 3's books, as in the cleanup's own
    // order (stage 3 analyses the library after stage 1's removals): proposing them again would
    // find them gone at the removal and pause stage 3.
    const goneBy1 = new Set(
      (
        this.db
          .prepare(
            `SELECT calibre_id FROM proposed_changes
             WHERE stage = 1 AND library_id = ? AND analysis_id = ? AND class = 'auto' AND field = 'book'
               AND state IN ('proposed', 'queued', 'applied')`,
          )
          .all(libraryId, pd.analysisId) as { calibre_id: number }[]
      ).map((r) => r.calibre_id),
    );
    const ok = await this.withDisk(
      p,
      async () => {
        // The better imports: the older library copy goes (it has no reader data: checked again).
        // The better copies this run added (compared in this run or an earlier Preview).
        const added = new Set(p.scope.import);
        const better = (
          this.db
            .prepare(
              `SELECT id, calibre_id, calibre_uuid, facts_json FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
               WHERE outcome = 'better' AND gone_at IS NULL`,
            )
            .all() as {
            id: number;
            calibre_id: number;
            calibre_uuid: string;
            facts_json: string | null;
          }[]
        ).filter((r) => {
          const f = r.facts_json ? JSON.parse(r.facts_json) : {};
          return f.addedAs && added.has(f.addedAs.calibreId);
        });
        for (const r of better)
          p.betterOf[String(r.id)] = {
            calibreId: r.calibre_id,
            uuid: r.calibre_uuid,
            pair: (JSON.parse(r.facts_json!).better ?? {}) as Record<string, unknown>,
          };
        for (const [fileId, x] of Object.entries(p.betterOf)) {
          const row = this.db
            .prepare('SELECT facts_json FROM calibre_arrival_files WHERE id = ?')
            .get(Number(fileId)) as {
            facts_json: string | null;
          };
          const rowFacts = row?.facts_json ? JSON.parse(row.facts_json) : {};
          const added = rowFacts.addedAs ?? null;
          const kept = added ? books.get(added.calibreId) : null;
          const old = books.get(x.calibreId);
          if (!kept || !old || old.uuid !== x.uuid) continue;
          if (goneBy1.has(old.calibreId) || goneBy1.has(kept.calibreId)) continue;
          // The removal's handoff carries your progress and collections to the new copy when it
          // has all the text and nothing of yours yet (the user, 2026-12-30).
          const move =
            progressMoves((x.pair as { cls?: string }).cls) && !hasReaderData(pd, kept.uuid);
          if (hasReaderData(pd, old.uuid) && !move) {
            this.addReview(
              run.id,
              `better:${fileId}:${old.uuid}`,
              'better_copy',
              Number(fileId),
              old.calibreId,
              old.uuid,
              { pair: x.pair, title: old.title },
            );
            continue;
          }
          const a = await withFile(old);
          const k = await withFile(kept);
          if (a && k) proposeStage3Removal(pd, a, k, x.pair);
        }
        // Your choices about two books already in Calibre.
        for (const c of libraryChoices(this.db)) {
          const old = books.get(c.oldId);
          const added = books.get(c.newId as number);
          if (!old || !added || old.uuid !== c.oldUuid) continue;
          if (c.newUuid && added.uuid !== c.newUuid) continue;
          const done = () =>
            this.db
              .prepare('UPDATE calibre_arrival_reviews SET applied_at = ? WHERE id = ?')
              .run(Date.now(), c.reviewId);
          if (c.choice === 'keep_both') {
            this.db
              .prepare(
                `INSERT INTO pair_decisions (library_id, a_uuid, b_uuid, decision, decided_at)
                 VALUES (?, ?, ?, 'keep_both', ?) ON CONFLICT DO NOTHING`,
              )
              .run(libraryId, old.uuid, added.uuid, Date.now());
            done();
            continue;
          }
          const [removed, kept] = c.choice === 'add_new' ? [old, added] : [added, old];
          // Progress moves only onto a book with none: with progress on both, both books stay.
          if (hasReaderData(pd, removed.uuid) && hasReaderData(pd, kept.uuid)) continue;
          const a = await withFile(removed);
          const k = await withFile(kept);
          if (!a || !k) continue;
          proposeStage3Removal(pd, a, k, c.pair);
          done();
        }
        // Books added by hand: compared with the library as stage 3 compares every book.
        const hand = p.scope.hand
          .filter((id) => !goneBy1.has(id))
          .map((id) => books.get(id))
          .filter((b): b is SnapshotBook => !!b);
        if (!hand.length) return true;
        const cd = this.compareDeps(libraryId, libDir, books);
        const pacer = new SourcePacer(getSettings(this.db).pacing.readMbPerSecond * 1024 * 1024);
        const news = new Map<number, NewText>();
        for (const b of hand) {
          if (shouldStop()) return false;
          const file = resolveInside(libDir, b.filePath) as string;
          const t = await readNewText(cd, b.calibreId, file, [b.title], pacer);
          news.set(b.calibreId, t);
          const st = await statFile(file);
          if (st)
            saveLibraryText(
              cd,
              {
                calibreId: b.calibreId,
                uuid: b.uuid,
                title: b.title,
                filePath: b.filePath,
                lastModified: b.lastModified,
              },
              st,
              this.buildOf(libraryId),
              t,
            );
        }
        const pairs = await candidatePairsOf(cd, [...news.values()]);
        const measured = await measurePairs(cd, news, pairs);
        const quality = async (k: number) => libraryQuality(cd, k, pacer);
        // A pair you or the review already decided in stage 3 stays as decided (stage 3's own
        // waiting list leaves it out the same way; WP20g stop 1: 4 of 16 pairs).
        // Two primary-key lookups (an OR here scanned every decision: lessons 3).
        const decision = this.db.prepare(
          'SELECT 1 FROM pair_decisions WHERE library_id = ? AND a_uuid = ? AND b_uuid = ?',
        );
        for (const m of measured) {
          if (!m.m) continue;
          const k = news.has(m.pair.a) ? m.pair.a : m.pair.b;
          const other = k === m.pair.a ? m.pair.b : m.pair.a;
          const ua = books.get(k)?.uuid;
          const ub = books.get(other)?.uuid;
          if (ua && ub && (decision.get(libraryId, ua, ub) || decision.get(libraryId, ub, ua)))
            continue;
          const v = await judgePair(cd, k, other, m.m, news, quality);
          if (v.keep === null || goneBy1.has(other)) continue;
          const removed = books.get(v.keep === 'new' ? other : k);
          const kept = books.get(v.keep === 'new' ? k : other);
          if (!removed || !kept) continue;
          const pair = {
            aInB: v.aInB,
            bInA: v.bInA,
            cls: v.cls,
            rule: v.rule,
            reason: v.reason,
            best: v.best,
          };
          // A new copy never takes the place of a library book with reader data: review.
          if (
            v.keep === 'new' &&
            !news.has(removed.calibreId) &&
            hasReaderData(pd, removed.uuid) &&
            !(progressMoves(v.cls) && !hasReaderData(pd, kept.uuid))
          ) {
            this.addReview(
              run.id,
              `better:${kept.uuid}:${removed.uuid}`,
              'better_copy',
              null,
              removed.calibreId,
              removed.uuid,
              { pair, newId: kept.calibreId, title: removed.title },
            );
            continue;
          }
          const a = await withFile(removed);
          const kk = await withFile(kept);
          if (a && kk) proposeStage3Removal(pd, a, kk, pair);
        }
        // One pipeline P4: a picture book added by hand has no text to compare: by its pages,
        // as a new picture book of the import is compared (manga part D1).
        const handPictures = hand.filter((b) => {
          const t = news.get(b.calibreId);
          return !!t && !t.error && t.imageOnly;
        });
        if (
          handPictures.length &&
          !(await this.handPictures(
            run.id,
            libraryId,
            libDir,
            books,
            handPictures,
            goneBy1,
            p,
            pd,
            withFile,
            decision,
            pacer,
          ))
        )
          return false;
        // Manga part B (answer 3): the same books against the other libraries, review only.
        for (const other of p.otherLibraries ?? []) {
          if (shouldStop()) return false;
          await this.crossHand(
            run.id,
            libraryId,
            other,
            hand,
            news,
            pacer,
            shouldStop,
            (p.identicalOnly ?? []).includes(other),
          );
        }
        return true;
      },
      shouldStop,
    );
    if (ok === null || ok === false) return 'wait';
    this.next(run.id, p, 'removals');
    return 'more';
  }

  /**
   * One pipeline P4: picture books added by hand, compared by their pages with every library's
   * picture books (arrivals/pictures.ts matchNewPictures, the import's own compare; the text
   * compare above finds nothing for a book without text). The same pages in this library: the
   * copy the picture rules keep stays and the other goes through stage 3's removal, as a text
   * pair does (never a library book with reader data: review; a pair already decided stays as
   * decided); no clear winner: both stay. In another library: a 'cross_copy' review item, never
   * a removal. False when stopped.
   */
  private async handPictures(
    runId: number,
    libraryId: string,
    libDir: string,
    books: Map<number, SnapshotBook>,
    hand: SnapshotBook[],
    goneBy1: Set<number>,
    p: RunProgress,
    pd: PassDeps,
    withFile: (
      b: SnapshotBook,
    ) => Promise<(SnapshotBook & { sha256: string; size: number; mtimeMs: number }) | null>,
    decision: Database.Statement,
    pacer: SourcePacer,
  ): Promise<boolean> {
    const reader = this.deps.reader();
    const libs: PictureLibrary[] = [{ libraryId, libDir, books }];
    for (const other of p.otherLibraries ?? []) {
      if ((p.identicalOnly ?? []).includes(other)) continue;
      const row = getLibrary(this.deps.main, other);
      if (!row || !this.deps.calibreDir || !fs.existsSync(snapshotFile(this.deps.cacheDir, other)))
        continue;
      libs.push({
        libraryId: other,
        libDir: path.join(this.deps.calibreDir, row.folder),
        books: this.snapshotBooks(other),
      });
    }
    const byLib = new Map(libs.map((l) => [l.libraryId, l]));
    const keyOf = (calibreId: number) => -(HAND_CROSS_KEY + calibreId);
    const news: NewPictureBook[] = [];
    for (const b of hand) {
      if (this.stopRequested) return false;
      const pictures = await readLibraryPictures(
        this.db,
        this.deps.cacheDir,
        reader,
        libs[0],
        b.calibreId,
        pacer,
      );
      if (pictures) news.push({ key: keyOf(b.calibreId), titles: [b.title], pictures });
    }
    if (!news.length) return true;
    const verdicts = await matchNewPictures(
      this.db,
      this.deps.cacheDir,
      reader,
      libs,
      news,
      (lib, id) =>
        readLibraryPictures(this.db, this.deps.cacheDir, reader, byLib.get(lib)!, id, pacer),
    );
    const handIds = new Set(news.map((n) => -n.key - HAND_CROSS_KEY));
    for (const b of hand) {
      for (const v of verdicts.get(keyOf(b.calibreId)) ?? []) {
        // Another book added by hand in this run is met as a library book (it is one); the
        // book's own row in the library's index is no pair.
        if (v.library === null || v.cls !== 'duplicate') continue;
        const otherId = v.otherKey;
        const inLib = v.library;
        if (inLib === libraryId && otherId === b.calibreId) continue;
        // Two books added by hand in this run meet from both sides: decided once (from the lower
        // id's), or a tie would send both away.
        if (inLib === libraryId && handIds.has(otherId) && otherId < b.calibreId) continue;
        const pair = {
          aInB: v.aInB,
          bInA: v.bInA,
          cls: v.cls,
          rule: v.rule,
          reason: v.reason,
          best: v.best,
        };
        if (inLib !== libraryId) {
          const lib = byLib.get(inLib)!;
          const there = lib.books.get(otherId);
          const row = getLibrary(this.deps.main, inLib);
          const name = row?.name || row?.folder || inLib;
          if (there)
            this.addReview(
              runId,
              `cross:${b.uuid}:${there.uuid}`,
              'cross_copy',
              null,
              there.calibreId,
              there.uuid,
              {
                reason: `The same pages as ${name} book ${otherId} (${v.reason})`,
                pair,
                title: there.title,
                newId: b.calibreId,
                library: inLib,
                libraryName: name,
              },
              inLib,
            );
          continue;
        }
        const other = books.get(otherId);
        if (!other || v.keep === null || goneBy1.has(otherId)) continue;
        if (
          decision.get(libraryId, b.uuid, other.uuid) ||
          decision.get(libraryId, other.uuid, b.uuid)
        )
          continue;
        const removed = v.keep === 'new' ? other : b;
        const kept = v.keep === 'new' ? b : other;
        if (
          v.keep === 'new' &&
          hasReaderData(pd, removed.uuid) &&
          !(progressMoves(v.cls) && !hasReaderData(pd, kept.uuid))
        ) {
          this.addReview(
            runId,
            `better:${kept.uuid}:${removed.uuid}`,
            'better_copy',
            null,
            removed.calibreId,
            removed.uuid,
            { pair, newId: kept.calibreId, title: removed.title },
          );
          continue;
        }
        const a = await withFile(removed);
        const kk = await withFile(kept);
        if (a && kk) proposeStage3Removal(pd, a, kk, pair);
      }
    }
    this.log?.(`new arrivals: ${news.length} picture books added by hand compared by their pages`);
    return true;
  }

  /**
   * Manga part B (answer 3 at stop 0): books added by hand to this library, checked against
   * another library: the same file (stage 1's hashes there) or the same text (that library's
   * candidate index, stage 3's measure and rules). A match is a 'cross_copy' review item, never a
   * removal (nothing leaves one library because of a book in another).
   */
  private async crossHand(
    runId: number,
    libraryId: string,
    other: string,
    hand: SnapshotBook[],
    own: Map<number, NewText>,
    pacer: SourcePacer,
    shouldStop: () => boolean,
    identicalOnly = false,
  ): Promise<void> {
    const row = getLibrary(this.deps.main, other);
    if (!row || !this.deps.calibreDir || !fs.existsSync(snapshotFile(this.deps.cacheDir, other)))
      return;
    const name = row.name || row.folder;
    const libDir = path.join(this.deps.calibreDir, row.folder);
    const ownDir = path.join(this.deps.calibreDir, getLibrary(this.deps.main, libraryId)!.folder);
    const books = this.snapshotBooks(other);
    const cd = this.compareDeps(other, libDir, books);
    const pd = this.passDeps(runId, other, libDir);
    const review = (b: SnapshotBook, there: SnapshotBook, detail: Record<string, unknown>) =>
      this.addReview(
        runId,
        `cross:${b.uuid}:${there.uuid}`,
        'cross_copy',
        null,
        there.calibreId,
        there.uuid,
        { ...detail, title: there.title, newId: b.calibreId, library: other, libraryName: name },
        other,
      );
    const found = new Set<number>();
    // The same file.
    const libPacer = new Pacer(getSettings(this.db).pacing.readMbPerSecond * 1024 * 1024);
    for (const b of hand) {
      if (shouldStop()) return;
      const file = resolveInside(ownDir, b.filePath) as string;
      const st = await statFile(file);
      if (!st) continue;
      const same = await libraryHashesOfSize(pd, books, st.size, libPacer, shouldStop);
      if (!same.length) continue;
      const h = await hashSource(file, pacer, shouldStop);
      const hit = h ? same.find((s) => s.sha256 === h.sha256) : undefined;
      if (hit && books.get(hit.calibreId)) {
        review(b, books.get(hit.calibreId)!, {
          reason: `The same file as ${name} book ${hit.calibreId}`,
        });
        found.add(b.calibreId);
      }
    }
    // English books part A: another language's library is checked for identical files only.
    if (identicalOnly) return;
    // The same text: the hand books' sketches under the other library, at keys of their own.
    const keyOf = (calibreId: number) => -(HAND_CROSS_KEY + calibreId);
    const news = new Map<number, NewText>();
    for (const b of hand) {
      const t = own.get(b.calibreId);
      if (!t || t.error || t.imageOnly || found.has(b.calibreId)) continue;
      copySketchAs(cd, libraryId, b.calibreId, keyOf(b.calibreId));
      news.set(keyOf(b.calibreId), { ...t, key: keyOf(b.calibreId) });
    }
    if (!news.size) return;
    try {
      const pairs = (await candidatePairsOf(cd, [...news.values()])).filter(
        (pr) => pr.a < 0 !== pr.b < 0,
      );
      if (!pairs.length) return;
      const measured = await measurePairs(cd, news, pairs);
      const quality = this.qualityOf(cd, news, new Map(), pacer);
      for (const m of measured) {
        if (!m.m || shouldStop()) continue;
        const k = m.pair.a < 0 ? m.pair.a : m.pair.b;
        const otherKey = k === m.pair.a ? m.pair.b : m.pair.a;
        const v = await judgePair(cd, k, otherKey, m.m, news, quality);
        if (v.cls !== 'duplicate' && v.cls !== 'superset') continue;
        const b = hand.find((x) => keyOf(x.calibreId) === k);
        const there = books.get(otherKey);
        if (!b || !there) continue;
        review(b, there, {
          reason: `The same text as ${name} book ${otherKey} (${v.reason})`,
          pair: {
            aInB: v.aInB,
            bInA: v.bInA,
            cls: v.cls,
            rule: v.rule,
            reason: v.reason,
            best: v.best,
          },
        });
      }
    } finally {
      dropCrossSketches(cd);
    }
  }

  // ---------------------------------------------------------------- stage 4

  private stage4Uuids(p: RunProgress): string[] {
    if (!p.stage4) return [];
    return (
      this.db
        .prepare(
          `SELECT calibre_uuid FROM stage4_books WHERE analysis_id = ? AND state = 'proposed' ORDER BY calibre_id`,
        )
        .all(p.stage4.analysisId) as { calibre_uuid: string }[]
    ).map((r) => r.calibre_uuid);
  }

  private async stage4Step(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const a4 = this.a4(libraryId);
    const lib4 = a4?.progress() ?? null;
    if (!a4 || !lib4 || lib4.phase !== 'done') {
      if (a4 && lib4 && lib4.phase !== 'done') {
        waitFor(p, 'other_run', "Waiting for stage 4's own analysis to finish");
        return 'wait';
      }
      this.next(run.id, p, 'stage5');
      return 'more';
    }
    const uuids = this.stageUuids(p, libraryId);
    if (!uuids.length) {
      this.next(run.id, p, 'stage5');
      return 'more';
    }
    if (!p.stage4) {
      p.stage4 = a4.arrivalView(lib4, run.id);
      this.save(run.id, p);
    }
    if (!p.stage4Read && this.deps.batches.awaitingIngest(2, libraryId)) {
      // Stage 4 reads each file where the reader's snapshot has it and compares with Calibre's
      // values there: a stage-2 write it hasn't taken in renamed the book's folder (Calibre names
      // it after the title and author), so the read found no file and the book was never decided
      // (723 books of runs 8-34, read 5-23 s after their stage-2 batch, 2026-12-03).
      waitFor(p, 'index', "Waiting for the reader's index to take in stage 2's changes");
      return 'wait';
    }
    if (!p.stage4Read) {
      // Resumable: only the books without a row of this run's view yet.
      const seen = new Set(
        (
          this.db
            .prepare('SELECT calibre_uuid FROM stage4_books WHERE analysis_id = ?')
            .all(p.stage4.analysisId) as { calibre_uuid: string }[]
        ).map((r) => r.calibre_uuid),
      );
      const unread = uuids.filter((u) => !seen.has(u));
      // The read's own count (hours for a big run: 9,798 books at ~36 a minute in run 10).
      const before = uuids.length - unread.length;
      const c4 = this.count(p, 'stage4');
      c4.done = before;
      c4.total = uuids.length;
      showStep(p, "Reading the new books' files");
      const n = await this.withDisk(
        p,
        () =>
          a4.arrivalRead(p.stage4!, unread, shouldStop, (done) =>
            this.passProgress(run.id, p, STAGE4_PARTS, 'read', before + done, uuids.length),
          ),
        shouldStop,
      );
      if (n === null || shouldStop()) return 'wait';
      p.stage4Read = true;
      this.save(run.id, p);
    }
    const done = await a4.arrivalStep(p.stage4);
    const counts = a4.arrivalCounts(p.stage4);
    this.setPart(p, 'lookups', STAGE4_PARTS);
    const c = this.count(p, 'stage4');
    c.total = uuids.length;
    c.done = (counts.proposed ?? 0) + (counts.error ?? 0);
    if (!done) {
      showStep(p, `Looking the new books up online (${c.done} of ${c.total})`);
      return 'wait';
    }
    this.next(run.id, p, 'ai');
    return 'more';
  }

  private async aiStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const a4 = this.a4(libraryId);
    const ai4 = this.ai4Of(libraryId);
    if (!ai4 || !a4 || !p.stage4) {
      this.next(run.id, p, 'write4');
      return 'more';
    }
    const design = getSettings(this.db).ai.booksArrivalsDesign;
    if (design !== 'E' && !p.jGate) {
      const lib4 = a4.progress();
      if (lib4) {
        const g = await ai4.jGate(lib4, design, shouldStop);
        if (!g.gate) {
          if (g.wait) waitFor(p, 'recorded', g.wait);
          else {
            // The labeled books' questions (two a book) counted on the bar while they are answered.
            const cg = this.count(p, 'ai');
            cg.total = g.asked ?? 0;
            cg.done = Math.max(0, cg.total - (g.pending ?? 0));
            if (cg.total > 0)
              showStep(p, `Asking the stronger pair about the labeled books (the ${design} gate)`);
            else clearStep(p);
          }
          return 'wait';
        }
        p.jGate = g.gate;
        if (g.gate.books > 0)
          this.log(
            `New arrivals: the ${design} gate on the labeled books ${g.gate.passed ? 'passed' : `is below its bar on ${g.gate.below.join(', ')} (E decides those fields)`}`,
          );
      }
    }
    p.ai ??= emptyArrivalAi(design);
    const uuids = this.stage4Uuids(p);
    const r = await ai4.step(p.stage4, p.ai, uuids, p.jGate, shouldStop);
    p.cost = p.ai.cost;
    if (p.ai.wait) waitFor(p, 'recorded', p.ai.wait);
    else clearStep(p);
    const c = this.count(p, 'ai');
    if (p.ai.phase === 'cheap' || p.ai.phase === 'strong') {
      // While the models answer: their questions (two a book), each pair counted on its own.
      this.setPart(p, p.ai.phase, p.ai.design === 'E' ? ['cheap'] : AI_PARTS);
      c.total = (p.ai.phase === 'cheap' ? p.ai.keys.length : p.ai.strongKeys.length) * 2;
      c.done = p.ai.pending === undefined ? 0 : Math.max(0, c.total - p.ai.pending);
    } else {
      c.total = uuids.length;
      c.done = p.ai.decided;
    }
    if (r === 'done') this.next(run.id, p, 'write4');
    return r === 'done' ? 'more' : r;
  }

  // ------------------------------------------------- English stages 4 and 5 (part I)

  /**
   * English books part I: stage 4's lookups of the run's own books (stage4/en/analysis.ts, the
   * same requests, follow-ups and rules as the library's pass), once the run's stage-2 write is
   * in the reader's snapshot (stage 4 reads Calibre's values and stage 2's stored evidence).
   */
  private async enStage4Step(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    en: EnglishStages,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const uuids = this.scopeUuids(p, libraryId);
    if (!uuids.length) {
      this.next(run.id, p, 'stage5');
      return 'more';
    }
    const e = (p.en ??= {});
    if (!e.read4 && this.deps.batches.awaitingIngest(2, libraryId)) {
      // As the Japanese run (2026-12-03): a stage-2 write the reader hasn't taken in renamed the
      // book's folder and changed its values; stage 4 compares with Calibre's values.
      waitFor(p, 'index', "Waiting for the reader's index to take in stage 2's changes");
      return 'wait';
    }
    const c = this.count(p, 'stage4');
    c.total = uuids.length;
    if (!e.read4) {
      await en.en4.arrivalRead(uuids);
      e.read4 = true;
      this.save(run.id, p);
    }
    const before = c.done;
    const r = await en.en4.arrivalStep(uuids, shouldStop);
    c.done = r.decided + r.errors;
    if (!r.done) {
      const line = `Looking the new books up online (${c.done} of ${c.total})`;
      if (c.done === before && r.fetch)
        waitFor(p, 'fetch', `${line}: waiting for the online sources`);
      else showStep(p, line);
      return 'wait';
    }
    e.lookups = { decided: r.decided, errors: r.errors };
    clearStep(p);
    this.next(run.id, p, 'ai');
    return 'more';
  }

  /**
   * English books part I: stage 4's AI check of the run's books (setup E, the library's models
   * and prompt), then their stage-4 proposals under the run's analysis with the library's guards
   * (an id another book holds or the decisions give to two books goes to review). The proposals
   * wait while the library's own pass is part way (the guards read its decisions).
   */
  private async enAiStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    en: EnglishStages,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const e = (p.en ??= {});
    const uuids = this.scopeUuids(p, libraryId);
    if (!uuids.length || !en.en4Write) {
      this.next(run.id, p, 'write4');
      return 'more';
    }
    const c = this.count(p, 'ai');
    if (en.en4Ai) {
      const view = (e.ai4 ??= emptyEn4ArrivalAi(`calibre4en:${arrivalAnalysisId(run.id)}`));
      if (view.phase !== 'done') {
        const r = await en.en4Ai.arrivalStep(view, uuids, shouldStop);
        p.cost = view.cost + (e.s5?.cost ?? 0);
        if (view.phase === 'models') {
          c.total = view.keys.length * 2;
          c.done = view.pending === undefined ? 0 : Math.max(0, c.total - view.pending);
        } else {
          c.total = uuids.length;
          c.done = view.phase === 'evidence' ? Math.min(view.at, uuids.length) : view.at;
        }
        if (view.wait) waitFor(p, view.needsUser ? 'ai_limit' : 'recorded', view.wait);
        else if (c.total > 0) showStep(p, "Asking the models about the new books' details");
        else clearStep(p);
        this.save(run.id, p);
        if (r !== 'done') return r === 'wait' ? 'wait' : 'more';
      }
    }
    // As the Japanese run: while the library's own pass is part way (the guards read its
    // decisions), the proposals wait; a pass that is Off or done never holds them.
    const lib4 = en.en4.progress();
    if (lib4 && lib4.phase !== 'done' && getStage(this.db, libraryId, 4).mode !== 'off') {
      waitFor(p, 'other_run', "Waiting for stage 4's own analysis of the library to finish");
      return 'wait';
    }
    e.proposed4 = await en.en4Write.proposeArrivals(uuids, arrivalAnalysisId(run.id));
    clearStep(p);
    this.next(run.id, p, 'write4');
    return 'more';
  }

  /**
   * English books part I: stage 5 (genres and tags) of the run's books, after its stage-4 AI
   * check: the library's setup E, prompt, rules and labels, one `tags` change per book under the
   * run's analysis. Its gate is the library's: the run proposes once that gate has decided the
   * term sets' pauses, and the write holds what a paused set adds.
   */
  private async enStage5Step(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    en: EnglishStages,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const e = (p.en ??= {});
    const uuids = this.scopeUuids(p, libraryId);
    if (!uuids.length || !en.en5) {
      this.next(run.id, p, 'write5');
      return 'more';
    }
    if (!en.en5.gateKnown()) {
      waitFor(p, 'gate', "Waiting for stage 5's gate on the labeled books");
      return 'wait';
    }
    const view = (e.s5 ??= emptyEn5ArrivalView(`calibre5en:${arrivalAnalysisId(run.id)}`));
    const r = await en.en5.arrivalStep(view, uuids, arrivalAnalysisId(run.id), shouldStop);
    p.cost = (e.ai4?.cost ?? 0) + view.cost;
    const c = this.count(p, 'stage5');
    if (view.phase === 'models') {
      c.total = view.keys.length * 2;
      c.done = view.pending === undefined ? 0 : Math.max(0, c.total - view.pending);
    } else {
      c.total = uuids.length;
      c.done = view.phase === 'done' ? uuids.length : Math.min(view.at, uuids.length);
    }
    if (view.wait) waitFor(p, view.needsUser ? 'ai_limit' : 'recorded', view.wait);
    else if (c.total > 0) showStep(p, 'Deciding the new books’ genres and tags');
    else clearStep(p);
    this.save(run.id, p);
    if (r === 'done') {
      clearStep(p);
      this.next(run.id, p, 'write5');
      return 'more';
    }
    return r === 'wait' ? 'wait' : 'more';
  }

  // ---------------------------------------------------------------- the id cards

  /**
   * One pipeline P1: the run's books go through the two id cards once every write and move of the
   * run is in Calibre and the reader's index (stage 4 adds ids; the cards read them there): in the
   * run's library the books it added, in each library a move of the run took books to (manga,
   * books in English) the moved books, by that library's own cards. A Preview run adds nothing
   * to Calibre, so there is nothing to look at.
   */
  private async idsStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
  ): Promise<'more' | 'wait'> {
    const scopes = new Map<string, string[]>();
    if (run.mode === 'on') {
      scopes.set(libraryId, this.stageUuids(p, libraryId));
      const batches = [...(p.move?.batches ?? []), ...(p.lang?.batches ?? [])];
      const moved = this.db.prepare(
        `SELECT to_library_id AS lib, to_uuid AS uuid FROM calibre_moves WHERE batch_id = ? AND state = 'moved'`,
      );
      for (const b of batches)
        for (const m of moved.all(b) as { lib: string; uuid: string }[])
          scopes.set(m.lib, [...(scopes.get(m.lib) ?? []), m.uuid]);
    }
    // The run's library first, then the libraries its moves reached, each card in its order.
    const passes = [...scopes.keys()]
      .sort((a, b) => (a === libraryId ? -1 : b === libraryId ? 1 : a < b ? -1 : 1))
      .flatMap((lib) =>
        (this.deps.idPasses?.(lib) ?? []).map((x) => ({ ...x, lib, uuids: scopes.get(lib)! })),
      );
    const c = this.count(p, 'ids');
    c.total = passes.length;
    // Stage 5's batches are never marked as taken in (Batches.checkIngested looks at stages 1-4
    // and the moves), so asking for them waited for good: run 88 sat here from 2026-12-15 and no
    // daily run started after it. The run's own tag writes are in the reader's copy once
    // metadata.db was copied after the last of them (as the move step waits for them).
    const tagsBehind = (lib: string): boolean => {
      if (lib !== libraryId || !p.writes.s5?.batches.length) return false;
      const file = snapshotFile(this.deps.cacheDir, lib);
      const st = fs.existsSync(file) ? fs.statSync(file) : null;
      const last = p.writes.s5.batches
        .map((id) => this.deps.batches.get(id)?.finishedAt ?? 0)
        .reduce((a, b) => Math.max(a, b), 0);
      if (st && st.mtimeMs >= last) return false;
      this.deps.wantIngest(lib);
      return true;
    };
    for (let i = p.idsDone ?? 0; i < passes.length; i++) {
      const lib = passes[i].lib;
      if (
        [2, 4].some((st) => this.deps.batches.awaitingIngest(st, lib)) ||
        tagsBehind(lib) ||
        this.deps.batches.moves.awaitingIngest()
      ) {
        waitFor(p, 'index', "Waiting for the reader's index to take in the run's changes");
        return 'wait';
      }
      const why = await passes[i].forRun(run.id, passes[i].uuids);
      if (why === ID_PASS_MORE) {
        showStep(p, `Checking the new books' ids and links: ${passes[i].name}`);
        return 'more';
      }
      if (why) {
        waitFor(
          p,
          /writ|batch/i.test(why) ? 'batch' : /record|answer/i.test(why) ? 'fetch' : 'recorded',
          why,
        );
        return 'wait';
      }
      p.idsDone = i + 1;
      c.done = i + 1;
      this.save(run.id, p);
    }
    this.next(run.id, p, 'report');
    return 'more';
  }

  // ---------------------------------------------------------------- writes

  private async writeStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    stage: 2 | 4 | 5,
    nextPhase: RunPhase,
  ): Promise<'more' | 'wait'> {
    if (run.mode !== 'on') {
      this.next(run.id, p, nextPhase);
      return 'more';
    }
    const planner =
      stage === 2
        ? this.deps.stage2Batches
        : stage === 4
          ? this.deps.stage4Batches
          : this.deps.stage5Batches;
    const w = (p.writes[`s${stage}`] ??= { batches: [], applied: 0, failed: 0 });
    this.writeCount(p, p.phase, [stage], libraryId, run.id);
    // The safety checks hold a run only while it has something to write: its own changes, or those
    // an earlier run held (a change a paused field still holds is neither). With nothing to write
    // and a check failing it goes on, planning nothing (a plan could lift a hold and hand out a
    // batch).
    const ready = this.checksOk(p);
    if (!ready) {
      let any = stage === 5 && heldRuns5(this.db, libraryId, run.id).length > 0;
      for (const a of [arrivalAnalysisId(run.id), ...this.heldAnalyses(stage, libraryId, run.id)])
        any ||= await planner.hasWritable(libraryId, a);
      if (any && this.checksWait(p)) return 'wait';
    }
    if (this.deps.batches.open()) {
      waitFor(p, 'batch', 'A batch is being applied');
      return 'wait';
    }
    const r = ready
      ? await planner.plan(libraryId, { analysisId: arrivalAnalysisId(run.id) })
      : { batch: null, reason: null };
    if (r.batch) {
      w.batches.push(r.batch.id);
      waitFor(p, 'batch', `Writing stage ${stage}'s changes to Calibre`);
      return 'wait';
    }
    if (stage === 5 && ready) {
      this.reproposeHeld5(libraryId, run.id);
      this.finishLate5(libraryId, run.id);
    }
    // A tag a review turned down since is in none of the held changes written next.
    if (stage === 5 && ready) dropRefused(this.db, libraryId);
    // Changes an earlier run held (a field its gate paused, resumed since): written now, through
    // the same planner and its checks (a book changed in Calibre since is skipped).
    for (const older of ready ? this.heldAnalyses(stage, libraryId, run.id) : []) {
      const o = await planner.plan(libraryId, { analysisId: older });
      if (o.batch) {
        w.batches.push(o.batch.id);
        waitFor(p, 'batch', `Writing stage ${stage}'s changes an earlier run held`);
        return 'wait';
      }
    }
    let heldWhy: string | null = null;
    if (r.reason && r.reason !== 'A batch is being applied') {
      // Nothing left to write is no reason; a pause (a field, the library changed) waits.
      if (!/nothing|paused/i.test(r.reason)) {
        waitFor(p, 'recorded', r.reason);
        return 'wait';
      }
      if (/paused/i.test(r.reason)) heldWhy = r.reason;
    }
    const counts = this.db
      .prepare(
        `SELECT state, COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage = ? AND library_id = ? AND analysis_id = ? GROUP BY state`,
      )
      .all(stage, libraryId, arrivalAnalysisId(run.id)) as { state: string; n: number }[];
    // With the changes earlier runs held and this run wrote (2026-12-27: run 119 wrote one and
    // its report said "nothing to write").
    w.applied =
      (counts.find((x) => x.state === 'applied')?.n ?? 0) +
      this.earlierWritten(run.id, w.batches).length;
    w.failed = counts.find((x) => x.state === 'skipped')?.n ?? 0;
    // What stays proposed is held (a field its gate paused): said in the run and its report.
    w.held = counts.find((x) => x.state === 'proposed')?.n ?? 0;
    w.heldWhy = w.held ? heldWhy : null;
    if (w.held)
      this.deps.log?.(
        `New arrivals: run ${run.id}: ${w.held} stage-${stage} changes held${heldWhy ? ` (${heldWhy})` : ''}`,
      );
    // Books already in Calibre whose series choice this run changed: proposed under stage 4's own
    // analysis once the run's own changes are written, so stage 4's own On writes the sure ones
    // (they had waited for the next rules deploy; the user, 2026-11-25).
    const so = stage === 4 ? p.ai?.series : null;
    if (so?.existing?.length && (so.existingDone ?? 0) < so.existing.length) {
      const lib4 = this.a4(libraryId)?.progress();
      const ai4 = this.ai4Of(libraryId);
      if (lib4 && ai4) {
        const all = await ai4.proposeExisting(lib4, so, () => false);
        this.save(run.id, p);
        if (!all) {
          const cw = this.count(p, p.phase);
          cw.done = so.existingDone ?? 0;
          cw.total = so.existing.length;
          showStep(
            p,
            `Proposing the series changes of books already in the library (${so.existingDone} of ${so.existing.length})`,
          );
          return 'more';
        }
        this.deps.log?.(
          `New arrivals: run ${run.id}: ${so.existing.length} books already in the library proposed again for their series (stage 4's own On writes the sure ones)`,
        );
      }
    }
    this.deps.wantIngest(libraryId);
    this.next(run.id, p, nextPhase);
    return 'more';
  }

  private emptyScope(p: RunProgress): boolean {
    return p.scope.import.length + p.scope.hand.length === 0;
  }

  /** Earlier On runs' manga whose genres the catalogs had not answered in time (lateRuns5). */
  private finishLate5(libraryId: string, runId: number): void {
    const s5 = this.s5Of(libraryId);
    if (!s5) return;
    for (const r of lateRuns5(this.db, libraryId, runId)) {
      const before = r.s5.late?.length ?? 0;
      const n = s5.finishLate(r.view, r.s5);
      const left = r.s5.late?.length ?? 0;
      if (left === before) continue;
      r.save();
      this.deps.log?.(
        `New arrivals: run ${r.runId}: the genres of ${before - left} manga answered since (${n} to write, ${left} still open)`,
      );
    }
  }

  /**
   * Earlier On runs whose stage 5 held changes are proposed again once (S5_REDO_VERSION) from
   * their stored decisions and the library as it is now: only books with no change of the run
   * written, queued or undone (one the run's own write skipped is decided again as well).
   */
  reproposeHeld5(libraryId: string, runId: number): number {
    const s5 = this.s5Of(libraryId);
    if (!s5) return 0;
    let n = 0;
    for (const r of heldRuns5(this.db, libraryId, runId)) {
      const k = r.uuids.length ? s5.repropose(r.view, r.uuids) : 0;
      n += k;
      r.done();
      this.deps.log?.(
        `New arrivals: run ${r.runId}: its held stage-5 changes proposed again (${k} books)`,
      );
    }
    return n;
  }

  /**
   * Earlier On runs with stage changes still proposed (held by a paused field), oldest first. A
   * Preview run's proposals are only shown, and a failed run's are never written later.
   */
  private heldAnalyses(stage: number, libraryId: string, runId: number): string[] {
    const ids = (
      this.db
        .prepare(
          `SELECT DISTINCT analysis_id FROM proposed_changes INDEXED BY proposed_changes_counts
           WHERE stage = ? AND library_id = ? AND state = 'proposed' AND class = 'auto'
             AND analysis_id LIKE 'arrivals:%' AND analysis_id <> ?`,
        )
        .all(stage, libraryId, arrivalAnalysisId(runId)) as { analysis_id: string }[]
    )
      .map((r) => Number(r.analysis_id.slice('arrivals:'.length)))
      .filter((n) => Number.isInteger(n))
      .sort((a, b) => a - b);
    // A failed run (a gate that failed, an error) is never written from later either.
    const row = this.db.prepare('SELECT mode, state FROM calibre_arrival_runs WHERE id = ?');
    return ids
      .filter((id) => {
        const r = row.get(id) as { mode: string; state: string } | undefined;
        return r?.mode === 'on' && r.state !== 'failed';
      })
      .map((id) => arrivalAnalysisId(id));
  }

  /** The changes earlier runs held that this run's batches wrote (the run's own are not among them). */
  private earlierWritten(runId: number, batches: string[]): WrittenChange[] {
    if (batches.length === 0) return [];
    return this.db
      .prepare(
        `SELECT id, calibre_id, calibre_uuid, field, new_json, updated_at FROM proposed_changes
         WHERE id IN (SELECT change_id FROM batch_items
                      WHERE batch_id IN (${batches.map(() => '?').join(', ')}))
           AND state = 'applied' AND analysis_id LIKE 'arrivals:%' AND analysis_id <> ?`,
      )
      .all(...batches, arrivalAnalysisId(runId)) as WrittenChange[];
  }

  /**
   * The books whose stage-2 changes an earlier On run still holds (proposed, undecided, in no
   * batch), by run: what a later run would write as they were proposed.
   */
  private heldOpen2(libraryId: string, runId: number): { analysisId: string; uuids: string[] }[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT analysis_id, calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage = 2 AND library_id = ? AND state = 'proposed' AND decided_by IS NULL
           AND analysis_id LIKE 'arrivals:%' AND analysis_id <> ?
           AND id NOT IN (SELECT change_id FROM batch_items)`,
      )
      .all(libraryId, arrivalAnalysisId(runId)) as { analysis_id: string; calibre_uuid: string }[];
    const run = this.db.prepare('SELECT mode, state FROM calibre_arrival_runs WHERE id = ?');
    const by = new Map<string, string[]>();
    for (const r of rows) {
      const id = Number(r.analysis_id.slice('arrivals:'.length));
      const st = Number.isInteger(id)
        ? (run.get(id) as { mode: string; state: string } | undefined)
        : undefined;
      // A Preview run's proposals are only shown, and a failed run's are never written later.
      if (st?.mode !== 'on' || st.state === 'failed') continue;
      let u = by.get(r.analysis_id);
      if (!u) by.set(r.analysis_id, (u = []));
      u.push(r.calibre_uuid);
    }
    return [...by.entries()]
      .sort((a, b) => Number(a[0].slice(9)) - Number(b[0].slice(9)))
      .map(([analysisId, uuids]) => ({ analysisId, uuids }));
  }

  /** Every field the run wrote compared with Calibre's metadata.db as the reader copied it. */
  private async checkStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
  ): Promise<'more' | 'wait'> {
    if (run.mode !== 'on') {
      this.next(run.id, p, 'move');
      return 'more';
    }
    const id = arrivalAnalysisId(run.id);
    const own = this.db
      .prepare(
        `SELECT id, calibre_id, calibre_uuid, field, new_json, updated_at FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage IN (2, 4, 5) AND library_id = ? AND analysis_id = ? AND state = 'applied'`,
      )
      .all(libraryId, id) as WrittenChange[];
    const applied = [
      ...own,
      ...this.earlierWritten(
        run.id,
        ['s2', 's4', 's5'].flatMap((k) => p.writes[k]?.batches ?? []),
      ),
    ];
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    const st = fs.existsSync(file) ? fs.statSync(file) : null;
    const lastWrite = applied.reduce((m, r) => Math.max(m, r.updated_at), 0);
    if (applied.length && (!st || st.mtimeMs < lastWrite)) {
      this.deps.wantIngest(libraryId);
      waitFor(
        p,
        'index',
        "Waiting for the reader's index to copy Calibre's metadata.db after the writes",
      );
      return 'wait';
    }
    const r = await readBack(this.db, libraryId, file, applied);
    // The copy was being made while the last write went in: it shows a book as it was before.
    if (r.stale && Date.now() - lastWrite < READ_BACK_WAIT_MS) {
      this.deps.wantIngest(libraryId);
      waitFor(
        p,
        'index',
        "Waiting for the reader's index to copy Calibre's metadata.db after the writes",
      );
      return 'wait';
    }
    if (r.differ.length)
      this.deps.log?.(
        `New arrivals: run ${run.id}: ${r.differ.length} of ${r.fields} written values differ in Calibre: ${r.differ
          .slice(0, 20)
          .map((d) => `${d.field} of #${d.calibreId}`)
          .join(', ')}`,
      );
    p.check = { fields: r.fields, same: r.same, differ: r.differ.slice(0, 200) };
    this.next(run.id, p, 'move');
    return 'more';
  }

  /**
   * Manga part A: the run's books that stage 5 tagged マンガ or 画像のみ move to the manga library
   * in this run, through the move's own rules and batches (move/pass.ts, move-batches.ts) under
   * `move:arrivals:<run>`. The move card's mode decides: Off passes, Preview lists what would
   * move (proposes nothing: a Preview's proposals are never written), On moves. A book the rules
   * hold waits on the card's held list, like the library's.
   */
  private async moveStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    // The move is one of the Japanese rule set's passes: a library without them (English) has
    // no manga to move, and its run never takes part in it.
    const mv = (this.deps.hasPasses?.(libraryId) ?? true) ? (this.deps.move?.() ?? null) : null;
    const mode = mv ? getMoveState(this.db).mode : 'off';
    const uuids = new Set(this.scopeUuids(p, libraryId));
    const target = mv?.pass.targetLibrary() ?? null;
    // Manga part B: only a run of the move's source library moves its manga (never the manga
    // library's own run into itself).
    if (!mv || mode === 'off' || !target || uuids.size === 0 || libraryId === target) {
      p.move =
        mv && uuids.size > 0
          ? {
              tagged: 0,
              auto: 0,
              held: {},
              batches: [],
              moved: 0,
              note: !target
                ? 'The manga library is not in the reader'
                : libraryId === target
                  ? null
                  : mode === 'off'
                    ? 'The move is Off'
                    : null,
            }
          : (p.move ?? null);
      this.next(run.id, p, 'langmove');
      return 'more';
    }
    if (run.mode === 'on' && p.writes.s5?.batches.length) {
      // The tags stage 5 wrote must be in the reader's copy before the move reads them.
      const file = snapshotFile(this.deps.cacheDir, libraryId);
      const st = fs.existsSync(file) ? fs.statSync(file) : null;
      const lastBatch = p.writes.s5.batches
        .map((id) => this.deps.batches.get(id)?.finishedAt ?? 0)
        .reduce((a, b) => Math.max(a, b), 0);
      if (!st || st.mtimeMs < lastBatch) {
        this.deps.wantIngest(libraryId);
        waitFor(
          p,
          'index',
          "Waiting for the reader's index to copy Calibre's metadata.db after the tags",
        );
        return 'wait';
      }
    }
    const analysisId = moveArrivalsAnalysisId(run.id);
    if (!p.move || p.move.batches === undefined) {
      const { decisions } = mv.pass.decide(libraryId);
      const mine = decisions.filter((d) => uuids.has(d.candidate.uuid));
      // The reader counts new books in the background after its index (about 7,000-8,000 an
      // hour on the NAS): a book it hasn't counted yet would be held as "no count", so an On run
      // waits for the counts first, at most settings.move.arrivalsCountWaitMinutes.
      const uncounted = mine.filter(waitsForCount).length;
      if (run.mode === 'on' && mode === 'on' && uncounted > 0) {
        const since = (p.moveCountWaitSince ??= Date.now());
        const limit = getSettings(this.db).move.arrivalsCountWaitMinutes * 60_000;
        if (Date.now() - since < limit) {
          waitFor(
            p,
            'index',
            `Waiting for the reader to count ${uncounted.toLocaleString('en-US')} of the ${mine.length.toLocaleString('en-US')} manga and image-only books before moving them`,
          );
          return 'wait';
        }
        this.deps.log?.(
          `New arrivals: run ${run.id}: ${uncounted} tagged books still uncounted after the wait; they are held for review`,
        );
      }
      clearStep(p);
      const held: Record<string, number> = {};
      for (const d of mine) if (d.hold) held[d.hold] = (held[d.hold] ?? 0) + 1;
      p.move = {
        tagged: mine.length,
        auto: mine.filter((d) => !d.hold).length,
        held,
        batches: [],
        moved: 0,
        note: null,
      };
      if (run.mode === 'on' && mode === 'on' && mine.length > 0)
        mv.pass.propose(libraryId, target, analysisId, mine);
    }
    if (run.mode !== 'on' || mode !== 'on' || p.move.auto === 0) {
      if (run.mode === 'on' && mode !== 'on' && p.move.tagged > 0)
        p.move.note = 'The move is in Preview: these books stay until it is On';
      this.next(run.id, p, 'langmove');
      return 'more';
    }
    const left = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_move
           WHERE stage = ${MOVE_STAGE} AND library_id = ? AND analysis_id = ? AND state IN ('proposed', 'queued')
             AND class = 'auto'`,
        )
        .get(libraryId, analysisId) as { n: number }
    ).n;
    const cm = this.count(p, 'move');
    cm.total = p.move.auto;
    // Each moved book's proposal is applied as it moves (move-batches.ts), so this counts
    // inside an open batch too; it runs before the wait on that batch so the bar moves.
    cm.done = Math.max(0, p.move.auto - left);
    const wait = mv.writeWait(libraryId, target);
    if (wait) {
      waitFor(p, 'recorded', wait);
      return 'wait';
    }
    if (left === 0) {
      p.move.moved = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_move
             WHERE stage = ${MOVE_STAGE} AND library_id = ? AND analysis_id = ? AND state = 'applied'`,
          )
          .get(libraryId, analysisId) as { n: number }
      ).n;
      if (this.deps.batches.moves.awaitingIngest()) {
        waitFor(p, 'index', "Waiting for the reader's index to take in the move");
        return 'wait';
      }
      this.next(run.id, p, 'langmove');
      return 'more';
    }
    const { batch, reason } = await this.deps.batches.moves.plan(
      libraryId,
      target,
      analysisId,
      shouldStop,
    );
    if (batch) {
      p.move.batches.push(batch.id);
      waitFor(p, 'batch', 'Moving manga to the manga library');
    } else if (reason) waitFor(p, 'recorded', reason);
    else clearStep(p);
    return 'wait';
  }

  /**
   * Move books by language, before stage 2 (the user's answer to Q6): the run's books are read
   * and decided by the language rule (move/language.ts, the library's own read and thresholds).
   * With the move On, the books it moves are left out of this library's stages 2-5 and moved in
   * phase langmove; in Preview they are only counted. A library the move doesn't take books from
   * (English, the target, a library without the Japanese passes) passes the step.
   */
  private async languageStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const lm = (this.deps.hasPasses?.(libraryId) ?? true) ? (this.deps.langMove?.() ?? null) : null;
    const mode = lm ? getLangMoveState(this.db).mode : 'off';
    const target = lm?.pass.target() ?? null;
    const ids = [...p.scope.import, ...p.scope.hand];
    if (
      !lm ||
      mode === 'off' ||
      !target ||
      target === libraryId ||
      !lm.pass.sources().includes(libraryId) ||
      ids.length === 0
    ) {
      p.lang = null;
      this.next(run.id, p, 'stage2');
      return 'more';
    }
    const c = this.count(p, 'language');
    c.total ||= ids.length;
    showStep(p, "Reading the new books' language");
    const r = await this.withDisk(
      p,
      () => lm.pass.arrivalBooks(libraryId, ids, shouldStop),
      shouldStop,
    );
    if (!r) return 'wait';
    c.total = r.total;
    c.done = r.total - r.left;
    if (r.left > 0) return 'more';
    clearStep(p);
    const plan = lm.pass.arrivalPlan(libraryId, r.decided);
    p.lang = {
      ...plan,
      skip: mode === 'on',
      proposed: false,
      batches: [],
      moved: 0,
      note:
        mode !== 'on' && plan.auto.length
          ? 'Moving books by language is in Preview: these books stay and go through the stages here'
          : null,
    };
    if (plan.auto.length || plan.review)
      this.deps.log?.(
        `New arrivals: run ${run.id}: ${plan.auto.length} books in English to move, ${plan.review} for review on the language card`,
      );
    this.next(run.id, p, 'stage2');
    return 'more';
  }

  /**
   * Move books by language, after the manga move: the books the language step found are moved to
   * the English library through the move's batches (`lang-move:arrivals:<run>`), only in an On
   * run with the move On; the review items go to the language card.
   */
  private async langMoveStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const lm = this.deps.langMove?.() ?? null;
    const mode = lm ? getLangMoveState(this.db).mode : 'off';
    const target = lm?.pass.target() ?? null;
    const lang = p.lang;
    if (!lm || !lang || !target || run.mode !== 'on' || mode !== 'on') {
      if (lang && run.mode === 'on' && mode !== 'on' && lang.auto.length && !lang.note)
        lang.note = 'Moving books by language is not On: these books stay';
      this.next(run.id, p, 'ids');
      return 'more';
    }
    const analysisId = langMoveArrivalsAnalysisId(run.id);
    if (!lang.proposed) {
      const ids = [...p.scope.import, ...p.scope.hand];
      // The facts are kept from the language step: nothing is read again unless a file changed.
      const r = await this.withDisk(
        p,
        () => lm.pass.arrivalBooks(libraryId, ids, shouldStop),
        shouldStop,
      );
      if (!r) return 'wait';
      if (r.left > 0) return 'more';
      lm.pass.propose(
        libraryId,
        target,
        analysisId,
        r.decided.filter((x) => x.d.outcome === 'move' || x.d.outcome === 'review'),
        null,
      );
      lang.proposed = true;
    }
    const auto = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_move
           WHERE stage = ${MOVE_STAGE} AND library_id = ? AND analysis_id = ? AND class = 'auto'`,
        )
        .get(libraryId, analysisId) as { n: number }
    ).n;
    const left = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_move
           WHERE stage = ${MOVE_STAGE} AND library_id = ? AND analysis_id = ? AND state IN ('proposed', 'queued')
             AND class = 'auto'`,
        )
        .get(libraryId, analysisId) as { n: number }
    ).n;
    const cm = this.count(p, 'langmove');
    cm.total = auto;
    cm.done = Math.max(0, auto - left);
    if (left === 0) {
      lang.moved = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_move
             WHERE stage = ${MOVE_STAGE} AND library_id = ? AND analysis_id = ? AND state = 'applied'`,
          )
          .get(libraryId, analysisId) as { n: number }
      ).n;
      if (this.deps.batches.moves.awaitingIngest()) {
        waitFor(p, 'index', "Waiting for the reader's index to take in the move");
        return 'wait';
      }
      this.next(run.id, p, 'ids');
      return 'more';
    }
    const wait = lm.writeWait(libraryId, target);
    if (wait) {
      waitFor(p, 'recorded', wait);
      return 'wait';
    }
    const { batch, reason } = await this.deps.batches.moves.plan(
      libraryId,
      target,
      analysisId,
      shouldStop,
      'language',
    );
    if (batch) {
      lang.batches.push(batch.id);
      waitFor(p, 'batch', 'Moving books in English to the English library');
    } else if (reason) waitFor(p, 'recorded', reason);
    else clearStep(p);
    return 'wait';
  }

  // ---------------------------------------------------------------- reviews and the report

  private addReview(
    runId: number,
    key: string,
    kind:
      | 'better_copy'
      | 'archive'
      | 'add_failed'
      | 'too_long'
      | 'cross_copy'
      | 'convert'
      | 'identify',
    fileId: number | null,
    calibreId: number | null,
    uuid: string | null,
    detail: Record<string, unknown>,
    /** Manga part B: the library of the Calibre book named (another than the file's own). */
    libraryId: string | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO calibre_arrival_reviews (review_key, kind, file_id, calibre_id, calibre_uuid, detail_json, run_id, created_at, calibre_library_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(review_key) DO NOTHING`,
      )
      .run(
        key,
        kind,
        fileId,
        calibreId,
        uuid,
        JSON.stringify(detail),
        runId,
        Date.now(),
        libraryId,
      );
  }

  private addReviews(runId: number, reviews: PassReview[]): void {
    for (const r of reviews)
      this.addReview(
        runId,
        `better:${r.newUuid}:${r.libraryUuid}`,
        'better_copy',
        null,
        r.libraryId,
        r.libraryUuid,
        {
          ...r.detail,
          newId: r.newId,
          stage: r.stage,
        },
      );
  }

  /** A review choice (applied by the next run; better copies: keep the library's / add / both). */
  /**
   * One answer for every open "which copy?" question of a group, a page a call so the server is
   * never held: what was answered and how many are left (the page asks again until none).
   */
  answerGroup(libraryId: string, group: string, decision: string): { done: number; left: number } {
    if (!['keep_library', 'add_new', 'keep_both'].includes(decision) || group === 'other')
      throw new Error(`Not a choice for these questions: ${decision}`);
    const ids = (
      this.db
        .prepare(
          `SELECT id, kind, detail_json FROM calibre_arrival_reviews
           WHERE decision IS NULL AND kind = 'better_copy'
             AND run_id IN (SELECT id FROM calibre_arrival_runs WHERE library_id IS ?)
           ORDER BY id`,
        )
        .all(libraryId) as { id: number; kind: string; detail_json: string | null }[]
    )
      .filter((r) => questionGroup(r.kind, r.detail_json).id === group)
      .map((r) => r.id);
    const now = ids.slice(0, ANSWER_PAGE);
    let done = 0;
    this.db.transaction(() => {
      for (const id of now) {
        try {
          this.decide(id, decision);
          done++;
        } catch {
          // Added to Calibre since it was asked: marked as seen so it doesn't come back.
          this.db
            .prepare(
              `UPDATE calibre_arrival_reviews SET decision = 'seen', decided_at = ?, applied_at = ?
               WHERE id = ?`,
            )
            .run(Date.now(), Date.now(), id);
        }
      }
    })();
    return { done, left: ids.length - now.length };
  }

  decide(reviewId: number, decision: string): void {
    const r = this.db
      .prepare(
        'SELECT id, kind, file_id, calibre_id, calibre_uuid, detail_json FROM calibre_arrival_reviews WHERE id = ?',
      )
      .get(reviewId) as Parameters<typeof chooseForFile>[1] | undefined;
    if (!r) throw new Error('No such review item');
    const allowed: Record<string, string[]> = {
      better_copy: ['keep_library', 'add_new', 'keep_both', 'clear'],
      // Manga part B: a copy of another library's book: recorded only (nothing is removed from
      // one library because of another; you act in Calibre).
      cross_copy: ['keep_library', 'keep_both', 'seen', 'clear'],
      archive: ['seen', 'clear'],
      add_failed: ['retry', 'seen', 'clear'],
      too_long: ['seen', 'clear'],
      // Manga part C: a folder held before its conversion (convert it / leave it), a converted
      // book not identified or a saved web page (add it as named / leave it).
      convert: ['convert', 'leave', 'clear'],
      identify: ['add', 'leave', 'clear'],
    };
    if (!allowed[r.kind]?.includes(decision))
      throw new Error(`Not a choice for this item: ${decision}`);
    this.db
      .prepare(
        'UPDATE calibre_arrival_reviews SET decision = ?, decided_at = ?, applied_at = NULL WHERE id = ?',
      )
      .run(decision === 'clear' ? null : decision, Date.now(), reviewId);
    // A choice about a file not yet in Calibre takes effect now; the next run adds it or not.
    if (
      (r.kind === 'better_copy' || r.kind === 'cross_copy') &&
      decision !== 'seen' &&
      chooseForFile(this.db, r, decision as BookChoice | 'clear') &&
      decision !== 'clear'
    )
      this.db
        .prepare('UPDATE calibre_arrival_reviews SET applied_at = ? WHERE id = ?')
        .run(Date.now(), reviewId);
    if (r.kind === 'convert' || r.kind === 'identify')
      this.conversionDecided(reviewId, r.kind, decision);
    if (r.kind === 'add_failed' && decision === 'retry') {
      // Looked at again by the next run (the add is planned again only on this choice).
      this.db
        .prepare(
          `UPDATE calibre_arrival_files SET outcome = 'new' WHERE id = (SELECT file_id FROM calibre_arrival_reviews WHERE id = ?)`,
        )
        .run(reviewId);
      this.db
        .prepare(
          `DELETE FROM calibre_arrival_batch_items WHERE state = 'failed' AND file_id = (SELECT file_id FROM calibre_arrival_reviews WHERE id = ?)`,
        )
        .run(reviewId);
    }
  }

  private finish(
    runId: number,
    p: RunProgress,
    state: 'done' | 'failed' | 'stopped',
    error: string | null,
  ): void {
    const t = Date.now();
    p.times[p.phase] = (p.times[p.phase] ?? 0) + (t - p.phaseStartedAt);
    const run = this.db
      .prepare('SELECT mode, started_at FROM calibre_arrival_runs WHERE id = ?')
      .get(runId) as { mode: 'analyse' | 'on'; started_at: number };
    // Your choices made before an On run that finished have been acted on by it (an item added,
    // or left out): no longer "not applied yet" (a later change of mind is a new choice).
    if (state === 'done' && run.mode === 'on')
      this.db
        .prepare(
          `UPDATE calibre_arrival_reviews SET applied_at = ?
           WHERE decision IS NOT NULL AND applied_at IS NULL AND decided_at < ?
             AND kind NOT IN ('better_copy', 'cross_copy')
             AND run_id IN (SELECT id FROM calibre_arrival_runs WHERE library_id IS ?)`,
        )
        .run(t, run.started_at, p.libraryId ?? null);
    // Sketches of source files that will not be added (copies, not imported) leave the cache;
    // those that may still be added stay until they are.
    try {
      const decided = (
        this.db
          .prepare(
            `SELECT id FROM calibre_arrival_files INDEXED BY calibre_arrival_files_run
             WHERE run_id = ? AND outcome NOT IN ('new', 'better')`,
          )
          .all(runId) as { id: number }[]
      ).map((r) => -r.id);
      if (decided.length && p.libraryId && this.deps.calibreDir)
        dropNewSketches(
          { cleanup: this.db, cacheDir: this.deps.cacheDir, libraryId: p.libraryId } as CompareDeps,
          decided,
        );
      // Manga part B: the copies under the other libraries (the check across them) go too.
      for (const lib of p.otherLibraries ?? [])
        dropCrossSketches({
          cleanup: this.db,
          cacheDir: this.deps.cacheDir,
          libraryId: lib,
        } as CompareDeps);
    } catch (err) {
      this.log(`New arrivals: the cache's sketches were not tidied: ${(err as Error).message}`);
    }
    const report = this.report(runId, p, run.mode);
    p.phase = 'done';
    this.db
      .prepare(
        `UPDATE calibre_arrival_runs SET state = ?, phase = 'done', finished_at = ?, progress_json = ?, report_json = ?, error = ?
         WHERE id = ?`,
      )
      .run(state, t, JSON.stringify(p), JSON.stringify(report), error, runId);
    // The run's own library (its row: a run made before manga part B is the primary library's).
    const owner = this.db
      .prepare('SELECT library_id FROM calibre_arrivals_state WHERE current_run = ?')
      .get(runId) as { library_id: string } | undefined;
    if (owner) this.setState({ current_run: null }, owner.library_id);
    this.log(
      `New arrivals: run ${runId} ${state}: ${report.added} added, ${report.outcomes.identical ?? 0} identical, ${report.outcomes.duplicate ?? 0} same text, ${report.outcomes.not_imported ?? 0} not imported, ${report.newReview} new to review`,
    );
  }

  private libraryOfRuns(of?: string | null): Map<number, SnapshotBook> | null {
    const libraryId = of ?? this.deps.targetLibrary();
    return libraryId ? this.snapshotBooks(libraryId) : null;
  }

  report(runId: number, p: RunProgress, mode: 'analyse' | 'on'): RunReport {
    const outcomes: Record<string, number> = {};
    const formats: Record<string, number> = {};
    // The files this run looked at or decided (a folder's first look can span runs: files read
    // by one run are decided by a later one; WP20g, 2026-11-24: run 6's report was empty).
    const started = (
      this.db.prepare('SELECT started_at FROM calibre_arrival_runs WHERE id = ?').get(runId) as {
        started_at: number;
      }
    ).started_at;
    // Manga part D1: only this run's library's folders (a file another library's run decided
    // meanwhile counted here too).
    const lib = (
      this.db.prepare('SELECT library_id FROM calibre_arrival_runs WHERE id = ?').get(runId) as
        | { library_id: string | null }
        | undefined
    )?.library_id;
    const ofLib = lib
      ? ' AND pair_key IN (SELECT pair_key FROM calibre_arrival_pairs WHERE library_id = ?)'
      : '';
    const libArgs = lib ? [lib] : [];
    for (const r of this.db
      .prepare(
        `SELECT outcome, COUNT(*) AS n FROM calibre_arrival_files
         WHERE (run_id = ? OR decided_at >= ?) AND gone_at IS NULL${ofLib} GROUP BY outcome`,
      )
      .all(runId, started, ...libArgs) as { outcome: string; n: number }[])
      outcomes[r.outcome] = r.n;
    for (const r of this.db
      .prepare(
        `SELECT COALESCE(format, kind) AS f, COUNT(*) AS n FROM calibre_arrival_files
         WHERE (run_id = ? OR decided_at >= ?) AND gone_at IS NULL${ofLib} GROUP BY f`,
      )
      .all(runId, started, ...libArgs) as { f: string; n: number }[])
      formats[r.f] = r.n;
    const newReview = (
      this.db
        .prepare('SELECT COUNT(*) AS n FROM calibre_arrival_reviews WHERE run_id = ?')
        .get(runId) as { n: number }
    ).n;
    const written: Record<string, number> = {};
    const held: Record<string, number> = {};
    for (const [k, w] of Object.entries(p.writes)) {
      written[k] = w.applied;
      if (w.held) held[k] = w.held;
    }
    const toAdd = (outcomes.new ?? 0) + (outcomes.better ?? 0);
    const est =
      mode === 'analyse'
        ? {
            books: toAdd,
            // Measured per book: E $0.00067 (plan section 6), J's stronger pair on 44 % of the
            // labeled books at $0.0105 each, stage 5 with Sonnet AND Sol $0.0051 (WP20g stop 1:
            // Sonnet by batch, Sol one call each).
            aiUsd: Math.round(toAdd * (0.00067 + 0.44 * 0.0105 + 0.0051) * 100) / 100,
            // About 1.5 s per add, 1 s per book of the stages' writes, Amazon's ~3,600 answers a
            // day at about 0.9 per book (lessons 4): the lookups decide.
            seconds: Math.round(toAdd * 1.5 + toAdd * 1 + (toAdd * 0.9 * 86400) / 3600),
          }
        : null;
    return {
      mode,
      outcomes,
      formats,
      added: p.scope.import.length,
      hand: p.scope.hand.length,
      written,
      held,
      reviews: (
        this.db
          .prepare('SELECT COUNT(*) AS n FROM calibre_arrival_reviews WHERE decision IS NULL')
          .get() as { n: number }
      ).n,
      newReview,
      bestGuesses: p.ai?.series?.guesses ?? 0,
      existingSeriesChanges: p.ai?.series?.existingChanged ?? 0,
      aiCost: p.cost,
      check: p.check,
      ...(lib ? this.keptChanged(runId, lib) : {}),
      ...(p.checkWaits ? { checkWaits: p.checkWaits } : {}),
      ...(p.en && lib ? { proposed: this.proposedCounts(runId, lib) } : {}),
      ...(p.lang
        ? {
            language: {
              checked: p.lang.checked,
              toMove: p.lang.auto.length,
              moved: p.lang.moved,
              review: p.lang.review,
              note: p.lang.note,
            },
          }
        : {}),
      estimate: est,
    };
  }

  /** The run's removals set aside while the copy is still in Calibre (see RunReport). */
  private keptChanged(runId: number, libraryId: string): Pick<RunReport, 'keptChanged'> {
    const rows = this.db
      .prepare(
        `SELECT calibre_id, review_reason, json_extract(evidence_json, '$.removed.title') AS title
         FROM proposed_changes
         WHERE stage IN (1, 3) AND library_id = ? AND state = 'skipped' AND field = 'book'
           AND analysis_id = ? AND review_reason IS NOT ?
         ORDER BY id`,
      )
      .all(libraryId, arrivalAnalysisId(runId), COPY_GONE) as {
      calibre_id: number;
      review_reason: string | null;
      title: string | null;
    }[];
    if (rows.length === 0) return {};
    return {
      keptChanged: {
        total: rows.length,
        books: rows.slice(0, KEPT_CHANGED_NAMED).map((r) => ({
          calibreId: r.calibre_id,
          title: r.title ?? `Calibre #${r.calibre_id}`,
          why: r.review_reason ?? '',
        })),
      },
    };
  }

  /** English books part I: the run's open proposals per stage (`s2`, `s4`, `s5`). */
  private proposedCounts(
    runId: number,
    libraryId: string,
  ): Record<string, { auto: number; review: number }> {
    const out: Record<string, { auto: number; review: number }> = {};
    for (const r of this.db
      .prepare(
        `SELECT stage, class, COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage IN (2, 4, 5) AND library_id = ? AND state = 'proposed' AND analysis_id = ?
         GROUP BY stage, class`,
      )
      .all(libraryId, arrivalAnalysisId(runId)) as { stage: number; class: string; n: number }[]) {
      const k = (out[`s${r.stage}`] ??= { auto: 0, review: 0 });
      if (r.class === 'auto') k.auto += r.n;
      else k.review += r.n;
    }
    return out;
  }

  // ---------------------------------------------------------------- the linking sidecar

  /** The linking sidecar's version and when it was last seen (link_sidecar_status). */
  private linkSidecar(): { version: string | null; seenAt: number | null } {
    try {
      const r = this.db
        .prepare(
          'SELECT version, last_seen_at FROM link_sidecar_status ORDER BY last_seen_at DESC LIMIT 1',
        )
        .get() as { version: string | null; last_seen_at: number | null } | undefined;
      return { version: r?.version ?? null, seenAt: r?.last_seen_at ?? null };
    } catch {
      return { version: null, seenAt: null };
    }
  }

  /** Whether the linking sidecar (1.4.0 or newer: book archives) was seen in the last 90 s. */
  linkReady(now = Date.now()): boolean {
    const s = this.linkSidecar();
    if (!s.seenAt || now - s.seenAt > 90_000 || !s.version) return false;
    const [a, b] = s.version.split('.').map(Number);
    return a > 1 || (a === 1 && b >= 4);
  }

  /**
   * The linking sidecar's heartbeat when the audiobook cleanup isn't set up (its stage 6 records
   * it otherwise): the same row, so the import's archives know the sidecar is there.
   */
  linkHeartbeat(body: {
    sidecarId: string;
    runId: string | null;
    version: string | null;
    problem: string | null;
    info: Record<string, unknown> | null;
  }): { active: boolean; pollSeconds: number } {
    this.db
      .prepare(
        `INSERT INTO link_sidecar_status (id, sidecar_id, run_id, version, last_seen_at, problem, info_json)
         VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET sidecar_id = excluded.sidecar_id, run_id = excluded.run_id,
           version = excluded.version, last_seen_at = excluded.last_seen_at,
           problem = excluded.problem, info_json = excluded.info_json`,
      )
      .run(
        body.sidecarId,
        body.runId,
        body.version,
        Date.now(),
        body.problem,
        body.info ? JSON.stringify(body.info) : null,
      );
    const active = this.archivesActive();
    return { active, pollSeconds: active ? 1 : 15 };
  }

  /** The run is unpacking archives (the sidecar should poll quickly). */
  archivesActive(): boolean {
    const run = this.currentRun();
    return (
      run?.p.phase === 'archives' && this.archives.open().list + this.archives.open().extract > 0
    );
  }

  /** The next archive batch for the linking sidecar (only during a run's archives phase). */
  archiveClaim(): unknown {
    if (!this.archivesActive() || !this.linkReady()) return null;
    if (!this.deps.diskLock.tryAcquire(ARCHIVE_OWNER, 'calibre')) return null;
    const b = this.archives.claim();
    if (!b) this.deps.diskLock.release(ARCHIVE_OWNER);
    return b;
  }

  archiveReport(batchId: number, results: Parameters<BookArchives['report']>[1]): unknown {
    try {
      return this.archives.report(batchId, results);
    } finally {
      this.deps.diskLock.release(ARCHIVE_OWNER);
    }
  }

  /** A file of an add batch, for the apply sidecar (read only, from the sources mount). */
  fileForItem(itemId: number): { path: string; size: number; sha256: string } {
    const { fileId } = this.addBatches.fileOf(itemId);
    const f = this.db
      .prepare('SELECT pair_key, rel_path, size, sha256 FROM calibre_arrival_files WHERE id = ?')
      .get(fileId) as {
      pair_key: string;
      rel_path: string;
      size: number;
      sha256: string;
    };
    return { path: this.sourcePath(f.pair_key, f.rel_path), size: f.size, sha256: f.sha256 };
  }

  // ---------------------------------------------------------------- manga part C

  /** The pairs (of a run) whose picture books are converted. */
  private convertingPairs(keys: string[]): string[] {
    const on = new Set(
      getSettings(this.db)
        .arrivals.pairs.filter((x) => x.convert)
        .map((x) => `${x.id}|${x.source}`),
    );
    return keys.filter((k) => on.has(k));
  }

  /** Whether the apply sidecar converts picture books (1.9.0). */
  convertSidecarReady(): boolean {
    const sc = this.db.prepare('SELECT version FROM sidecar_status WHERE id = 1').get() as
      | { version: string | null }
      | undefined;
    return versionAtLeast(sc?.version ?? null, CONVERT_SIDECAR_VERSION);
  }

  /** The run in its convert phase (jobs are handed out only then), with its converting pairs. */
  private convertingRun(): string[] {
    const run = this.currentRun();
    if (!run || run.p.phase !== 'convert') return [];
    return this.convertingPairs(run.p.pairs.map((x) => x.key));
  }

  /** The sidecar's next conversion (one at a time; never beside a cleanup batch). */
  convertClaim(): ConvertJob | null {
    const keys = this.convertingRun();
    if (!keys.length || !this.convertSidecarReady()) return null;
    return this.conversions.claim(keys);
  }

  /** Reads a job's source while it is streamed (Calibre's side of the shared disk lock). */
  async withConvertDisk<T>(fn: () => Promise<T>, waitMs = 50_000): Promise<T | null> {
    // Waits its turn among Calibre's jobs for a while (the sidecar asks again after a 503).
    const until = Date.now() + waitMs;
    const ok = await this.deps.diskLock.acquire(
      DISK_OWNERS.calibreConvert,
      'calibre',
      () => Date.now() >= until,
    );
    if (!ok) return null;
    try {
      return await fn();
    } finally {
      this.deps.diskLock.release(DISK_OWNERS.calibreConvert);
    }
  }

  private async convertStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const keys = this.convertingPairs(p.pairs.map((x) => x.key));
    if (!keys.length || this.importProblem()) {
      this.next(run.id, p, 'identify');
      return 'more';
    }
    const settleMs = getSettings(this.db).arrivals.settleMinutes * 60_000;
    const c = this.count(p, 'convert');
    if (p.phaseStartDone === 0) {
      for (const k of keys) {
        if (shouldStop()) return 'wait';
        await this.conversions.sync(k, {
          settleMs,
          addReview: (key, unitId, detail) =>
            this.addUnitReview(run.id, key, 'convert', unitId, detail),
        });
      }
      this.conversions.prune();
      p.phaseStartDone = 1;
    }
    // The count first (a query): the bar's "N of M" and time left also while the disk steps
    // below wait for Calibre (2026-11-30, stop 2: the bar showed only the step, no time left).
    const counted = (): number => {
      const o = this.conversions.open(keys);
      const left = o.queued + o.converting + o.check;
      c.total = Math.max(c.total, c.done + left);
      c.done = c.total - left;
      return left;
    };
    counted();
    // Volumes with extras: their extra pages compared with the volume's (reads the sources).
    const decided = await this.withDisk(
      p,
      () => this.conversions.decideExtras(keys, settleMs, shouldStop),
      shouldStop,
    );
    if (decided === null) return 'wait';
    this.conversions.release(keys, settleMs);
    const built = await this.withDisk(
      p,
      () => this.conversions.buildEpubFolders(keys, shouldStop),
      shouldStop,
    );
    if (built === null) return 'wait';
    const checked = await this.conversions.checkConverted(keys, shouldStop);
    const left = counted();
    const o = this.conversions.open(keys);
    if (left === 0) {
      this.next(run.id, p, 'identify');
      return 'more';
    }
    if (checked > 0 || built > 0) return 'more';
    if (o.queued + o.converting === 0) return 'more';
    if (!this.convertSidecarReady()) {
      waitFor(
        p,
        'helper',
        `Waiting for the apply sidecar ${CONVERT_SIDECAR_VERSION} to convert the picture books`,
      );
      return 'wait';
    }
    showStep(p, `Converting picture books: ${o.converting ? 'one now, ' : ''}${o.queued} to go`);
    return 'wait';
  }

  /**
   * The libraries' manga books (identification), kept per snapshot version: their series by name
   * key, and each volume (series and number) and BOOK☆WALKER id a manga book already has.
   */
  /** Whether this process has given up the NDL cover requests (see confirmStep). */
  private ndlCoversGivenUp = false;

  private mangaIndex: {
    key: string;
    map: Map<string, LibraryManga[]>;
    have: Map<string, { id: number; title: string; library: string }>;
  } | null = null;

  private libraryMangaIndex(): NonNullable<typeof this.mangaIndex> {
    const libs = this.libraries();
    const files = libs
      .map((l) => snapshotFile(this.deps.cacheDir, l))
      .filter((f) => fs.existsSync(f));
    const key = files.map((f) => `${f}:${fs.statSync(f).mtimeMs}`).join('|');
    if (this.mangaIndex?.key === key) return this.mangaIndex;
    const map = new Map<string, LibraryManga[]>();
    const have = new Map<string, { id: number; title: string; library: string }>();
    for (const file of files) {
      const manga = this.isMangaLibrary(file);
      const db = new Database(file, { readonly: true, fileMustExist: true });
      try {
        // Calibre always has the identifiers table; a stripped-down copy may not.
        const ids = !!db
          .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'identifiers'`)
          .get();
        const rows = db
          .prepare(
            `SELECT b.id, b.title, b.series_index AS idx, s.name AS series,
               (SELECT group_concat(a.name, '|') FROM authors a JOIN books_authors_link l ON l.author = a.id WHERE l.book = b.id) AS authors,
               (SELECT group_concat(t.name, '|') FROM tags t JOIN books_tags_link l ON l.tag = t.id WHERE l.book = b.id) AS tags,
               ${ids ? `(SELECT val FROM identifiers i WHERE i.book = b.id AND i.type = 'bookwalker')` : 'NULL'} AS bw
             FROM books b LEFT JOIN books_series_link bs ON bs.book = b.id LEFT JOIN series s ON s.id = bs.series`,
          )
          .all() as {
          id: number;
          title: string;
          idx: number | null;
          series: string | null;
          authors: string | null;
          tags: string | null;
          bw: string | null;
        }[];
        for (const r of rows) {
          // A manga book: manga-library's, or tagged マンガ / 画像のみ (never a text series: a
          // light novel shares its manga's series name).
          const tags = canonicalTags((r.tags ?? '').split('|'));
          if (!manga && !tags.includes('マンガ') && !tags.includes('画像のみ')) continue;
          const book = { id: r.id, title: r.title, library: path.basename(file, '.db') };
          if (r.bw) have.set(`bw:${r.bw}`, book);
          if (!r.series) continue;
          if (r.idx !== null) have.set(volumeKey(r.series, r.idx, r.title), book);
          const k = nameKey(r.series);
          const authors = (r.authors ?? '').split('|').filter(Boolean);
          const list = map.get(k) ?? [];
          if (!list.some((x) => x.authors.join('&') === authors.join('&')))
            list.push({ series: r.series, authors });
          map.set(k, list);
        }
      } finally {
        db.close();
      }
    }
    this.mangaIndex = { key, map, have };
    return this.mangaIndex;
  }

  private libraryManga(): Map<string, LibraryManga[]> {
    return this.libraryMangaIndex().map;
  }

  /** Whether a snapshot copy is of a library manga move to (format-gate.ts). */
  private isMangaLibrary(file: string): boolean {
    return isMangaLibrary(this.db, path.basename(file, '.db'));
  }

  /**
   * Manga part C: each converted book that is not a copy is identified before it is added
   * (identify-pictures.ts), or waits for you. Returns 'wait' while the stores' answers are asked.
   */
  private async confirmStep(
    run: RunRow & { p: RunProgress },
    p: RunProgress,
    libraryId: string,
    shouldStop: () => boolean,
  ): Promise<'more' | 'wait'> {
    const keys = this.convertingPairs(p.pairs.map((x) => x.key));
    const c = this.count(p, 'confirm');
    if (!keys.length) {
      this.next(run.id, p, 'plan');
      return 'more';
    }
    const ph = keys.map(() => '?').join(', ');
    this.withdrawPlaceholderProposals(keys, libraryId);
    this.closeSettledReviews(keys);
    this.reopenIdentified(keys);
    await this.askPagesOfHeld(keys);
    // NDL's cover thumbnails refuse the fetcher (403): the ones asked before that was known are
    // given up once per process, so their retries stop backing NDL Search off for everyone.
    if (!this.ndlCoversGivenUp && this.deps.queue) {
      this.ndlCoversGivenUp = true;
      const n = this.deps.queue.giveUpQueuedUrls(
        'ndlsearch',
        'https://ndlsearch.ndl.go.jp/thumbnail/',
        'NDL refuses its cover thumbnails (HTTP 403)',
      );
      if (n) this.log?.(`new arrivals: ${n} NDL cover requests given up (NDL answers them 403)`);
    }
    const open = this.db
      .prepare(
        `SELECT f.id, f.unit_id, f.facts_json FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
         WHERE f.unit_id IS NOT NULL AND f.gone_at IS NULL AND f.outcome IN ('new', 'better')
           AND f.pair_key IN (${ph}) AND json_extract(f.facts_json, '$.identified') IS NULL`,
      )
      .all(...keys) as { id: number; unit_id: number; facts_json: string | null }[];
    c.total = Math.max(c.total, c.done + open.length);
    if (!open.length) {
      this.next(run.id, p, 'plan');
      return 'more';
    }
    const s = getSettings(this.db).convert;
    const queue = this.deps.queue;
    let waiting = 0;
    // The volumes this run's converted books were identified as (a second copy of one is held).
    const twins = new Map<string, number>();
    for (const r of this.db
      .prepare(
        `SELECT f.id, f.facts_json FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
         WHERE f.unit_id IS NOT NULL AND f.gone_at IS NULL AND f.outcome IN ('new', 'better')
           AND f.pair_key IN (${ph}) AND json_extract(f.facts_json, '$.idKeys') IS NOT NULL`,
      )
      .all(...keys) as { id: number; facts_json: string }[])
      for (const k of (JSON.parse(r.facts_json) as { idKeys: string[] }).idKeys) twins.set(k, r.id);
    const spelling = this.seriesSpelling(keys);
    for (const f of open) {
      if (shouldStop()) return 'wait';
      const u = this.conversions.unitOfFile(f.id);
      if (!u) continue;
      const prev = u.identify_json ? (JSON.parse(u.identify_json) as Partial<IdentifyState>) : {};
      let st: IdentifyState = {
        names: prev.names ?? this.conversions.namesOf(u),
        step: prev.step ?? 'start',
        ...prev,
      } as IdentifyState;
      const ocr = this.deps.ocrPages?.() ?? null;
      const idDeps = {
        db: this.db,
        queue: queue!,
        manga: () => this.libraryManga(),
        coverMaxBits: s.coverMaxBits,
        anilist: () => true,
        libraryId,
      };
      if (!queue) st = { ...st, step: 'decided', identity: null, held: 'No online lookups here' };
      else if (st.step === 'pagesCheck' || st.step === 'pagesOpenbd')
        // 12b: its pages were read: the ISBN they print.
        st = await pagesIsbnStep(
          idDeps,
          u.id,
          st,
          () => {
            const ps = ocr?.pagesState(`unit-${u.id}`);
            return ps?.state === 'read' ? ocr!.store.pagesResult(ps.dir) : null;
          },
          u.kind === 'webpage',
        );
      else
        st = await identifyStep(
          {
            db: this.db,
            queue,
            manga: () => this.libraryManga(),
            coverMaxBits: s.coverMaxBits,
            // The fetch queue gives AniList's requests only to a fetcher of 1.7.0 or later
            // (fetcher_status is one row the last fetcher to report overwrites: fetch2 at 1.4.0
            // made AniList look missing, 2026-11-30 stop 2).
            anilist: () => true,
            libraryId,
          },
          u.id,
          this.conversions.storeFile(String(u.id), 'epub'),
          st,
          u.kind === 'webpage',
        );
      st.v = IDENTIFY_VERSION;
      // 12b: held, and its pages never read: its first and last pages go to the PC (behind
      // every other job); a later run looks at it again once they are read (reopenIdentified).
      if (
        st.step === 'decided' &&
        !st.identity &&
        st.held &&
        !st.pages &&
        u.kind !== 'webpage' &&
        s.pagesIsbn &&
        ocr
      ) {
        try {
          const pages = await frontAndBackPages(
            this.conversions.storeFile(String(u.id), 'epub'),
            s.pagesFront,
            s.pagesBack,
          );
          if (pages.length) {
            const jobId = await ocr.requestPages(`unit-${u.id}`, pages);
            st = { ...st, pages: { why: st.held, jobId } };
          }
        } catch (err) {
          this.log?.(
            `new arrivals: the pages of book ${u.id} were not sent to be read: ${(err as Error).message}`,
          );
        }
      }
      this.db
        .prepare('UPDATE calibre_arrival_units SET identify_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(st), Date.now(), u.id);
      if (st.step !== 'decided') {
        waiting++;
        continue;
      }
      c.done++;
      const facts = f.facts_json ? (JSON.parse(f.facts_json) as Record<string, unknown>) : {};
      // Plan D: held because its own number's record is another cover, but its pages are another
      // new book's whose names print another number, and its cover is that book's record cover:
      // it is that volume (a folder named 41 holding volume 42). Compared again next run with the
      // volume's title, so the pair is decided like any two copies.
      if (!st.identity && st.pageHashes && /cover is not its first page/.test(st.held ?? '')) {
        const as = await this.numbersPartner(facts, st.pageHashes, s.coverMaxBits);
        if (as) {
          st = { ...st, identity: as, held: null };
          facts.picturesV = 1;
          this.db
            .prepare('UPDATE calibre_arrival_units SET identify_json = ? WHERE id = ?')
            .run(JSON.stringify(st), u.id);
        }
      }
      facts.identified = st.identity ? st.identity.how : 'no';
      if (st.identity?.series) {
        // One spelling per series (stop 3: とらドラ! and とらドラ！ became two series): the one the
        // library has, else the one an earlier book of these folders was identified with.
        const series = oneSpelling(spelling, st.identity.series);
        if (series !== st.identity.series) st = { ...st, identity: { ...st.identity, series } };
        this.db
          .prepare('UPDATE calibre_arrival_units SET identify_json = ? WHERE id = ?')
          .run(JSON.stringify(st), u.id);
      }
      if (st.identity) {
        const fitted = this.titleFacts(st.identity.title, st.identity.authors);
        Object.assign(facts, fitted);
        // A copy the pages didn't show (another scan, spreads joined): the libraries' manga book
        // of that volume or store id, or another converted book of this run identified as it.
        // Never added by itself (decided: a copy is not added; no clear winner is review).
        const idKeys = identityKeys(st.identity);
        facts.idKeys = idKeys;
        const have = this.libraryMangaIndex().have;
        const inLibrary = idKeys.map((k) => have.get(k)).find(Boolean);
        const twin = idKeys.map((k) => twins.get(k)).find((x) => x !== undefined && x !== f.id);
        // Plan E: the pages already decided this book against that library copy (the same
        // pages, this copy better: added and the older one removed, D1's rule), so the library
        // hold doesn't hold it again.
        const decidedByPages =
          !!inLibrary &&
          [
            ...((facts.verdicts ?? []) as PictureVerdictOf[]),
            ...((facts.crossVerdicts ?? []) as PictureVerdictOf[]),
          ].some(
            (v) =>
              v.basis === 'pictures' &&
              v.cls === 'duplicate' &&
              v.otherKey === inLibrary.id &&
              (v.library ?? libraryId) === inLibrary.library,
          );
        // Plan F: another scan of that volume (pages present both ways at presentBits), decided
        // by D1's better-copy rule; otherwise held as before, with what the pages showed.
        const scan =
          !st.held && inLibrary && !decidedByPages
            ? this.otherScanOf(u.id, inLibrary.library, inLibrary.id)
            : null;
        const libBook =
          inLibrary && scan ? this.snapshotBooks(inLibrary.library).get(inLibrary.id) : undefined;
        if (scan?.verdict === 'copy' && libBook) {
          this.db
            .prepare(
              `UPDATE calibre_arrival_files SET outcome = 'duplicate', detail = ?, calibre_id = ?, calibre_uuid = ?,
                 calibre_library_id = ?, decided_at = ? WHERE id = ?`,
            )
            .run(
              `Another scan of Calibre book ${inLibrary!.id}: ${scan.reason}`,
              inLibrary!.id,
              libBook.uuid,
              inLibrary!.library,
              Date.now(),
              f.id,
            );
        } else if (scan?.verdict === 'better' && libBook && inLibrary!.library === libraryId) {
          const pair = {
            aInB: scan.measure!.aInB,
            bInA: scan.measure!.bInA,
            cls: 'duplicate' as const,
            rule: 'pictures:other_scan',
            reason: scan.reason,
            best: null,
          };
          facts.better = pair;
          this.db
            .prepare(
              `UPDATE calibre_arrival_files SET outcome = 'better', detail = ?, calibre_id = ?, calibre_uuid = ?,
                 decided_at = ? WHERE id = ?`,
            )
            .run(
              `Better than Calibre book ${inLibrary!.id} (${scan.reason}); added, then the older copy is removed`,
              inLibrary!.id,
              libBook.uuid,
              Date.now(),
              f.id,
            );
          p.betterOf[String(f.id)] = { calibreId: inLibrary!.id, uuid: libBook.uuid, pair };
        } else if (!st.held && inLibrary && !decidedByPages)
          st = {
            ...st,
            held: `The library has this volume already (${inLibrary.title}, Calibre book ${inLibrary.id}): ${
              scan && scan.verdict !== 'different' ? `${scan.reason}; ` : ''
            }look at both before it is added`,
          };
        else if (
          !st.held &&
          !decidedByPages &&
          twin !== undefined &&
          // The pages already showed two editions or layouts of the volume: both stay.
          !((facts.verdicts ?? []) as PictureVerdictOf[]).some(
            (v) => v.basis === 'pictures' && v.cls === 'never' && v.otherKey === -twin,
          )
        ) {
          st = {
            ...st,
            held: 'Another new book of this run is the same volume: look at both before either is added',
          };
          this.holdTwin(run.id, twin);
        }
        for (const k of idKeys) if (!twins.has(k)) twins.set(k, f.id);
        this.db
          .prepare('UPDATE calibre_arrival_units SET identify_json = ? WHERE id = ?')
          .run(JSON.stringify(st), u.id);
      }
      if (st.held) facts.held = st.held === 'webpage' ? 'webpage' : 'identify';
      else delete facts.held;
      this.db
        .prepare('UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?')
        .run(JSON.stringify(facts), f.id);
      if (st.held)
        this.addUnitReview(run.id, `identify:${u.id}`, 'identify', u.id, {
          title: (facts.title as string | undefined) ?? st.names.title,
          why: st.held === 'webpage' ? 'A saved web page: look at it before it is added' : st.held,
          record: st.pick ?? null,
        });
      await yieldNow();
    }
    if (waiting) {
      waitFor(
        p,
        'fetch',
        `Identifying converted books in the stores: ${waiting.toLocaleString('en-US')} waiting for an answer`,
      );
      return 'wait';
    }
    return 'more';
  }

  /**
   * Plan A: the picture books of these folders that an earlier run compared and left new (not
   * added: held, waiting, or a Preview's) go back into this run's compare with its new ones,
   * when this run has new picture books to read or they were compared under an older
   * ARRIVAL_PICTURES_VERSION. Their page facts stay (kept by path, size and mtime); only their
   * picture verdicts and their checks against the other libraries are made again, then each is
   * decided again with the rest. A file in an add batch that is not over is never touched.
   */
  private reopenPictureBooks(keys: string[]): void {
    const ph = keys.map(() => '?').join(', ');
    // Any book this run compares may be a picture book (its pages are read later in the compare).
    const waiting = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
           WHERE outcome = 'new' AND pair_key IN (${ph}) AND gone_at IS NULL
             AND json_extract(facts_json, '$.compared') IS NULL`,
        )
        .get(...keys) as { n: number }
    ).n;
    const rows = this.db
      .prepare(
        `SELECT f.id, f.facts_json FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_outcome
         WHERE f.outcome = 'new' AND f.pair_key IN (${ph}) AND f.gone_at IS NULL
           AND json_extract(f.facts_json, '$.compared') = 1
           AND json_extract(f.facts_json, '$.pictures') = 'matched'
           AND (? > 0 OR COALESCE(json_extract(f.facts_json, '$.picturesV'), 1) < ?)
           AND NOT EXISTS (SELECT 1 FROM calibre_arrival_batch_items i
                            JOIN calibre_arrival_batches b ON b.id = i.batch_id
                           WHERE i.file_id = f.id AND b.state NOT IN ('done', 'failed', 'undone'))`,
      )
      .all(...keys, waiting, ARRIVAL_PICTURES_VERSION) as { id: number; facts_json: string }[];
    if (!rows.length) return;
    const set = this.db.prepare('UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const r of rows) {
        const fx = JSON.parse(r.facts_json) as CompareFacts & Record<string, unknown>;
        delete fx.compared;
        fx.pictures = 'read';
        fx.verdicts = (fx.verdicts ?? []).filter((v) => v.basis !== 'pictures');
        delete fx.crossVerdicts;
        delete fx.crossChecked;
        set.run(JSON.stringify(fx), r.id);
      }
    })();
    this.log?.(
      `new arrivals: ${rows.length} picture books from earlier runs compared again with this run's`,
    );
  }

  /**
   * Plan F: a converted book against the library copy of the volume it was identified as, by the
   * pages both have read already (the compare's page facts; stage 3's for the library book). Null
   * when either side's pages are not known.
   */
  private otherScanOf(
    unitId: number,
    library: string,
    calibreId: number,
  ): ReturnType<typeof otherScanVerdict> | null {
    const q = this.db
      .prepare('SELECT facts_json FROM calibre_arrival_quality WHERE file = ?')
      .get(this.conversions.storeFile(String(unitId), 'epub')) as
      | { facts_json: string }
      | undefined;
    const mine = q ? ((JSON.parse(q.facts_json) as { images?: ImageFact[] }).images ?? null) : null;
    if (!mine?.length) return null;
    const cache = openStage3Cache(this.deps.cacheDir);
    let theirs: ImageFact[] | null = null;
    try {
      const r = cache
        .prepare('SELECT facts FROM pictures WHERE library_id = ? AND calibre_id = ?')
        .get(library, calibreId) as { facts: string } | undefined;
      theirs = r ? (JSON.parse(r.facts) as ImageFact[]) : null;
    } finally {
      cache.close();
    }
    if (!theirs?.length) return null;
    return otherScanVerdict(mine, theirs, DEFAULT_PICTURE_RULES);
  }

  /**
   * Plan D: the identity of a new book whose pages this book shares while the names print other
   * numbers (D1's `numbers` review), when that book's record cover (its own cover matched it) is
   * also this book's first page. Null when there is none, or more than one volume would fit.
   */
  private async numbersPartner(
    facts: Record<string, unknown>,
    pageHashes: string[],
    coverMaxBits: number,
  ): Promise<Identity | null> {
    const queue = this.deps.queue;
    if (!queue) return null;
    const partners = ((facts.verdicts ?? []) as PictureVerdictOf[]).filter(
      (v) => v.basis === 'pictures' && v.rule === 'pictures:numbers' && v.otherKey < 0,
    );
    const found = new Map<string, Identity>();
    for (const v of partners) {
      const r = this.db
        .prepare(
          `SELECT u.identify_json FROM calibre_arrival_files f JOIN calibre_arrival_units u ON u.id = f.unit_id
           WHERE f.id = ? AND f.gone_at IS NULL`,
        )
        .get(-v.otherKey) as { identify_json: string | null } | undefined;
      const other = r?.identify_json ? (JSON.parse(r.identify_json) as IdentifyState) : null;
      const id = other?.identity;
      const image = other?.req?.image;
      if (!id || id.how !== 'bookwalker' || image === undefined) continue;
      const cover = queue.readAnswer(image);
      if (!cover) continue;
      const d = coverDistance(await storeHashes(cover), pageHashes);
      if (d !== null && d <= coverMaxBits) found.set(id.record?.url ?? id.title, id);
    }
    return found.size === 1 ? [...found.values()][0] : null;
  }

  /**
   * A held converted book that the compare has since decided is a copy (plan A: the same pages as
   * another new book or a library book) is no longer "to look at": its open identify review goes
   * (one you decided stays).
   */
  private closeSettledReviews(keys: string[]): void {
    const ph = keys.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT f.id, f.unit_id, f.facts_json FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
         WHERE f.unit_id IS NOT NULL AND f.pair_key IN (${ph}) AND f.gone_at IS NULL
           AND f.outcome IN ('identical', 'duplicate')
           AND json_extract(f.facts_json, '$.held') = 'identify'`,
      )
      .all(...keys) as { id: number; unit_id: number; facts_json: string }[];
    if (!rows.length) return;
    const review = this.db.prepare(
      'SELECT id, decision FROM calibre_arrival_reviews WHERE review_key = ?',
    );
    const del = this.db.prepare('DELETE FROM calibre_arrival_reviews WHERE id = ?');
    const setFacts = this.db.prepare(
      'UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?',
    );
    const unheld = this.db.prepare(
      `UPDATE calibre_arrival_units SET identify_json = json_remove(identify_json, '$.held')
       WHERE id = ? AND identify_json IS NOT NULL`,
    );
    let n = 0;
    this.db.transaction(() => {
      for (const r of rows) {
        const rv = review.get(`identify:${r.unit_id}`) as
          | { id: number; decision: string | null }
          | undefined;
        if (rv?.decision) continue;
        if (rv) del.run(rv.id);
        const fx = JSON.parse(r.facts_json) as Record<string, unknown>;
        delete fx.held;
        setFacts.run(JSON.stringify(fx), r.id);
        unheld.run(r.unit_id);
        n++;
      }
    })();
    if (n)
      this.log?.(`new arrivals: ${n} held picture books found to be copies, no longer to look at`);
  }

  /**
   * Converted books decided "not identified", or held, under an earlier IDENTIFY_VERSION are looked
   * at again (their names kept, the stores asked again; answers already in come from the fetch
   * cache). A book whose identify review you decided stays as you decided it.
   */
  /**
   * 12b: picture books held as not identified whose pages were never read (held before 12b, or
   * held while there was no PC program): their first and last pages are sent to be read, from the
   * converted EPUB if it is still there, else from the source folder. Once per book.
   */
  private async askPagesOfHeld(keys: string[]): Promise<void> {
    const s = getSettings(this.db).convert;
    const ocr = this.deps.ocrPages?.() ?? null;
    if (!s.pagesIsbn || !ocr) return;
    const ph = keys.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT f.unit_id, u.identify_json FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
           JOIN calibre_arrival_units u ON u.id = f.unit_id
         WHERE f.unit_id IS NOT NULL AND f.gone_at IS NULL AND f.outcome IN ('new', 'better')
           AND f.pair_key IN (${ph}) AND json_extract(f.facts_json, '$.identified') = 'no'
           AND json_extract(u.identify_json, '$.pages') IS NULL
           AND u.kind IN ('folder', 'mokuro')`,
      )
      .all(...keys) as { unit_id: number; identify_json: string | null }[];
    for (const r of rows) {
      const st = r.identify_json ? (JSON.parse(r.identify_json) as IdentifyState) : null;
      if (!st || st.step !== 'decided' || st.identity || !st.held) continue;
      const decided = this.db
        .prepare('SELECT decision FROM calibre_arrival_reviews WHERE review_key = ?')
        .get(`identify:${r.unit_id}`) as { decision: string | null } | undefined;
      if (decided?.decision) continue;
      const u = this.db
        .prepare('SELECT * FROM calibre_arrival_units WHERE id = ?')
        .get(r.unit_id) as UnitRow | undefined;
      if (!u) continue;
      try {
        const epub = this.conversions.storeFile(String(u.id), 'epub');
        const pages = fs.existsSync(epub)
          ? await frontAndBackPages(epub, s.pagesFront, s.pagesBack)
          : await this.conversions.sourcePages(u, s.pagesFront, s.pagesBack);
        if (!pages.length) continue;
        const jobId = await ocr.requestPages(`unit-${u.id}`, pages);
        this.db
          .prepare('UPDATE calibre_arrival_units SET identify_json = ? WHERE id = ?')
          .run(JSON.stringify({ ...st, pages: { why: st.held, jobId } }), u.id);
      } catch (err) {
        this.log?.(
          `new arrivals: the pages of book ${u.id} were not sent to be read: ${(err as Error).message}`,
        );
      }
    }
  }

  private reopenIdentified(keys: string[]): void {
    const ph = keys.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT f.id, f.unit_id, f.facts_json, u.identify_json FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
           JOIN calibre_arrival_units u ON u.id = f.unit_id
         WHERE f.unit_id IS NOT NULL AND f.gone_at IS NULL AND f.outcome IN ('new', 'better')
           AND f.pair_key IN (${ph})
           AND (json_extract(f.facts_json, '$.identified') = 'no'
             OR json_extract(f.facts_json, '$.held') = 'identify')`,
      )
      .all(...keys) as {
      id: number;
      unit_id: number;
      facts_json: string;
      identify_json: string | null;
    }[];
    // An earlier version's decision, or (plan 2 N) a book the stores could not identify whose
    // name or series folder is now a library manga series (a run added its first volumes:
    // ドラえもん): looked at again once, with its names read afresh (plan 2 Q: names stored before
    // plan K kept 「Angel Beats Heaven Door -05」). Identified by the library, it is never reopened.
    const manga = this.libraryManga();
    // 12b: a held book whose pages were read since (or whose reading failed) is looked at again
    // from where it was: only the pages' ISBN is new.
    const ocr = this.deps.ocrPages?.() ?? null;
    const pagesIn = new Set<number>();
    const again = rows.filter((r) => {
      const prev = r.identify_json ? (JSON.parse(r.identify_json) as IdentifyState) : null;
      if ((prev?.v ?? 1) < IDENTIFY_VERSION) return true;
      if (prev?.pages && !prev.pages.done && !prev.identity && ocr) {
        const ps = ocr.pagesState(`unit-${r.unit_id}`);
        if (ps.state === 'read') {
          pagesIn.add(r.unit_id);
          return true;
        }
      }
      if (!prev || prev.identity || prev.step !== 'decided') return false;
      const u = this.conversions.unitOfFile(r.id);
      return !!u && !!libraryIdentity(this.conversions.freshNamesOf(u), manga);
    });
    rows.length = 0;
    rows.push(...again);
    if (!rows.length) return;
    const review = this.db.prepare(
      'SELECT id, decision FROM calibre_arrival_reviews WHERE review_key = ?',
    );
    const now = Date.now();
    this.db.transaction(() => {
      for (const r of rows) {
        const rv = review.get(`identify:${r.unit_id}`) as
          | { id: number; decision: string | null }
          | undefined;
        if (rv?.decision) continue;
        if (rv) this.db.prepare('DELETE FROM calibre_arrival_reviews WHERE id = ?').run(rv.id);
        // Plan 2 Q: the names are read afresh (confirmStep reads them when none are stored).
        // 12b: a book whose pages were read goes on from where it was held.
        const prev = r.identify_json ? (JSON.parse(r.identify_json) as IdentifyState) : null;
        const next =
          pagesIn.has(r.unit_id) && prev
            ? {
                ...prev,
                step: 'pagesCheck',
                pages: { ...prev.pages!, done: true },
                v: IDENTIFY_VERSION,
              }
            : { step: 'start', v: IDENTIFY_VERSION };
        this.db
          .prepare(
            'UPDATE calibre_arrival_units SET identify_json = ?, updated_at = ? WHERE id = ?',
          )
          .run(JSON.stringify(next), now, r.unit_id);
        const facts = JSON.parse(r.facts_json) as Record<string, unknown>;
        delete facts.identified;
        delete facts.held;
        delete facts.idKeys;
        this.db
          .prepare('UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?')
          .run(JSON.stringify(facts), r.id);
      }
    })();
  }

  /**
   * Once per converted book in Calibre: the open proposals its placeholder metadata caused are
   * withdrawn (stop 3, 2026-12-01: stage 2 proposed the title "in" for all 334 added books, and
   * stage 4's models guessed other titles, people and series from it). Stage 2's proposals from
   * the file, and stage 4's guesses of title, people and series (one model's, or the rules'
   * guess: "In These Words", "Unknown"); what both models agree on stays (it proposed joining
   * とらドラ! and とらドラ！). Never one decided or in a batch; stages 2 and 4 read no
   * placeholder metadata any more (converted-books.ts).
   */
  private withdrawPlaceholderProposals(keys: string[], libraryId: string): void {
    const ph = keys.map(() => '?').join(', ');
    const books = this.db
      .prepare(
        `SELECT u.id AS unit, i.calibre_uuid AS uuid FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
           JOIN calibre_arrival_units u ON u.id = f.unit_id
           JOIN calibre_arrival_batch_items i ON i.file_id = f.id
         WHERE f.unit_id IS NOT NULL AND f.pair_key IN (${ph}) AND i.state = 'added'
           AND i.calibre_uuid IS NOT NULL
           AND json_extract(u.identify_json, '$.placeholdersWithdrawn') IS NULL`,
      )
      .all(...keys) as { unit: number; uuid: string }[];
    if (!books.length) return;
    const del = this.db.prepare(
      `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND state = 'proposed' AND decided_by IS NULL
         AND NOT EXISTS (SELECT 1 FROM batch_items b WHERE b.change_id = proposed_changes.id)
         AND ((stage = 2 AND source IN ('file', 'file-unconfirmed'))
           OR (stage = 4 AND class = 'review' AND field IN ('title', 'authors', 'series')
             AND source IN ('ai:secondary_guess', 'ai:rules_guess')))`,
    );
    const mark = this.db.prepare(
      `UPDATE calibre_arrival_units SET identify_json = json_set(identify_json, '$.placeholdersWithdrawn', 1)
       WHERE id = ?`,
    );
    let n = 0;
    this.db.transaction(() => {
      for (const b of books) {
        n += del.run(libraryId, b.uuid).changes;
        mark.run(b.unit);
      }
    })();
    if (n)
      this.log(
        `New arrivals: ${n} proposals withdrawn that converted books' placeholder metadata caused`,
      );
  }

  /**
   * The series spellings a new identification follows, by nameKey: the libraries' manga series
   * first, then those the converted books of these folders were identified with (oldest first).
   */
  private seriesSpelling(keys: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const [k, list] of this.libraryMangaIndex().map)
      if (list.length) out.set(k, list[0].series);
    const ph = keys.map(() => '?').join(', ');
    for (const r of this.db
      .prepare(
        `SELECT json_extract(u.identify_json, '$.identity.series') AS s
           FROM calibre_arrival_files f INDEXED BY calibre_arrival_files_unit
           JOIN calibre_arrival_units u ON u.id = f.unit_id
         WHERE f.unit_id IS NOT NULL AND f.gone_at IS NULL AND f.pair_key IN (${ph})
           AND json_extract(u.identify_json, '$.identity.series') IS NOT NULL
         ORDER BY u.id`,
      )
      .all(...keys) as { s: string }[]) {
      const k = nameKey(r.s);
      if (k && !out.has(k)) out.set(k, r.s);
    }
    return out;
  }

  /** Holds the other book of two identified as one volume (its review says why). */
  private holdTwin(runId: number, fileId: number): void {
    const r = this.db
      .prepare('SELECT unit_id, facts_json FROM calibre_arrival_files WHERE id = ?')
      .get(fileId) as { unit_id: number | null; facts_json: string | null } | undefined;
    if (!r?.unit_id) return;
    const facts = r.facts_json ? (JSON.parse(r.facts_json) as Record<string, unknown>) : {};
    if (facts.held) return;
    facts.held = 'identify';
    const why =
      'Another new book of this run is the same volume: look at both before either is added';
    this.db
      .prepare('UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?')
      .run(JSON.stringify(facts), fileId);
    // The unit's own state says so too (the Picture books list shows it).
    this.db
      .prepare(
        `UPDATE calibre_arrival_units SET identify_json = json_set(identify_json, '$.held', ?)
         WHERE id = ? AND identify_json IS NOT NULL`,
      )
      .run(why, r.unit_id);
    this.addUnitReview(runId, `identify:${r.unit_id}`, 'identify', r.unit_id, {
      title: (facts.title as string | undefined) ?? null,
      why,
      record: null,
    });
  }

  /** The title and people a converted book is added with, fitted for Calibre's folder names. */
  /** A file without a title or author of its own that you have a copy of: added under yours. */
  private nameFromTwins(libraryId: string, ids: number[]): void {
    const read = this.db.prepare(
      'SELECT facts_json FROM calibre_arrival_files WHERE id = ? AND unit_id IS NULL',
    );
    const write = this.db.prepare('UPDATE calibre_arrival_files SET facts_json = ? WHERE id = ?');
    for (const id of ids) {
      const json = (read.get(id) as { facts_json: string | null } | undefined)?.facts_json;
      if (!json) continue;
      const facts = JSON.parse(json) as FileNames;
      const other = twinNeeded(facts);
      if (other === null) continue;
      const twin = twinNames(snapshotFile(this.deps.cacheDir, libraryId), other);
      if (twin) write.run(JSON.stringify(namesFromTwin(facts, twin)), id);
    }
  }

  private titleFacts(title: string, authors: string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {
      title,
      authors,
      nameBytes: calibreNameBytes(UNKNOWN_ID, title, authors[0] ?? 'Unknown'),
    };
    if ((out.nameBytes as number) > NAME_MAX_BYTES) {
      const fit = fitTitle(title, {
        calibreId: UNKNOWN_ID,
        firstAuthor: authors[0] ?? 'Unknown',
        authors,
      });
      if (fit.step !== 'none' && fit.step !== 'author_too_long') {
        out.addTitle = fit.title;
        out.fit = { step: fit.step, rules: fit.rules };
        out.nameBytes = fit.bytesAfter;
      }
    }
    return out;
  }

  /** The names a converted book is added with (identify's title and people). */
  private convertedFacts(fileId: number): { title: string; authors: string[] } | null {
    const u = this.conversions.unitOfFile(fileId);
    if (!u) return null;
    const n = this.conversions.namesOf(u);
    const ident = u.identify_json ? (JSON.parse(u.identify_json) as Partial<IdentifyState>) : {};
    if (ident.identity?.title)
      return { title: ident.identity.title, authors: ident.identity.authors };
    const vol = n.part ?? (n.volume !== null ? String(n.volume) : null);
    const title =
      (vol ? `${n.title} ${vol}` : n.title) ||
      (JSON.parse(u.meta_json) as { titleHint?: string }).titleHint ||
      '';
    return { title, authors: n.authors };
  }

  /** What an add item of a converted book carries: its other formats and its metadata. */
  private addExtras(fileId: number): {
    formats: { n: number; name: string; size: number; sha256: string | null }[];
    meta: {
      authors?: string[];
      series?: string;
      seriesIndex?: number;
      languages?: string;
      identifiers?: Record<string, string>;
    } | null;
  } | null {
    const u = this.conversions.unitOfFile(fileId);
    if (!u) {
      // A file whose author field is story text: the add names the author.
      const row = this.db
        .prepare(
          `SELECT json_extract(facts_json, '$.addAuthors') AS a FROM calibre_arrival_files WHERE id = ?`,
        )
        .get(fileId) as { a: string | null } | undefined;
      return row?.a ? { formats: [], meta: { authors: JSON.parse(row.a) as string[] } } : null;
    }
    const n = this.conversions.namesOf(u);
    const ident = u.identify_json ? (JSON.parse(u.identify_json) as Partial<IdentifyState>) : {};
    const id = ident.identity;
    const a = {
      authors: id?.authors.length ? id.authors : undefined,
      series: id?.series ?? undefined,
      seriesIndex: id?.seriesIndex ?? undefined,
      identifiers: id?.identifiers,
    };
    const series = a.series ?? (n.volume !== null && n.title ? n.title : undefined);
    const seriesIndex = a.seriesIndex ?? (series && n.volume !== null ? n.volume : undefined);
    return {
      formats: this.conversions.extraFormats(fileId),
      meta: {
        authors: a.authors ?? (n.authors.length ? n.authors : undefined),
        ...(series ? { series } : {}),
        ...(seriesIndex !== undefined ? { seriesIndex } : {}),
        languages: 'jpn',
        ...(a.identifiers ? { identifiers: a.identifiers } : {}),
      },
    };
  }

  /** One of an add item's other formats (read only), for the apply sidecar. */
  formatForItem(itemId: number, n: number) {
    const { fileId } = this.addBatches.fileOf(itemId, true);
    return this.conversions.formatSource(fileId, n);
  }

  private addUnitReview(
    runId: number,
    key: string,
    kind: 'convert' | 'identify',
    unitId: number,
    detail: Record<string, unknown>,
  ): void {
    this.db
      .prepare(
        `INSERT INTO calibre_arrival_reviews (review_key, kind, unit_id, detail_json, run_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(review_key) DO NOTHING`,
      )
      .run(key, kind, unitId, JSON.stringify(detail), runId, Date.now());
  }

  /** A choice on a held picture book: convert / leave it; a converted one: add it / leave it. */
  private conversionDecided(reviewId: number, kind: string, decision: string): void {
    const r = this.db
      .prepare('SELECT unit_id FROM calibre_arrival_reviews WHERE id = ?')
      .get(reviewId) as { unit_id: number | null };
    if (!r.unit_id) return;
    const now = Date.now();
    if (kind === 'convert') {
      this.db
        .prepare(
          `UPDATE calibre_arrival_units SET state = ?, detail = ?, updated_at = ? WHERE id = ? AND state IN ('held', 'listed', 'queued')`,
        )
        .run(
          decision === 'convert' ? 'queued' : decision === 'leave' ? 'listed' : 'held',
          decision === 'leave' ? 'Left as it is (your choice)' : null,
          now,
          r.unit_id,
        );
      return;
    }
    const u = this.db
      .prepare('SELECT file_id FROM calibre_arrival_units WHERE id = ?')
      .get(r.unit_id) as { file_id: number | null } | undefined;
    if (!u?.file_id) return;
    this.db
      .prepare(
        // A choice taken back ('clear') holds the book again as not identified: clearing an 'add'
        // had left it without a hold, so the next On run would still have added it.
        `UPDATE calibre_arrival_files SET facts_json = CASE ? WHEN 'add' THEN json_remove(facts_json, '$.held')
           WHEN 'leave' THEN json_set(facts_json, '$.held', 'you')
           WHEN 'clear' THEN json_set(facts_json, '$.held', 'identify') ELSE facts_json END WHERE id = ?`,
      )
      .run(decision, u.file_id);
  }

  /** The sniffer, for files without an extension found in an archive's listing (unused there). */
  static sniff(head: Buffer | null): string {
    return sniffFormat(head);
  }

  /** Whether `name` would be imported (for tests and the page's help). */
  static kindOf(name: string): string {
    return classifyName(name).kind;
  }
}
