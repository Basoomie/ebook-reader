/**
 * Stage 3 analysis (plan section 5, WP20c): content duplicates, same text in different files.
 *
 *   text        every EPUB's text as the reader counts it (reader processes), its sketch
 *               (cache), length checked against the reader's own count, edition kind,
 *               writing direction, image entries
 *   pictures    manga part D1: every picture book's page facts (reader processes; kept by file
 *               version in text_facts.images_json and the cache's pictures table)
 *   candidates  pairs from the sketches (index in a reader process), plus the gate's pairs,
 *               and picture books' pairs from their pages (stage3-pictures, in a reader process)
 *   compare     every candidate measured exactly (both ways) with the extra text of each side,
 *               then classified (stage3-rules); omnibus files found by their text
 *   quality     for books in a duplicate pair: SHA-256, cover, every picture's facts
 *   group       the better copy of each pair, sets, proposals (removals), the gate
 *
 * Runs in small steps (the service calls step() until done), paced by the shared MB/s,
 * resumes after a restart from its saved phase and cursor (saved in the same transaction as
 * the rows). Only cleanup.db and the regenerable cache are written; Calibre is read through
 * source-fs.ts.
 */
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import { snapshotFile } from '../calibre/indexer';
import { getLibrary } from '../calibre/libraries';
import { resolveInside, statFile } from '../calibre/source-fs';
import { tagsToCopy } from './batches';
import { readFileMetadata } from './file-metadata';
import { booksWithReaderData } from './handoff';
import { getSettings, isCustomTag } from './settings';
import { calibreNameBytes, NAME_MAX_BYTES } from './stage2-rules';
import { allPages, forEachPage, SlicedWrites, Slicer, type SliceOptions } from './slices';
import {
  hashSourceFile,
  Pacer,
  readSnapshotBooks,
  readSnapshotBooksAsync,
  type SnapshotBook,
} from './stage1';
import type { CompareResult, ComparedPair } from '../counts/book-text-child';
import { loadGatePairs, type GatePairResult, type Stage3Gate } from './stage3-gate';
import { englishLabelsFile, loadEnLabels } from './en/stage2-gate';
import { labelLibrary } from './stage2-gate';
import {
  asLabeled,
  englishPairsFile,
  loadEnPairs,
  outcomeOf,
  type EnPairLabel,
  type EnPairOutcome,
} from './en/stage3-gate';
import { epubImageFacts, sampleChroma } from './stage3-images';
import {
  asMeasure,
  matchPictures,
  PICTURES_TABLE_SQL,
  readPictures,
  type MatchedPicturePair,
  type PictureMatchRequest,
  type PictureMatchResult,
  type PicturesResult,
} from './stage3-picture-work';
import {
  classifyPictures,
  colourShare,
  DEFAULT_PICTURE_RULES,
  isPage,
  type PictureVerdict,
} from './stage3-pictures';
import { calibreBookKind, type EditionKind } from './stage3-kinds';
import { JA_STAGE3, type Stage3Lang } from './stage3-lang';
import {
  bestCopy,
  classifyPair,
  decideSets,
  omnibusByText,
  type BestCopy,
  type ImageFact,
  type PairBook,
  type PairClass,
  type QualityFacts,
  type SetEdge,
} from './stage3-rules';
import { sketchToBlob } from './stage3-sketch';
import type { Outcome, Stage3Reader } from '../counts/book-text-worker';
import { getStage, updateStage } from './stages';
import { readChecked } from './measuring';

export type Stage3Phase =
  | 'text'
  | 'pictures'
  | 'candidates'
  | 'compare'
  | 'quality'
  | 'group'
  | 'done';

/**
 * Manga part D1: the picture rules' version. A finished analysis made with another one reads the
 * picture books' pages it lacks and makes the picture pairs again (startPictures; text pairs kept).
 *   1 (2026-11-28): picture books compared by their pages (stop 0's answers, measured on 172
 *     labeled pairs of manga-library).
 */
export const PICTURES_VERSION = 1;

export interface PhaseTime {
  /** Wall time spent in the phase (ms) and the items it handled. */
  ms: number;
  items: number;
}

export interface Stage3Progress {
  analysisId: string;
  phase: Stage3Phase;
  libraryId: string;
  startedAt: number;
  finishedAt: number | null;
  error: string | null;
  phaseStartedAt: number;
  phaseStartDone: number;
  times: Partial<Record<Exclude<Stage3Phase, 'done'>, PhaseTime>>;
  /**
   * The copy choice's marks (a removal a name too long holds back) with what each pair was before,
   * saved with the marks until the step is done: a restart puts them back first.
   */
  groupMarks?: { id: number; class: string | null; rule: string | null; reason: string | null }[];
  /** The step that failed (kept so the analysis can resume there: cli cleanup resume 3). */
  failedPhase?: Exclude<Stage3Phase, 'done'>;
  // text
  textCursor: number;
  textTotal: number;
  textDone: number;
  /** Books actually read (not kept from an earlier analysis) and their summed read time. */
  textRead: number;
  textReadMs: number;
  /** Server time before books went to a reader process (file facts, metadata), summed. */
  textPrepMs?: number;
  /**
   * The rules version and the classifying settings the saved classes were made with
   * (STAGE3_RULES_VERSION | the duplicates settings). When they differ from the current ones,
   * the measured pairs are classified again (reclassify) without reading any book.
   */
  rulesKey?: string | null;
  /** After a reclassify: the quality step reads only the books without picture facts. */
  qualityMissingOnly?: boolean;
  /**
   * The highest Calibre id the candidate step has taken in. Books above it came later (a daily
   * run's, a move's): takeInNewBooks makes their pairs with stage 3's own steps. Absent on an
   * analysis made before it was kept: its text phase's last book (textCursor) stands for it.
   */
  lookedThrough?: number;
  /** While new books are taken in: the candidate step keeps only pairs with a book above this. */
  newFrom?: number | null;
  /** Books taken in after the analysis, summed over every take-in. */
  newBooksTaken?: number;
  textErrors: number;
  imageOnly: number;
  // pictures (manga part D1)
  picturesTotal?: number;
  picturesDone?: number;
  picturesRead?: number;
  picturesBytes?: number;
  picturesErrors?: number;
  /** Why the picture reading waits (a Calibre batch being written), or null. */
  picturesWait?: string | null;
  /** The picture rules the picture pairs were made with (PICTURES_VERSION). */
  picturesVersion?: number;
  pictureStats?: {
    books: number;
    pages: number;
    commonPages: number;
    candidates: number;
    pairs: number;
    ms: number;
  } | null;
  /** Books whose file the reader counted too, and how many lengths differ. */
  readerCompared: number;
  readerDiffering: number;
  // candidates
  candidates: number;
  indexStats: Record<string, number> | null;
  // compare
  compareTotal: number;
  compareDone: number;
  compareErrors: number;
  omnibusByText: number;
  // quality
  qualityTotal: number;
  qualityDone: number;
  qualityCursor: number;
  qualityErrors: number;
  // group
  classes: Record<string, number>;
  sets: number;
  setsWithoutKeeper: number;
  toRemove: number;
  review: number;
  removedWithData: number;
  bothWithData: number;
  tagsCopied: number;
  gate: Stage3Gate | null;
}

/** Items a phase has handled so far (books read, pairs compared or measured). */
function phaseItems(p: Stage3Progress, phase: Stage3Phase = p.phase): number {
  if (phase === 'text') return p.textDone;
  if (phase === 'pictures') return p.picturesDone ?? 0;
  if (phase === 'candidates') return p.candidates;
  if (phase === 'compare') return p.compareDone;
  if (phase === 'quality') return p.qualityDone;
  return 0;
}

export interface Stage3Book extends SnapshotBook {
  firstAuthor: string;
}

export interface Stage3Deps {
  cleanup: Database.Database;
  /** Manga part B: the reader library this instance works on (one instance per library). */
  libraryId: string;
  main: Database.Database;
  calibreDir: string;
  cacheDir: string;
  dbDir: string | null;
  /** The reader processes (or a stand-in in tests). */
  reader: () => Stage3Reader;
  /** The counter bundle's build id: a file read with another build is read again. */
  counterBuild: string;
  /**
   * English books part C: what stage 3 takes from the library's language (stage3-lang.ts).
   * Without it: Japanese, as before. A word library is read by reader processes started with
   * the words bundle (`reader`), whose build id is then `counterBuild`.
   */
  lang?: Stage3Lang;
  /**
   * Manga part D1: whether a Calibre batch is being written now. The picture phase reads no
   * file meanwhile (lessons 1-3: reads of disk1 slow Calibre's writes).
   */
  calibreWriting?: () => boolean;
  log?: (m: string) => void;
  /** The main-thread slices of the library-wide steps (tests set small pages and slices). */
  slicing?: SliceOptions;
}

/** Books per compare request (each read once per request). */
const BOOKS_PER_COMPARE = 8;
const COMPARE_CHUNK = 200;
/** Reader books per booksWithReaderData call in the copy choice (its own chunk size). */
const READER_DATA_CHUNK = 400;
const NOT_IN_LIBRARY = 'Not checked: a copy is no longer in the library';

export function stage3CacheFile(cacheDir: string): string {
  return path.join(cacheDir, 'cleanup', 'stage3.db');
}

/** The regenerable sketch store (outside cleanup.db and its nightly snapshots). */
export function openStage3Cache(cacheDir: string): Database.Database {
  const file = stage3CacheFile(cacheDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.prepare(PICTURES_TABLE_SQL).run();
  db.prepare(
    `CREATE TABLE IF NOT EXISTS sketches (
    library_id  TEXT NOT NULL,
    calibre_id  INTEGER NOT NULL,
    size        INTEGER NOT NULL,
    mtime_ms    INTEGER NOT NULL,
    build       TEXT NOT NULL,
    samples     BLOB NOT NULL,
    PRIMARY KEY (library_id, calibre_id)
  )`,
  ).run();
  return db;
}

/** Books with an EPUB, with their first author (for image-only grouping and folder names). */
export function readStage3Books(file: string): Map<number, Stage3Book> {
  const books = readSnapshotBooks(file) as Map<number, Stage3Book>;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    for (const b of books.values()) b.firstAuthor = 'Unknown';
    const seen = new Set<number>();
    for (const r of db
      .prepare(
        `SELECT l.book, a.name FROM books_authors_link l JOIN authors a ON a.id = l.author ORDER BY l.id`,
      )
      .all() as { book: number; name: string }[]) {
      if (seen.has(r.book)) continue;
      seen.add(r.book);
      const b = books.get(r.book);
      if (b) b.firstAuthor = r.name;
    }
  } finally {
    db.close();
  }
  return books;
}

/** Calibre book ids per slice of the first authors' read (readStage3BooksAsync). */
const AUTHOR_IDS_PER_SLICE = 2000;

/**
 * readStage3Books in slices (readSnapshotBooksAsync, then the first authors a slice of Calibre ids
 * at a time): the same books with the same first author (each book's first link by its id, as
 * the whole query's order gives it).
 */
export async function readStage3BooksAsync(
  file: string,
  turn: () => Promise<void> = () => new Promise<void>((res) => setImmediate(res)),
): Promise<Map<number, Stage3Book>> {
  const books = (await readSnapshotBooksAsync(file, turn)) as Map<number, Stage3Book>;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    for (const b of books.values()) b.firstAuthor = 'Unknown';
    const maxId = (
      db.prepare('SELECT MAX(book) AS m FROM books_authors_link').get() as {
        m: number | null;
      }
    ).m;
    // CROSS JOIN: the slice's links first, by Calibre's index on the book.
    const authorsIn = db.prepare(
      `SELECT l.book, a.name FROM books_authors_link l CROSS JOIN authors a ON a.id = l.author
       WHERE l.book > ? AND l.book <= ? ORDER BY l.id`,
    );
    const seen = new Set<number>();
    for (let from = 0; maxId !== null && from < maxId; from += AUTHOR_IDS_PER_SLICE) {
      for (const r of authorsIn.all(from, from + AUTHOR_IDS_PER_SLICE) as {
        book: number;
        name: string;
      }[]) {
        if (seen.has(r.book)) continue;
        seen.add(r.book);
        const b = books.get(r.book);
        if (b) b.firstAuthor = r.name;
      }
      await turn();
    }
  } finally {
    db.close();
  }
  return books;
}

/** The analysis was replaced (a new one started) while a sliced step ran: nothing more is written. */
class Stage3Replaced extends Error {
  constructor() {
    super('Stage 3: the analysis was replaced while a step ran');
  }
}

export function emptyStage3Progress(libraryId: string, now = Date.now()): Stage3Progress {
  return {
    analysisId: randomUUID(),
    phase: 'text',
    libraryId,
    startedAt: now,
    finishedAt: null,
    error: null,
    phaseStartedAt: now,
    phaseStartDone: 0,
    times: {},
    textCursor: 0,
    textTotal: 0,
    textDone: 0,
    textRead: 0,
    textReadMs: 0,
    textPrepMs: 0,
    textErrors: 0,
    imageOnly: 0,
    picturesTotal: 0,
    picturesDone: 0,
    picturesRead: 0,
    picturesBytes: 0,
    picturesErrors: 0,
    picturesWait: null,
    pictureStats: null,
    readerCompared: 0,
    readerDiffering: 0,
    candidates: 0,
    indexStats: null,
    compareTotal: 0,
    compareDone: 0,
    compareErrors: 0,
    omnibusByText: 0,
    qualityTotal: 0,
    qualityDone: 0,
    qualityCursor: 0,
    qualityErrors: 0,
    classes: {},
    sets: 0,
    setsWithoutKeeper: 0,
    toRemove: 0,
    review: 0,
    removedWithData: 0,
    bothWithData: 0,
    tagsCopied: 0,
    gate: null,
  };
}

interface FactRow {
  calibre_id: number;
  calibre_uuid: string;
  file_path: string;
  size: number | null;
  mtime_ms: number | null;
  counter_build: string | null;
  chars: number | null;
  reader_chars: number | null;
  samples: number | null;
  chapters_json: string | null;
  ruby: number | null;
  toc_entries: number | null;
  file_title: string | null;
  kind: EditionKind | null;
  kind_marker: string | null;
  kind_by: string | null;
  image_entries: number | null;
  image_only: number;
  error: string | null;
  quality_size: number | null;
  quality_mtime_ms: number | null;
  sha256: string | null;
  vertical: number | null;
  cover_side: number | null;
  images_json: string | null;
  quality_error: string | null;
}

export interface PairRow {
  id: number;
  a_id: number;
  a_uuid: string;
  b_id: number;
  b_uuid: string;
  source: string;
  shared: number | null;
  est_a_in_b: number | null;
  est_b_in_a: number | null;
  a_in_b: number | null;
  b_in_a: number | null;
  class: PairClass | 'image_only' | null;
  rule: string | null;
  reason: string | null;
  container: 'a' | 'b' | null;
  spread_json: string | null;
  best_json: string | null;
  keep_id: number | null;
  error: string | null;
  /** Manga part D1 (cleanup.db 45): a picture pair's measures and verdict. */
  pictures_json?: string | null;
}

/** Titles compared without width, spaces, brackets and their markers (image-only grouping). */
export function looseTitle(t: string): string {
  return t
    .normalize('NFKC')
    .replace(/【[^】]*】|\[[^\]]*\]|\([^)]*\)|（[^）]*）/g, '')
    .replace(/[\s・:：~～\-‐ー]/g, '')
    .toLowerCase();
}

/** Manga part D1: one picture book's page facts read in the pictures phase. */
interface PictureRow {
  id: number;
  size?: number;
  mtime?: number;
  vertical?: number | null;
  cover?: number | null;
  images?: string;
  ms?: number;
  bytes?: number;
  error: string | null;
}
type PictureDone = { id: number; row: PictureRow | null };

/** A picture pair the candidates step keeps, with its measure and verdict. */
interface PicturePair {
  a: Stage3Book;
  b: Stage3Book;
  m: MatchedPicturePair;
  v: PictureVerdict;
}

/** A book's picture facts by the reader processes, or in this process for a stand-in reader. */
export async function readerPictures(
  reader: Stage3Reader,
  file: string,
): Promise<Outcome<PicturesResult>> {
  if (reader.pictures) return reader.pictures(file);
  try {
    return { ok: true, data: await readPictures(file) };
  } catch (err) {
    return { ok: false, code: 'read_failed', message: (err as Error).message ?? String(err) };
  }
}

/** The picture index and its measured pairs (likewise). */
export async function readerPictureMatch(
  reader: Stage3Reader,
  req: Omit<PictureMatchRequest, 'id' | 'type'>,
): Promise<Outcome<PictureMatchResult>> {
  if (reader.pictureMatch) return reader.pictureMatch(req);
  try {
    return { ok: true, data: matchPictures(req) };
  } catch (err) {
    return { ok: false, code: 'index_failed', message: (err as Error).message ?? String(err) };
  }
}

/** One book's result in the text phase. */
type TextOut = {
  row: Record<string, unknown>;
  sketch?: Buffer;
  /** The reader process's own time for the book (ms). */
  readMs?: number;
  /** Time in the server before the book went to a reader process (file facts, metadata). */
  prepMs?: number;
  reused: boolean;
};

/** One finished compare request: its pairs and the reader's answer. */
type CompareDone = {
  r: { books: Set<number>; pairs: PairRow[] };
  out: Outcome<CompareResult>;
};
/** One book's best-copy facts in the quality phase (row null: nothing to save). */
type QualityDone = { id: number; row: Record<string, unknown> | null };

/** A text step returns after this long; the books being read go on. */
const TEXT_STEP_MS = 20_000;
/** Read books are saved at least this often, or once this many are ready in cursor order. */
const TEXT_COMMIT_MS = 2_000;
const TEXT_COMMIT_BOOKS = 32;
/** Finished compare requests are saved at least every TEXT_COMMIT_MS, or once this many are done. */
const COMPARE_COMMIT_REQUESTS = 8;

/**
 * Keeps `limit` jobs in flight: the next job starts as soon as one finishes, so the reader
 * processes never wait for a group's slowest job. Ordered (the text and quality phases, which
 * resume from a cursor): results come out in the order of `ids`, always a prefix, and a job
 * that answers null (stopped) stops the pipeline there. Unordered (the compare phase, which
 * resumes from what is saved): every finished job comes out as it finishes; a stopped job is
 * left undone and stops the pipeline. A job that throws makes take() throw (the analysis
 * fails, as a failed group did before).
 */
export class WorkPipe<T> {
  stopped = false;
  inFlight = 0;
  limit = 1;
  run: (id: number) => Promise<T | null> = () => Promise.resolve(null);
  private launched = 0;
  /** Ordered: the next index to take. Both: how many jobs were taken. */
  private taken = 0;
  private readonly results = new Map<number, { value: T | null } | { error: unknown }>();
  private wake: (() => void) | null = null;
  private pacer: Pacer | null = null;
  private rate = -1;

  constructor(
    readonly analysisId: string,
    readonly total: number,
    private readonly ids: number[],
    private readonly ordered = true,
  ) {}

  setPace(bytesPerSecond: number): void {
    if (bytesPerSecond === this.rate) return;
    this.rate = bytesPerSecond;
    this.pacer = new Pacer(bytesPerSecond);
  }

  /** The pacer for a reader that takes one (the whole-file hash). */
  pacerFor(): Pacer {
    return this.pacer ?? new Pacer(0);
  }

  pace(bytes: number): Promise<void> {
    return this.pacer ? this.pacer.take(bytes) : Promise.resolve();
  }

  fill(): void {
    while (!this.stopped && this.inFlight < this.limit && this.launched < this.ids.length) {
      const id = this.ids[this.launched++];
      this.inFlight++;
      this.run(id).then(
        (value) => this.settle(id, { value }),
        (error: unknown) => this.settle(id, { error }),
      );
    }
  }

  private settle(id: number, r: { value: T | null } | { error: unknown }): void {
    this.results.set(id, r);
    this.inFlight--;
    const w = this.wake;
    this.wake = null;
    w?.();
  }

