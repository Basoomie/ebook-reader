/**
 * Stage 2 analysis (WP20b, plan section 4): metadata and covers from the files.
 *
 * 1. read: every book with an EPUB in the indexer's metadata.db snapshot; the EPUB's own
 *    metadata and cover facts (file-metadata.ts) and Calibre's cover.jpg facts, read-only
 *    through source-fs, paced (files per second). The labeled books go first, so the gate is
 *    known early. Each book's evidence is kept in cleanup.db (evidence_records, kind 'file')
 *    and read again only when its EPUB or cover.jpg changed.
 * 2. propose: one proposed change per book and field (stage2-rules.ts), class auto or review.
 * 3. the gate on the labeled books (stage2-gate.ts) pauses a field below its bar; the review
 *    alarm pauses a field whose share of review results is far above the labeled books'.
 *
 * Resumable from its saved phase and cursor; writes nothing but cleanup.db.
 */
import { gateParts, saveGatePart } from './gate-parts';
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { statSync } from 'fs';
import path from 'path';
import { gunzipSync, gzipSync } from 'zlib';
import { snapshotFile } from '../calibre/indexer';
import { getLibrary } from '../calibre/libraries';
import { currentCalibreEpub } from '../calibre/live-lookup';
import { resolveInside, statFile, type SourceStat } from '../calibre/source-fs';
import { blankFileFacts, convertedKindOf } from './arrivals/converted-books';
import { calibreCoverFacts, readFileMetadata } from './file-metadata';
import { getSettings, type CleanupSettings } from './settings';
import { Pacer } from './stage1';
import {
  applyGate,
  defaultReferenceFile,
  evaluateGate,
  listFieldPauses,
  loadGold,
  mapLabeledIds,
  pauseField,
  noLabelsMade,
  pauseForMissingLabels,
  resumeField,
  type GateResult,
} from './stage2-gate';
import {
  type CoverFacts,
  type FieldProposal,
  type FileFacts,
  type SpellingLookup,
  type Stage2Field,
} from './stage2-rules';
import type { GoldLabel, ScoredBook } from './stage2-score';
import {
  calibreFactsOf,
  readStage2Snapshot,
  spellingLookup,
  type Stage2Book,
  type Stage2Snapshot,
} from './stage2-snapshot';
import { getStage, updateStage } from './stages';
import { attachMarks } from './marks';
import { markedLanguage } from './edits/yours';
import { JA_STAGE2, type Stage2Lang } from './stage2-lang';
import {
  englishLabelsFile,
  evaluateGateEn,
  loadEnLabels,
  type EnScoredBook,
} from './en/stage2-gate';
import { AMAZON_US } from './en/stage2-rules';

export const EVIDENCE_KIND = 'file';
export const EVIDENCE_VERSION = 1;

export interface FileEvidence {
  v: number;
  /** The EPUB (relative to the library) and its identity when it was read. */
  path: string;
  size: number | null;
  mtimeMs: number | null;
  file: FileFacts | null;
  error: string | null;
  /** Calibre's cover.jpg when it was read (null: the book had no cover). */
  cover: { size: number; mtimeMs: number; facts: CoverFacts | null } | null;
  readAt: number;
}

export function saveEvidence(
  db: Database.Database,
  libraryId: string,
  uuid: string,
  ev: FileEvidence,
): void {
  db.prepare(
    `INSERT INTO evidence_records (library_id, calibre_uuid, kind, version, data, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(library_id, calibre_uuid, kind) DO UPDATE SET version = excluded.version,
       data = excluded.data, created_at = excluded.created_at`,
  ).run(libraryId, uuid, EVIDENCE_KIND, EVIDENCE_VERSION, gzipSync(JSON.stringify(ev)), ev.readAt);
}

export function loadEvidence(
  db: Database.Database,
  libraryId: string,
  uuid: string,
): FileEvidence | null {
  const r = db
    .prepare(
      'SELECT version, data FROM evidence_records WHERE library_id = ? AND calibre_uuid = ? AND kind = ?',
    )
    .get(libraryId, uuid, EVIDENCE_KIND) as { version: number; data: Buffer } | undefined;
  if (!r || r.version !== EVIDENCE_VERSION) return null;
  try {
    return convertedBlank(
      db,
      uuid,
      JSON.parse(gunzipSync(r.data).toString('utf8')) as FileEvidence,
    );
  } catch {
    return null;
  }
}

/**
 * A converted book's file facts without calibre's placeholder metadata (manga part C and the
 * formats pass's conversions without source metadata: converted-books.ts); every other book's
 * as read.
 */
function convertedBlank(db: Database.Database, uuid: string, ev: FileEvidence): FileEvidence {
  const kind = ev.file ? convertedKindOf(db, uuid) : null;
  return ev.file && kind ? { ...ev, file: blankFileFacts(ev.file, kind) } : ev;
}

export type Stage2Phase = 'read' | 'propose' | 'done';

export interface Stage2Progress {
  analysisId: string;
  phase: Stage2Phase;
  libraryId: string;
  startedAt: number;
  finishedAt: number | null;
  /** read: the labeled books first, then all books (by Calibre id). */
  pass: 'labeled' | 'all';
  labeledIds: number[];
  cursor: number;
  readTotal: number;
  readDone: number;
  filesRead: number;
  reused: number;
  readErrors: number;
  booksWithoutEpub: number;
  proposeCursor: number;
  proposeDone: number;
  /** For the page's progress bar and time left. */
  phaseStartedAt: number;
  phaseStartDone: number;
  /** Counts after the propose phase. */
  books: number;
  booksWithChanges: number;
  /** Books whose title or first author changes (Calibre moves their folder). */
  folderMoves: number;
  /** Books whose Calibre author is the Japanese "不明" (counted as Unknown). */
  calibreUnknownJa: number;
  fields: Record<string, { auto: number; review: number }>;
  groups: { title: Record<string, number>; authors: Record<string, number> };
  sources: Record<string, number>;
  labelsError: string | null;
  error: string | null;
}

