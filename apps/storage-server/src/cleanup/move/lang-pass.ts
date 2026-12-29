/**
 * Move books by language (move-by-language.md, the user's answers 2026-12-08): books whose text
 * is English move from the Japanese cleanup libraries to the cleanup library whose language in
 * the reader is English, through the manga move's batches (stage 11, move-batches.ts: export,
 * add with every field, check, remove; Undo moves a book back; the reader keeps the same book).
 * Its own Off / Preview / On on /cleanup (lang-state.ts).
 *
 *   read    each book of the source libraries read once by the reader processes (the words
 *           bundle: the whole book as the reader imports it) and its letters counted by script
 *           (language.ts; lang_facts, read again only when its EPUB's size or the bundle
 *           changes). Picture books (the manga move's tags) and books without an EPUB are not
 *           read. Nothing is read while a Calibre batch is written.
 *   select  each read book decided (language.ts decideLanguage); a book to move or review is a
 *           stage-11 proposal under `lang-move:<run>` (old: the source folder, new: the
 *           target's); a book to move that can't be moved safely is held (as the manga move:
 *           not in the reader's index, a name too long); Japanese text, picture books and other
 *           languages are only counted (lang_facts.outcome).
 *   spot    every automatic move while there are at most `langMove.spotAll`, else 30 (Q7 (a));
 *           in Preview the pass stops here; On only with every book marked and none wrong.
 *   write   (On) move batches one at a time, one source and target per batch.
 *   done    until a source's snapshot changes: then the books new or changed are read and
 *           decided again (a new round of the same run).
 *
 * Sources: every cleanup library whose language has rules and isn't English. The target: the one
 * cleanup library whose language in the reader is English (none or two: the books stay, listed
 * as "no library for this language"). Never a book the manga move took or will take (its tags),
 * never one with an open move, never one moved back by Undo. A book held in the manga move's
 * review waits for your answer there (listed on the card); "Keep it here" lets this rule take it.
 */
import { canonicalTag } from '../stage5/tag-names';
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { snapshotFile } from '../../calibre/indexer';
import { getLibrary, listLibraries } from '../../calibre/libraries';
import { openSourceDatabase, resolveInside } from '../../calibre/source-fs';
import type { Stage3Reader } from '../../counts/book-text-worker';
import { arrivalsDoneBooks, arrivalsHoldStamp } from '../arrivals/held-books';
import type { BatchRow, BatchService } from '../batches';
import { calibreNameBytes, NAME_MAX_BYTES } from '../calibre-names';
import { MOVE_STAGE } from '../field-stages';
import { getSettings } from '../settings';
import { Pacer } from '../stage1';
import { markedLanguage } from '../edits/yours';
import {
  factsCurrent,
  langFactsOf,
  readLangBooks,
  readColumnLabels,
  readTitles,
  type LangBook,
  type LangFacts,
  readLangBooksFrom,
} from './lang-books';
import {
  emptyLangMoveProgress,
  getLangMoveState,
  LANG_MOVE_PREFIX,
  langMoveAnalysisId,
  resumeLangMove,
  saveLangMoveProgress,
  setLangMoveMode,
  type LangMovePhase,
  type LangMoveProgress,
  type LangMoveState,
} from './lang-state';
import {
  decideLanguage,
  LANG_REASON_TEXT,
  titleKey,
  type LangDecision,
  type LangReason,
} from './language';
import type { MoveEvidence } from './move-batches';
import {
  HOLD_TEXT as MOVE_HOLD_TEXT,
  readReaderFacts,
  type HoldReason as MoveHold,
} from './select';
import { found, listDb } from '../list-search';

/**
 * The move rows that keep the rule from proposing a book: either rule's proposal (proposed,
 * queued, moved, kept, undone) or a book moved back by Undo; but never a manga move's review item
 * you kept: "Keep it here" on the manga card says "not to manga-library" only (the user,
 * 2026-12-08), so the language rule takes such a book. An open manga review item is waited for
 * (`MANGA_REVIEW_OPEN_SQL`).
 */
const BLOCKING_MOVE_SQL = `SELECT 1 FROM proposed_changes WHERE library_id = @lib AND calibre_uuid = @uuid
     AND stage = ${MOVE_STAGE} AND state IN ('proposed', 'queued', 'applied', 'kept', 'undone')
     AND NOT (source = 'move' AND class = 'review' AND state = 'kept')
   UNION ALL
   SELECT 1 FROM calibre_moves WHERE from_library_id = @lib AND back_uuid = @uuid AND state = 'undone'
   LIMIT 1`;

/**
 * An open review item of the manga move (held, no answer yet): the book waits for your answer on
 * the manga card, listed on this card (a stale one: 74180, held when it carried 画像のみ, which
 * stage 5 took off later).
 */
const MANGA_REVIEW_OPEN_SQL = `SELECT 1 FROM proposed_changes WHERE library_id = @lib AND calibre_uuid = @uuid
     AND stage = ${MOVE_STAGE} AND source = 'move' AND class = 'review' AND state = 'proposed'
   LIMIT 1`;

/** How many books waiting on the manga move's review the card names. */
const MANGA_WAITS_KEPT = 100;

/**
 * Why a book the rule moves is held for review instead: the manga move's holds, and a value in a
 * column the target library doesn't have (the user's answer to Q8: such a book doesn't move; the
 * sidecar refuses it too, move.ts missingColumns, but a refusal fails its batch and pauses the run).
 */
export type HoldReason = MoveHold | 'no_column';
export const HOLD_TEXT: Record<HoldReason, string> = {
  ...MOVE_HOLD_TEXT,
  no_column: 'It has a value in a column the library it would move to does not have',
};
import type { MoveMode } from './state';

/** The spot check's size when there are more automatic moves than `langMove.spotAll`. */
export const LANG_SPOT_SIZE = 30;
/** Books of the snapshot looked at per step (read list, selection). */
const PAGE = 500;
/** A read step's length: the reads go on in the reader processes meanwhile. */
const READ_STEP_MS = 3_000;
/** The language the rule moves books to (the reader's language code, primary subtag). */
export const LANG_TARGET = 'en';

export type LangMoveStep = 'more' | 'wait' | 'idle';

