/**
 * Stage 4 analysis (WP20d, plan section 6): online sources, Preview only.
 *
 * Phases, all resumable from cleanup.db:
 * 1. read: every book with an EPUB, read as the measured run read it (ref-epub.ts), the labeled
 *    books first; kept as evidence (kind 'reffile') and read again only when the file changed.
 *    Holds the shared disk lock (a Calibre-side job).
 * 2. lookups: each book's requests go to the fetch queue (labeled books first), its answers move
 *    it on, step by step, in the order of the measured run: Amazon (product page by ASIN, else
 *    Kindle search then the picked product), RanobeDB (search, book, series), BookWalker
 *    (search, series list, detail), Bookmeter (search; its store list once the match passes
 *    acceptance), the Amazon cover for a small or missing file cover. A book whose lookups are
 *    answered gets its proposals at once (the rules need no AI in WP20d). Meanwhile Natively's
 *    sitemap and book pages are read once, and the authors' readings asked of Web NDL
 *    Authorities in batches (names NDL lacks get a generated reading from the fetcher's Sudachi).
 * 3. final: identifiers and author_sort proposed again for every book now that Natively and the
 *    readings are complete.
 * The gate grades the labeled books per field as soon as they are proposed, and again at the end.
 * Writes nothing but cleanup.db and the fetch cache.
 */
import { saveGatePart, unionOfParts } from '../gate-parts';
import {
  labelGroup,
  loadMangaLabels,
  mangaLabelsFile,
  mapMangaLabels,
  isMangaBook,
  isMangaGid,
  isMangaLibrary,
  MANGA_GID_PREFIX,
  setMangaPause,
} from '../format-gate';
import type Database from 'better-sqlite3';
import { DATA_REPAIR_PREFIX } from '../data-repair';
import { repairRemoved } from '../taken-off';
import { calibreAsFound, type Stage4Write } from './as-found';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import { gunzipSync, gzipSync } from 'zlib';
import { snapshotFile } from '../../calibre/indexer';
import { getLibrary } from '../../calibre/libraries';
import { resolveInside, statFile } from '../../calibre/source-fs';
import { differenceHash, imageFacts, readFileMetadata } from '../file-metadata';
import { readSourceFile } from '../../calibre/source-fs';
import { createHash } from 'node:crypto';
import { CALIBRE_FETCH_SITES, getSettings, stage4Bar, type CleanupSettings } from '../settings';
import { Pacer } from '../stage1';
import { loadEvidence as loadFileEvidence } from '../stage2';
import {
  defaultReferenceFile,
  loadGold,
  mapLabeledIds,
  pauseField,
  resumeField,
} from '../stage2-gate';
import { hammingHex } from '../stage2-rules';
import {
  readStage2Snapshot,
  readStage2SnapshotAsync,
  spellingLookup,
  type Stage2Book,
  type Stage2Snapshot,
} from '../stage2-snapshot';
import { getStage, updateStage } from '../stages';
import {
  jload,
  parseAmazonDp,
  parseAmazonSearch,
  parseBwDetail,
  parseBwList,
  rdbAuthorMatch,
  rdbBook,
  rdbCandidates,
  rdbSeries,
} from './parse';
import { bwAsAmazon, bwIdentified, bwSettles, STANDIN, titleStem } from './bw-standin';
import { NEXT_STEPS, type FollowUps } from './eta';
import {
  ASIN_RE,
  closeTitles,
  pickByVolume,
  pyQuote,
  queryTitle,
  sim,
  TEXT_BOOK_CHARS,
} from './pick';
import {
  amazonFacts,
  bwFacts,
  isMangaRecord,
  clearlyNotTheBook,
  replaces,
  textPageNotTheBook,
  type BookFacts,
} from './record-judge';
import {
  evidenceStoreIds,
  proposeStage4,
  sameText,
  type AuthorReading,
  type CalibreCoverNow,
  type Stage4Proposal,
} from './proposals';
import { isConfirmed, storedAiValues, type Stage4AiValues } from './ai-decide';
import { FetchQueue, LABELED_PRIORITY } from './queue';
import {
  bookmeterReaskKey,
  emptyReask,
  REASK_ANSWER_CHUNK,
  REASK_PRIORITY,
  lowerReaskRequests,
  REASK_SCAN_CHUNK,
  REASK_SCAN_EVERY_MS,
  reaskDue,
  reaskNotTheBook,
  reaskProven,
  reaskWaiterLibrary,
  recordReaskReview,
  type ReaskMark,
  type BookmeterReask,
  type ReaskProgress,
} from './bookmeter-reask';
import { compareIds, listingIds } from './bookmeter-proof';
import {
  blankRefFile,
  convertedKindOf,
  convertedKinds,
  importGuess,
  importNamesKept,
  importPick,
  novelRecordOnImport,
  specialEditionListing,
  storeHeldOnImport,
  placeholderLookups,
} from '../arrivals/converted-books';
import {
  askRelook,
  CONVERTED_LOOKUPS_REASON,
  heldBySnapshot,
  markRelook,
  relookDue,
  relookOpen,
  relookWaitsFor,
  withdrawOwnOpen,
} from './relook';
import { readRefEpub, type RefFile } from './ref-epub';
import { isNoName } from '../title-fit';
import { nfkc } from './ref-text';
import { clean, type RefRecord } from './rules-v3';
import { calibreSpellings, seriesKey, spellingOf } from './series-spelling';
import { commonName, pairGroup } from '../series-pairs/pairs';
import {
  matchKeys,
  printedIsbns,
  sameBook,
  type SidBook,
  type TextPair,
} from '../shared-ids/rules';
import type { SpFacts, SpLibraryBook } from '../series-pairs/pass';
import { sameTitle, type PoolEntry, type SeriesBook, type ValueFrom } from './series-order';
import { cleanDescription } from './desc';
import { pageAuthor, pageForm, pageOtherForm, type PageForm } from '../wrong-volume/author';
import { openbdRecord, readerChars } from '../wrong-volume/openbd';
import { MANGA_FORMATS } from '../format-gate';
import { listingEdition } from './listing-edition';
import { absorbNativelyPage, IdKinds } from '../wrong-volume/id-kind';
import { amazonKind, type KindBookPeople } from '../wrong-volume/kind';
import { bookKind, isbnMisfit } from '../wrong-volume/rules';
import { seriesChoiceOf } from './series-order-store';
import { N, NA } from '../title-rules';
import { japaneseText, seriesGroupKey, type LinkFacts } from './link-rules';
import {
  MEASURED_V3,
  SCORED_FIELDS,
  addScore,
  emptyScores,
  percent,
  FIELD_NAMES,
  type ScoredField,
  type Stage4Gold,
} from './score';
import { readStage4Extras, readStage4ExtrasAsync, type Stage4Extras } from './snapshot4';
import { attachMarks } from '../marks';
import {
  creditedPeople,
  decideStage4,
  ndlCandidate,
  STAGE4_RULES_VERSION,
  type Stage4Decision,
} from './stage4-rules';
import {
  ndlTitleQuery,
  parseNdlItems,
  pickNdlRecord,
  type NdlEvidence,
  type NdlVia,
} from './ndl-credits';
import {
  NATIVELY_SITEMAP,
  NDL_SPARQL,
  acceptBookmeter,
  BOOKMETER_SEARCH_KEY,
  BOOKMETER_AUTHOR_LIST_KEY,
  authorWalkGoesOn,
  bookmeterAuthor,
  bookmeterAuthorPage,
  bookmeterSearchUrl,
  bookmeterStoresUrl,
  oldBookmeterSearch,
  isbn13From10,
  ndlQuery,
  ndlReading,
  parseBookmeterSearch,
  parseBookmeterStores,
  parseNativelyBook,
  parseNativelySitemap,
  parseNdl,
  type BookmeterHit,
  type StoreIds,
} from './store-links';

/** No checked books at all: nothing to check, no fault. */
const NO_GOLD: ReturnType<typeof loadGold> = { gold: null, error: null, missing: true };

export const STAGE = 4;

/**
 * WP20g: the analysis id of a new-arrivals run's stage-4 work. The run drives this module's own
 * steps on a copy of the library's progress with this id (arrivalView), so the new books are read,
 * looked up and proposed by the same code, their proposals carry this id (the stage's own On never
 * plans them: only the arrivals' On writes them) and the library's analysis is left as it is.
 */
export const ARRIVAL_ANALYSIS_PREFIX = 'arrivals:';
export const isArrivalAnalysis = (id: string | null | undefined): boolean =>
  typeof id === 'string' && id.startsWith(ARRIVAL_ANALYSIS_PREFIX);
export const arrivalAnalysisId = (runId: number): string => `${ARRIVAL_ANALYSIS_PREFIX}${runId}`;

/**
 * The books of one library (its id the parameter) that a finished new-arrivals run left before
 * their proposals. By the index on (analysis_id, state), forced: the runs' rows only (the planner
 * took the library's 57,000 rows by the primary key, 69 ms a poll on a copy of the live database).
 */
const RUN_BOOKS_OPEN = `FROM stage4_books s INDEXED BY stage4_books_state
  WHERE s.analysis_id >= 'arrivals:' AND s.analysis_id < 'arrivals;'
    AND s.state IN ('read', 'waiting', 'ready') AND s.library_id = ?
    AND NOT EXISTS (
      SELECT 1 FROM calibre_arrival_runs r
      WHERE r.id = CAST(substr(s.analysis_id, 10) AS INTEGER) AND r.finished_at IS NULL)`;

export const REF_KIND = 'reffile';
export const ONLINE_KIND = 'online';
export const ONLINE_VERSION = 1;

export type Stage4Phase = 'read' | 'lookups' | 'final' | 'done';

export interface Stage4Progress {
  analysisId: string;
  phase: Stage4Phase;
  libraryId: string;
  startedAt: number;
  finishedAt: number | null;
  pass: 'labeled' | 'all';
  labeledIds: number[];
  cursor: number;
  readTotal: number;
  readDone: number;
  filesRead: number;
  readErrors: number;
  booksWithoutEpub: number;
  finalCursor: number;
  rulesVersion: number;
  labelsError: string | null;
  error: string | null;
  /** When the labeled books were all proposed (for the report's "time to the first gate"). */
  labeledDoneAt: number | null;
  /** The gate ran at least once (the time left keeps the labeled books' ratios meanwhile). */
  labeledCheckedOnce?: boolean;
  /** The answer time of the Natively sitemap whose pages are listed. */
  nativelyListedAt?: number | null;
  /**
   * "Amazon where needed" (2026-11-18): the one-time sweep that takes the Amazon requests queued
   * before it out of the queue (cursor per phase), so each book asks Amazon only when BookWalker
   * and RanobeDB don't settle it.
   */
  amazonSweep?: { phase: 'waiters' | 'requests' | 'books' | 'done'; cursor: string };
  /** Bookmeter asked again with its plain index (bookmeterRedoStep), once per analysis. */
  bookmeterRedo?: { phase: 'queued' | 'books' | 'done'; cursor: string; books: number };
  /** BookWalker asked once more for books its search found nothing for (bookwalkerRetryStep). */
  bookwalkerRetry?: { phase: 'books' | 'done'; cursor: string; books: number };
  /** Bookmeter asked again for books without a link (bookmeter-reask.ts), daily. */
  bookmeterReask?: ReaskProgress;
  /**
   * WP20e: Bookmeter's edition check (acceptBookmeter) applied once to an analysis that
   * accepted its matches before it existed, from the stored answers (nothing is asked again
   * unless another hit is now the match: then only its store list).
   */
  bookmeterEditions?: {
    phase: 'books' | 'done';
    cursor: string;
    changed: number;
    reopened: number;
  };
  /**
   * Series-order follow-up (2026-11-22): every finished book's Amazon, RanobeDB and BookWalker
   * picks made again from its stored search results with the fixed picker (pick.ts), once per
   * analysis. A book whose pick changed waits for the record it now needs (most are cached).
   */
  repick?: {
    phase: 'books' | 'done';
    cursor: string;
    amazon: number;
    ranobedb: number;
    bookwalker: number;
    reopened: number;
    /** REPICK_VERSION it ran at (absent: 1). */
    version?: number;
    /** Text books whose BookWalker manga edition was set aside (version 2). */
    manga?: number;
    /** Books proposed again that version 2 had marked "evidence missing" (version 3). */
    healed?: number;
    /** BookWalker pages that are not the book, set aside (version 4). */
    notBook?: number;
    /** Manga pages read again for their credits (version 4). */
    credits?: number;
  };
  /**
   * The author readings found in NDL read again from the stored answers without NDL's notes
   * ("アオキ, クニコ, トウゲイカ" -> "アオキ, クニコ"), and namesakes read differently marked
   * ambiguous (READINGS_VERSION; the live Preview of 2026-11-22).
   */
  readingNotes?: { phase: 'done'; version: number; changed: number; ambiguous: number };
  /**
   * The books held for "Too long for a folder name" proposed again with titles fitted for
   * Calibre's names (TITLE_FIT_VERSION; 2026-11-22): their hold replaced the class they had.
   */
  titleFit?: { phase: 'done'; version: number; books: number };
  /**
   * The file reads stage 4's reader got empty (REREAD_VERSION, 2026-12-02): a book whose stored read
   * has no text while the reader counts text (or has no count) is read again and proposed again.
   */
  reread?: {
    phase: 'running' | 'done';
    version: number;
    cursor: string;
    read: number;
    changed: number;
    /** When this run started and the records it has passed since (the card's bar and time left). */
    startedAt?: number;
    rows?: number;
  };
  /**
   * Rules 17's one-time pass (NDL_ROLES_VERSION, manga-ndl-roles.md): the proposed manga whose
   * stores credit everyone 「著」 asked NDL Search for their record.
   */
  ndlRoles?: { phase: 'books' | 'done'; version: number; cursor: string; asked: number };
  /**
   * The failed file reads' one-time pass (ERROR_READ_VERSION, errorReadStep): every book left
   * 'error' because its file read failed is read again where Calibre has it now; one that reads is
   * looked up like any book of the analysis.
   */
  errorRead?: ErrorReadState;
  /** The newest finished On run whose never-read books were looked for (readCutRunBooks). */
  cutRunsThrough?: number;
  /** An arrivals run's view: its failed reads were read again once (arrivalFailedReads). */
  arrivalReread?: boolean;
  /** An arrivals run's view: the text pages' pass went over its books (arrivalTextPagesPass). */
  arrivalTextPages?: boolean;
  /**
   * Text books' BOOK☆WALKER pages that are clearly another book (TEXT_PAGES_VERSION,
   * textPagesStep): set aside, the book proposed again without them.
   */
  textPages?: TextPagesState;
  /** The converted books looked up under the converter's title, listed to look up again. */
  convertedLookups?: { phase: 'done'; version: number; listed: number };
  /** Books a move brought here under the other library's analysis id, taken in (movedBooksStep). */
  movedBooks?: { phase: 'done'; version: number; taken: number };
  /** Books listed to look up again (stage4/relook.ts) read so far, before their lookups start. */
  relookOpened?: number;
  /** Books the final pass has proposed again (for its time left). */
  finalDone?: number;
  /** Each step's answers and the new requests they led to (stage4/eta.ts, the time left). */
  followUps?: FollowUps;
  /** PROPOSE_TIMES_VERSION the 'propose: book' time was measured under. */
  proposeTimesVersion?: number;
  /** Time per step (lessons 1-3: every stage times its steps from the first build). */
  times?: Record<string, StepTime>;
}

/** Wall time of one named step: total, count and the longest single run (ms). */
export interface StepTime {
  ms: number;
  n: number;
  max: number;
}

function addTime(p: Stage4Progress, name: string, ms: number): void {
  const times = (p.times ??= {});
  const t = (times[name] ??= { ms: 0, n: 0, max: 0 });
  t.ms += ms;
  t.n += 1;
  if (ms > t.max) t.max = ms;
}

async function timed<T>(p: Stage4Progress, name: string, fn: () => T | Promise<T>): Promise<T> {
  const t = performance.now();
  try {
    return await fn();
  } finally {
    addTime(p, name, performance.now() - t);
  }
}

/** The step times as one log line, the costliest first. */
export function formatTimes(times: Record<string, StepTime> | undefined): string {
  return Object.entries(times ?? {})
    .sort((a, b) => b[1].ms - a[1].ms)
    .map(([k, t]) => `${k} ${Math.round(t.ms)} ms/${t.n} (max ${Math.round(t.max)})`)
    .join(', ');
}

/** How often the step times go to the server log. */
const TIMES_LOG_MS = 10 * 60_000;

/** One book's online evidence (kind 'online'), in the reference record's shape plus the store links. */
export interface OnlineEvidence {
  v: number;
  query: { title: string; author: string; text_book: boolean };
  amazon: {
    /** Amazon was asked for this book (after BookWalker and RanobeDB, when they don't settle it). */
    asked?: boolean;
    /** BookWalker settles the book in Amazon's place (bw-standin.ts); Amazon isn't asked. */
    standin?: string;
    asin_from_title?: boolean;
    search_candidates?: [string, string][];
    picked_from_search?: boolean;
    product?: ReturnType<typeof parseAmazonDp> | null;
    gone?: boolean;
    failed?: string;
    /** Results whose product page was empty (passed over for the next one). */
    empty?: string[];
    /** The record a pick made again may replace: kept unless the new one fits the book better. */
    previous?: { product: ReturnType<typeof parseAmazonDp> | null; request: number | null };
  };
  ranobedb: {
    search_candidates?: [unknown, string][];
    book?: ReturnType<typeof rdbBook>;
    author_match?: boolean;
    series?: ReturnType<typeof rdbSeries>;
    failed?: string;
    /** The record a pick made again may replace (as amazon.previous). */
    previous?: {
      book: ReturnType<typeof rdbBook>;
      series: ReturnType<typeof rdbSeries> | null;
      author_match: boolean | null;
    };
  };
  bookwalker: {
    search_candidates?: [string, string][];
    series_candidates?: [string, string][];
    detail?: ReturnType<typeof parseBwDetail> & { url: string };
    failed?: string;
    /** The simpler query asked after the search found nothing (bookwalkerRetryQuery). */
    retried?: string;
    /** The record a pick made again may replace (as amazon.previous). */
    previous?: {
      detail: ReturnType<typeof parseBwDetail> & { url: string };
      request: number | null;
    };
    /**
     * Series and book pages set aside for a text book: their book page is manga. The next
     * search result is read instead (MANGA_TRIES at most).
     */
    rejected?: string[];
    /**
     * The page the text pages' pass set aside as another book (textPagesStep): the book's values
     * without it are held from automatic in the fields where that was measured wrong
     * (proposals.ts TEXT_ASIDE_HELD).
     */
    text_aside?: string;
    /**
     * A BOOK☆WALKER page proven another author's book of the same title (bwOtherAuthor, or the
     * page of the id Calibre holds, bwHeldOtherAuthor), with its description: a description
     * Calibre holds that is this page's text is replaced automatically by the book's own
     * (proposals.ts, the user 2026-12-15: "fix the bug automatically").
     */
    other_author?: { url: string; description: string | null; form?: PageForm };
  };
  bookmeter: {
    hits?: BookmeterHit[];
    accepted?: { id: string; reason: string } | null;
    reason?: string;
    stores?: StoreIds;
    failed?: string;
    /**
     * Bookmeter listings (2026-11-25): after a match, more of the book's listings, and the match
     * picked again over every answer (the most registered listing that is the book). Since the
     * second look (bookmeter-listings.md 8): the first author's listings, page by page while the
     * page's last listing has more registrations than the match (Bookmeter ignored the keyword of
     * the author-field search asked before). Their results merged, the pages read, or why a page
     * failed.
     */
    listing?: { hits?: BookmeterHit[]; failed?: string; pages?: number };
    /** Asked again for a book without a link (bookmeter-reask.ts). */
    reask?: BookmeterReask;
  };
  cover: {
    url: string;
    width?: number;
    height?: number;
    dhash?: string | null;
    failed?: string;
  } | null;
  /**
   * Rules 17 (manga-ndl-roles.md): a manga whose stores credit everyone 「著」 asks NDL Search for
   * its own record (by Calibre's ISBN, else by title and person, else by title), whose statement
   * of responsibility says who did what. Absent: not asked.
   */
  ndl?: NdlEvidence;
  /** Request ids of every answer used (the pages stay in the fetch cache). */
  requests: Record<string, number>;
  /** Steps still open: amazon, ranobedb, bookwalker, bookmeter, stores, cover, ndl. */
  open: string[];
}

/** The identifiers a 読書メーター listing's store list gives (proposals.ts evidenceStoreIds). */
const LISTING_STORE_KEYS = new Set([
  'isbn',
  'rakuten',
  'honto',
  'ebookjapan',
  'unext',
  'bookwalker',
]);
const storeIdMap = (stores: StoreIds | null | undefined): Record<string, string> =>
  Object.fromEntries(
    Object.entries(stores ?? {}).filter(
      (e): e is [string, string] => LISTING_STORE_KEYS.has(e[0]) && !!e[1],
    ),
  );
/** Everything the accepted listing gives: its own id and its store list's. */
const listingIdMap = (ev: OnlineEvidence): Record<string, string> => ({
  bookmeter: ev.bookmeter.accepted!.id,
  ...storeIdMap(ev.bookmeter.stores),
});

const yieldNow = () => new Promise<void>((r) => setImmediate(r));

/**
 * Gives the server back at least every SLICE_MS (lessons 3: a synchronous step blocks the reader
 * and /cleanup; one answer can take ~15 ms: decompressing and parsing a 1.3 MB page).
 */
const SLICE_MS = 30;
class Slicer {
  private at = Date.now();
  constructor(private readonly p?: Stage4Progress) {}
  async maybeYield(): Promise<void> {
    const ran = Date.now() - this.at;
    if (ran < SLICE_MS) return;
    if (this.p) addTime(this.p, 'sync slice', ran);
    await yieldNow();
    this.at = Date.now();
  }
}
const READ_CHUNK = 20;
const PLAN_CHUNK = 500;
const ANSWER_CHUNK = 200;
const PROPOSE_CHUNK = 100;
/**
 * Bumped when a proposal's cost changes: its time ('propose: book', the final pass's time left)
 * starts over (2: the per-book delete by the book index, 2026-11-20; the mean of the slow ones
 * would have kept the final pass at 8 h on the page).
 */
const PROPOSE_TIMES_VERSION = 2;
const FINAL_CHUNK = 50;
const NATIVELY_ENQUEUE_CHUNK = 2000;
/** Rows per chunk of the one-time Amazon sweep (measured on a live copy: 42 ms typical, 82 ms p90). */
const SWEEP_CHUNK = 500;

/**
 * BookWalker's second query when its search found nothing: the title up to its volume number
 * (bw-standin.ts titleStem), or null when that is the same query or too short to search.
 */
export function bookwalkerRetryQuery(title: string): string | null {
  const stem = titleStem(title);
  return stem.length >= 2 && nfkc(stem) !== nfkc(title) ? stem : null;
}
/** The waiter "library" of Natively's pages (they belong to no book). */
const NATIVELY_WAITER = 'natively';

export interface Stage4Deps {
  cleanup: Database.Database;
  /** Manga part B: the reader library this instance works on (one instance per library). */
  libraryId: string;
  main: Database.Database;
  calibreDir: string;
  cacheDir: string;
  dbDir?: string | null;
  queue: FetchQueue;
  log?: (m: string) => void;
}

export function emptyStage4Progress(libraryId: string, now = Date.now()): Stage4Progress {
  return {
    analysisId: randomUUID(),
    phase: 'read',
    libraryId,
    startedAt: now,
    finishedAt: null,
    pass: 'labeled',
    labeledIds: [],
    cursor: 0,
    readTotal: 0,
    readDone: 0,
    filesRead: 0,
    readErrors: 0,
    booksWithoutEpub: 0,
    finalCursor: 0,
    rulesVersion: STAGE4_RULES_VERSION,
    labelsError: null,
    error: null,
    labeledDoneAt: null,
    // A new analysis accepts Bookmeter's matches with the edition check from the start.
    bookmeterEditions: { phase: 'done', cursor: '', changed: 0, reopened: 0 },
    // ... and picks with the fixed picker from the start.
    repick: {
      phase: 'done',
      cursor: '',
      amazon: 0,
      ranobedb: 0,
      bookwalker: 0,
      reopened: 0,
      version: REPICK_VERSION,
    },
    readingNotes: { phase: 'done', version: READINGS_VERSION, changed: 0, ambiguous: 0 },
    titleFit: { phase: 'done', version: TITLE_FIT_VERSION, books: 0 },
    reread: { phase: 'done', version: REREAD_VERSION, cursor: '', read: 0, changed: 0 },
    ndlRoles: { phase: 'done', version: NDL_ROLES_VERSION, cursor: '', asked: 0 },
    errorRead: doneErrorRead(),
    textPages: doneTextPages(),
    convertedLookups: doneConvertedLookups(),
    movedBooks: doneMovedBooks(),
  };
}

/**
 * The earliest date a colophon prints (yyyymmdd; day 0 when only the month is printed): the
 * first edition's, as the series order uses it. Measured on the 300 sampled series: 206 of
 * 317 books without a printed number have one.
 */
export function firstColophonDate(text: string): number | null {
  const t = nfkc(text);
  let best: number | null = null;
  const add = (y: number, m: number, d: number) => {
    if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 0 || d > 31) return;
    const v = y * 10000 + m * 100 + d;
    if (best === null || v < best) best = v;
  };
  for (const m of t.matchAll(/((?:19|20)\d\d)\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*日)?/gu))
    add(Number(m[1]), Number(m[2]), Number(m[3] ?? 0));
  for (const m of t.matchAll(/((?:19|20)\d\d)[./-](\d{1,2})[./-](\d{1,2})/gu))
    add(Number(m[1]), Number(m[2]), Number(m[3]));
  return best;
}

/**
 * Whether stage 4's decided series is the book's series `name` (then the series step orders the
 * book's number): the same name, or a name merged into it (series under two names), as
 * proposals.ts keeps it (keepMerged). Read as Calibre's own, the step skipped every book of a
 * merged series and the models' bare number came back (2026-11-29: 化物語（中） 2 -> 1 after
 * 〈物語〉シリーズ was merged into 物語).
 */
export function decidedIsSeries(
  decided: string | null,
  decidedSpelled: string | null,
  name: string,
  merged: ReadonlyMap<string, ReadonlySet<string>> | null,
): boolean {
  if (!decidedSpelled) return false;
  if (N(decidedSpelled) === N(name)) return true;
  const into = merged?.get(seriesKey(name));
  return (
    !!into && (into.has(seriesKey(decidedSpelled)) || (!!decided && into.has(seriesKey(decided))))
  );
}

/**
 * A book's place in its store's full series list (changed-series measurement): Amazon's
 * 「全12冊中6番目の本」 / 「全10巻中第5巻」 on its own product page, RanobeDB's sort order of its own
 * entry. Only from records matched to this book (the caller passes nothing otherwise).
 */
export function storeListPlaces(
  amazonSeries: string,
  ranobedb: OnlineEvidence['ranobedb'] | null,
  own: string[] = [],
): NonNullable<SeriesBook['lists']> {
  const t = nfkc(amazonSeries || '');
  const m = /全\s*(\d+)\s*(?:冊|巻)中\s*(?:第\s*)?(\d+)\s*(?:番目|巻)/u.exec(t);
  const total = m ? Number(m[1]) : null;
  const pos =
    m && Number(m[2]) >= 1 && (total === null || Number(m[2]) <= total) ? Number(m[2]) : null;
  let rdb: number | null = null;
  let rdbType: string | null = null;
  const rs = ranobedb?.series as { id?: unknown; title_orig?: unknown } | null | undefined;
  const rdbList = rs ? String(rs.id ?? rs.title_orig ?? '') : null;
  const id = (ranobedb?.book as { id?: unknown } | undefined)?.id;
  if (id !== undefined && id !== null)
    for (const x of ranobedb?.series?.books ?? []) {
      const e = x as { id?: unknown; sort_order?: unknown; type?: unknown; title_orig?: unknown };
      // The list entry must be this book (るるいえあかでみっく matched entry 1, another book).
      if (
        e.id === id &&
        typeof e.sort_order === 'number' &&
        (!own.length || sameTitle(e.title_orig, own))
      ) {
        rdb = e.sort_order;
        rdbType = typeof e.type === 'string' ? e.type : null;
        break;
      }
    }
  // Amazon's list: its total and the series name after it (「全12冊中6番目の本 祠☆闘士シリーズ」).
  const amazonList =
    pos === null
      ? null
      : `${total}|${t
          .replace(m![0], '')
          .replace(/^\s*の本\s*/u, '')
          .trim()}`;
  return {
    amazon: pos,
    amazonTotal: pos === null ? null : total,
    ranobedb: rdb,
    ranobedbType: rdbType,
    amazonList,
    ranobedbList: rdb === null ? null : rdbList,
  };
}

/** The one-time passes over a finished analysis are through (they can reopen books). */
export function oneTimePassesDone(p: Stage4Progress): boolean {
  return (
    p.bookmeterEditions?.phase === 'done' &&
    p.repick?.phase === 'done' &&
    (p.repick.version ?? 1) >= REPICK_VERSION &&
    (p.readingNotes?.version ?? 0) >= READINGS_VERSION &&
    (p.titleFit?.version ?? 0) >= TITLE_FIT_VERSION &&
    // Done, not only started: the running state carries the version too, and counting it made the
    // pass stop after its first 300 records (2026-12-02, live).
    p.reread?.phase === 'done' &&
    (p.reread.version ?? 0) >= REREAD_VERSION &&
    (p.ndlRoles?.version ?? 0) >= NDL_ROLES_VERSION &&
    p.errorRead?.phase === 'done' &&
    (p.errorRead.version ?? 0) >= ERROR_READ_VERSION &&
    p.textPages?.phase === 'done' &&
    (p.textPages.version ?? 0) >= TEXT_PAGES_VERSION &&
    (p.convertedLookups?.version ?? 0) >= CONVERTED_LOOKUPS_VERSION &&
    (p.movedBooks?.version ?? 0) >= MOVED_BOOKS_VERSION
  );
}

/**
 * The converted books' one-time pass (convertedLookupsStep). 1 (2026-12-24, the user's "Yes, fix
 * the cause"): run 23 looked 226 imported picture books up under the converter's title "in" before
 * the lookups used Calibre's (2026-12-01), and every one held 「In These Words 4」's records since.
 */
export const CONVERTED_LOOKUPS_VERSION = 1;

const doneConvertedLookups = (listed = 0) =>
  ({ phase: 'done', version: CONVERTED_LOOKUPS_VERSION, listed }) as const;

/**
 * The moved books' one-time pass (movedBooksStep). 1 (2026-12-24): a move between two libraries
 * carried a book's stage-4 record along with the old library's analysis id, so the new library's
 * re-decides, which take their own analysis's books and the arrivals runs', left 371
 * manga-library books out. A move now gives the record the new library's id (move/rekey.ts); this
 * pass takes in the ones moved before.
 */
export const MOVED_BOOKS_VERSION = 1;

const doneMovedBooks = (taken = 0) =>
  ({ phase: 'done', version: MOVED_BOOKS_VERSION, taken }) as const;

/**
 * Text books' BOOK☆WALKER pages that are another book (textPagesStep). 1 (cleanup leftovers,
 * 2026-12-08): manga D2 set such pages aside for manga only; 6,804 of japanese-library's text
 * books held one the judge refuses (mostly magazines: 「週刊東洋経済」, 「DiamondWEEKLY」), and the
 * models read its credits and description. Only the pages record-judge.ts textPageNotTheBook
 * calls clearly another book are set aside: the judge alone refused 67 books' own pages.
 * 2 (cleanup leftovers' live Preview, 2026-12-08): each set-aside page is marked on the book
 * (`bookwalker.text_aside`); the books version 1 set aside before the mark existed are marked
 * from their set-aside page, read again from the fetch cache and judged as version 1 judged it.
 * 3 (2026-12-14, the user's "Both"): a page of the book's own title by another author
 * (wrong-volume/author.ts; 「視線」 by 石沢英太郎 held 永嶋恵美's) is set aside and marked the same
 * way, text book or manga: stage 4 had picked the page by its title alone.
 */
export const TEXT_PAGES_VERSION = 3;

export interface TextPagesState {
  phase: 'running' | 'done';
  version: number;
  /** The last book passed (calibre_uuid order). */
  cursor: string;
  /** Books passed, of the proposed books when the pass began. */
  done: number;
  total: number;
  /** Pages set aside (the book proposed again without them). */
  setAside: number;
  /** Pages the judge refuses that the pass keeps (they share a title or an author). */
  kept: number;
  /** Books version 1 set aside, marked from their set-aside page (version 2). */
  marked?: number;
  /** Of setAside: pages of the book's own title by another author (version 3). */
  otherAuthor?: number;
  startedAt?: number;
}

function doneTextPages(): TextPagesState {
  return {
    phase: 'done',
    version: TEXT_PAGES_VERSION,
    cursor: '',
    done: 0,
    total: 0,
    setAside: 0,
    kept: 0,
    marked: 0,
  };
}

/** Books the text pages' pass looks at a step. */
const TEXT_PAGES_CHUNK = 200;

/**
 * The failed file reads' one-time pass (errorReadStep). 1 (2026-12-03): new arrivals read their
 * books where the reader's snapshot had them right after the run's own stage-2 write had renamed
 * the folder ('file_missing': 723 books of runs 8-34), and a container.xml naming its package in
 * single quotes failed before rules 22 (16 books); neither was ever read again (the re-read pass
 * reads only reads that have a file).
 */
export const ERROR_READ_VERSION = 1;