export function emptyStage2Progress(libraryId: string, now = Date.now()): Stage2Progress {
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
    reused: 0,
    readErrors: 0,
    booksWithoutEpub: 0,
    proposeCursor: 0,
    proposeDone: 0,
    phaseStartedAt: now,
    phaseStartDone: 0,
    books: 0,
    booksWithChanges: 0,
    folderMoves: 0,
    calibreUnknownJa: 0,
    fields: {},
    groups: { title: {}, authors: {} },
    sources: {},
    labelsError: null,
    error: null,
  };
}

/** Books per read step: four rounds of the default 16 file checks at once. */
const READ_CHUNK = 64;

/** A book's file lookups at its snapshot path (checkBook). */
export interface BookStats {
  st: SourceStat | null;
  coverSt: SourceStat | null;
}
const PROPOSE_CHUNK = 1000;
const yieldNow = () => new Promise<void>((r) => setImmediate(r));

export interface Stage2Deps {
  cleanup: Database.Database;
  /** Manga part B: the reader library this instance works on (one instance per library). */
  libraryId: string;
  main: Database.Database;
  calibreDir: string;
  cacheDir: string;
  /** DB_DIR (for the default labels file). */
  dbDir?: string | null;
  /** The library's language rules (part C); Japanese when not given, as before. */
  lang?: Stage2Lang;
  log?: (m: string) => void;
}

export function proposalOptions(s: CleanupSettings, spelling?: SpellingLookup) {
  return {
    spelling,
    coverSameDistance: s.covers.sameDistance,
    coverLargerFactor: 1 + s.covers.largerPercent / 100,
  };
}

export class Stage2Analysis {
  private snapshot: Stage2Snapshot | null = null;
  private snapshotFor: string | null = null;
  private current: { file: string; mtime: number; snap: Stage2Snapshot } | null = null;
  private spelling: SpellingLookup | null = null;
  private readPacer: Pacer | null = null;
  /** Fields a later cleanup stage wrote, with the value written (applied_values), per book. */
  private laterValues: Map<string, Map<string, string>> | null = null;
  private readPacerBps = -1;
  /** English libraries: the fields stage 2 itself wrote, with the value written, per book. */
  private ownValues: Map<string, Map<string, string>> | null = null;

  constructor(private readonly deps: Stage2Deps) {}

  /**
   * Whether the changes an earlier new-arrivals run held are decided again before any run writes
   * them: English, whose rules read the import's facts (run 43 held 8 values the rules fixed since:
   * the user, 2026-12-05). Japanese keeps writing them as they were proposed.
   */
  get decidesHeldAgain(): boolean {
    return this.lang.importFacts;
  }

  private get lang(): Stage2Lang {
    return this.deps.lang ?? JA_STAGE2;
  }

  /**
   * Move books by language (move-by-language.md, B6): in a library whose rules read the import's
   * facts (English), a value written in another library (by the Japanese stages, before the book
   * moved here) is neither stage 2's own write nor a later stage's: the English rules decide the
   * book as one added by hand. Japanese libraries read as before (a manga move's values stay
   * a later stage's there).
   */
  private get hereOnly(): string {
    return this.lang.importFacts ? ' AND b.library_id = a.library_id' : '';
  }

  progress(): Stage2Progress | null {
    const p = getStage(this.deps.cleanup, this.deps.libraryId, 2)
      .progress as unknown as Stage2Progress;
    return p && typeof p.analysisId === 'string' ? p : null;
  }

  private save(p: Stage2Progress, state?: string): void {
    updateStage(this.deps.cleanup, this.deps.libraryId, 2, {
      progress: p as unknown as Record<string, unknown>,
      ...(state ? { state } : {}),
    });
  }

  restart(libraryId: string): Stage2Progress {
    const p = emptyStage2Progress(libraryId);
    this.snapshot = null;
    this.spelling = null;
    this.laterValues = null;
    this.ownValues = null;
    this.save(p, 'analysing');
    return p;
  }

  invalidate(): void {
    this.snapshot = null;
    this.laterValues = null;
    this.ownValues = null;
  }

  /**
   * The fields of this book whose value Calibre holds now was written by a later cleanup stage
   * (any stage but stage 2: the online sources, the user's edits; Undo removes the record), so
   * it is Calibre's own (stage2-rules.ts `owned`). Read once per analysis.
   */
  private ownedFields(libraryId: string, book: Stage2Book): Stage2Field[] {
    if (!this.laterValues) {
      const m = new Map<string, Map<string, string>>();
      for (const r of this.deps.cleanup
        .prepare(
          `SELECT a.calibre_uuid, a.field, a.value_json FROM applied_values a
           JOIN batches b ON b.id = a.batch_id
           WHERE a.library_id = ? AND a.field IN ('title', 'authors', 'cover') AND b.stage <> 2${this.hereOnly}`,
        )
        .iterate(libraryId) as Iterable<{
        calibre_uuid: string;
        field: string;
        value_json: string;
      }>) {
        let f = m.get(r.calibre_uuid);
        if (!f) m.set(r.calibre_uuid, (f = new Map()));
        f.set(r.field, r.value_json);
      }
      this.laterValues = m;
    }
    const later = this.laterValues.get(book.uuid);
    if (!later) return [];
    const out: Stage2Field[] = [];
    const title = later.get('title');
    if (title !== undefined && JSON.parse(title) === book.title) out.push('title');
    const authors = later.get('authors');
    if (
      authors !== undefined &&
      JSON.stringify(JSON.parse(authors)) === JSON.stringify(book.authors)
    )
      out.push('authors');
    // A cover a later stage wrote and Calibre still lists one (a cover you changed since is
    // yours: user_fields keeps stage 2 off it).
    if (later.has('cover') && book.hasCover) out.push('cover');
    return out;
  }