export interface LangMoveDeps {
  db: Database.Database;
  main: Database.Database;
  cacheDir: string;
  /** The Calibre root (the reader's libraries are folders under it); null: nothing is read. */
  calibreDir: string | null;
  batches: BatchService;
  /** The cleanup's libraries in order, each with whether its language has rules. */
  libraries: () => { id: string; hasRules: boolean }[];
  /** The reader processes started with the words bundle. */
  reader: () => Stage3Reader;
  /** The words bundle's build id (a new bundle reads every book again). */
  build: () => string;
  /** A Calibre batch is being written (nothing is read meanwhile). */
  calibreWriting: () => boolean;
  /** Why a write must wait now (a batch open, stages writing, checks, the target). */
  writeWait: (lib: string, target: string) => string | null;
  withData: (bookIds: string[]) => Set<string>;
  /** A new-arrivals run of this library is going (its own books are its run's). */
  arrivalsRunning?: (lib: string) => boolean;
  log?: (m: string) => void;
}

/** What a language move's proposal keeps (MoveEvidence plus the decision). */
export interface LangMoveEvidence extends MoveEvidence {
  lang: {
    outcome: LangDecision['outcome'];
    reason: LangReason;
    jaShare: number;
    englishShare: number;
    letters: number;
    marked: string[];
    sampleEn: string;
    sampleJa: string;
  };
}

/** A book as the card's lists show it. */
export interface LangMoveBookView {
  changeId: number;
  libraryId: string;
  calibreId: number;
  uuid: string;
  title: string;
  authors: string[];
  series: string | null;
  tags: string[];
  formats: string[];
  marked: string[];
  reason: LangReason;
  reasonText: string;
  hold: HoldReason | null;
  holdText: string | null;
  holdDetail: string | null;
  jaShare: number;
  englishShare: number;
  letters: number;
  sampleEn: string;
  sampleJa: string;
  readerBookId: string | null;
  readerHasData: boolean;
  state: string;
  klass: string;
  decidedBy: string | null;
  verdict?: 'right' | 'wrong' | null;
}

/** The primary subtag of a reader library's language ('ja-JP' -> 'ja'). */
export function langCode(language: string | null | undefined): string {
  return (language ?? '').trim().toLowerCase().split(/[-_]/)[0] ?? '';
}

const orderKeyOf = (run: number) => (uuid: string) =>
  createHash('sha256').update(`lang-move:${run}:${uuid}`).digest('hex');

interface ReadItem {
  lib: string;
  book: LangBook;
}

/** Why a book the rule moves is held for review instead (not in the reader; a name too long). */
function holdOf(
  b: LangBook,
  d: LangDecision,
  r: object | null,
  targetColumns: ReadonlySet<string> | null,
): { hold: HoldReason | null; holdDetail: string | null } {
  if (d.outcome !== 'move') return { hold: null, holdDetail: null };
  if (!r) return { hold: 'not_in_reader', holdDetail: null };
  const lacking = targetColumns ? b.columns.filter((c) => !targetColumns.has(c)) : [];
  if (lacking.length)
    return { hold: 'no_column', holdDetail: lacking.map((c) => `#${c}`).join(', ') };
  // The target folder's name: the longest Calibre id the content server can give (7 digits).
  const bytes = calibreNameBytes(9_999_999, b.title, b.authors[0] ?? '');
  return bytes > NAME_MAX_BYTES
    ? { hold: 'too_long', holdDetail: `${bytes} bytes` }
    : { hold: null, holdDetail: null };
}

/** New arrivals: what the rule would do with a run's books (nothing written). */
export interface LangArrivalPlan {
  /** Books read and decided, of the run's books. */
  checked: number;
  /** The books it moves (automatic, nothing holds them). */
  auto: string[];
  /** Books for review on the card (the bilingual band, a same title, a hold). */
  review: number;
  /** Books moved or proposed before (either rule), never proposed again. */
  already: number;
  /** The other outcomes (stays, other), by reason. */
  other: Record<string, number>;
}

export class LangMovePass {
  private readonly db: Database.Database;
  /** The read list being made (pages of each source) and read. */
  private scan: {
    run: number;
    lib: number;
    afterId: number;
    list: ReadItem[];
    made: boolean;
    /** Kept here: reads finish after the step that started them returned. */
    done: number;
    failed: number;
    problem: string | null;
  } | null = null;
  /** The manga move's tags, lower case (read once per step: settings are copied on each read). */
  private pictureTags: Set<string> = new Set();
  private inFlight = new Map<string, Promise<void>>();
  private pacer: { rate: number; pacer: Pacer } | null = null;
  /** The selection's position (the source and the last Calibre id decided). */
  private selecting: {
    run: number;
    lib: number;
    afterId: number;
    titles: Map<string, Set<string>>;
    /** The source's books the new arrivals are done with (null: nothing held; unset: not read). */
    arrivals?: Map<string, boolean> | null;
  } | null = null;

  constructor(private readonly deps: LangMoveDeps) {
    this.db = deps.db;
  }

  // ---- the libraries ----

  private readerLanguage(libraryId: string): string {
    return langCode(listLibraries(this.deps.main).find((l) => l.id === libraryId)?.language);
  }

  /** The source libraries: rules, and not the target's language. */
  sources(): string[] {
    return this.deps
      .libraries()
      .filter((l) => l.hasRules && this.readerLanguage(l.id) !== LANG_TARGET)
      .map((l) => l.id);
  }

  /** The cleanup libraries of the target language (the move needs exactly one). */
  targets(): string[] {
    return this.deps
      .libraries()
      .filter((l) => this.readerLanguage(l.id) === LANG_TARGET)
      .map((l) => l.id);
  }

  target(): string | null {
    const t = this.targets();
    return t.length === 1 ? t[0] : null;
  }

  state(): LangMoveState {
    return getLangMoveState(this.db);
  }

  setMode(mode: MoveMode): void {
    if (mode === 'on' && !this.spotPassed())
      throw new Error('Switch On only after the spot check: every book marked, none wrong');
    setLangMoveMode(this.db, mode);
    this.deps.log?.(`Move books by language: ${mode === 'analyse' ? 'Preview' : mode}`);
  }

  resume(): void {
    resumeLangMove(this.db);
  }

  /** Reads and selects again (a new run; facts kept, moved books stay moved). */
  again(): void {
    const p = this.state().progress;
    this.db
      .prepare(
        `DELETE FROM proposed_changes WHERE stage = ${MOVE_STAGE} AND analysis_id = ?
           AND state IN ('proposed', 'skipped') AND batch_id IS NULL`,
      )
      .run(langMoveAnalysisId(p.run));
    this.db.prepare('DELETE FROM calibre_lang_move_spot').run();
    this.scan = null;
    this.selecting = null;
    resumeLangMove(this.db);
    saveLangMoveProgress(this.db, emptyLangMoveProgress(p.run + 1));
  }