  /** Jobs that take() would give now. */
  ready(): number {
    if (!this.ordered) {
      let n = 0;
      for (const r of this.results.values()) if ('error' in r || r.value !== null) n++;
      return n;
    }
    let n = 0;
    for (let i = this.taken; i < this.launched; i++) {
      const r = this.results.get(this.ids[i]);
      if (!r || ('value' in r && r.value === null)) break;
      n++;
    }
    return n;
  }

  take(): T[] {
    const out: T[] = [];
    if (!this.ordered) {
      for (const [id, r] of [...this.results]) {
        if ('error' in r) throw r.error;
        this.results.delete(id);
        if (r.value === null) {
          this.stopped = true;
          continue;
        }
        out.push(r.value);
        this.taken++;
      }
      return out;
    }
    while (this.taken < this.launched) {
      const id = this.ids[this.taken];
      const r = this.results.get(id);
      if (!r) break;
      if ('error' in r) throw r.error;
      if (r.value === null) {
        this.stopped = true;
        break;
      }
      this.results.delete(id);
      out.push(r.value);
      this.taken++;
    }
    return out;
  }

  launchedAll(): boolean {
    return this.launched === this.ids.length;
  }

  finished(): boolean {
    return this.taken === this.ids.length;
  }

  /** Waits for a job to finish, or `ms` at most. */
  wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(
        () => {
          this.wake = null;
          resolve();
        },
        Math.max(0, ms),
      );
      this.wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
  }
}

/**
 * Resumes stage 3's failed analysis at the step that failed, keeping everything done before it
 * (the books read, the pairs measured): `cli cleanup resume 3`. The step is the one recorded at
 * the failure, or (for a failure recorded before that was kept) the first step not complete.
 * The running server picks the analysis up on its next round.
 */
export function resumeFailedStage3(
  db: Database.Database,
  libraryId: string,
): {
  ok: boolean;
  message: string;
  phase?: Stage3Phase;
} {
  const stage = getStage(db, libraryId, 3);
  const p = stage.progress as unknown as Stage3Progress | null;
  if (!p || typeof p.analysisId !== 'string') {
    return { ok: false, message: 'Stage 3 has no analysis to resume.' };
  }
  if (stage.state !== 'failed' || !p.error) {
    return { ok: false, message: `Stage 3's analysis has not failed (state: ${stage.state}).` };
  }
  const pending = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM content_pairs WHERE analysis_id = ? AND class IS NULL
           AND error IS NULL`,
      )
      .get(p.analysisId) as { n: number }
  ).n;
  const phase: Exclude<Stage3Phase, 'done'> =
    p.failedPhase ??
    (p.textDone < p.textTotal
      ? 'text'
      : !p.indexStats
        ? 'candidates'
        : pending > 0
          ? 'compare'
          : p.qualityTotal === 0 || p.qualityDone < p.qualityTotal
            ? 'quality'
            : 'group');
  const was = p.error;
  p.phase = phase;
  p.error = null;
  p.finishedAt = null;
  delete p.failedPhase;
  p.phaseStartedAt = Date.now();
  p.phaseStartDone = 0;
  updateStage(db, libraryId, 3, {
    progress: p as unknown as Record<string, unknown>,
    state: 'analysing',
  });
  return {
    ok: true,
    phase,
    message: `Stage 3's analysis resumes at the ${phase} step (it had failed: ${was}). Everything done before that step is kept.`,
  };
}

/**
 * A content_pairs row `p` waiting for a decision: in review (or a duplicate without a clear
 * better copy), not decided by you or the review (in either order of the pair), and with both
 * copies still in Calibre: a copy the cleanup removed (in favour of a third copy of the same
 * book) leaves nothing to decide (2026-11-17: 365 of the 366 pairs the page still counted).
 */
// Each lookup is one index search per pair (by primary key, and by (library_id, calibre_uuid) in
// the index of the removed copies alone, cleanup.db 87): an OR or IN here scanned every decision
// and every applied removal per pair, 3.6 s on a copy of the live database; through every change
// of both books it read 83,000 pages, on the NAS up to seconds of the main thread (2026-12-29).
export const STAGE3_WAITING_SQL = `(p.class = 'review' OR (p.class IN ('duplicate', 'superset') AND p.keep_id IS NULL))
  AND NOT EXISTS (SELECT 1 FROM pair_decisions d WHERE d.library_id = p.library_id
    AND d.a_uuid = p.a_uuid AND d.b_uuid = p.b_uuid)
  AND NOT EXISTS (SELECT 1 FROM pair_decisions d WHERE d.library_id = p.library_id
    AND d.a_uuid = p.b_uuid AND d.b_uuid = p.a_uuid)
  AND NOT EXISTS (SELECT 1 FROM proposed_changes c INDEXED BY proposed_changes_book_removed
    WHERE c.library_id = p.library_id AND c.calibre_uuid = p.a_uuid
      AND c.field = 'book' AND c.state = 'applied' AND c.stage IN (1, 3))
  AND NOT EXISTS (SELECT 1 FROM proposed_changes c INDEXED BY proposed_changes_book_removed
    WHERE c.library_id = p.library_id AND c.calibre_uuid = p.b_uuid
      AND c.field = 'book' AND c.state = 'applied' AND c.stage IN (1, 3))`;

/**
 * Records the review's decisions on stage 3 pairs (`cli cleanup decide 3 <file>`): each one
 * marked as Claude's, with its reason, never replacing a decision you made on the page. The
 * file: { "decisions": [{ "aUuid", "bUuid", "decision": "keep_both" | "remove_a" |
 * "remove_b", "note" }] }, a and b as in the pair. The running server then works out the
 * copies again (the pairs decided as removals get their file facts first).
 */
export function recordReviewDecisions(
  db: Database.Database,
  libraryId: string,
  input: unknown,
): { ok: boolean; message: string; recorded?: number; keptYours?: number } {
  const p = getStage(db, libraryId, 3).progress as unknown as Stage3Progress | null;
  if (!p || typeof p.analysisId !== 'string') {
    return { ok: false, message: 'Stage 3 has no analysis.' };
  }
  const list = (input as { decisions?: unknown })?.decisions;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, message: 'The file has no "decisions" list.' };
  }
  const valid = new Set(['keep_both', 'remove_a', 'remove_b']);
  const bad: number[] = [];
  const rows: { a: string; b: string; decision: string; note: string }[] = [];
  list.forEach((d, i) => {
    const x = d as { aUuid?: unknown; bUuid?: unknown; decision?: unknown; note?: unknown };
    if (
      typeof x.aUuid !== 'string' ||
      typeof x.bUuid !== 'string' ||
      typeof x.decision !== 'string' ||
      !valid.has(x.decision) ||
      typeof x.note !== 'string' ||
      x.note.trim() === ''
    ) {
      bad.push(i);
      return;
    }
    rows.push({ a: x.aUuid, b: x.bUuid, decision: x.decision, note: x.note.trim().slice(0, 500) });
  });
  if (bad.length > 0) {
    return {
      ok: false,
      message: `${bad.length} decisions are not valid (each needs aUuid, bUuid, a decision and a note), first at ${bad[0]}. Nothing was recorded.`,
    };
  }
  // One decision per pair: a file deciding a pair twice (in either order) would keep only the
  // last one, so it is refused as a whole (the review's own uniqueness check, 2026-11-17).
  const firstAt = new Map<string, number>();
  const twice: [number, number][] = [];
  rows.forEach((r, i) => {
    const key = [r.a, r.b].sort().join('|');
    const first = firstAt.get(key);
    if (first === undefined) firstAt.set(key, i);
    else twice.push([first, i]);
  });
  if (twice.length > 0) {
    return {
      ok: false,
      message: `${twice.length} decisions repeat a pair decided earlier in the file (first: decisions ${twice[0][0]} and ${twice[0][1]}). Nothing was recorded.`,
    };
  }
  const pairExists = db.prepare(
    `SELECT 1 FROM content_pairs WHERE analysis_id = ? AND a_uuid = ? AND b_uuid = ?`,
  );
  const missing = rows.filter((r) => !pairExists.get(p.analysisId, r.a, r.b));
  if (missing.length > 0) {
    return {
      ok: false,
      message: `${missing.length} decisions name a pair the current analysis doesn't have (e.g. ${missing[0].a} / ${missing[0].b}). Nothing was recorded.`,
    };
  }
  const yours = db.prepare(
    `SELECT 1 FROM pair_decisions WHERE library_id = ? AND decided_by = 'you'
       AND ((a_uuid = ? AND b_uuid = ?) OR (a_uuid = ? AND b_uuid = ?))`,
  );
  const drop = db.prepare(
    `DELETE FROM pair_decisions WHERE library_id = ? AND a_uuid = ? AND b_uuid = ?`,
  );
  const put = db.prepare(
    `INSERT INTO pair_decisions (library_id, a_uuid, b_uuid, decision, decided_at, decided_by, note)
     VALUES (?, ?, ?, ?, ?, 'claude', ?)
     ON CONFLICT(library_id, a_uuid, b_uuid) DO UPDATE SET decision = excluded.decision,
       decided_at = excluded.decided_at, decided_by = 'claude', note = excluded.note`,
  );
  let recorded = 0;
  let keptYours = 0;
  const now = Date.now();
  db.transaction(() => {
    for (const r of rows) {
      if (yours.get(p.libraryId, r.a, r.b, r.b, r.a)) {
        keptYours++;
        continue;
      }
      drop.run(p.libraryId, r.b, r.a); // one decision per pair, in the pair's own order
      put.run(p.libraryId, r.a, r.b, r.decision, now, r.note);
      recorded++;
    }
    // The server classifies and chooses the copies again on its next round.
    p.rulesKey = null;
    updateStage(db, libraryId, 3, { progress: p as unknown as Record<string, unknown> });
  })();
  return {
    ok: true,
    recorded,
    keptYours,
    message: `Recorded ${recorded} review decisions${keptYours ? `; ${keptYours} pairs you had decided were left as you decided them` : ''}. The server works out the copies again on its next round.`,
  };
}

/**
 * The pair rules' version: raised when a rule changes, so a finished analysis classifies its
 * measured pairs again (reclassify) instead of reading the library again.
 *   2 (2026-11-17): one copy holding the other's text and much more goes to review; "N巻セット"
 *     and "N~M巻セット" are omnibus markers.
 *   3 (2026-11-17): same text with different artwork (another edition) is never removed
 *     automatically.
 *   4 (2026-11-17): a set with no single winner still loses the copies every other copy
 *     beats; pairs with a copy no longer in Calibre stay out of the sets.
 *   5 (2026-11-29): a preview or store-bonus copy is measured like any other; the same text both
 *     ways (≥ superset) is decided as any two books. Katakana ツキ marks an attached bonus. The
 *     finished analysis measures the pairs it had decided from their titles (reclassify).
 */
export const STAGE3_RULES_VERSION = 5;

/** What the saved classes depend on: the rules and the classifying settings. */
export function stage3RulesKey(
  s: ReturnType<typeof getSettings>['duplicates'],
  lang: Stage3Lang = JA_STAGE3,
): string {
  s = lang.pairSettings(s);
  const key = [
    STAGE3_RULES_VERSION,
    s.bothWays,
    s.superset,
    s.reviewFloor,
    s.spreadKeepBoth,
    s.spreadIgnore,
  ].join('|');
  // Japanese: the key as it always was. Another language adds its own rules' version.
  return lang.rulesKey ? `${key}|${lang.rulesKey}` : key;
}

/** A file's edition kind from every title it has (stage 3, P2). */
function kindForBook(
  book: Stage3Book,
  fileTitle: string | null,
  titleBefore: (uuid: string) => string | null,
  lang: Stage3Lang = JA_STAGE3,
  sourceName: ((uuid: string) => string | null) | null = null,
) {
  const more = lang.sourceNameKind && sourceName ? [sourceName(book.uuid)] : [];
  return calibreBookKind(fileTitle, book, titleBefore(book.uuid), lang.kind, more);
}

export class Stage3Analysis {
  private books: Map<number, Stage3Book> | null = null;
  private booksFor: string | null = null;
  private cacheDb: Database.Database | null = null;

  constructor(private readonly deps: Stage3Deps) {}

  /** The library's language rules (Japanese unless the service says otherwise). */
  private get lang(): Stage3Lang {
    return this.deps.lang ?? JA_STAGE3;
  }

  /**
   * English books part C: the name (without .epub) of the source file the import added a book
   * from, by its Calibre UUID (null: not added by the import). Only for a language whose kind
   * reads it (`sourceNameKind`); Japanese never asks. One indexed lookup per book.
   */
  private sourceNames(libraryId: string): ((uuid: string) => string | null) | null {
    if (!this.lang.sourceNameKind) return null;
    const q = this.deps.cleanup.prepare(
      `SELECT rel_path FROM calibre_arrival_files
       WHERE calibre_uuid = ? AND outcome IN ('added', 'better')
         AND (calibre_library_id IS NULL OR calibre_library_id = ?)
       ORDER BY id DESC LIMIT 1`,
    );
    return (uuid) => {
      const r = q.get(uuid, libraryId) as { rel_path: string } | undefined;
      return r ? path.posix.basename(r.rel_path, '.epub') : null;
    };
  }

  progress(): Stage3Progress | null {
    const p = getStage(this.deps.cleanup, this.deps.libraryId, 3)
      .progress as unknown as Stage3Progress;
    return p && typeof p.analysisId === 'string' ? p : null;
  }

  private save(p: Stage3Progress, state?: string): void {
    updateStage(this.deps.cleanup, this.deps.libraryId, 3, {
      progress: p as unknown as Record<string, unknown>,
      ...(state ? { state } : {}),
    });
  }

  private cache(): Database.Database {
    if (!this.cacheDb) this.cacheDb = openStage3Cache(this.deps.cacheDir);
    return this.cacheDb;
  }

  close(): void {
    this.cacheDb?.close();
    this.cacheDb = null;
  }

  /** Starts a fresh analysis (keeps the text facts and sketches of unchanged files). */
  restart(libraryId: string): Stage3Progress {
    const p = emptyStage3Progress(libraryId);
    this.books = null;
    // Pairs of earlier analyses are replaced (the proposals keep what a batch needs).
    this.deps.cleanup
      .prepare('DELETE FROM content_pairs WHERE library_id = ? AND analysis_id <> ?')
      .run(libraryId, p.analysisId);
    this.save(p, 'analysing');
    return p;
  }

  invalidate(): void {
    this.books = null;
  }

  private libraryDir(libraryId: string): string {
    const lib = getLibrary(this.deps.main, libraryId);
    if (!lib) throw new Error('The chosen library is not in the reader any more');
    return path.join(this.deps.calibreDir, lib.folder);
  }

  /**
   * Calibre's books as the reader's last snapshot has them, read again whenever the indexer
   * made a new snapshot (2026-11-17: the list was read once per server run, so a copy choice
   * after removals still saw the removed copies).
   */
  loadBooks(libraryId: string): Map<number, Stage3Book> {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    let key = file;
    try {
      const st = fs.statSync(file);
      key = `${file}|${st.mtimeMs}|${st.size}`;
    } catch {
      // No snapshot: reading it below says so.
    }
    if (this.books && this.booksFor === key) return this.books;
    this.books = readStage3Books(file);
    this.booksFor = key;
    return this.books;
  }

  /** loadBooks read in slices (the same books; kept for loadBooks too). */
  async loadBooksAsync(libraryId: string, sl?: Slicer): Promise<Map<number, Stage3Book>> {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    let key = file;
    try {
      const st = fs.statSync(file);
      key = `${file}|${st.mtimeMs}|${st.size}`;
    } catch {
      // No snapshot: reading it below says so.
    }
    if (this.books && this.booksFor === key) return this.books;
    const books = await readStage3BooksAsync(file, sl ? () => sl.turn() : undefined);
    this.books = books;
    this.booksFor = key;
    return books;
  }

  private booksReading: Promise<unknown> | null = null;
  /**
   * The books read in slices when the indexer made a new snapshot, for a list that then answers
   * at once from loadBooks (read whole there it held the main thread: 0.9 s on the PC, seconds on
   * the NAS). Lists asked together wait for one read; a snapshot replaced meanwhile is read again.
   */
  async booksReady(libraryId: string): Promise<void> {
    for (let i = 0; i < 3 && !this.booksCurrent(libraryId); i++) {
      this.booksReading ??= this.loadBooksAsync(libraryId).finally(() => {
        this.booksReading = null;
      });
      await this.booksReading;
    }
  }

  private booksCurrent(libraryId: string): boolean {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    const st = fs.statSync(file);
    return !!this.books && this.booksFor === `${file}|${st.mtimeMs}|${st.size}`;
  }

  private slicer(): Slicer {
    return new Slicer(this.deps.slicing);
  }

  /** Throws Stage3Replaced when the saved analysis is no longer `analysisId` (a restart). */
  private assertCurrent(analysisId: string): void {
    const r = this.deps.cleanup
      .prepare(
        `SELECT json_extract(progress_json, '$.analysisId') AS id FROM stages
         WHERE library_id = ? AND stage = 3`,
      )
      .get(this.deps.libraryId) as { id: string | null } | undefined;
    if (r?.id !== analysisId) throw new Stage3Replaced();
  }

  /**
   * The text facts of a library, read by Calibre id a page at a time (the same rows as facts()).
   * `columns` narrows the read for steps that need only a few (the rest stay undefined).
   */
  private async factsAsync(
    libraryId: string,
    sl: Slicer,
    columns = '*',
  ): Promise<Map<number, FactRow>> {
    const page = this.deps.cleanup.prepare(
      `SELECT ${columns} FROM text_facts WHERE library_id = ? AND calibre_id > ?
       ORDER BY calibre_id LIMIT ?`,
    );
    const out = new Map<number, FactRow>();
    await forEachPage<FactRow>(
      sl,
      (limit, last) =>
        page.all(libraryId, last?.calibre_id ?? Number.MIN_SAFE_INTEGER, limit) as FactRow[],
      (r) => {
        out.set(r.calibre_id, r);
      },
    );
    return out;
  }

  /** One unit of work. Returns true when finished (or failed). Never throws. */
  async step(shouldStop: () => boolean): Promise<boolean> {
    let p = this.progress();
    if (!p || p.phase === 'done') return true;
    const before = p.phase;
    try {
      const started = Date.now();
      const doneBefore = phaseItems(p);
      if (p.phase === 'text') p = await this.textStep(p, shouldStop);
      else if (p.phase === 'pictures') p = await this.picturesStep(p, shouldStop);
      else if (p.phase === 'candidates') p = await this.candidatesStep(p);
      else if (p.phase === 'compare') p = await this.compareStep(p, shouldStop);
      else if (p.phase === 'quality') p = await this.qualityStep(p, shouldStop);
      else if (p.phase === 'group') p = await this.groupStep(p);
      // A sliced step saves nothing over an analysis started while it ran.
      this.assertCurrent(p.analysisId);
      const t = p.times[before as Exclude<Stage3Phase, 'done'>] ?? { ms: 0, items: 0 };
      t.ms += Date.now() - started;
      t.items += Math.max(0, phaseItems(p, before) - doneBefore);
      p.times[before as Exclude<Stage3Phase, 'done'>] = t;
      if (p.phase !== before) {
        p.phaseStartedAt = Date.now();
        p.phaseStartDone = 0;
      }
      this.save(p, p.phase === 'done' ? (p.error ? 'failed' : 'ready') : 'analysing');
      return p.phase === 'done';
    } catch (err) {
      // The new analysis goes on from its own saved progress at the next step.
      if (err instanceof Stage3Replaced) return false;
      p.error = (err as Error).message ?? String(err);
      p.failedPhase = before;
      p.phase = 'done';
      p.finishedAt = Date.now();
      this.save(p, 'failed');
      return true;
    }
  }

  // ---- text ----

  private readerChars(libraryId: string, uuid: string, size: number): number | null {
    try {
      const r = this.deps.main
        .prepare(
          // A word library's length is in words: the reader's own word count (part G).
          `SELECT ${this.lang.unit === 'words' ? 'cc.words' : 'cc.characters'} AS characters,
             cc.file_bytes FROM book_sources bs
           JOIN char_counts cc ON cc.book_id = bs.book_id
           WHERE bs.kind = 'calibre' AND bs.library_id = ? AND bs.calibre_uuid = ?
             AND cc.status = 'ok' LIMIT 1`,
        )
        .get(libraryId, uuid) as
        | { characters: number | null; file_bytes: number | null }
        | undefined;
      if (!r || r.characters === null || r.file_bytes !== size) return null;
      return r.characters;
    } catch {
      return null;
    }
  }