  /**
   * Calibre's title and authors before stage 2 first changed them (its earliest applied change's
   * old value), for the gate; not for a field a later stage owns (that book is scored as
   * Calibre's own value).
   */
  private beforeStage2(
    libraryId: string,
    uuid: string,
    owned: readonly Stage2Field[] | undefined,
  ): { title?: string; authors?: string[] } | undefined {
    const first = this.deps.cleanup.prepare(
      `SELECT old_json FROM proposed_changes INDEXED BY proposed_changes_book
       WHERE library_id = ? AND calibre_uuid = ? AND stage = 2 AND field = ? AND state = 'applied'
       ORDER BY id LIMIT 1`,
    );
    const out: { title?: string; authors?: string[] } = {};
    for (const field of ['title', 'authors'] as const) {
      if (owned?.includes(field)) continue;
      const r = first.get(libraryId, uuid, field) as { old_json: string | null } | undefined;
      if (!r?.old_json) continue;
      const v = JSON.parse(r.old_json) as unknown;
      if (field === 'title' && typeof v === 'string') out.title = v;
      if (field === 'authors' && Array.isArray(v))
        out.authors = v.filter((x) => typeof x === 'string');
    }
    return out.title !== undefined || out.authors !== undefined ? out : undefined;
  }

  /** Calibre's facts of a book for the rules, with the fields later stages own. */
  private calFacts(libraryId: string, book: Stage2Book, ev: FileEvidence) {
    return {
      ...calibreFactsOf(book, ev.cover?.facts ?? null),
      owned: this.ownedFields(libraryId, book),
      languageYours: markedLanguage(this.deps.cleanup, libraryId, book.uuid) !== undefined,
      ...(this.lang.importFacts ? { wroteHere: this.wroteHere(libraryId, book) } : {}),
    };
  }

  /**
   * English libraries: the title and authors Calibre holds now that stage 2 itself wrote (its
   * applied value, still there). Read once per analysis.
   */
  private wroteHere(libraryId: string, book: Stage2Book): Stage2Field[] {
    if (!this.ownValues) {
      const m = new Map<string, Map<string, string>>();
      for (const r of this.deps.cleanup
        .prepare(
          `SELECT a.calibre_uuid, a.field, a.value_json FROM applied_values a
           JOIN batches b ON b.id = a.batch_id
           WHERE a.library_id = ? AND a.field IN ('title', 'authors') AND b.stage = 2${this.hereOnly}`,
        )
        .iterate(libraryId) as Iterable<{
        calibre_uuid: string;
        field: string;
        value_json: string;
      }>) {
        let f = m.get(r.calibre_uuid);
        if (!f) m.set(r.calibre_uuid, (f = new Map()));
        f.set(r.field, r.value_json);
      }
      this.ownValues = m;
    }
    const own = this.ownValues.get(book.uuid);
    if (!own) return [];
    const out: Stage2Field[] = [];
    const title = own.get('title');
    if (title !== undefined && JSON.parse(title) === book.title) out.push('title');
    const authors = own.get('authors');
    if (
      authors !== undefined &&
      JSON.stringify(JSON.parse(authors)) === JSON.stringify(book.authors)
    )
      out.push('authors');
    return out;
  }

  /**
   * English libraries: the name of the file the import added this book from (an Anna's Archive
   * name carries a title, authors and ids; Calibre renames its own copy). Null for a book added
   * by hand.
   */
  private sourceName(book: Stage2Book): string | null {
    if (!this.lang.importFacts) return null;
    const r = this.deps.cleanup
      .prepare(
        `SELECT rel_path FROM calibre_arrival_files INDEXED BY calibre_arrival_files_book
         WHERE calibre_uuid = ? AND outcome IN ('added', 'better') ORDER BY id DESC LIMIT 1`,
      )
      .get(book.uuid) as { rel_path: string } | undefined;
    return r ? path.posix.basename(r.rel_path.replace(/\\/g, '/')) : null;
  }

  referenceFile(): string | null {
    const s = getSettings(this.deps.cleanup).gate.labeledBooksFile;
    const japanese = s || (this.deps.dbDir ? defaultReferenceFile(this.deps.dbDir) : null);
    if (!japanese || this.lang.labels === 'calibre-id') return japanese;
    return englishLabelsFile(japanese);
  }

  /**
   * The labeled books that are in the library now: label key → Calibre id. Japanese labels are
   * keyed by Calibre id; the English ones by the file's SHA-256, which the import recorded for
   * the file it added the book from.
   */
  private labeledNow(libraryId: string, snap: Stage2Snapshot, keys: string[]): Map<string, number> {
    if (this.lang.labels === 'calibre-id') return mapLabeledIds(this.deps.cleanup, libraryId, keys);
    const byUuid = new Map([...snap.books.values()].map((b) => [b.uuid, b.calibreId]));
    const find = this.deps.cleanup.prepare(
      `SELECT calibre_uuid FROM calibre_arrival_files INDEXED BY calibre_arrival_files_sha
       WHERE sha256 = ? AND calibre_uuid IS NOT NULL AND outcome IN ('added', 'better')`,
    );
    const out = new Map<string, number>();
    for (const key of keys) {
      for (const r of find.all(key) as { calibre_uuid: string }[]) {
        const id = byUuid.get(r.calibre_uuid);
        if (id !== undefined) out.set(key, id);
      }
    }
    return out;
  }