  private snapshotMtime(lib: string): number | null {
    try {
      return Math.round(fs.statSync(snapshotFile(this.deps.cacheDir, lib)).mtimeMs);
    } catch {
      return null;
    }
  }

  private next(p: LangMoveProgress, phase: LangMovePhase): void {
    p.phase = phase;
    p.phaseStartedAt = Date.now();
    p.error = null;
    if (phase === 'done') p.finishedAt = Date.now();
  }

  /** One step; 'idle' when there is nothing to do now. */
  async step(shouldStop: () => boolean = () => false): Promise<LangMoveStep> {
    const st = this.state();
    if (st.mode === 'off') return 'idle';
    let p = st.progress;
    if (st.pausedReason) return 'idle';
    const sources = this.sources();
    if (sources.length === 0) {
      p.waiting = 'No cleanup library to move books from';
      saveLangMoveProgress(this.db, p);
      return 'idle';
    }
    if (p.phase === 'done') {
      const changed =
        sources.some((lib) => {
          const m = this.snapshotMtime(lib);
          return m !== null && m !== p.snapshots[lib];
        }) ||
        // Books left to a new-arrivals run: looked at again once a run finishes or the
        // arrivals' mode changes (a finished On run is done with its books).
        ((p.counts.forArrivals ?? 0) > 0 &&
          sources.some((lib) => arrivalsHoldStamp(this.db, lib) !== p.arrivalStamps?.[lib])) ||
        // Books waiting on the manga move's review: looked at again once one has an answer.
        this.mangaAnswered(p);
      if (!changed) return 'idle';
      p = {
        ...p,
        counts: { ...emptyLangMoveProgress().counts, alreadyMoved: p.counts.alreadyMoved },
        read: { done: 0, total: 0, failed: 0, startedAt: null },
        select: { done: 0, total: 0 },
        write: { ...p.write, waiting: null, startedAt: null, movedAtStart: null },
      };
      this.scan = null;
      this.selecting = null;
      this.next(p, 'read');
    }
    p.startedAt ??= Date.now();
    p.phaseStartedAt ??= Date.now();
    this.pictureTags = new Set(
      getSettings(this.db).move.tags.map((t) => canonicalTag(t).toLowerCase()),
    );
    const phase = p.phase;
    const t0 = performance.now();
    let r: LangMoveStep = 'idle';
    try {
      p.waiting = null;
      if (p.phase === 'read') r = await this.readStep(p, sources, shouldStop);
      else if (p.phase === 'select') r = this.selectStep(p, sources);
      else if (p.phase === 'spot') r = this.spotStep(p, st.mode);
      else if (p.phase === 'write')
        r = st.mode === 'on' ? await this.writeStep(p, sources, shouldStop) : 'idle';
    } catch (err) {
      p.error = String((err as Error).message ?? err).slice(0, 500);
      this.deps.log?.(`Move books by language failed: ${p.error}`);
      r = 'idle';
    } finally {
      const ms = performance.now() - t0;
      const t = ((p.times ??= {})[phase] ??= { n: 0, maxMs: 0, totalMs: 0 });
      t.n++;
      t.maxMs = Math.max(t.maxMs, Math.round(ms));
      t.totalMs += Math.round(ms);
      saveLangMoveProgress(this.db, p);
    }
    return r;
  }

  // ---- read ----

  private libraryDir(lib: string): string | null {
    const l = getLibrary(this.deps.main, lib);
    return l && this.deps.calibreDir ? path.join(this.deps.calibreDir, l.folder) : null;
  }

  /**
   * Whether a book left waiting on the manga move's review has an answer now ("Keep it here",
   * "Move it anyway", or the item gone): the rule then looks again. One indexed read per book.
   */
  private mangaAnswered(p: LangMoveProgress): boolean {
    if (!p.mangaWaits?.length) return false;
    const open = this.db.prepare(MANGA_REVIEW_OPEN_SQL);
    return p.mangaWaits.some((w) => !open.get({ lib: w.lib, uuid: w.uuid }));
  }

  /** Whether a book is the manga move's (its tags): a picture book, never moved by language. */
  private pictureBook(b: LangBook): boolean {
    return b.tags.some((t) => this.pictureTags.has(t.toLowerCase()));
  }