export interface ErrorReadState {
  phase: 'running' | 'done';
  version: number;
  /** The last book passed (calibre_uuid order). */
  cursor: string;
  /** Books passed, of the books 'error' with a failed read when the pass began. */
  done: number;
  total: number;
  /** Read now and sent back to the lookups. */
  reopened: number;
  /** No longer in Calibre with an EPUB (removed, moved, its EPUB taken off). */
  gone: number;
  /** Still unreadable where Calibre has it (the reader can't open them either: a new file). */
  unreadable: number;
  startedAt?: number;
}

function doneErrorRead(): ErrorReadState {
  return {
    phase: 'done',
    version: ERROR_READ_VERSION,
    cursor: '',
    done: 0,
    total: 0,
    reopened: 0,
    gone: 0,
    unreadable: 0,
  };
}

/** Books the failed reads' pass reads a step. */
const ERROR_READ_CHUNK = 50;

/**
 * The NDL roles' one-time pass (ndlRolesStep, rules 17): every proposed book the new rule asks
 * NDL Search about gets its lookup; the analysis goes back to its lookups for their answers.
 */
export const NDL_ROLES_VERSION = 1;
/** NDL Search behind the cleanup's own lookups (priority added to the book's). */
const NDL_PRIORITY = -3;

/**
 * The empty file reads' one-time pass (rereadStep). 1 (2026-12-02): ref-epub.ts read no pages of a
 * package whose tags carry a prefix (<opf:itemref>) or whose attributes use single quotes.
 */
export const REREAD_VERSION = 1;
/** The re-read pass on the stage-4 card (rereadBar). */
export interface RereadBar {
  /** Which pass: the empty reads (rules 22) or the failed reads (ERROR_READ_VERSION). */
  kind?: 'empty' | 'failed';
  done: number;
  total: number;
  read: number;
  changed: number;
  etaSeconds: number | null;
}
/** Characters the reader counts that make an empty stored read worth reading again. */
const REREAD_TEXT_CHARS = 5000;

/** The fitted titles' one-time pass (titleFitStep). 1: titles too long fitted, not held. */
export const TITLE_FIT_VERSION = 1;

/** The stored NDL readings' one-time pass (readingNotesStep). 1: notes left out, ambiguity. */
export const READINGS_VERSION = 1;

/**
 * The fixed picker's one-time pass (repickStep). 2 (2026-11-22): a record that is the book is
 * kept, BookWalker's series lists are read whole (version 1 replaced 142 records that were right).
 * 3: the snapshot loaded first; the books version 2 marked "evidence missing" proposed again.
 * 4 (manga D2, 2026-11-28): BookWalker picks need a title close to the book's (closeTitles); a
 * stored BookWalker page that is not the book and has nothing better is set aside; a manga's own
 * page is read again (from the cache) for its credits (parseBwCredits).
 */
export const REPICK_VERSION = 4;

/** A BookWalker result that is a book page (a volume), not a series. */
const isBwBook = (c: [string, string]) => c[0].includes('/de');

/** How many manga series a text book's BookWalker lookup sets aside before it gives up. */
const MANGA_TRIES = 4;

/** A text book holding a BookWalker manga edition (record-judge.ts isMangaRecord). */
function bwMangaForText(ev: OnlineEvidence): boolean {
  const d = ev.bookwalker.detail;
  return !!d && ev.query.text_book && isMangaRecord(bwFacts(d));
}

/**
 * A BookWalker book page the book can't use: empty (a page without its title: 「現代語訳 風姿花伝」
 * kept being picked again) or a manga edition for a text book.
 */
function bwUnusable(ev: OnlineEvidence): boolean {
  const d = ev.bookwalker.detail;
  return !!d && (!d.title || bwMangaForText(ev));
}

/**
 * Sets an unusable BookWalker page aside, with its series only when the page came from that
 * series' list (a page straight from the search doesn't make the book's own series wrong:
 * 口に関するアンケート's novel series was set aside with the manga page found by the search).
 */
/** A title as stage 4 compares it with a store's, its own trailing imprint 「（新潮文庫）」 aside. */
function sameTitleKey(t: string | null | undefined): string {
  if (!t) return '';
  const imprint = /[（(【]([^）)】]+)[）)】]\s*$/u.exec(t)?.[1];
  return N(clean(t, imprint ? [imprint] : []) ?? '') ?? '';
}

function setAsideBw(ev: OnlineEvidence, seriesKey: string | null): void {
  const d = ev.bookwalker.detail!;
  const viaSeries =
    !!seriesKey && (ev.bookwalker.series_candidates ?? []).some((c) => c[0] === d.url);
  ev.bookwalker.rejected = [
    ...(ev.bookwalker.rejected ?? []),
    d.url,
    ...(viaSeries ? [seriesKey!] : []),
  ];
  delete ev.bookwalker.detail;
  if (viaSeries) delete ev.bookwalker.series_candidates;
}

/**
 * The next BookWalker search result to read after pages were set aside: only one whose title is
 * the book's (a similarity of 0.7, as RanobeDB's lookup asks; not 「週刊女性」 nor another book).
 */
function nextBw(ev: OnlineEvidence): [string, string] | null {
  if ((ev.bookwalker.rejected ?? []).length >= MANGA_TRIES * 2) return null;
  const close = closeTitles(ev.query.title, notRejected(ev, ev.bookwalker.search_candidates ?? []));
  return pickByVolume(ev.query.title, close, ev.query.text_book, isBwBook);
}

/** How many empty Amazon product pages a lookup passes over before it gives up. */
const AMAZON_EMPTY_TRIES = 3;

/** BookWalker results not set aside for this book (their book page was manga). */
function notRejected(ev: OnlineEvidence, list: [string, string][]): [string, string][] {
  const r = new Set(ev.bookwalker.rejected ?? []);
  return r.size ? list.filter((c) => !r.has(c[0])) : list;
}

function gz(v: unknown): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(v), 'utf8'));
}
function ungz<T>(b: Buffer): T {
  return JSON.parse(gunzipSync(b).toString('utf8')) as T;
}

export interface RefEvidence {
  v: number;
  path: string;
  size: number;
  mtimeMs: number;
  file: RefFile | null;
  error: string | null;
  /** The file's own cover (stage 2's facts when it read the book, else read here); null = none. */
  cover?: { width: number; height: number; dhash: string | null } | null;
}

/** Stage 3's pair answers are read again after this long, a page at a time (shared ids). */
const PAIRS_MAX_AGE_MS = 10 * 60_000;
const PAIRS_PAGE = 5000;
type PairRow = {
  id: number;
  a_uuid: string;
  b_uuid: string;
  class: string;
  rule: string | null;
  a_in_b: number | null;
  b_in_a: number | null;
};
/** Stage 3's answer for two books: one text, part of one text (kept both, shared one way), two. */
export type PairAnswer = 'same' | 'part' | 'different';
/**
 * What a stage-3 pair says of two books: one text (duplicate, both kept) or two (different, an
 * omnibus and a volume). "Never the same book" from a title's word alone (a store-bonus SS, a
 * sample), its text never measured, says nothing: a full book whose title names its bundled
 * short story is filed so (ふつつかな悪女ではございますが 2 and its copy, 141,725 characters each,
 * 2026-11-29). Both kept with the text the same only one way (under stage 3's "Same text both
 * ways from") is `part`: one copy holds the other's text and more (化物語（上） in three parts
 * inside the 講談社BOX edition's two, a collection and a story it holds; series audit R6,
 * 2026-12-03); shared ids read it as one book only when their lengths are close.
 */
export function stage3PairAnswer(
  r: { class: string; rule: string | null; a_in_b?: number | null; b_in_a?: number | null },
  bothWays = 0,
): PairAnswer | null {
  if (r.class === 'never' && (r.rule === 'bonus' || r.rule === 'sample')) return null;
  if (r.class === 'duplicate') return 'same';
  if (r.class === 'keep_both')
    return r.a_in_b != null && r.b_in_a != null && Math.min(r.a_in_b, r.b_in_a) < bothWays
      ? 'part'
      : 'same';
  return 'different';
}
function putPair(map: Map<string, PairAnswer>, r: PairRow, bothWays: number): void {
  const a = stage3PairAnswer(r, bothWays);
  if (a) map.set([r.a_uuid, r.b_uuid].sort().join('|'), a);
}

export class Stage4Analysis {
  /** Manga part B: the library this analysis works on (one instance per library). */
  get libraryId(): string {
    return this.deps.libraryId;
  }

  private snapshot: Stage2Snapshot | null = null;
  private kindsOfIds: IdKinds | null = null;
  /** Amazon and Natively ids against a book's kind of edition (wrong-volume/id-kind.ts). */
  get idKinds(): IdKinds {
    return (this.kindsOfIds ??= new IdKinds(this.db, this.deps.queue));
  }
  /**
   * Never an id whose own record is another volume of the book's series (an ISBN, openBD) or the
   * other kind of edition (an ISBN, Amazon or Natively id; wrong-volume/kind.ts), proven or not
   * proven yet. An ISBN openBD was never asked about is not judged here.
   */
  refusesId(libraryId: string, book: Stage2Book): (key: string, value: string) => boolean {
    const series = this.extras?.get(book.calibreId)?.series ?? null;
    let who: KindBookPeople | null = null;
    const whoOf = () => (who ??= this.kindOfBook(libraryId, book));
    return (key, v) => {
      if (key === 'isbn') {
        const r = openbdRecord(this.db, v);
        if (!r) return false;
        const w = whoOf();
        const j = isbnMisfit(
          {
            title: book.title,
            series,
            tags: book.tags ?? [],
            chars: readerChars(this.deps.main, libraryId, book.uuid),
            authors: w.authors,
            illustrators: w.illustrators,
          },
          r,
        );
        return j.verdict === 'wrong' || j.unproven;
      }
      if (key !== 'amazon_jp' && key !== 'natively') return false;
      return this.idKinds.refuses(whoOf(), key, v);
    };
  }

  /** The book's kind of edition and people, as the kind rule reads them (null kind: not known). */
  kindOfBook(libraryId: string, book: Stage2Book): KindBookPeople {
    return {
      kind: bookKind(book.tags ?? [], readerChars(this.deps.main, libraryId, book.uuid)),
      authors: book.authors,
      illustrators: book.illustrators ?? [],
    };
  }
  private extras: Map<number, Stage4Extras> | null = null;
  private snapshotFor: string | null = null;
  private snapshotMtime = 0;
  private byUuid: Map<string, Stage2Book> | null = null;
  /** The library the loaded snapshot is of (stage 4's own writes are looked up in it). */
  private snapshotLibrary: string | null = null;
  private writesStmt: Database.Statement | null = null;
  private readPacer: Pacer | null = null;
  private readPacerBps = -1;
  private readonly log: (m: string) => void;
  private timesLoggedAt = Date.now();
  private withEpubCache: Stage2Book[] | null = null;
  /** WP20g: where an arrival view's progress is saved (the run's own progress), never stage 4's row. */
  private arrivalSink: ((p: Stage4Progress) => void) | null = null;

  constructor(private readonly deps: Stage4Deps) {
    this.log = deps.log ?? (() => {});
  }

  /** WP20g: the arrivals run that holds an arrival view's progress. */
  setArrivalSink(sink: ((p: Stage4Progress) => void) | null): void {
    this.arrivalSink = sink;
  }

  /**
   * WP20g: a new-arrivals run's view of the library's stage-4 progress: the same library, sources
   * and one-time passes (all through), its own analysis id, no labeled books (the gate is the
   * library's, scored on the labeled books), starting at the lookups. Saved by the run.
   */
  arrivalView(base: Stage4Progress, runId: number, now = Date.now()): Stage4Progress {
    const done = { phase: 'done' as const, cursor: '' };
    return {
      ...structuredClone(base),
      analysisId: arrivalAnalysisId(runId),
      phase: 'lookups',
      startedAt: now,
      finishedAt: null,
      pass: 'all',
      labeledIds: [],
      labeledDoneAt: now,
      labeledCheckedOnce: true,
      cursor: 0,
      readTotal: 0,
      readDone: 0,
      filesRead: 0,
      readErrors: 0,
      finalCursor: 0,
      finalDone: 0,
      error: null,
      times: {},
      amazonSweep: base.amazonSweep?.phase === 'done' ? base.amazonSweep : { ...done },
      bookmeterRedo:
        base.bookmeterRedo?.phase === 'done' ? base.bookmeterRedo : { ...done, books: 0 },
      bookwalkerRetry:
        base.bookwalkerRetry?.phase === 'done' ? base.bookwalkerRetry : { ...done, books: 0 },
      bookmeterEditions: { phase: 'done', cursor: '', changed: 0, reopened: 0 },
      repick: {
        phase: 'done',
        cursor: '',
        amazon: 0,
        ranobedb: 0,
        bookwalker: 0,
        reopened: 0,
        version: REPICK_VERSION,
      },
      // An arrival view asks NDL in its own lookups (afterCore).
      ndlRoles: { phase: 'done', version: NDL_ROLES_VERSION, cursor: '', asked: 0 },
      reread: { phase: 'done', version: REREAD_VERSION, cursor: '', read: 0, changed: 0 },
      errorRead: doneErrorRead(),
      textPages: doneTextPages(),
      convertedLookups: doneConvertedLookups(),
      movedBooks: doneMovedBooks(),
    } as Stage4Progress;
  }