  private libraryDir(libraryId: string): string {
    const lib = getLibrary(this.deps.main, libraryId);
    if (!lib) throw new Error('The chosen library is not in the reader any more');
    return path.join(this.deps.calibreDir, lib.folder);
  }

  loadSnapshot(libraryId: string): Stage2Snapshot {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    if (this.snapshot && this.snapshotFor === file) return this.snapshot;
    this.snapshot = readStage2Snapshot(file);
    // The Google run's marks stage 5 removed from Calibre still count for the rules (WP20f).
    attachMarks(this.deps.cleanup, libraryId, this.snapshot.books.values());
    this.snapshotFor = file;
    return this.snapshot;
  }

  /**
   * The library as the reader's index has it now, read again whenever its snapshot file changes
   * (the new arrivals' pass: books added since the analysis). The analysis' own snapshot stays
   * as it was for the rest of its run.
   */
  currentSnapshot(libraryId: string): Stage2Snapshot {
    const file = snapshotFile(this.deps.cacheDir, libraryId);
    let mtime = 0;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      mtime = 0;
    }
    if (this.current && this.current.file === file && this.current.mtime === mtime)
      return this.current.snap;
    const snap = readStage2Snapshot(file);
    attachMarks(this.deps.cleanup, libraryId, snap.books.values());
    this.current = { file, mtime, snap };
    return snap;
  }

  /** One unit of work; true when finished (or failed). Never throws. */
  async step(shouldStop: () => boolean): Promise<boolean> {
    let p = this.progress();
    if (!p || p.phase === 'done') return true;
    try {
      if (p.phase === 'read') p = await this.readStep(p, shouldStop);
      else if (p.phase === 'propose') p = await this.proposeStep(p);
      this.save(p, p.phase === 'done' ? (p.error ? 'failed' : 'ready') : 'analysing');
      return p.phase === 'done';
    } catch (err) {
      p.error = (err as Error).message ?? String(err);
      p.phase = 'done';
      p.finishedAt = Date.now();
      this.save(p, 'failed');
      return true;
    }
  }

  private gold() {
    const file = this.referenceFile();
    if (!file) return { gold: null, error: 'No labeled-books file is set' };
    if (this.lang.labels === 'sha256') {
      const { labels, error, missing } = loadEnLabels(file);
      return { gold: labels as unknown as Record<string, GoldLabel> | null, error, missing };
    }
    return loadGold(file);
  }

  /** Paces reading by the bytes actually read (the shared reading speed, like stage 1's hashing). */
  private pacer(): Pacer {
    const bps = getSettings(this.deps.cleanup).pacing.readMbPerSecond * 1024 * 1024;
    if (!this.readPacer || this.readPacerBps !== bps) {
      this.readPacer = new Pacer(bps);
      this.readPacerBps = bps;
    }
    return this.readPacer;
  }

  /**
   * The file checks of a book at its snapshot path (its EPUB and, when Calibre lists one, its
   * cover.jpg), looked up before readBook so that many books' checks can wait on the NAS at
   * once; readBook then decides exactly as with its own lookups.
   */
  async checkBook(libDir: string, book: Stage2Book): Promise<BookStats | undefined> {
    if (!book.filePath) return undefined;
    const st = await statFile(resolveInside(libDir, book.filePath));
    if (!st) return { st: null, coverSt: null };
    const coverSt = book.hasCover
      ? await statFile(resolveInside(libDir, `${book.path}/cover.jpg`))
      : null;
    return { st, coverSt };
  }

  /** Reads (or reuses) one book's evidence. */
  async readBook(
    libDir: string,
    libraryId: string,
    book: Stage2Book,
    checked?: BookStats,
  ): Promise<{ ev: FileEvidence | null; read: boolean }> {
    if (!book.filePath) return { ev: null, read: false };
    // The analysis keeps one snapshot for its whole run, and any Calibre write moves a book's
    // folder: a book not at the snapshot's path is looked for where it is now (by UUID, in the
    // live metadata.db), never recorded as missing (seen 2026-11-15: 4,277 books were never
    // analysed because stage-2 batches moved their folders during the analysis).
    let filePath = book.filePath;
    let epub = resolveInside(libDir, filePath);
    let st = checked ? checked.st : await statFile(epub);
    if (!st) {
      const now = await currentCalibreEpub(libDir, book.uuid, book.calibreId);
      if (now && now !== filePath) {
        filePath = now;
        epub = resolveInside(libDir, filePath);
        st = await statFile(epub);
      }
    }
    const folder = filePath === book.filePath ? book.path : path.posix.dirname(filePath);
    const coverFile = resolveInside(libDir, `${folder}/cover.jpg`);
    // The cover looked up beforehand is used only when the book is still at its snapshot path.
    const coverSt =
      checked && checked.st && filePath === book.filePath
        ? checked.coverSt
        : book.hasCover
          ? await statFile(coverFile)
          : null;
    const old = loadEvidence(this.deps.cleanup, libraryId, book.uuid);
    const sameFile =
      old !== null &&
      st !== null &&
      old.path === filePath &&
      old.size === st.size &&
      old.mtimeMs === st.mtimeMs &&
      (old.file === null || this.lang.factsCurrent(old.file));
    const sameCover =
      old !== null &&
      (coverSt === null
        ? old.cover === null
        : old.cover !== null &&
          old.cover.size === coverSt.size &&
          old.cover.mtimeMs === coverSt.mtimeMs);
    if (sameFile && sameCover) return { ev: old, read: false };
    let file: FileFacts | null = sameFile ? old!.file : null;
    let error: string | null = sameFile ? old!.error : null;
    let read = false;
    if (!sameFile) {
      if (!st) {
        error = 'file_missing';
      } else {
        read = true;
        const counted = { bytes: 0 };
        try {
          file = await readFileMetadata(epub, { counted, extra: this.lang.extra });
        } catch (err) {
          error = `read: ${String((err as Error).message ?? err).slice(0, 300)}`;
        }
        await this.pacer().take(counted.bytes);
      }
    }
    let cover: FileEvidence['cover'] = null;
    if (coverSt) {
      cover =
        sameCover && old?.cover
          ? old.cover
          : {
              size: coverSt.size,
              mtimeMs: coverSt.mtimeMs,
              facts: await calibreCoverFacts(coverFile),
            };
    }
    const ev: FileEvidence = {
      v: EVIDENCE_VERSION,
      path: filePath,
      size: st?.size ?? null,
      mtimeMs: st?.mtimeMs ?? null,
      file,
      error,
      cover,
      readAt: Date.now(),
    };
    saveEvidence(this.deps.cleanup, libraryId, book.uuid, ev);
    return { ev: convertedBlank(this.deps.cleanup, book.uuid, ev), read };
  }

  private async readStep(p: Stage2Progress, shouldStop: () => boolean): Promise<Stage2Progress> {
    const snap = this.loadSnapshot(p.libraryId);
    const libDir = this.libraryDir(p.libraryId);
    const withEpub = [...snap.books.values()].filter((b) => b.filePath !== null);
    p.readTotal = withEpub.length;
    p.booksWithoutEpub = snap.books.size - withEpub.length;
    if (p.pass === 'labeled' && p.labeledIds.length === 0 && p.cursor === 0) {
      const { gold, error, missing } = this.gold();
      p.labelsError =
        missing && !getSettings(this.deps.cleanup).gate.labeledBooksFile ? null : error;
      if (gold) {
        const mapped = this.labeledNow(p.libraryId, snap, Object.keys(gold));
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
        // The labeled books are read: show the gate early.
        this.gateNow(p, false);
        p.pass = 'all';
        p.cursor = 0;
        return p;
      }
      p.phase = 'propose';
      p.phaseStartedAt = Date.now();
      p.phaseStartDone = 0;
      return p;
    }
    const labeled = new Set(p.labeledIds);
    // The chunk's file checks wait on the NAS together (checkFilesAtOnce at a time); the books
    // are then decided one by one in id order, exactly as before (a changed file is read alone).
    const atOnce = getSettings(this.deps.cleanup).pacing.checkFilesAtOnce;
    const checked = new Map<number, BookStats | undefined>();
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(atOnce, ids.length) }, async () => {
        while (next < ids.length && !shouldStop()) {
          const id = ids[next++];
          checked.set(id, await this.checkBook(libDir, snap.books.get(id)!));
        }
      }),
    );
    for (const id of ids) {
      if (shouldStop()) break;
      const book = snap.books.get(id)!;
      const { ev, read } = await this.readBook(libDir, p.libraryId, book, checked.get(id));
      p.cursor = id;
      // The labeled books are counted once, in the "all" pass.
      if (p.pass === 'all') {
        p.readDone += 1;
        if (read) p.filesRead += 1;
        else if (!labeled.has(id)) p.reused += 1;
        if (ev?.error) p.readErrors += 1;
      }
    }
    await yieldNow();
    return p;
  }

  /** The proposals of one book from its evidence (also used by the gate and the batches). */
  proposalsFor(
    book: Stage2Book,
    ev: FileEvidence,
    settings: CleanupSettings,
    spelling?: SpellingLookup,
  ): FieldProposal[] {
    if (!ev.file) return [];
    const lib = this.progress()?.libraryId ?? null;
    const cal = lib ? this.calFacts(lib, book, ev) : calibreFactsOf(book, ev.cover?.facts ?? null);
    const holders = lib && this.lang.importFacts ? this.amazonHolders(lib) : null;
    return this.lang.propose(
      cal,
      ev.file,
      {
        ...proposalOptions(settings, spelling),
        calibreId: book.calibreId,
        amazonElsewhere: holders
          ? (asin) => [...(holders.get(asin) ?? [])].some((u) => u !== book.uuid)
          : null,
      },
      this.sourceName(book),
    );
  }

  private holderCache: {
    snap: Stage2Snapshot;
    stamp: string;
    map: Map<string, Set<string>>;
  } | null = null;
  /**
   * English libraries: which books carry each Amazon id, in their file (its ASIN) or in Calibre
   * (amazon). Read again when the library's snapshot or the files' evidence changes.
   */
  private amazonHolders(libraryId: string): Map<string, Set<string>> {
    const snap = this.currentSnapshot(libraryId);
    const st = this.deps.cleanup
      .prepare(
        `SELECT COUNT(*) AS n, MAX(created_at) AS t FROM evidence_records
         WHERE library_id = ? AND kind = ?`,
      )
      .get(libraryId, EVIDENCE_KIND) as { n: number; t: number | null };
    const stamp = `${libraryId}|${st.n}|${st.t ?? 0}`;
    if (this.holderCache && this.holderCache.snap === snap && this.holderCache.stamp === stamp)
      return this.holderCache.map;
    const map = new Map<string, Set<string>>();
    const add = (asin: string, uuid: string) => {
      const k = asin.trim().toUpperCase();
      if (k === '') return;
      let s = map.get(k);
      if (!s) map.set(k, (s = new Set()));
      s.add(uuid);
    };
    const inLibrary = new Set<string>();
    for (const b of snap.books.values()) {
      inLibrary.add(b.uuid);
      const a = b.identifiers[AMAZON_US];
      if (a) add(a, b.uuid);
    }
    for (const r of this.deps.cleanup
      .prepare(
        `SELECT calibre_uuid, version, data FROM evidence_records WHERE library_id = ? AND kind = ?`,
      )
      .iterate(libraryId, EVIDENCE_KIND) as Iterable<{
      calibre_uuid: string;
      version: number;
      data: Buffer;
    }>) {
      // Only books Calibre still holds (a copy stage 1 removed keeps its evidence).
      if (r.version !== EVIDENCE_VERSION || !inLibrary.has(r.calibre_uuid)) continue;
      try {
        const ev = JSON.parse(gunzipSync(r.data).toString('utf8')) as FileEvidence;
        if (ev.file?.asin) add(ev.file.asin, r.calibre_uuid);
      } catch {
        // An unreadable record carries nothing.
      }
    }
    this.holderCache = { snap, stamp, map };
    return map;
  }

  private rebuildSpelling(p: Stage2Progress, snap: Stage2Snapshot): SpellingLookup {
    const spelling = spellingLookup(snap.names);
    // Names proposed earlier in this analysis (before a restart) keep their spelling.
    for (const r of this.deps.cleanup
      .prepare(
        `SELECT field, new_json FROM proposed_changes WHERE stage = 2 AND analysis_id = ?
         AND field IN ('authors', 'publisher', 'illustrator')`,
      )
      .all(p.analysisId) as { field: string; new_json: string }[]) {
      const v = JSON.parse(r.new_json) as unknown;
      const kind =
        r.field === 'authors' ? 'author' : r.field === 'publisher' ? 'publisher' : 'illustrator';
      for (const n of Array.isArray(v) ? v : [v]) if (typeof n === 'string') spelling(kind, n);
    }
    return spelling;
  }

  private async proposeStep(p: Stage2Progress): Promise<Stage2Progress> {
    const db = this.deps.cleanup;
    const snap = this.loadSnapshot(p.libraryId);
    const settings = getSettings(db);
    const now = Date.now();
    if (p.proposeCursor === 0) {
      db.transaction(() => {
        // Proposals never queued (or skipped without reaching a batch) are replaced; review
        // items the user already decided stay as they are. A new-arrivals run's own proposals
        // (arrivals:<run>, e.g. a field its gate held) are that run's, never the library's.
        db.prepare(
          `DELETE FROM proposed_changes WHERE stage = 2 AND library_id = ? AND decided_by IS NULL
             AND state IN ('proposed', 'skipped') AND id NOT IN (SELECT change_id FROM batch_items)
             AND analysis_id NOT LIKE 'arrivals:%'`,
        ).run(p.libraryId);
        db.prepare(
          `UPDATE proposed_changes SET state = 'skipped', review_reason = 'Replaced by a new analysis',
             updated_at = ? WHERE stage = 2 AND library_id = ? AND state = 'proposed' AND decided_by IS NULL
             AND analysis_id NOT LIKE 'arrivals:%'`,
        ).run(now, p.libraryId);
      })();
      this.spelling = spellingLookup(snap.names);
    }
    if (!this.spelling) this.spelling = this.rebuildSpelling(p, snap);
    // A field stage 2 already queued, applied, undid, or the user kept is never proposed again
    // for that book: a later change by the user is theirs. R5's corrections are the exception
    // (`mayCorrect`): over a value stage 2 itself applied and Calibre still holds.
    const done = new Set<string>();
    const appliedOnly = new Map<string, string>();
    for (const r of db
      .prepare(
        `SELECT calibre_uuid || '|' || field AS k, state, decided_by, new_json FROM proposed_changes
         WHERE stage = 2 AND library_id = ?
         AND (state IN ('queued', 'applied', 'undone', 'kept')
              OR (state = 'proposed' AND decided_by IS NOT NULL))
         ORDER BY id`,
      )
      .iterate(p.libraryId) as Iterable<{
      k: string;
      state: string;
      decided_by: string | null;
      new_json: string;
    }>) {
      if (r.state === 'applied' && !r.decided_by && (!done.has(r.k) || appliedOnly.has(r.k)))
        appliedOnly.set(r.k, r.new_json);
      else appliedOnly.delete(r.k);
      done.add(r.k);
    }
    const yours = new Set(
      (
        db
          .prepare(`SELECT calibre_uuid || '|' || field AS k FROM user_fields WHERE library_id = ?`)
          .all(p.libraryId) as { k: string }[]
      ).map((r) => r.k),
    );
    // Copies stage 1 still has to remove are left alone.
    const leaving = new Set(
      (
        db
          .prepare(
            `SELECT calibre_uuid FROM proposed_changes WHERE stage = 1 AND library_id = ?
             AND state IN ('proposed', 'queued') AND class = 'auto'`,
          )
          .all(p.libraryId) as { calibre_uuid: string }[]
      ).map((r) => r.calibre_uuid),
    );
    const books = [...snap.books.values()]
      .filter((b) => b.filePath !== null && b.calibreId > p.proposeCursor)
      .slice(0, PROPOSE_CHUNK);
    if (books.length === 0) return this.finishPropose(p);
    const insert = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
         source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (2, @lib, @id, @uuid, @field, @old, @new, @source, @evidence, @class, @reason, 'proposed',
         @analysis, @now, @now)`,
    );
    // What this analysis already proposed for these books: a chunk run again (seen on the NAS
    // 2026-11-15: one chunk of 1,000 books proposed twice, 4.6 s apart) adds nothing.
    const already = new Set(
      (
        db
          .prepare(
            `SELECT calibre_uuid || '|' || field || '|' || class || '|' || COALESCE(new_json, '') AS k
             FROM proposed_changes WHERE stage = 2 AND analysis_id = ? AND calibre_id BETWEEN ? AND ?`,
          )
          .all(p.analysisId, books[0].calibreId, books[books.length - 1].calibreId) as {
          k: string;
        }[]
      ).map((r) => r.k),
    );
    db.transaction(() => {
      for (const book of books) {
        p.proposeCursor = book.calibreId;
        p.proposeDone += 1;
        if (leaving.has(book.uuid)) continue;
        const ev = loadEvidence(db, p.libraryId, book.uuid);
        if (!ev?.file) continue;
        for (const prop of this.proposalsFor(book, ev, settings, this.spelling!)) {
          const dk = `${book.uuid}|${prop.field}`;
          if (done.has(dk) && !(mayCorrect(prop, appliedOnly.get(dk)) && !yours.has(dk))) continue;
          const key = `${book.uuid}|${prop.field}|${prop.class}|${JSON.stringify(prop.new ?? null)}`;
          if (already.has(key)) continue;
          already.add(key);
          insert.run({
            lib: p.libraryId,
            id: book.calibreId,
            uuid: book.uuid,
            field: prop.field,
            old: JSON.stringify(prop.old ?? null),
            new: JSON.stringify(prop.new ?? null),
            source: prop.source,
            evidence: JSON.stringify({
              title: book.title,
              authors: book.authors,
              group: prop.group,
              reason: prop.reason,
              extra: prop.extra ?? null,
              ...(prop.fit ? { fit: prop.fit } : {}),
              lastModified: book.lastModified,
              epub: { path: ev.path, size: ev.size, mtimeMs: ev.mtimeMs },
              cover:
                prop.field === 'cover' && ev.file?.cover
                  ? {
                      entry: ev.file.cover.entry,
                      sha256: ev.file.cover.sha256,
                      hadCover: book.hasCover,
                    }
                  : undefined,
            }),
            class: prop.class,
            reason: prop.reason,
            analysis: p.analysisId,
            now,
          });
        }
      }
      // The cursor is saved with the proposals, never after a yield.
      this.save(p, 'analysing');
    })();
    await yieldNow();
    return p;
  }

  private finishPropose(p: Stage2Progress): Stage2Progress {
    const db = this.deps.cleanup;
    const snap = this.loadSnapshot(p.libraryId);
    const settings = getSettings(db);
    const fields: Stage2Progress['fields'] = {};
    for (const r of db
      .prepare(
        `SELECT field, class, COUNT(*) AS n FROM proposed_changes WHERE stage = 2 AND analysis_id = ?
         GROUP BY field, class`,
      )
      .all(p.analysisId) as { field: string; class: 'auto' | 'review'; n: number }[]) {
      (fields[r.field] ??= { auto: 0, review: 0 })[r.class] = r.n;
    }
    p.fields = fields;
    p.sources = Object.fromEntries(
      (
        db
          .prepare(
            `SELECT source || ':' || class AS k, COUNT(*) AS n FROM proposed_changes WHERE stage = 2
             AND analysis_id = ? GROUP BY source, class`,
          )
          .all(p.analysisId) as { k: string; n: number }[]
      ).map((r) => [r.k, r.n]),
    );
    p.booksWithChanges = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT calibre_id) AS n FROM proposed_changes WHERE stage = 2 AND analysis_id = ?
           AND class = 'auto'`,
        )
        .get(p.analysisId) as { n: number }
    ).n;
    p.folderMoves = (
      db
        .prepare(
          `SELECT COUNT(DISTINCT calibre_id) AS n FROM proposed_changes WHERE stage = 2 AND analysis_id = ?
           AND class = 'auto' AND (field = 'title'
             OR (field = 'authors' AND json_extract(new_json, '$[0]') IS NOT json_extract(old_json, '$[0]')))`,
        )
        .get(p.analysisId) as { n: number }
    ).n;
    // Apply groups over the whole library (for the page and the dry-run report).
    const groups: Stage2Progress['groups'] = { title: {}, authors: {} };
    let books = 0;
    let unknownJa = 0;
    for (const book of snap.books.values()) {
      if (!book.filePath) continue;
      const ev = loadEvidence(db, p.libraryId, book.uuid);
      if (!ev?.file) continue;
      books += 1;
      const cal = this.calFacts(p.libraryId, book, ev);
      const tg = this.lang.titleGroup(cal, ev.file);
      const ag = this.lang.authorGroup(cal, ev.file);
      groups.title[tg] = (groups.title[tg] ?? 0) + 1;
      groups.authors[ag] = (groups.authors[ag] ?? 0) + 1;
      if (book.authors.some((a) => a.trim() === '不明')) unknownJa += 1;
    }
    p.books = books;
    p.groups = groups;
    p.calibreUnknownJa = unknownJa;
    const gate = this.gateNow(p, true);
    if (gate) this.reviewAlarm(p, gate, settings);
    p.phase = 'done';
    p.finishedAt = Date.now();
    this.deps.log?.(
      `Cleanup stage 2: analysis done: ${p.books} books, ${p.booksWithChanges} with changes, ${p.folderMoves} folder moves`,
    );
    return p;
  }

  /** The labeled books as scored books (their current Calibre record and file evidence). */
  labeledBooks(p: Stage2Progress): {
    books: ScoredBook[];
    missing: number;
    error: string | null;
    /** Nobody made the usual labels file: nothing to check against, and no fault. */
    none?: boolean;
  } {
    const { gold, error, missing: absent } = this.gold();
    // The usual file nobody made (one Settings names must be there).
    const none = absent === true && !getSettings(this.deps.cleanup).gate.labeledBooksFile;
    if (!gold) return { books: [], missing: 0, error, none };
    const snap = this.loadSnapshot(p.libraryId);
    const settings = getSettings(this.deps.cleanup);
    const spelling = spellingLookup(snap.names);
    const mapped = this.labeledNow(p.libraryId, snap, Object.keys(gold));
    const out: ScoredBook[] = [];
    let missing = 0;
    for (const [goldId, calibreId] of mapped) {
      const book = snap.books.get(calibreId);
      const ev = book ? loadEvidence(this.deps.cleanup, p.libraryId, book.uuid) : null;
      if (!book || !ev?.file) {
        missing += 1;
        continue;
      }
      const cal = this.calFacts(p.libraryId, book, ev);
      out.push({
        id: goldId,
        gold: gold[goldId],
        cal,
        file: ev.file,
        proposals: this.proposalsFor(book, ev, settings, spelling),
        before: this.beforeStage2(p.libraryId, book.uuid, cal.owned),
      });
    }
    return { books: out, missing, error: null };
  }

  /** Evaluates the gate, stores it as the stage's precision and (when final) applies its pauses. */
  gateNow(p: Stage2Progress, final: boolean): GateResult | null {
    const db = this.deps.cleanup;
    const { books, missing, error, none } = this.labeledBooks(p);
    if (none) {
      p.labelsError = null;
      if (final) noLabelsMade(db, this.deps.libraryId);
      updateStage(db, this.deps.libraryId, 2, {
        precision: { gate: null, final, labelsError: null },
      });
      return null;
    }
    if (error) {
      p.labelsError = error;
      pauseForMissingLabels(db, this.deps.libraryId, error);
      updateStage(db, this.deps.libraryId, 2, { precision: { gate: null, labelsError: error } });
      return null;
    }
    // One gate across the libraries: this library's labeled books with the others' (saved by
    // their own analyses); with one library it is the gate as before.
    saveGatePart(db, 2, 'books', this.deps.libraryId, { books, missing });
    const parts = gateParts<{ books: ScoredBook[]; missing: number }>(
      db,
      2,
      'books',
      this.deps.libraryId,
    );
    const all = parts.flatMap((x) => x.data.books);
    const missed = parts.reduce((a, x) => a + x.data.missing, 0);
    const gate =
      this.lang.labels === 'sha256'
        ? evaluateGateEn(all as unknown as EnScoredBook[], missed, getSettings(db))
        : evaluateGate(all, missed, getSettings(db));
    updateStage(db, this.deps.libraryId, 2, { precision: { gate, final, labelsError: null } });
    if (final) applyGate(db, this.deps.libraryId, gate);
    return gate;
  }

  /** A field whose share of review results is far above the labeled books' pauses (plan section 1). */
  private reviewAlarm(p: Stage2Progress, gate: GateResult, settings: CleanupSettings): void {
    const db = this.deps.cleanup;
    const books = Math.max(1, p.books);
    for (const field of Object.keys(p.fields)) {
      const review = (
        db
          .prepare(
            `SELECT COUNT(DISTINCT calibre_id) AS n FROM proposed_changes WHERE stage = 2 AND analysis_id = ?
             AND field = ? AND class = 'review'`,
          )
          .get(p.analysisId, field) as { n: number }
      ).n;
      const library = (100 * review) / books;
      const sample = gate.reviewShare[field] ?? 0;
      const current = listFieldPauses(db, this.deps.libraryId, 2).find((x) => x.field === field);
      if (library - sample > settings.reviewAlarmPercent) {
        pauseField(
          db,
          this.deps.libraryId,
          2,
          field,
          'review_alarm',
          `${library.toFixed(1)} % of the library's books have this field in review, against ${sample.toFixed(1)} % of the labeled books (alarm above ${settings.reviewAlarmPercent} points). Look at the review list, then resume.`,
        );
      } else if (current?.reason === 'review_alarm') {
        resumeField(db, this.deps.libraryId, 2, field);
      }
    }
  }
}

/**
 * R5's correction of a field stage 2 itself wrote: only when every stage-2 record of the field is
 * an applied write nobody decided, and Calibre still holds what R5 corrects as stage 2 wrote it
 * (the languages or publisher; for identifiers the ISBN, other ids may have been added since).
 */
export function mayCorrect(prop: FieldProposal, written: string | undefined): boolean {
  if (!prop.corrects || written === undefined) return false;
  let w: unknown;
  try {
    w = JSON.parse(written);
  } catch {
    return false;
  }
  if (prop.field === 'identifiers') {
    const isbn = (prop.old as Record<string, string> | null)?.isbn;
    return !!isbn && (w as Record<string, string> | null)?.isbn === isbn;
  }
  return JSON.stringify(w) === JSON.stringify(prop.old ?? null);
}