  /** Whether a finished analysis's classes were made with other rules or settings. */
  needsReclassify(p: Stage3Progress): boolean {
    if (p.error) return false;
    if (p.phase !== 'done' && p.phase !== 'quality' && p.phase !== 'group') return false;
    return p.rulesKey !== stage3RulesKey(getSettings(this.deps.cleanup).duplicates, this.lang);
  }

  /**
   * Classifies the measured pairs again with the current rules and settings, nothing read
   * again: the kinds from the titles (omnibus by text found again), every measured pair's class
   * from its stored measures (pairs never measured go to the compare phase first: rules 5),
   * then the quality step (only books without facts are read; the pairs decided as removals are
   * among them) and the sets. Returns the new progress, or null when there was nothing to do or
   * it was stopped.
   *
   * In slices (2026-11-29: one synchronous call held the server 21-25 s on the NAS): reads by
   * key a page at a time, writes one transaction per slice. The progress, and with it the rules
   * key, is saved only at the end: until then needsReclassify holds (no stage-3 batch is
   * planned), and a stop or restart mid-way starts it again from the stored measures with the
   * same result (the kinds and classes it wrote are what it writes again; the pairs it reopened
   * are counted by what the compare phase will measure).
   */
  async reclassify(shouldStop: () => boolean = () => false): Promise<Stage3Progress | null> {
    const p = this.progress();
    if (!p || p.error || (p.phase !== 'done' && p.phase !== 'quality' && p.phase !== 'group'))
      return null;
    const db = this.deps.cleanup;
    const sl = this.slicer();
    const startedAt = Date.now();
    const check = () => {
      if (shouldStop()) throw new Stage3Replaced();
      this.assertCurrent(p.analysisId);
    };
    try {
      sl.part('books');
      const books = await this.loadBooksAsync(p.libraryId, sl);
      const dup = getSettings(db).duplicates;
      sl.part('titles before');
      // Every book's title before stage 2 first changed it: its earliest title undo record (the
      // first of equal times), read by rowid ranges (2026-11-29: one lookup per book took 14 s
      // on the NAS for 55,000 books, all on the main thread). The + keeps SQLite on the rowid
      // range: by field_undo_book a range read every title of the library, 476 ms a page.
      const before = new Map<string, { at: number; rid: number; v: string | null }>();
      const undoMax =
        (db.prepare('SELECT MAX(rowid) AS m FROM field_undo').get() as { m: number | null }).m ?? 0;
      const undoIn = db.prepare(
        `SELECT rowid AS rid, calibre_uuid, old_json, created_at FROM field_undo
         WHERE rowid > ? AND rowid <= ? AND +library_id = ? AND +field = 'title'`,
      );
      for (let lo = 0, span = sl.pageRows; lo < undoMax; ) {
        const t = performance.now();
        const rows = undoIn.all(lo, lo + span, p.libraryId) as {
          rid: number;
          calibre_uuid: string;
          old_json: string;
          created_at: number;
        }[];
        lo += span;
        span = sl.nextPage(span, performance.now() - t);
        for (const r of rows) {
          const cur = before.get(r.calibre_uuid);
          if (cur && (cur.at < r.created_at || (cur.at === r.created_at && cur.rid < r.rid)))
            continue;
          let v: unknown = null;
          try {
            v = JSON.parse(r.old_json);
          } catch {
            v = null;
          }
          before.set(r.calibre_uuid, {
            at: r.created_at,
            rid: r.rid,
            v: typeof v === 'string' ? v : null,
          });
        }
        await sl.maybeTurn();
      }
      const titleBefore = (uuid: string): string | null => before.get(uuid)?.v ?? null;
      const sourceName = this.sourceNames(p.libraryId);

      // The kinds from the titles; only what changes is written.
      sl.part('kinds');
      const setKind = db.prepare(
        `UPDATE text_facts SET kind = ?, kind_marker = ?, kind_by = 'title'
         WHERE library_id = ? AND calibre_id = ?`,
      );
      const kindsPage = db.prepare(
        `SELECT calibre_id, file_title, kind, kind_marker, kind_by FROM text_facts
         WHERE library_id = ? AND error IS NULL AND calibre_id > ? ORDER BY calibre_id LIMIT ?`,
      );
      type KindRow = {
        calibre_id: number;
        file_title: string | null;
        kind: string | null;
        kind_marker: string | null;
        kind_by: string | null;
      };
      const kinds = new SlicedWrites(db, sl, check);
      await forEachPage<KindRow>(
        sl,
        (limit, last) =>
          kindsPage.all(
            p.libraryId,
            last?.calibre_id ?? Number.MIN_SAFE_INTEGER,
            limit,
          ) as KindRow[],
        async (r) => {
          const book = books.get(r.calibre_id);
          if (book) {
            const k = kindForBook(book, r.file_title, titleBefore, this.lang, sourceName);
            if (r.kind !== k.kind || r.kind_marker !== k.marker || r.kind_by !== 'title')
              kinds.add(() => setKind.run(k.kind, k.marker, p.libraryId, r.calibre_id));
          }
          await kinds.maybeFlush();
        },
        kinds,
      );
      kinds.flush();

      // Every measured pair's class from its stored measures, with the kinds just written.
      sl.part('classes');
      const facts = await this.factsAsync(p.libraryId, sl, 'calibre_id, kind, chars');
      const update = db.prepare(
        `UPDATE content_pairs SET class = ?, rule = ?, reason = ?, container = ?, keep_id = NULL
         WHERE id = ?`,
      );
      const pairsPage = db.prepare(
        `SELECT id, a_id, b_id, a_in_b, b_in_a, spread_json FROM content_pairs
         WHERE analysis_id = ? AND (a_id, b_id) > (?, ?)
           AND source NOT IN ('image_only', 'pictures')
           AND a_in_b IS NOT NULL AND b_in_a IS NOT NULL AND error IS NULL
         ORDER BY a_id, b_id LIMIT ?`,
      );
      type MeasuredRow = Pick<
        PairRow,
        'id' | 'a_id' | 'b_id' | 'a_in_b' | 'b_in_a' | 'spread_json'
      >;
      const classes = new SlicedWrites(db, sl, check);
      await forEachPage<MeasuredRow>(
        sl,
        (limit, last) =>
          pairsPage.all(
            p.analysisId,
            last?.a_id ?? Number.MIN_SAFE_INTEGER,
            last?.b_id ?? Number.MIN_SAFE_INTEGER,
            limit,
          ) as MeasuredRow[],
        async (x) => {
          const spread = x.spread_json
            ? (JSON.parse(x.spread_json) as { a: unknown; b: unknown })
            : null;
          const v = this.classify(
            x,
            {
              aInB: x.a_in_b!,
              bInA: x.b_in_a!,
              extraA: spread?.a ?? null,
              extraB: spread?.b ?? null,
            },
            facts,
            dup,
          );
          classes.add(() => update.run(v.cls, v.rule, v.reason, v.container ?? null, x.id));
          await classes.maybeFlush();
        },
        classes,
      );
      classes.flush();

      // Rules 5 (2026-11-29): pairs decided "never" from a preview's or bonus story's titles
      // without being measured are measured now (the compare phase; classifyPair decides them).
      // A pair with a copy no longer in Calibre stays as it is (out of the sets either way).
      sl.part('reopen');
      const reopen = db.prepare(
        `UPDATE content_pairs SET class = NULL, rule = NULL, reason = NULL, container = NULL,
           keep_id = NULL, measured_at = NULL WHERE id = ?`,
      );
      const titled = db
        .prepare(
          `SELECT id, a_id, a_uuid, b_id, b_uuid FROM content_pairs
           WHERE analysis_id = ? AND class = 'never' AND rule IN ('sample', 'bonus')
             AND a_in_b IS NULL AND error IS NULL AND source NOT IN ('image_only', 'pictures')`,
        )
        .all(p.analysisId) as {
        id: number;
        a_id: number;
        a_uuid: string;
        b_id: number;
        b_uuid: string;
      }[];
      const reopens = new SlicedWrites(db, sl, check);
      for (const x of titled) {
        if (books.get(x.a_id)?.uuid !== x.a_uuid || books.get(x.b_id)?.uuid !== x.b_uuid) continue;
        reopens.add(() => reopen.run(x.id));
        await reopens.maybeFlush();
      }
      reopens.flush();

      p.omnibusByText = 0;
      sl.part('omnibus');
      await this.findOmnibusByTextAsync(p, sl, check);
      sl.part('progress');
      // What the compare phase will measure: the pairs reopened now (and by a reclassify stopped
      // before it finished: they are no longer "never" by their titles).
      const pending = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM content_pairs WHERE analysis_id = ? AND class IS NULL
               AND error IS NULL`,
          )
          .get(p.analysisId) as { n: number }
      ).n;
      if (pending > 0) {
        // The compare phase then moves on to the quality step below (missing facts only).
        p.phase = 'compare';
        p.compareTotal = pending;
        p.compareDone = 0;
        p.compareErrors = 0;
        this.comparePipe = null;
      } else p.phase = 'quality';
      p.qualityCursor = 0;
      p.qualityDone = 0;
      p.qualityErrors = 0;
      // Only books without picture facts are read (files changed since are caught by the check
      // before every batch, which compares each file again).
      p.qualityMissingOnly = true;
      sl.part('quality books');
      p.qualityTotal = (await this.qualityBooksAsync(p, sl)).length;
      sl.part('save');
      p.finishedAt = null;
      p.phaseStartedAt = Date.now();
      p.phaseStartDone = 0;
      p.rulesKey = stage3RulesKey(dup, this.lang);
      this.qualityPipe = null;
      check();
      this.save(p, 'analysing');
      this.deps.log?.(
        `Cleanup stage 3: the measured pairs were classified again (rules ${p.rulesKey}) in ${Math.round((Date.now() - startedAt) / 1000)} s, ${sl.summary()}`,
      );
      return p;
    } catch (err) {
      if (!(err instanceof Stage3Replaced)) throw err;
      this.deps.log?.(
        'Cleanup stage 3: the reclassify stopped before it finished (it starts again from the stored measures)',
      );
      return null;
    }
  }

  /**
   * The text phase. Books go to the reader processes one at a time as each process becomes free
   * (a pipeline kept across steps), not in groups that wait for their slowest book; results are
   * saved in cursor order, the cursor in the same transaction as the rows, so a restart resumes
   * exactly where the saved rows end. A step returns after TEXT_STEP_MS without waiting for the
   * books still being read.
   */
  private async textStep(p: Stage3Progress, shouldStop: () => boolean): Promise<Stage3Progress> {
    const settings = getSettings(this.deps.cleanup);
    let pipe = this.textPipe;
    if (!pipe || pipe.analysisId !== p.analysisId || pipe.stopped) {
      // The snapshot's books read in slices first (openTextPipe then finds them read).
      await this.loadBooksAsync(p.libraryId, this.slicer());
      pipe = this.textPipe = this.openTextPipe(p);
    }
    p.textTotal = pipe.total;
    pipe.limit = Math.max(1, settings.duplicates.textWorkers) * 2;
    pipe.setPace(settings.pacing.readMbPerSecond * 1024 * 1024);
    const deadline = Date.now() + TEXT_STEP_MS;
    let lastCommit = Date.now();
    for (;;) {
      if (shouldStop()) pipe.stopped = true;
      pipe.fill();
      const ready = pipe.ready();
      if (
        ready > 0 &&
        (ready >= TEXT_COMMIT_BOOKS ||
          Date.now() - lastCommit >= TEXT_COMMIT_MS ||
          Date.now() >= deadline ||
          pipe.stopped ||
          pipe.launchedAll())
      ) {
        this.commitText(p, pipe.take());
        lastCommit = Date.now();
      }
      if (pipe.finished()) {
        this.textPipe = null;
        p.phase = 'pictures';
        return p;
      }
      if (pipe.stopped && pipe.inFlight === 0) {
        this.textPipe = null;
        return p;
      }
      if (Date.now() >= deadline) return p;
      await pipe.wait(Math.min(deadline, lastCommit + TEXT_COMMIT_MS) - Date.now());
    }
  }

  private textPipe: WorkPipe<TextOut> | null = null;

  /** A pipeline over the books after the saved cursor (stage 3's text phase). */
  private openTextPipe(p: Stage3Progress): WorkPipe<TextOut> {
    const books = this.loadBooks(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    const dup = getSettings(this.deps.cleanup).duplicates;
    const ids = [...books.keys()].filter((id) => id > p.textCursor).sort((a, b) => a - b);
    // Taking in new books: the bar counts the new books only.
    const pipe = new WorkPipe<TextOut>(
      p.analysisId,
      p.newFrom != null ? p.textDone + ids.length : books.size,
      ids,
    );
    const facts = this.deps.cleanup.prepare(
      'SELECT * FROM text_facts WHERE library_id = ? AND calibre_id = ?',
    );
    const sketchRow = this.cache().prepare(
      'SELECT size, mtime_ms, build FROM sketches WHERE library_id = ? AND calibre_id = ?',
    );
    // Calibre's title before stage 2 wrote it: stage 2 removed store markers (試し読み, 合本版,
    // 購入特典 …) from titles, and the kinds still need them (decided with stage 2: the removed
    // markers are still used). Kept in stage 2's undo records.
    const oldTitle = this.deps.cleanup.prepare(
      `SELECT old_json FROM field_undo WHERE library_id = ? AND calibre_uuid = ? AND field = 'title'
       ORDER BY created_at LIMIT 1`,
    );
    const titleBefore = (uuid: string): string | null => {
      const r = oldTitle.get(p.libraryId, uuid) as { old_json: string } | undefined;
      if (!r) return null;
      try {
        const v = JSON.parse(r.old_json) as unknown;
        return typeof v === 'string' ? v : null;
      } catch {
        return null;
      }
    };
    const sourceName = this.sourceNames(p.libraryId);
    type Out = TextOut;
    const readOne = async (book: Stage3Book): Promise<Out | null> => {
      if (pipe.stopped) return null;
      const file = resolveInside(libDir, book.filePath);
      const now = Date.now();
      const base = {
        lib: p.libraryId,
        id: book.calibreId,
        uuid: book.uuid,
        path: book.filePath,
        lm: book.lastModified,
        build: this.deps.counterBuild,
        now,
      };
      const st = await statFile(file).catch(() => null);
      if (!st) {
        return { reused: false, row: { ...base, size: null, mtime: null, error: 'file_missing' } };
      }
      const old = facts.get(p.libraryId, book.calibreId) as FactRow | undefined;
      const cached = sketchRow.get(p.libraryId, book.calibreId) as
        | { size: number; mtime_ms: number; build: string }
        | undefined;
      const kindOf = (fileTitle: string | null) =>
        kindForBook(book, fileTitle, titleBefore, this.lang, sourceName);
      const mtime = Math.round(st.mtimeMs);
      const sameFile = !!old && old.size === st.size && old.mtime_ms === mtime;
      const sketchOf = (build: string | null) =>
        !!cached && cached.size === st.size && cached.mtime_ms === mtime && cached.build === build;
      // Taking in new books: what a daily run (or an earlier read) found in this very file is
      // kept, under whichever counter build read it, as the analysis keeps its other books' facts
      // (a reader's error too: the file is the same). Re-reading thousands of a run's books from
      // the disk would change nothing the library's other books were read with.
      const takenAsRead =
        p.newFrom != null && sameFile && (old!.error !== null || sketchOf(old!.counter_build));
      if (
        takenAsRead ||
        (old &&
          old.error === null &&
          sameFile &&
          old.counter_build === this.deps.counterBuild &&
          sketchOf(this.deps.counterBuild))
      ) {
        const kept = old!;
        const kind =
          kept.kind_by === 'text'
            ? { kind: kept.kind!, marker: kept.kind_marker }
            : kindOf(kept.file_title);
        return {
          reused: true,
          row: {
            ...base,
            size: st.size,
            mtime: Math.round(st.mtimeMs),
            reuse: 1,
            kind: kind.kind,
            marker: kind.marker,
            kindBy: kept.kind_by === 'text' ? 'text' : 'title',
            readerChars: this.readerChars(p.libraryId, book.uuid, st.size),
          },
        };
      }
      const counted = { bytes: 0 };
      let fileTitle: string | null = null;
      let imageEntries: number | null = null;
      let vertical: boolean | null = null;
      try {
        const meta = await readFileMetadata(file, {
          text: false,
          cover: false,
          layout: true,
          counted,
        });
        fileTitle = meta.title;
        imageEntries = meta.layout?.images.length ?? null;
        vertical = meta.layout?.vertical ?? null;
      } catch {
        // The reader's import decides whether the file can be read at all.
      }
      const started = Date.now();
      const prepMs = started - now;
      const out = await this.deps.reader().text(file);
      // The reader process's own time for the book (not the time it waited for a free process).
      const readMs = out.ok ? out.data.durationMs : Date.now() - started;
      if (!out.ok) {
        if (out.stopped) return null;
        return {
          reused: false,
          readMs,
          prepMs,
          row: {
            ...base,
            size: st.size,
            mtime: Math.round(st.mtimeMs),
            error: `${out.code}: ${out.message}`.slice(0, 500),
            fileTitle,
            imageEntries,
          },
        };
      }
      await pipe.pace(out.data.bytesRead + counted.bytes);
      const kind = kindOf(fileTitle);
      const imageOnly =
        out.data.characters < this.lang.imageOnlyMax(dup) && (imageEntries ?? 0) > 0 ? 1 : 0;
      const sketch = Uint32Array.from(out.data.sketch);
      return {
        reused: false,
        readMs,
        prepMs,
        sketch: sketchToBlob(sketch),
        row: {
          ...base,
          size: st.size,
          mtime: Math.round(st.mtimeMs),
          error: null,
          chars: out.data.characters,
          importChars: out.data.importCharacters,
          readerChars: this.readerChars(p.libraryId, book.uuid, st.size),
          samples: sketch.length,
          chapters: JSON.stringify(out.data.chapters),
          ruby: out.data.ruby,
          toc: out.data.tocEntries,
          fileTitle,
          kind: kind.kind,
          marker: kind.marker,
          kindBy: 'title',
          imageEntries,
          imageOnly,
          vertical: vertical === null ? null : vertical ? 1 : 0,
          readMs,
        },
      };
    };

    pipe.run = (id) => readOne(books.get(id)!);
    pipe.setPace(getSettings(this.deps.cleanup).pacing.readMbPerSecond * 1024 * 1024);
    pipe.limit = Math.max(1, dup.textWorkers) * 2;
    return pipe;
  }

  /** Saves read books (in cursor order) with the cursor and the progress, in one transaction. */
  private commitText(p: Stage3Progress, done: TextOut[]): void {
    if (done.length === 0) return;
    const cache = this.cache();
    const putSketch = cache.prepare(
      `INSERT INTO sketches (library_id, calibre_id, size, mtime_ms, build, samples)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(library_id, calibre_id) DO UPDATE SET size = excluded.size,
         mtime_ms = excluded.mtime_ms, build = excluded.build, samples = excluded.samples`,
    );
    const dropSketch = cache.prepare(
      'DELETE FROM sketches WHERE library_id = ? AND calibre_id = ?',
    );
    cache.transaction(() => {
      for (const d of done) {
        if (d.reused) continue;
        const r = d.row;
        if (d.sketch) putSketch.run(r.lib, r.id, r.size, r.mtime, r.build, d.sketch);
        else dropSketch.run(r.lib, r.id);
      }
    })();

    const upsert = this.deps.cleanup.prepare(
      `INSERT INTO text_facts (library_id, calibre_id, calibre_uuid, file_path, size, mtime_ms,
         calibre_last_modified, counter_build, chars, import_chars, reader_chars, samples,
         chapters_json, ruby, toc_entries, file_title, kind, kind_marker, kind_by, image_entries,
         image_only, vertical, read_ms, read_at, error)
       VALUES (@lib, @id, @uuid, @path, @size, @mtime, @lm, @build, @chars, @importChars,
         @readerChars, @samples, @chapters, @ruby, @toc, @fileTitle, @kind, @marker, @kindBy,
         @imageEntries, @imageOnly, @vertical, @readMs, @now, @error)
       ON CONFLICT(library_id, calibre_id) DO UPDATE SET calibre_uuid = excluded.calibre_uuid,
         file_path = excluded.file_path, size = excluded.size, mtime_ms = excluded.mtime_ms,
         calibre_last_modified = excluded.calibre_last_modified, counter_build = excluded.counter_build,
         chars = excluded.chars, import_chars = excluded.import_chars,
         reader_chars = excluded.reader_chars, samples = excluded.samples,
         chapters_json = excluded.chapters_json, ruby = excluded.ruby,
         toc_entries = excluded.toc_entries, file_title = excluded.file_title, kind = excluded.kind,
         kind_marker = excluded.kind_marker, kind_by = excluded.kind_by,
         image_entries = excluded.image_entries, image_only = excluded.image_only,
         vertical = excluded.vertical, read_ms = excluded.read_ms, read_at = excluded.read_at,
         error = excluded.error,
         -- A different file loses its best-copy facts (they are read again when needed).
         quality_size = CASE WHEN excluded.size IS text_facts.quality_size
           AND excluded.mtime_ms IS text_facts.quality_mtime_ms THEN text_facts.quality_size END`,
    );
    const reuse = this.deps.cleanup.prepare(
      `UPDATE text_facts SET calibre_uuid = @uuid, file_path = @path, calibre_last_modified = @lm,
         kind = @kind, kind_marker = @marker, kind_by = @kindBy, reader_chars = @readerChars
       WHERE library_id = @lib AND calibre_id = @id`,
    );
    const nullRow = {
      chars: null,
      importChars: null,
      readerChars: null,
      samples: null,
      chapters: null,
      ruby: null,
      toc: null,
      fileTitle: null,
      kind: null,
      marker: null,
      kindBy: null,
      imageEntries: null,
      imageOnly: 0,
      vertical: null,
      readMs: null,
      error: null,
    };
    this.deps.cleanup.transaction(() => {
      for (const d of done) {
        if (d.reused) reuse.run(d.row);
        else upsert.run({ ...nullRow, ...d.row });
        const r = d.row as Record<string, unknown>;
        p.textDone++;
        if (!d.reused) {
          p.textRead++;
          p.textReadMs += d.readMs ?? 0;
          p.textPrepMs = (p.textPrepMs ?? 0) + (d.prepMs ?? 0);
        }
        if (r.error) p.textErrors++;
        p.textCursor = r.id as number;
      }
      this.save(p, 'analysing');
    })();
  }

  // ---- candidates ----

  private gateFile(): string | null {
    const s = getSettings(this.deps.cleanup);
    if (s.gate.duplicatePairsFile) return s.gate.duplicatePairsFile;
    return this.deps.dbDir
      ? path.join(this.deps.dbDir, 'cleanup', 'reference-sample', 'stage3-pairs.json')
      : null;
  }

  /**
   * A copy stage 1 (identical files) or stage 3 (same text) removed: its Calibre id → the copy
   * that stayed (the gate's pairs and labeled books were measured before those removals).
   */
  private removalMap(libraryId: string): Map<number, number> {
    const rows = this.deps.cleanup
      .prepare(
        `SELECT u.removed_calibre_id, u.kept_calibre_id FROM undo_records u
         JOIN batches b ON b.id = u.batch_id
         WHERE u.library_id = ? AND b.stage IN (1, 3) AND u.restored_at IS NULL`,
      )
      .all(libraryId) as { removed_calibre_id: number; kept_calibre_id: number }[];
    const map = new Map(rows.map((r) => [r.removed_calibre_id, r.kept_calibre_id]));
    const resolve = (id: number) => {
      let x = id;
      for (let i = 0; i < 10 && map.has(x); i++) x = map.get(x)!;
      return x;
    };
    return new Map([...map.keys()].map((k) => [k, resolve(k)]));
  }

  private facts(libraryId: string): Map<number, FactRow> {
    const rows = this.deps.cleanup
      .prepare('SELECT * FROM text_facts WHERE library_id = ?')
      .all(libraryId) as FactRow[];
    return new Map(rows.map((r) => [r.calibre_id, r]));
  }

  private async candidatesStep(p: Stage3Progress): Promise<Stage3Progress> {
    // Read in slices: it runs after every daily run now (taking in its books), not only once.
    const sl = this.slicer();
    const books = await this.loadBooksAsync(p.libraryId, sl);
    const facts = await this.factsAsync(p.libraryId, sl);
    const s = getSettings(this.deps.cleanup);
    const present = [...books.keys()].filter((id) => {
      const f = facts.get(id);
      return f && f.error === null && f.image_only === 0 && (f.samples ?? 0) > 0;
    });
    // Make sure the sketches are on disk before the reader process opens the cache.
    this.cache().pragma('wal_checkpoint(PASSIVE)');
    const out = await this.deps.reader().index({
      cacheFile: stage3CacheFile(this.deps.cacheDir),
      libraryId: p.libraryId,
      ids: present,
      commonBooks: s.duplicates.commonWindowBooks,
      minShared: 2,
      minEstimate: 0.05,
    });
    if (!out.ok) {
      if (out.stopped) return p;
      throw new Error(`The candidate index failed: ${out.message}`);
    }
    p.indexStats = out.data.stats as unknown as Record<string, number>;
    // Taking in new books: only the pairs with a book the analysis hasn't taken in yet (the
    // others stay as the analysis made them, never found again under other common samples).
    const newFrom = p.newFrom ?? null;
    const fresh = (x: number, y: number) => newFrom === null || Math.max(x, y) > newFrom;

    const insert = this.deps.cleanup.prepare(
      `INSERT OR IGNORE INTO content_pairs (analysis_id, library_id, a_id, a_uuid, b_id, b_uuid,
         source, shared, est_a_in_b, est_b_in_a)
       VALUES (@analysis, @lib, @a, @aUuid, @b, @bUuid, @source, @shared, @estA, @estB)`,
    );
    const pairs: Record<string, unknown>[] = [];
    for (const c of out.data.pairs) {
      const a = books.get(c.a);
      const b = books.get(c.b);
      if (!a || !b || !fresh(c.a, c.b)) continue;
      pairs.push({
        analysis: p.analysisId,
        lib: p.libraryId,
        a: c.a,
        aUuid: a.uuid,
        b: c.b,
        bUuid: b.uuid,
        source: 'index',
        shared: c.shared,
        estA: c.estAInB,
        estB: c.estBInA,
      });
    }

    // The gate's pairs are measured even if the index didn't find them.
    const gateFile = this.gateFile();
    const gate =
      gateFile && this.lang.labels === 'calibre-id'
        ? loadGatePairs(gateFile)
        : { pairs: null, error: null };
    // English books part C: the English labeled pairs name their files (en/stage3-gate.ts).
    for (const g of this.enLabeledPairs(p.libraryId).found) {
      const [x, y] = g.aId < g.bId ? [g.aId, g.bId] : [g.bId, g.aId];
      const a = books.get(x);
      const b = books.get(y);
      const fa = facts.get(x);
      const fb = facts.get(y);
      // As the index's own pairs: only books with text to compare.
      const textOf = (f: FactRow | undefined) =>
        !!f && f.error === null && f.image_only === 0 && (f.samples ?? 0) > 0;
      if (!a || !b || x === y || !textOf(fa) || !textOf(fb) || !fresh(x, y)) continue;
      if (pairs.some((q) => q.a === x && q.b === y)) continue;
      pairs.push({
        analysis: p.analysisId,
        lib: p.libraryId,
        a: x,
        aUuid: a.uuid,
        b: y,
        bUuid: b.uuid,
        source: 'gate',
        shared: null,
        estA: null,
        estB: null,
      });
    }
    if (gate.pairs) {
      const map = this.labeledIds(
        p.libraryId,
        gate.pairs.flatMap((g) => [g.a, g.b]),
      );
      const have = new Set(pairs.map((x) => `${x.a}:${x.b}`));
      for (const g of gate.pairs) {
        const ga = map.get(g.a);
        const gb = map.get(g.b);
        if (ga === undefined || gb === undefined || ga === gb) continue;
        const [x, y] = ga < gb ? [ga, gb] : [gb, ga];
        if (have.has(`${x}:${y}`) || !fresh(x, y)) continue;
        const a = books.get(x);
        const b = books.get(y);
        if (!a || !b) continue;
        have.add(`${x}:${y}`);
        pairs.push({
          analysis: p.analysisId,
          lib: p.libraryId,
          a: x,
          aUuid: a.uuid,
          b: y,
          bUuid: b.uuid,
          source: 'gate',
          shared: null,
          estA: null,
          estB: null,
        });
      }
    }

    // Manga part D1: picture books' pairs from their pages (the title groups they replace never
    // held a copy in the labeled sample: 20 of 20 were other volumes).
    p.imageOnly = [...facts.values()].filter(
      (f) => f.image_only === 1 && books.has(f.calibre_id),
    ).length;
    const found = await this.pictureCandidates(p, books, facts);
    if (found === null) return p;
    const pictured = found.filter((x) => fresh(x.a.calibreId, x.b.calibreId));
    // Every book the text phase read is taken in from here on (a full analysis: the library).
    const through = Math.max(p.lookedThrough ?? 0, p.textCursor);
    this.deps.cleanup.transaction(() => {
      for (const x of pairs) insert.run(x);
      this.insertPicturePairs(p, books, pictured);
      // Every pair is measured, a preview or store-bonus story's too (2026-11-29: decided from
      // its title words alone, 23 identical copies were never compared; classifyPair keeps a
      // real preview or bonus "never" from its measures).
      p.candidates = pairs.length + pictured.length;
      p.picturesVersion = PICTURES_VERSION;
      p.compareTotal = (
        this.deps.cleanup
          .prepare(
            'SELECT COUNT(*) AS n FROM content_pairs WHERE analysis_id = ? AND class IS NULL',
          )
          .get(p.analysisId) as { n: number }
      ).n;
      p.phase = 'compare';
      // The classes are made from here on with these rules and settings (a change later makes
      // the finished analysis classify again; the copy choice never stamps this itself).
      p.rulesKey = stage3RulesKey(getSettings(this.deps.cleanup).duplicates, this.lang);
      p.lookedThrough = through;
      p.newFrom = null;
      this.save(p, 'analysing');
    })();
    this.deps.log?.(
      `Cleanup stage 3: ${pairs.length} candidate pairs (${out.data.stats.postings} samples of ${out.data.stats.books} books, index ${out.data.stats.ms} ms)`,
    );
    return p;
  }

  // ---- pictures (manga part D1) ----

  /** Whether a finished analysis lacks the picture pairs of the current picture rules. */
  needsPictures(p: Stage3Progress): boolean {
    return p.phase === 'done' && !p.error && (p.picturesVersion ?? 0) !== PICTURES_VERSION;
  }

  /**
   * Makes a finished analysis read the picture books' pages it lacks and make its picture pairs
   * again (the text pairs and their measures stay; the copy choice runs again after them).
   */
  startPictures(): Stage3Progress | null {
    const p = this.progress();
    if (!p || p.error || p.phase !== 'done') return null;
    this.deps.cleanup
      .prepare(
        `DELETE FROM content_pairs WHERE analysis_id = ? AND source IN ('image_only', 'pictures')`,
      )
      .run(p.analysisId);
    p.phase = 'pictures';
    p.picturesTotal = 0;
    p.picturesDone = 0;
    p.picturesRead = 0;
    p.picturesBytes = 0;
    p.picturesErrors = 0;
    p.picturesWait = null;
    // The quality step again, only for the books missing something (a new pair's file hash, a
    // picture book's colour): a full pass would stat every pair's books on the hard disk.
    p.qualityCursor = 0;
    p.qualityDone = 0;
    p.qualityErrors = 0;
    p.qualityMissingOnly = true;
    p.finishedAt = null;
    p.phaseStartedAt = Date.now();
    p.phaseStartDone = 0;
    this.picturePipe = null;
    this.save(p, 'analysing');
    this.deps.log?.('Cleanup stage 3: reading the picture books for the picture pairs');
    return p;
  }

  // ---- new books (the daily run's, a move's) ----

  private newIds: { key: string; ids: number[] } | null = null;

  /** The last Calibre id a finished analysis has taken in. */
  private takenInThrough(p: Stage3Progress): number {
    return p.lookedThrough ?? p.textCursor;
  }

  /**
   * The books with an EPUB in the reader's snapshot that came after the analysis took the library
   * in, and how many of them new arrivals haven't finished with (not recorded yet, or their run
   * still going): those make it wait. Two indexed queries, no book file read.
   */
  newBooks(p: Stage3Progress): { ids: number[]; unsettled: number } {
    const from = this.takenInThrough(p);
    const file = snapshotFile(this.deps.cacheDir, p.libraryId);
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      return { ids: [], unsettled: 0 };
    }
    // The snapshot is read again only when the indexer made a new one (the round asks often).
    const key = `${file}|${st.mtimeMs}|${st.size}|${from}`;
    let ids: number[];
    if (this.newIds?.key === key) ids = this.newIds.ids;
    else {
      const snap = new Database(file, { readonly: true, fileMustExist: true });
      try {
        ids = (
          snap
            .prepare(`SELECT DISTINCT book FROM data WHERE format = 'EPUB' AND book > ?`)
            .all(from) as { book: number }[]
        ).map((r) => r.book);
      } finally {
        snap.close();
      }
      this.newIds = { key, ids };
    }
    if (ids.length === 0) return { ids, unsettled: 0 };
    const settled = new Set(
      (
        this.deps.cleanup
          .prepare(
            `SELECT k.calibre_id FROM calibre_known_books k
             LEFT JOIN calibre_arrival_runs r ON r.id = k.run_id
             WHERE k.library_id = ? AND k.calibre_id > ? AND k.gone_at IS NULL
               AND (k.run_id IS NULL OR r.finished_at IS NOT NULL)`,
          )
          .all(p.libraryId, from) as { calibre_id: number }[]
      ).map((r) => r.calibre_id),
    );
    return { ids, unsettled: ids.filter((id) => !settled.has(id)).length };
  }

  /**
   * Whether a finished analysis has new books to take in (every one of them settled by new
   * arrivals). A reclassify or the picture rules go first: they take in nothing new.
   */
  needsNewBooks(p: Stage3Progress): boolean {
    if (p.phase !== 'done' || p.error) return false;
    if (this.needsReclassify(p) || this.needsPictures(p)) return false;
    const n = this.newBooks(p);
    return n.ids.length > 0 && n.unsettled === 0;
  }

  /**
   * Makes a finished analysis take in the books that came after it, with its own steps: the text
   * phase from the last book it took in (a book a daily run read is not read again: its facts
   * and sketch are current), the pictures phase (only books without current page facts), the
   * candidate step keeping only pairs with a new book, the compare phase (pairs not measured),
   * the quality step (books missing facts only) and the copy choice over the whole library.
   * Every pair the analysis has stays as it is.
   */
  takeInNewBooks(): Stage3Progress | null {
    const p = this.progress();
    if (!p || !this.needsNewBooks(p)) return null;
    const from = this.takenInThrough(p);
    const count = this.newBooks(p).ids.length;
    p.newFrom = from;
    p.newBooksTaken = (p.newBooksTaken ?? 0) + count;
    p.phase = 'text';
    p.textCursor = from;
    p.textDone = 0;
    p.textTotal = count;
    p.picturesTotal = 0;
    p.picturesDone = 0;
    p.picturesWait = null;
    p.compareDone = 0;
    p.qualityCursor = 0;
    p.qualityDone = 0;
    p.qualityErrors = 0;
    p.qualityMissingOnly = true;
    p.finishedAt = null;
    p.phaseStartedAt = Date.now();
    p.phaseStartDone = 0;
    this.textPipe = null;
    this.picturePipe = null;
    this.save(p, 'analysing');
    this.deps.log?.(`Cleanup stage 3: taking in ${count} books added after Calibre id ${from}`);
    return p;
  }

  private picturePipe: WorkPipe<PictureDone> | null = null;
  /** Cache rows still to copy from images_json before the pages are read (no file read). */
  private pictureSync: { analysisId: string; ids: number[] } | null = null;

  /** The picture books of the library now: image-only, read, in Calibre. */
  private pictureBooks(libraryId: string, facts: Map<number, FactRow>): number[] {
    const books = this.loadBooks(libraryId);
    return [...facts.values()]
      .filter(
        (f) =>
          f.image_only === 1 &&
          f.error === null &&
          books.get(f.calibre_id)?.uuid === f.calibre_uuid,
      )
      .map((f) => f.calibre_id)
      .sort((x, y) => x - y);
  }

  /**
   * The pictures phase: each picture book's page facts, read only when the file's version has
   * none (the quality step of an earlier analysis read many of them); every book's facts copied
   * into the cache's pictures table for the index. No file is read while a Calibre batch is
   * written (calibreWriting).
   */
  private async picturesStep(
    p: Stage3Progress,
    shouldStop: () => boolean,
  ): Promise<Stage3Progress> {
    const settings = getSettings(this.deps.cleanup);
    const cache = this.cache();
    if (
      !this.picturePipe ||
      this.picturePipe.analysisId !== p.analysisId ||
      this.picturePipe.stopped
    ) {
      const sl = this.slicer();
      await this.loadBooksAsync(p.libraryId, sl);
      const facts = await this.factsAsync(p.libraryId, sl);
      const all = this.pictureBooks(p.libraryId, facts);
      const stored = new Map(
        (
          cache
            .prepare('SELECT calibre_id, size, mtime_ms FROM pictures WHERE library_id = ?')
            .all(p.libraryId) as { calibre_id: number; size: number; mtime_ms: number }[]
        ).map((r) => [r.calibre_id, r]),
      );
      const read: number[] = [];
      const sync: number[] = [];
      for (const id of all) {
        const f = facts.get(id)!;
        const current =
          f.images_json !== null && f.quality_size === f.size && f.quality_mtime_ms === f.mtime_ms;
        if (!current) read.push(id);
        else {
          const c = stored.get(id);
          if (!c || c.size !== f.quality_size || c.mtime_ms !== f.quality_mtime_ms) sync.push(id);
        }
      }
      p.picturesTotal = all.length;
      p.picturesDone = all.length - read.length - sync.length;
      this.pictureSync = { analysisId: p.analysisId, ids: sync };
      this.picturePipe = this.openPicturePipe(p, read);
    }
    // First the cache rows of books already read (a few hundred per turn, the server answering).
    const sync = this.pictureSync;
    if (sync && sync.analysisId === p.analysisId && sync.ids.length) {
      const part = sync.ids.splice(0, 300);
      const get = this.deps.cleanup.prepare(
        'SELECT quality_size, quality_mtime_ms, images_json FROM text_facts WHERE library_id = ? AND calibre_id = ?',
      );
      const put = cache.prepare(
        `INSERT OR REPLACE INTO pictures (library_id, calibre_id, size, mtime_ms, facts) VALUES (?, ?, ?, ?, ?)`,
      );
      cache.transaction(() => {
        for (const id of part) {
          const r = get.get(p.libraryId, id) as
            | { quality_size: number; quality_mtime_ms: number; images_json: string }
            | undefined;
          if (r?.images_json)
            put.run(p.libraryId, id, r.quality_size, r.quality_mtime_ms, r.images_json);
        }
      })();
      p.picturesDone = (p.picturesDone ?? 0) + part.length;
      this.save(p, 'analysing');
      return p;
    }
    const pipe = this.picturePipe!;
    pipe.limit = Math.max(1, settings.duplicates.textWorkers);
    pipe.setPace(settings.pacing.readMbPerSecond * 1024 * 1024);
    const deadline = Date.now() + TEXT_STEP_MS;
    let lastCommit = Date.now();
    for (;;) {
      if (shouldStop()) pipe.stopped = true;
      const writing = this.deps.calibreWriting?.() ?? false;
      p.picturesWait = writing
        ? 'Waiting while a Calibre batch is written (reading the disk would slow it)'
        : null;
      if (!writing) pipe.fill();
      else if (pipe.inFlight === 0 && pipe.ready() === 0) {
        // Nothing read meanwhile: the step ends (the loop asks again in a moment).
        this.save(p, 'analysing');
        await new Promise((r) => setTimeout(r, 1_000));
        return p;
      }
      const ready = pipe.ready();
      if (
        ready > 0 &&
        (ready >= TEXT_COMMIT_BOOKS ||
          Date.now() - lastCommit >= TEXT_COMMIT_MS ||
          Date.now() >= deadline ||
          pipe.stopped ||
          pipe.launchedAll())
      ) {
        this.commitPictures(p, pipe.take());
        lastCommit = Date.now();
      }
      if (pipe.finished()) {
        this.picturePipe = null;
        p.picturesWait = null;
        p.phase = 'candidates';
        return p;
      }
      if (pipe.stopped && pipe.inFlight === 0) {
        this.picturePipe = null;
        return p;
      }
      if (Date.now() >= deadline) return p;
      await pipe.wait(
        writing ? 5_000 : Math.min(deadline, lastCommit + TEXT_COMMIT_MS) - Date.now(),
      );
    }
  }

  private openPicturePipe(p: Stage3Progress, ids: number[]): WorkPipe<PictureDone> {
    const books = this.loadBooks(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    const pipe = new WorkPipe<PictureDone>(p.analysisId, ids.length, ids, false);
    pipe.run = async (id: number): Promise<PictureDone | null> => {
      if (pipe.stopped) return null;
      const book = books.get(id);
      if (!book) return { id, row: null };
      const file = resolveInside(libDir, book.filePath);
      const st = await statFile(file).catch(() => null);
      if (!st) return { id, row: { id, error: 'The file is gone' } };
      const out = await readerPictures(this.deps.reader(), file);
      if (!out.ok) {
        if (out.stopped) return null;
        return { id, row: { id, error: out.message.slice(0, 500) } };
      }
      await pipe.pace(out.data.bytesRead);
      return {
        id,
        row: {
          id,
          size: st.size,
          mtime: Math.round(st.mtimeMs),
          vertical: out.data.vertical === null ? null : out.data.vertical ? 1 : 0,
          cover: out.data.coverSide,
          images: JSON.stringify(out.data.images),
          ms: out.data.durationMs,
          bytes: out.data.bytesRead,
          error: null,
        },
      };
    };
    return pipe;
  }

  /** Saves picture facts (text_facts and the cache's pictures table) with the progress. */
  private commitPictures(p: Stage3Progress, done: PictureDone[]): void {
    if (done.length === 0) return;
    const db = this.deps.cleanup;
    const put = db.prepare(
      `UPDATE text_facts SET
         sha256 = CASE WHEN quality_size = @size AND quality_mtime_ms = @mtime THEN sha256 ELSE NULL END,
         quality_size = @size, quality_mtime_ms = @mtime, vertical = @vertical,
         cover_side = @cover, images_json = @images, quality_ms = @ms, quality_at = @now,
         quality_error = NULL
       WHERE library_id = @lib AND calibre_id = @id`,
    );
    const fail = db.prepare(
      `UPDATE text_facts SET quality_error = ?, quality_at = ? WHERE library_id = ? AND calibre_id = ?`,
    );
    const cachePut = this.cache().prepare(
      `INSERT OR REPLACE INTO pictures (library_id, calibre_id, size, mtime_ms, facts) VALUES (?, ?, ?, ?, ?)`,
    );
    const now = Date.now();
    const ok: PictureRow[] = [];
    db.transaction(() => {
      for (const d of done) {
        if (d.row && d.row.error) {
          fail.run(d.row.error, now, p.libraryId, d.id);
          p.picturesErrors = (p.picturesErrors ?? 0) + 1;
        } else if (d.row) {
          put.run({ ...d.row, now, lib: p.libraryId });
          ok.push(d.row);
          p.picturesRead = (p.picturesRead ?? 0) + 1;
          p.picturesBytes = (p.picturesBytes ?? 0) + (d.row.bytes ?? 0);
        }
        p.picturesDone = (p.picturesDone ?? 0) + 1;
      }
      this.save(p, 'analysing');
    })();
    this.cache().transaction(() => {
      for (const r of ok) cachePut.run(p.libraryId, r.id, r.size, r.mtime, r.images);
    })();
  }

  /**
   * The picture books' pairs from their pages (a reader process builds the index and measures
   * the candidates), each classified with the picture rules. Pairs of different books are not
   * kept. Null when the reader was stopped.
   */
  private async pictureCandidates(
    p: Stage3Progress,
    books: Map<number, Stage3Book>,
    facts: Map<number, FactRow>,
  ): Promise<PicturePair[] | null> {
    const ids = this.pictureBooks(p.libraryId, facts);
    if (ids.length < 2) {
      p.pictureStats = {
        books: ids.length,
        pages: 0,
        commonPages: 0,
        candidates: 0,
        pairs: 0,
        ms: 0,
      };
      return [];
    }
    const s = getSettings(this.deps.cleanup).duplicates;
    this.cache().pragma('wal_checkpoint(PASSIVE)');
    const rules = DEFAULT_PICTURE_RULES;
    const out = await readerPictureMatch(this.deps.reader(), {
      cacheFile: stage3CacheFile(this.deps.cacheDir),
      libraries: [{ libraryId: p.libraryId, ids }],
      extra: [],
      only: null,
      rules: { ...rules, commonBooks: s.commonWindowBooks, minShared: 3 },
    });
    if (!out.ok) {
      if (out.stopped) return null;
      throw new Error(`The picture index failed: ${out.message}`);
    }
    const res: PicturePair[] = [];
    for (const m of out.data.pairs) {
      const a = books.get(m.a.id);
      const b = books.get(m.b.id);
      if (!a || !b) continue;
      const v = classifyPictures(
        [a.title, facts.get(a.calibreId)?.file_title ?? ''].filter(Boolean),
        [b.title, facts.get(b.calibreId)?.file_title ?? ''].filter(Boolean),
        asMeasure(m.same),
        asMeasure(m.present),
        rules,
        m.colour,
      );
      if (v.cls === 'different') continue;
      res.push({ a, b, m, v });
    }
    p.pictureStats = {
      books: out.data.books,
      pages: out.data.pages,
      commonPages: out.data.commonPages,
      candidates: out.data.candidates,
      pairs: res.length,
      ms: out.data.durationMs,
    };
    this.deps.log?.(
      `Cleanup stage 3: ${res.length} picture pairs (${out.data.candidates} candidates, ${out.data.pages} pages of ${out.data.books} books, ${out.data.durationMs} ms)`,
    );
    return res;
  }

  private insertPicturePairs(
    p: Stage3Progress,
    books: Map<number, Stage3Book>,
    pairs: PicturePair[],
  ): void {
    void books;
    const insert = this.deps.cleanup.prepare(
      `INSERT OR IGNORE INTO content_pairs (analysis_id, library_id, a_id, a_uuid, b_id, b_uuid,
         source, shared, a_in_b, b_in_a, class, rule, reason, pictures_json, measured_at)
       VALUES (@analysis, @lib, @a, @aUuid, @b, @bUuid, 'pictures', @shared, @aInB, @bInA,
         @cls, @rule, @reason, @json, @now)`,
    );
    const now = Date.now();
    for (const x of pairs) {
      insert.run({
        analysis: p.analysisId,
        lib: p.libraryId,
        a: x.a.calibreId,
        aUuid: x.a.uuid,
        b: x.b.calibreId,
        bUuid: x.b.uuid,
        shared: x.m.same.matched,
        aInB: x.m.same.aInB,
        bInA: x.m.same.bInA,
        cls: x.v.cls,
        rule: x.v.rule,
        reason: x.v.reason,
        json: JSON.stringify({
          same: x.m.same,
          present: x.m.present,
          colour: x.m.colour,
          verdict: x.v,
        }),
        now,
      });
    }
  }

  /**
   * A picture pair's decision in the copy choice: the class of its pages (stored), the colour
   * of both copies now that the quality step read it, and the copy to keep (a tie: stage 1's
   * rule, as the text pairs' tie).
   */
  private pictureDecision(
    x: PairRow,
    facts: Map<number, FactRow>,
    books: Map<number, Stage3Book>,
    customTags: string[],
    memo: Map<number, number | null> = new Map(),
  ): { cls: string; rule: string; reason: string; keep: number | null; best: BestCopy } {
    const stored = x.pictures_json
      ? (JSON.parse(x.pictures_json) as { verdict: PictureVerdict })
      : null;
    const fa = facts.get(x.a_id);
    const fb = facts.get(x.b_id);
    const ba = books.get(x.a_id);
    const bb = books.get(x.b_id);
    const fail = (rule: string, reason: string) => ({
      cls: 'review',
      rule,
      reason,
      keep: null,
      best: { keep: null, by: 'tradeoff' as const, measures: [], reason },
    });
    if (!stored || !fa || !fb || !ba || !bb)
      return fail('pictures_unread', "A copy's pages couldn't be read");
    if (!fa.sha256 || !fb.sha256 || fa.quality_error || fb.quality_error)
      return fail('pictures_unread', "A copy's file couldn't be read again before the choice");
    // Each book's colour worked out once per copy choice (a book is in many pairs).
    const colourOf = (f: FactRow): number | null => {
      if (memo.has(f.calibre_id)) return memo.get(f.calibre_id)!;
      const xs = f.images_json ? (JSON.parse(f.images_json) as ImageFact[]) : [];
      const share = colourShare(
        { id: f.calibre_id, pictures: xs },
        xs.map((_, i) => i).filter((i) => isPage(xs[i])),
      );
      memo.set(f.calibre_id, share);
      return share;
    };
    const ca = colourOf(fa);
    const cb = colourOf(fb);
    if (ca === null || cb === null)
      return fail('colour_unknown', "The same pages, but a copy's colour couldn't be read");
    if (Math.abs(ca - cb) >= DEFAULT_PICTURE_RULES.colourApart) {
      const reason = `The same pages, but ${Math.round(ca * 100)} % / ${Math.round(cb * 100)} % of them in colour: a colour and a black-and-white edition, both stay`;
      return {
        cls: 'never',
        rule: 'colour',
        reason,
        keep: null,
        best: { keep: null, by: 'tradeoff', measures: [], reason },
      };
    }
    const v = stored.verdict;
    let side: 'a' | 'b' = v.keep === 'b' ? 'b' : 'a';
    let by: BestCopy['by'] = 'measures';
    let reason = v.reason;
    if (v.keep === 'tie') {
      // Stage 1's rule: more of your own tags, then the older record, then the lower id.
      const tagsA = ba.tags.filter((t) => isCustomTag(t, customTags)).length;
      const tagsB = bb.tags.filter((t) => isCustomTag(t, customTags)).length;
      side =
        tagsA !== tagsB
          ? tagsA > tagsB
            ? 'a'
            : 'b'
          : (ba.timestamp ?? Infinity) !== (bb.timestamp ?? Infinity)
            ? (ba.timestamp ?? Infinity) < (bb.timestamp ?? Infinity)
              ? 'a'
              : 'b'
            : x.a_id < x.b_id
              ? 'a'
              : 'b';
      by = 'tie';
      reason = `${v.reason}; ${tagsA !== tagsB ? 'the copy with more of your tags stays' : 'the older record stays'}`;
    }
    const keep = side === 'a' ? x.a_id : x.b_id;
    return {
      cls: 'duplicate',
      rule: v.rule,
      reason,
      keep,
      best: {
        keep: side,
        by,
        measures: [{ name: 'images', winner: v.keep === 'tie' ? 'tie' : side, detail: v.reason }],
        reason,
      },
    };
  }

  // ---- compare ----

  /**
   * The compare phase: every candidate pair measured exactly. Pairs go to the reader processes in
   * requests of at most BOOKS_PER_COMPARE books (built as before: COMPARE_CHUNK pairs at a time,
   * each pair into the first request with room), and the next request starts as soon as a
   * process is free. A finished request is saved at once (a pair is done when its class or error
   * is set, so the phase resumes from what is saved); a step returns after STEP_MS without
   * waiting for the requests still running.
   */
  private async compareStep(p: Stage3Progress, shouldStop: () => boolean): Promise<Stage3Progress> {
    const settings = getSettings(this.deps.cleanup);
    let pipe = this.comparePipe;
    if (!pipe || pipe.analysisId !== p.analysisId || pipe.stopped) {
      pipe = this.comparePipe = await this.openComparePipe(p);
      if (!pipe) {
        await this.findOmnibusByTextAsync(p, this.slicer());
        p.phase = 'quality';
        p.qualityTotal = (await this.qualityBooksAsync(p, this.slicer())).length;
        return p;
      }
    }
    pipe.limit = Math.max(1, settings.duplicates.textWorkers) * 2;
    pipe.setPace(settings.pacing.readMbPerSecond * 1024 * 1024);
    const deadline = Date.now() + TEXT_STEP_MS;
    let lastCommit = Date.now();
    for (;;) {
      if (shouldStop()) pipe.stopped = true;
      pipe.fill();
      const ready = pipe.ready();
      if (
        ready > 0 &&
        (ready >= COMPARE_COMMIT_REQUESTS ||
          Date.now() - lastCommit >= TEXT_COMMIT_MS ||
          Date.now() >= deadline ||
          pipe.stopped ||
          pipe.launchedAll())
      ) {
        this.commitCompare(p, pipe.take());
        lastCommit = Date.now();
      }
      if (pipe.finished() || (pipe.stopped && pipe.inFlight === 0)) {
        // Finished: the next step finds nothing left to measure and moves on.
        this.comparePipe = null;
        return p;
      }
      if (Date.now() >= deadline) return p;
      await pipe.wait(Math.min(deadline, lastCommit + TEXT_COMMIT_MS) - Date.now());
    }
  }

  private comparePipe: WorkPipe<CompareDone> | null = null;
  /** The facts the compare phase classifies with (kinds and lengths; fixed during the phase). */
  private compareFacts: Map<number, FactRow> | null = null;

  /** A pipeline over the pairs not measured yet, or null when there are none. */
  private async openComparePipe(p: Stage3Progress): Promise<WorkPipe<CompareDone> | null> {
    // Read by (a_id, b_id) a page at a time: the same rows in the same order.
    const sl = this.slicer();
    const page = this.deps.cleanup.prepare(
      `SELECT * FROM content_pairs WHERE analysis_id = ? AND (a_id, b_id) > (?, ?)
         AND class IS NULL AND error IS NULL ORDER BY a_id, b_id LIMIT ?`,
    );
    const pending = await allPages<PairRow>(
      sl,
      (limit, last) =>
        page.all(
          p.analysisId,
          last?.a_id ?? Number.MIN_SAFE_INTEGER,
          last?.b_id ?? Number.MIN_SAFE_INTEGER,
          limit,
        ) as PairRow[],
    );
    if (pending.length === 0) return null;
    const books = await this.loadBooksAsync(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    // Only the kinds and lengths classify a pair (commitCompare).
    this.compareFacts = await this.factsAsync(p.libraryId, sl, 'calibre_id, kind, chars');

    // Requests of at most BOOKS_PER_COMPARE books each, built COMPARE_CHUNK pairs at a time.
    const requests: { books: Set<number>; pairs: PairRow[] }[] = [];
    for (let at = 0; at < pending.length; at += COMPARE_CHUNK) {
      const chunk: { books: Set<number>; pairs: PairRow[] }[] = [];
      for (const pair of pending.slice(at, at + COMPARE_CHUNK)) {
        let req = chunk.find(
          (r) =>
            r.books.size + (r.books.has(pair.a_id) ? 0 : 1) + (r.books.has(pair.b_id) ? 0 : 1) <=
            BOOKS_PER_COMPARE,
        );
        if (!req) {
          req = { books: new Set(), pairs: [] };
          chunk.push(req);
        }
        req.books.add(pair.a_id);
        req.books.add(pair.b_id);
        req.pairs.push(pair);
      }
      requests.push(...chunk);
    }
    const pipe = new WorkPipe<CompareDone>(
      p.analysisId,
      requests.length,
      requests.map((_, i) => i),
      false,
    );
    pipe.run = async (i) => {
      if (pipe.stopped) return null;
      const r = requests[i];
      const list = [...r.books]
        .filter((id) => books.has(id))
        .map((id) => ({ key: id, file: resolveInside(libDir, books.get(id)!.filePath) }));
      const out = await this.deps.reader().compare(
        list,
        r.pairs.map((x) => [x.a_id, x.b_id] as [number, number]),
        { minRun: this.lang.minRun, minContext: this.lang.minContext },
      );
      if (out.ok) await pipe.pace(out.data.bytesRead);
      else if (out.stopped) return null;
      return { r, out };
    };
    return pipe;
  }

  /** Saves finished compare requests (their pairs' measures and classes) with the progress. */
  private commitCompare(p: Stage3Progress, results: CompareDone[]): void {
    if (results.length === 0) return;
    const settings = getSettings(this.deps.cleanup);
    const facts = this.compareFacts ?? this.facts(p.libraryId);
    const update = this.deps.cleanup.prepare(
      `UPDATE content_pairs SET a_in_b = @aInB, b_in_a = @bInA, class = @cls, rule = @rule,
         reason = @reason, container = @container, spread_json = @spread, measured_at = @now,
         error = @error WHERE id = @id`,
    );
    const now = Date.now();
    this.deps.cleanup.transaction(() => {
      for (const res of results) {
        const { r, out } = res;
        if (!out.ok) {
          for (const pair of r.pairs) {
            update.run({
              id: pair.id,
              aInB: null,
              bInA: null,
              cls: null,
              rule: null,
              reason: null,
              container: null,
              spread: null,
              now,
              error: `${out.code}: ${out.message}`.slice(0, 500),
            });
            p.compareErrors++;
          }
          continue;
        }
        const data: CompareResult = out.data;
        const byKey = new Map<string, ComparedPair>(data.pairs.map((x) => [`${x.a}:${x.b}`, x]));
        const failed = new Map(data.failed.map((f) => [f.key, f.message]));
        for (const pair of r.pairs) {
          const m = byKey.get(`${pair.a_id}:${pair.b_id}`);
          if (!m) {
            const why = failed.get(pair.a_id) ?? failed.get(pair.b_id) ?? 'not compared';
            update.run({
              id: pair.id,
              aInB: null,
              bInA: null,
              cls: null,
              rule: null,
              reason: null,
              container: null,
              spread: null,
              now,
              error: `Couldn't read a copy: ${why}`.slice(0, 500),
            });
            p.compareErrors++;
            continue;
          }
          const v = this.classify(pair, m, facts, settings.duplicates);
          update.run({
            id: pair.id,
            aInB: m.aInB,
            bInA: m.bInA,
            cls: v.cls,
            rule: v.rule,
            reason: v.reason,
            container: v.container ?? null,
            spread: JSON.stringify({ a: m.extraA, b: m.extraB }),
            now,
            error: null,
          });
          p.compareDone++;
        }
      }
      this.save(p, 'analysing');
    })();
  }

  private pairBook(f: FactRow | undefined, id: number): PairBook {
    return { calibreId: id, kind: f?.kind ?? 'full', chars: f?.chars ?? 0 };
  }

  private classify(
    pair: { a_id: number; b_id: number },
    m: { aInB: number; bInA: number; extraA: unknown; extraB: unknown },
    facts: Map<number, FactRow>,
    s: ReturnType<typeof getSettings>['duplicates'],
  ) {
    return classifyPair(
      this.pairBook(facts.get(pair.a_id), pair.a_id),
      this.pairBook(facts.get(pair.b_id), pair.b_id),
      m as Parameters<typeof classifyPair>[2],
      this.lang.pairSettings(s),
      this.lang.pairOptions,
    );
  }

  /**
   * P2: a book that holds two or more books that share nothing is an omnibus. Read by key a
   * page at a time (the text pairs and the kinds and lengths of the books); the kinds it finds
   * and their pairs' classes are written in one transaction (a few dozen rows), after `check`.
   */
  private async findOmnibusByTextAsync(
    p: Stage3Progress,
    sl: Slicer,
    check: () => void = () => this.assertCurrent(p.analysisId),
  ): Promise<void> {
    const s = this.lang.pairSettings(getSettings(this.deps.cleanup).duplicates);
    const facts = await this.factsAsync(p.libraryId, sl, 'calibre_id, kind, chars');
    type OmniRow = Pick<
      PairRow,
      'id' | 'a_id' | 'b_id' | 'a_in_b' | 'b_in_a' | 'est_a_in_b' | 'est_b_in_a' | 'spread_json'
    >;
    const page = this.deps.cleanup.prepare(
      `SELECT id, a_id, b_id, a_in_b, b_in_a, est_a_in_b, est_b_in_a, spread_json
       FROM content_pairs WHERE analysis_id = ? AND (a_id, b_id) > (?, ?)
         AND source NOT IN ('image_only', 'pictures') ORDER BY a_id, b_id LIMIT ?`,
    );
    const pairs = await allPages<OmniRow>(
      sl,
      (limit, last) =>
        page.all(
          p.analysisId,
          last?.a_id ?? Number.MIN_SAFE_INTEGER,
          last?.b_id ?? Number.MIN_SAFE_INTEGER,
          limit,
        ) as OmniRow[],
    );
    const overlapping = new Set<string>();
    const holds = new Map<number, number[]>();
    for (const x of pairs) {
      await sl.maybeTurn();
      const most = Math.max(x.a_in_b ?? x.est_a_in_b ?? 0, x.b_in_a ?? x.est_b_in_a ?? 0);
      if (most >= s.reviewFloor) overlapping.add(`${x.a_id}:${x.b_id}`);
      if (x.a_in_b === null || x.b_in_a === null) continue;
      // A held by B: A's text is (almost) all in B, but B's not all in A.
      if (x.a_in_b >= s.superset && x.b_in_a < s.bothWays)
        holds.set(x.b_id, [...(holds.get(x.b_id) ?? []), x.a_id]);
      if (x.b_in_a >= s.superset && x.a_in_b < s.bothWays)
        holds.set(x.a_id, [...(holds.get(x.a_id) ?? []), x.b_id]);
    }
    const overlap = (x: number, y: number) =>
      overlapping.has(`${Math.min(x, y)}:${Math.max(x, y)}`);
    const changed: number[] = [];
    for (const [container, held] of holds) {
      await sl.maybeTurn();
      const f = facts.get(container);
      if (!f || f.kind === 'omnibus' || f.kind === 'sample' || f.kind === 'bonus') continue;
      const heldBooks = held.map((id) => this.pairBook(facts.get(id), id));
      if (omnibusByText(heldBooks, overlap, this.lang.minOmnibusUnits)) changed.push(container);
    }
    if (changed.length === 0) return;
    const setKind = this.deps.cleanup.prepare(
      `UPDATE text_facts SET kind = 'omnibus', kind_by = 'text',
         kind_marker = 'holds several books' WHERE library_id = ? AND calibre_id = ?`,
    );
    const update = this.deps.cleanup.prepare(
      `UPDATE content_pairs SET class = ?, rule = ?, reason = ?, container = ? WHERE id = ?`,
    );
    // The facts as the kinds just written leave them (only those books' kinds change).
    const now = new Map(facts);
    for (const id of changed) {
      const f = facts.get(id);
      if (f) now.set(id, { ...f, kind: 'omnibus' });
    }
    // The pairs' classes a slice at a time, then the kinds in one transaction: a restart before
    // the kinds are written finds the same omnibus files again (their kinds unchanged) and
    // writes the same classes.
    const ids = new Set(changed);
    const writes = new SlicedWrites(this.deps.cleanup, sl, check);
    for (const x of pairs) {
      await writes.maybeFlush();
      if (!ids.has(x.a_id) && !ids.has(x.b_id)) continue;
      if (x.a_in_b === null || x.b_in_a === null) continue;
      const spread = x.spread_json
        ? (JSON.parse(x.spread_json) as { a: unknown; b: unknown })
        : null;
      const v = this.classify(
        x,
        { aInB: x.a_in_b, bInA: x.b_in_a, extraA: spread?.a ?? null, extraB: spread?.b ?? null },
        now,
        s,
      );
      writes.add(() => update.run(v.cls, v.rule, v.reason, v.container ?? null, x.id));
    }
    writes.flush();
    check();
    this.deps.cleanup.transaction(() => {
      for (const id of changed) setKind.run(p.libraryId, id);
    })();
    p.omnibusByText = changed.length;
    this.deps.log?.(`Cleanup stage 3: ${changed.length} omnibus files found by their text`);
  }

  // ---- quality ----

  /**
   * Books whose best-copy facts are needed: both sides of duplicate pairs and of pairs decided as
   * a removal (either order of the pair); with qualityMissingOnly, those without facts yet. Read a
   * page at a time (2026-11-29: as one query 1.4 s on the NAS, twice in a row after a
   * reclassify): the same ids in the same order.
   */
  private async qualityBooksAsync(p: Stage3Progress, sl: Slicer): Promise<number[]> {
    const db = this.deps.cleanup;
    const removal = new Set(
      (
        db
          .prepare(
            `SELECT a_uuid, b_uuid FROM pair_decisions WHERE library_id = ?
               AND decision IN ('remove_a', 'remove_b')`,
          )
          .all(p.libraryId) as { a_uuid: string; b_uuid: string }[]
      ).map((d) => `${d.a_uuid}|${d.b_uuid}`),
    );
    const pairsPage = db.prepare(
      `SELECT a_id, b_id, a_uuid, b_uuid, class FROM content_pairs
       WHERE analysis_id = ? AND (a_id, b_id) > (?, ?) ORDER BY a_id, b_id LIMIT ?`,
    );
    type PairIds = Pick<PairRow, 'a_id' | 'b_id' | 'a_uuid' | 'b_uuid' | 'class'>;
    const ids = new Set<number>();
    await forEachPage<PairIds>(
      sl,
      (limit, last) =>
        pairsPage.all(
          p.analysisId,
          last?.a_id ?? Number.MIN_SAFE_INTEGER,
          last?.b_id ?? Number.MIN_SAFE_INTEGER,
          limit,
        ) as PairIds[],
      (x) => {
        if (
          x.class === 'duplicate' ||
          x.class === 'superset' ||
          removal.has(`${x.a_uuid}|${x.b_uuid}`) ||
          removal.has(`${x.b_uuid}|${x.a_uuid}`)
        ) {
          ids.add(x.a_id);
          ids.add(x.b_id);
        }
      },
    );
    const all = [...ids].sort((x, y) => x - y);
    if (!p.qualityMissingOnly) return all;
    // Manga part D1: a picture book's facts need its colour too (sampled, not re-read).
    const factsPage = db.prepare(
      `SELECT calibre_id, (sha256 IS NOT NULL AND quality_size IS NOT NULL
         AND (image_only = 0 OR instr(COALESCE(images_json, ''), '"chroma"') > 0)) AS has
       FROM text_facts WHERE library_id = ? AND calibre_id > ? ORDER BY calibre_id LIMIT ?`,
    );
    const has = new Set<number>();
    await forEachPage<{ calibre_id: number; has: number }>(
      sl,
      (limit, last) =>
        factsPage.all(p.libraryId, last?.calibre_id ?? Number.MIN_SAFE_INTEGER, limit) as {
          calibre_id: number;
          has: number;
        }[],
      (r) => {
        if (r.has) has.add(r.calibre_id);
      },
    );
    return all.filter((id) => !has.has(id));
  }

  /**
   * The quality phase (best-copy facts: whole-file SHA-256, layout, cover, pictures) for the books
   * of duplicate pairs. The next book starts as soon as one finishes; results are saved in
   * cursor order with the cursor, so a restart resumes where the saved rows end. A step returns
   * after STEP_MS without waiting for the books still being read.
   */
  private async qualityStep(p: Stage3Progress, shouldStop: () => boolean): Promise<Stage3Progress> {
    const settings = getSettings(this.deps.cleanup);
    let pipe = this.qualityPipe;
    if (!pipe || pipe.analysisId !== p.analysisId || pipe.stopped) {
      pipe = this.qualityPipe = await this.openQualityPipe(p);
    }
    p.qualityTotal = pipe.total;
    pipe.limit = Math.max(4, settings.duplicates.textWorkers * 2);
    pipe.setPace(settings.pacing.readMbPerSecond * 1024 * 1024);
    const deadline = Date.now() + TEXT_STEP_MS;
    let lastCommit = Date.now();
    for (;;) {
      if (shouldStop()) pipe.stopped = true;
      pipe.fill();
      const ready = pipe.ready();
      if (
        ready > 0 &&
        (ready >= TEXT_COMMIT_BOOKS ||
          Date.now() - lastCommit >= TEXT_COMMIT_MS ||
          Date.now() >= deadline ||
          pipe.stopped ||
          pipe.launchedAll())
      ) {
        this.commitQuality(p, pipe.take());
        lastCommit = Date.now();
      }
      if (pipe.finished()) {
        this.qualityPipe = null;
        p.phase = 'group';
        return p;
      }
      if (pipe.stopped && pipe.inFlight === 0) {
        this.qualityPipe = null;
        return p;
      }
      if (Date.now() >= deadline) return p;
      await pipe.wait(Math.min(deadline, lastCommit + TEXT_COMMIT_MS) - Date.now());
    }
  }

  private qualityPipe: WorkPipe<QualityDone> | null = null;

  /** A pipeline over the quality books after the saved cursor. */
  private async openQualityPipe(p: Stage3Progress): Promise<WorkPipe<QualityDone>> {
    const books = await this.loadBooksAsync(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    const all = await this.qualityBooksAsync(p, this.slicer());
    const ids = all.filter((id) => id > p.qualityCursor);
    const facts = await this.factsAsync(p.libraryId, this.slicer());
    const pipe = new WorkPipe<QualityDone>(p.analysisId, all.length, ids);
    type Q = QualityDone;
    const one = async (id: number): Promise<Q | null> => {
      if (pipe.stopped) return null;
      const book = books.get(id);
      const f = facts.get(id);
      if (!book || !f) return { id, row: null };
      const file = resolveInside(libDir, book.filePath);
      const st = await statFile(file).catch(() => null);
      if (!st) return { id, row: { id, error: 'The file is gone' } };
      const mtime = Math.round(st.mtimeMs);
      const current = f.quality_size === st.size && f.quality_mtime_ms === mtime;
      const kept = current && f.images_json ? (JSON.parse(f.images_json) as ImageFact[]) : null;
      // Manga part D1: a picture book in a pair needs its colour (read from sampled pages when
      // its facts were read before the colour measure: not the whole file again).
      const colourKnown =
        f.image_only !== 1 || (kept !== null && kept.some((i) => typeof i.chroma === 'number'));
      if (current && f.sha256 && colourKnown) {
        return { id, row: null };
      }
      const started = Date.now();
      try {
        const counted = { bytes: 0 };
        const meta = await readFileMetadata(file, {
          text: false,
          cover: true,
          layout: true,
          counted,
        });
        const hashed =
          current && f.sha256
            ? { sha256: f.sha256 }
            : await hashSourceFile(file, pipe.pacerFor(), () => pipe.stopped);
        if (!hashed) return null;
        const entries = (meta.layout?.images ?? []).map((i) => i.entry);
        const images = !kept
          ? await epubImageFacts(file, entries, counted)
          : colourKnown
            ? kept
            : await sampleChroma(file, entries, kept, counted);
        await pipe.pace(counted.bytes);
        return {
          id,
          row: {
            id,
            size: st.size,
            mtime,
            sha: hashed.sha256,
            vertical:
              meta.layout?.vertical === null || meta.layout?.vertical === undefined
                ? null
                : meta.layout.vertical
                  ? 1
                  : 0,
            cover: meta.cover ? Math.max(meta.cover.width, meta.cover.height) : null,
            images: JSON.stringify(images),
            ms: Date.now() - started,
            error: null,
          },
        };
      } catch (err) {
        return { id, row: { id, error: (err as Error).message.slice(0, 500) } };
      }
    };
    pipe.run = one;
    return pipe;
  }

  /** Saves quality facts (in cursor order) with the cursor and the progress. */
  private commitQuality(p: Stage3Progress, done: QualityDone[]): void {
    if (done.length === 0) return;
    const put = this.deps.cleanup.prepare(
      `UPDATE text_facts SET quality_size = @size, quality_mtime_ms = @mtime, sha256 = @sha,
         vertical = @vertical, cover_side = @cover, images_json = @images, quality_ms = @ms,
         quality_at = @now, quality_error = NULL WHERE library_id = @lib AND calibre_id = @id`,
    );
    const fail = this.deps.cleanup.prepare(
      `UPDATE text_facts SET quality_error = ?, quality_at = ? WHERE library_id = ? AND calibre_id = ?`,
    );
    const now = Date.now();
    this.deps.cleanup.transaction(() => {
      for (const d of done) {
        if (d.row && d.row.error) {
          fail.run(d.row.error, now, p.libraryId, d.id);
          p.qualityErrors++;
        } else if (d.row) {
          put.run({ ...d.row, now, lib: p.libraryId });
        }
        p.qualityDone++;
        p.qualityCursor = d.id;
      }
      this.save(p, 'analysing');
    })();
  }

  // ---- group ----

  private qualityOf(f: FactRow, book: Stage3Book, customTags: string[]): QualityFacts {
    return {
      calibreId: f.calibre_id,
      chars: f.chars ?? 0,
      images: f.images_json ? (JSON.parse(f.images_json) as ImageFact[]) : [],
      ruby: f.ruby ?? 0,
      tocEntries: f.toc_entries ?? 0,
      vertical: f.vertical === null ? null : f.vertical === 1,
      coverSide: f.cover_side,
      customTags: book.tags.filter((t) => isCustomTag(t, customTags)).length,
      addedAt: book.timestamp,
    };
  }

  /**
   * The copy choice: the better copy of each pair, the sets, the proposals (removals) and the
   * gate. In slices (2026-11-29: one synchronous call held the server 16-22 s on the NAS): reads
   * by key a page at a time, the pairs' choices written one transaction per slice, the proposals
   * the same. The phase stays "group" until the last transaction, which also writes what the
   * choice took out of the sets (a name too long) and saves the finished progress, so a restart
   * mid-way does the whole step again from the same rows with the same result (the pairs'
   * choices it wrote are what it writes again; the proposals it added are replaced). A decision
   * made while it runs (on the page or by the review) makes it start again.
   */
  private async groupStep(p: Stage3Progress): Promise<Stage3Progress> {
    const db = this.deps.cleanup;
    const sl = this.slicer();
    const startedAt = Date.now();
    const check = () => this.assertCurrent(p.analysisId);
    // A step stopped after its marks (a restart): those pairs back as they were, first.
    if (p.groupMarks?.length) {
      const marked = p.groupMarks;
      check();
      const restore = db.prepare(
        'UPDATE content_pairs SET class = ?, rule = ?, reason = ? WHERE id = ?',
      );
      db.transaction(() => {
        for (const m of marked) restore.run(m.class, m.rule, m.reason, m.id);
        delete p.groupMarks;
        this.save(p, 'analysing');
      })();
    }
    const decisionsStamp = () =>
      JSON.stringify(
        db
          .prepare(
            `SELECT COUNT(*) AS n, COALESCE(SUM(decided_at), 0) AS s,
                    COALESCE(MAX(decided_at), 0) AS m FROM pair_decisions WHERE library_id = ?`,
          )
          .get(p.libraryId),
      );
    const stamp = decisionsStamp();
    const settings = getSettings(db);
    sl.part('books');
    const books = await this.loadBooksAsync(p.libraryId, sl);
    sl.part('facts');
    const facts = await this.factsAsync(p.libraryId, sl);
    sl.part('decisions');
    const decisions = new Map(
      (
        db
          .prepare(
            'SELECT a_uuid, b_uuid, decision, decided_by, note FROM pair_decisions WHERE library_id = ?',
          )
          .all(p.libraryId) as {
          a_uuid: string;
          b_uuid: string;
          decision: string;
          decided_by: string;
          note: string | null;
        }[]
      ).map((d) => [`${d.a_uuid}|${d.b_uuid}`, d.decision]),
    );
    const decidedBy = new Map(
      (
        db
          .prepare(
            'SELECT a_uuid, b_uuid, decided_by, note FROM pair_decisions WHERE library_id = ?',
          )
          .all(p.libraryId) as {
          a_uuid: string;
          b_uuid: string;
          decided_by: string;
          note: string | null;
        }[]
      ).flatMap((d) => {
        const v = { by: d.decided_by, note: d.note };
        return [
          [`${d.a_uuid}|${d.b_uuid}`, v],
          [`${d.b_uuid}|${d.a_uuid}`, v],
        ] as [string, { by: string; note: string | null }][];
      }),
    );
    const decisionOf = (x: PairRow): string | null => {
      const direct = decisions.get(`${x.a_uuid}|${x.b_uuid}`);
      if (direct) return direct;
      const flipped = decisions.get(`${x.b_uuid}|${x.a_uuid}`);
      if (flipped === 'remove_a') return 'remove_b';
      if (flipped === 'remove_b') return 'remove_a';
      return flipped ?? null;
    };

    const updateBest = db.prepare(
      `UPDATE content_pairs SET best_json = ?, keep_id = ?, class = ?, rule = ?, reason = ? WHERE id = ?`,
    );
    const edges: SetEdge[] = [];
    const pairOf = new Map<string, PairRow>();
    const userDecided = new Map<string, { by: string; note: string | null }>();
    const opts = {
      imageMatchDistance: settings.duplicates.imageMatchDistance,
      coverLargerPercent: settings.covers.largerPercent,
    };
    // A copy no longer in Calibre (removed by an earlier batch, or by hand) leaves nothing to
    // decide in its pairs: they stay out of the sets. As a "can't compare" pair, it made every
    // set it was in look undecided after the removals (79 became 7,953 in the 2026-11-17
    // rehearsal, nothing more removed).
    const present = (id: number, uuid: string) => books.get(id)?.uuid === uuid;
    const colourMemo = new Map<number, number | null>();
    // The pairs by (a_id, b_id), a page at a time. Their order changes nothing: each pair's
    // choice is its own, and the sets (decideSets) are the same for edges in any order (one
    // pair per two books).
    const pairsPage = db.prepare(
      `SELECT * FROM content_pairs WHERE analysis_id = ? AND (a_id, b_id) > (?, ?)
       ORDER BY a_id, b_id LIMIT ?`,
    );
    sl.part('choices');
    const choices = new SlicedWrites(db, sl, check);
    await forEachPage<PairRow>(
      sl,
      (limit, last) =>
        pairsPage.all(
          p.analysisId,
          last?.a_id ?? Number.MIN_SAFE_INTEGER,
          last?.b_id ?? Number.MIN_SAFE_INTEGER,
          limit,
        ) as PairRow[],
      async (x) => {
        await choices.maybeFlush();
        if (!present(x.a_id, x.a_uuid) || !present(x.b_id, x.b_uuid)) return;
        const decision = decisionOf(x);
        const key = `${x.a_id}:${x.b_id}`;
        pairOf.set(key, x);
        if (decision === 'keep_both') {
          const by = decidedBy.get(`${x.a_uuid}|${x.b_uuid}`);
          const best = x.best_json;
          choices.add(() =>
            updateBest.run(
              best,
              null,
              'keep_both',
              by?.by === 'claude' ? 'review' : 'user',
              by?.by === 'claude'
                ? `Kept both in the review: ${by?.note ?? ''}`
                : 'You chose to keep both copies',
              x.id,
            ),
          );
          x.class = 'keep_both';
          return;
        }
        if (decision === 'remove_a' || decision === 'remove_b') {
          const keep = decision === 'remove_a' ? x.b_id : x.a_id;
          const row = [x.best_json, keep, x.class ?? 'review', x.rule, x.reason, x.id] as const;
          choices.add(() => updateBest.run(...row));
          edges.push({ a: x.a_id, b: x.b_id, keep });
          userDecided.set(
            key,
            decidedBy.get(`${x.a_uuid}|${x.b_uuid}`) ?? { by: 'you', note: null },
          );
          return;
        }
        if (x.class !== 'duplicate' && x.class !== 'superset') return;
        if (x.source === 'pictures') {
          // Manga part D1: decided from the pages, the colour read by the quality step.
          const d = this.pictureDecision(x, facts, books, settings.customTags, colourMemo);
          x.class = d.cls as PairClass;
          x.rule = d.rule;
          x.reason = d.reason;
          x.best_json = JSON.stringify(d.best);
          x.keep_id = d.keep;
          const row = [x.best_json, d.keep, d.cls, d.rule, d.reason, x.id] as const;
          choices.add(() => updateBest.run(...row));
          if (d.cls === 'duplicate') edges.push({ a: x.a_id, b: x.b_id, keep: d.keep });
          return;
        }
        const fa = facts.get(x.a_id);
        const fb = facts.get(x.b_id);
        const ba = books.get(x.a_id);
        const bb = books.get(x.b_id);
        if (
          !fa ||
          !fb ||
          !ba ||
          !bb ||
          fa.quality_error ||
          fb.quality_error ||
          !fa.sha256 ||
          !fb.sha256
        ) {
          const best = {
            keep: null,
            by: 'tradeoff',
            measures: [],
            reason: "A copy's pictures couldn't be read",
          };
          const row = [JSON.stringify(best), null, x.class, x.rule, x.reason, x.id] as const;
          choices.add(() => updateBest.run(...row));
          edges.push({ a: x.a_id, b: x.b_id, keep: null });
          return;
        }
        const best: BestCopy = bestCopy(
          this.qualityOf(fa, ba, settings.customTags),
          this.qualityOf(fb, bb, settings.customTags),
          { ...opts, superset: x.class === 'superset' ? (x.container ?? undefined) : undefined },
        );
        const keep = best.keep === 'a' ? x.a_id : best.keep === 'b' ? x.b_id : null;
        x.best_json = JSON.stringify(best);
        if (best.edition) {
          x.class = 'keep_both';
          const kept = [
            x.best_json,
            null,
            'keep_both',
            'other_edition',
            best.reason,
            x.id,
          ] as const;
          choices.add(() => updateBest.run(...kept));
          return;
        }
        const row = [x.best_json, keep, x.class, x.rule, x.reason, x.id] as const;
        choices.add(() => updateBest.run(...row));
        // The removals below carry this comparison in their evidence.
        x.keep_id = keep;
        edges.push({ a: x.a_id, b: x.b_id, keep });
      },
      choices,
    );
    choices.flush();
    await sl.maybeTurn();

    sl.part('sets');
    const sets = decideSets(edges);
    await sl.maybeTurn();
    // findCalibreSource's query, prepared once and asked once per book (manga part D1: it
    // compiled the statement on every call, twice per book: 1.9 s of a 3.5 s step for
    // manga-library's 1,319 removals on the PC). The same rows.
    const sourceOf = this.deps.main.prepare(
      `SELECT book_id FROM book_sources WHERE library_id = ? AND kind = 'calibre' AND calibre_uuid = ?`,
    );
    const readerOf = new Map<string, string | undefined>();
    const readerBook = (uuid: string) => {
      if (!readerOf.has(uuid))
        readerOf.set(
          uuid,
          (sourceOf.get(p.libraryId, uuid) as { book_id: string } | undefined)?.book_id,
        );
      return readerOf.get(uuid);
    };
    sl.part('reader books');
    const allReader: string[] = [];
    for (const set of sets) {
      await sl.maybeTurn();
      for (const id of set.members) {
        const b = books.get(id);
        const rb = b ? readerBook(b.uuid) : undefined;
        if (rb) allReader.push(rb);
      }
    }
    // booksWithReaderData a chunk of books at a time: the same books (each is looked up alone).
    const withData = new Set<string>();
    const readerIds = [...new Set(allReader)];
    for (let i = 0; i < readerIds.length; i += READER_DATA_CHUNK) {
      await sl.maybeTurn();
      for (const id of booksWithReaderData(
        this.deps.main,
        readerIds.slice(i, i + READER_DATA_CHUNK),
      ))
        withData.add(id);
    }
    // The copies a batch holds or held (stage 1 or 3, queued, applied, undone or kept) and the
    // copies an Undo brought back: never proposed again. One stage and state at a time by the
    // counts index (2026-11-29: as one UNION, SQLite walked every proposal of the library by
    // proposed_changes_book, 9.7 s on the NAS), a turn between; the same set.
    sl.part('active');
    const active = new Set<string>();
    const heldBy = db.prepare(
      `SELECT calibre_uuid AS uuid FROM proposed_changes INDEXED BY proposed_changes_counts
       WHERE stage = ? AND library_id = ? AND state = ?`,
    );
    for (const stage of [1, 3])
      for (const state of ['queued', 'applied', 'undone', 'kept']) {
        await sl.maybeTurn();
        for (const r of heldBy.all(stage, p.libraryId, state) as { uuid: string }[])
          active.add(r.uuid);
      }
    await sl.maybeTurn();
    for (const r of db
      .prepare(
        `SELECT restored_uuid AS uuid FROM undo_records
         WHERE library_id = ? AND restored_uuid IS NOT NULL`,
      )
      .all(p.libraryId) as { uuid: string }[])
      active.add(r.uuid);
    await sl.maybeTurn();
    const insert = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
         new_json, source, evidence_json, class, state, decided_by, decided_at, analysis_id,
         created_at, updated_at)
       VALUES (3, @lib, @id, @uuid, 'book', '"present"', '"removed"', 'stage3:text', @evidence,
         'auto', 'proposed', @by, @decidedAt, @analysis, @now, @now)`,
    );
    const markPair = db.prepare(
      `UPDATE content_pairs SET class = 'review', rule = ?, reason = ? WHERE id = ?`,
    );
    const setSource = db.prepare(`UPDATE proposed_changes SET source = ? WHERE id = ?`);
    let toRemove = 0;
    let setsWithoutKeeper = 0;
    let removedWithData = 0;
    let bothWithData = 0;
    let tagsCopied = 0;
    const now = Date.now();
    sl.part('replace proposals');
    check();
    db.transaction(() => {
      db.prepare(
        `DELETE FROM proposed_changes WHERE stage = 3 AND library_id = ?
           AND state IN ('proposed', 'skipped') AND id NOT IN (SELECT change_id FROM batch_items)`,
      ).run(p.libraryId);
      db.prepare(
        `UPDATE proposed_changes SET state = 'skipped', review_reason = 'Replaced by a new analysis',
           updated_at = ? WHERE stage = 3 AND library_id = ? AND state = 'proposed'`,
      ).run(now, p.libraryId);
    })();
    await sl.maybeTurn();
    // Pairs a removal can't go through (a name too long): marked in the last transaction, so a
    // restart before it finds every pair as this step found it.
    const marks: { rule: string; reason: string; id: number }[] = [];
    sl.part('proposals');
    const proposals = new SlicedWrites(db, sl, check);
    for (const set of sets) {
      await proposals.maybeFlush();
      if (set.keeper === null) setsWithoutKeeper++;
      for (const { id, keep: keepId } of set.removals) {
        const keep = books.get(keepId);
        const keepFacts = facts.get(keepId);
        const copy = books.get(id);
        const copyFacts = facts.get(id);
        if (!keep || !keepFacts || !copy || !copyFacts || active.has(copy.uuid)) continue;
        const keptReader = readerBook(keep.uuid);
        const keptHasData = keptReader ? withData.has(keptReader) : false;
        const key = `${Math.min(id, keepId)}:${Math.max(id, keepId)}`;
        const pair = pairOf.get(key)!;
        const removedReader = readerBook(copy.uuid);
        const removedHasData = removedReader ? withData.has(removedReader) : false;
        const evidence = {
          sha256: copyFacts.sha256,
          size: copyFacts.quality_size ?? copyFacts.size,
          setSize: set.members.length,
          rule: 'stage3',
          title: copy.title,
          kept: {
            calibreId: keep.calibreId,
            uuid: keep.uuid,
            title: keep.title,
            firstAuthor: keep.firstAuthor,
            tags: keep.tags,
            formats: keep.formats,
            addedAt: keep.timestamp,
            lastModified: keep.lastModified,
            readerData: keptHasData,
            sha256: keepFacts.sha256,
            filePath: keep.filePath,
            size: keepFacts.quality_size ?? keepFacts.size,
            mtimeMs: keepFacts.quality_mtime_ms ?? keepFacts.mtime_ms,
            chars: keepFacts.chars,
            kind: keepFacts.kind,
          },
          removed: {
            calibreId: copy.calibreId,
            uuid: copy.uuid,
            title: copy.title,
            tags: copy.tags,
            customTags: copy.tags.filter((t) => isCustomTag(t, settings.customTags)),
            formats: copy.formats,
            extraFormats: copy.formats.filter((f) => !keep.formats.includes(f)),
            addedAt: copy.timestamp,
            lastModified: copy.lastModified,
            filePath: copy.filePath,
            readerData: removedHasData,
            size: copyFacts.quality_size ?? copyFacts.size,
            mtimeMs: copyFacts.quality_mtime_ms ?? copyFacts.mtime_ms,
            chars: copyFacts.chars,
            kind: copyFacts.kind,
          },
          stage3: {
            pairId: pair.id,
            /** 'pictures': found by the pages (manga part D1); the shares are of pages. */
            basis: pair.source === 'pictures' ? 'pictures' : 'text',
            class: pair.class,
            rule: pair.rule,
            reason: pair.reason,
            /** Share of the removed copy's text found in the kept one, and the other way. */
            removedInKept: pair.a_id === id ? pair.a_in_b : pair.b_in_a,
            keptInRemoved: pair.a_id === id ? pair.b_in_a : pair.a_in_b,
            best: pair.best_json ? (JSON.parse(pair.best_json) as BestCopy) : null,
            byUser: userDecided.get(key)?.by === 'you',
            /** Decided in the review: who ('you' on the page, 'claude') and the reason. */
            decidedBy: userDecided.get(key)?.by ?? null,
            decisionNote: userDecided.get(key)?.note ?? null,
          },
        };
        // P7: copying tags writes the kept copy, which renames its folder (every write
        // renames): a name the disk would refuse goes to review instead.
        const copied = tagsToCopy(
          evidence as unknown as Parameters<typeof tagsToCopy>[0],
          settings.customTags,
        );
        if (copied.length > 0) {
          const bytes = calibreNameBytes(keep.calibreId, keep.title, keep.firstAuthor);
          if (bytes > NAME_MAX_BYTES) {
            marks.push({
              rule: 'name_too_long',
              reason: `Your tags would go to the copy that stays, but its folder name would be too long for Calibre's library (${bytes} bytes; the disk takes ${NAME_MAX_BYTES})`,
              id: pair.id,
            });
            continue;
          }
          tagsCopied++;
        }
        if (removedHasData && keptHasData) bothWithData++;
        else if (removedHasData) removedWithData++;
        toRemove++;
        const row = {
          lib: p.libraryId,
          id: copy.calibreId,
          uuid: copy.uuid,
          evidence: JSON.stringify(evidence),
          by: userDecided.has(key)
            ? userDecided.get(key)?.by === 'claude'
              ? 'claude'
              : 'user'
            : null,
          decidedAt: userDecided.has(key) ? now : null,
          analysis: p.analysisId,
          now,
        };
        const pictures = pair.source === 'pictures';
        proposals.add(() => {
          const added = insert.run(row);
          // Manga part D1: a copy found by its pages (the shares are of pages, not text).
          if (pictures) setSource.run('stage3:pictures', added.lastInsertRowid);
        });
      }
    }
    proposals.flush();
    await sl.maybeTurn();

    // A decision made meanwhile: the whole choice again from the progress as saved now (the
    // review's decisions also ask for a reclassify there).
    if (decisionsStamp() !== stamp) {
      this.deps.log?.('Cleanup stage 3: a pair was decided while the copies were chosen; again');
      const fresh = this.progress();
      if (fresh && fresh.analysisId === p.analysisId) return { ...fresh, phase: 'group' };
      return p;
    }

    // The marks, saved with what they replace: until the step is done, a restart puts those
    // pairs back as they were (start of groupStep), so it finds every pair as this run did.
    sl.part('marks');
    check();
    db.transaction(() => {
      const was = db.prepare('SELECT class, rule, reason FROM content_pairs WHERE id = ?');
      const before: NonNullable<Stage3Progress['groupMarks']> = [];
      for (const m of marks) {
        const r = was.get(m.id) as {
          class: string | null;
          rule: string | null;
          reason: string | null;
        };
        before.push({ id: m.id, class: r.class, rule: r.rule, reason: r.reason });
        markPair.run(m.rule, m.reason, m.id);
      }
      if (before.length > 0) this.save({ ...p, groupMarks: before }, 'analysing');
    })();
    await sl.maybeTurn();

    // The counts and the gate from what the step leaves, read a page at a time.
    sl.part('classes');
    p.classes = await this.classCountsAsync(p.analysisId, sl);
    p.sets = sets.length;
    p.setsWithoutKeeper = setsWithoutKeeper;
    p.toRemove = toRemove;
    sl.part('review');
    p.review = await this.reviewCountAsync(p.analysisId, sl);
    p.removedWithData = removedWithData;
    p.bothWithData = bothWithData;
    p.tagsCopied = tagsCopied;
    await sl.maybeTurn();
    sl.part('gate');
    p.gate = await this.evaluateGate(p, facts, sl);
    await sl.maybeTurn();
    sl.part('finish');
    check();
    p.phase = 'done';
    p.finishedAt = Date.now();
    delete p.groupMarks;
    this.save(p, 'ready');
    this.deps.log?.(
      `Cleanup stage 3: analysis done: ${toRemove} copies to remove, ${p.review} pairs to review, gate ${p.gate?.passed ? 'passed' : 'not passed'} (copies chosen in ${Math.round((Date.now() - startedAt) / 1000)} s, ${sl.summary()})`,
    );
    return p;
  }

  /**
   * Pairs waiting for a decision: review, image-only, and duplicates without a clear better
   * copy, without the pairs already decided (on the page or in the review): a removal decided
   * keeps its class "review" with the copy to keep set.
   */
  reviewCount(analysisId: string): number {
    return (
      this.deps.cleanup
        .prepare(
          `SELECT COUNT(*) AS n FROM content_pairs p WHERE p.analysis_id = ?
             AND ${STAGE3_WAITING_SQL}`,
        )
        .get(analysisId) as { n: number }
    ).n;
  }

  /**
   * reviewCount a page of pairs at a time (by (a_id, b_id)), with the same test on each page's
   * pairs (2026-11-29: as one query, 3.1 s on the NAS). The same count.
   */
  private async reviewCountAsync(analysisId: string, sl: Slicer): Promise<number> {
    const page = this.deps.cleanup.prepare(
      `SELECT id, a_id, b_id FROM content_pairs WHERE analysis_id = ? AND (a_id, b_id) > (?, ?)
       ORDER BY a_id, b_id LIMIT ?`,
    );
    const waiting = this.deps.cleanup.prepare(
      `SELECT COUNT(*) AS n FROM content_pairs p
       WHERE p.id IN (SELECT value FROM json_each(?)) AND ${STAGE3_WAITING_SQL}`,
    );
    let n = 0;
    type Row = { id: number; a_id: number; b_id: number };
    await forEachPage<Row>(
      sl,
      (limit, last) => {
        const rows = page.all(
          analysisId,
          last?.a_id ?? Number.MIN_SAFE_INTEGER,
          last?.b_id ?? Number.MIN_SAFE_INTEGER,
          limit,
        ) as Row[];
        if (rows.length > 0)
          n += (waiting.get(JSON.stringify(rows.map((r) => r.id))) as { n: number }).n;
        return rows;
      },
      () => {},
    );
    return n;
  }

  /** The pairs by class (an error or no class yet named so), a page at a time; in class order. */
  private async classCountsAsync(analysisId: string, sl: Slicer): Promise<Record<string, number>> {
    const page = this.deps.cleanup.prepare(
      `SELECT a_id, b_id, COALESCE(class, CASE WHEN error IS NOT NULL THEN 'error' ELSE 'pending' END) AS c
       FROM content_pairs WHERE analysis_id = ? AND (a_id, b_id) > (?, ?)
       ORDER BY a_id, b_id LIMIT ?`,
    );
    const counts = new Map<string, number>();
    type Row = { a_id: number; b_id: number; c: string };
    await forEachPage<Row>(
      sl,
      (limit, last) =>
        page.all(
          analysisId,
          last?.a_id ?? Number.MIN_SAFE_INTEGER,
          last?.b_id ?? Number.MIN_SAFE_INTEGER,
          limit,
        ) as Row[],
      (r) => {
        counts.set(r.c, (counts.get(r.c) ?? 0) + 1);
      },
    );
    // GROUP BY's order (the classes as text, byte by byte), as the saved progress had it.
    const out: Record<string, number> = {};
    for (const c of [...counts.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)))
      out[c] = counts.get(c)!;
    return out;
  }

  // ---- gate ----

  labeledFile(): string | null {
    const s = getSettings(this.deps.cleanup);
    if (s.gate.labeledBooksFile) return s.gate.labeledBooksFile;
    return this.deps.dbDir
      ? path.join(this.deps.dbDir, 'cleanup', 'reference-sample', 'gold800.json')
      : null;
  }

  /**
   * The gate on the analysis as saved; `facts` = the library's text facts when already read.
   * With `sl`, a turn between its parts (about 400 ms in all on the NAS).
   */
  async evaluateGate(
    p: Stage3Progress,
    facts = this.facts(p.libraryId),
    sl?: Slicer,
  ): Promise<Stage3Gate> {
    if (this.lang.labels === 'sha256') return this.evaluateGateEn(p, facts, sl);
    const problems: string[] = [];
    const { duplicates: s, gate: gates } = getSettings(this.deps.cleanup);
    const gate: Stage3Gate = {
      checkedAt: Date.now(),
      passed: false,
      problems,
      pairs: null,
      spread: null,
      kinds: null,
      textLength: null,
    };

    // 1. The measured pairs.
    const file = this.gateFile();
    const loaded = file
      ? loadGatePairs(file)
      : { pairs: null, error: 'No file for the measured pairs is set', missing: true };
    if (!loaded.pairs) {
      if (!usualFileMissing(loaded, gates.duplicatePairsFile))
        problems.push(`The measured duplicate pairs: ${loaded.error}`);
    } else {
      const rows = this.deps.cleanup.prepare(
        'SELECT * FROM content_pairs WHERE analysis_id = ? AND a_id = ? AND b_id = ?',
      );
      const results: GatePairResult[] = [];
      let same = 0;
      // The labeled books are the primary library's; each counts where it is now (manga part
      // D1: looked up by id in another library, they met unrelated books).
      const map = this.labeledIds(
        p.libraryId,
        loaded.pairs.flatMap((g) => [g.a, g.b]),
      );
      for (const g of loaded.pairs) {
        const ga = map.get(g.a) ?? -1;
        const gb = map.get(g.b) ?? -2;
        if (ga === gb) {
          same++;
          continue;
        }
        const swap = ga > gb;
        const [x, y] = swap ? [gb, ga] : [ga, gb];
        const row = rows.get(p.analysisId, x, y) as PairRow | undefined;
        let got: string | null = null;
        let ours: { aInB: number; bInA: number } | null = null;
        let note: string | null = null;
        if (!row) note = NOT_IN_LIBRARY;
        else if (row.error) note = row.error;
        else if (row.class === 'never' && row.a_in_b === null) got = 'never';
        else if (row.a_in_b !== null && row.b_in_a !== null) {
          // The class before the spread check, from our numbers and our kinds.
          const base = this.classify(
            row,
            { aInB: row.a_in_b, bInA: row.b_in_a, extraA: null, extraB: null },
            facts,
            s,
          );
          got = base.cls;
          ours = swap
            ? { aInB: row.b_in_a, bInA: row.a_in_b }
            : { aInB: row.a_in_b, bInA: row.b_in_a };
        } else note = 'Not measured';
        results.push({
          key: g.key,
          group: g.group,
          a: g.a,
          b: g.b,
          expected: g.expected,
          got,
          measured: g.measured,
          ours,
          foundByIndex: row?.source === 'index',
          note,
        });
      }
      // A pair with a copy no longer in the library can't be measured: listed, not failed.
      const gone = results.filter((r) => r.note === NOT_IN_LIBRARY).length;
      const checked = results.length - gone;
      // Compared by outcome: removable (same text, one holds the other), review, or no action
      // (never the same book, different books): "never" and "different" both keep both copies.
      const outcome = (c: string | null) =>
        c === 'duplicate' || c === 'superset'
          ? 'remove'
          : c === 'review'
            ? 'review'
            : c === 'never' || c === 'different'
              ? 'none'
              : c;
      const asMeasured = results.filter(
        (r) => r.got !== null && outcome(r.got) === outcome(r.expected),
      ).length;
      gate.pairs = {
        file: file!,
        total: loaded.pairs.length,
        sameAfterStage1: same,
        notInLibrary: gone,
        checked,
        asMeasured,
        results,
      };
      if (asMeasured < checked) {
        problems.push(`${checked - asMeasured} of ${checked} measured pairs come out differently`);
      }
      const missed = results.filter(
        (r) =>
          (r.expected === 'duplicate' || r.expected === 'superset') &&
          r.got === r.expected &&
          !r.foundByIndex,
      );
      if (missed.length > 0)
        problems.push(`${missed.length} expected duplicates were not found by the index`);

      // 2. The spread anchors.
      const shareOf = (g: (typeof loaded.pairs)[number]): number | null => {
        const ga = map.get(g.a) ?? g.a;
        const gb = map.get(g.b) ?? g.b;
        const [x, y] = ga < gb ? [ga, gb] : [gb, ga];
        const row = rows.get(p.analysisId, x, y) as PairRow | undefined;
        if (!row?.spread_json) return null;
        const sp = JSON.parse(row.spread_json) as {
          a?: { interleavedShare: number };
          b?: { interleavedShare: number };
        };
        return Math.max(sp.a?.interleavedShare ?? 0, sp.b?.interleavedShare ?? 0);
      };
      const spread = loaded.pairs.filter((g) => g.anchor === 'spread').map(shareOf);
      const flat = loaded.pairs.filter((g) => g.anchor === 'not_spread').map(shareOf);
      if (
        spread.length &&
        flat.length &&
        spread.every((x) => x !== null) &&
        flat.every((x) => x !== null)
      ) {
        const lo = Math.min(...(spread as number[]));
        const hi = Math.max(...(flat as number[]));
        gate.spread = {
          ok: lo > hi,
          detail: `Commentary edition ${(100 * lo).toFixed(1)} % extra inside the chapters; editions without: at most ${(100 * hi).toFixed(1)} %`,
        };
        if (!gate.spread.ok)
          problems.push('The spread measure does not separate the inspected editions');
      } else {
        gate.spread = { ok: null, detail: 'The inspected editions were not all measured' };
      }
    }

    await sl?.maybeTurn();
    // 3 and 4. The labeled books.
    const labeled = this.labeledFile();
    type Label = { kind?: string; fmt?: string };
    let gold: Record<string, Label> | null = null;
    let noGold = labeled === null;
    try {
      gold = labeled ? (JSON.parse(readChecked(labeled)) as Record<string, Label>) : null;
    } catch (err) {
      noGold = (err as NodeJS.ErrnoException).code === 'ENOENT';
    }
    if (!gold) {
      if (!usualFileMissing({ missing: noGold }, gates.labeledBooksFile))
        problems.push(`The labeled books: can't read ${labeled ?? '(no file set)'}`);
    } else {
      const missed: { id: number; label: string; got: string }[] = [];
      let guards = 0;
      let imageOnly = 0;
      const imageOnlyMissed: number[] = [];
      let compared = 0;
      let equal = 0;
      const differing: { id: number; ours: number; reader: number }[] = [];
      const labeledMap = this.labeledIds(p.libraryId, Object.keys(gold).map(Number));
      for (const [key, label] of Object.entries(gold)) {
        const id = labeledMap.get(Number(key));
        if (id === undefined) continue;
        const f = facts.get(id);
        if (!f || f.error) continue;
        const want = label.kind === 'special edition' ? 'special' : label.kind;
        if (want === 'sample' || want === 'bonus' || want === 'omnibus') {
          guards++;
          if (f.kind !== want) missed.push({ id, label: want, got: f.kind ?? 'none' });
        }
        if (label.fmt === 'image-only') {
          imageOnly++;
          if (f.image_only !== 1) imageOnlyMissed.push(id);
        }
        if (f.reader_chars !== null && f.chars !== null) {
          compared++;
          if (f.reader_chars === f.chars) equal++;
          else differing.push({ id, ours: f.chars, reader: f.reader_chars });
        }
      }
      gate.kinds = {
        guards,
        recognized: guards - missed.length,
        missed,
        imageOnly,
        imageOnlyRecognized: imageOnly - imageOnlyMissed.length,
        imageOnlyMissed,
      };
      gate.textLength = { compared, equal, differing };
      if (missed.length)
        problems.push(
          `${missed.length} labeled previews, bonus stories or omnibus files not recognized`,
        );
      if (imageOnlyMissed.length)
        problems.push(`${imageOnlyMissed.length} labeled image-only books not recognized`);
      if (differing.length)
        problems.push(
          `${differing.length} labeled books' text length differs from the reader's count`,
        );
    }
    await sl?.maybeTurn();
    // Library-wide: stage 3's text length against the reader's own count of the same file.
    const books = this.loadBooks(p.libraryId);
    let compared = 0;
    let differing = 0;
    for (const f of facts.values()) {
      if (!books.has(f.calibre_id) || f.error || f.reader_chars === null || f.chars === null)
        continue;
      compared++;
      if (f.reader_chars !== f.chars) differing++;
    }
    p.readerCompared = compared;
    p.readerDiffering = differing;
    const alarm = getSettings(this.deps.cleanup).reviewAlarmPercent;
    if (compared > 0 && (100 * differing) / compared > alarm) {
      problems.push(
        `${differing} of ${compared} books' text length differs from the reader's own count (more than ${alarm} %)`,
      );
    }
    await sl?.maybeTurn();
    // 5. Manga part D1: the labeled picture pairs (by UUID: they name manga-library's books).
    gate.pictures = this.pictureGate(p, problems);

    gate.passed = problems.length === 0;
    return gate;
  }

  /**
   * English books part C: the import's record of the file it added a book from: SHA-256 → the
   * book's Calibre id now (through stage 1's and 3's removals to the copy kept).
   */
  private booksBySha(libraryId: string, shas: string[]): Map<string, number> {
    const byUuid = new Map(
      [...this.loadBooks(libraryId).values()].map((b) => [b.uuid, b.calibreId]),
    );
    const removal = this.removalMap(libraryId);
    const find = this.deps.cleanup.prepare(
      `SELECT calibre_uuid, calibre_id FROM calibre_arrival_files INDEXED BY calibre_arrival_files_sha
       WHERE sha256 = ? AND calibre_uuid IS NOT NULL AND outcome IN ('added', 'better')`,
    );
    const out = new Map<string, number>();
    for (const sha of new Set(shas)) {
      for (const r of find.all(sha) as { calibre_uuid: string; calibre_id: number | null }[]) {
        const id = byUuid.get(r.calibre_uuid);
        if (id !== undefined) out.set(sha, id);
        else if (r.calibre_id !== null && removal.has(r.calibre_id) && !out.has(sha))
          out.set(sha, removal.get(r.calibre_id)!);
      }
    }
    return out;
  }

  /** The English labeled pairs (en/stage3-gate.ts) and those with both books in this library. */
  private enLabeledPairs(libraryId: string): {
    file: string | null;
    pairs: EnPairLabel[] | null;
    error: string | null;
    found: (EnPairLabel & { aId: number; bId: number })[];
  } {
    if (this.lang.labels !== 'sha256') return { file: null, pairs: null, error: null, found: [] };
    const file = englishPairsFile(this.labeledFile());
    const loaded = file
      ? loadEnPairs(file)
      : { pairs: null, error: 'No file is set', missing: true };
    if (!loaded.pairs)
      return usualFileMissing(loaded, getSettings(this.deps.cleanup).gate.labeledBooksFile)
        ? { file, pairs: [], error: null, found: [] }
        : { file, pairs: null, error: loaded.error, found: [] };
    const ids = this.booksBySha(
      libraryId,
      loaded.pairs.flatMap((l) => [l.aSha256, l.bSha256]),
    );
    const found = loaded.pairs.flatMap((l) => {
      const aId = ids.get(l.aSha256);
      const bId = ids.get(l.bSha256);
      return aId === undefined || bId === undefined ? [] : [{ ...l, aId, bId }];
    });
    return { file, pairs: loaded.pairs, error: null, found };
  }

  /**
   * English books part C: the gate of an English library, on the English labels (pairs and
   * books named by their files' SHA-256). A labeled pair is checked when both its copies are in
   * the library (the import keeps a same-text copy out, so most copies never meet here); a pair
   * the labels say stays that stage 3 would remove fails the gate, and so does a labeled copy
   * not found as the same text. The kinds and the text length as for Japanese; an omnibus or a
   * special edition its title doesn't name is listed, not failed (it only turns "never" into
   * review: no copy is removed by a kind).
   */
  private async evaluateGateEn(
    p: Stage3Progress,
    facts: Map<number, FactRow>,
    sl?: Slicer,
  ): Promise<Stage3Gate> {
    const problems: string[] = [];
    const gate: Stage3Gate = {
      checkedAt: Date.now(),
      passed: false,
      problems,
      pairs: null,
      spread: null,
      kinds: null,
      textLength: null,
    };
    const labeled = this.enLabeledPairs(p.libraryId);
    if (!labeled.pairs) {
      problems.push(`The labeled pairs: ${labeled.error}`);
    } else {
      const rows = this.deps.cleanup.prepare(
        'SELECT * FROM content_pairs WHERE analysis_id = ? AND a_id = ? AND b_id = ?',
      );
      const results: GatePairResult[] = [];
      let same = 0;
      let wrongRemovals = 0;
      let missedCopies = 0;
      for (const g of labeled.found) {
        if (g.aId === g.bId) {
          same++;
          continue;
        }
        const swap = g.aId > g.bId;
        const [x, y] = swap ? [g.bId, g.aId] : [g.aId, g.bId];
        const row = rows.get(p.analysisId, x, y) as PairRow | undefined;
        // What stage 3 does with the pair: a copy goes only when the copy to keep is chosen.
        const got: EnPairOutcome = !row
          ? 'none'
          : row.class === 'duplicate' && row.keep_id !== null
            ? 'remove'
            : row.class === 'duplicate' || row.class === 'review'
              ? 'review'
              : outcomeOf(row.class);
        const ok = asLabeled(g, got);
        if (!ok && got === 'remove') wrongRemovals++;
        else if (!ok) missedCopies++;
        results.push({
          key: g.key,
          group: g.relation,
          a: g.aId,
          b: g.bId,
          expected: g.expected,
          got: ok ? g.expected : got,
          measured: { aInB: 0, bInA: 0 },
          ours:
            row && row.a_in_b !== null && row.b_in_a !== null
              ? swap
                ? { aInB: row.b_in_a, bInA: row.a_in_b }
                : { aInB: row.a_in_b, bInA: row.b_in_a }
              : null,
          foundByIndex: row?.source === 'index',
          note: row ? (row.error ?? row.rule) : 'Not compared by text',
        });
      }
      const checked = results.length;
      gate.pairs = {
        file: labeled.file!,
        total: labeled.pairs.length,
        sameAfterStage1: same,
        notInLibrary: labeled.pairs.length - labeled.found.length,
        checked,
        asMeasured: checked - wrongRemovals - missedCopies,
        results,
      };
      if (wrongRemovals)
        problems.push(`${wrongRemovals} labeled pairs whose copies both stay would lose a copy`);
      if (missedCopies)
        problems.push(`${missedCopies} labeled copies were not found as the same text`);
    }

    await sl?.maybeTurn();
    const booksFile = this.labeledFile();
    const loaded = booksFile
      ? loadEnLabels(englishLabelsFile(booksFile))
      : { labels: null, error: 'No file is set', missing: true };
    if (!loaded.labels) {
      if (!usualFileMissing(loaded, getSettings(this.deps.cleanup).gate.labeledBooksFile))
        problems.push(`The labeled books: ${loaded.error}`);
    } else {
      const ids = this.booksBySha(p.libraryId, Object.keys(loaded.labels));
      const missed: { id: number; label: string; got: string }[] = [];
      let guards = 0;
      let samplesMissed = 0;
      let compared = 0;
      let equal = 0;
      const differing: { id: number; ours: number; reader: number }[] = [];
      for (const [sha, label] of Object.entries(loaded.labels)) {
        const id = ids.get(sha);
        if (id === undefined) continue;
        const f = facts.get(id);
        if (!f || f.error) continue;
        const want = label.edition === 'special edition' ? 'special' : label.edition;
        if (want === 'sample' || want === 'bonus' || want === 'omnibus') {
          guards++;
          if (f.kind !== want) {
            missed.push({ id, label: want, got: f.kind ?? 'none' });
            if (want !== 'omnibus') samplesMissed++;
          }
        }
        if (f.reader_chars !== null && f.chars !== null) {
          compared++;
          if (f.reader_chars === f.chars) equal++;
          else differing.push({ id, ours: f.chars, reader: f.reader_chars });
        }
      }
      gate.kinds = {
        guards,
        recognized: guards - missed.length,
        missed,
        imageOnly: 0,
        imageOnlyRecognized: 0,
        imageOnlyMissed: [],
      };
      gate.textLength = { compared, equal, differing };
      if (samplesMissed) problems.push(`${samplesMissed} labeled previews not recognized`);
      if (differing.length)
        problems.push(
          `${differing.length} labeled books' text length differs from the reader's count`,
        );
    }
    await sl?.maybeTurn();
    // Library-wide: stage 3's text length against the reader's own count of the same file.
    const books = this.loadBooks(p.libraryId);
    let compared = 0;
    let differing = 0;
    for (const f of facts.values()) {
      if (!books.has(f.calibre_id) || f.error || f.reader_chars === null || f.chars === null)
        continue;
      compared++;
      if (f.reader_chars !== f.chars) differing++;
    }
    p.readerCompared = compared;
    p.readerDiffering = differing;
    const alarm = getSettings(this.deps.cleanup).reviewAlarmPercent;
    if (compared > 0 && (100 * differing) / compared > alarm) {
      problems.push(
        `${differing} of ${compared} books' text length differs from the reader's own count (more than ${alarm} %)`,
      );
    }
    gate.passed = problems.length === 0;
    return gate;
  }

  /**
   * The labeled books' ids in this library: labels count in the library they were made in unless the
   * book moved out (and through stage 1/3 removals to the copy kept), and in a library a book
   * moved into, under its new id (manga part B's rule for the other gates, mapLabeledIds).
   */
  private labeledIds(libraryId: string, ids: number[]): Map<number, number> {
    const db = this.deps.cleanup;
    const primary = labelLibrary(db, '');
    if (primary === null) return new Map();
    const removal = this.removalMap(libraryId);
    const movedOut = new Set<number>();
    const movedIn = new Map<number, number>();
    for (const r of db
      .prepare(
        `SELECT from_calibre_id, to_library_id, to_calibre_id FROM calibre_moves
         WHERE state = 'moved' AND from_library_id = ?`,
      )
      .all(primary) as {
      from_calibre_id: number;
      to_library_id: string;
      to_calibre_id: number;
    }[]) {
      movedOut.add(r.from_calibre_id);
      if (r.to_library_id === libraryId) movedIn.set(r.from_calibre_id, r.to_calibre_id);
    }
    const out = new Map<number, number>();
    for (const n of ids) {
      if (!Number.isInteger(n)) continue;
      if (libraryId === primary) {
        if (!movedOut.has(n)) out.set(n, removal.get(n) ?? n);
      } else if (movedIn.has(n)) {
        const t = movedIn.get(n)!;
        out.set(n, removal.get(t) ?? t);
      }
    }
    return out;
  }

  private picturePairsFile(): string | null {
    const s = getSettings(this.deps.cleanup);
    if (s.gate.picturePairsFile) return s.gate.picturePairsFile;
    if (!this.deps.dbDir) return null;
    return path.join(this.deps.dbDir, 'cleanup', 'reference-sample', 'manga-picture-pairs.json');
  }

  /**
   * The labeled picture pairs found in this library (both books present by UUID): the outcome
   * the analysis gives each against its label. Wrong = an automatic outcome other than the
   * label (a removal of a copy that should stay, or of the better copy); review is never wrong.
   */
  private pictureGate(p: Stage3Progress, problems: string[]): Stage3Gate['pictures'] {
    const file = this.picturePairsFile();
    const loaded = file
      ? loadPictureLabels(file)
      : { pairs: null, error: 'No file is set', missing: true };
    if (!loaded.pairs) {
      if (usualFileMissing(loaded, getSettings(this.deps.cleanup).gate.picturePairsFile))
        return null;
      // Labels that can't be read: no picture pair may be removed automatically; a library with
      // none (no picture books, or none the same) needs no labels.
      const auto = (
        this.deps.cleanup
          .prepare(
            `SELECT COUNT(*) AS n FROM content_pairs INDEXED BY content_pairs_source
             WHERE analysis_id = ? AND source = 'pictures' AND class = 'duplicate'`,
          )
          .get(p.analysisId) as { n: number }
      ).n;
      if (auto > 0) problems.push(`The labeled picture pairs: ${loaded.error}`);
      return null;
    }
    const books = this.loadBooks(p.libraryId);
    const byUuid = new Map([...books.values()].map((b) => [b.uuid, b.calibreId]));
    const row = this.deps.cleanup.prepare(
      'SELECT class, keep_id FROM content_pairs WHERE analysis_id = ? AND a_id = ? AND b_id = ?',
    );
    let checked = 0;
    let right = 0;
    let review = 0;
    const wrong: { a: string; b: string; label: string; got: string }[] = [];
    for (const l of loaded.pairs) {
      const a = byUuid.get(l.aUuid);
      const b = byUuid.get(l.bUuid);
      if (a === undefined || b === undefined) continue;
      checked++;
      const [x, y] = a < b ? [a, b] : [b, a];
      const r = row.get(p.analysisId, x, y) as
        | { class: string | null; keep_id: number | null }
        | undefined;
      const got =
        r?.class === 'duplicate' && r.keep_id !== null
          ? r.keep_id === a
            ? 'remove_b'
            : 'remove_a'
          : r?.class === 'review' || (r?.class === 'duplicate' && r.keep_id === null)
            ? 'review'
            : 'stay';
      if (got === 'review') review++;
      else if (got === l.truth || (l.truth === 'remove_either' && got.startsWith('remove')))
        right++;
      else wrong.push({ a: l.aUuid, b: l.bUuid, label: l.truth, got });
    }
    if (wrong.length)
      problems.push(`${wrong.length} labeled picture pairs decided against their label`);
    return { file: file!, total: loaded.pairs.length, checked, right, review, wrong };
  }
}