  /**
   * WP20g: reads the given books (as readStep does) into an arrival view; their stage4_books rows
   * carry the view's analysis id. Returns how many were read or reused.
   */
  async arrivalRead(
    p: Stage4Progress,
    uuids: string[],
    shouldStop: () => boolean,
    onBook?: (done: number, total: number) => void,
  ): Promise<number> {
    if (!isArrivalAnalysis(p.analysisId)) throw new Error('Not an arrivals run');
    this.loadSnapshot(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    let n = 0;
    for (const uuid of uuids) {
      if (shouldStop()) break;
      const book = this.book(uuid);
      if (!book?.filePath) continue;
      const { ev, read } = await this.readBook(p, libDir, p.libraryId, book);
      p.readDone += 1;
      p.readTotal = Math.max(p.readTotal, p.readDone);
      if (read) p.filesRead += 1;
      if (ev?.error) p.readErrors += 1;
      this.db
        .prepare(
          `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
             analysis_id = excluded.analysis_id, labeled = 0, state = excluded.state,
             updated_at = excluded.updated_at`,
        )
        .run(
          p.libraryId,
          uuid,
          book.calibreId,
          p.analysisId,
          ev?.file ? 'read' : 'error',
          Date.now(),
        );
      n++;
      onBook?.(n, uuids.length);
    }
    this.save(p);
    return n;
  }

  /**
   * WP20g: one round of an arrival view's lookups (the same lookupStep: plan, answers, proposals,
   * Natively, readings); then the final pass for its books. Returns true when its books are done.
   */
  async arrivalStep(p: Stage4Progress): Promise<boolean> {
    if (!isArrivalAnalysis(p.analysisId)) throw new Error('Not an arrivals run');
    if (p.phase === 'lookups') await this.lookupStep(p);
    if (p.phase === 'final') await this.finalStep(p);
    // One pipeline P4: what the library's one-time passes do for its books, for the run's own,
    // once each: a book whose file could not be read is read again (it goes back to the lookups),
    // then the text pages' pass over the run's proposed books.
    if (p.phase === 'done' && !p.error && !p.arrivalReread) {
      p.arrivalReread = true;
      await this.arrivalFailedReads(p);
    }
    if (p.phase === 'done' && !p.error && !p.arrivalTextPages) {
      p.arrivalTextPages = true;
      await this.arrivalTextPagesPass(p);
    }
    this.save(p);
    return p.phase === 'done';
  }

  /**
   * The run's books left 'error' by a failed file read, read again where the snapshot has them
   * now (as errorReadStep reads the library's): a read that failed while the file was busy or
   * moving. One that reads goes back to the run's lookups. Returns how many.
   */
  private async arrivalFailedReads(p: Stage4Progress): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM stage4_books WHERE analysis_id = ? AND state = 'error' ORDER BY calibre_uuid`,
      )
      .all(p.analysisId) as { calibre_uuid: string }[];
    const failed = rows.filter((r) => {
      const ref = this.loadRef(p.libraryId, r.calibre_uuid);
      return !!ref && !ref.file;
    });
    if (!failed.length) return 0;
    await this.loadSnapshotAsync(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    let n = 0;
    for (const r of failed) {
      const book = this.book(r.calibre_uuid);
      if (!book?.filePath) continue;
      const { ev } = await this.readBook(p, libDir, p.libraryId, book, true);
      if (!ev?.file) continue;
      this.db
        .prepare(
          `UPDATE stage4_books SET calibre_id = ?, state = 'read', error = NULL, updated_at = ?
           WHERE library_id = ? AND calibre_uuid = ?`,
        )
        .run(book.calibreId, Date.now(), p.libraryId, r.calibre_uuid);
      n++;
    }
    if (n) {
      this.log(
        `New arrivals, stage 4: ${n} of ${failed.length} files that could not be read were read now`,
      );
      p.phase = 'lookups';
      p.finishedAt = null;
    }
    return n;
  }

  /** The text pages' pass (textPagesBook) over the run's proposed books. */
  private async arrivalTextPagesPass(p: Stage4Progress): Promise<void> {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid FROM stage4_books WHERE analysis_id = ? AND state = 'proposed' ORDER BY calibre_uuid`,
      )
      .all(p.analysisId) as { calibre_uuid: string }[];
    if (!rows.length) return;
    this.loadSnapshot(p.libraryId);
    const st: TextPagesState = { ...doneTextPages(), total: rows.length };
    const mangaLibrary = isMangaLibrary(this.db, p.libraryId);
    const minShared = getSettings(this.db).checks.textPageMinShared;
    const slicer = new Slicer(p);
    for (const r of rows) {
      await slicer.maybeYield();
      st.done++;
      await this.textPagesBook(p, r.calibre_uuid, st, mangaLibrary, minShared);
    }
    if (st.setAside || st.otherAuthor)
      this.log(
        `New arrivals, stage 4: ${st.setAside} BOOK☆WALKER pages that are another book set aside (another author's book of the same title: ${st.otherAuthor ?? 0})`,
      );
  }

  /** WP20g: the arrival view's books by state (for the run's bar). */
  arrivalCounts(p: Stage4Progress): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare(`SELECT state, COUNT(*) AS n FROM stage4_books WHERE analysis_id = ? GROUP BY state`)
      .all(p.analysisId) as { state: string; n: number }[])
      out[r.state] = r.n;
    return out;
  }

  private get db(): Database.Database {
    return this.deps.cleanup;
  }

  progress(): Stage4Progress | null {
    const p = getStage(this.db, this.deps.libraryId, STAGE).progress as unknown as Stage4Progress;
    return p && typeof p.analysisId === 'string' ? p : null;
  }

  private save(p: Stage4Progress, state?: string): void {
    // WP20g: an arrivals run's view is its own: never written over the library's progress.
    if (isArrivalAnalysis(p.analysisId)) {
      this.arrivalSink?.(p);
      return;
    }
    updateStage(this.db, this.deps.libraryId, STAGE, {
      progress: p as unknown as Record<string, unknown>,
      ...(state ? { state } : {}),
    });
  }

  restart(libraryId: string): Stage4Progress {
    const p = emptyStage4Progress(libraryId);
    this.invalidate();
    // Lookups of an earlier analysis are kept (their answers are cached); the books start over.
    // Manga part B: this library's waiters only (another library's analysis keeps its own).
    this.db
      .prepare('DELETE FROM fetch_waiters WHERE library_id IN (?, ?)')
      .run(libraryId, reaskWaiterLibrary(libraryId));
    this.db.prepare('DELETE FROM stage4_books WHERE library_id = ?').run(libraryId);
    this.save(p, 'analysing');
    return p;
  }

  invalidate(): void {
    this.snapshot = null;
    this.extras = null;
    this.byUuid = null;
  }

  referenceFile(): string | null {
    const s = getSettings(this.db).gate.labeledBooksFile;
    if (s) return s;
    return this.deps.dbDir ? defaultReferenceFile(this.deps.dbDir) : null;
  }

  /**
   * gold800's labels with the manga labels (manga D2, manga-labels.json; gate ids `m<id>`), and
   * each labeled book's Calibre id in this library now.
   */
  allLabels(
    libraryId: string,
    gold: Record<string, Stage4Gold>,
  ): { gold: Record<string, Stage4Gold>; mapped: Map<string, number> } {
    const mapped = mapLabeledIds(this.db, libraryId, Object.keys(gold));
    const all: Record<string, Stage4Gold> = { ...gold };
    const { labels } = loadMangaLabels(
      mangaLabelsFile(getSettings(this.db), this.deps.dbDir ?? undefined),
    );
    if (labels) {
      for (const [gid, id] of mapMangaLabels(this.db, libraryId, Object.keys(labels.books)))
        mapped.set(gid, id);
      for (const [id, l] of Object.entries(labels.books)) all[`${MANGA_GID_PREFIX}${id}`] = l;
    }
    return { gold: all, mapped };
  }

  private libraryDir(libraryId: string): string {
    const lib = getLibrary(this.deps.main, libraryId);
    if (!lib) throw new Error('The chosen library is not in the reader any more');
    return path.join(this.deps.calibreDir, lib.folder);
  }

  /** The reader's metadata.db snapshot, read again whenever the indexer made a new one. */
  loadSnapshot(libraryId: string): Stage2Snapshot {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    let mtime = 0;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      mtime = 0;
    }
    if (this.snapshot && this.snapshotFor === file && this.snapshotMtime === mtime)
      return this.snapshot;
    const t = performance.now();
    return this.installSnapshot(
      libraryId,
      file,
      mtime,
      readStage2Snapshot(file),
      readStage4Extras(file),
      t,
    );
  }

  private installSnapshot(
    libraryId: string,
    file: string,
    mtime: number,
    snap: Stage2Snapshot,
    extras: Map<number, Stage4Extras>,
    t: number,
  ): Stage2Snapshot {
    this.snapshotMtime = mtime;
    this.withEpubCache = null;
    this.snapshot = snap;
    // The Google run's marks stage 5 removed from Calibre still count for the rules (WP20f).
    attachMarks(this.db, libraryId, this.snapshot.books.values());
    this.extras = extras;
    this.byUuid = new Map([...this.snapshot.books.values()].map((b) => [b.uuid, b]));
    this.snapshotFor = file;
    this.snapshotLibrary = libraryId;
    const p = this.progress();
    if (p) addTime(p, 'snapshot load', performance.now() - t);
    return this.snapshot;
  }

  /** The read in progress by loadSnapshotAsync (one per file version). */
  private snapshotLoading: { file: string; mtime: number; done: Promise<Stage2Snapshot> } | null =
    null;

  /**
   * The same snapshot, read a slice at a time with turns of the event loop between slices (the
   * server's stalls, part 7, 2026-11-30: the series-pairs pass asked for the snapshot's version
   * after every index, which read it whole, 2.7 s on the loaded NAS). A synchronous load that
   * finished meanwhile is kept.
   */
  async loadSnapshotAsync(libraryId: string): Promise<Stage2Snapshot> {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    let mtime = 0;
    try {
      mtime = fs.statSync(file).mtimeMs;
    } catch {
      mtime = 0;
    }
    if (this.snapshot && this.snapshotFor === file && this.snapshotMtime === mtime)
      return this.snapshot;
    const busy = this.snapshotLoading;
    if (busy && busy.file === file && busy.mtime === mtime) return busy.done;
    const done = (async () => {
      const t = performance.now();
      const snap = await readStage2SnapshotAsync(file);
      const extras = await readStage4ExtrasAsync(file);
      if (this.snapshot && this.snapshotFor === file && this.snapshotMtime === mtime)
        return this.snapshot;
      return this.installSnapshot(libraryId, file, mtime, snap, extras, t);
    })();
    const loading = { file, mtime, done };
    this.snapshotLoading = loading;
    try {
      return await done;
    } finally {
      if (this.snapshotLoading === loading) this.snapshotLoading = null;
    }
  }

  /**
   * loadSnapshotAsync for a list that then answers at once from loadSnapshot: a snapshot the
   * indexer replaced during the read is read again.
   */
  async snapshotReady(libraryId: string): Promise<void> {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    for (let i = 0; i < 3; i++) {
      if (
        this.snapshot &&
        this.snapshotFor === file &&
        this.snapshotMtime === fs.statSync(file).mtimeMs
      )
        return;
      await this.loadSnapshotAsync(libraryId);
    }
  }

  /** One unit of work; true when finished (or failed). Never throws. */
  async step(shouldStop: () => boolean): Promise<boolean> {
    let p = this.progress();
    if (p && p.phase === 'done' && !p.error && !oneTimePassesDone(p)) {
      if (p.bookmeterEditions?.phase !== 'done') await this.bookmeterEditionsStep(p);
      else if (p.repick?.phase !== 'done' || (p.repick.version ?? 1) < REPICK_VERSION)
        await this.repickStep(p);
      else if ((p.readingNotes?.version ?? 0) < READINGS_VERSION) this.readingNotesStep(p);
      else if ((p.titleFit?.version ?? 0) < TITLE_FIT_VERSION) await this.titleFitStep(p);
      else if (p.reread?.phase !== 'done' || (p.reread.version ?? 0) < REREAD_VERSION)
        await this.rereadStep(p);
      else if ((p.ndlRoles?.version ?? 0) < NDL_ROLES_VERSION) await this.ndlRolesStep(p);
      else if (p.errorRead?.phase !== 'done' || (p.errorRead.version ?? 0) < ERROR_READ_VERSION)
        await this.errorReadStep(p);
      else if (p.textPages?.phase !== 'done' || (p.textPages.version ?? 0) < TEXT_PAGES_VERSION)
        await this.textPagesStep(p);
      else if ((p.convertedLookups?.version ?? 0) < CONVERTED_LOOKUPS_VERSION)
        this.convertedLookupsStep(p);
      else this.movedBooksStep(p);
      this.save(p, p.phase === 'done' ? 'ready' : 'analysing');
      return p.phase === 'done' && oneTimePassesDone(p);
    }
    if (p && p.phase === 'done' && !p.error && this.relookPending(p.libraryId)) {
      await this.relookStep(p);
      this.save(p, p.phase === 'done' ? 'ready' : 'analysing');
      return p.phase === 'done';
    }
    if (p && p.phase === 'done' && !p.error && oneTimePassesDone(p) && this.failedReadsMoved(p)) {
      // Read again by the failed reads' pass (it reads every failed read, a few dozen).
      p.errorRead = undefined;
      this.save(p, 'analysing');
      return false;
    }
    if (p && p.phase === 'done' && !p.error && (await this.readCutRunBooks(p))) {
      this.save(p, 'analysing');
      return false;
    }
    if (p && p.phase === 'done' && !p.error && this.adoptRunBooks(p)) {
      this.save(p, 'analysing');
      return false;
    }
    if (p && p.phase === 'done' && !p.error && this.reaskPending(p)) {
      await this.reaskStep(p);
      this.save(p, 'ready');
      return !this.reaskPending(p);
    }
    if (!p || p.phase === 'done') return true;
    try {
      const q = p;
      if (q.proposeTimesVersion !== PROPOSE_TIMES_VERSION) {
        if (q.times) delete q.times['propose: book'];
        q.proposeTimesVersion = PROPOSE_TIMES_VERSION;
      }
      if (q.phase === 'read') {
        const r = await timed(q, 'read', () => this.readStep(q, shouldStop));
        // Books already read start their lookups while the rest of the library is read.
        await timed(r, 'lookups', () => this.lookupStep(r));
        p = r;
      } else if (q.phase === 'lookups') {
        p = await timed(q, 'lookups', () => this.lookupStep(q));
      } else if (q.phase === 'final') {
        p = await timed(q, 'final', () => this.finalStep(q));
      }
      if (Date.now() - this.timesLoggedAt >= TIMES_LOG_MS) {
        this.timesLoggedAt = Date.now();
        this.log(`stage 4 timing: ${formatTimes(p.times)}`);
      }
      this.save(p, p.phase === 'done' ? (p.error ? 'failed' : 'ready') : 'analysing');
      return p.phase === 'done';
    } catch (err) {
      p.error = (err as Error).message ?? String(err);
      p.phase = 'done';
      p.finishedAt = Date.now();
      this.save(p, 'failed');
      this.log(`stage 4 analysis failed: ${p.error}`);
      return true;
    }
  }

  // ------------------------------------------------------------ read

  private pacer(): Pacer {
    const bps = getSettings(this.db).pacing.readMbPerSecond * 1024 * 1024;
    if (!this.readPacer || this.readPacerBps !== bps) {
      this.readPacer = new Pacer(bps);
      this.readPacerBps = bps;
    }
    return this.readPacer;
  }

  loadRef(libraryId: string, uuid: string): RefEvidence | null {
    const r = this.db
      .prepare(
        'SELECT data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ? AND kind = ?',
      )
      .get(libraryId, uuid, REF_KIND) as { data: Buffer } | undefined;
    if (!r) return null;
    try {
      const ev = ungz<RefEvidence>(r.data);
      // A converted book's file title and people are calibre's placeholder (manga part C), and
      // a formats-pass conversion without source metadata also its language and generated
      // cover (converted-books.ts).
      const kind = ev.file ? convertedKindOf(this.db, uuid) : null;
      if (!ev.file || !kind) return ev;
      return {
        ...ev,
        file: blankRefFile(ev.file, kind),
        ...(kind === 'placeholder' ? { cover: null } : {}),
      };
    } catch {
      return null;
    }
  }

  private saveEvidence(libraryId: string, uuid: string, kind: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO evidence_records (library_id, calibre_uuid, kind, version, data, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(library_id, calibre_uuid, kind) DO UPDATE SET version = excluded.version,
           data = excluded.data, created_at = excluded.created_at`,
      )
      .run(libraryId, uuid, kind, ONLINE_VERSION, gz(value), Date.now());
  }

  loadOnline(libraryId: string, uuid: string): OnlineEvidence | null {
    const r = this.db
      .prepare(
        'SELECT data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ? AND kind = ?',
      )
      .get(libraryId, uuid, ONLINE_KIND) as { data: Buffer } | undefined;
    return r ? ungz<OnlineEvidence>(r.data) : null;
  }

  private async readBook(
    p: Stage4Progress,
    libDir: string,
    libraryId: string,
    book: Stage2Book,
    force = false,
  ): Promise<{ ev: RefEvidence | null; read: boolean }> {
    if (!book.filePath) return { ev: null, read: false };
    const epub = resolveInside(libDir, book.filePath);
    const st = await statFile(epub);
    const old = this.loadRef(libraryId, book.uuid);
    if (
      !force &&
      old &&
      st &&
      old.path === book.filePath &&
      old.size === st.size &&
      old.mtimeMs === st.mtimeMs
    ) {
      return { ev: old, read: false };
    }
    const counted = { bytes: 0 };
    let file: RefFile | null = null;
    let error: string | null = st ? null : 'file_missing';
    let cover: RefEvidence['cover'] = null;
    if (st) {
      try {
        file = await timed(p, 'read: EPUB text', () => readRefEpub(epub, counted));
      } catch (err) {
        error = `read: ${String((err as Error).message ?? err).slice(0, 300)}`;
      }
      const s2 = loadFileEvidence(this.db, libraryId, book.uuid);
      const same =
        s2 && s2.path === book.filePath && s2.size === st.size && s2.mtimeMs === st.mtimeMs;
      let fc = same ? (s2.file?.cover ?? null) : null;
      if (!same && file) {
        try {
          fc = (
            await timed(p, 'read: cover', () => readFileMetadata(epub, { text: false, counted }))
          ).cover;
        } catch {
          fc = null;
        }
      }
      cover = fc ? { width: fc.width, height: fc.height, dhash: fc.dhash } : null;
      await timed(p, 'read: pace wait', () => this.pacer().take(counted.bytes));
    }
    const ev: RefEvidence = {
      v: 1,
      path: book.filePath,
      size: st?.size ?? 0,
      mtimeMs: st?.mtimeMs ?? 0,
      file,
      error,
      cover,
    };
    this.saveEvidence(libraryId, book.uuid, REF_KIND, ev);
    return { ev, read: true };
  }

  private async readStep(p: Stage4Progress, shouldStop: () => boolean): Promise<Stage4Progress> {
    const snap = this.loadSnapshot(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    const withEpub = (this.withEpubCache ??= [...snap.books.values()].filter(
      (b) => b.filePath !== null,
    ));
    p.readTotal = withEpub.length;
    p.booksWithoutEpub = snap.books.size - withEpub.length;
    if (p.pass === 'labeled' && p.labeledIds.length === 0 && p.cursor === 0) {
      const file = this.referenceFile();
      const { gold, error, missing } = file ? loadGold(file) : NO_GOLD;
      p.labelsError = missing ? null : error;
      if (gold) {
        const { mapped } = this.allLabels(p.libraryId, gold as Record<string, Stage4Gold>);
        p.labeledIds = [...new Set([...mapped.values()])]
          .filter((id) => snap.books.get(id)?.filePath)
          .sort((a, b) => a - b);
      }
    }
    const ids =
      p.pass === 'labeled'
        ? p.labeledIds.filter((id) => id > p.cursor).slice(0, READ_CHUNK)
        : withEpub
            .map((b) => b.calibreId)
            .filter((id) => id > p.cursor)
            .slice(0, READ_CHUNK);
    if (ids.length === 0) {
      if (p.pass === 'labeled') {
        p.pass = 'all';
        p.cursor = 0;
        return p;
      }
      p.phase = 'lookups';
      return p;
    }
    const labeled = new Set(p.labeledIds);
    for (const id of ids) {
      if (shouldStop()) break;
      const book = snap.books.get(id)!;
      // The labeled books are read in the first pass and skipped (already planned) in the second.
      if (p.pass === 'all' && labeled.has(id)) {
        // Read (and counted) in the first pass: not counted again.
        p.cursor = id;
        continue;
      }
      const { ev, read } = await timed(p, 'read: book', () =>
        this.readBook(p, libDir, p.libraryId, book),
      );
      this.db.transaction(() => {
        p.cursor = id;
        p.readDone += 1;
        if (read) p.filesRead += 1;
        if (ev?.error) p.readErrors += 1;
        this.db
          .prepare(
            `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
               analysis_id = excluded.analysis_id, labeled = excluded.labeled, state = excluded.state,
               updated_at = excluded.updated_at`,
          )
          .run(
            p.libraryId,
            book.uuid,
            id,
            p.analysisId,
            labeled.has(id) ? 1 : 0,
            ev?.file ? 'read' : 'error',
            Date.now(),
          );
        this.save(p);
      })();
    }
    await yieldNow();
    return p;
  }

  // ------------------------------------------------------------ lookups

  private book(uuid: string): Stage2Book | null {
    return this.byUuid?.get(uuid) ?? null;
  }

  /** Calibre's title now, from the snapshot (the series step's rules-25 check). */
  calibreTitle(p: Stage4Progress, uuid: string): string | null {
    this.loadSnapshot(p.libraryId);
    return this.book(uuid)?.title ?? null;
  }

  /**
   * Calibre's series now for every book of the library, from the snapshot (rules 34's number
   * collisions, series-collisions.ts).
   */
  calibreSeriesAll(
    p: Stage4Progress,
  ): Map<string, { title: string; name: string | null; index: number | null }> {
    const snap = this.loadSnapshot(p.libraryId);
    const extras = this.extras;
    const out = new Map<string, { title: string; name: string | null; index: number | null }>();
    for (const b of snap.books.values()) {
      const ex = extras?.get(b.calibreId);
      const name = ex?.series ?? null;
      out.set(b.uuid, { title: b.title, name, index: name ? (ex?.seriesIndex ?? null) : null });
    }
    return out;
  }

  private record(book: Stage2Book, ref: RefFile, ev: OnlineEvidence): RefRecord {
    const r = this.baseRecord(book, ref, ev);
    // BookWalker settles the book: the rules read its page in Amazon's place.
    if (ev.amazon.standin === STANDIN) r.amazon = bwAsAmazon(r) ?? {};
    return r;
  }

  /** Stage 4's own writes of a book's title and authors, not undone, oldest first. */
  private stage4Writes(uuid: string): Stage4Write[] {
    if (!this.snapshotLibrary) return [];
    // One book by field_undo_book (library, uuid, field): 0.02 ms at the live size; reading
    // every book's at once scanned all 405,601 undo rows (614 ms in one block).
    this.writesStmt ??= this.db.prepare(
      `SELECT f.field, f.old_json, f.new_json FROM field_undo f JOIN batches b ON b.id = f.batch_id
       WHERE f.library_id = ? AND f.calibre_uuid = ? AND f.field IN ('title', 'authors')
         AND f.restored_at IS NULL AND b.stage = 4
       ORDER BY f.created_at, f.rowid`,
    );
    return this.writesStmt.all(this.snapshotLibrary, uuid) as Stage4Write[];
  }

  private baseRecord(book: Stage2Book, ref: RefFile, ev: OnlineEvidence): RefRecord {
    // Calibre's title and authors as stage 4 found them, never its own writes read back.
    const cal = calibreAsFound(book, this.stage4Writes(book.uuid));
    return {
      calibre: {
        cal_title: cal.title,
        cal_authors: cal.authors.join('&'),
        cal_tags: book.tags.join('|'),
        has_cover: book.hasCover ? 1 : 0,
      },
      file: ref,
      amazon: { ...ev.amazon } as RefRecord['amazon'],
      ranobedb: { ...ev.ranobedb } as RefRecord['ranobedb'],
      bookwalker: (bwMangaForText(ev)
        ? { ...ev.bookwalker, detail: undefined, series_candidates: undefined }
        : { ...ev.bookwalker }) as RefRecord['bookwalker'],
      ndl: ev.ndl ?? null,
    };
  }

  /** Starts a book's lookups (as ref4 asked them). */
  private plan(p: Stage4Progress, book: Stage2Book, ref: RefFile, labeled: boolean): void {
    const q = this.deps.queue;
    const prio = labeled ? LABELED_PRIORITY : 0;
    const title = queryTitle(ref.opf_title || book.title);
    let author = ((ref.creators ?? [])[0]?.name ?? '').replace(/[\s\u3000]/g, '');
    if (author.toLowerCase() === 'unknown') author = '';
    const ev: OnlineEvidence = {
      v: ONLINE_VERSION,
      query: { title, author, text_book: (ref.chars ?? 0) >= TEXT_BOOK_CHARS },
      amazon: {},
      ranobedb: {},
      bookwalker: {},
      bookmeter: {},
      cover: null,
      requests: {},
      open: ['amazon', 'ranobedb', 'bookwalker', 'bookmeter'],
    };
    const w = (step: string) => ({ libraryId: p.libraryId, uuid: book.uuid, step });
    // Amazon is asked only once BookWalker and RanobeDB have answered and don't settle the book
    // (decideAmazon): Amazon allows this address ~3,600-4,000 requests a day.
    ev.requests['ranobedb-search'] = q.enqueue(
      {
        site: 'ranobedb',
        key: `search:${title}`,
        url: `https://ranobedb.org/api/v0/books?q=${pyQuote(title)}&limit=8`,
        priority: prio,
      },
      w('ranobedb-search'),
    ).id;
    ev.requests['bookwalker-search'] = q.enqueue(
      {
        site: 'bookwalker',
        key: `search:${title}`,
        url: `https://bookwalker.jp/search/?word=${pyQuote(title)}`,
        priority: prio,
      },
      w('bookwalker-search'),
    ).id;
    ev.requests['bookmeter-search'] = q.enqueue(
      {
        site: 'bookmeter',
        key: `${BOOKMETER_SEARCH_KEY}${title}`,
        url: bookmeterSearchUrl(title),
        accept: 'text/html, */*; q=0.01',
        priority: prio,
      },
      w('bookmeter-search'),
    ).id;
    this.db.transaction(() => {
      this.saveEvidence(p.libraryId, book.uuid, ONLINE_KIND, ev);
      this.db
        .prepare(
          `UPDATE stage4_books SET state = 'waiting', pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
        )
        .run(ev.open.length, Date.now(), p.libraryId, book.uuid);
    })();
  }

  /** True while the book's Amazon step waits for the decision (not asked, not settled). */
  private amazonPending(libraryId: string, uuid: string, ev: OnlineEvidence): boolean {
    if (!ev.open.includes('amazon') || ev.amazon.asked || ev.amazon.standin) return false;
    return !this.db
      .prepare(
        `SELECT 1 FROM fetch_waiters WHERE library_id = ? AND calibre_uuid = ?
         AND step IN ('amazon-search', 'amazon-dp') LIMIT 1`,
      )
      .get(libraryId, uuid);
  }

  /**
   * Once BookWalker and RanobeDB have answered: BookWalker settles the book (bw-standin.ts), or
   * Amazon is asked as before. A book whose file cover is small or missing always asks Amazon
   * (covers are replaced only from Amazon's picture). True when the evidence changed.
   */
  private decideAmazon(
    p: Stage4Progress,
    book: Stage2Book,
    ref: RefFile,
    ev: OnlineEvidence,
    labeled: boolean,
  ): boolean {
    if (ev.open.includes('bookwalker') || ev.open.includes('ranobedb')) return false;
    // Not while the sweep still clears old Amazon requests (it would clear this book's new one);
    // its pass over every book decides the books that waited meanwhile.
    const sweep = p.amazonSweep?.phase;
    if (sweep === 'waiters' || sweep === 'requests') return false;
    if (!this.amazonPending(p.libraryId, book.uuid, ev)) return false;
    const fc = this.loadRef(p.libraryId, book.uuid)?.cover ?? null;
    const side = fc ? Math.max(fc.width, fc.height) : null;
    const coverOk = side !== null && side >= getSettings(this.db).fetch.smallCoverPx;
    if (coverOk && bwSettles(this.baseRecord(book, ref, ev))) {
      ev.amazon.standin = STANDIN;
      ev.open = ev.open.filter((x) => x !== 'amazon');
      return true;
    }
    this.askAmazon(p, book, ref, ev, labeled);
    return true;
  }

  /** Asks Amazon where the book's Amazon lookup stands: the product page of its ASIN or pick, else the Kindle search. */
  private askAmazon(
    p: Stage4Progress,
    book: Stage2Book,
    ref: RefFile,
    ev: OnlineEvidence,
    labeled: boolean,
  ): void {
    const q = this.deps.queue;
    const prio = labeled ? LABELED_PRIORITY : 0;
    const w = (step: string) => ({ libraryId: p.libraryId, uuid: book.uuid, step });
    ev.amazon.asked = true;
    if (ev.amazon.picked_from_search && ev.amazon.search_candidates) {
      // The search was answered before the sweep: its pick's product page.
      const pick = pickByVolume(
        ev.query.title,
        ev.amazon.search_candidates.slice(0, 6),
        ev.query.text_book,
      );
      if (!pick) {
        ev.open = ev.open.filter((x) => x !== 'amazon');
        return;
      }
      ev.requests['amazon-dp'] = q.enqueue(
        {
          site: 'amazon-dp',
          key: pick[0],
          url: `https://www.amazon.co.jp/dp/${pick[0]}`,
          priority: prio,
        },
        w('amazon-dp'),
      ).id;
      return;
    }
    let asin = ref.asin;
    if (!asin) {
      const m = ASIN_RE.exec(nfkc(`${ref.opf_title || ''} ${book.title}`));
      if (m) {
        asin = m[0];
        ev.amazon.asin_from_title = true;
      }
    }
    if (asin) {
      ev.requests['amazon-dp'] = q.enqueue(
        {
          site: 'amazon-dp',
          key: asin,
          url: `https://www.amazon.co.jp/dp/${asin}`,
          priority: prio,
        },
        w('amazon-dp'),
      ).id;
    } else {
      const k = `${ev.query.title} ${ev.query.author}`.trim();
      ev.requests['amazon-search'] = q.enqueue(
        {
          site: 'amazon-search',
          key: k,
          url: `https://www.amazon.co.jp/s?k=${pyQuote(k)}&i=digital-text`,
          priority: prio,
        },
        w('amazon-search'),
      ).id;
    }
  }

  /**
   * The one-time sweep after "Amazon where needed" came in (chunked, the server answers
   * between chunks): the Amazon requests still queued lose their waiters and leave the queue,
   * then every waiting book whose BookWalker and RanobeDB have answered is decided now.
   */
  private async amazonSweepStep(p: Stage4Progress): Promise<void> {
    const sw = (p.amazonSweep ??= { phase: 'waiters', cursor: '' });
    if (sw.phase === 'done') return;
    const db = this.db;
    const t = performance.now();
    if (sw.phase === 'waiters') {
      const n = db
        .prepare(
          `DELETE FROM fetch_waiters WHERE rowid IN (
             SELECT w.rowid FROM fetch_requests r CROSS JOIN fetch_waiters w ON w.request_id = r.id
             WHERE r.site IN ('amazon-search', 'amazon-dp') AND r.state = 'queued'
               AND w.step IN ('amazon-search', 'amazon-dp') LIMIT ${SWEEP_CHUNK})`,
        )
        .run().changes;
      if (n < SWEEP_CHUNK) sw.phase = 'requests';
    } else if (sw.phase === 'requests') {
      const n = db
        .prepare(
          `DELETE FROM fetch_requests WHERE id IN (
             SELECT r.id FROM fetch_requests r
             WHERE r.site IN ('amazon-dp', 'amazon-search') AND r.state = 'queued'
               AND NOT EXISTS (SELECT 1 FROM fetch_waiters w WHERE w.request_id = r.id)
             LIMIT ${SWEEP_CHUNK})`,
        )
        .run().changes;
      if (n < SWEEP_CHUNK) {
        sw.phase = 'books';
        sw.cursor = '';
      }
    } else {
      const rows = db
        .prepare(
          `SELECT calibre_uuid, labeled, state FROM stage4_books
           WHERE library_id = ? AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
        )
        .all(p.libraryId, sw.cursor) as { calibre_uuid: string; labeled: number; state: string }[];
      const slicer = new Slicer(p);
      for (const r of rows) {
        await slicer.maybeYield();
        sw.cursor = r.calibre_uuid;
        if (r.state !== 'waiting') continue;
        const book = this.book(r.calibre_uuid);
        const ev = book ? this.loadOnline(p.libraryId, r.calibre_uuid) : null;
        const ref = book ? this.loadRef(p.libraryId, r.calibre_uuid)?.file : null;
        if (!book || !ev || !ref) continue;
        if (!this.decideAmazon(p, book, ref, ev, r.labeled === 1)) continue;
        db.transaction(() => {
          this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
          db.prepare(
            `UPDATE stage4_books SET state = ?, pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
          ).run(
            ev.open.length ? 'waiting' : 'ready',
            ev.open.length,
            Date.now(),
            p.libraryId,
            r.calibre_uuid,
          );
        })();
        if (!ev.open.length || !ev.requests['core-done']) {
          // Its last source closed with the decision: the follow-ups (Bookmeter's store list).
          if (this.core.every((s) => !ev.open.includes(s)) && !ev.requests['core-done']) {
            ev.requests['core-done'] = 1;
            this.afterCore(p, book, ref, ev, r.labeled === 1);
            db.transaction(() => {
              this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
              db.prepare(
                `UPDATE stage4_books SET state = ?, pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
              ).run(
                ev.open.length ? 'waiting' : 'ready',
                ev.open.length,
                Date.now(),
                p.libraryId,
                r.calibre_uuid,
              );
            })();
          }
        }
      }
      if (rows.length < 200) sw.phase = 'done';
    }
    addTime(p, `amazon sweep: ${sw.phase}`, performance.now() - t);
    this.save(p);
  }

  /**
   * Bookmeter asked again with its plain index, once per analysis (found 2026-11-19: the
   * type=japanese_v2 index returned nothing for 46% of the searches). First the searches still
   * queued are pointed at the plain index (their address only: nothing was answered yet). Then
   * every book whose Bookmeter search was answered by the old index without an accepted match
   * asks the new search (key BOOKMETER_SEARCH_KEY) and waits for it; its other sources stay as
   * answered, and once the answer is in its match is checked again and its proposals rewritten.
   * Chunked and sliced like the Amazon sweep (the event loop never waits long).
   */
  private async bookmeterRedoStep(p: Stage4Progress): Promise<void> {
    const r0 = (p.bookmeterRedo ??= { phase: 'queued', cursor: '', books: 0 });
    if (r0.phase === 'done') return;
    const db = this.db;
    const t = performance.now();
    if (r0.phase === 'queued') {
      const n = db
        .prepare(
          `UPDATE fetch_requests SET url = replace(url, 'type=japanese_v2', 'type=japanese'), updated_at = ?
           WHERE id IN (SELECT id FROM fetch_requests WHERE site = 'bookmeter' AND state = 'queued'
             AND url LIKE '%type=japanese_v2%' LIMIT ${SWEEP_CHUNK})`,
        )
        .run(Date.now()).changes;
      if (n < SWEEP_CHUNK) r0.phase = 'books';
    } else {
      const rows = db
        .prepare(
          `SELECT calibre_uuid, labeled, state FROM stage4_books
           WHERE library_id = ? AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
        )
        .all(p.libraryId, r0.cursor) as { calibre_uuid: string; labeled: number; state: string }[];
      const reqOf = db.prepare('SELECT url, state FROM fetch_requests WHERE id = ?');
      const slicer = new Slicer(p);
      for (const r of rows) {
        await slicer.maybeYield();
        r0.cursor = r.calibre_uuid;
        if (r.state !== 'waiting' && r.state !== 'ready' && r.state !== 'proposed') continue;
        const book = this.book(r.calibre_uuid);
        const ev = book ? this.loadOnline(p.libraryId, r.calibre_uuid) : null;
        const id = ev?.requests['bookmeter-search'];
        if (!book || !ev || !id || ev.bookmeter.accepted) continue;
        const req = reqOf.get(id) as { url: string; state: string } | undefined;
        // Still queued (its address was fixed above), in flight, or given up: nothing to redo.
        if (!req || req.state !== 'done' || !oldBookmeterSearch(req.url)) continue;
        const title = ev.query.title;
        ev.bookmeter = {};
        if (!ev.open.includes('bookmeter')) ev.open.push('bookmeter');
        // The match is checked again (afterCore) once the new answer is in.
        delete ev.requests['core-done'];
        ev.requests['bookmeter-search'] = this.deps.queue.enqueue(
          {
            site: 'bookmeter',
            key: `${BOOKMETER_SEARCH_KEY}${title}`,
            url: bookmeterSearchUrl(title),
            accept: 'text/html, */*; q=0.01',
            priority: r.labeled === 1 ? LABELED_PRIORITY : 0,
          },
          { libraryId: p.libraryId, uuid: r.calibre_uuid, step: 'bookmeter-search' },
        ).id;
        db.transaction(() => {
          this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
          db.prepare(
            `UPDATE stage4_books SET state = 'waiting', pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
          ).run(ev.open.length, Date.now(), p.libraryId, r.calibre_uuid);
        })();
        r0.books++;
      }
      if (rows.length < 200) {
        r0.phase = 'done';
        this.log(`Stage 4: Bookmeter asked again for ${r0.books} books (plain index)`);
      }
    }
    addTime(p, `bookmeter redo: ${r0.phase}`, performance.now() - t);
    this.save(p);
  }

  /**
   * Once per analysis: books whose BookWalker search found nothing before the retry existed ask
   * the simpler query (bookwalkerRetryQuery) and wait for it; everything else stays as answered
   * (Amazon was already asked or settled for them). Chunked and sliced as the other passes.
   */
  private async bookwalkerRetryStep(p: Stage4Progress): Promise<void> {
    const r0 = (p.bookwalkerRetry ??= { phase: 'books', cursor: '', books: 0 });
    if (r0.phase === 'done') return;
    const db = this.db;
    const t = performance.now();
    const rows = db
      .prepare(
        `SELECT calibre_uuid, labeled, state FROM stage4_books
         WHERE library_id = ? AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(p.libraryId, r0.cursor) as { calibre_uuid: string; labeled: number; state: string }[];
    const stateOf = db.prepare('SELECT state FROM fetch_requests WHERE id = ?');
    const slicer = new Slicer(p);
    for (const r of rows) {
      await slicer.maybeYield();
      r0.cursor = r.calibre_uuid;
      if (r.state !== 'waiting' && r.state !== 'ready' && r.state !== 'proposed') continue;
      const ev = this.book(r.calibre_uuid) ? this.loadOnline(p.libraryId, r.calibre_uuid) : null;
      const id = ev?.requests['bookwalker-search'];
      if (!ev || !id || ev.bookwalker.retried || ev.bookwalker.search_candidates) continue;
      if ((stateOf.get(id) as { state: string } | undefined)?.state !== 'gone') continue;
      const retry = bookwalkerRetryQuery(ev.query.title);
      if (!retry) continue;
      ev.bookwalker.retried = retry;
      if (!ev.open.includes('bookwalker')) ev.open.push('bookwalker');
      ev.requests['bookwalker-search'] = this.deps.queue.enqueue(
        {
          site: 'bookwalker',
          key: `search:${retry}`,
          url: `https://bookwalker.jp/search/?word=${pyQuote(retry)}`,
          priority: r.labeled === 1 ? LABELED_PRIORITY : 0,
        },
        { libraryId: p.libraryId, uuid: r.calibre_uuid, step: 'bookwalker-search' },
      ).id;
      db.transaction(() => {
        this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
        db.prepare(
          `UPDATE stage4_books SET state = 'waiting', pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
        ).run(ev.open.length, Date.now(), p.libraryId, r.calibre_uuid);
      })();
      r0.books++;
    }
    if (rows.length < 200) {
      r0.phase = 'done';
      this.log(`Stage 4: BookWalker asked again for ${r0.books} books (simpler query)`);
    }
    addTime(p, `bookwalker retry: ${r0.phase}`, performance.now() - t);
    this.save(p);
  }

  /** Moves a book on with one answer; returns the evidence (saved by the caller). */
  private onAnswer(
    p: Stage4Progress,
    book: Stage2Book,
    ev: OnlineEvidence,
    step: string,
    requestId: number,
    labeled: boolean,
  ): void {
    const q = this.deps.queue;
    const prio = labeled ? LABELED_PRIORITY : 0;
    const w = (s: string) => ({ libraryId: p.libraryId, uuid: book.uuid, step: s });
    const req = this.db
      .prepare('SELECT state, error, status FROM fetch_requests WHERE id = ?')
      .get(requestId) as {
      state: string;
      error: string | null;
      status: number | null;
    };
    const body = req.state === 'done' ? q.readAnswer(requestId) : null;
    const failed = req.state === 'failed' ? `gave up: ${req.error ?? `HTTP ${req.status}`}` : null;
    const close = (s: string) => {
      ev.open = ev.open.filter((x) => x !== s);
    };
    ev.requests[step] = requestId;
    const tb = ev.query.text_book;
    switch (step) {
      case 'amazon-search': {
        if (!body) {
          if (failed) ev.amazon.failed = failed;
          close('amazon');
          break;
        }
        const cands = parseAmazonSearch(body);
        ev.amazon.search_candidates = cands;
        const pick = this.amazonPick(book.uuid, ev, cands.slice(0, 6));
        if (!pick) {
          close('amazon');
          break;
        }
        ev.amazon.picked_from_search = true;
        q.enqueue(
          {
            site: 'amazon-dp',
            key: pick[0],
            url: `https://www.amazon.co.jp/dp/${pick[0]}`,
            priority: prio,
          },
          w('amazon-dp'),
        );
        break;
      }
      case 'amazon-dp': {
        if (body) ev.amazon.product = parseAmazonDp(body);
        else if (req.state === 'gone') ev.amazon.gone = true;
        else if (failed) ev.amazon.failed = failed;
        // An empty page (another format: 「ハリー・ポッターと炎のゴブレット」 bare, no title read):
        // the next search result instead.
        if (body && !ev.amazon.product?.title && ev.amazon.picked_from_search) {
          const next = this.nextAmazon(book.uuid, ev, this.requestKey(requestId));
          if (next) {
            delete ev.amazon.product;
            ev.requests['amazon-dp'] = q.enqueue(
              {
                site: 'amazon-dp',
                key: next[0],
                url: `https://www.amazon.co.jp/dp/${next[0]}`,
                priority: prio,
              },
              w('amazon-dp'),
            ).id;
            break;
          }
        }
        const prev = ev.amazon.previous;
        if (prev) {
          delete ev.amazon.previous;
          if (
            !replaces(
              this.bookFacts(p, book, ev),
              amazonFacts(prev.product),
              amazonFacts(ev.amazon.product),
            )
          ) {
            ev.amazon.product = prev.product;
            delete ev.amazon.gone;
            delete ev.amazon.failed;
            if (prev.request !== null) ev.requests['amazon-dp'] = prev.request;
          }
        }
        close('amazon');
        break;
      }
      case 'ranobedb-search': {
        const hits = body ? rdbCandidates(jload(body)) : [];
        if (failed) ev.ranobedb.failed = failed;
        if (hits.length) ev.ranobedb.search_candidates = hits;
        const pick = hits.length ? pickByVolume(ev.query.title, hits, tb) : null;
        if (pick && sim(ev.query.title, pick[1]) >= 0.7) {
          q.enqueue(
            {
              site: 'ranobedb',
              key: `book:${String(pick[0])}`,
              url: `https://ranobedb.org/api/v0/book/${String(pick[0])}`,
              priority: prio,
            },
            w('ranobedb-book'),
          );
        } else close('ranobedb');
        break;
      }
      case 'ranobedb-book': {
        if (!body) {
          if (failed) ev.ranobedb.failed = failed;
          close('ranobedb');
          break;
        }
        const raw = jload(body);
        const book4 = rdbBook(raw);
        const prevR = ev.ranobedb.previous;
        if (prevR) {
          delete ev.ranobedb.previous;
          if (
            !replaces(
              this.bookFacts(p, book, ev),
              { title: prevR.book.title_orig as string | null },
              { title: book4.title_orig as string | null },
            )
          ) {
            ev.ranobedb.book = prevR.book;
            if (prevR.series) ev.ranobedb.series = prevR.series;
            if (prevR.author_match !== null) ev.ranobedb.author_match = prevR.author_match;
            close('ranobedb');
            break;
          }
        }
        ev.ranobedb.book = book4;
        ev.ranobedb.author_match = rdbAuthorMatch(book4, ev.query.author);
        const sid = book4.series?.id;
        if (sid !== null && sid !== undefined) {
          q.enqueue(
            {
              site: 'ranobedb',
              key: `series:${String(sid)}`,
              url: `https://ranobedb.org/api/v0/series/${String(sid)}`,
              priority: prio,
            },
            w('ranobedb-series'),
          );
        } else close('ranobedb');
        break;
      }
      case 'ranobedb-series': {
        if (body) ev.ranobedb.series = rdbSeries(jload(body));
        else if (failed) ev.ranobedb.failed = failed;
        close('ranobedb');
        break;
      }
      case 'bookwalker-search': {
        if (!body) {
          // "Not found" (HTTP 404): once more with the title up to its volume number.
          // BookWalker's search misses zero-padded or glued numbers and Roman numerals
          // ("…騎士団10", "…D×D 06", "…パラディンI"), and finds the series by its name
          // (proven 2026-11-19: 327 of 24,731 light novels RanobeDB knows).
          const retry =
            req.state === 'gone' && !ev.bookwalker.retried
              ? bookwalkerRetryQuery(ev.query.title)
              : null;
          if (retry) {
            ev.bookwalker.retried = retry;
            q.enqueue(
              {
                site: 'bookwalker',
                key: `search:${retry}`,
                url: `https://bookwalker.jp/search/?word=${pyQuote(retry)}`,
                priority: prio,
              },
              w('bookwalker-search'),
            );
            break;
          }
          if (failed) ev.bookwalker.failed = failed;
          close('bookwalker');
          break;
        }
        const items = parseBwList(body);
        ev.bookwalker.search_candidates = items.slice(0, 8);
        const pick = pickByVolume(
          ev.query.title,
          closeTitles(ev.query.title, notRejected(ev, items.slice(0, 8))),
          tb,
          isBwBook,
        );
        if (pick && pick[0].includes('/series/')) {
          q.enqueue(
            { site: 'bookwalker', key: pick[0], url: pick[0], priority: prio },
            w('bookwalker-series'),
          );
        } else if (pick && pick[0].includes('/de')) {
          q.enqueue(
            { site: 'bookwalker', key: pick[0], url: pick[0], priority: prio },
            w('bookwalker-detail'),
          );
        } else close('bookwalker');
        break;
      }
      case 'bookwalker-series': {
        if (!body) {
          if (failed) ev.bookwalker.failed = failed;
          this.keepPreviousBw(ev);
          close('bookwalker');
          break;
        }
        const vols = parseBwList(body).filter((v) => v[0].includes('/de'));
        // The whole list (it was cut at 40: the pass that picked again from it missed every older
        // volume of a long series, the live run of 2026-11-22). 400 keeps a record small.
        ev.bookwalker.series_candidates = vols.slice(0, 400);
        const pick = pickByVolume(
          ev.query.title,
          closeTitles(ev.query.title, notRejected(ev, vols)),
          tb,
        );
        if (pick && pick[0] === ev.bookwalker.previous?.detail.url) {
          // The pick is the record the book has.
          this.keepPreviousBw(ev);
          close('bookwalker');
        } else if (pick)
          q.enqueue(
            { site: 'bookwalker', key: pick[0], url: pick[0], priority: prio },
            w('bookwalker-detail'),
          );
        else {
          this.keepPreviousBw(ev);
          close('bookwalker');
        }
        break;
      }
      case 'bookwalker-detail': {
        const url = (
          this.db.prepare('SELECT url FROM fetch_requests WHERE id = ?').get(requestId) as {
            url: string;
          }
        ).url;
        if (body) ev.bookwalker.detail = { ...parseBwDetail(body), url };
        else if (failed) ev.bookwalker.failed = failed;
        if (body && bwUnusable(ev)) {
          // An empty page or a manga edition for a text book: set aside, the next result that is
          // the book read.
          setAsideBw(ev, this.requestKey(ev.requests['bookwalker-series']));
          const next = nextBw(ev);
          if (next) {
            q.enqueue(
              { site: 'bookwalker', key: next[0], url: next[0], priority: prio },
              w(next[0].includes('/series/') ? 'bookwalker-series' : 'bookwalker-detail'),
            );
            break;
          }
          this.keepPreviousBw(ev);
          if (bwUnusable(ev)) delete ev.bookwalker.detail;
          close('bookwalker');
          break;
        }
        if (body && this.bwOtherAuthor(book, ev, p.libraryId)) {
          // Another author's book of the same title (the search is by title alone): set aside,
          // the next result read; with none, the book is marked as one whose page was set aside
          // (its values from fewer sources stay in review, proposals.ts TEXT_ASIDE_HELD).
          const url = ev.bookwalker.detail!.url;
          ev.bookwalker.other_author ??= this.bwOtherBook(book, ev, p.libraryId)!;
          setAsideBw(ev, this.requestKey(ev.requests['bookwalker-series']));
          const next = nextBw(ev);
          if (next) {
            q.enqueue(
              { site: 'bookwalker', key: next[0], url: next[0], priority: prio },
              w(next[0].includes('/series/') ? 'bookwalker-series' : 'bookwalker-detail'),
            );
            break;
          }
          this.keepPreviousBw(ev);
          if (!ev.bookwalker.detail) ev.bookwalker.text_aside = url;
          close('bookwalker');
          break;
        }
        const prevB = ev.bookwalker.previous;
        if (prevB) {
          delete ev.bookwalker.previous;
          if (
            !replaces(
              this.bookFacts(p, book, ev),
              bwFacts(prevB.detail),
              bwFacts(body ? ev.bookwalker.detail : null),
            )
          ) {
            ev.bookwalker.detail = prevB.detail;
            delete ev.bookwalker.failed;
            if (prevB.request !== null) ev.requests['bookwalker-detail'] = prevB.request;
          }
        }
        close('bookwalker');
        break;
      }
      case 'bookmeter-search': {
        if (body) ev.bookmeter.hits = parseBookmeterSearch(body);
        else if (failed) ev.bookmeter.failed = failed;
        close('bookmeter');
        break;
      }
      case 'bookmeter-listing': {
        // One page of the first author's listings (bookmeter-listings.md 8): merged with the
        // pages before; the next page while this one's last listing still has more
        // registrations than the match. A failed page ends the walk with what was read.
        const prev = ev.bookmeter.listing?.hits ?? [];
        const key = this.requestKey(requestId) ?? '';
        const page = Number(key.slice(key.lastIndexOf('\n') + 1)) || 1;
        if (!body) {
          ev.bookmeter.listing = { hits: prev, pages: page - 1, failed: failed ?? req.state };
        } else {
          const pageHits = parseBookmeterSearch(body);
          ev.bookmeter.listing = { hits: mergeHits(prev, pageHits), pages: page };
          const au = bookmeterAuthor(
            key.startsWith(BOOKMETER_AUTHOR_LIST_KEY)
              ? [key.slice(BOOKMETER_AUTHOR_LIST_KEY.length, key.lastIndexOf('\n'))]
              : [],
          );
          const matched = ev.bookmeter.accepted
            ? bookmeterAnswers(ev).find((h) => h.id === ev.bookmeter.accepted!.id)
            : null;
          const stop =
            typeof matched?.registrations === 'number' ? Math.max(0, matched.registrations) : 0;
          const cap = getSettings(this.db).fetch.bookmeterAuthorPages ?? 8;
          if (au && authorWalkGoesOn(pageHits, page, stop, cap)) {
            q.enqueue(
              { site: 'bookmeter', ...bookmeterAuthorPage(au, page + 1), priority: prio },
              w('bookmeter-listing'),
            );
            break;
          }
        }
        close('listing');
        const ref = this.loadRef(p.libraryId, book.uuid)?.file;
        if (ref && ev.bookmeter.accepted) {
          const rec = this.record(book, ref, ev);
          const d = decideStage4(rec);
          const acc = acceptBookmeter(
            bookmeterAnswers(ev),
            bookmeterBook(book, ref, d, rec.amazon?.product?.title),
          );
          if (acc.hit) {
            ev.bookmeter.accepted = { id: acc.hit.id, reason: acc.reason };
            ev.bookmeter.reason = acc.reason;
          }
        }
        if (ev.bookmeter.accepted) this.askBookmeterStores(ev, ev.bookmeter.accepted.id, prio, w);
        break;
      }
      case 'bookmeter-stores': {
        if (body) ev.bookmeter.stores = parseBookmeterStores(body);
        else if (failed) ev.bookmeter.failed = failed;
        close('stores');
        break;
      }
      case 'ndl-isbn':
      case 'ndl-title':
      case 'ndl-title2': {
        // Rules 17: the book's own record from this answer; a query that finds nothing asks the
        // next one (as measured: the ISBN's answer settles it when it has items).
        const via = step.slice(4) as NdlVia;
        const ndl = (ev.ndl ??= { asked: [via], record: null });
        const items = body ? parseNdlItems(body) : null;
        if (!items) {
          ndl.failed = failed ?? (body ? 'not an NDL Search answer' : req.state);
          ndl.why = 'no NDL record';
          close('ndl');
          break;
        }
        delete ndl.failed;
        if (!items.length) {
          const ref = this.loadRef(p.libraryId, book.uuid)?.file;
          if (ref && this.askNdl(book, ev, this.record(book, ref, ev), prio, w)) break;
          ndl.record = null;
          ndl.why = 'no NDL record';
          close('ndl');
          break;
        }
        const pick = pickNdlRecord(book.title, via, items);
        ndl.record = pick.record ? { ...pick.record, via } : null;
        if (pick.why) ndl.why = pick.why;
        else delete ndl.why;
        close('ndl');
        break;
      }
      case 'cover': {
        close('cover');
        if (!body) {
          if (ev.cover) ev.cover.failed = failed ?? req.state;
        }
        // The picture's facts are computed asynchronously by the caller (sharp).
        break;
      }
    }
  }

  /** The accepted Bookmeter listing's store list (its ISBN, 楽天, honto… ids). */
  private askBookmeterStores(
    ev: OnlineEvidence,
    id: string,
    priority: number,
    w: (step: string) => { libraryId: string; uuid: string; step: string },
  ): void {
    if (!ev.open.includes('stores')) ev.open.push('stores');
    this.deps.queue.enqueue(
      {
        site: 'bookmeter',
        key: `stores:${id}`,
        url: bookmeterStoresUrl(id),
        accept: 'application/json, text/javascript, */*; q=0.01',
        priority,
      },
      w('bookmeter-stores'),
    );
  }

  /** Follow-up lookups that need the rules' decision (Bookmeter's acceptance, the Amazon cover). */
  private afterCore(
    p: Stage4Progress,
    book: Stage2Book,
    ref: RefFile,
    ev: OnlineEvidence,
    labeled: boolean,
  ): void {
    const q = this.deps.queue;
    const prio = labeled ? LABELED_PRIORITY : 0;
    const w = (s: string) => ({ libraryId: p.libraryId, uuid: book.uuid, step: s });
    const s = getSettings(this.db);
    const rec = this.record(book, ref, ev);
    const d = decideStage4(rec);
    if (ev.bookmeter.hits && ev.bookmeter.accepted === undefined) {
      const acc = acceptBookmeter(
        ev.bookmeter.hits,
        bookmeterBook(book, ref, d, rec.amazon?.product?.title),
      );
      ev.bookmeter.accepted = acc.hit ? { id: acc.hit.id, reason: acc.reason } : null;
      ev.bookmeter.reason = acc.reason;
      // Bookmeter listings: the first author's listings too, before its store list (the listing
      // readers log is often only there; bookmeter-listings.md 8).
      const au = acc.hit ? bookmeterAuthor(d.values.au) : null;
      if (au && !ev.bookmeter.listing) {
        ev.open.push('listing');
        q.enqueue(
          { site: 'bookmeter', ...bookmeterAuthorPage(au, 1), priority: prio },
          w('bookmeter-listing'),
        );
      } else if (acc.hit) this.askBookmeterStores(ev, acc.hit.id, prio, w);
    }
    if (ev.cover === null) {
      const fc = this.loadRef(p.libraryId, book.uuid)?.cover ?? null;
      const side = fc ? Math.max(fc.width, fc.height) : null;
      const url = (ev.amazon.product?.cover_url as string | null | undefined) ?? null;
      if (url && d.trace.amazonIdentified && (side === null || side < s.fetch.smallCoverPx)) {
        ev.cover = { url };
        ev.open.push('cover');
        q.enqueue(
          { site: 'amazon-img', key: url, url, accept: 'image/*', priority: prio },
          w('cover'),
        );
      }
    }
    // Rules 17: a manga whose stores credit everyone 「著」: its NDL record.
    if (ev.ndl === undefined && ndlCandidate(rec, d.values.fmt))
      this.askNdl(book, ev, rec, prio, w);
  }

  /** The NDL Search queries of a book, in order: Calibre's ISBN, title + person, title. */
  private ndlQueries(
    book: Stage2Book,
    rec: RefRecord,
  ): { via: NdlVia; key: string; url: string }[] {
    const out: { via: NdlVia; key: string; url: string }[] = [];
    const isbn = (book.identifiers.isbn ?? '').replace(/\D/g, '');
    if (isbn.length === 13)
      out.push({
        via: 'isbn',
        key: `isbn:${isbn}`,
        url: `https://ndlsearch.ndl.go.jp/api/opensearch?isbn=${isbn}`,
      });
    const title = ndlTitleQuery(book.title);
    if (title) {
      const who = rec.amazon?.product?.authors?.[0]?.name ?? creditedPeople(rec)[0]?.name ?? '';
      if (who) {
        const qs = new URLSearchParams({ title, creator: who, cnt: '40' }).toString();
        out.push({
          via: 'title',
          key: `title:${title}\n${who}`,
          url: `https://ndlsearch.ndl.go.jp/api/opensearch?${qs}`,
        });
      }
      const qs2 = new URLSearchParams({ title, cnt: '60' }).toString();
      out.push({
        via: 'title2',
        key: `title:${title}`,
        url: `https://ndlsearch.ndl.go.jp/api/opensearch?${qs2}`,
      });
    }
    return out;
  }

  /** Asks NDL Search the book's next query (rules 17); false when none is left. */
  private askNdl(
    book: Stage2Book,
    ev: OnlineEvidence,
    rec: RefRecord,
    priority: number,
    w: (step: string) => { libraryId: string; uuid: string; step: string },
  ): boolean {
    const ndl = (ev.ndl ??= { asked: [], record: null });
    const next = this.ndlQueries(book, rec).find((x) => !ndl.asked.includes(x.via));
    if (!next) return false;
    ndl.asked.push(next.via);
    if (!ev.open.includes('ndl')) ev.open.push('ndl');
    this.deps.queue.enqueue(
      { site: 'ndlsearch', key: next.key, url: next.url, priority: priority + NDL_PRIORITY },
      w(`ndl-${next.via}`),
    );
    return true;
  }

  private core = ['amazon', 'ranobedb', 'bookwalker', 'bookmeter'];

  /**
   * One handled answer of `from` (a lookup step, or the 'decide' / 'after-core' event) and the
   * new requests it made since `before`, per step, into the progress (the time left's rates).
   * Returns the counts now, for the next event of the same answer.
   */
  private countFollowUps(
    p: Stage4Progress,
    from: string,
    before: Record<string, number>,
  ): Record<string, number> {
    const now = { ...this.deps.queue.created };
    if (!(from in NEXT_STEPS)) return now;
    const f = (p.followUps ??= { answers: {}, made: {} });
    f.answers[from] = (f.answers[from] ?? 0) + 1;
    for (const [step, n] of Object.entries(now)) {
      const d = n - (before[step] ?? 0);
      if (d > 0) f.made[`${from}>${step}`] = (f.made[`${from}>${step}`] ?? 0) + d;
    }
    return now;
  }

  private async lookupStep(p: Stage4Progress): Promise<Stage4Progress> {
    const db = this.db;
    this.loadSnapshot(p.libraryId);
    await this.amazonSweepStep(p);
    if (p.amazonSweep?.phase === 'done') await this.bookmeterRedoStep(p);
    if (p.bookmeterRedo?.phase === 'done') await this.bookwalkerRetryStep(p);
    const t0 = performance.now();
    // 0. A site switched off answers nothing: its queued requests are given up, so the books
    // go on without that source ("Ask again" on the page re-asks them once it is back on).
    // Only Calibre's sites: the audiobook cleanup's (WP21c) have their own books and waiters.
    const off = Object.entries(getSettings(db).fetch.sites)
      .filter(([k, v]) => !v.enabled && (CALIBRE_FETCH_SITES as readonly string[]).includes(k))
      .map(([k]) => k);
    for (const site of off) {
      const ids = (
        db
          .prepare(`SELECT id FROM fetch_requests WHERE site = ? AND state = 'queued' LIMIT 1000`)
          .all(site) as {
          id: number;
        }[]
      ).map((r) => r.id);
      if (!ids.length) continue;
      const now = Date.now();
      db.transaction(() => {
        for (const id of ids) {
          db.prepare(
            `UPDATE fetch_requests SET state = 'failed', error = 'The site is switched off', finished_at = ?, updated_at = ?
             WHERE id = ? AND state = 'queued'`,
          ).run(now, now, id);
          db.prepare('UPDATE fetch_waiters SET ready = 1 WHERE request_id = ?').run(id);
          // More Bookmeter coverage's own waiters (bookmeter-more.ts).
          db.prepare('UPDATE bookmeter_more_waiters SET ready = 1 WHERE request_id = ?').run(id);
          db.prepare('UPDATE bookmeter_listing_waiters SET ready = 1 WHERE request_id = ?').run(id);
        }
      })();
    }
    addTime(p, 'lookups: switched-off sites', performance.now() - t0);
    // 1. Start the lookups of books that were read (labeled books first).
    let t = performance.now();
    const toPlan = db
      .prepare(
        `SELECT calibre_uuid, labeled FROM stage4_books WHERE analysis_id = ? AND state = 'read'
         ORDER BY labeled DESC LIMIT ?`,
      )
      .all(p.analysisId, PLAN_CHUNK) as { calibre_uuid: string; labeled: number }[];
    const slicer = new Slicer(p);
    for (const r of toPlan) {
      await slicer.maybeYield();
      const book = this.book(r.calibre_uuid);
      const ref = this.loadRef(p.libraryId, r.calibre_uuid);
      if (!book || !ref?.file) {
        db.prepare(
          `UPDATE stage4_books SET state = 'error', error = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
        ).run(ref?.error ?? 'not in the library any more', Date.now(), p.libraryId, r.calibre_uuid);
        continue;
      }
      this.plan(p, book, ref.file, r.labeled === 1);
    }
    if (toPlan.length) addTime(p, 'lookups: plan', performance.now() - t);
    if (toPlan.length) await yieldNow();

    // 2. Answers that arrived.
    t = performance.now();
    const ready = db
      .prepare(
        `SELECT request_id, library_id, calibre_uuid, step FROM fetch_waiters INDEXED BY fetch_waiters_ready
         WHERE ready = 1 AND library_id IN (?, 'natively') LIMIT ?`,
      )
      .all(this.deps.libraryId, ANSWER_CHUNK) as {
      request_id: number;
      library_id: string;
      calibre_uuid: string;
      step: string;
    }[];
    for (const wr of ready) {
      await slicer.maybeYield();
      if (wr.step === 'natively-page') {
        db.transaction(() => {
          this.nativelyPage(wr.request_id, wr.calibre_uuid, Date.now());
          db.prepare(
            'DELETE FROM fetch_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ? AND step = ?',
          ).run(wr.request_id, wr.library_id, wr.calibre_uuid, wr.step);
        })();
        continue;
      }
      const book = this.book(wr.calibre_uuid);
      const ev = book ? this.loadOnline(wr.library_id, wr.calibre_uuid) : null;
      const row = db
        .prepare(
          'SELECT labeled, state FROM stage4_books WHERE library_id = ? AND calibre_uuid = ?',
        )
        .get(wr.library_id, wr.calibre_uuid) as { labeled: number; state: string } | undefined;
      if (!book || !ev || !row || row.state !== 'waiting') {
        db.prepare(
          'DELETE FROM fetch_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ? AND step = ?',
        ).run(wr.request_id, wr.library_id, wr.calibre_uuid, wr.step);
        continue;
      }
      const ref = this.loadRef(wr.library_id, wr.calibre_uuid)!.file!;
      const labeled = row.labeled === 1;
      let made = { ...this.deps.queue.created };
      this.onAnswer(p, book, ev, wr.step, wr.request_id, labeled);
      made = this.countFollowUps(p, wr.step, made);
      // BookWalker and RanobeDB have answered: BookWalker settles the book, or Amazon is asked.
      if (this.decideAmazon(p, book, ref, ev, labeled))
        made = this.countFollowUps(p, 'decide', made);
      if (wr.step === 'cover' && ev.cover) {
        const img = this.deps.queue.readAnswer(wr.request_id);
        const facts = img ? await imageFacts(img).catch(() => null) : null;
        if (facts)
          Object.assign(ev.cover, { width: facts.width, height: facts.height, dhash: facts.dhash });
        else if (!ev.cover.failed) ev.cover.failed = 'not a readable picture';
      }
      if (this.core.every((s) => !ev.open.includes(s)) && !ev.requests['core-done']) {
        ev.requests['core-done'] = 1;
        this.afterCore(p, book, ref, ev, labeled);
        this.countFollowUps(p, 'after-core', made);
      }
      db.transaction(() => {
        this.saveEvidence(wr.library_id, wr.calibre_uuid, ONLINE_KIND, ev);
        db.prepare(
          'DELETE FROM fetch_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ? AND step = ?',
        ).run(wr.request_id, wr.library_id, wr.calibre_uuid, wr.step);
        db.prepare(
          `UPDATE stage4_books SET state = ?, pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
        ).run(
          ev.open.length ? 'waiting' : 'ready',
          ev.open.length,
          Date.now(),
          wr.library_id,
          wr.calibre_uuid,
        );
        // A given-up request is noted on the book, so "Ask again" on the page re-plans it.
        const st = db
          .prepare('SELECT site, state FROM fetch_requests WHERE id = ?')
          .get(wr.request_id) as {
          site: string;
          state: string;
        };
        if (st.state === 'failed') {
          db.prepare(
            `UPDATE stage4_books SET lookup_json = json_set(lookup_json, '$.failed.' || ?, 1)
             WHERE library_id = ? AND calibre_uuid = ?`,
          ).run(st.site, wr.library_id, wr.calibre_uuid);
        }
      })();
    }
    if (ready.length) addTime(p, 'lookups: answers', performance.now() - t);
    if (ready.length) await yieldNow();

    // 3. Proposals for books whose lookups are answered.
    t = performance.now();
    const done = db
      .prepare(
        `SELECT calibre_uuid, labeled FROM stage4_books WHERE analysis_id = ? AND state = 'ready' ORDER BY labeled DESC LIMIT ?`,
      )
      .all(p.analysisId, PROPOSE_CHUNK) as { calibre_uuid: string; labeled: number }[];
    for (const r of done) {
      await slicer.maybeYield();
      const tb = performance.now();
      await this.proposeBook(p, r.calibre_uuid);
      addTime(p, 'propose: book', performance.now() - tb);
    }
    if (done.length) addTime(p, 'lookups: propose', performance.now() - t);
    if (done.length) await yieldNow();

    // 4. Natively's sitemap and pages, the authors' readings.
    t = performance.now();
    this.natively(p);
    addTime(p, 'lookups: Natively', performance.now() - t);
    t = performance.now();
    this.readings(p);
    addTime(p, 'lookups: readings', performance.now() - t);

    // 5. The gate once the labeled books are proposed. Labeled books back in the queue after
    // the gate ran (a one-time pass asked a source again) are checked again once they are
    // proposed again (user, 2026-11-19: every change is checked on the labeled books).
    if (p.labeledDoneAt !== null && p.labeledIds.length) {
      const reopened = db
        .prepare(
          `SELECT 1 FROM stage4_books WHERE analysis_id = ? AND labeled = 1 AND state IN ('read', 'waiting', 'ready') LIMIT 1`,
        )
        .get(p.analysisId);
      if (reopened) {
        p.labeledDoneAt = null;
        p.labeledCheckedOnce = true;
        this.log('Stage 4: labeled books were reopened; they are checked again once proposed');
      }
    }
    if (p.labeledDoneAt === null && p.labeledIds.length) {
      const open = db
        .prepare(
          `SELECT 1 FROM stage4_books WHERE analysis_id = ? AND labeled = 1 AND state IN ('read', 'waiting', 'ready') LIMIT 1`,
        )
        .get(p.analysisId);
      if (!open && p.pass === 'all') {
        p.labeledDoneAt = Date.now();
        p.labeledCheckedOnce = true;
        await this.gateNow(p);
        this.log(`Stage 4: labeled books checked (${p.labeledIds.length})`);
      }
    }

    // 6. Everything answered and proposed: the final pass.
    if (p.phase === 'lookups') {
      const open = db
        .prepare(
          `SELECT 1 FROM stage4_books WHERE analysis_id = ? AND state IN ('read', 'waiting', 'ready') LIMIT 1`,
        )
        .get(p.analysisId);
      // Not before the one-time passes are through every book (they can reopen finished ones).
      const passesDone =
        p.amazonSweep?.phase === 'done' &&
        p.bookmeterRedo?.phase === 'done' &&
        p.bookwalkerRetry?.phase === 'done';
      if (!open && passesDone && this.nativelyDone() && this.readingsDone()) {
        p.phase = 'final';
        p.finalCursor = 0;
      }
    }
    return p;
  }

  // ------------------------------------------------------------ proposals

  /** The proposals of one book (also used by the gate). */
  proposalsFor(
    p: Stage4Progress,
    uuid: string,
    settings: CleanupSettings,
    calibreCover?: CalibreCoverNow | null,
    /** The AI's values; undefined = read the stored ones (when the AI step decided this book). */
    ai?: (Stage4AiValues & { asked: boolean }) | null,
  ): { proposals: Stage4Proposal[]; decision: ReturnType<typeof decideStage4> } | null {
    const book = this.book(uuid);
    const ref = this.loadRef(p.libraryId, uuid);
    const ev = this.loadOnline(p.libraryId, uuid);
    if (!book || !ref?.file || !ev) return null;
    const record = this.record(book, ref.file, ev);
    const decision = decideStage4(record);
    const applied = new Map<string, unknown>();
    const appliedLastModified = new Map<string, string | null>();
    // The values written as a best guess (the first On wrote the models' unconfirmed values): a
    // confirmed value may replace them (2026-11-23: (仮)花嫁's volume 3 written 2 and volume 8
    // written with no number were kept by the rules-9 guard on written values).
    const appliedGuess = new Set<string>();
    // The fields Series from RanobeDB wrote (rule A): the book matched to its own RanobeDB entry.
    // A series the reviewed repair list wrote (data-repair.ts) counts the same: proven by hand.
    const appliedRdb = new Set<string>();
    for (const a of this.db
      .prepare(
        `SELECT a.field, a.value_json, a.last_modified_after,
           json_extract(c.evidence_json, '$.unconfirmed') AS guess, c.analysis_id AS by
         FROM applied_values a LEFT JOIN proposed_changes c ON c.id = a.change_id
         WHERE a.library_id = ? AND a.calibre_uuid = ?`,
      )
      .all(p.libraryId, uuid) as {
      field: string;
      value_json: string;
      last_modified_after: string | null;
      guess: number | null;
      by: string | null;
    }[]) {
      applied.set(a.field, JSON.parse(a.value_json));
      appliedLastModified.set(a.field, a.last_modified_after);
      if (a.guess) appliedGuess.add(a.field);
      if (a.by?.startsWith('rdb-series:') || a.by?.startsWith(DATA_REPAIR_PREFIX))
        appliedRdb.add(a.field);
    }
    // Every name the proposals ask for: the final authors too, which may be the models' (a book
    // whose authors stage 4 changed got no reading: 487 books, among them 西尾維新's whose Calibre
    // author was 「Desconhecido」; the live run of 2026-11-22 proposed them only once Calibre had
    // the written name).
    const readings = new ReadingLookup(this.db);
    const fc = ref.cover ?? null;
    const cover =
      ev.cover && ev.cover.width
        ? {
            fileSide: fc ? Math.max(fc.width, fc.height) : null,
            fileDhash: fc?.dhash ?? null,
            storeSide: Math.max(ev.cover.width ?? 0, ev.cover.height ?? 0),
            storeDhash: ev.cover.dhash ?? null,
            distance: hammingHex(fc?.dhash ?? null, ev.cover.dhash ?? null),
            url: ev.cover.url,
          }
        : null;
    // Another edition's listing gives the book neither its link nor its store ids.
    const edition = this.listingEdition(p.libraryId, book, ref.file, ev, record, decision);
    const accepted = edition ? null : ev.bookmeter.accepted;
    const converted = convertedKindOf(this.db, uuid);
    const stores = edition
      ? {}
      : Object.fromEntries(
          Object.entries(ev.bookmeter.stores ?? {}).filter(
            ([k]) => !storeHeldOnImport(converted, k),
          ),
        );
    const asin =
      (decision.trace.amazonIdentified ? (ev.amazon.product?.asin as string | null) : null) ??
      book.identifiers.amazon_jp ??
      null;
    // Never an ISBN whose own record (openBD, read by Ids of another volume) is another volume of
    // the book's series, nor the Natively page found by it.
    const otherVolume = this.refusesId(p.libraryId, book);
    const storeIsbn = stores.isbn ?? null;
    const isbn = storeIsbn && !otherVolume('isbn', storeIsbn) ? storeIsbn : null;
    const proposals = proposeStage4({
      book,
      extras: this.extras?.get(book.calibreId) ?? null,
      record,
      decision,
      bookmeter: accepted ? { id: accepted.id, stores } : null,
      heldListing: edition ? { why: edition, ids: listingIdMap(ev) } : null,
      natively: this.nativelyFor(asin, isbn),
      readings,
      cover,
      applied,
      appliedLastModified,
      appliedGuess,
      appliedRdb,
      calibreCover,
      ai: ai === undefined ? storedAiValues(this.db, `${p.libraryId}:${uuid}`) : ai,
      spelling: this.snapshot ? spellingLookup(this.snapshot.names) : undefined,
      seriesSpelling: this.seriesSpelling(p),
      mergedSeries: this.mergedSeries(p.libraryId),
      mergedInto: this.mergedInto(p.libraryId),
      calibreSplit: this.calibreSplit(p.libraryId),
      heldElsewhere: this.heldElsewhere(p.libraryId, uuid),
      takenOff: this.takenOff(p.libraryId, uuid),
      otherVolume,
      seriesOrder: seriesChoiceOf(this.db, p.libraryId, uuid),
      seriesCredits: this.seriesCredits(book, settings),
      seriesHeld: (name: string) => this.seriesHeld(name),
      sameDistance: settings.covers.sameDistance,
      smallCoverPx: settings.fetch.smallCoverPx,
    });
    return {
      proposals:
        converted === 'import'
          ? importNamesKept(
              proposals.filter(
                (x) =>
                  !importGuess(x) &&
                  !novelRecordOnImport(x.field, record.amazon?.product?.breadcrumbs),
              ),
              book,
              this.othersInSeries(book),
            )
          : proposals,
      decision,
    };
  }

  /** The accepted 読書メーター listing against the book's edition (listing-edition.ts; holds only). */
  private listingEdition(
    libraryId: string,
    book: Stage2Book,
    file: NonNullable<RefEvidence['file']>,
    ev: OnlineEvidence,
    record: ReturnType<Stage4Analysis['record']>,
    decision: ReturnType<typeof decideStage4>,
  ): string | null {
    const id = ev.bookmeter.accepted?.id;
    // A match asked again that a review marked right is the book's (bookmeter-reask.ts).
    const again = ev.bookmeter.reask;
    if (!id || (again?.applied && again.reviewed?.right)) return null;
    const hit = bookmeterAnswers(ev).find((h) => h.id === id);
    if (!hit) return null;
    const stores = ev.bookmeter.stores ?? {};
    if (
      convertedKindOf(this.db, book.uuid) === 'import' &&
      specialEditionListing(hit.title, stores, book)
    )
      return 'The 読書メーター listing is a special edition the book’s title does not name';
    const own = Object.fromEntries(
      evidenceStoreIds(
        decision,
        record,
        { t: decision.values.t, se: decision.values.se },
        null,
        null,
      ).filter((e): e is [string, string] => !!e[1] && e[0] !== 'bookwalker'),
    );
    const str = (v: unknown): string[] =>
      (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && x !== '');
    return listingEdition(
      {
        titles: [book.title, ...str(file.opf_title)],
        publishers: [...str(book.publisher), ...str(file.publishers)],
        amazonTitle: decision.trace.amazonIdentified
          ? ((ev.amazon.product?.title as string | null | undefined) ?? null)
          : null,
        identifiers: { ...own, ...book.identifiers },
        comic: MANGA_FORMATS.has(decision.values.fmt) || book.tags.includes('マンガ'),
        text: [...str(file.front_text), ...str(file.colophon_text)].join('\n'),
        pictures: this.filePictures(libraryId, book.uuid),
      },
      {
        title: hit.title,
        pages: hit.pages ?? null,
      },
      stores,
    );
  }

  /** The pictures in the book's file when it is pictures only (stage 3's count), or null. */
  private filePictures(libraryId: string, uuid: string): number | null {
    const r = this.db
      .prepare(
        `SELECT image_entries AS n FROM text_facts
         WHERE library_id = ? AND calibre_uuid = ? AND error IS NULL AND image_only = 1`,
      )
      .get(libraryId, uuid) as { n: number | null } | undefined;
    return r?.n ?? null;
  }

  /**
   * The ids of the book's first 読書メーター listing, its own included, when it is another
   * edition's: every card asks before it adds an id (heldElsewhere), so none adds what stage 4 held
   * (Store links in a series: ミニスカ宇宙海賊's 朝日ノベルズ ISBNs).
   */
  private otherEditionIds(libraryId: string, uuid: string): Record<string, string> {
    const book = this.book(uuid);
    const ref = this.loadRef(libraryId, uuid);
    const ev = this.loadOnline(libraryId, uuid);
    if (!book || !ref?.file || !ev?.bookmeter.accepted) return {};
    const record = this.record(book, ref.file, ev);
    const other = this.listingEdition(libraryId, book, ref.file, ev, record, decideStage4(record));
    return other ? listingIdMap(ev) : {};
  }

  /** Whether the match found by asking again waits for a review: not proven, or another edition's. */
  private reaskUnproven(libraryId: string, book: Stage2Book, ev: OnlineEvidence): boolean {
    const x = ev.bookmeter.reask!;
    if (!reaskProven(x, book.identifiers, book.title, book.authors)) return true;
    const file = this.loadRef(libraryId, book.uuid)?.file;
    if (!file) return true;
    const { hits, listing, accepted, stores } = x;
    const asked = { ...ev, bookmeter: { ...ev.bookmeter, hits, listing, accepted, stores } };
    const record = this.record(book, file, asked);
    return !!this.listingEdition(libraryId, book, file, asked, record, decideStage4(record));
  }

  private creditsCache: {
    snapshot: unknown;
    extras: unknown;
    bySeries: Map<string, { books: number; names: Map<string, { name: string; n: number }> }>;
    byKey: Map<string, { name: string; numbers: Set<number> }>;
  } | null = null;
  /** Cleanup leftovers, item 4e: a series of this library by name (Calibre's spelling, numbers). */
  private seriesHeld(name: string): { name: string; numbers: ReadonlySet<number> } | null {
    this.seriesTables();
    return this.creditsCache?.byKey.get(seriesKey(name)) ?? null;
  }
  private seriesTables(): void {
    if (!this.snapshot || !this.extras) return;
    if (this.creditsCache?.snapshot === this.snapshot && this.creditsCache.extras === this.extras)
      return;

    const bySeries = new Map<
      string,
      { books: number; names: Map<string, { name: string; n: number }> }
    >();
    for (const b of this.snapshot.books.values()) {
      const s = this.extras.get(b.calibreId)?.series;
      if (!s) continue;
      let e = bySeries.get(s);
      if (!e) bySeries.set(s, (e = { books: 0, names: new Map() }));
      e.books++;
      for (const a of new Set(b.authors.map((x) => NA(x)))) {
        const name = b.authors.find((x) => NA(x) === a) ?? a;
        const c = e.names.get(a);
        if (c) c.n++;
        else e.names.set(a, { name, n: 1 });
      }
    }
    const byKey = new Map<string, { name: string; numbers: Set<number> }>();
    for (const b of this.snapshot.books.values()) {
      const x = this.extras.get(b.calibreId);
      if (!x?.series) continue;
      const k = seriesKey(x.series);
      let e = byKey.get(k);
      if (!e) byKey.set(k, (e = { name: x.series, numbers: new Set() }));
      e.numbers.add(x.seriesIndex ?? 1);
    }
    this.creditsCache = { snapshot: this.snapshot, extras: this.extras, bySeries, byKey };
  }

  /**
   * Cleanup leftovers, item 3: the people most of the book's series-mates (Calibre's series, this
   * library) hold as authors, the book itself not counted: at least
   * settings.checks.seriesCreditShare of them and seriesCreditMinBooks books. Built once per
   * snapshot.
   */
  private seriesCredits(book: Stage2Book, settings: CleanupSettings): string[] {
    const series = this.extras?.get(book.calibreId)?.series ?? null;
    if (!series || !this.snapshot || !this.extras) return [];
    this.seriesTables();
    const e = this.creditsCache!.bySeries.get(series);
    if (!e) return [];
    const own = new Set(book.authors.map((x) => NA(x)));
    const mates = e.books - 1;
    const { seriesCreditShare: share, seriesCreditMinBooks: min } = settings.checks;
    const out: string[] = [];
    for (const [key, c] of e.names) {
      if (own.has(key)) continue;
      if (c.n >= min && c.n >= share * mates) out.push(c.name);
    }
    return out;
  }

  /** How many other books of this library Calibre holds in the book's series. */
  private othersInSeries(book: Stage2Book): number {
    const series = this.extras?.get(book.calibreId)?.series ?? null;
    if (!series) return 0;
    this.seriesTables();
    return Math.max(0, (this.creditsCache?.bySeries.get(series)?.books ?? 1) - 1);
  }

  private mergedCache: {
    lib: string;
    stamp: string;
    map: Map<string, Set<string>>;
    into: Map<string, string>;
  } | null = null;
  /**
   * The series merged into another name (tier 4, Part 3: series under two names, and the series
   * editor's merges): the kept name's key -> the merged names' keys. Read again when a merge is
   * recorded (the count and the latest time stand in for a change; one indexed read per book).
   */
  mergedSeries(libraryId: string): Map<string, Set<string>> | null {
    const stamp = this.db
      .prepare(
        `SELECT COUNT(*) || ':' || IFNULL(MAX(decided_at), 0) || ':' ||
           (SELECT COUNT(*) || ':' || IFNULL(MAX(since), 0) FROM user_fields
             WHERE library_id = ? AND field = 'series') AS s
         FROM series_pair_decisions WHERE library_id = ? AND decision = 'merged'`,
      )
      .get(libraryId, libraryId) as { s: string };
    if (this.mergedCache?.lib === libraryId && this.mergedCache.stamp === stamp.s)
      return this.mergedCache.map;
    const map = new Map<string, Set<string>>();
    const into = new Map<string, string>();
    for (const r of this.db
      .prepare(
        `SELECT name_a, name_b, decided_by, kept FROM series_pair_decisions WHERE library_id = ? AND decision = 'merged'`,
      )
      .all(libraryId) as {
      name_a: string;
      name_b: string;
      decided_by: string;
      kept: string | null;
    }[]) {
      const [short, long] =
        seriesKey(r.name_a).length <= seriesKey(r.name_b).length
          ? [r.name_a, r.name_b]
          : [r.name_b, r.name_a];
      // A merge the rules recorded of an edition into its main series does not stand (series
      // pairs keep an edition apart since 2026-12-02); one you chose does.
      if (r.decided_by === 'rules' && pairGroup(short, long).group === 'spinoff') continue;
      // The name the merge kept (recorded since cleanup.db 68), else the short name as before.
      const keptName = r.kept ?? commonName(short, long).name;
      const kept = seriesKey(keptName);
      const other = kept === seriesKey(short) ? seriesKey(long) : seriesKey(short);
      map.set(kept, (map.get(kept) ?? new Set()).add(other));
      into.set(other, keptName);
    }
    // A merged-away name the user set on a book since is theirs: new books are not pushed into
    // the kept name against it (2026-11-28: the user set ヘルモード ～…～ back on all 10 merged
    // books, and 朝倉恭介VS川瀬雅彦 on its 5; a new copy must follow them, not the merge).
    for (const r of this.db
      .prepare(`SELECT value_json FROM user_fields WHERE library_id = ? AND field = 'series'`)
      .all(libraryId) as { value_json: string | null }[]) {
      const name = r.value_json
        ? ((JSON.parse(r.value_json) as { name?: string | null } | null)?.name ?? null)
        : null;
      if (name) into.delete(seriesKey(name));
    }
    this.mergedCache = { lib: libraryId, stamp: stamp.s, map, into };
    return map;
  }

  private textPairCache: {
    lib: string;
    at: number;
    map: Map<string, PairAnswer>;
  } | null = null;

  /** Stage 3's answers are read again on the next use (the shared-ids recheck before writing). */
  forgetTextPairs(): void {
    this.textPairCache = null;
  }

  /**
   * Stage 3's answers for pairs of the library (`<uuid>|<uuid>`, sorted): one text (duplicate,
   * both kept) or two (different, never the same book). Read again after 10 minutes; the
   * shared-ids pass reads them in slices first (`prepareSharedIds`), so only stage 4's own check
   * of a value another book holds ever reads them in one go (85 ms on the live copy).
   */
  textPairs(libraryId: string, now = Date.now()): Map<string, PairAnswer> {
    if (this.textPairCache?.lib === libraryId && now - this.textPairCache.at < PAIRS_MAX_AGE_MS)
      return this.textPairCache.map;
    const map = new Map<string, PairAnswer>();
    const both = getSettings(this.db).duplicates.bothWays;
    const page = this.pairPage();
    for (let after = 0; ; ) {
      const rows = page.all(after, libraryId) as PairRow[];
      if (!rows.length) break;
      for (const r of rows) putPair(map, r, both);
      after = rows[rows.length - 1].id;
    }
    this.textPairCache = { lib: libraryId, at: now, map };
    return map;
  }

  private pairPage() {
    return this.db.prepare(
      `SELECT id, a_uuid, b_uuid, class, rule, a_in_b, b_in_a FROM content_pairs WHERE id > ? AND library_id = ?
         AND class IN ('duplicate', 'keep_both', 'different', 'never') ORDER BY id LIMIT ${PAIRS_PAGE}`,
    );
  }

  /**
   * Shared ids: stage 3's answers and the library's title index read in slices with a turn of
   * the event loop between them (a library-wide loop on the main thread: the server's stalls),
   * before the pass's steps read them.
   */
  async prepareSharedIds(libraryId: string, now = Date.now()): Promise<void> {
    if (
      !(this.textPairCache?.lib === libraryId && now - this.textPairCache.at < PAIRS_MAX_AGE_MS)
    ) {
      const map = new Map<string, PairAnswer>();
      const both = getSettings(this.db).duplicates.bothWays;
      const page = this.pairPage();
      for (let after = 0; ; ) {
        const rows = page.all(after, libraryId) as PairRow[];
        if (!rows.length) break;
        for (const r of rows) putPair(map, r, both);
        after = rows[rows.length - 1].id;
        await new Promise((res) => setImmediate(res));
      }
      this.textPairCache = { lib: libraryId, at: now, map };
    }
    const snap = this.loadSnapshot(libraryId);
    const stamp = this.snapshotMtime;
    if (this.sidIndex?.lib === libraryId && this.sidIndex.stamp === stamp) return;
    const map = new Map<string, string[]>();
    let t0 = performance.now();
    for (const b of snap.books.values()) {
      this.indexSidBook(map, b);
      if (performance.now() - t0 > 20) {
        await new Promise((res) => setImmediate(res));
        // The snapshot changed meanwhile: the next call starts again from it.
        if (this.snapshotMtime !== stamp) return;
        t0 = performance.now();
      }
    }
    this.sidIndex = { lib: libraryId, stamp, map };
  }

  private indexSidBook(map: Map<string, string[]>, b: Stage2Book): void {
    const ex = this.extras?.get(b.calibreId);
    for (const k of matchKeys({
      titles: [b.title],
      series: ex?.series ?? null,
      index: ex?.series ? (ex.seriesIndex ?? null) : null,
    })) {
      const g = map.get(k);
      if (g) g.push(b.uuid);
      else map.set(k, [b.uuid]);
    }
  }

  /** The rules' reading of stage 3's answers. */
  textPair(libraryId: string): TextPair {
    const m = this.textPairs(libraryId);
    return (a, b) => m.get([a, b].sort().join('|')) ?? null;
  }

  /**
   * The Calibre books of the library holding a value under a key (the reader's index). The plan
   * is fixed: the planner's own walked every present source of the library per call (213 ms on
   * the live copy, 0.2 ms this way).
   */
  holdersOf(libraryId: string, key: string, value: string): string[] {
    if (!this.deps.main) return [];
    return (
      this.deps.main
        .prepare(
          `SELECT bs.calibre_uuid AS u FROM book_identifiers bi INDEXED BY book_identifiers_type_value
           CROSS JOIN book_sources bs INDEXED BY book_sources_book ON bs.book_id = bi.book_id
           WHERE bi.type = ? AND bi.value = ? AND bs.kind = 'calibre' AND bs.library_id = ?
             AND bs.missing_at IS NULL AND bs.calibre_uuid IS NOT NULL`,
        )
        .all(key, value, libraryId) as { u: string }[]
    ).map((r) => r.u);
  }

  /** One book as the shared-ids rules read it, or null when the snapshot has none. */
  sidBook(libraryId: string, uuid: string): SidBook | null {
    this.loadSnapshot(libraryId);
    const book = this.book(uuid);
    if (!book) return null;
    const ref = this.loadRef(libraryId, uuid);
    const ev = this.loadOnline(libraryId, uuid);
    const evidence: Record<string, string[]> = {};
    const titles = [book.title];
    if (typeof ref?.file?.opf_title === 'string' && ref.file.opf_title)
      titles.push(ref.file.opf_title);
    if (ref?.file && ev) {
      const record = this.record(book, ref.file, ev);
      const d = decideStage4(record);
      const accepted = ev.bookmeter.accepted;
      const asin =
        (d.trace.amazonIdentified ? (ev.amazon.product?.asin as string | null) : null) ??
        book.identifiers.amazon_jp ??
        null;
      for (const [k, v] of evidenceStoreIds(
        d,
        record,
        { t: d.values.t, se: d.values.se },
        accepted ? { id: accepted.id, stores: ev.bookmeter.stores ?? {} } : null,
        this.nativelyFor(asin, ev.bookmeter.stores?.isbn ?? null),
      ))
        if (v) evidence[k] = [...(evidence[k] ?? []), v];
    }
    const colophon = [ref?.file?.colophon_text, ref?.file?.front_text]
      .filter((t): t is string => typeof t === 'string')
      .join(' ');
    const ex = this.extras?.get(book.calibreId);
    return {
      uuid,
      calibreId: book.calibreId,
      titles,
      series: ex?.series ?? null,
      index: ex?.series ? (ex.seriesIndex ?? null) : null,
      evidence,
      printedIsbns: printedIsbns(colophon),
      chars: readerChars(this.deps.main ?? null, libraryId, uuid),
    };
  }

  private sidIndex: { lib: string; stamp: number; map: Map<string, string[]> } | null = null;
  /**
   * Shared ids: the library's books by the keys a looked-up record is matched with (matchKeys of
   * Calibre's title and series number), read again with the snapshot. The books a record's keys
   * match, as the rules read them.
   */
  sidElsewhere(libraryId: string): (keys: Set<string>) => SidBook[] {
    const snap = this.loadSnapshot(libraryId);
    // The index prepareSharedIds builds in slices, even from the snapshot before (its next call
    // builds it again): built here in one go only when there is none (a rebuild on the main
    // thread held a step 868 ms, 2026-11-29). A book the old index misses only leaves a value
    // listed: the holders' loss never rests on it.
    if (!this.sidIndex || this.sidIndex.lib !== libraryId) {
      const map = new Map<string, string[]>();
      for (const b of snap.books.values()) this.indexSidBook(map, b);
      this.sidIndex = { lib: libraryId, stamp: this.snapshotMtime, map };
    }
    const map = this.sidIndex.map;
    return (keys) => {
      const uuids = new Set<string>();
      for (const k of keys) for (const u of map.get(k) ?? []) uuids.add(u);
      return [...uuids]
        .map((u) => this.sidBookTitles(u, libraryId))
        .filter((b): b is SidBook => !!b);
    };
  }

  /** A book as the shared-ids rules compare it, without its store evidence (cheap). */
  private sidBookTitles(uuid: string, libraryId: string): SidBook | null {
    const book = this.book(uuid);
    if (!book) return null;
    const ex = this.extras?.get(book.calibreId);
    return {
      uuid,
      calibreId: book.calibreId,
      titles: [book.title],
      series: ex?.series ?? null,
      index: ex?.series ? (ex.seriesIndex ?? null) : null,
      evidence: {},
      printedIsbns: [],
      chars: readerChars(this.deps.main ?? null, libraryId, uuid),
    };
  }

  /**
   * Whether another book of the library holds the value and is not this book's copy or edition
   * (stage 4 never adds such a value: the user, 2026-11-28).
   */
  /**
   * The store ids a cleanup change written to Calibre took off this book or replaced (Ids of
   * another volume, Bookmeter links, Store ids on several books…): stage 4 never adds them again
   * (rules 20's live run, 2026-12-02: 10 such ids back in its automatic proposals).
   */
  takenOff(libraryId: string, uuid: string): (key: string, value: string) => boolean {
    const gone = new Set<string>();
    for (const r of this.db
      .prepare(
        `SELECT old_json, new_json FROM proposed_changes INDEXED BY proposed_changes_book
         WHERE library_id = ? AND calibre_uuid = ? AND field = 'identifiers' AND state = 'applied'`,
      )
      .all(libraryId, uuid) as { old_json: string | null; new_json: string | null }[]) {
      const o = (r.old_json ? JSON.parse(r.old_json) : null) as Record<string, string> | null;
      const n = (r.new_json ? JSON.parse(r.new_json) : null) as Record<string, string> | null;
      for (const [k, v] of Object.entries(o ?? {})) if (v && n?.[k] !== v) gone.add(`${k}\n${v}`);
    }
    return (key, value) => gone.has(`${key}\n${value}`);
  }

  /**
   * The ids the user gave to other books on the "Ids on several books" list of two editions
   * (shared_ids_choices, cleanup.db 66): this book was one of the set and is not among the books
   * chosen. No pass ever puts such an id on it (the user, 2026-12-04: editions that split a work
   * differently never share an id).
   */
  chosenAway(libraryId: string, uuid: string): (key: string, value: string) => boolean {
    const away = this.choicesAway(libraryId).get(uuid);
    // And a value the repair step took off as proven wrong (taken-off.ts, 2026-12-22): read only
    // when asked about, once per book.
    let repaired: ((key: string, value: string) => boolean) | null = null;
    return (key, value) => {
      if (away?.has(`${key}\n${value}`)) return true;
      repaired ??= repairRemoved(this.db, libraryId, uuid);
      return repaired(key, value);
    };
  }

  private choiceCache: { lib: string; stamp: string; map: Map<string, Set<string>> } | null = null;
  /** Per book, the ids chosen for other books of its set (read again when the choices change). */
  private choicesAway(libraryId: string): Map<string, Set<string>> {
    try {
      const s = this.db
        .prepare(
          'SELECT COUNT(*) AS n, MAX(decided_at) AS t FROM shared_ids_choices WHERE library_id = ?',
        )
        .get(libraryId) as { n: number; t: number | null };
      const stamp = `${s.n}:${s.t ?? 0}`;
      const c = this.choiceCache;
      if (c && c.lib === libraryId && c.stamp === stamp) return c.map;
      const map = new Map<string, Set<string>>();
      for (const r of this.db
        .prepare(
          'SELECT key, value, books_json, owners_json FROM shared_ids_choices WHERE library_id = ?',
        )
        .all(libraryId) as {
        key: string;
        value: string;
        books_json: string;
        owners_json: string;
      }[]) {
        const owners = JSON.parse(r.owners_json) as string[];
        for (const u of JSON.parse(r.books_json) as string[]) {
          if (owners.includes(u)) continue;
          if (!map.has(u)) map.set(u, new Set());
          map.get(u)!.add(`${r.key}\n${r.value}`);
        }
      }
      this.choiceCache = { lib: libraryId, stamp, map };
      return map;
    } catch {
      // cleanup.db before 66 (tests on older copies): no choices.
      return new Map();
    }
  }

  heldElsewhere(libraryId: string, uuid: string): (key: string, value: string) => boolean {
    const away = this.chosenAway(libraryId, uuid);
    let edition: Record<string, string> | null = null;
    // Every card asks here before it adds an id, so none adds an imported comic a shop link.
    const converted = convertedKindOf(this.db, uuid);
    return (key, value) => {
      if (storeHeldOnImport(converted, key)) return true;
      if (away(key, value)) return true;
      if (key === 'bookmeter' || LISTING_STORE_KEYS.has(key)) {
        edition ??= this.otherEditionIds(libraryId, uuid);
        if (edition[key] === value) return true;
      }
      const others = this.holdersOf(libraryId, key, value).filter((u) => u !== uuid);
      if (!others.length) return false;
      const me = this.sidBook(libraryId, uuid);
      if (!me) return false;
      const pair = this.textPair(libraryId);
      return others.some((o) => {
        const ob = this.sidBook(libraryId, o);
        return !!ob && !sameBook(me, ob, pair);
      });
    };
  }

  private splitCache: {
    extras: Map<number, Stage4Extras> | null;
    map: Map<string, string>;
  } | null = null;
  /**
   * The series Calibre holds under two spellings or more now, by key -> the one spelling (one
   * spelling per series's own rules over Calibre's names: whole names first, then most books). A
   * series written under two spellings stayed split, each side kept as written (2026-11-28:
   * 最強少年はチートな(元)/（元）貴族だった 5/3, のんべんだらりな転生者 ~/～ 5/1, the user's ？ on 2 of
   * 3 辺境モブ貴族…, Ｓ＆Ｍシリーズ 9 / S&Mシリーズ 1). Read again with the snapshot.
   */
  calibreSplit(libraryId: string): Map<string, string> {
    this.loadSnapshot(libraryId);
    const extras = this.extras;
    if (this.splitCache && this.splitCache.extras === extras) return this.splitCache.map;
    const counts = new Map<string, number>();
    for (const ex of extras?.values() ?? [])
      if (ex.series) counts.set(ex.series, (counts.get(ex.series) ?? 0) + 1);
    // R4 (series audit, 2026-12-03): the user's own spelling is the one spelling (辺境モブ貴族…？ on
    // 2 books by the user, ? on 1 by stage 4), and a split-off series takes its parent's spelling
    // for the shared part (本好きの下剋上~…~ 短編集 under 本好きの下剋上 〜…〜).
    const user: string[] = [];
    for (const r of this.db
      .prepare(`SELECT value_json FROM user_fields WHERE library_id = ? AND field = 'series'`)
      .all(libraryId) as { value_json: string | null }[]) {
      const name = r.value_json
        ? ((JSON.parse(r.value_json) as { name?: string | null } | null)?.name ?? null)
        : null;
      if (name) user.push(name);
    }
    const map = calibreSpellings(counts, user);
    this.splitCache = { extras, map };
    return map;
  }

  /**
   * The merged-away names' keys -> the kept name as written (series_pair_decisions 'merged'). A
   * decision naming a merged-away series writes the kept name, whatever Calibre holds now: new
   * arrivals' copies, which have no series, were written under the merged-away name after the
   * merge (2026-11-28: 27 books in 5 pairs, e.g. 忘却探偵シリーズ and all of ヘルモード).
   */
  mergedInto(libraryId: string): Map<string, string> | null {
    this.mergedSeries(libraryId);
    return this.mergedCache?.lib === libraryId ? this.mergedCache.into : null;
  }

  /**
   * Series under two names (tier 4, Part 3): every book of the library with its series as
   * Calibre holds it now (the reader's snapshot), or null before the snapshot is read.
   */
  seriesPairBooks(libraryId: string): SpLibraryBook[] | null {
    let snap: Stage2Snapshot;
    try {
      snap = this.loadSnapshot(libraryId);
    } catch {
      return null;
    }
    const out: SpLibraryBook[] = [];
    for (const b of snap.books.values()) {
      const ex = this.extras?.get(b.calibreId);
      out.push({
        uuid: b.uuid,
        calibreId: b.calibreId,
        title: b.title,
        authors: b.authors,
        identifiers: b.identifiers,
        series: ex?.series ?? null,
        index: ex?.series ? (ex.seriesIndex ?? null) : null,
      });
    }
    return out;
  }

  /**
   * One book's stage-4 facts for the series pairs: its kind and own titles as the series order
   * reads them, and the store records stage 4 accepted as the book (a rejected search pick is
   * another book: stop 1 found a magazine issue saved for ナポレオン・ソロ).
   */
  seriesPairFacts(libraryId: string, uuid: string): SpFacts | null {
    const p = this.progress();
    const book = this.book(uuid);
    if (!p || !book) return null;
    const ex = this.extras?.get(book.calibreId);
    const sb = ex?.series
      ? this.seriesBook(p, uuid, {
          name: ex.series,
          index: ex.seriesIndex ?? null,
          title: book.title,
          proposedSeries: true,
        })
      : null;
    const ref = this.loadRef(libraryId, uuid)?.file ?? null;
    const ev = ref ? this.loadOnline(libraryId, uuid) : null;
    if (!ref || !ev)
      return sb
        ? {
            kind: sb.kind,
            own: sb.own,
            amazonSeries: null,
            ranobedbSeries: null,
            bookwalkerUrl: null,
            asin: null,
          }
        : null;
    const rec = this.record(book, ref, ev);
    const trace = decideStage4(rec).trace;
    const product = trace.amazonIdentified ? (ev.amazon.product ?? null) : null;
    const rdbId = trace.ranobedbIdentified ? ev.ranobedb.book?.series?.id : undefined;
    const rdbName = trace.ranobedbIdentified
      ? (ev.ranobedb.series?.title_orig ?? ev.ranobedb.book?.series?.title_orig)
      : null;
    return {
      kind: sb?.kind ?? 'full',
      own: sb?.own ?? [book.title],
      amazonSeries: product?.series
        ? product.series.replace(/^全\d+冊中\d+番目の本\s*/u, '').trim() || null
        : null,
      ranobedbSeries:
        rdbId !== undefined && rdbId !== null
          ? { id: String(rdbId), name: typeof rdbName === 'string' ? rdbName : null }
          : null,
      bookwalkerUrl: bwIdentified(rec) ? (ev.bookwalker.detail?.url ?? null) : null,
      asin: (product?.asin as string | null | undefined) ?? null,
    };
  }

  private spellingCache: { at: number; map: Map<string, string> } | null = null;
  /** The AI step's chosen spelling per series (series-spelling.ts), or null before it chose. */
  private seriesSpelling(p: Stage4Progress): Map<string, string> | null {
    const s = (
      p as { ai?: { seriesSpelling?: { at: number; names: Record<string, string> } | null } }
    ).ai?.seriesSpelling;
    if (!s) return null;
    if (this.spellingCache?.at !== s.at)
      this.spellingCache = { at: s.at, map: new Map(Object.entries(s.names)) };
    return this.spellingCache.map;
  }

  /**
   * Every Calibre book's series as stage 4 On would leave it, before the one-spelling choice:
   * an automatic series proposal's decided name, else Calibre's name now (WP20e).
   */
  seriesAfterOn(p: Stage4Progress): { uuid: string; after: string | null; now: string | null }[] {
    const snap = this.loadSnapshot(p.libraryId);
    const extras = this.extras;
    const proposed = new Map<string, string | null>();
    for (const r of this.db
      .prepare(
        `SELECT calibre_uuid, new_json, evidence_json FROM proposed_changes
         WHERE stage = 4 AND library_id = ? AND field = 'series' AND state = 'proposed' AND class = 'auto'`,
      )
      .all(p.libraryId) as {
      calibre_uuid: string;
      new_json: string;
      evidence_json: string | null;
    }[]) {
      const v = JSON.parse(r.new_json) as { name?: string | null } | null;
      const ev = r.evidence_json
        ? (JSON.parse(r.evidence_json) as { spelling?: { asDecided?: string | null } })
        : {};
      proposed.set(
        r.calibre_uuid,
        ev.spelling && 'asDecided' in ev.spelling
          ? (ev.spelling.asDecided ?? null)
          : (v?.name ?? null),
      );
    }
    const out: { uuid: string; after: string | null; now: string | null }[] = [];
    for (const b of snap.books.values()) {
      const now = extras?.get(b.calibreId)?.series ?? null;
      out.push({ uuid: b.uuid, after: proposed.has(b.uuid) ? proposed.get(b.uuid)! : now, now });
    }
    return out;
  }

  /**
   * Every Calibre book's series name, number and title as stage 4 On leaves them (series-order
   * follow-up): an automatic proposal's values, else what the cleanup wrote (applied_values: a
   * number written empty shows as 1 in Calibre), else Calibre's own. Spelled as chosen.
   * A series proposal held as a best guess or by the step's own review counts as the book's series
   * here too: the step decides it again (sure, a guess or review). Read as Calibre's, the step left the book out, the
   * next decision had no step's choice, and the models' number came back automatic (2026-12-02:
   * 23 held best guesses, To LOVEる ダークネス 11 -> To LOVEる―とらぶる―ダークネス 11, ドラえもん 1 ->
   * 藤子・F・不二雄大全集 1, 本好きの下剋上 〜…〜 27 -> 本好きの下剋上 27, and 魔術士オーフェンはぐれ旅
   * 新装版1 held as "another book also prints 1" into the main series; each decision flipped them).
   */
  seriesStateAfterOn(
    p: Stage4Progress,
  ): Map<string, { name: string | null; index: number | null; title: string; proposed: boolean }> {
    const snap = this.loadSnapshot(p.libraryId);
    const extras = this.extras;
    const spell = this.seriesSpelling(p);
    const proposed = new Map<string, { name: string | null; index: number | null }>();
    const titles = new Map<string, string>();
    for (const r of this.db
      .prepare(
        `SELECT calibre_uuid, field, new_json FROM proposed_changes
         WHERE stage = 4 AND library_id = ? AND field IN ('series', 'title') AND state = 'proposed'
           AND (class = 'auto' OR (field = 'series' AND (
             (json_extract(evidence_json, '$.unconfirmed') IS NOT NULL
               AND json_extract(evidence_json, '$.unconfirmed') <> 0)
             OR json_extract(evidence_json, '$.seriesOrder') IS NOT NULL)))`,
      )
      .all(p.libraryId) as { calibre_uuid: string; field: string; new_json: string }[]) {
      const v = JSON.parse(r.new_json) as unknown;
      if (r.field === 'title' && typeof v === 'string') titles.set(r.calibre_uuid, v);
      else if (r.field === 'series') {
        const s = v as { name?: string | null; index?: number | null } | null;
        proposed.set(r.calibre_uuid, { name: s?.name ?? null, index: s?.index ?? null });
      }
    }
    const out = new Map<
      string,
      {
        name: string | null;
        index: number | null;
        title: string;
        proposed: boolean;
        proposedSeries?: boolean;
      }
    >();
    for (const b of snap.books.values()) {
      const ex = extras?.get(b.calibreId);
      const title = titles.get(b.uuid) ?? b.title;
      const pr = proposed.get(b.uuid);
      if (pr) {
        const name = pr.name && spell ? spellingOf(spell, pr.name) : pr.name;
        out.set(b.uuid, {
          name,
          index: name ? pr.index : null,
          title,
          proposed: true,
          proposedSeries: true,
        });
        continue;
      }
      // Calibre's number here; seriesBook reads what the cleanup wrote (one book by its key:
      // reading every written value at once took 677 ms of the server at the live size).
      const now = ex?.series ?? null;
      out.set(b.uuid, {
        name: now,
        index: now ? (ex?.seriesIndex ?? null) : null,
        title,
        proposed: titles.has(b.uuid),
      });
    }
    return out;
  }

  /**
   * One book's facts for the series order (series-order.ts), or null when stage 4 has no
   * evidence for it (then its series is Calibre's own and stays as it is).
   */
  seriesBook(
    p: Stage4Progress,
    uuid: string,
    after: { name: string | null; index: number | null; title: string; proposedSeries?: boolean },
  ): SeriesBook | null {
    if (!after.name) return null;
    const book = this.book(uuid);
    // A number the cleanup wrote empty shows as 1 in Calibre: the written value counts (not
    // when a proposal is pending: its number is the one after On).
    const written = after.proposedSeries
      ? undefined
      : (this.db
          .prepare(
            `SELECT value_json, source FROM applied_values WHERE library_id = ? AND calibre_uuid = ? AND field = 'series'`,
          )
          .get(p.libraryId, uuid) as { value_json: string; source: string | null } | undefined);
    const seriesName = after.name;
    // R3 (series audit, 2026-12-03): a series the cleanup wrote with no number, still as written
    // in Calibre and not yours, is the cleanup's own even when stage 4 decides another spelling or
    // no series today (倫敦スコーンの謎: written 〈小市民〉シリーズ, decided 小市民シリーズ; 地にはマのつく星が降る！:
    // written （マ）シリーズ, decided ㋮シリーズ). Read as Calibre's own, the step never numbered it and
    // only listed it ("No number, and the cleanup did not decide this book's series").
    let writtenNoNumber = false;
    if (written) {
      const s = JSON.parse(written.value_json) as { name?: string | null; index?: number | null };
      if (s?.name && N(s.name) === N(seriesName)) {
        after = { ...after, index: s.index ?? null };
        writtenNoNumber =
          (s.index ?? null) === null &&
          written.source !== 'user' &&
          !this.db
            .prepare(
              `SELECT 1 FROM user_fields WHERE library_id = ? AND calibre_uuid = ? AND field = 'series'`,
            )
            .get(p.libraryId, uuid);
      }
    }
    const ref = this.loadRef(p.libraryId, uuid)?.file ?? null;
    const ev = book && ref ? this.loadOnline(p.libraryId, uuid) : null;
    const ai = storedAiValues(this.db, `${p.libraryId}:${uuid}`);
    if (!book) return null;
    const fromAi = (f: 'se' | 'ix' | 't', rulesAuto: boolean): ValueFrom => {
      const a = ai?.[f];
      if (!a) return rulesAuto ? 'store' : 'models';
      if (a.source === 'user') return 'user';
      if (!isConfirmed(f, a)) return 'guess';
      if (a.source === 'rules') return rulesAuto ? 'store' : 'guess';
      return rulesAuto ? 'store' : 'models';
    };
    if (!ref || !ev) {
      return {
        uuid,
        calibreId: book.calibreId,
        name: seriesName,
        index: after.index,
        indexFrom: 'calibre',
        nameFrom: 'calibre',
        kind: 'full',
        own: [book.title],
        title: after.title,
        titleFrom: 'calibre',
        authors: book.authors,
        records: [],
        storeSeries: [],
        pool: [],
        date: null,
      };
    }
    const rec = this.record(book, ref, ev);
    const d = decideStage4(rec);
    // Stage 4's series is this one (its decided name, as spelled): else Calibre's own.
    const decided = (ai?.se?.value as { name?: string | null } | null)?.name ?? d.values.se ?? null;
    const spell = this.seriesSpelling(p);
    const decidedSpelled = decided && spell ? spellingOf(spell, decided) : decided;
    const decidedOurs = decidedIsSeries(
      decided,
      decidedSpelled,
      seriesName,
      this.mergedSeries(p.libraryId),
    );
    const calIndex = this.extras?.get(book.calibreId)?.seriesIndex ?? null;
    // R3: the number is the step's to find (a best guess unless a store or the title backs it);
    // the name stays as written.
    const heldWritten = !decidedOurs && writtenNoNumber && (calIndex === null || calIndex === 1);
    const ours = decidedOurs || heldWritten;
    // The step starts from stage 4's decided number, never from a pending proposal's: that
    // proposal carries the step's own earlier choice (proposals.ts reads stage4_series_order),
    // and read back as the decided number it counted the 〈物語〉 series' parts again on every
    // run (鳥物語 34 -> 38 -> 42, 2026-11-29; Amazon and RanobeDB list it 34).
    const startIndex =
      ours && after.proposedSeries
        ? ai?.ix
          ? ((ai.ix.value as { n?: number | null } | null)?.n ?? null)
          : typeof d.values.ix === 'number'
            ? d.values.ix
            : null
        : after.index;
    const tAi = ai?.t;
    const titleFrom: SeriesBook['titleFrom'] = !tAi
      ? 'file'
      : tAi.source === 'user'
        ? 'user'
        : !isConfirmed('t', tAi)
          ? 'guess'
          : tAi.source === 'both_models'
            ? 'models'
            : 'file';
    const colophon = nfkc(ref.colophon_text || '');
    const own = [
      ref.opf_title,
      ...[...colophon.matchAll(/[『「]([^』」]{2,80})[』」]/gu)].map((m) => m[1]),
    ].filter((t): t is string => !!t);
    const records: string[] = [];
    if (d.trace.amazonIdentified && rec.amazon?.product?.title)
      records.push(rec.amazon.product.title as string);
    if (d.trace.ranobedbIdentified && rec.ranobedb?.book?.title_orig)
      records.push(rec.ranobedb.book.title_orig as string);
    if (ev.bookwalker.detail?.title && d.trace.cleaned.bookwalker)
      records.push(ev.bookwalker.detail.title as string);
    const storeSeries: string[] = [];
    const amzSeries = (rec.amazon?.product?.series as string | undefined) ?? '';
    if (amzSeries) storeSeries.push(amzSeries.replace(/^全\d+冊中\d+番目の本\s*/u, ''));
    const rs = ev.ranobedb.series?.title_orig ?? ev.ranobedb.book?.series?.title_orig;
    if (typeof rs === 'string') storeSeries.push(rs);
    const pool: PoolEntry[] = [];
    for (const [, t] of ev.amazon.search_candidates ?? []) pool.push({ title: t, from: 'amazon' });
    for (const [, t] of ev.bookwalker.search_candidates ?? [])
      pool.push({ title: t, from: 'bookwalker' });
    // A manga series' volumes number the manga, not the book.
    if (!bwMangaForText(ev))
      for (const [, t] of ev.bookwalker.series_candidates ?? [])
        pool.push({ title: t, from: 'bookwalker' });
    for (const x of ev.ranobedb.series?.books ?? [])
      pool.push({
        title: String(x.title_orig ?? ''),
        from: 'ranobedb',
        order: typeof x.sort_order === 'number' ? x.sort_order : null,
        type: typeof x.type === 'string' ? x.type : null,
      });
    for (const [, t] of ev.ranobedb.search_candidates ?? [])
      pool.push({ title: String(t), from: 'ranobedb' });
    const kinds: Record<string, SeriesBook['kind']> = {
      full: 'full',
      sample: 'sample',
      bonus: 'bonus',
      'special edition': 'special edition',
      omnibus: 'omnibus',
    };
    return {
      uuid,
      calibreId: book.calibreId,
      name: seriesName,
      index: startIndex,
      indexFrom: heldWritten ? 'guess' : ours ? fromAi('ix', d.auto.ix) : 'calibre',
      nameFrom: heldWritten ? 'calibre' : ours ? fromAi('se', d.auto.se) : 'calibre',
      kind: kinds[d.values.kind] ?? 'full',
      own,
      title: after.title,
      titleFrom,
      authors: d.values.au,
      records,
      storeSeries,
      pool: pool.filter((e) => e.title),
      date: firstColophonDate(colophon),
      calibreName: this.extras?.get(book.calibreId)?.series ?? null,
      calibreIndex: this.extras?.get(book.calibreId)?.seriesIndex ?? null,
      // A record the rules didn't take but whose title is the book's own is this book too
      // (神様ゲーム: RanobeDB's list placed its three side books, the rules took no record).
      lists: storeListPlaces(
        d.trace.amazonIdentified || sameTitle(rec.amazon?.product?.title, own) ? amzSeries : '',
        d.trace.ranobedbIdentified || sameTitle(ev.ranobedb.book?.title_orig, own)
          ? ev.ranobedb
          : null,
        own,
      ),
    };
  }

  private writeProposals(
    p: Stage4Progress,
    book: Stage2Book,
    proposals: Stage4Proposal[],
    fields?: Set<string>,
  ): void {
    const db = this.db;
    const now = Date.now();
    // A book listed to look up again (stage4/relook.ts): nothing proposed from its old lookups.
    if (relookOpen(db, p.libraryId, book.uuid)) {
      withdrawOwnOpen(db, p.libraryId, book.uuid, p.analysisId);
      return;
    }
    // The book's own rows by the book index. Left to itself SQLite takes proposed_changes_counts
    // (four equal columns) and walks every stage-4 proposal of the field: found live 2026-11-20,
    // ~0.6 s per book mid-run and 1.9 s per book at the library's size (10 fields, PC), against
    // 0.1 ms by the book index; the final pass (8 h 38 min on the page) and every proposal during
    // the lookups blocked the server that long.
    // Only stage 4's own rows (its analysis, the new-arrivals runs' views): the passes over stage
    // 4's answers (Bookmeter links, More direct links, …) keep their open proposals under their
    // own "<pass>:<run>" ids, and deciding again (a rules version) must not delete them
    // (rehearsal of rules 11, 2026-11-25: 6,671 of the Bookmeter links Preview's 6,859 proposals
    // were deleted).
    const del = db.prepare(
      `DELETE FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE stage = 4 AND library_id = ? AND calibre_uuid = ? AND state = 'proposed' AND field = ?
         AND (analysis_id = ? OR analysis_id IS NULL OR analysis_id NOT LIKE '%:%' OR analysis_id LIKE 'arrivals:%')`,
    );
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
         evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, ?)`,
    );
    const all =
      fields ??
      new Set(
        proposals
          .map((x) => x.field)
          .concat([
            'title',
            'authors',
            'illustrator',
            'series',
            'format',
            'kind',
            'description',
            'cover',
            'identifiers',
            'author_sort',
          ]),
      );
    for (const f of all) del.run(p.libraryId, book.uuid, f, p.analysisId);
    for (const x of proposals) {
      if (fields && !fields.has(x.field)) continue;
      ins.run(
        p.libraryId,
        book.calibreId,
        book.uuid,
        x.field,
        JSON.stringify(x.old ?? null),
        JSON.stringify(x.new ?? null),
        x.source,
        JSON.stringify({ ...(x.evidence ?? {}), rules: STAGE4_RULES_VERSION }),
        x.class,
        x.reason,
        p.analysisId,
        now,
        now,
      );
    }
  }

  /**
   * Calibre's cover.jpg as it is now, read only for a book whose cover the cleanup wrote and
   * that has a store cover to consider (WP20e: the check "changed in Calibre after the cleanup
   * wrote it" compares the cover's bytes). null when it can't be read; undefined = not needed.
   */
  async calibreCoverNow(
    p: Stage4Progress,
    book: Stage2Book,
  ): Promise<CalibreCoverNow | null | undefined> {
    if (!book.hasCover) return undefined;
    const written = this.db
      .prepare(
        "SELECT 1 FROM applied_values WHERE library_id = ? AND calibre_uuid = ? AND field = 'cover'",
      )
      .get(p.libraryId, book.uuid);
    if (!written) return undefined;
    const ev = this.loadOnline(p.libraryId, book.uuid);
    if (!ev?.cover?.width) return undefined;
    try {
      const bytes = await readSourceFile(
        path.join(this.libraryDir(p.libraryId), book.path, 'cover.jpg'),
      );
      return {
        sha256: createHash('sha256').update(bytes).digest('hex'),
        dhash: await differenceHash(bytes),
      };
    } catch {
      return null;
    }
  }

  private async proposeBook(p: Stage4Progress, uuid: string): Promise<void> {
    const db = this.db;
    const settings = getSettings(db);
    const book = this.book(uuid);
    const cover = book ? await this.calibreCoverNow(p, book) : undefined;
    const res = book ? this.proposalsFor(p, uuid, settings, cover) : null;
    db.transaction(() => {
      if (book && res) {
        this.writeProposals(p, book, res.proposals);
        // The authors' readings are asked once per name.
        for (const n of new Set([...res.decision.values.au, ...book.authors])) {
          if (!n || n === 'Unknown' || isNoName(n)) continue;
          db.prepare(
            `INSERT OR IGNORE INTO author_readings (name, state, updated_at) VALUES (?, 'queued', ?)`,
          ).run(n, Date.now());
        }
      }
      db.prepare(
        `UPDATE stage4_books SET state = ?, error = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
      ).run(
        res ? 'proposed' : 'error',
        res ? null : 'evidence missing',
        Date.now(),
        p.libraryId,
        uuid,
      );
    })();
  }

  // ------------------------------------------------------------ Natively

  /**
   * Bookmeter listings (bookmeter-listing.ts): every book of the snapshot with a saved
   * `bookmeter` id, by UUID. Loads the snapshot when it changed.
   */
  bookmeterSaved(libraryId: string): { uuid: string; calibreId: number; saved: string }[] {
    const snap = this.loadSnapshot(libraryId);
    const out: { uuid: string; calibreId: number; saved: string }[] = [];
    for (const b of snap.books.values())
      if (b.identifiers.bookmeter)
        out.push({ uuid: b.uuid, calibreId: b.calibreId, saved: b.identifiers.bookmeter });
    return out.sort((a, b) => (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0));
  }

  /**
   * More Bookmeter coverage, step 2 (bookmeter-more.ts): one book's stored Bookmeter answer and
   * what acceptBookmeter compares it with, from stage 4's own decision. Read only; null when the
   * book, its file facts or its online evidence are gone. The caller loads the snapshot first.
   */
  bookmeterFacts(libraryId: string, uuid: string): BookmeterFacts | null {
    const book = this.book(uuid);
    const ref = book ? this.loadRef(libraryId, uuid)?.file : null;
    const ev = book && ref ? this.loadOnline(libraryId, uuid) : null;
    if (!book || !ref || !ev) return null;
    const rec = this.record(book, ref, ev);
    const d = decideStage4(rec);
    return {
      book,
      input: bookmeterBook(book, ref, d, rec.amazon?.product?.title),
      kind: d.values.kind ?? null,
      queryTitle: queryTitle(ref.opf_title || book.title),
      bookmeter: ev.bookmeter,
      searchRequest: ev.requests['bookmeter-search'] ?? null,
      // The book's own store titles, which name its label or edition (the AI check's
      // candidates, 2026-11-23): the Amazon record the rules identified, the BOOK☆WALKER page
      // whose title is the book's (as proposeStage4 takes its id).
      storeTitles: [
        d.trace.amazonIdentified ? (rec.amazon?.product?.title as string | undefined) : null,
        d.trace.cleaned.bookwalker && N(d.trace.cleaned.bookwalker) === N(d.values.t)
          ? (ev.bookwalker.detail?.title ?? null)
          : null,
      ].filter((t): t is string => typeof t === 'string' && t !== ''),
      asin:
        (d.trace.amazonIdentified ? ((ev.amazon.product?.asin as string | null) ?? null) : null) ??
        book.identifiers.amazon_jp ??
        null,
    };
  }

  /** Calibre's series and the other extras of a book (loads the snapshot when it changed). */
  calibreExtras(libraryId: string, calibreId: number): Stage4Extras | null {
    this.loadSnapshot(libraryId);
    return this.extras?.get(calibreId) ?? null;
  }

  private mateCache: {
    extras: Map<number, Stage4Extras>;
    bySeries: Map<string, number[]>;
  } | null = null;
  /**
   * The books Calibre holds in the book's series, the book itself among them, by uuid; none for
   * a book without a series. The index is made once per snapshot (one pass over its books).
   */
  seriesMates(libraryId: string, calibreId: number): string[] {
    this.loadSnapshot(libraryId);
    const extras = this.extras;
    const series = extras?.get(calibreId)?.series;
    if (!extras || !series) return [];
    if (this.mateCache?.extras !== extras) {
      const bySeries = new Map<string, number[]>();
      for (const [id, e] of extras) {
        if (!e.series) continue;
        const l = bySeries.get(e.series);
        if (l) l.push(id);
        else bySeries.set(e.series, [id]);
      }
      this.mateCache = { extras, bySeries };
    }
    const out: string[] = [];
    for (const id of this.mateCache.bySeries.get(series) ?? []) {
      const u = this.snapshot?.books.get(id)?.uuid;
      if (u) out.push(u);
    }
    return out;
  }

  /** The reader's snapshot record of a book (loads the snapshot when it changed). */
  snapshotBook(libraryId: string, uuid: string): Stage2Book | null {
    this.loadSnapshot(libraryId);
    return this.book(uuid);
  }

  /**
   * More direct links (link-discovery.ts): one book's stored store records and lists with the
   * values the link rules compare them with (stage 4's decided values, Calibre's values now).
   * Read only; null when the book, its file facts or its online evidence are gone. The caller
   * loads the snapshot first.
   */
  linkFacts(libraryId: string, uuid: string): LinkFacts | null {
    const book = this.book(uuid);
    const ref = book ? this.loadRef(libraryId, uuid)?.file : null;
    const ev = book && ref ? this.loadOnline(libraryId, uuid) : null;
    if (!book || !ref || !ev) return null;
    const rec = this.record(book, ref, ev);
    const d = decideStage4(rec);
    const ex = this.extras?.get(book.calibreId);
    const names = (xs: unknown): string[] =>
      (Array.isArray(xs) ? xs : [])
        .map((x) => (typeof x === 'string' ? x : (x as { name?: unknown })?.name))
        .filter((x): x is string => typeof x === 'string' && x.trim() !== '');
    const bwId = (url: string | null | undefined) =>
      url ? (/bookwalker\.jp\/de([0-9a-f-]{36})/.exec(url)?.[1] ?? null) : null;
    const prod = ev.amazon.product as
      | { asin?: string | null; title?: string | null; authors?: unknown; breadcrumbs?: string[] }
      | null
      | undefined;
    const rb = ev.ranobedb.book as
      | { id?: number | null; title_orig?: string | null; staff?: { name: string; role: string }[] }
      | null
      | undefined;
    const bw = ev.bookwalker.detail;
    const bwOwn = bwId(bw?.url);
    return {
      uuid,
      calibreId: book.calibreId,
      decided: {
        t: d.values.t,
        au: d.values.au,
        se: d.values.se ?? null,
        ix: typeof d.values.ix === 'number' ? d.values.ix : null,
        fmt: d.values.fmt ?? null,
      },
      calibre: {
        title: book.title,
        authors: book.authors,
        series: ex?.series ?? null,
        index: ex?.series ? (ex.seriesIndex ?? null) : null,
        ids: book.identifiers,
      },
      opfTitle: ref.opf_title ?? null,
      own: bookmeterOwnTexts(book, ref, d, rec.amazon?.product?.title)
        .filter((t): t is string => typeof t === 'string')
        .map((t) => nfkc(t)),
      japanese: japaneseText(ref.front_text, ref.colophon_text),
      mangaTag: book.tags.includes('マンガ'),
      amazonRejected: d.amazonRejected,
      amazon: prod?.asin
        ? {
            id: prod.asin,
            title: prod.title ?? '',
            authors: names(prod.authors),
            roles: (Array.isArray(prod.authors) ? prod.authors : []).map(
              (x) => (x as { role?: string } | null)?.role ?? '',
            ),
            breadcrumbs: prod.breadcrumbs ?? [],
          }
        : null,
      amazonList: ev.amazon.search_candidates ?? [],
      ranobedb:
        rb?.id != null
          ? {
              id: String(rb.id),
              title: rb.title_orig ?? '',
              authors: (rb.staff ?? []).filter((s) => s.role === 'author').map((s) => s.name),
            }
          : null,
      ranobedbList: (
        (ev.ranobedb.series as { books?: { id: number; title_orig?: string | null }[] } | null)
          ?.books ?? []
      ).map((b) => [String(b.id), b.title_orig ?? ''] as [string, string]),
      bookwalker:
        bwOwn && bw
          ? {
              id: bwOwn,
              title: bw.title ?? '',
              keywords: typeof bw.keywords === 'string' ? bw.keywords : '',
            }
          : null,
      bookwalkerList: (ev.bookwalker.series_candidates ?? []).flatMap(([url, title]) => {
        const id = bwId(url);
        return id ? [[id, title] as [string, string]] : [];
      }),
    };
  }

  /**
   * More direct links: the library's Calibre series with two or more books that have stage-4
   * answers, by the series' key, each with its books' uuids (the reader's snapshot).
   */
  linkSeries(libraryId: string): Map<string, string[]> {
    const snap = this.loadSnapshot(libraryId);
    const out = new Map<string, string[]>();
    for (const b of snap.books.values()) {
      const key = seriesGroupKey(this.extras?.get(b.calibreId)?.series);
      if (!key) continue;
      const g = out.get(key);
      if (g) g.push(b.uuid);
      else out.set(key, [b.uuid]);
    }
    for (const [k, g] of out) if (g.length < 2) out.delete(k);
    return out;
  }

  /** More direct links: every id Calibre holds under a key, with the book that holds it. */
  heldIds(libraryId: string, key: string): Map<string, string> {
    const snap = this.loadSnapshot(libraryId);
    const out = new Map<string, string>();
    for (const b of snap.books.values())
      if (b.identifiers[key]) out.set(b.identifiers[key], b.uuid);
    return out;
  }

  /** A book's identifiers from the snapshot already loaded (no check for a newer one). */
  snapshotIds(uuid: string): Record<string, string> | null {
    return this.book(uuid)?.identifiers ?? null;
  }

  /** The snapshot's own stamp (a pass's caches follow it). */
  snapshotStamp(libraryId: string): number {
    this.loadSnapshot(libraryId);
    return this.snapshotMtime;
  }

  /** The same, the snapshot read in slices when it changed (loadSnapshotAsync). */
  async snapshotStampAsync(libraryId: string): Promise<number> {
    await this.loadSnapshotAsync(libraryId);
    return this.snapshotMtime;
  }

  /** Natively's id for an ASIN or an ISBN-13 (stage 4's own lookup, from the sitemap's pages). */
  nativelyId(asin: string | null, isbn13: string | null): string | null {
    return this.nativelyFor(asin, isbn13);
  }

  private nativelyFor(asin: string | null, isbn13: string | null): string | null {
    if (asin) {
      const r = this.db
        .prepare('SELECT natively_id FROM natively_asins WHERE asin = ? LIMIT 1')
        .get(asin) as { natively_id: string } | undefined;
      if (r) return r.natively_id;
    }
    if (isbn13) {
      const r = this.db
        .prepare('SELECT natively_id FROM natively_books WHERE isbn13 = ? LIMIT 1')
        .get(isbn13) as { natively_id: string } | undefined;
      if (r) return r.natively_id;
    }
    return null;
  }

  private nativelyDone(): boolean {
    if (!getSettings(this.db).fetch.sites.natively.enabled) return true;
    const sitemap = this.db
      .prepare("SELECT state FROM fetch_requests WHERE site = 'natively' AND key = 'sitemap'")
      .get() as { state: string } | undefined;
    if (!sitemap || sitemap.state === 'queued' || sitemap.state === 'leased') return false;
    const open = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM fetch_requests WHERE site = 'natively' AND state IN ('queued', 'leased')",
      )
      .get() as { n: number };
    return open.n === 0;
  }

  /** One answered Natively page into the index (its ISBNs and Kindle ASINs). */
  private nativelyPage(requestId: number, nativelyId: string, now: number): void {
    const req = this.db.prepare('SELECT state FROM fetch_requests WHERE id = ?').get(requestId) as {
      state: string;
    };
    const body = req.state === 'done' ? this.deps.queue.readAnswer(requestId) : null;
    const b = body ? parseNativelyBook(body) : null;
    const isbn13 = b?.isbn13 ?? (b?.isbn10 ? isbn13From10(b.isbn10) : null);
    this.db
      .prepare(
        'UPDATE natively_books SET title = ?, isbn10 = ?, isbn13 = ?, read_at = ? WHERE natively_id = ?',
      )
      .run(b?.title ?? null, b?.isbn10 ?? null, isbn13, now, nativelyId);
    const addAsin = this.db.prepare(
      'INSERT OR IGNORE INTO natively_asins (asin, natively_id) VALUES (?, ?)',
    );
    for (const asin of b?.kindleAsins ?? []) addAsin.run(asin, nativelyId);
    // Its type and credits (the kind of edition: wrong-volume/kind.ts).
    if (body) absorbNativelyPage(this.db, nativelyId, body.toString('utf8'));
  }

  private natively(p: Stage4Progress): void {
    const db = this.db;
    const s = getSettings(db).fetch;
    if (!s.sites.natively.enabled) return;
    const now = Date.now();
    const sitemap = db
      .prepare(
        "SELECT id, state, finished_at FROM fetch_requests WHERE site = 'natively' AND key = 'sitemap'",
      )
      .get() as { id: number; state: string; finished_at: number | null } | undefined;
    if (!sitemap) {
      this.deps.queue.enqueue(
        {
          site: 'natively',
          key: 'sitemap',
          url: NATIVELY_SITEMAP,
          accept: 'application/xml',
          priority: 1,
        },
        null,
        now,
      );
      return;
    }
    if (sitemap.state === 'done' && sitemap.finished_at !== null) {
      if ((p.nativelyListedAt ?? 0) < sitemap.finished_at) {
        const body = this.deps.queue.readAnswer(sitemap.id);
        const pages = body ? parseNativelySitemap(body) : [];
        const ins = db.prepare(
          `INSERT INTO natively_books (natively_id, url, listed_at) VALUES (?, ?, ?)
           ON CONFLICT(natively_id) DO UPDATE SET listed_at = excluded.listed_at`,
        );
        db.transaction(() => {
          for (const pg of pages) ins.run(pg.id, pg.url, sitemap.finished_at);
        })();
        p.nativelyListedAt = sitemap.finished_at;
        this.log(`stage 4: Natively's sitemap lists ${pages.length} book pages`);
      }
      // A sitemap older than the re-read time is asked again (new Natively books).
      if (now - sitemap.finished_at > s.nativelyRereadDays * 86400_000) {
        db.prepare(
          "UPDATE fetch_requests SET state = 'queued', next_at = 0, updated_at = ? WHERE id = ?",
        ).run(now, sitemap.id);
      }
    }
    // Pages not asked yet go to the queue (in chunks, each once); their answers come back
    // through the waiters like a book's (lookupStep).
    const unqueued = db
      .prepare(`SELECT natively_id, url FROM natively_books WHERE queued_at IS NULL LIMIT ?`)
      .all(NATIVELY_ENQUEUE_CHUNK) as { natively_id: string; url: string }[];
    if (unqueued.length) {
      db.transaction(() => {
        for (const u of unqueued) {
          this.deps.queue.enqueue(
            { site: 'natively', key: u.natively_id, url: u.url, priority: 0 },
            { libraryId: NATIVELY_WAITER, uuid: u.natively_id, step: 'natively-page' },
            now,
          );
          db.prepare('UPDATE natively_books SET queued_at = ? WHERE natively_id = ?').run(
            now,
            u.natively_id,
          );
        }
      })();
    }
  }

  // ------------------------------------------------------------ readings

  private readingsDone(): boolean {
    const sudachi = getSettings(this.db).fetch.sites.sudachi.enabled;
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM author_readings WHERE state IN ('queued', 'asked', 'generating')` +
          (sudachi ? ` OR state = 'not_found'` : ''),
      )
      .get() as { n: number };
    return r.n === 0;
  }

  private readings(p: Stage4Progress): void {
    const db = this.db;
    const s = getSettings(db).fetch;
    const now = Date.now();
    // Answers of NDL batches.
    for (const r of db
      .prepare(
        `SELECT DISTINCT a.request_id AS id, f.state FROM author_readings a JOIN fetch_requests f ON f.id = a.request_id
         WHERE a.state = 'asked' AND f.state IN ('done', 'gone', 'failed') LIMIT 20`,
      )
      .all() as { id: number; state: string }[]) {
      const body = r.state === 'done' ? this.deps.queue.readAnswer(r.id) : null;
      const rows = body ? parseNdl(body) : null;
      const names = (
        db
          .prepare("SELECT name FROM author_readings WHERE request_id = ? AND state = 'asked'")
          .all(r.id) as { name: string }[]
      ).map((x) => x.name);
      db.transaction(() => {
        for (const n of names) {
          const hit = rows ? ndlReading(rows, n) : null;
          if (hit) {
            db.prepare(
              `UPDATE author_readings SET state = 'found', reading = ?, source = 'ndl', authority = ?, ambiguous = ?, updated_at = ? WHERE name = ?`,
            ).run(hit.reading, hit.authority, hit.ambiguous ? 1 : 0, now, n);
          } else if (rows) {
            db.prepare(
              `UPDATE author_readings SET state = 'not_found', updated_at = ? WHERE name = ?`,
            ).run(now, n);
          } else {
            // The query failed: ask again in a later batch.
            db.prepare(
              `UPDATE author_readings SET state = 'queued', request_id = NULL, updated_at = ? WHERE name = ?`,
            ).run(now, n);
          }
        }
      })();
    }
    // Story text queued as a name (an NDL query holding it is refused, with every name in it).
    for (const r of db.prepare(`SELECT name FROM author_readings WHERE state = 'queued'`).all() as {
      name: string;
    }[])
      if (isNoName(r.name))
        db.prepare(`UPDATE author_readings SET state = 'none', updated_at = ? WHERE name = ?`).run(
          now,
          r.name,
        );
    // New NDL batches: full ones while books are still being proposed, the rest at the end.
    const booksOpen = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM stage4_books WHERE analysis_id = ? AND state IN ('read', 'waiting', 'ready')`,
        )
        .get(p.analysisId) as { n: number }
    ).n;
    if (!s.sites.ndl.enabled) {
      // NDL switched off: its names go straight to the generated readings.
      db.prepare(
        `UPDATE author_readings SET state = 'not_found', updated_at = ? WHERE state = 'queued'`,
      ).run(now);
    } else {
      for (;;) {
        const names = (
          db
            .prepare(
              `SELECT name FROM author_readings WHERE state = 'queued' ORDER BY name LIMIT ?`,
            )
            .all(s.ndlNamesPerQuery) as { name: string }[]
        ).map((x) => x.name);
        if (!names.length || (names.length < s.ndlNamesPerQuery && booksOpen > 0)) break;
        const query = ndlQuery(names);
        const asked = this.deps.queue.enqueue(
          {
            site: 'ndl',
            key: `q:${names.join('\u0001')}`,
            url: NDL_SPARQL,
            method: 'POST',
            body: `query=${encodeURIComponent(query)}`,
            accept: 'application/sparql-results+json',
            priority: 1,
          },
          null,
          now,
        );
        const id = asked.id;
        // The same names again after a refusal: the queue keeps the refused request, so it is
        // put back in line (the site's own pace and backoff apply), never read as answered again.
        if (asked.state === 'failed' || asked.state === 'gone') this.deps.queue.requeue(id, 1, now);
        db.transaction(() => {
          for (const n of names)
            db.prepare(
              `UPDATE author_readings SET state = 'asked', request_id = ?, updated_at = ? WHERE name = ?`,
            ).run(id, now, n);
        })();
      }
    }
    // Names NDL lacks: a generated reading from the fetcher's Sudachi, in batches.
    if (s.sites.sudachi.enabled) {
      for (const r of db
        .prepare(
          `SELECT DISTINCT a.request_id AS id, f.state FROM author_readings a JOIN fetch_requests f ON f.id = a.request_id
           WHERE a.state = 'generating' AND f.state IN ('done', 'gone', 'failed') LIMIT 20`,
        )
        .all() as { id: number; state: string }[]) {
        const body = r.state === 'done' ? this.deps.queue.readAnswer(r.id) : null;
        let got: Record<string, string> = {};
        try {
          got = body
            ? ((JSON.parse(body.toString('utf8')) as { readings?: Record<string, string> })
                .readings ?? {})
            : {};
        } catch {
          got = {};
        }
        db.transaction(() => {
          for (const [n, reading] of Object.entries(got)) {
            if (!reading) continue;
            db.prepare(
              `UPDATE author_readings SET state = 'generated', reading = ?, source = 'sudachi', generated = ?, updated_at = ?
               WHERE name = ? AND state = 'generating' AND request_id = ?`,
            ).run(reading, reading, now, n, r.id);
          }
          // A failed batch is asked again; names Sudachi couldn't read get no reading.
          db.prepare(
            `UPDATE author_readings SET state = ?, updated_at = ? WHERE request_id = ? AND state = 'generating'`,
          ).run(r.state === 'done' ? 'none' : 'not_found', now, r.id);
        })();
      }
      const waiting = (
        db
          .prepare(
            `SELECT name FROM author_readings WHERE state = 'not_found' ORDER BY name LIMIT 200`,
          )
          .all() as {
          name: string;
        }[]
      ).map((x) => x.name);
      if (waiting.length >= 200 || (waiting.length && booksOpen === 0)) {
        const id = this.deps.queue.enqueue(
          {
            site: 'sudachi',
            key: `r:${waiting.join('\u0001')}`,
            url: 'local:sudachi',
            method: 'LOCAL',
            body: JSON.stringify({ names: waiting }),
            priority: 1,
          },
          null,
          now,
        ).id;
        db.transaction(() => {
          for (const n of waiting) {
            db.prepare(
              `UPDATE author_readings SET state = 'generating', request_id = ?, updated_at = ? WHERE name = ?`,
            ).run(id, now, n);
          }
        })();
      }
    }
  }

  // ------------------------------------------------------------ final

  private async finalStep(p: Stage4Progress): Promise<Stage4Progress> {
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid, calibre_id FROM stage4_books WHERE analysis_id = ? AND state = 'proposed' AND calibre_id > ?
         ORDER BY calibre_id LIMIT ?`,
      )
      .all(p.analysisId, p.finalCursor, FINAL_CHUNK) as {
      calibre_uuid: string;
      calibre_id: number;
    }[];
    if (!rows.length) {
      // An arrivals run's books are not the labeled books: the library's gate stands.
      if (!isArrivalAnalysis(p.analysisId)) await this.gateNow(p);
      p.phase = 'done';
      p.finishedAt = Date.now();
      return p;
    }
    const settings = getSettings(this.db);
    const fields = new Set(['identifiers', 'author_sort']);
    const slicer = new Slicer(p);
    for (const r of rows) {
      await slicer.maybeYield();
      const book = this.book(r.calibre_uuid);
      const res = book ? this.proposalsFor(p, r.calibre_uuid, settings) : null;
      this.db.transaction(() => {
        if (book && res) this.writeProposals(p, book, res.proposals, fields);
        p.finalCursor = r.calibre_id;
        p.finalDone = (p.finalDone ?? 0) + 1;
        this.save(p);
      })();
    }
    await yieldNow();
    return p;
  }

  // ------------------------------------------------------------ gate

  /** Grades the labeled books per field (the 600 and check D apart) and pauses a field below its bar. */
  /**
   * Once, for an analysis finished before the edition check (WP20e): every book's Bookmeter
   * match is accepted again from its stored hits. A book whose match is gone is proposed again
   * (its store links); a book with another hit now waits for that hit's store list (the
   * analysis goes back to its lookups for those few).
   */
  /**
   * Once (READINGS_VERSION): every reading found in NDL read again from its stored answer, its
   * notes left out and namesakes with another reading marked ambiguous. The reading stored before
   * is kept in `noted` when it changed (a value the cleanup wrote with the notes is then corrected
   * at On); an ambiguous name keeps the reading it had. The fetch cache answers; a name whose
   * answer is gone keeps its row.
   */
  /**
   * Once (TITLE_FIT_VERSION): every book with a proposal held for "Too long for a folder name"
   * (the user hasn't decided) is proposed again from its stored answers, so its title is fitted
   * for Calibre's names (title-fit.ts) and its other fields keep the classes the rules give them.
   */
  /**
   * Once (REREAD_VERSION), a page of stored file reads at a time: a read with no text whose book
   * the reader counts at least REREAD_TEXT_CHARS characters in (or hasn't counted) is read again with
   * the fixed reader; when it finds text now, the book is proposed again from its stored answers.
   */
  /**
   * The re-read pass's bar on the stage-4 card while it runs: the stored reads passed of all, the
   * files read again, those that had text, and the time left from this run's pace.
   */
  rereadBar(p: Stage4Progress | null, now = Date.now()): RereadBar | null {
    const r = p?.reread;
    if (!p || p.phase !== 'done' || !r || r.phase === 'done') return null;
    const count = (sql: string, ...args: unknown[]) =>
      (this.db.prepare(sql).get(...args) as { n: number }).n;
    const total = count(
      'SELECT COUNT(*) AS n FROM evidence_records WHERE library_id = ? AND kind = ?',
      p.libraryId,
      REF_KIND,
    );
    const done = count(
      'SELECT COUNT(*) AS n FROM evidence_records WHERE library_id = ? AND kind = ? AND calibre_uuid <= ?',
      p.libraryId,
      REF_KIND,
      r.cursor,
    );
    const rows = r.rows ?? 0;
    const left = Math.max(0, total - done);
    const etaSeconds =
      r.startedAt && rows >= 300 && now > r.startedAt
        ? Math.round((((now - r.startedAt) / rows) * left) / 1000)
        : null;
    return { done, total, read: r.read, changed: r.changed, etaSeconds };
  }

  private async rereadStep(p: Stage4Progress): Promise<void> {
    const t = performance.now();
    const r0 = p.reread?.phase === 'running' ? p.reread : null;
    const st = r0 ?? {
      phase: 'running' as const,
      version: REREAD_VERSION,
      cursor: '',
      read: 0,
      changed: 0,
    };
    // A run from before the bar (deployed without it) counts from here.
    st.startedAt ??= Date.now();
    st.rows ??= 0;
    p.reread = st;
    const rows = this.db
      .prepare(
        `SELECT calibre_uuid, data FROM evidence_records
         WHERE library_id = ? AND kind = ? AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 300`,
      )
      .all(p.libraryId, REF_KIND, st.cursor) as { calibre_uuid: string; data: Buffer }[];
    if (!rows.length) {
      p.reread = { ...st, phase: 'done', version: REREAD_VERSION };
      this.log(
        `Stage 4: ${st.read} empty file reads read again, ${st.changed} found text and were proposed again`,
      );
      addTime(p, 'reread', performance.now() - t);
      return;
    }
    let libDir: string | null = null;
    for (const r of rows) {
      st.cursor = r.calibre_uuid;
      st.rows = (st.rows ?? 0) + 1;
      let ev: RefEvidence | null = null;
      try {
        ev = ungz<RefEvidence>(r.data);
      } catch {
        continue;
      }
      if (!ev?.file || ev.file.chars !== 0) continue;
      const counted = readerChars(this.deps.main ?? null, p.libraryId, r.calibre_uuid);
      if (counted !== null && counted < REREAD_TEXT_CHARS) continue;
      if (libDir === null) {
        await this.loadSnapshotAsync(p.libraryId);
        libDir = this.libraryDir(p.libraryId);
      }
      const book = this.book(r.calibre_uuid);
      if (!book?.filePath) continue;
      const { ev: now } = await this.readBook(p, libDir, p.libraryId, book, true);
      st.read++;
      if ((now?.file?.chars ?? 0) > 0) {
        st.changed++;
        await this.proposeBook(p, r.calibre_uuid);
      }
    }
    addTime(p, 'reread', performance.now() - t);
  }

  private async titleFitStep(p: Stage4Progress): Promise<void> {
    const t = performance.now();
    const rows = this.db
      .prepare(
        `SELECT DISTINCT calibre_uuid FROM proposed_changes
         WHERE stage = 4 AND library_id = ? AND state = 'proposed' AND class = 'review'
           AND decided_by IS NULL AND review_reason LIKE 'Too long for a folder name%'`,
      )
      .all(p.libraryId) as { calibre_uuid: string }[];
    if (rows.length) this.loadSnapshot(p.libraryId);
    for (const r of rows) await this.proposeBook(p, r.calibre_uuid);
    p.titleFit = { phase: 'done', version: TITLE_FIT_VERSION, books: rows.length };
    this.log(
      `Stage 4: ${rows.length} books held for a name too long for Calibre's folders proposed again with fitted titles`,
    );
    addTime(p, 'title fit', performance.now() - t);
  }

  private readingNotesStep(p: Stage4Progress): void {
    const t = performance.now();
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT name, reading, request_id FROM author_readings
         WHERE state = 'found' AND source = 'ndl' AND request_id IS NOT NULL ORDER BY request_id`,
      )
      .all() as { name: string; reading: string; request_id: number }[];
    const byRequest = new Map<number, typeof rows>();
    for (const r of rows) byRequest.set(r.request_id, [...(byRequest.get(r.request_id) ?? []), r]);
    let changed = 0;
    let ambiguous = 0;
    const now = Date.now();
    const update = db.prepare(
      `UPDATE author_readings SET reading = ?, authority = ?, ambiguous = ?,
         noted = CASE WHEN noted IS NULL AND ? <> ? THEN ? ELSE noted END, updated_at = ?
       WHERE name = ?`,
    );
    for (const [id, names] of byRequest) {
      const body = this.deps.queue.readAnswer(id);
      const answer = body ? parseNdl(body) : null;
      if (!answer) continue;
      db.transaction(() => {
        for (const r of names) {
          const first = ndlReading(answer, r.name);
          if (!first) continue;
          const before = first.forms.find(([f]) => f === r.reading)?.[1] ?? r.reading;
          const hit = ndlReading(answer, r.name, before) ?? first;
          if (hit.ambiguous) ambiguous++;
          if (hit.reading !== r.reading) changed++;
          update.run(
            hit.reading,
            hit.authority,
            hit.ambiguous ? 1 : 0,
            r.reading,
            hit.reading,
            r.reading,
            now,
            r.name,
          );
        }
      })();
    }
    p.readingNotes = { phase: 'done', version: READINGS_VERSION, changed, ambiguous };
    this.log(
      `Stage 4: author readings read again without NDL's notes: ${changed} changed, ${ambiguous} names read differently by namesakes (best guesses)`,
    );
    addTime(p, 'readings', performance.now() - t);
  }

  /**
   * Rules 17, once (NDL_ROLES_VERSION): the proposed books the rule asks NDL Search about get
   * their lookup and wait for it; the analysis goes back to its lookups when any did. 200 a step,
   * sliced (as bookmeterEditionsStep).
   */
  /**
   * Once (ERROR_READ_VERSION), a few books a step: every book of the library left 'error' by a
   * failed file read (its stored read has no file) is read again where the snapshot has it now.
   * One that reads moves into this analysis as 'read' (an arrivals view's book too: its run is
   * over) and the analysis goes back to its lookups, so it is looked up, decided, checked by the
   * AI step and proposed like any book; stage 4's own On writes it. A book no longer in Calibre
   * with an EPUB, or a file still unreadable, stays 'error' (counted on the card).
   */
  private async textPagesStep(p: Stage4Progress): Promise<void> {
    const db = this.db;
    const t = performance.now();
    let st =
      p.textPages?.phase === 'running' && p.textPages.version === TEXT_PAGES_VERSION
        ? p.textPages
        : null;
    if (!st) {
      const total = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM stage4_books WHERE library_id = ? AND state = 'proposed'`,
          )
          .get(p.libraryId) as { n: number }
      ).n;
      st = { ...doneTextPages(), phase: 'running', total, startedAt: Date.now() };
    }
    p.textPages = st;
    const rows = db
      .prepare(
        `SELECT calibre_uuid FROM stage4_books
         WHERE library_id = ? AND state = 'proposed' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT ?`,
      )
      .all(p.libraryId, st.cursor, TEXT_PAGES_CHUNK) as { calibre_uuid: string }[];
    if (!rows.length) {
      p.textPages = { ...st, phase: 'done', version: TEXT_PAGES_VERSION };
      this.log(
        `Stage 4: text books' BOOK☆WALKER pages that are another book set aside: ${st.setAside} (another author's book of the same title: ${st.otherAuthor ?? 0}; kept as possibly the book: ${st.kept}; set aside before and marked now: ${st.marked ?? 0})`,
      );
      addTime(p, 'text pages', performance.now() - t);
      return;
    }
    this.loadSnapshot(p.libraryId);
    const mangaLibrary = isMangaLibrary(db, p.libraryId);
    const minShared = getSettings(db).checks.textPageMinShared;
    const slicer = new Slicer(p);
    for (const r of rows) {
      await slicer.maybeYield();
      st.cursor = r.calibre_uuid;
      st.done++;
      await this.textPagesBook(p, r.calibre_uuid, st, mangaLibrary, minShared);
    }
    addTime(p, 'text pages', performance.now() - t);
  }

  /**
   * One book of the text pages' pass. One pipeline P4: an arrivals run passes its own books
   * through it too, once they are proposed (arrivalStep): the pass reached a new book only when
   * its version next changed.
   */
  private async textPagesBook(
    p: Stage4Progress,
    uuid: string,
    st: TextPagesState,
    mangaLibrary: boolean,
    minShared: number,
  ): Promise<void> {
    const book = this.book(uuid);
    if (!book) return;
    const ev = this.loadOnline(p.libraryId, uuid);
    // Version 3: the page of another author's book (its title is the book's), whatever the book.
    // And the page of the BOOK☆WALKER id Calibre holds, when stage 4 read another since.
    const held =
      ev && !ev.bookwalker.other_author ? this.bwHeldOtherAuthor(book, ev, p.libraryId) : null;
    if (ev && held) ev.bookwalker.other_author = held;
    if (ev && !ev.bookwalker.text_aside && this.bwOtherAuthor(book, ev, p.libraryId)) {
      ev.bookwalker.other_author ??= this.bwOtherBook(book, ev, p.libraryId)!;
      ev.bookwalker.text_aside = ev.bookwalker.detail!.url;
      setAsideBw(ev, this.requestKey(ev.requests['bookwalker-series']));
      st.setAside++;
      st.otherAuthor = (st.otherAuthor ?? 0) + 1;
      this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
      await this.proposeBook(p, uuid);
      return;
    }
    if (ev && held) {
      st.otherAuthor = (st.otherAuthor ?? 0) + 1;
      this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
      await this.proposeBook(p, uuid);
    }
    if (!ev || !ev.query.text_book || ev.bookwalker.text_aside) return;
    // Version 2: a page version 1 set aside before the mark existed, read again.
    const back = ev.bookwalker.detail ? null : this.setAsideTextPage(ev);
    const cur = ev.bookwalker.detail ?? back;
    if (!cur?.url || !cur.title) return;
    if (isMangaBook(this.db, p.libraryId, uuid, mangaLibrary)) return;
    const facts = this.bookFacts(p, { uuid: uuid }, ev);
    // A page read again is judged as version 1 read it: a text book's stored page carried no
    // credits (38,517 of 38,641 on japanese-library), and 146 pages version 1 set aside credit
    // the book's own author on another of its books (骨音's page 「池袋ウエストゲートパーク ザ
    // レジェンド」). Without them the judge only sets aside more, never keeps a page it set aside.
    const rec = { ...bwFacts(cur), credits: back ? null : (cur.credits ?? null) };
    if (!clearlyNotTheBook(facts, ev.query.title, rec)) return;
    const titles = [facts.title, ev.query.title, book.title];
    if (
      !textPageNotTheBook(facts, ev.query.title, rec, { titles, authors: book.authors }, minShared)
    ) {
      if (!back) st.kept++;
      return;
    }
    ev.bookwalker.text_aside = cur.url;
    if (back) st.marked = (st.marked ?? 0) + 1;
    else {
      setAsideBw(ev, this.requestKey(ev.requests['bookwalker-series']));
      st.setAside++;
    }
    this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
    await this.proposeBook(p, uuid);
  }

  /**
   * The page version 1 of the text pages' pass set aside (TEXT_PAGES_VERSION 2): the book's last
   * BookWalker page request, when that page is among its set-aside pages and the older passes
   * wouldn't have set it aside (they set aside only empty pages and manga editions of a text
   * book; manga books are passed over by the caller). Null when there is none.
   */
  private setAsideTextPage(ev: OnlineEvidence): OnlineEvidence['bookwalker']['detail'] | null {
    const id = ev.requests['bookwalker-detail'];
    if (id === undefined || id === null) return null;
    const row = this.db.prepare('SELECT url FROM fetch_requests WHERE id = ?').get(id) as
      | { url: string }
      | undefined;
    if (!row || !(ev.bookwalker.rejected ?? []).includes(row.url)) return null;
    const body = this.deps.queue.readAnswer(id);
    if (!body) return null;
    const d = { ...parseBwDetail(body), url: row.url };
    if (!d.title || isMangaRecord(bwFacts(d))) return null;
    return d;
  }

  private async errorReadStep(p: Stage4Progress): Promise<void> {
    const db = this.db;
    const t = performance.now();
    const failedReads = `SELECT s.calibre_uuid FROM stage4_books s
       JOIN evidence_records e ON e.library_id = s.library_id AND e.calibre_uuid = s.calibre_uuid AND e.kind = ?
       WHERE s.library_id = ? AND s.state = 'error'`;
    let st =
      p.errorRead?.phase === 'running' && p.errorRead.version === ERROR_READ_VERSION
        ? p.errorRead
        : null;
    if (!st) {
      // The total for the bar: the 'error' rows with a stored read (a few hundred at most).
      const total = (
        db.prepare(`SELECT COUNT(*) AS n FROM (${failedReads})`).get(REF_KIND, p.libraryId) as {
          n: number;
        }
      ).n;
      st = { ...doneErrorRead(), phase: 'running', total, startedAt: Date.now() };
    }
    p.errorRead = st;
    const rows = db
      .prepare(`${failedReads} AND s.calibre_uuid > ? ORDER BY s.calibre_uuid LIMIT ?`)
      .all(REF_KIND, p.libraryId, st.cursor, ERROR_READ_CHUNK) as { calibre_uuid: string }[];
    if (!rows.length) {
      p.errorRead = { ...st, phase: 'done', version: ERROR_READ_VERSION };
      this.log(
        `Stage 4: failed file reads read again: ${st.reopened} read now and looked up again, ${st.gone} no longer in Calibre with an EPUB, ${st.unreadable} still unreadable`,
      );
      if (st.reopened > 0) {
        p.phase = 'lookups';
        p.finishedAt = null;
      }
      addTime(p, 'error read', performance.now() - t);
      return;
    }
    await this.loadSnapshotAsync(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    for (const r of rows) {
      st.cursor = r.calibre_uuid;
      st.done++;
      // Only a failed read: an 'error' with a file is the proposals' 'evidence missing' (the
      // fixed picker's pass proposes those again).
      if (this.loadRef(p.libraryId, r.calibre_uuid)?.file) continue;
      const book = this.book(r.calibre_uuid);
      if (!book?.filePath) {
        st.gone++;
        continue;
      }
      const { ev } = await this.readBook(p, libDir, p.libraryId, book, true);
      if (!ev?.file) {
        st.unreadable++;
        continue;
      }
      db.prepare(
        `UPDATE stage4_books SET analysis_id = ?, calibre_id = ?, state = 'read', error = NULL, updated_at = ?
         WHERE library_id = ? AND calibre_uuid = ?`,
      ).run(p.analysisId, book.calibreId, Date.now(), p.libraryId, r.calibre_uuid);
      st.reopened++;
    }
    addTime(p, 'error read', performance.now() - t);
  }

  /**
   * One pipeline P4: whether a finished new-arrivals run left books of this library on the way to
   * their proposals (read, waiting for an answer, or answered). A one-time pass that asks a source
   * again reopens every book of the library, a run's too, but the lookups propose only the
   * analysis's own books: 623 books a run had added, reopened by the fixed picker's pass on
   * 2026-11-29 and 11-30, stayed 'ready' and were never decided again (measured 2026-12-16). A
   * run cut after it read its books leaves them the same way.
   */
  runBooksPending(libraryId: string): boolean {
    return !!this.db.prepare(`SELECT 1 ${RUN_BOOKS_OPEN} LIMIT 1`).get(libraryId);
  }

  /** The newest finished On run of the library (0: none). */
  private lastFinishedRun(libraryId: string): number {
    return (
      this.db
        .prepare(
          `SELECT COALESCE(MAX(id), 0) AS n FROM calibre_arrival_runs
           WHERE library_id = ? AND mode = 'on' AND finished_at IS NOT NULL`,
        )
        .get(libraryId) as { n: number }
    ).n;
  }

  /**
   * One pipeline P4: whether an On new-arrivals run finished since readCutRunBooks last looked
   * (one indexed read; the look itself happens once per finished run).
   */
  cutRunBooksPending(p: Stage4Progress): boolean {
    if (isArrivalAnalysis(p.analysisId)) return false;
    return this.lastFinishedRun(p.libraryId) > (p.cutRunsThrough ?? 0);
  }

  /**
   * One pipeline P4: the books of finished On runs that stage 4 never read (the run stopped or
   * failed before its stage 4, or stage 4 had no analysis then): read into this analysis like
   * the failed reads' books and sent to its lookups. Before, only `cli cleanup
   * arrivals-continue` took them up, by hand, for a run that ended well. Only books Calibre has
   * with an EPUB now; a run still going keeps its own. True when any was read.
   */
  private async readCutRunBooks(p: Stage4Progress): Promise<boolean> {
    if (!this.cutRunBooksPending(p)) return false;
    const through = this.lastFinishedRun(p.libraryId);
    const rows = this.db
      .prepare(
        `SELECT DISTINCT b.calibre_uuid FROM calibre_arrival_books b
           JOIN calibre_arrival_runs r ON r.id = b.run_id
         WHERE b.library_id = ? AND r.library_id = b.library_id AND r.mode = 'on'
           AND r.finished_at IS NOT NULL AND r.id > ? AND r.id <= ?
           AND NOT EXISTS (SELECT 1 FROM stage4_books s
                           WHERE s.library_id = b.library_id AND s.calibre_uuid = b.calibre_uuid)
           AND NOT EXISTS (SELECT 1 FROM calibre_arrival_books b2
                             JOIN calibre_arrival_runs r2 ON r2.id = b2.run_id
                           WHERE b2.library_id = b.library_id AND b2.calibre_uuid = b.calibre_uuid
                             AND r2.finished_at IS NULL)
         ORDER BY b.calibre_uuid`,
      )
      .all(p.libraryId, p.cutRunsThrough ?? 0, through) as { calibre_uuid: string }[];
    let n = 0;
    if (rows.length) {
      await this.loadSnapshotAsync(p.libraryId);
      const libDir = this.libraryDir(p.libraryId);
      const put = this.db.prepare(
        `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?) ON CONFLICT(library_id, calibre_uuid) DO NOTHING`,
      );
      const slicer = new Slicer(p);
      for (const r of rows) {
        await slicer.maybeYield();
        const book = this.book(r.calibre_uuid);
        if (!book?.filePath) continue;
        const { ev } = await this.readBook(p, libDir, p.libraryId, book);
        n += put.run(
          p.libraryId,
          r.calibre_uuid,
          book.calibreId,
          p.analysisId,
          ev?.file ? 'read' : 'error',
          Date.now(),
        ).changes;
      }
    }
    p.cutRunsThrough = through;
    if (!n) {
      this.save(p);
      return false;
    }
    this.log(
      `Stage 4: ${n} books of new-arrivals runs that ended before stage 4 read them were read now`,
    );
    p.phase = 'lookups';
    p.finishedAt = null;
    return true;
  }

  /**
   * One pipeline P4: whether a book left 'error' by a failed file read is at another path in
   * Calibre now than where the read failed (a folder Calibre renamed, a file put back): the failed
   * reads' pass read such books only when its version changed. A file still at its path that
   * still fails is not asked again.
   */
  failedReadsMoved(p: Stage4Progress): boolean {
    if (isArrivalAnalysis(p.analysisId)) return false;
    const rows = this.db
      .prepare(`SELECT calibre_uuid FROM stage4_books WHERE library_id = ? AND state = 'error'`)
      .all(p.libraryId) as { calibre_uuid: string }[];
    if (!rows.length) return false;
    this.loadSnapshot(p.libraryId);
    for (const r of rows) {
      const book = this.book(r.calibre_uuid);
      if (!book?.filePath) continue;
      const ref = this.loadRef(p.libraryId, r.calibre_uuid);
      if (ref && !ref.file && ref.path !== book.filePath) return true;
    }
    return false;
  }

  /**
   * Takes those books into this analysis and sends it back to its lookups, as the failed reads'
   * pass does with the books it reads (errorReadStep): they are looked up, decided, checked by the
   * AI step and proposed like any book. A run still going keeps its own. True when any was taken.
   */
  private adoptRunBooks(p: Stage4Progress): boolean {
    if (isArrivalAnalysis(p.analysisId) || !this.runBooksPending(p.libraryId)) return false;
    const n = this.db
      .prepare(
        `UPDATE stage4_books SET analysis_id = ?, updated_at = ?
         WHERE (library_id, calibre_uuid) IN (SELECT s.library_id, s.calibre_uuid ${RUN_BOOKS_OPEN})`,
      )
      .run(p.analysisId, Date.now(), p.libraryId).changes;
    if (!n) return false;
    this.log(
      `Stage 4: ${n} books of finished new-arrivals runs taken up again (reopened after their run, or left by a run that was cut)`,
    );
    p.phase = 'lookups';
    p.finishedAt = null;
    return true;
  }

  /**
   * Lists the library's converted books whose stored lookups were made under the converter's title
   * (placeholderLookups) to be looked up again from the start (relookStep): their own open
   * proposals, made from those lookups, are withdrawn at once.
   */
  private convertedLookupsStep(p: Stage4Progress): void {
    const t = performance.now();
    const held = this.db.prepare(
      'SELECT 1 FROM stage4_books WHERE library_id = ? AND calibre_uuid = ?',
    );
    let listed = 0;
    this.db.transaction(() => {
      for (const uuid of convertedKinds(this.db).keys()) {
        if (!held.get(p.libraryId, uuid)) continue;
        if (relookOpen(this.db, p.libraryId, uuid)) continue;
        if (!placeholderLookups(this.loadOnline(p.libraryId, uuid))) continue;
        askRelook(this.db, p.libraryId, uuid, CONVERTED_LOOKUPS_REASON);
        withdrawOwnOpen(this.db, p.libraryId, uuid, p.analysisId);
        listed++;
      }
    })();
    p.convertedLookups = doneConvertedLookups(listed);
    if (listed)
      this.log(
        `Stage 4: ${listed} converted books were looked up under the converter's title: looked up again under their own`,
      );
    addTime(p, 'converted lookups', performance.now() - t);
  }

  /**
   * Takes the library's books whose record carries another library's analysis id into this one
   * (MOVED_BOOKS_VERSION) and has the AI step decide again, from the stored answers: nothing is
   * looked up or asked. A new-arrivals run's id stays: every re-decide takes those books already.
   */
  private movedBooksStep(p: Stage4Progress): void {
    const t = performance.now();
    const taken = this.db
      .prepare(
        `UPDATE stage4_books SET analysis_id = ?, updated_at = ?
         WHERE library_id = ? AND analysis_id <> ? AND analysis_id NOT LIKE 'arrivals:%'`,
      )
      .run(p.analysisId, Date.now(), p.libraryId, p.analysisId).changes;
    p.movedBooks = doneMovedBooks(taken);
    if (taken) {
      const ai = (p as { ai?: { rulesKey: string | null } }).ai;
      if (ai) ai.rulesKey = null;
      this.log(
        `Stage 4: ${taken} books moved here from another library taken into this library's analysis: decided again`,
      );
    }
    addTime(p, 'moved books', performance.now() - t);
  }

  /** Whether books listed to look up again are due a look (stage4/relook.ts). */
  relookPending(libraryId: string, now = Date.now()): boolean {
    return relookDue(this.db, libraryId, now, 1).length > 0;
  }

  /**
   * Books another pass listed to look up again (stage4/relook.ts): their own open proposals
   * withdrawn at once; read again and sent back to the lookups once the pass is done with them
   * and the reader's snapshot holds its writes.
   */
  private async relookStep(p: Stage4Progress): Promise<void> {
    const t = performance.now();
    const now = Date.now();
    const rows = relookDue(this.db, p.libraryId, now);
    if (!rows.length) return;
    await this.loadSnapshotAsync(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    let reopened = 0;
    for (const r of rows) {
      const u = r.calibre_uuid;
      withdrawOwnOpen(this.db, p.libraryId, u, p.analysisId);
      const book = this.book(u);
      if (!book) {
        markRelook(this.db, p.libraryId, u, 'gone', now);
        continue;
      }
      const w = relookWaitsFor(this.db, p.libraryId, u, r.reason);
      if (!w.done || !heldBySnapshot(book.lastModified, w.after)) {
        markRelook(this.db, p.libraryId, u, 'waiting', now);
        continue;
      }
      const { ev } = await this.readBook(p, libDir, p.libraryId, book, true);
      if (!ev?.file) {
        this.db
          .prepare(
            `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, error, updated_at)
             VALUES (?, ?, ?, ?, 0, 'error', ?, ?)
             ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
               analysis_id = excluded.analysis_id, state = 'error', error = excluded.error,
               updated_at = excluded.updated_at`,
          )
          .run(p.libraryId, u, book.calibreId, p.analysisId, ev?.error ?? 'file_missing', now);
        markRelook(this.db, p.libraryId, u, 'unreadable', now);
        continue;
      }
      this.db
        .prepare(
          `INSERT INTO stage4_books (library_id, calibre_uuid, calibre_id, analysis_id, labeled, state, updated_at)
           VALUES (?, ?, ?, ?, 0, 'read', ?)
           ON CONFLICT(library_id, calibre_uuid) DO UPDATE SET calibre_id = excluded.calibre_id,
             analysis_id = excluded.analysis_id, state = 'read', error = NULL,
             updated_at = excluded.updated_at`,
        )
        .run(p.libraryId, u, book.calibreId, p.analysisId, now);
      markRelook(this.db, p.libraryId, u, 'reopened', now);
      reopened++;
    }
    // Every listed book due now is read before the lookups start (one run looks them all up).
    p.relookOpened = (p.relookOpened ?? 0) + reopened;
    if (p.relookOpened > 0 && relookDue(this.db, p.libraryId, now, 1).length === 0) {
      this.log(
        `Stage 4: ${p.relookOpened} books read again and looked up again (listed by a pass)`,
      );
      p.relookOpened = 0;
      p.phase = 'lookups';
      p.finishedAt = null;
    }
    addTime(p, 'relook', performance.now() - t);
  }

  // ------------------------------------------------------------ Bookmeter asked again

  /**
   * Bookmeter asked again for books without a link (bookmeter-reask.ts): true while there is
   * work that needs no answer from the fetcher (a look due or under way, answers in, the hold
   * switched). Never while only waiting on Bookmeter, so stage 4 On is never held up by it.
   */
  reaskPending(p: Stage4Progress, now = Date.now()): boolean {
    if (p.phase !== 'done' || p.error || !oneTimePassesDone(p)) return false;
    const f = getSettings(this.db).fetch;
    if ((f.bookmeterReaskDays ?? 60) <= 0) return false;
    const r = p.bookmeterReask;
    if (!r || r.phase === 'scan') return true;
    if (r.holdSeen !== (f.bookmeterReaskHold ?? true)) return true;
    if (r.lastScanAt === null || now - r.lastScanAt >= REASK_SCAN_EVERY_MS) return true;
    // Answers are taken in a few times an hour, all at once: Bookmeter answers every second,
    // and a round that always found one would never get to stage 4 On's writes.
    const every = (f.bookmeterReaskAnswersMinutes ?? 10) * 60_000;
    if (r.answersAt && now - r.answersAt < every) return false;
    return !!this.db
      .prepare(
        `SELECT 1 FROM fetch_waiters INDEXED BY fetch_waiters_ready WHERE ready = 1 AND library_id = ? LIMIT 1`,
      )
      .get(reaskWaiterLibrary(p.libraryId));
  }

  private async reaskStep(p: Stage4Progress, now = Date.now()): Promise<void> {
    const f = getSettings(this.db).fetch;
    const days = f.bookmeterReaskDays ?? 60;
    const hold = f.bookmeterReaskHold ?? true;
    const r = (p.bookmeterReask ??= emptyReask(now, hold));
    const t = performance.now();
    this.loadSnapshot(p.libraryId);
    if (r.phase !== 'scan') {
      const due =
        r.holdSeen !== hold || r.lastScanAt === null || now - r.lastScanAt >= REASK_SCAN_EVERY_MS;
      if (due) {
        r.phase = 'scan';
        r.cursor = '';
        r.total = r.outstanding;
        r.done = 0;
      }
    }
    r.holdSeen = hold;
    if (r.lowered !== REASK_PRIORITY) {
      const n = lowerReaskRequests(this.db, REASK_PRIORITY);
      if (n)
        this.log(`stage 4: ${n} Bookmeter requests of the look again moved behind other lookups`);
      r.lowered = REASK_PRIORITY;
    }
    if (r.phase === 'scan') await this.reaskScan(p, r, days, hold, now);
    if ((await this.reaskAnswers(p, r, hold)) < REASK_ANSWER_CHUNK) r.answersAt = now;
    if (r.phase !== 'scan') r.phase = r.outstanding > 0 ? 'answers' : 'done';
    addTime(p, 'bookmeter reask', performance.now() - t);
  }

  /** One chunk of a look: books due are asked again, held matches applied once the hold is off. */
  private async reaskScan(
    p: Stage4Progress,
    r: ReaskProgress,
    days: number,
    hold: boolean,
    now: number,
  ): Promise<void> {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT calibre_uuid FROM stage4_books
         WHERE analysis_id = ? AND state = 'proposed' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT ?`,
      )
      .all(p.analysisId, r.cursor, REASK_SCAN_CHUNK) as { calibre_uuid: string }[];
    const reqOf = db.prepare('SELECT state, updated_at FROM fetch_requests WHERE id = ?');
    const slicer = new Slicer(p);
    for (const row of rows) {
      await slicer.maybeYield();
      r.cursor = row.calibre_uuid;
      const book = this.book(row.calibre_uuid);
      // A book with a link is never asked again (only the snapshot is read for it).
      if (!book || book.identifiers.bookmeter) continue;
      const ev = this.loadOnline(p.libraryId, row.calibre_uuid);
      const id = ev?.requests['bookmeter-search'];
      if (!ev || !id || ev.bookmeter.accepted) continue;
      const prev = ev.bookmeter.reask;
      if (prev?.held) {
        await this.reaskRelease(p, ev, row.calibre_uuid, r, hold, book);
        continue;
      }
      const req = reqOf.get(id) as { state: string; updated_at: number } | undefined;
      if (!req || req.state !== 'done') continue;
      if (relookOpen(db, p.libraryId, row.calibre_uuid)) continue;
      const due = reaskDue(req.updated_at, prev, r.oneOffBefore, days, now);
      if (!due.due) continue;
      const title = ev.query.title;
      const asked = this.deps.queue.enqueue(
        {
          site: 'bookmeter',
          key: bookmeterReaskKey(title, now),
          url: bookmeterSearchUrl(title),
          accept: 'text/html, */*; q=0.01',
          priority: REASK_PRIORITY,
        },
        {
          libraryId: reaskWaiterLibrary(p.libraryId),
          uuid: row.calibre_uuid,
          step: 'reask-search',
        },
      );
      ev.bookmeter.reask = { at: now, oneOff: due.oneOff, phase: 'search', request: asked.id };
      this.saveEvidence(p.libraryId, row.calibre_uuid, ONLINE_KIND, ev);
      r.asked++;
      r.outstanding++;
      r.total++;
    }
    if (rows.length < REASK_SCAN_CHUNK) {
      r.phase = r.outstanding > 0 ? 'answers' : 'done';
      r.lastScanAt = now;
      this.log(
        `Stage 4: Bookmeter asked again for books without a link (${r.total} waiting, ${r.held} held, ${r.applied} applied so far)`,
      );
    }
  }

  /** Answers to the books asked again: the same steps as stage 4's own lookups. */
  private async reaskAnswers(p: Stage4Progress, r: ReaskProgress, hold: boolean): Promise<number> {
    const db = this.db;
    const q = this.deps.queue;
    const lib = reaskWaiterLibrary(p.libraryId);
    const ready = db
      .prepare(
        `SELECT request_id, calibre_uuid, step FROM fetch_waiters INDEXED BY fetch_waiters_ready
         WHERE ready = 1 AND library_id = ? LIMIT ?`,
      )
      .all(lib, REASK_ANSWER_CHUNK) as { request_id: number; calibre_uuid: string; step: string }[];
    const drop = db.prepare(
      'DELETE FROM fetch_waiters WHERE request_id = ? AND library_id = ? AND calibre_uuid = ? AND step = ?',
    );
    const reqOf = db.prepare('SELECT state, error, status FROM fetch_requests WHERE id = ?');
    const w = (uuid: string, step: string) => ({ libraryId: lib, uuid, step });
    const slicer = new Slicer(p);
    for (const wr of ready) {
      await slicer.maybeYield();
      const uuid = wr.calibre_uuid;
      const book = this.book(uuid);
      const ref = book ? this.loadRef(p.libraryId, uuid)?.file : null;
      const ev = book && ref ? this.loadOnline(p.libraryId, uuid) : null;
      const x = ev?.bookmeter.reask;
      const end = (why: string) => {
        x!.phase = 'done';
        x!.ended = why;
        r.outstanding = Math.max(0, r.outstanding - 1);
        r.answered++;
        r.done++;
      };
      if (!book || !ref || !ev || !x || x.phase === 'done') {
        if (x && x.phase !== 'done' && ev) {
          end('gone');
          this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
        } else if (!x || x.phase !== 'done') r.outstanding = Math.max(0, r.outstanding - 1);
        drop.run(wr.request_id, lib, uuid, wr.step);
        continue;
      }
      const req = reqOf.get(wr.request_id) as {
        state: string;
        error: string | null;
        status: number | null;
      };
      const body = req.state === 'done' ? q.readAnswer(wr.request_id) : null;
      const failed = body
        ? null
        : req.state === 'failed'
          ? `gave up: ${req.error ?? `HTTP ${req.status}`}`
          : req.state;
      const rec = this.record(book, ref, ev);
      const d = decideStage4(rec);
      const input = bookmeterBook(book, ref, d, rec.amazon?.product?.title);
      const stores = (id: string) => {
        x.phase = 'stores';
        q.enqueue(
          {
            site: 'bookmeter',
            key: `stores:${id}`,
            url: bookmeterStoresUrl(id),
            accept: 'application/json, text/javascript, */*; q=0.01',
            priority: REASK_PRIORITY,
          },
          w(uuid, 'reask-stores'),
        );
      };
      let finished = false;
      if (wr.step === 'reask-search') {
        if (!body) end(failed ?? 'no answer');
        else {
          x.hits = parseBookmeterSearch(body);
          const acc = acceptBookmeter(x.hits, input);
          x.accepted = acc.hit ? { id: acc.hit.id, reason: acc.reason } : null;
          if (!acc.hit) end('no match');
          else {
            const au = bookmeterAuthor(d.values.au);
            if (au) {
              x.phase = 'listing';
              q.enqueue(
                { site: 'bookmeter', ...bookmeterAuthorPage(au, 1), priority: REASK_PRIORITY },
                w(uuid, 'reask-listing'),
              );
            } else stores(acc.hit.id);
          }
        }
      } else if (wr.step === 'reask-listing') {
        // As stage 4's own 'bookmeter-listing' step: page by page, then the pick over both.
        const prev = x.listing?.hits ?? [];
        const key = this.requestKey(wr.request_id) ?? '';
        const page = Number(key.slice(key.lastIndexOf('\n') + 1)) || 1;
        let more = false;
        if (!body) x.listing = { hits: prev, pages: page - 1 };
        else {
          const pageHits = parseBookmeterSearch(body);
          x.listing = { hits: mergeHits(prev, pageHits), pages: page };
          const au = bookmeterAuthor(
            key.startsWith(BOOKMETER_AUTHOR_LIST_KEY)
              ? [key.slice(BOOKMETER_AUTHOR_LIST_KEY.length, key.lastIndexOf('\n'))]
              : [],
          );
          const answers = bookmeterAnswers({ bookmeter: { hits: x.hits, listing: x.listing } });
          const matched = x.accepted ? answers.find((h) => h.id === x.accepted!.id) : null;
          const stop =
            typeof matched?.registrations === 'number' ? Math.max(0, matched.registrations) : 0;
          const cap = getSettings(db).fetch.bookmeterAuthorPages ?? 8;
          if (au && authorWalkGoesOn(pageHits, page, stop, cap)) {
            q.enqueue(
              { site: 'bookmeter', ...bookmeterAuthorPage(au, page + 1), priority: REASK_PRIORITY },
              w(uuid, 'reask-listing'),
            );
            more = true;
          }
        }
        if (!more) {
          const acc = acceptBookmeter(
            bookmeterAnswers({ bookmeter: { hits: x.hits, listing: x.listing } }),
            input,
          );
          if (acc.hit) x.accepted = { id: acc.hit.id, reason: acc.reason };
          stores(x.accepted!.id);
        }
      } else if (wr.step === 'reask-stores') {
        const hit = bookmeterAnswers({ bookmeter: { hits: x.hits, listing: x.listing } }).find(
          (h) => h.id === x.accepted?.id,
        );
        const comic = book.tags.includes('マンガ') || d.values.fmt === 'manga';
        const not = body
          ? reaskNotTheBook(
              book.identifiers,
              body,
              comic,
              `${book.title} ${d.values.t ?? ''}`,
              hit?.title ?? '',
            )
          : null;
        if (!body) end(`stores: ${failed ?? 'no answer'}`);
        else if (not) end(`not the book: ${not}`);
        else {
          x.stores = parseBookmeterStores(body);
          x.proof = compareIds(book.identifiers, listingIds(body)).agree;
          end('matched');
          r.matched++;
          finished = true;
        }
      } else end(`unknown step ${wr.step}`);
      drop.run(wr.request_id, lib, uuid, wr.step);
      if (finished) {
        // Only a match proven the book's is written without a person looking; any other waits for
        // a review whatever the hold (the first look's review, 2026-12-23: 10 of 222 wrong).
        x.unproven = this.reaskUnproven(p.libraryId, book, ev);
        if (x.unproven) r.unproven = (r.unproven ?? 0) + 1;
        if (x.unproven || (x.oneOff && hold)) {
          x.held = true;
          r.held++;
        }
      }
      this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
      if (finished && !x.held) await this.reaskApply(p, ev, uuid, r);
    }
    return ready.length;
  }

  /**
   * A held match on the look's pass: a review's mark decides it (right: written; wrong: ended);
   * without one, a match proven the book's is written once the hold is off, and any other waits.
   * Matches held before the proof existed are judged by it here (their store ids, no listing).
   */
  private async reaskRelease(
    p: Stage4Progress,
    ev: OnlineEvidence,
    uuid: string,
    r: ReaskProgress,
    hold: boolean,
    book: Stage2Book,
  ): Promise<void> {
    const x = ev.bookmeter.reask!;
    if (!x.unproven && !x.reviewed) {
      const was = x.unproven;
      x.unproven = this.reaskUnproven(p.libraryId, book, ev);
      if (x.unproven) r.unproven = (r.unproven ?? 0) + 1;
      if (x.unproven !== was) this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
    }
    if (x.reviewed && !x.reviewed.right) {
      x.held = false;
      r.held = Math.max(0, r.held - 1);
      if (x.unproven) r.unproven = Math.max(0, (r.unproven ?? 1) - 1);
      x.ended = `wrong in review: ${x.reviewed.why}`;
      this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
      return;
    }
    if (x.reviewed?.right || (!hold && !x.unproven)) await this.reaskApply(p, ev, uuid, r);
  }

  /**
   * Review marks for held matches (`POST /cleanup/stages/4/bookmeter-reask/review`; see
   * recordReaskReview).
   */
  reaskReview(marks: ReaskMark[], now = Date.now()): { marked: number; notHeld: string[] } {
    return recordReaskReview(this.db, this.deps.libraryId, marks, now);
  }

  /**
   * A match found by asking again becomes the book's: its evidence takes the new answers (as a
   * fresh lookup would have stored them) and the book is proposed again. Only while the book is
   * still proposed in this analysis and Calibre still has no Bookmeter link.
   */
  private async reaskApply(
    p: Stage4Progress,
    ev: OnlineEvidence,
    uuid: string,
    r: ReaskProgress,
  ): Promise<void> {
    const x = ev.bookmeter.reask;
    if (!x?.accepted || x.applied) return;
    if (x.held) {
      x.held = false;
      r.held = Math.max(0, r.held - 1);
      if (x.unproven) r.unproven = Math.max(0, (r.unproven ?? 1) - 1);
    }
    const state = (
      this.db
        .prepare('SELECT state FROM stage4_books WHERE analysis_id = ? AND calibre_uuid = ?')
        .get(p.analysisId, uuid) as { state: string } | undefined
    )?.state;
    if (state !== 'proposed' || this.book(uuid)?.identifiers.bookmeter || ev.bookmeter.accepted) {
      x.ended = 'not applied: the book changed since it was asked';
      this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
      return;
    }
    ev.bookmeter = {
      ...ev.bookmeter,
      hits: x.hits,
      listing: x.listing,
      accepted: x.accepted,
      reason: x.accepted.reason,
      stores: x.stores,
    };
    delete ev.bookmeter.failed;
    if (x.request) ev.requests['bookmeter-search'] = x.request;
    x.applied = true;
    r.applied++;
    this.saveEvidence(p.libraryId, uuid, ONLINE_KIND, ev);
    await this.proposeBook(p, uuid);
  }

  /** The failed reads' pass on the stage-4 card while it runs (the re-read pass's bar). */
  errorReadBar(p: Stage4Progress | null, now = Date.now()): RereadBar | null {
    const r = p?.errorRead;
    if (!p || p.phase !== 'done' || !r || r.phase === 'done' || !r.total) return null;
    const left = Math.max(0, r.total - r.done);
    const etaSeconds =
      r.startedAt && r.done >= ERROR_READ_CHUNK && now > r.startedAt
        ? Math.round((((now - r.startedAt) / r.done) * left) / 1000)
        : null;
    return {
      done: r.done,
      total: r.total,
      read: r.reopened + r.unreadable,
      changed: r.reopened,
      etaSeconds,
      kind: 'failed',
    };
  }

  private async ndlRolesStep(p: Stage4Progress): Promise<void> {
    const r0 = (p.ndlRoles ??= { phase: 'books', version: 0, cursor: '', asked: 0 });
    if (r0.version >= NDL_ROLES_VERSION) return;
    const db = this.db;
    const t = performance.now();
    this.loadSnapshot(p.libraryId);
    const rows = db
      .prepare(
        `SELECT calibre_uuid, labeled FROM stage4_books
         WHERE library_id = ? AND state = 'proposed' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(p.libraryId, r0.cursor) as { calibre_uuid: string; labeled: number }[];
    const slicer = new Slicer(p);
    for (const r of rows) {
      await slicer.maybeYield();
      r0.cursor = r.calibre_uuid;
      const book = this.book(r.calibre_uuid);
      const ref = book ? this.loadRef(p.libraryId, r.calibre_uuid)?.file : null;
      const ev = book && ref ? this.loadOnline(p.libraryId, r.calibre_uuid) : null;
      if (!book || !ref || !ev || ev.ndl !== undefined) continue;
      const rec = this.record(book, ref, ev);
      if (!ndlCandidate(rec, decideStage4(rec).values.fmt)) continue;
      const w = (s: string) => ({ libraryId: p.libraryId, uuid: r.calibre_uuid, step: s });
      if (!this.askNdl(book, ev, rec, r.labeled === 1 ? LABELED_PRIORITY : 0, w)) continue;
      db.transaction(() => {
        this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
        db.prepare(
          `UPDATE stage4_books SET state = 'waiting', pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
        ).run(ev.open.length, Date.now(), p.libraryId, r.calibre_uuid);
      })();
      r0.asked++;
    }
    if (rows.length < 200) {
      r0.phase = 'done';
      r0.version = NDL_ROLES_VERSION;
      this.log(`Stage 4: NDL Search asked for the credits of ${r0.asked} manga (rules 17)`);
      if (r0.asked > 0) {
        p.phase = 'lookups';
        p.finishedAt = null;
      }
    }
    addTime(p, 'ndl roles', performance.now() - t);
  }

  private async bookmeterEditionsStep(p: Stage4Progress): Promise<void> {
    const r0 = (p.bookmeterEditions ??= { phase: 'books', cursor: '', changed: 0, reopened: 0 });
    if (r0.phase === 'done') return;
    const db = this.db;
    const t = performance.now();
    this.loadSnapshot(p.libraryId);
    const rows = db
      .prepare(
        `SELECT calibre_uuid, labeled FROM stage4_books
         WHERE library_id = ? AND state = 'proposed' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(p.libraryId, r0.cursor) as { calibre_uuid: string; labeled: number }[];
    const slicer = new Slicer(p);
    for (const r of rows) {
      await slicer.maybeYield();
      r0.cursor = r.calibre_uuid;
      const book = this.book(r.calibre_uuid);
      const ref = book ? this.loadRef(p.libraryId, r.calibre_uuid)?.file : null;
      const ev = book && ref ? this.loadOnline(p.libraryId, r.calibre_uuid) : null;
      if (!book || !ref || !ev?.bookmeter.hits) continue;
      const rec = this.record(book, ref, ev);
      const d = decideStage4(rec);
      const acc = acceptBookmeter(
        ev.bookmeter.hits,
        bookmeterBook(book, ref, d, rec.amazon?.product?.title),
      );
      if ((acc.hit?.id ?? null) === (ev.bookmeter.accepted?.id ?? null)) continue;
      r0.changed++;
      ev.bookmeter.accepted = acc.hit ? { id: acc.hit.id, reason: acc.reason } : null;
      ev.bookmeter.reason = acc.reason;
      ev.bookmeter.stores = {};
      if (acc.hit) {
        ev.open.push('stores');
        this.deps.queue.enqueue(
          {
            site: 'bookmeter',
            key: `stores:${acc.hit.id}`,
            url: bookmeterStoresUrl(acc.hit.id),
            accept: 'application/json, text/javascript, */*; q=0.01',
            priority: r.labeled === 1 ? LABELED_PRIORITY : 0,
          },
          { libraryId: p.libraryId, uuid: r.calibre_uuid, step: 'bookmeter-stores' },
        );
        db.transaction(() => {
          this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
          db.prepare(
            `UPDATE stage4_books SET state = 'waiting', pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
          ).run(ev.open.length, Date.now(), p.libraryId, r.calibre_uuid);
        })();
        r0.reopened++;
      } else {
        this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
        await this.proposeBook(p, r.calibre_uuid);
      }
    }
    if (rows.length < 200) {
      r0.phase = 'done';
      this.log(
        `Stage 4: Bookmeter's edition check changed ${r0.changed} matches (${r0.reopened} wait for another hit's store list)`,
      );
      if (r0.reopened > 0) {
        p.phase = 'lookups';
        p.finishedAt = null;
      }
    }
    addTime(p, 'bookmeter editions', performance.now() - t);
  }

  /** The fetch key (ASIN, ranobedb book:id, BookWalker URL) a stored request id asked for. */
  /** The book as its file shows it, for judging a record against (record-judge.ts). */
  private bookFacts(p: Stage4Progress, book: { uuid: string }, ev: OnlineEvidence): BookFacts {
    const f = this.loadRef(p.libraryId, book.uuid)?.file;
    return {
      // The file's own title (its volume mark), else the query's.
      title: f?.opf_title || ev.query.title,
      text: `${f?.front_text ?? ''}
${f?.colophon_text ?? ''}`,
      textBook: ev.query.text_book,
    };
  }

  /** The next Amazon search result after an empty product page (AMAZON_EMPTY_TRIES at most). */
  private nextAmazon(
    uuid: string,
    ev: OnlineEvidence,
    emptyAsin: string | null,
  ): [string, string] | null {
    if (emptyAsin) ev.amazon.empty = [...(ev.amazon.empty ?? []), emptyAsin];
    const empty = new Set(ev.amazon.empty ?? []);
    if (empty.size >= AMAZON_EMPTY_TRIES) return null;
    const cands = (ev.amazon.search_candidates ?? []).slice(0, 6).filter((c) => !empty.has(c[0]));
    return this.amazonPick(uuid, ev, cands);
  }

  /** The Amazon search result that is the book. */
  private amazonPick(
    uuid: string,
    ev: OnlineEvidence,
    cands: [string, string][],
  ): [string, string] | null {
    const pick = convertedKindOf(this.db, uuid) === 'import' ? importPick : pickByVolume;
    return pick(ev.query.title, cands, ev.query.text_book);
  }

  /**
   * The book's BookWalker page is another author's book of the book's own title
   * (wrong-volume/author.ts): its title is the book's (as Calibre has it now, as stage 4 found
   * it or as the file names it: the pages stage 4 would save as the book's id; a page under
   * another title is the text pages' older judgment's, record-judge.ts), it names a person as
   * its author and nobody on it is one of the book's authors, as Calibre has them now, as
   * stage 4 found them or as the file names them, nor one its Amazon record credits.
   * A record stored before the pages' credits were read (most text books') is read again from
   * the fetch cache: its keywords alone don't say who is the author and who the translator.
   * A page that can't be read again is never set aside.
   */
  private bwOtherAuthor(book: Stage2Book, ev: OnlineEvidence, libraryId: string): boolean {
    return this.bwOtherBook(book, ev, libraryId) !== null;
  }

  /** bwOtherAuthor's answer as other_author keeps it: the page, and its form when that is the proof. */
  private bwOtherBook(
    book: Stage2Book,
    ev: OnlineEvidence,
    libraryId: string,
  ): { url: string; description: string | null; form?: PageForm } | null {
    let d = ev.bookwalker.detail;
    if (!d?.title || !d.url) return null;
    if (!d.credits) {
      const id = ev.requests['bookwalker-detail'];
      const row =
        id === undefined || id === null
          ? undefined
          : (this.db.prepare('SELECT url FROM fetch_requests WHERE id = ?').get(id) as
              | { url: string }
              | undefined);
      const body = row?.url === d.url ? this.deps.queue.readAnswer(id) : null;
      if (!body) return null;
      d = { ...parseBwDetail(body), url: d.url };
      if (!d.title) return null;
    }
    const found = calibreAsFound(book, this.stage4Writes(book.uuid));
    const page = sameTitleKey(d.title);
    if (!page || ![book.title, found.title, ev.query.title].some((t) => sameTitleKey(t) === page))
      return null;
    const authors = [
      ...new Set([
        ...book.authors,
        ...found.authors,
        ...(ev.query.author ? [ev.query.author] : []),
      ]),
    ];
    const page0 = { url: d.url, description: ev.bookwalker.detail!.description ?? null };
    if (pageAuthor(authors, d, this.ownCredits(book, ev)).verdict === 'wrong') return page0;
    // The same work's other form (author.ts pageOtherForm): the manga's page on the novel.
    const o = pageOtherForm(this.kindOfBook(libraryId, book).kind, authors, d);
    return o ? { ...page0, form: o.form } : null;
  }

  /** The form of a page set aside as the same work's other form (null: another author's). */
  private bwOtherFormOf(
    libraryId: string,
    book: Stage2Book,
    page: Parameters<typeof pageForm>[0],
  ): PageForm | null {
    return pageOtherForm(this.kindOfBook(libraryId, book).kind, book.authors, page)?.form ?? null;
  }

  /** The people the book's own other records credit: its Amazon product, openBD's of its ISBN. */
  private ownCredits(book: Stage2Book, ev: OnlineEvidence): string[] {
    const prod = ev.amazon.product as
      | { authors?: { name?: string | null }[] | null }
      | null
      | undefined;
    const others = (prod?.authors ?? []).map((a) => a?.name ?? '').filter(Boolean);
    // And the people openBD's record of its ISBN credits (as Ids of another volume reads them).
    const isbn = (book.identifiers.isbn ?? '').replace(/[^0-9]/g, '');
    const rec = isbn.length === 13 ? openbdRecord(this.db, isbn) : null;
    if (rec?.credits) others.push(...rec.credits);
    return others;
  }

  /**
   * The saved page of the BOOK☆WALKER id Calibre holds, when it is another author's book by the
   * rule that takes the id off (Ids of another volume, pass.ts bookwalkerAuthor: Calibre's
   * authors alone, then the book's own other records): its address and description. Null when
   * the book holds no id, the page was never saved or nothing is proven. Never fetched.
   */
  private bwHeldOtherAuthor(
    book: Stage2Book,
    ev: OnlineEvidence,
    libraryId: string,
  ): { url: string; description: string | null; form?: PageForm } | null {
    const id = book.identifiers.bookwalker;
    if (!id) return null;
    const url = `https://bookwalker.jp/de${id}/`;
    const r = this.db
      .prepare(
        `SELECT id FROM fetch_requests WHERE site = 'bookwalker' AND key = ? AND state = 'done'`,
      )
      .get(url) as { id: number } | undefined;
    const body = r ? this.deps.queue.readAnswer(r.id) : null;
    if (!body) return null;
    let page: ReturnType<typeof parseBwDetail>;
    try {
      page = parseBwDetail(body);
    } catch {
      return null;
    }
    if (!page.title) return null;
    const other =
      pageAuthor(book.authors, page).verdict === 'wrong' &&
      pageAuthor(book.authors, page, this.ownCredits(book, ev)).verdict === 'wrong';
    const form = other ? null : this.bwOtherFormOf(libraryId, book, page);
    if (!other && !form) return null;
    // Only for a book whose description is that page's text: the one thing this is read for.
    // Any other book is left as it is (looked at again, 今日から俺はロリのヒモ!, a manga, was
    // offered its novel's Amazon id: rehearsal of 2026-12-15).
    const comments = this.calibreExtras(libraryId, book.calibreId)?.comments;
    if (!page.description || !sameText(comments, cleanDescription(page.description).text))
      return null;
    // And, for the other form's page, only when a record of the book's own form is at hand to
    // take its place (the manga above has its novel's Amazon record and no page of its own).
    if (form) {
      const own = form === 'comic' ? 'text' : 'comic';
      const product = ev.amazon.product as { title?: string | null } | null | undefined;
      const now = ev.bookwalker.detail;
      if (amazonKind(product?.title ?? '') !== own && (!now || pageForm(now) !== own)) return null;
    }
    return { url, description: page.description, ...(form ? { form } : {}) };
  }

  /** A pick made again found nothing better: the book keeps its BookWalker record. */
  private keepPreviousBw(ev: OnlineEvidence): void {
    const prev = ev.bookwalker.previous;
    if (!prev) return;
    delete ev.bookwalker.previous;
    ev.bookwalker.detail = prev.detail;
    delete ev.bookwalker.failed;
    if (prev.request !== null) ev.requests['bookwalker-detail'] = prev.request;
  }

  private requestKey(id: number | undefined): string | null {
    if (id === undefined) return null;
    const r = this.db.prepare('SELECT key FROM fetch_requests WHERE id = ?').get(id) as
      | { key: string }
      | undefined;
    return r?.key ?? null;
  }

  /**
   * Once per analysis, at REPICK_VERSION: the Amazon, RanobeDB and BookWalker picks of every
   * finished book made again with the fixed picker (pick.ts).
   *
   * Version 1 (series-order follow-up, 2026-11-22) picked from the stored search results and
   * dropped the old record before the new one came: on the live run it replaced 118 BookWalker
   * records that were the book (BookWalker's list had been stored cut at 40, so 「…異世界生活 6」
   * took the guide book 「Re：zeropedia」) and 24 Amazon ones (the bare-titled result of another
   * format, an empty page). Version 2: a book keeps its record unless the new pick fits it better
   * (record-judge.ts); the record stays beside the request (previous) and comes back if the new
   * page is no better or doesn't come; BookWalker's whole series list is read again (cached
   * pages are answered from the cache, so a book picked wrong by version 1 gets its record back
   * without a request to the store).
   */
  private async repickStep(p: Stage4Progress): Promise<void> {
    if (p.repick && (p.repick.version ?? 1) < REPICK_VERSION)
      p.repick = {
        phase: 'books',
        cursor: '',
        amazon: 0,
        ranobedb: 0,
        bookwalker: 0,
        reopened: 0,
        version: REPICK_VERSION,
      };
    const r0 = (p.repick ??= {
      phase: 'books',
      cursor: '',
      amazon: 0,
      ranobedb: 0,
      bookwalker: 0,
      reopened: 0,
      version: REPICK_VERSION,
    });
    if (r0.phase === 'done') return;
    const db = this.db;
    const t = performance.now();
    // The books are proposed against Calibre's snapshot: loaded first (version 2 ran before it
    // was, right after a restart, and marked the 4,367 books it proposed again "evidence missing":
    // the live run of 2026-11-22).
    this.loadSnapshot(p.libraryId);
    if (r0.cursor === '') {
      // Those books proposed again, now the snapshot is there; the analysis then makes its final
      // pass again, so the AI step decides them too.
      const lost = db
        .prepare(
          `SELECT calibre_uuid FROM stage4_books WHERE library_id = ? AND state = 'error' AND error = 'evidence missing'`,
        )
        .all(p.libraryId) as { calibre_uuid: string }[];
      for (const b of lost) await this.proposeBook(p, b.calibre_uuid);
      r0.reopened += lost.length;
      r0.healed = lost.length;
    }
    const rows = db
      .prepare(
        `SELECT calibre_uuid, labeled FROM stage4_books
         WHERE library_id = ? AND state = 'proposed' AND calibre_uuid > ? ORDER BY calibre_uuid LIMIT 200`,
      )
      .all(p.libraryId, r0.cursor) as { calibre_uuid: string; labeled: number }[];
    const slicer = new Slicer(p);
    const mangaLibrary = isMangaLibrary(this.db, p.libraryId);
    for (const r of rows) {
      await slicer.maybeYield();
      r0.cursor = r.calibre_uuid;
      // A book no longer in Calibre (moved out, removed) is left as it is: reopened, it could
      // never be answered and proposed, and the lookups would wait for it for ever (manga D2:
      // 202 of manga-library's 925 books gone from Calibre since their move, on a live copy).
      if (!this.book(r.calibre_uuid)) continue;
      const ev = this.loadOnline(p.libraryId, r.calibre_uuid);
      if (!ev) continue;
      const q = this.deps.queue;
      const prio = r.labeled === 1 ? LABELED_PRIORITY : 0;
      const w = (step: string) => ({ libraryId: p.libraryId, uuid: r.calibre_uuid, step });
      const qt = ev.query.title;
      const tb = ev.query.text_book;
      const open = new Set(ev.open);
      let changedBw = false;
      let facts: BookFacts | null = null;
      const bookFacts = () => (facts ??= this.bookFacts(p, { uuid: r.calibre_uuid }, ev));

      // Amazon: the product page of the pick among the search results, if it fits better.
      if (ev.amazon.picked_from_search && ev.amazon.search_candidates) {
        const old = this.requestKey(ev.requests['amazon-dp']);
        const cur = ev.amazon.product ?? null;
        // The page the book has is empty (the bare-titled result of another format): the next.
        const pick =
          cur && !cur.title && old
            ? this.nextAmazon(r.calibre_uuid, ev, old)
            : this.amazonPick(r.calibre_uuid, ev, ev.amazon.search_candidates.slice(0, 6));
        if (
          pick &&
          pick[0] !== old &&
          (!cur?.title || replaces(bookFacts(), amazonFacts(cur), { title: pick[1] }))
        ) {
          ev.amazon.previous = { product: cur, request: ev.requests['amazon-dp'] ?? null };
          delete ev.amazon.product;
          delete ev.amazon.gone;
          delete ev.amazon.failed;
          open.add('amazon');
          ev.requests['amazon-dp'] = q.enqueue(
            {
              site: 'amazon-dp',
              key: pick[0],
              url: `https://www.amazon.co.jp/dp/${pick[0]}`,
              priority: prio,
            },
            w('amazon-dp'),
          ).id;
          r0.amazon++;
        }
      }

      // RanobeDB: the book of the pick, when similar enough and it fits better; a record that is
      // the book is never dropped because the pick now finds none.
      const hits = ev.ranobedb.search_candidates ?? [];
      if (hits.length) {
        const pick = pickByVolume(qt, hits, tb);
        const want = pick && sim(qt, pick[1]) >= 0.7 ? String(pick[0]) : null;
        const cur = ev.ranobedb.book ?? null;
        const old = cur ? String(cur.id) : null;
        if (
          pick &&
          want &&
          want !== old &&
          (!cur ||
            replaces(bookFacts(), { title: cur.title_orig as string | null }, { title: pick[1] }))
        ) {
          if (cur)
            ev.ranobedb.previous = {
              book: cur,
              series: ev.ranobedb.series ?? null,
              author_match: ev.ranobedb.author_match ?? null,
            };
          delete ev.ranobedb.book;
          delete ev.ranobedb.series;
          delete ev.ranobedb.author_match;
          delete ev.ranobedb.failed;
          open.add('ranobedb');
          q.enqueue(
            {
              site: 'ranobedb',
              key: `book:${want}`,
              url: `https://ranobedb.org/api/v0/book/${want}`,
              priority: prio,
            },
            w('ranobedb-book'),
          );
          r0.ranobedb++;
        }
      }

      // BookWalker: the search's pick, its series list read whole again (from the cache), or a
      // book page; the book keeps its record unless the new pick fits it better.
      const bwSearch = ev.bookwalker.search_candidates ?? [];
      if (bwSearch.length) {
        // An empty page or a manga edition held by a text book is not the book: set aside.
        if (bwUnusable(ev)) {
          if (bwMangaForText(ev)) r0.manga = (r0.manga ?? 0) + 1;
          setAsideBw(ev, this.requestKey(ev.requests['bookwalker-series']));
          changedBw = true;
        }
        const s = ev.bookwalker.rejected?.length
          ? nextBw(ev)
          : pickByVolume(qt, closeTitles(qt, bwSearch.slice(0, 8)), tb, isBwBook);
        const cur = ev.bookwalker.detail ?? null;
        const curUrl = cur?.url ?? null;
        const oldSeries = this.requestKey(ev.requests['bookwalker-series']);
        const stored = ev.bookwalker.series_candidates ?? [];
        let fetch: {
          url: string;
          step: 'bookwalker-series' | 'bookwalker-detail';
          reread?: boolean;
        } | null = null;
        if (s && s[0].includes('/series/')) {
          // A list stored cut (exactly 40) is read whole again; another series is read.
          if (s[0] !== oldSeries || stored.length === 40)
            fetch = { url: s[0], step: 'bookwalker-series' };
          else {
            const v = pickByVolume(qt, closeTitles(qt, stored), tb);
            if (
              v &&
              v[0] !== curUrl &&
              (!cur || replaces(bookFacts(), bwFacts(cur), { title: v[1] }))
            )
              fetch = { url: v[0], step: 'bookwalker-detail' };
          }
        } else if (
          s &&
          s[0].includes('/de') &&
          s[0] !== curUrl &&
          (!cur || replaces(bookFacts(), bwFacts(cur), { title: s[1] }))
        ) {
          fetch = { url: s[0], step: 'bookwalker-detail' };
        }
        if (
          !fetch &&
          cur &&
          curUrl &&
          isMangaBook(this.db, p.libraryId, r.calibre_uuid, mangaLibrary) &&
          clearlyNotTheBook(bookFacts(), qt, bwFacts(cur))
        ) {
          // A manga's page that is clearly another book (picked before closeTitles), with no close
          // result among the search's: set aside, the book goes on without BookWalker. Text books'
          // pages stay as they are (manga D2 rehearsal: 6,704 of japanese-library's are another
          // book, but asked again without them the models got two labeled illustrators wrong;
          // their own measurement first).
          setAsideBw(ev, this.requestKey(ev.requests['bookwalker-series']));
          changedBw = true;
          r0.notBook = (r0.notBook ?? 0) + 1;
        } else if (!fetch && !tb && cur && curUrl && cur.credits === undefined) {
          // A manga's own page, parsed before its credits were read: read again (the cache answers).
          fetch = { url: curUrl, step: 'bookwalker-detail', reread: true };
          r0.credits = (r0.credits ?? 0) + 1;
        }
        if (fetch) {
          if (cur && !fetch.reread)
            ev.bookwalker.previous = {
              detail: cur,
              request: ev.requests['bookwalker-detail'] ?? null,
            };
          delete ev.bookwalker.detail;
          delete ev.bookwalker.failed;
          if (fetch.step === 'bookwalker-series') delete ev.bookwalker.series_candidates;
          open.add('bookwalker');
          q.enqueue(
            { site: 'bookwalker', key: fetch.url, url: fetch.url, priority: prio },
            w(fetch.step),
          );
          if (!fetch.reread) r0.bookwalker++;
        }
      }

      if (open.size === ev.open.length) {
        // Only a manga record set aside and nothing else to read: proposed again as it is.
        if (changedBw) {
          this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
          await this.proposeBook(p, r.calibre_uuid);
        }
        continue;
      }
      ev.open = [...open];
      db.transaction(() => {
        this.saveEvidence(p.libraryId, r.calibre_uuid, ONLINE_KIND, ev);
        db.prepare(
          `UPDATE stage4_books SET state = 'waiting', pending = ?, updated_at = ? WHERE library_id = ? AND calibre_uuid = ?`,
        ).run(ev.open.length, Date.now(), p.libraryId, r.calibre_uuid);
      })();
      r0.reopened++;
    }
    if (rows.length < 200) {
      r0.phase = 'done';
      this.log(
        `Stage 4: picks made again with the fixed picker (version ${REPICK_VERSION}): ${r0.reopened} books wait for another record (Amazon ${r0.amazon}, RanobeDB ${r0.ranobedb}, BookWalker ${r0.bookwalker}; BookWalker manga editions set aside for text books: ${r0.manga ?? 0}; BookWalker pages that are not the book set aside: ${r0.notBook ?? 0}; manga pages read again for their credits: ${r0.credits ?? 0})`,
      );
      if (r0.reopened > 0) {
        p.phase = 'lookups';
        p.finishedAt = null;
      }
    }
    addTime(p, 'repick', performance.now() - t);
  }

  // ------------------------------------------------------------ the AI step (WP20e)

  /** A book's inputs for the AI step: its sources as fetched, the rules' record and decision. */
  aiInputs(
    p: Stage4Progress,
    uuid: string,
  ): {
    book: Stage2Book;
    base: RefRecord;
    record: RefRecord;
    decision: Stage4Decision;
  } | null {
    this.loadSnapshot(p.libraryId);
    const book = this.book(uuid);
    const ref = this.loadRef(p.libraryId, uuid);
    const ev = this.loadOnline(p.libraryId, uuid);
    if (!book || !ref?.file || !ev) return null;
    const base = this.baseRecord(book, ref.file, ev);
    const record = this.record(book, ref.file, ev);
    return { book, base, record, decision: decideStage4(record) };
  }

  /** Stage 5 (WP20f): Calibre's series, number and description now (the snapshot's extras). */
  extrasOf(p: Stage4Progress, calibreId: number): Stage4Extras | null {
    this.loadSnapshot(p.libraryId);
    return this.extras?.get(calibreId) ?? null;
  }

  /** Every book's extras at once (one look at the snapshot file, not one per book). */
  extrasAll(p: Stage4Progress): ReadonlyMap<number, Stage4Extras> {
    this.loadSnapshot(p.libraryId);
    return this.extras ?? new Map();
  }

  /** Proposes a book again with the AI's decided values (from ai_values). */
  async proposeWithAi(
    p: Stage4Progress,
    uuid: string,
    ai: (Stage4AiValues & { asked: boolean }) | null,
  ): Promise<boolean> {
    this.loadSnapshot(p.libraryId);
    const book = this.book(uuid);
    if (!book) return false;
    const settings = getSettings(this.db);
    const cover = await this.calibreCoverNow(p, book);
    const res = this.proposalsFor(p, uuid, settings, cover, ai);
    if (!res) return false;
    this.db.transaction(() => this.writeProposals(p, book, res.proposals))();
    return true;
  }

  /** The labeled books in the library now: label id, the book's uuid and its label. */
  labeledBooks(p: Stage4Progress): { gid: string; uuid: string; gold: Stage4Gold }[] {
    const file = this.referenceFile();
    if (!file) return [];
    const { gold: gold800 } = loadGold(file);
    if (!gold800) return [];
    const snap = this.loadSnapshot(p.libraryId);
    const out: { gid: string; uuid: string; gold: Stage4Gold }[] = [];
    const { gold, mapped } = this.allLabels(p.libraryId, gold800 as Record<string, Stage4Gold>);
    for (const [gid, calibreId] of mapped) {
      const book = snap.books.get(calibreId);
      if (book) out.push({ gid, uuid: book.uuid, gold: gold[gid] });
    }
    return out;
  }

  async gateNow(p: Stage4Progress): Promise<Record<string, unknown> | null> {
    const file = this.referenceFile();
    if (!file) return null;
    const { gold: gold800 } = loadGold(file);
    if (!gold800) return null;
    const settings = getSettings(this.db);
    const { gold, mapped } = this.allLabels(p.libraryId, gold800 as Record<string, Stage4Gold>);
    // One gate across the libraries: this library's labeled books are saved, then the gate is
    // scored over every library's (each labeled book is in one library; one library = as before).
    const mine: GateBook4[] = [];
    const slicer = new Slicer(p);
    for (const [gid, calibreId] of mapped) {
      await slicer.maybeYield();
      const book = this.snapshot?.books.get(calibreId);
      if (!book) continue;
      const res = this.proposalsFor(p, book.uuid, settings);
      if (!res) continue;
      mine.push({
        gid,
        values: res.decision.values as unknown as Record<ScoredField, unknown>,
        auto: res.decision.auto,
        kind: res.decision.values.kind ?? null,
      });
    }
    saveGatePart(this.db, STAGE, 'rules', this.deps.libraryId, mine);
    // Manga D2: the text and manga groups apart, by the label's format (format-gate.ts); the
    // 600 and check D are gold800's samples as before.
    const groups = {
      ABC: emptyScores(),
      D: emptyScores(),
      all: emptyScores(),
      text: emptyScores(),
      manga: emptyScores(),
    };
    const kind = { right: 0, all: 0 };
    let books = 0;
    let mangaBooks = 0;
    for (const b of unionOfParts<GateBook4>(this.db, STAGE, 'rules', this.deps.libraryId)) {
      const g = gold[b.gid];
      if (!g) continue;
      books += 1;
      if (!isMangaGid(b.gid))
        addScore(groups[g.sample === 'D' ? 'D' : 'ABC'], b.gid, b.values, b.auto as never, g);
      addScore(groups.all, b.gid, b.values, b.auto as never, g);
      const group = labelGroup(g.fmt) ?? 'text';
      if (group === 'manga') mangaBooks += 1;
      addScore(groups[group], b.gid, b.values, b.auto as never, g);
      kind.all += 1;
      if (g.kind === b.kind) kind.right += 1;
    }
    const fields: Record<string, unknown> = {};
    for (const f of SCORED_FIELDS) {
      const name = FIELD_NAMES[f];
      // The text group decides text books (and is the field's line on the page), the manga
      // group manga and image-only books.
      const all = groups.text[f];
      const pct = percent(all.right, all.auto);
      const bar = stage4Bar(settings, name);
      const below = pct !== null && all.auto >= settings.gate.minBooks && pct < bar;
      const m = groups.manga[f];
      const mPct = percent(m.right, m.auto);
      const mBelow = mPct !== null && m.auto >= settings.gate.minBooks && mPct < bar;
      fields[name] = {
        auto: all.auto,
        scored: all.scored,
        right: all.right,
        percent: pct,
        bar,
        below,
        manga: {
          auto: m.auto,
          scored: m.scored,
          right: m.right,
          percent: mPct,
          below: mBelow,
          wrong: m.wrong.slice(0, 50),
        },
        the600: {
          auto: groups.ABC[f].auto,
          right: groups.ABC[f].right,
          percent: percent(groups.ABC[f].right, groups.ABC[f].auto),
          measured: MEASURED_V3.ABC[f],
        },
        checkD: {
          auto: groups.D[f].auto,
          right: groups.D[f].right,
          percent: percent(groups.D[f].right, groups.D[f].auto),
          measured: MEASURED_V3.D[f],
        },
        wrong: all.wrong.slice(0, 50),
      };
      if (below)
        pauseField(
          this.db,
          this.deps.libraryId,
          STAGE,
          name,
          'gate',
          `${pct!.toFixed(1)} % right on the labeled books (bar ${bar} %)`,
        );
      else resumeField(this.db, this.deps.libraryId, STAGE, name);
      setMangaPause(
        this.db,
        STAGE,
        name,
        mBelow
          ? `Manga and image-only books: ${mPct!.toFixed(1)} % right on the labeled manga (bar ${bar} %)`
          : null,
      );
    }
    const precision = {
      gate: {
        books,
        mangaBooks,
        at: Date.now(),
        fields,
        kind: { ...kind, percent: percent(kind.right, kind.all) },
      },
    };
    updateStage(this.db, this.deps.libraryId, STAGE, { precision });
    return precision;
  }
}

/** One labeled book's decided values for the gate shared by the libraries (gate-parts.ts). */
interface GateBook4 {
  gid: string;
  values: Record<ScoredField, unknown>;
  auto: unknown;
  kind: unknown;
}

/** One book's Bookmeter facts for the step-2 pass (Stage4Analysis.bookmeterFacts). */
export interface BookmeterFacts {
  book: Stage2Book;
  input: ReturnType<typeof bookmeterBook>;
  /** Stage 4's decided edition kind (full, sample, bonus, special edition, omnibus). */
  kind: string | null;
  /** The search's own query (plan(): the file's title, else Calibre's). */
  queryTitle: string;
  bookmeter: OnlineEvidence['bookmeter'];
  /** The stored search's request id (fetch_requests). */
  searchRequest: number | null;
  /** The book's own store titles (Amazon identified, BOOK☆WALKER with the book's title). */
  storeTitles: string[];
  /** The ASIN stage 4 identified (Natively's lookup, as proposalsFor). */
  asin: string | null;
}

/**
 * acceptBookmeter's inputs for one book: stage 4's decided title and authors, the book's own
 * texts, and the chosen rules' inputs (More Bookmeter coverage, step 2: the decided series, number
 * and format, Calibre's title for the volume guard), as step 1 measured them.
 */
export function bookmeterBook(
  book: { title: string },
  ref: { opf_title?: string | null; front_text?: string | null; colophon_text?: string | null },
  d: ReturnType<typeof decideStage4>,
  amazonTitle?: string | null,
): Parameters<typeof acceptBookmeter>[1] {
  return {
    title: d.values.t,
    authors: d.values.au,
    own: bookmeterOwnTexts(book, ref, d, amazonTitle),
    chosen: {
      series: d.values.se ?? null,
      ix: typeof d.values.ix === 'number' ? d.values.ix : null,
      fmt: d.values.fmt ?? null,
      calTitle: book.title,
      opfTitle: ref.opf_title ?? null,
    },
  };
}

/**
 * Bookmeter listings: a book's Bookmeter results from both searches (stage 4's, then the
 * author-field one), each listing once, in that order (a later answer's 登録 count kept when the
 * first had none).
 */
export function bookmeterAnswers(ev: { bookmeter: OnlineEvidence['bookmeter'] }): BookmeterHit[] {
  const out = new Map<string, BookmeterHit>();
  for (const h of [...(ev.bookmeter.hits ?? []), ...(ev.bookmeter.listing?.hits ?? [])]) {
    const had = out.get(h.id);
    if (!had) out.set(h.id, h);
    else if (typeof had.registrations !== 'number' && typeof h.registrations === 'number')
      out.set(h.id, { ...had, registrations: h.registrations });
  }
  return [...out.values()];
}

/** Two lists of Bookmeter hits, each listing once in first-seen order (a later count wins). */
export function mergeHits(a: BookmeterHit[], b: BookmeterHit[]): BookmeterHit[] {
  const out = new Map<string, BookmeterHit>();
  for (const h of [...a, ...b]) {
    const had = out.get(h.id);
    if (!had) out.set(h.id, h);
    else if (typeof h.registrations === 'number')
      out.set(h.id, { ...had, registrations: h.registrations });
  }
  return [...out.values()];
}

/** The texts that are the book's own for Bookmeter's edition check (acceptBookmeter). */
export function bookmeterOwnTexts(
  book: { title: string },
  ref: { opf_title?: string | null; front_text?: string | null; colophon_text?: string | null },
  d: { trace: { amazonIdentified: boolean } },
  amazonTitle?: string | null,
): (string | null | undefined)[] {
  return [
    ref.opf_title,
    book.title,
    d.trace.amazonIdentified ? amazonTitle : null,
    ref.front_text,
    ref.colophon_text,
  ];
}

/** An author's reading by name, looked up when asked (found or generated readings only). */
class ReadingLookup extends Map<string, AuthorReading> {
  private readonly asked = new Set<string>();
  constructor(private readonly db: Database.Database) {
    super();
  }
  override get(name: string): AuthorReading | undefined {
    if (!this.asked.has(name)) {
      this.asked.add(name);
      const r = this.db
        .prepare('SELECT reading, state, ambiguous, noted FROM author_readings WHERE name = ?')
        .get(name) as
        | { reading: string | null; state: string; ambiguous: number; noted: string | null }
        | undefined;
      if (r?.reading && (r.state === 'found' || r.state === 'generated'))
        super.set(name, {
          reading: r.reading,
          source: r.state === 'found' ? 'ndl' : 'generated',
          ambiguous: r.state === 'found' && r.ambiguous === 1,
          noted: r.noted,
        });
    }
    return super.get(name);
  }
}