  private async readStep(
    p: LangMoveProgress,
    sources: string[],
    shouldStop: () => boolean,
  ): Promise<LangMoveStep> {
    const build = this.deps.build();
    if (!this.scan || this.scan.run !== p.run) {
      this.scan = {
        run: p.run,
        lib: 0,
        afterId: 0,
        list: [],
        made: false,
        done: 0,
        failed: 0,
        problem: null,
      };
      p.read = { done: 0, total: 0, failed: 0, startedAt: null };
      p.select = { done: 0, total: 0 };
    }
    const scan = this.scan;
    p.read.done = scan.done;
    p.read.failed = scan.failed;
    if (scan.problem) p.waiting = scan.problem;
    // The list of books to read, a few pages per step (each page: one snapshot read and its
    // facts by key).
    if (!scan.made) {
      for (let pages = 0; pages < 4 && !scan.made; pages++) {
        const lib = sources[scan.lib];
        if (!lib) {
          scan.made = true;
          break;
        }
        const file = snapshotFile(this.deps.cacheDir, lib);
        if (this.snapshotMtime(lib) === null) {
          p.waiting = "The reader's copy of a library isn't there yet";
          return 'idle';
        }
        p.snapshots[lib] = this.snapshotMtime(lib)!;
        const books = readLangBooks(file, scan.afterId, PAGE);
        if (books.length === 0) {
          scan.lib++;
          scan.afterId = 0;
          continue;
        }
        scan.afterId = books[books.length - 1].calibreId;
        p.select.total += books.length;
        const facts = langFactsOf(
          this.db,
          lib,
          books.map((b) => b.uuid),
        );
        for (const b of books) {
          if (!b.epubPath || this.pictureBook(b)) continue;
          if (factsCurrent(facts.get(b.uuid), b, build)) continue;
          scan.list.push({ lib, book: b });
        }
      }
      p.read.total = scan.done + scan.list.length + this.inFlight.size;
      if (!scan.made) return 'more';
      p.read.startedAt ??= Date.now();
    }
    if (scan.list.length === 0 && this.inFlight.size === 0) {
      this.next(p, 'select');
      return 'more';
    }
    const settings = getSettings(this.db);
    const rate = settings.pacing.readMbPerSecond * 1024 * 1024;
    if (!this.pacer || this.pacer.rate !== rate) this.pacer = { rate, pacer: new Pacer(rate) };
    const deadline = Date.now() + READ_STEP_MS;
    while (Date.now() < deadline) {
      if (shouldStop()) break;
      if (this.deps.calibreWriting()) {
        p.waiting = 'Waiting while a Calibre batch is written (reading the disk would slow it)';
        break;
      }
      while (this.inFlight.size < settings.langMove.readAtOnce && scan.list.length > 0) {
        const item = scan.list.shift()!;
        const key = `${item.lib}:${item.book.uuid}`;
        const job = this.readOne(item, build, scan)
          .catch((err: unknown) => {
            // Never a rejection left unhandled (it would stop the server): said on the card.
            scan.problem = `A book couldn't be read: ${String((err as Error)?.message ?? err).slice(0, 300)}`;
          })
          .finally(() => this.inFlight.delete(key));
        this.inFlight.set(key, job);
      }
      if (this.inFlight.size === 0) break;
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        ...this.inFlight.values(),
        new Promise((r) => (timer = setTimeout(r, Math.max(0, deadline - Date.now())))),
      ]);
      clearTimeout(timer);
    }
    p.read.done = scan.done;
    p.read.failed = scan.failed;
    p.read.total = scan.done + scan.list.length + this.inFlight.size;
    if (scan.problem) p.waiting = scan.problem;
    return 'more';
  }

  /** Reads one book and keeps its facts (an error is kept too: read again only on a change). */
  private async readOne(
    item: ReadItem,
    build: string,
    scan: { done: number; failed: number; problem: string | null },
  ): Promise<void> {
    const dir = this.libraryDir(item.lib);
    const b = item.book;
    const put = (
      f: {
        kana: number;
        kanji: number;
        latin: number;
        hangul: number;
        latinWords: number;
        commonWords: number;
        sampleEn: string;
        sampleJa: string;
      } | null,
      ms: number | null,
      error: string | null,
    ) =>
      this.db
        .prepare(
          `INSERT OR REPLACE INTO lang_facts (library_id, calibre_uuid, calibre_id, last_modified,
             epub_size, build, kana, kanji, latin, hangul, latin_words, common_words, sample_en,
             sample_ja, read_ms, error, read_at, outcome, reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        )
        .run(
          item.lib,
          b.uuid,
          b.calibreId,
          b.lastModified,
          b.epubSize,
          build,
          f?.kana ?? 0,
          f?.kanji ?? 0,
          f?.latin ?? 0,
          f?.hangul ?? 0,
          f?.latinWords ?? 0,
          f?.commonWords ?? 0,
          f ? f.sampleEn : null,
          f ? f.sampleJa : null,
          ms,
          error,
          Date.now(),
        );
    if (!dir || !b.epubPath) return;
    const reader = this.deps.reader();
    if (!reader.script) {
      scan.problem = 'The reader processes cannot read a language';
      return;
    }
    const out = await reader.script(resolveInside(dir, b.epubPath));
    if (!out.ok) {
      if (out.stopped || out.code === 'start_failed') return; // read again later
      put(null, null, `${out.code}: ${out.message}`.slice(0, 500));
      scan.done++;
      scan.failed++;
      return;
    }
    await this.pacer?.pacer.take(out.data.bytesRead);
    // Samples are kept only for a book whose Japanese share leaves it a candidate (the review
    // list shows them); of every other book only the counts.
    const letters = out.data.kana + out.data.kanji + out.data.latin + out.data.hangul;
    const ja = letters ? (out.data.kana + out.data.kanji) / letters : 1;
    const keep = ja <= getSettings(this.db).langMove.reviewMarkedBelowJa;
    put(
      {
        ...out.data,
        sampleEn: keep ? out.data.sampleEn : '',
        sampleJa: keep ? out.data.sampleJa : '',
      },
      out.data.durationMs,
      null,
    );
    scan.done++;
  }

  // ---- select ----

  /** The target's titles (normalized), per target library. */
  private targetTitles(target: string): Set<string> {
    const s = this.selecting!;
    let set = s.titles.get(target);
    if (!set) {
      const file = snapshotFile(this.deps.cacheDir, target);
      set = new Set(fs.existsSync(file) ? readTitles(file).map(titleKey) : []);
      s.titles.set(target, set);
    }
    return set;
  }

  /** The decision for one read book (null: no facts, or none usable). */
  decideBook(
    lib: string,
    b: LangBook,
    target: string | null,
    facts: LangFacts | undefined,
    titles: Set<string> | null,
  ): LangDecision | null {
    if (!facts) return null;
    const settings = getSettings(this.db).langMove;
    if (facts.error)
      return { outcome: 'other', reason: 'unreadable', jaShare: 0, letters: 0, englishShare: 0 };
    return decideLanguage(
      {
        counts: facts,
        marked: b.languages,
        yours: markedLanguage(this.db, lib, b.uuid),
        pictureBook: this.pictureBook(b),
        hasTarget: target !== null && target !== lib,
        sameTitleInTarget: !!titles && titles.has(titleKey(b.title)),
      },
      settings,
    );
  }

  private selectStep(p: LangMoveProgress, sources: string[]): LangMoveStep {
    if (!this.selecting || this.selecting.run !== p.run) {
      this.selecting = { run: p.run, lib: 0, afterId: 0, titles: new Map() };
      p.select.done = 0;
      p.counts.forArrivals = 0;
      p.arrivalStamps = {};
      p.counts.forManga = 0;
      p.mangaWaits = [];
    }
    const s = this.selecting;
    const target = this.target();
    const lib = sources[s.lib];
    if (!lib) {
      // Counted once the round is in: the run's open proposals (a book proposed again in a later
      // round is counted once) and the facts' outcomes.
      p.counts = { ...p.counts, ...this.openCounts(p.run) };
      p.counts.alreadyMoved = this.movedCount();
      this.selecting = null;
      this.next(p, 'spot');
      return 'more';
    }
    if (s.arrivals === undefined) {
      // A book a new-arrivals run hasn't finished with is the run's: the run reads and moves it
      // and the English library's run takes it in (Q6). Left here; looked at again after the run.
      (p.arrivalStamps ??= {})[lib] = arrivalsHoldStamp(this.db, lib);
      s.arrivals = arrivalsDoneBooks(this.db, lib);
    }
    const books = readLangBooks(snapshotFile(this.deps.cacheDir, lib), s.afterId, PAGE);
    if (books.length === 0) {
      s.lib++;
      s.afterId = 0;
      s.arrivals = undefined;
      return 'more';
    }
    s.afterId = books[books.length - 1].calibreId;
    p.select.done += books.length;
    p.select.total = Math.max(p.select.total, p.select.done);
    const facts = langFactsOf(
      this.db,
      lib,
      books.map((b) => b.uuid),
    );
    const titles = target && target !== lib ? this.targetTitles(target) : null;
    const decided: { book: LangBook; d: LangDecision }[] = [];
    const setOutcome = this.db.prepare(
      'UPDATE lang_facts SET outcome = ?, reason = ? WHERE library_id = ? AND calibre_uuid = ?',
    );
    this.db.transaction(() => {
      for (const b of books) {
        if (s.arrivals && s.arrivals.get(b.uuid) !== true) {
          p.counts.forArrivals = (p.counts.forArrivals ?? 0) + 1;
          continue;
        }
        const d = this.decideBook(lib, b, target, facts.get(b.uuid), titles);
        if (!d) continue;
        p.counts.books++;
        setOutcome.run(d.outcome, d.reason, lib, b.uuid);
        if (d.outcome === 'move' || d.outcome === 'review') decided.push({ book: b, d });
        else if (d.outcome === 'other')
          p.counts.other[d.reason] = (p.counts.other[d.reason] ?? 0) + 1;
      }
    })();
    if (decided.length && target) this.propose(lib, target, langMoveAnalysisId(p.run), decided, p);
    return 'more';
  }

  /**
   * Proposes a move (or a review item) for each decided book that has none yet: a book with any
   * move proposal before (proposed, queued, moved, kept, undone: either rule), or moved back by
   * Undo, is never proposed again.
   */
  propose(
    lib: string,
    target: string,
    analysisId: string,
    decided: { book: LangBook; d: LangDecision }[],
    p: LangMoveProgress | null,
    now = Date.now(),
  ): { auto: number; review: number } {
    const facts = langFactsOf(
      this.db,
      lib,
      decided.map((x) => x.book.uuid),
    );
    const reader = readReaderFacts(
      this.deps.main,
      lib,
      decided.map((x) => ({ uuid: x.book.uuid, epubSize: x.book.epubSize })),
      this.deps.withData,
    );
    const targetFolder = getLibrary(this.deps.main, target)?.folder ?? target;
    const targetColumns = this.targetColumns(target);
    const sourceFolder = getLibrary(this.deps.main, lib)?.folder ?? lib;
    const has = this.db.prepare(BLOCKING_MOVE_SQL);
    const mangaOpen = this.db.prepare(MANGA_REVIEW_OPEN_SQL);
    const insert = this.db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json,
         new_json, source, evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
       VALUES (${MOVE_STAGE}, ?, ?, ?, 'book', ?, ?, 'language', ?, ?, ?, 'proposed', ?, ?, ?)`,
    );
    const out = { auto: 0, review: 0 };
    this.db.transaction(() => {
      for (const { book: b, d } of decided) {
        if (mangaOpen.get({ lib, uuid: b.uuid })) {
          if (p) {
            p.counts.forManga = (p.counts.forManga ?? 0) + 1;
            const waits = (p.mangaWaits ??= []);
            if (waits.length < MANGA_WAITS_KEPT) waits.push({ lib, uuid: b.uuid, title: b.title });
          }
          continue;
        }
        if (has.get({ lib, uuid: b.uuid })) {
          if (p) p.counts.alreadyMoved++;
          continue;
        }
        const r = reader.get(b.uuid) ?? null;
        const { hold, holdDetail } = holdOf(b, d, r, targetColumns);
        const f = facts.get(b.uuid);
        const ev: LangMoveEvidence = {
          title: b.title,
          authors: b.authors,
          series: b.series,
          formats: b.formats,
          tags: b.tags,
          matched: [],
          lastModified: b.lastModified,
          epubPath: b.epubPath,
          epubSize: b.epubSize,
          chars: r?.chars ?? null,
          hold,
          holdDetail,
          readerBookId: r?.bookId ?? null,
          readerHasData: r?.hasData ?? false,
          targetLibraryId: target,
          lang: {
            outcome: d.outcome,
            reason: d.reason,
            jaShare: d.jaShare,
            englishShare: d.englishShare,
            letters: d.letters,
            marked: b.languages,
            sampleEn: f?.sampleEn ?? '',
            sampleJa: f?.sampleJa ?? '',
          },
        };
        const auto = d.outcome === 'move' && !hold;
        insert.run(
          lib,
          b.calibreId,
          b.uuid,
          JSON.stringify(sourceFolder),
          JSON.stringify(targetFolder),
          JSON.stringify(ev),
          auto ? 'auto' : 'review',
          auto ? null : hold ? HOLD_TEXT[hold] : LANG_REASON_TEXT[d.reason],
          analysisId,
          now,
          now,
        );
        if (auto) out.auto++;
        else out.review++;
      }
    })();
    return out;
  }

  // ---- new arrivals ----

  /**
   * New arrivals (the user's answer to Q6: an English book is added, the Japanese stages 2-5
   * leave it, it is moved in the same run and the English run decides it): the language of a
   * run's books (Calibre ids in the source's snapshot), read where not known, for at most
   * READ_STEP_MS a call. `left` > 0: call again (the facts read are kept).
   */
  async arrivalBooks(
    lib: string,
    ids: number[],
    shouldStop: () => boolean,
  ): Promise<{ left: number; total: number; decided: { book: LangBook; d: LangDecision }[] }> {
    const build = this.deps.build();
    this.pictureTags = new Set(
      getSettings(this.db).move.tags.map((t) => canonicalTag(t).toLowerCase()),
    );
    const file = snapshotFile(this.deps.cacheDir, lib);
    const books: LangBook[] = [];
    const db = openSourceDatabase(file);
    try {
      for (const id of [...ids].sort((a, b) => a - b)) {
        const [b] = readLangBooksFrom(db, id - 1, 1);
        if (b && b.calibreId === id) books.push(b);
      }
    } finally {
      db.close();
    }
    let facts = langFactsOf(
      this.db,
      lib,
      books.map((b) => b.uuid),
    );
    const toRead = books.filter(
      (b) => b.epubPath && !this.pictureBook(b) && !factsCurrent(facts.get(b.uuid), b, build),
    );
    const scan = { done: 0, failed: 0, problem: null as string | null };
    const deadline = Date.now() + READ_STEP_MS;
    let read = 0;
    for (const b of toRead) {
      if (shouldStop() || Date.now() >= deadline) break;
      await this.readOne({ lib, book: b }, build, scan);
      read++;
    }
    if (scan.problem) throw new Error(scan.problem);
    const left = toRead.length - read;
    if (left > 0) return { left, total: books.length, decided: [] };
    facts = langFactsOf(
      this.db,
      lib,
      books.map((b) => b.uuid),
    );
    const target = this.target();
    const file2 = target ? snapshotFile(this.deps.cacheDir, target) : null;
    const titles =
      target && target !== lib && file2 && fs.existsSync(file2)
        ? new Set(readTitles(file2).map(titleKey))
        : null;
    const decided: { book: LangBook; d: LangDecision }[] = [];
    const setOutcome = this.db.prepare(
      'UPDATE lang_facts SET outcome = ?, reason = ? WHERE library_id = ? AND calibre_uuid = ?',
    );
    this.db.transaction(() => {
      for (const b of books) {
        const d = this.decideBook(lib, b, target, facts.get(b.uuid), titles);
        if (!d) continue;
        setOutcome.run(d.outcome, d.reason, lib, b.uuid);
        decided.push({ book: b, d });
      }
    })();
    return { left: 0, total: books.length, decided };
  }

  /** What the rule would do with a run's decided books, without writing anything. */
  arrivalPlan(lib: string, decided: { book: LangBook; d: LangDecision }[]): LangArrivalPlan {
    const out: LangArrivalPlan = {
      checked: decided.length,
      auto: [],
      review: 0,
      already: 0,
      other: {},
    };
    const moving = decided.filter((x) => x.d.outcome === 'move' || x.d.outcome === 'review');
    const target = this.target();
    const targetColumns = target ? this.targetColumns(target) : null;
    const reader = readReaderFacts(
      this.deps.main,
      lib,
      moving.map((x) => ({ uuid: x.book.uuid, epubSize: x.book.epubSize })),
      this.deps.withData,
    );
    const has = this.db.prepare(BLOCKING_MOVE_SQL);
    const mangaOpen = this.db.prepare(MANGA_REVIEW_OPEN_SQL);
    for (const { book: b, d } of decided) {
      if (d.outcome !== 'move' && d.outcome !== 'review') {
        out.other[d.reason] = (out.other[d.reason] ?? 0) + 1;
        continue;
      }
      if (mangaOpen.get({ lib, uuid: b.uuid }) || has.get({ lib, uuid: b.uuid })) {
        out.already++;
        continue;
      }
      const { hold } = holdOf(b, d, reader.get(b.uuid) ?? null, targetColumns);
      if (d.outcome === 'move' && !hold) out.auto.push(b.uuid);
      else out.review++;
    }
    return out;
  }

  // ---- spot ----

  private spotStep(p: LangMoveProgress, mode: MoveMode): LangMoveStep {
    const drawn = (
      this.db.prepare('SELECT COUNT(*) AS n FROM calibre_lang_move_spot').get() as { n: number }
    ).n;
    if (drawn === 0) {
      const rows = this.db
        .prepare(
          `SELECT id, library_id, calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_move
           WHERE stage = ${MOVE_STAGE} AND analysis_id = ? AND state = 'proposed' AND class = 'auto'`,
        )
        .all(langMoveAnalysisId(p.run)) as {
        id: number;
        library_id: string;
        calibre_uuid: string;
      }[];
      const settings = getSettings(this.db).langMove;
      const key = orderKeyOf(p.run);
      const pick =
        rows.length <= settings.spotAll
          ? rows
          : [...rows]
              .sort((a, b) =>
                key(a.calibre_uuid) < key(b.calibre_uuid)
                  ? -1
                  : key(a.calibre_uuid) > key(b.calibre_uuid)
                    ? 1
                    : 0,
              )
              .slice(0, LANG_SPOT_SIZE);
      const put = this.db.prepare(
        `INSERT OR IGNORE INTO calibre_lang_move_spot (library_id, calibre_uuid, change_id, position)
         VALUES (?, ?, ?, ?)`,
      );
      this.db.transaction(() => {
        pick.forEach((r, i) => put.run(r.library_id, r.calibre_uuid, r.id, i));
      })();
    }
    if (mode !== 'on' || !this.spotPassed()) return 'idle';
    this.next(p, 'write');
    return 'more';
  }

  spotCounts(): { total: number; right: number; wrong: number; open: number } {
    const rows = this.db
      .prepare('SELECT verdict, COUNT(*) AS n FROM calibre_lang_move_spot GROUP BY verdict')
      .all() as { verdict: string | null; n: number }[];
    const by = (v: string | null) => rows.find((r) => r.verdict === v)?.n ?? 0;
    const total = rows.reduce((a, r) => a + r.n, 0);
    return { total, right: by('right'), wrong: by('wrong'), open: by(null) };
  }

  /**
   * Passed with every book marked and none wrong. With no automatic move at all the spot check
   * has nothing to look at: passed (On then writes only what you choose to move).
   */
  spotPassed(): boolean {
    const c = this.spotCounts();
    if (c.total === 0) {
      const p = this.state().progress;
      return ['write', 'done'].includes(p.phase) || (p.phase === 'spot' && p.counts.move === 0);
    }
    return c.open === 0 && c.wrong === 0;
  }

  /** A mark; a Wrong mark sets the rule to Preview (the user decides what to do about it). */
  setVerdict(uuid: string, verdict: 'right' | 'wrong' | null, now = Date.now()): void {
    const p = this.state().progress;
    if (p.phase === 'write' || p.phase === 'done')
      throw new Error('The spot check is closed: the move is writing or done');
    const changed = this.db
      .prepare(
        'UPDATE calibre_lang_move_spot SET verdict = ?, decided_at = ? WHERE calibre_uuid = ?',
      )
      .run(verdict, verdict ? now : null, uuid).changes;
    if (changed === 0) throw new Error('No such book in the spot check');
    if (verdict === 'wrong' && this.state().mode === 'on') setLangMoveMode(this.db, 'analyse');
  }

  spotList(): LangMoveBookView[] {
    const rows = this.db
      .prepare(
        `SELECT s.verdict, c.* FROM calibre_lang_move_spot s JOIN proposed_changes c ON c.id = s.change_id
         ORDER BY s.position`,
      )
      .all() as (ProposalRow & { verdict: 'right' | 'wrong' | null })[];
    return rows.map((r) => ({ ...this.view(r), verdict: r.verdict }));
  }

  // ---- write ----

  private async writeStep(
    p: LangMoveProgress,
    sources: string[],
    shouldStop: () => boolean,
  ): Promise<LangMoveStep> {
    const target = this.target();
    if (!target) {
      p.write.waiting = 'There is not exactly one cleanup library in English';
      return 'idle';
    }
    for (const lib of sources) {
      if (this.deps.arrivalsRunning?.(lib)) {
        p.write.waiting =
          'Waiting for the new-arrivals run to finish: it moves its own books, and this picks up the rest after it';
        return 'idle';
      }
    }
    // The run's own moves, then what a finished new-arrivals run left (a book you chose to move
    // from its review items, or a move its run didn't finish).
    const left = this.db
      .prepare(
        `SELECT library_id, analysis_id, COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_move
         WHERE stage = ${MOVE_STAGE} AND (analysis_id = ? OR analysis_id LIKE '${LANG_MOVE_PREFIX}arrivals:%')
           AND state IN ('proposed', 'queued') AND class = 'auto'
         GROUP BY library_id, analysis_id ORDER BY analysis_id <> ?, analysis_id`,
      )
      .all(langMoveAnalysisId(p.run), langMoveAnalysisId(p.run)) as {
      library_id: string;
      analysis_id: string;
      n: number;
    }[];
    const first = left.find((l) => l.n > 0);
    const lib = first?.library_id;
    if (!lib || !first) {
      p.write.waiting = null;
      this.next(p, 'done');
      return 'idle';
    }
    const wait = this.deps.writeWait(lib, target);
    if (wait) {
      p.write.waiting = wait;
      return 'wait';
    }
    const { batch, reason } = await this.deps.batches.moves.plan(
      lib,
      target,
      first.analysis_id,
      shouldStop,
      'language',
    );
    p.write.waiting = reason;
    if (batch) {
      p.write.startedAt ??= Date.now();
      p.write.movedAtStart ??= this.movedCount();
      p.write.batches.push(batch.id);
      this.deps.log?.(`Move books by language: batch ${batch.id} (${batch.itemCount} books)`);
    }
    return 'wait';
  }

  // ---- counts and lists ----

  /** The run's open proposals: to move, to review (by reason or hold), with reader data. */
  private openCounts(run: number): {
    move: number;
    review: Record<string, number>;
    held: Record<string, number>;
    withData: number;
  } {
    const rows = this.db
      .prepare(
        `SELECT class, json_extract(evidence_json, '$.hold') AS hold,
           json_extract(evidence_json, '$.lang.reason') AS reason,
           json_extract(evidence_json, '$.readerHasData') AS data, COUNT(*) AS n
         FROM proposed_changes INDEXED BY proposed_changes_move
         WHERE stage = ${MOVE_STAGE} AND analysis_id = ?
           AND ((class = 'auto' AND state IN ('proposed', 'queued'))
             OR (class = 'review' AND state IN ('proposed', 'kept')))
         GROUP BY 1, 2, 3, 4`,
      )
      .all(langMoveAnalysisId(run)) as {
      class: string;
      hold: string | null;
      reason: string | null;
      data: number | null;
      n: number;
    }[];
    const out = {
      move: 0,
      review: {} as Record<string, number>,
      held: {} as Record<string, number>,
      withData: 0,
    };
    for (const r of rows) {
      if (r.class === 'auto') out.move += r.n;
      else if (r.hold) out.held[r.hold] = (out.held[r.hold] ?? 0) + r.n;
      else {
        const k = r.reason ?? 'other';
        out.review[k] = (out.review[k] ?? 0) + r.n;
      }
      if (r.data) out.withData += r.n;
    }
    return out;
  }

  /**
   * The target's custom columns, from the reader's snapshot of its metadata.db (null when there is
   * none yet: then nothing is held for a column, and the sidecar's own guard stays).
   */
  private targetColumns(target: string): Set<string> | null {
    const file = snapshotFile(this.deps.cacheDir, target);
    if (!fs.existsSync(file)) return null;
    try {
      return readColumnLabels(file);
    } catch {
      return null;
    }
  }

  /** Books still to move: the run's automatic moves and a finished arrivals run's, not yet written. */
  leftToMove(run: number): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_move
           WHERE stage = ${MOVE_STAGE} AND (analysis_id = ? OR analysis_id LIKE '${LANG_MOVE_PREFIX}arrivals:%')
             AND state IN ('proposed', 'queued') AND class = 'auto'`,
        )
        .get(langMoveAnalysisId(run)) as { n: number }
    ).n;
  }

  /** Books the language rule moved and that weren't brought back. */
  movedCount(): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_moves WHERE kind = 'language' AND state = 'moved'`,
        )
        .get() as { n: number }
    ).n;
  }

  /** The run's books to review (and held moves), paged; `reason` narrows to one reason or hold. */
  reviewList(run: number, offset = 0, limit = 50, reason?: string) {
    // The pass's own run and every new-arrivals run's review items (a run lists, the card decides).
    const where = `stage = ${MOVE_STAGE} AND (analysis_id = ? OR analysis_id LIKE '${LANG_MOVE_PREFIX}arrivals:%')
      AND class = 'review'
      AND state IN ('proposed', 'kept')${
        reason
          ? ` AND (json_extract(evidence_json, '$.hold') = ? OR (json_extract(evidence_json, '$.hold') IS NULL AND json_extract(evidence_json, '$.lang.reason') = ?))`
          : ''
      }${found.book('calibre_uuid')}`;
    const params: unknown[] = [langMoveAnalysisId(run), ...(reason ? [reason, reason] : [])];
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM proposed_changes WHERE ${where}`)
        .get(...params) as { n: number }
    ).n;
    const rows = listDb(this.db)
      .prepare(`SELECT * FROM proposed_changes WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as ProposalRow[];
    return { total, books: rows.map((r) => this.view(r)) };
  }

  /** Books listed only (another language, unreadable), from the last selection. */
  otherList(offset = 0, limit = 50) {
    const total = (
      listDb(this.db)
        .prepare(
          `SELECT COUNT(*) AS n FROM lang_facts INDEXED BY lang_facts_outcome WHERE outcome = 'other'${found.book('calibre_uuid')}`,
        )
        .get() as { n: number }
    ).n;
    const rows = listDb(this.db)
      .prepare(
        `SELECT library_id, calibre_uuid, calibre_id, reason, kana, kanji, latin, hangul,
           latin_words, common_words, sample_en, sample_ja, error
         FROM lang_facts INDEXED BY lang_facts_outcome WHERE outcome = 'other'${found.book('calibre_uuid')}
         ORDER BY reason, library_id, calibre_id LIMIT ? OFFSET ?`,
      )
      .all(limit, offset) as {
      library_id: string;
      calibre_uuid: string;
      calibre_id: number;
      reason: LangReason;
      kana: number;
      kanji: number;
      latin: number;
      hangul: number;
      latin_words: number;
      common_words: number;
      sample_en: string | null;
      sample_ja: string | null;
      error: string | null;
    }[];
    // Their titles and pages from the reader's index (the facts keep no title).
    const titles = new Map<string, { id: string; title: string }>();
    const q = this.deps.main.prepare(
      `SELECT b.id, b.title FROM book_sources s JOIN books b ON b.id = s.book_id
       WHERE s.library_id = ? AND s.kind = 'calibre' AND s.calibre_uuid = ? AND s.missing_at IS NULL`,
    );
    for (const r of rows) {
      const t = q.get(r.library_id, r.calibre_uuid) as { id: string; title: string } | undefined;
      if (t) titles.set(`${r.library_id}:${r.calibre_uuid}`, t);
    }
    return {
      total,
      books: rows.map((r) => {
        const letters = r.kana + r.kanji + r.latin + r.hangul;
        const t = titles.get(`${r.library_id}:${r.calibre_uuid}`);
        return {
          libraryId: r.library_id,
          uuid: r.calibre_uuid,
          calibreId: r.calibre_id,
          title: t?.title ?? null,
          readerBookId: t?.id ?? null,
          reason: r.reason,
          reasonText: LANG_REASON_TEXT[r.reason] ?? r.reason,
          jaShare: letters ? (r.kana + r.kanji) / letters : 0,
          englishShare: r.latin_words ? r.common_words / r.latin_words : 0,
          letters,
          sampleEn: r.sample_en ?? '',
          sampleJa: r.sample_ja ?? '',
          error: r.error,
        };
      }),
    };
  }

  /** "Move it" (automatic from now on) or "Keep it here" for a book to review. */
  choose(changeId: number, choice: 'move' | 'keep', now = Date.now()): void {
    const r = this.db
      .prepare(
        `SELECT state, class, evidence_json, analysis_id FROM proposed_changes WHERE id = ? AND stage = ${MOVE_STAGE}`,
      )
      .get(changeId) as
      | { state: string; class: string; evidence_json: string; analysis_id: string }
      | undefined;
    if (!r || !r.analysis_id.startsWith('lang-move:')) throw new Error('No such book');
    if (!['proposed', 'kept'].includes(r.state))
      throw new Error('This book is being moved or was moved');
    const ev = { ...(JSON.parse(r.evidence_json) as LangMoveEvidence), choice };
    if (choice === 'move' && !ev.epubPath)
      throw new Error('A book without an EPUB is not moved (the reader shows EPUB only)');
    if (choice === 'move' && ev.hold === 'too_long')
      throw new Error('Its title or author would make a name the disk refuses: not moved');
    if (choice === 'move' && ev.hold === 'no_column')
      throw new Error(
        `It has a value in ${ev.holdDetail ?? 'a column'} that the library it would move to does not have: not moved`,
      );
    if (choice === 'move' && ev.hold === 'not_in_reader')
      throw new Error("The reader's index doesn't have this book yet: not moved");
    this.db
      .prepare(
        `UPDATE proposed_changes SET class = ?, state = ?, decided_by = 'you', decided_at = ?,
           evidence_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        choice === 'move' ? 'auto' : 'review',
        choice === 'move' ? 'proposed' : 'kept',
        now,
        JSON.stringify(ev),
        now,
        changeId,
      );
    const p = this.state().progress;
    if (choice === 'move' && p.phase === 'done') {
      this.next(p, 'write');
      saveLangMoveProgress(this.db, p);
    }
  }

  private view(r: ProposalRow): LangMoveBookView {
    const ev = JSON.parse(r.evidence_json) as LangMoveEvidence;
    return {
      changeId: r.id,
      libraryId: r.library_id,
      calibreId: r.calibre_id,
      uuid: r.calibre_uuid,
      title: ev.title,
      authors: ev.authors,
      series: ev.series,
      tags: ev.tags,
      formats: ev.formats,
      marked: ev.lang.marked,
      reason: ev.lang.reason,
      reasonText: LANG_REASON_TEXT[ev.lang.reason] ?? ev.lang.reason,
      hold: (ev.hold as HoldReason | null) ?? null,
      holdText: ev.hold ? HOLD_TEXT[ev.hold as HoldReason] : null,
      holdDetail: ev.holdDetail,
      jaShare: ev.lang.jaShare,
      englishShare: ev.lang.englishShare,
      letters: ev.lang.letters,
      sampleEn: ev.lang.sampleEn,
      sampleJa: ev.lang.sampleJa,
      readerBookId: ev.readerBookId ?? null,
      readerHasData: ev.readerHasData,
      state: r.state,
      klass: r.class,
      decidedBy: r.decided_by,
    };
  }

  /** The language rule's batches, newest first (Undo is the shared batches route). */
  batchesOf(limit = 50): BatchRow[] {
    return (
      this.db
        .prepare(
          `SELECT id FROM batches WHERE stage = ${MOVE_STAGE} AND move_kind = 'language'
           ORDER BY created_at DESC LIMIT ?`,
        )
        .all(limit) as { id: string }[]
    ).map((r) => this.deps.batches.get(r.id)!);
  }
}

interface ProposalRow {
  id: number;
  library_id: string;
  calibre_id: number;
  calibre_uuid: string;
  evidence_json: string;
  state: string;
  class: string;
  decided_by: string | null;
}