/** The labeled picture pairs (manga part D1): {"pairs":[{aUuid,bUuid,truth,evidence}]}. */
/**
 * The labels are books someone checked by hand; where nobody made the usual file there is nothing
 * to check. A file named in Settings that isn't there, or one that can't be read, is a problem.
 */
const usualFileMissing = (loaded: { missing?: boolean }, configured: string): boolean =>
  loaded.missing === true && !configured;

export function loadPictureLabels(file: string): {
  pairs: { aUuid: string; bUuid: string; truth: string }[] | null;
  error: string | null;
  missing?: boolean;
} {
  try {
    const raw = JSON.parse(readChecked(file)) as {
      pairs?: { aUuid?: unknown; bUuid?: unknown; truth?: unknown }[];
    };
    const ok = ['remove_a', 'remove_b', 'remove_either', 'review', 'stay'];
    const pairs = (raw.pairs ?? []).filter(
      (x): x is { aUuid: string; bUuid: string; truth: string } =>
        typeof x.aUuid === 'string' && typeof x.bUuid === 'string' && ok.includes(String(x.truth)),
    );
    if (!pairs.length) return { pairs: null, error: `${file} has no labeled pairs` };
    return { pairs, error: null };
  } catch (err) {
    return {
      pairs: null,
      missing: (err as NodeJS.ErrnoException).code === 'ENOENT',
      error: `can't read ${file} (${(err as Error).message})`,
    };
  }
}
