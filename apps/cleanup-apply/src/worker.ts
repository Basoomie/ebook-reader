/**
 * The apply sidecar's loop (WP20a): heartbeat with the safety-check results, claim a
 * batch, then for each item one step at a time, each reported to the server and
 * acknowledged before the next:
 *
 *   apply: verify (same Calibre record, kept copy present) -> export to the quarantine
 *          (the EPUB's SHA-256 must match) -> remove (to Calibre's trash).
 *   undo:  restore from Calibre's trash (same id and UUID, calibre 9.18+), else re-add the
 *          quarantined export (new id and UUID; the server re-binds the reader's book).
 *
 *   stage 2 (WP20b), per book: list what Calibre shows (one call per chunk of books) ->
 *          the server says what to write -> keep Calibre's old cover in the quarantine when a
 *          cover is replaced -> download the EPUB's cover -> one set_metadata call with all the
 *          book's fields -> list again and report; after an error or timeout, wait until
 *          Calibre shows the new values (never write twice).
 *
 * All state is on the server; after a restart (or the server's nightly stop) the sidecar
 * claims the batch again and continues from each item's state. Every step is safe to
 * repeat: an export is found again by its SHA-256, a removal is checked with `list`, an
 * interrupted re-add is found by the ids that appeared since its note was written.
 */
import fsp from 'fs/promises';
import path from 'path';
import {
  type Batch,
  type BatchItem,
  type CalibreLogin,
  type CheckResult,
  type HeartbeatAnswer,
  isFinal,
  ServerApi,
  ServerError,
  type Stage2Book,
  type StepReport
} from './api';
import {
  Calibredb,
  calibreTime,
  type Login,
  type RunResult,
  sameVersion,
  shorten,
  versionAtLeast
} from './calibredb';
import type { SidecarConfig } from './config';
import { CalibredbHelper } from './calibredb-helper';
import { exists, Quarantine, sha256File } from './quarantine';
import { ArrivalWorker } from './arrivals';
import { columnShape, MOVE_STAGE, MoveWorker } from './move';
import { FORMATS_STAGE, FormatWorker, type FormatPrograms } from './formats';
import { ConvertWorker } from './convert';

/**
 * 1.1.0 (WP20e): stage 4 batches write fields as stage 2's do (series, series_index, comments).
 * 1.2.0 (WP20f): stage 5 batches write the tags the same way.
 * 1.3.0 (WP20g): the import's add batches and their Undo (arrivals.ts).
 * 1.5.0 (calibre metadata editing): the user's edits from the reader (stage 10) are field batches
 * like stage 2's, with the published date and rating; asked for between chunks of any other
 * batch so an edit never waits for a whole cleanup batch.
 * 1.6.0 (manga part A): every batch names its own library (`calibreLibrary`; the user's edits of
 * a moved book go to its new library), move batches (stage 11, move.ts) move books from one
 * library to another, `#characters` and `timestamp` join set_fields, and the move's target
 * library is checked (`move_target`: the same #illustrator and #characters as the old one).
 * 1.6.4 (book covers): the one-shot `import-covers.js` sends the quarantine's earlier covers to
 * the server's cover archive; the worker itself is unchanged (the server keeps Calibre's picture
 * before an edit's cover write and answers saveOldCover false).
 * 1.6.5: a metadata.db snapshot download cut off part way no longer holds the batch (each
 * retry takes the next free name; it retried into the same name with EEXIST for ever).
 * 1.7.0 (manga part B): an add batch of the new arrivals names its library (the folder's pair:
 * japanese-library or manga-library) and is added there; #illustrator is checked in every library
 * the cleanup works on, each result naming its library.
 * 1.8.0 (books without an EPUB): conversion jobs (formats.ts: export, inspect, ebook-convert in
 * its own work folder, upload) when no batch waits, and stage-12 batches: add_format of a checked
 * EPUB to its own book, or a proven copy folded into its EPUB twin (its file added there, the
 * copy removed the stage-1 way); Undo by remove_format (only a format the pass added).
 * 1.8.2 (manga move): a move item's `leftover`, the copy an earlier batch added to the new
 * library and left there when Calibre would not remove the old copy, is used instead of adding a
 * second one.
 * 1.8.3: the long-lived calibredb helper starts again after its connection was lost or refused
 * (2026-11-29: after a 12-minute content-server stall every call was refused until a restart);
 * a refused login is asked once more on the new helper.
 * 1.9.0 (manga part C): the import's picture books converted to EPUB (convert.ts: a picture
 * folder's CBZ, a picture archive, a Kindle file, a saved web page; one EPUB per volume of an
 * archive of several), and a converted book's add with its identified values and its other
 * formats (its original kept beside the EPUB with `add_format --dont-replace`; arrivals.ts).
 * 1.9.1: a converted book's EPUB gets Calibre's metadata (`embed_metadata --only-formats EPUB`,
 * one book at a time, after its add): calibre's converter had left its title "in".
 * 1.9.2: a move whose ZIP/RAR/7Z of pictures calibre's content server stored as CBZ/CBR/CB7 (its
 * "Archive Extract" import plugin, the same file) goes on once the server has compared the stored
 * file's bytes with the book's own (move.ts comicRenames); any other change of formats still
 * takes the copy out again.
 * 1.9.3: move books by language: the target's columns checked (lang_move_target: #illustrator as
 * here; #characters, if it has one, of the same kind), and a move lists, compares and writes only
 * the columns its target has; a book with a #characters value doesn't move to a library without
 * it (move.ts missingColumns).
 * 1.9.4 (quarantine-trim.md): Undo of a cover whose earlier picture's quarantine copy was trimmed
 * downloads the same picture from the server's cover archive (`coverArchived`).
 */
export const SIDECAR_VERSION = '1.9.4';

/** The wait after a batch before asking for the next one (WP20g: the full poll after every batch cost ~1 h of run 7). */
export const AFTER_BATCH_MS = 1000;

/** The user's edits from the reader (the server's EDIT_STAGE). */
export const EDIT_STAGE = 10;

/** The stages whose batches write fields per book (verify / written), not remove copies. */
const fieldStage = (stage: number) =>
  stage === 2 || stage === 4 || stage === 5 || stage === EDIT_STAGE;
/** calibredb's `trash restore` exists from this version on. */
export const TRASH_RESTORE_VERSION = '9.18.0';
/** Heartbeats while a check or a batch runs (the server calls a sidecar silent for 90 s offline). */
export const KEEPALIVE_MS = 30_000;

/** An answer from Calibre that waiting won't change (stops pollUntil at once). */
export class StopWaiting extends Error {}

/** What an Undo batch asked Calibre's trash for (kept in the batch's quarantine folder). */
export interface TrashRestorePlan {
  /** Books a trash restore was asked for: waited for, never re-added (no double copies). */
  requested: number[];
  /** Books Calibre said are not in its trash any more: re-added from the quarantine. */
  notInTrash: number[];
  /** When the restore was asked for (ms). */
  requestedAt: number;
}

export interface Logger {
  info(m: string): void;
  error(m: string): void;
}

export const consoleLogger: Logger = {
  info: (m) => console.log(`${new Date().toISOString()} ${m}`),
  error: (m) => console.error(`${new Date().toISOString()} ERROR ${m}`)
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Whether a failed calibredb write may still be done by Calibre (wait and look again) or is
 * Calibre's definite answer (one look afterwards is final). From real messages: an HTTP 408
 * is the content server's own time limit while it keeps working (seen on the NAS and with
 * real calibre: "HTTP Error 408: Request Timeout"); a call the sidecar stopped; a dropped
 * connection. A Python error from Calibre's side ("[Errno 13] Permission denied",
 * "[Errno 36] File name too long", seen on the NAS 2026-11-15) is final.
 */
export function mayStillHappen(error: string): boolean {
  return /\b408\b|Request Timeout|timed out|took longer than|helper (was )?stopped|helper did not start|URLError|Connection (reset|aborted|refused)|RemoteDisconnected|IncompleteRead|BrokenPipe|ECONNRESET/i.test(
    error
  );
}

/** The step name of a stage-2 write, by what it holds (a cover; a title or author). */
export function writeKind(fields: string[]): string {
  const has = (p: string) => fields.some((f) => f.startsWith(p));
  const parts = [
    has('cover:') ? 'cover' : null,
    has('title:') || has('authors:') ? 'title/author' : null
  ].filter(Boolean);
  return parts.length ? `calibre write (${parts.join(' + ')})` : 'calibre write (other fields)';
}

/**
 * Time spent per step of a stage-2 chunk, logged once per chunk (decided 2026-11-15, to find
 * where a book's time goes on the NAS instead of guessing).
 */
export class StepTimes {
  private readonly ms = new Map<string, { total: number; count: number; max: number }>();
  private readonly startedAt = Date.now();

  async time<T>(step: string, fn: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      this.add(step, Date.now() - t0);
    }
  }

  add(step: string, ms: number): void {
    const s = this.ms.get(step) ?? { total: 0, count: 0, max: 0 };
    s.total += ms;
    s.count += 1;
    s.max = Math.max(s.max, ms);
    this.ms.set(step, s);
  }

  /** "25 books in 31.2 s: calibre write 19.8 s (25, max 2.1 s) · list before 0.4 s · …" */
  summary(books: number): string {
    const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
    const parts = [...this.ms.entries()]
      .sort((a, b) => b[1].total - a[1].total)
      .map(([k, v]) => `${k} ${sec(v.total)} (${v.count}, max ${sec(v.max)})`);
    return `${books} books in ${sec(Date.now() - this.startedAt)}: ${parts.join(' · ')}`;
  }
}

export interface WorkerOptions {
  config: SidecarConfig;
  api?: ServerApi;
  calibredb?: Calibredb;
  log?: Logger;
  /** Shortest and longest pause between retries when the server is away (ms). */
  retryMinMs?: number;
  retryMaxMs?: number;
  fetchImpl?: typeof fetch;
  /** For tests: stand-ins for ebook-convert and calibre-debug (1.8.0). */
  formatPrograms?: FormatPrograms;
}

export class Worker {
  readonly api: ServerApi;
  readonly calibredb: Calibredb;
  readonly quarantine: Quarantine;
  /** WP20g: the import's add batches. */
  readonly arrivals: ArrivalWorker;
  /** 1.6.0: moving books to another library (manga part A). */
  readonly moves: MoveWorker;
  /** 1.8.0: books without an EPUB (conversion jobs and stage-12 items). */
  readonly formats: FormatWorker;
  /** 1.9.0: the import's picture books converted (manga part C). */
  readonly converts: ConvertWorker;
  /** 1.6.0: the running batch's own library (null: the login's). */
  private batchLibrary: string | null = null;
  /** 1.6.0: the library the move puts books in (from the server), checked with the others. */
  private moveTarget: string | null = null;
  /** Whether the library's #illustrator is a names column (" & " separates its values). */
  private illustratorIsNames = true;
  /** 1.7.0: the libraries the cleanup works on (their #illustrator is checked too). */
  private cleanupLibraries: string[] = [];
  /** 1.9.3: the libraries books are moved to by language. */
  private langMoveTargets: string[] = [];
  /** 1.9.3: each checked target's custom columns (labels without #), from its last check. */
  private columnsOf = new Map<string, Set<string>>();
  private readonly log: Logger;
  private stopped = false;
  private checks: CheckResult[] = [];
  private checkedAt = 0;
  private calibredbVersion: string | null = null;
  private serverVersion: string | null = null;
  private trashRestore: boolean | null = null;
  private problem: string | null = null;
  private login: CalibreLogin | null = null;
  private libraries: string[] = [];
  private itemDelayMs = 2000;
  /** The current stage-2 chunk's step times (null outside a chunk). */
  private steps: StepTimes | null = null;
  private async step<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return this.steps ? this.steps.time(name, fn) : fn();
  }
  private pollMs = 15000;
  /** True while an edit batch is being written (no edit is asked for inside another). */
  private inEdit = false;
  private readonly retryMinMs: number;
  private readonly retryMaxMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: WorkerOptions) {
    const c = opts.config;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.api =
      opts.api ??
      new ServerApi(c.serverUrl, c.token, c.requestTimeoutSeconds * 1000, this.fetchImpl);
    this.log = opts.log ?? consoleLogger;
    this.calibredb =
      opts.calibredb ??
      new Calibredb({
        program: c.calibredb,
        timeoutMs: c.calibredbTimeoutSeconds * 1000,
        helper: c.helper
          ? new CalibredbHelper({
              program: c.helper.program,
              args: ['-e', c.helper.script],
              // The only folder the helper may export into (checked again in Python).
              // 1.8.0: and the conversion jobs' own folder (a book's file exported to convert it).
              env: { TTSU_EXPORT_DIRS: `${c.quarantineDir}:${c.formatTmpDir}` },
              log: (m) => this.log.info(m)
            })
          : null
      });
    this.quarantine = new Quarantine(c.quarantineDir);
    this.arrivals = new ArrivalWorker({
      api: this.api.arrivals,
      calibredb: this.calibredb,
      quarantine: this.quarantine,
      tmpDir: c.arrivalTmpDir,
      addWaitSeconds: c.removeWaitSeconds,
      pollSeconds: c.waitPollSeconds,
      isStopped: () => this.stopped,
      retry: (fn) => this.retry(fn),
      log: this.log
    });
    this.moves = new MoveWorker({
      calibredb: this.calibredb,
      quarantine: this.quarantine,
      api: this.api,
      log: this.log,
      report: (batch, item, r) => this.report(batch, item, r),
      pollUntil: (until, check) => this.pollUntil(until, check),
      isStopped: () => this.stopped,
      step: (name, fn) => this.step(name, fn),
      retry: (fn) => this.retry(fn),
      illustratorNames: () => this.illustratorIsNames,
      libraryColumns: (id) => this.columnsOf.get(id) ?? null,
      waits: {
        removeWaitSeconds: c.removeWaitSeconds,
        trashRestoreWaitSeconds: c.trashRestoreWaitSeconds,
        writeWaitSeconds: c.writeWaitSeconds
      }
    });
    this.formats = new FormatWorker({
      calibredb: this.calibredb,
      quarantine: this.quarantine,
      api: this.api.formats,
      tmpDir: c.formatTmpDir,
      programs: opts.formatPrograms ?? {
        ebookConvert: c.ebookConvert,
        calibreDebug: c.calibreDebug,
        helperScript: c.formatsHelper
      },
      log: this.log,
      isStopped: () => this.stopped,
      retry: (fn) => this.retry(fn),
      report: (batch, item, r) => this.report(batch, item, r),
      pollUntil: (until, check) => this.pollUntil(until, check),
      undoRemoval: (batch, item, plan, after) =>
        this.undoItem(batch, item, plan as TrashRestorePlan, after),
      waits: { writeWaitSeconds: c.writeWaitSeconds, removeWaitSeconds: c.removeWaitSeconds }
    });
    this.converts = new ConvertWorker({
      api: this.api.converts,
      tmpDir: c.formatTmpDir,
      formats: this.formats,
      log: this.log,
      isStopped: () => this.stopped,
      retry: (fn) => this.retry(fn)
    });
    this.retryMinMs = opts.retryMinMs ?? 2000;
    this.retryMaxMs = opts.retryMaxMs ?? 60000;
  }

  stop(): void {
    this.stopped = true;
    this.formats.kill();
  }

  /** Runs until stop(). */
  async run(): Promise<void> {
    this.log.info(`Cleanup sidecar ${SIDECAR_VERSION}: server ${this.opts.config.serverUrl}`);
    // Heartbeats also while the checks or a batch take long (calibredb against a big library
    // can take minutes), so the page never shows a working sidecar as not running.
    const beat = setInterval(() => void this.keepAlive(), KEEPALIVE_MS);
    try {
      while (!this.stopped) {
        let round: 'batch' | 'idle' = 'idle';
        try {
          round = await this.cycle();
        } catch (err) {
          this.log.error(`cycle: ${(err as Error).message}`);
        }
        // Straight on to the next batch when there was one; the full poll only when idle.
        if (!this.stopped) await sleep(round === 'batch' ? AFTER_BATCH_MS : this.pollMs);
      }
    } finally {
      clearInterval(beat);
      this.calibredb.close();
    }
  }

  private beating = false;

  /** One heartbeat without retrying (the main loop retries); errors are ignored. */
  async keepAlive(): Promise<void> {
    if (this.beating || this.stopped) return;
    this.beating = true;
    try {
      this.applyAnswer(await this.api.heartbeat(this.heartbeatBody()));
    } catch {
      // The server is away (the nightly backup); the main loop waits for it.
    } finally {
      this.beating = false;
    }
  }

  /** One round: checks (when due), heartbeat, and one batch if there is one. */
  async cycle(): Promise<'batch' | 'idle'> {
    await this.heartbeat();
    if (Date.now() - this.checkedAt >= this.opts.config.checkSeconds * 1000) {
      await this.runChecks();
      const libraryBefore = this.login?.libraryId ?? null;
      await this.heartbeat();
      // The server picked the library from the list just sent: check that library now.
      if ((this.login?.libraryId ?? null) !== libraryBefore) {
        await this.runChecks();
        await this.heartbeat();
      }
    }
    if (!this.login?.libraryId) return 'idle';
    const { batch, wait } = await this.retry(() => this.api.claim());
    if (!batch) {
      // WP20g: the import's add batches when no cleanup batch is waiting.
      const lib: Login = { ...this.login, libraryId: this.login.libraryId };
      if (await this.retry(() => this.arrivals.cycle(lib))) return 'batch';
      // 1.9.1: converted books' EPUBs get Calibre's metadata (one library's books at a time).
      if (await this.retry(() => this.arrivals.embedCycle(lib))) return 'batch';
      // 1.8.0: a conversion job of the books without an EPUB (reads Calibre, writes nothing).
      if (await this.formats.cycle(lib)) return 'batch';
      // 1.9.0: a picture book of the import to convert (reads nothing of Calibre, writes nothing).
      if (await this.converts.cycle()) return 'batch';
      if (wait) this.log.info(`No batch yet: ${wait}`);
      return 'idle';
    }
    await this.processBatch(batch);
    return 'batch';
  }

  /**
   * The user's edits from the reader go ahead of the cleanup (decided with the user 2026-11-23):
   * between chunks of a field batch and between items of a removal batch, the sidecar asks for
   * an edit, writes it whole, then goes on. The running batch's lease is kept alive meanwhile.
   * A server that doesn't know the route (older) or any error just means no edit now.
   */
  async editsBetween(): Promise<void> {
    if (this.inEdit || this.stopped) return;
    for (let n = 0; n < 20 && !this.stopped; n++) {
      let next: Batch | null = null;
      try {
        next = (await this.api.claimEdit()).batch;
      } catch {
        return;
      }
      if (!next) return;
      await this.processBatch(next);
    }
  }

  private heartbeatBody() {
    return {
      version: SIDECAR_VERSION,
      calibredb: this.calibredbVersion ? `calibredb (calibre ${this.calibredbVersion})` : null,
      serverVersion: this.serverVersion ? `calibre ${this.serverVersion}` : null,
      trashRestore: this.trashRestore,
      problem: this.problem ? shorten(this.problem, 1500) : this.problem,
      checks: this.checks.map((c) => ({
        ...c,
        detail: c.detail ? shorten(c.detail, 1500) : c.detail
      })),
      libraries: this.libraries
    };
  }

  private async heartbeat(): Promise<void> {
    this.applyAnswer(await this.retry(() => this.api.heartbeat(this.heartbeatBody())));
  }

  private applyAnswer(answer: HeartbeatAnswer): void {
    const changed = JSON.stringify(answer.calibre) !== JSON.stringify(this.login);
    this.login = answer.calibre;
    this.moveTarget = answer.moveTarget ?? null;
    this.cleanupLibraries = answer.cleanupLibraries ?? [];
    this.langMoveTargets = answer.langMoveTargets ?? [];
    this.itemDelayMs = Math.max(0, answer.itemDelaySeconds * 1000);
    this.pollMs = Math.max(1000, answer.pollSeconds * 1000);
    if (changed) this.checkedAt = 0;
  }

  /**
   * Retries a server call until the server answers (it is stopped every night for the
   * backup). Errors that waiting won't fix are thrown.
   */
  async retry<T>(fn: () => Promise<T>): Promise<T> {
    let wait = this.retryMinMs;
    for (;;) {
      try {
        return await fn();
      } catch (err) {
        if (isFinal(err) || this.stopped) throw err;
        this.log.info(
          `Server not reachable (${(err as Error).message}); trying again in ${Math.round(wait / 1000)} s`
        );
        await sleep(wait);
        wait = Math.min(this.retryMaxMs, wait * 2);
      }
    }
  }

  /** The safety checks (stage 0), sent with every heartbeat. */
  async runChecks(): Promise<CheckResult[]> {
    const out: CheckResult[] = [];
    const add = (name: string, ok: boolean, detail: string | null = null) =>
      out.push({ name, ok, detail });
    try {
      this.calibredbVersion = await this.calibredb.version();
    } catch (err) {
      this.calibredbVersion = null;
      this.problem = (err as Error).message;
    }
    const q = await this.quarantine.check(this.opts.config.minFreeMb);
    add('quarantine_writable', q.ok, q.detail);
    const login = this.login;
    if (!login) {
      add('content_server', false, 'The Calibre settings are not complete on /cleanup');
      this.checks = out;
      this.checkedAt = Date.now();
      return out;
    }
    // The content server's version is in its Server header ("calibre 9.18.0").
    try {
      const res = await this.fetchImpl(`${login.contentServerUrl.replace(/\/+$/, '')}/`, {
        method: 'GET',
        signal: AbortSignal.timeout(15000)
      });
      const server = res.headers.get('server') ?? '';
      void res.body?.cancel().catch(() => {});
      const m = /calibre\s+(\d+\.\d+(?:\.\d+)?)/i.exec(server);
      this.serverVersion = m ? m[1] : null;
      add('content_server', true, server || `HTTP ${res.status}`);
    } catch (err) {
      this.serverVersion = null;
      add('content_server', false, (err as Error).message);
    }
    const same = sameVersion(this.serverVersion, this.calibredbVersion);
    add(
      'versions_match',
      same,
      `content server ${this.serverVersion ?? '?'}, sidecar calibredb ${this.calibredbVersion ?? '?'}`
    );
    // The server's libraries (`#-` needs no library id); the reader's server picks the one to
    // clean from this list, so nobody has to type the id.
    try {
      const r = await this.calibredb.run('libraries', { ...login, libraryId: '-' });
      add('login', r.code === 0, r.code === 0 ? null : (r.stderr || r.stdout).trim().slice(-300));
      this.libraries = r.code === 0 ? parseLibraryIds(r.stdout) : [];
    } catch (err) {
      add('login', false, (err as Error).message);
      this.libraries = [];
    }
    if (!login.libraryId) {
      add('illustrator_column', false, 'Waiting until the library on the content server is known');
      this.trashRestore = null;
      this.checks = out;
      this.checkedAt = Date.now();
      return out;
    }
    const lib: Login = { ...login, libraryId: login.libraryId };
    let ownColumns: string | null = null;
    try {
      const r = await this.calibredb.ok('custom_columns', lib);
      ownColumns = r.stdout;
      const ok = hasMultipleTextColumn(r.stdout, 'illustrator');
      const block = firstBlock(r.stdout, 'illustrator');
      this.illustratorIsNames = columnShape(block)?.names ?? true;
      add(
        'illustrator_column',
        ok,
        ok
          ? null
          : block
            ? `#illustrator is not a multiple-value text column: ${block.replace(/\s+/g, ' ').slice(0, 200)}`
            : 'Add it in Calibre: Preferences > Add your own columns, lookup name "illustrator", comma separated text'
      );
    } catch (err) {
      add('illustrator_column', false, (err as Error).message);
    }
    // 1.7.0: the other libraries the cleanup works on, each result naming its library (the
    // server keeps one per library; the one above is the sidecar's own).
    for (const other of this.cleanupLibraries) {
      if (other === login.libraryId) continue;
      try {
        const r = await this.calibredb.ok('custom_columns', { ...login, libraryId: other });
        const ok = hasMultipleTextColumn(r.stdout, 'illustrator');
        out.push({
          name: 'illustrator_column',
          ok,
          detail: ok
            ? null
            : `${other}: #illustrator is missing or not a multiple-value text column`,
          library: other
        });
      } catch (err) {
        out.push({
          name: 'illustrator_column',
          ok: false,
          detail: shorten((err as Error).message, 300),
          library: other
        });
      }
    }
    // 1.6.0: the move's target library has the same #illustrator and #characters columns.
    if (this.moveTarget) {
      try {
        const there = await this.calibredb.ok('custom_columns', {
          ...login,
          libraryId: this.moveTarget
        });
        const problems: string[] = [];
        for (const label of ['illustrator', 'characters']) {
          const a = columnShape(ownColumns ? firstBlock(ownColumns, label) : null);
          const b = columnShape(firstBlock(there.stdout, label));
          if (!b) problems.push(`#${label} is missing`);
          else if (a && JSON.stringify(a) !== JSON.stringify(b))
            problems.push(
              `#${label} differs (${JSON.stringify(b)} there, ${JSON.stringify(a)} here)`
            );
        }
        add(
          'move_target',
          problems.length === 0,
          problems.length ? `${this.moveTarget}: ${problems.join('; ')}` : this.moveTarget
        );
      } catch (err) {
        add('move_target', false, `${this.moveTarget}: ${(err as Error).message}`);
      }
    }
    // 1.9.3: the libraries books are moved to by language: #illustrator as here (required);
    // #characters of the same kind if there is one (a book with a value then doesn't move to a
    // library without it: move.ts).
    const langProblems: string[] = [];
    for (const lib of this.langMoveTargets) {
      try {
        const there = await this.calibredb.ok('custom_columns', { ...login, libraryId: lib });
        const problems: string[] = [];
        const have = new Set<string>();
        for (const label of ['illustrator', 'characters']) {
          const a = columnShape(ownColumns ? firstBlock(ownColumns, label) : null);
          const b = columnShape(firstBlock(there.stdout, label));
          if (!b) {
            if (label === 'illustrator') problems.push(`#${label} is missing`);
            continue;
          }
          have.add(label);
          if (a && JSON.stringify(a) !== JSON.stringify(b))
            problems.push(
              `#${label} differs (${JSON.stringify(b)} there, ${JSON.stringify(a)} here)`
            );
        }
        this.columnsOf.set(lib, have);
        if (problems.length) langProblems.push(`${lib}: ${problems.join('; ')}`);
      } catch (err) {
        this.columnsOf.delete(lib);
        langProblems.push(`${lib}: ${(err as Error).message}`);
      }
    }
    if (this.langMoveTargets.length)
      add(
        'lang_move_target',
        langProblems.length === 0,
        langProblems.length ? langProblems.join(' | ') : this.langMoveTargets.join(', ')
      );
    // `calibredb trash restore` exists from 9.18 on. The trash isn't listed here: with
    // thousands of entries that takes minutes (it did on the NAS, 2026-11-13); Undo simply
    // tries the restore and falls back to the quarantine copy.
    const trash =
      versionAtLeast(this.serverVersion, TRASH_RESTORE_VERSION) &&
      versionAtLeast(this.calibredbVersion, TRASH_RESTORE_VERSION);
    this.trashRestore = trash;
    add(
      'trash_restore',
      trash,
      trash
        ? null
        : `needs calibre ${TRASH_RESTORE_VERSION} or newer on both sides (content server ${this.serverVersion ?? '?'}, sidecar ${this.calibredbVersion ?? '?'})`
    );
    this.checks = out;
    this.checkedAt = Date.now();
    return out;
  }

  private requireLogin(): Login {
    if (!this.login?.libraryId) throw new Error('No Calibre login or library yet');
    return { ...this.login, libraryId: this.batchLibrary ?? this.login.libraryId };
  }

  /** A move batch's target library (1.6.0). */
  private targetLogin(batch: Batch): Login {
    if (!this.login?.libraryId) throw new Error('No Calibre login or library yet');
    if (!batch.targetCalibreLibrary) throw new Error('The move batch names no target library');
    return { ...this.login, libraryId: batch.targetCalibreLibrary };
  }

  /** Reports a step; the next step starts only after the server's answer. */
  private async report(batch: Batch, item: BatchItem, report: StepReport): Promise<void> {
    // A long error message must never make the report itself too large for the server.
    const sent = report.detail ? { ...report, detail: shorten(report.detail, 1500) } : report;
    await this.step('server report', () =>
      this.retry(() => this.api.report(batch.id, item.itemId, sent))
    );
    item.state = report.step;
  }

  async processBatch(batch: Batch): Promise<void> {
    const edit = batch.stage === EDIT_STAGE;
    if (edit) return this.processEdit(batch);
    return this.processAny(batch);
  }

  /** An edit batch, never nested: no edit is asked for while one is written. */
  private async processEdit(batch: Batch): Promise<void> {
    const was = this.inEdit;
    const steps = this.steps;
    const onCall = this.calibredb.onCall;
    const library = this.batchLibrary;
    this.inEdit = true;
    try {
      await this.processAny(batch);
    } finally {
      // The batch it was written between goes on with its own step timing and library.
      this.inEdit = was;
      this.steps = steps;
      this.calibredb.onCall = onCall;
      this.batchLibrary = library;
    }
  }

  private async processAny(batch: Batch): Promise<void> {
    // 1.6.0: the batch's own library (a server before it sends none: the login's).
    this.batchLibrary = batch.calibreLibrary ?? null;
    this.log.info(
      `Batch ${batch.id} (${batch.kind}, ${batch.items.length} items${batch.calibreLibrary ? `, ${batch.calibreLibrary}${batch.targetCalibreLibrary ? ` to ${batch.targetCalibreLibrary}` : ''}` : ''})`
    );
    const lease = setInterval(
      () => {
        void this.api.progress(batch.id).catch(() => {});
      },
      Math.max(5000, (batch.leaseSeconds * 1000) / 4)
    );
    let error: string | null = null;
    try {
      await this.quarantine.makeBatchDir(batch.id);
      await this.quarantine.createOnce(
        path.join(this.quarantine.batchDir(batch.id), 'batch.json'),
        JSON.stringify(
          { id: batch.id, kind: batch.kind, stage: batch.stage, createdAt: batch.createdAt },
          null,
          2
        )
      );
      if (!batch.snapshotSaved) await this.saveSnapshot(batch);
      if (fieldStage(batch.stage)) {
        await this.stage2Books(batch);
        if (this.stopped) return;
      }
      const plan =
        batch.kind === 'undo' && !fieldStage(batch.stage)
          ? await this.requestTrashRestore(batch)
          : null;
      // Stage 1's step timing: every calibredb call by command, plus the server's reports,
      // one log line per 25 copies (decided 2026-11-15, like stage 2's per chunk).
      let timed = 0;
      if (!fieldStage(batch.stage)) {
        this.steps = new StepTimes();
        this.calibredb.onCall = (cmd, ms, viaHelper) =>
          this.steps?.add(`calibre ${cmd}${viaHelper ? '' : ' (program)'}`, ms);
      }
      const logTiming = () => {
        if (this.steps && timed > 0) this.log.info(`Timing: ${this.steps.summary(timed)}`);
        this.steps = !fieldStage(batch.stage) ? new StepTimes() : null;
        timed = 0;
      };
      // 1.6.1: a move batch stops after this many books failed in a row (a failure that hits
      // every book, as DeDRM's repacking did on 2026-11-25, stopped the move only at the batch's
      // end). Only between books: a stopped batch's books not reached go back to the proposals.
      const stopAfter = batch.stage === MOVE_STAGE ? (batch.stopAfterFailures ?? 0) : 0;
      let failedInARow = 0;
      let lastFailure: string | null = null;
      for (const item of fieldStage(batch.stage) ? [] : batch.items) {
        if (this.stopped) return;
        if (stopAfter > 0 && failedInARow >= stopAfter) {
          error = `${failedInARow} books in a row failed, so the batch stopped${lastFailure ? ` (the last: ${shorten(lastFailure, 300)})` : ''}`;
          break;
        }
        const final =
          batch.kind === 'apply'
            ? ['removed', 'written', 'failed', 'skipped']
            : ['restored', 'failed', 'skipped'];
        if (final.includes(item.state)) continue;
        try {
          if (batch.stage === FORMATS_STAGE) {
            if (batch.kind === 'apply')
              await this.formats.applyItem(batch, item, this.requireLogin());
            else await this.formats.undoItem(batch, item, this.requireLogin(), plan!);
          } else if (batch.stage === MOVE_STAGE) {
            if (batch.kind === 'apply')
              await this.moves.applyItem(batch, item, this.requireLogin(), this.targetLogin(batch));
            else
              await this.moves.undoItem(
                batch,
                item,
                this.requireLogin(),
                this.targetLogin(batch),
                plan!
              );
          } else if (batch.kind === 'apply') await this.applyItem(batch, item);
          else await this.undoItem(batch, item, plan!);
        } catch (err) {
          if (err instanceof ServerError) throw err;
          // Stopping (SIGTERM) can kill a calibredb call; the step is repeated after the restart.
          if (this.stopped) return;
          const message = (err as Error).message;
          this.log.error(`Item ${item.calibreId}: ${message}`);
          await this.report(batch, item, { step: 'failed', detail: message });
          lastFailure = message;
        }
        if (item.state === 'failed') failedInARow += 1;
        else if (final.includes(item.state)) failedInARow = 0;
        if (this.itemDelayMs > 0) await this.step('pause', () => sleep(this.itemDelayMs));
        await this.editsBetween();
        timed += 1;
        if (timed >= 25) logTiming();
      }
      if (!fieldStage(batch.stage)) logTiming();
    } catch (err) {
      error = (err as Error).message;
      this.log.error(`Batch ${batch.id}: ${error}`);
      if (err instanceof ServerError && err.code === 'not_claimed') return; // claimed again later
    } finally {
      clearInterval(lease);
      this.calibredb.onCall = null;
      if (!fieldStage(batch.stage)) this.steps = null;
    }
    if (this.stopped) return;
    const sentError = error === null ? null : shorten(error, 1500);
    await this.retry(() => this.api.finish(batch.id, sentError));
    this.log.info(`Batch ${batch.id} finished${error ? ` with an error: ${error}` : ''}`);
  }

  /** Stage 2: Calibre's view of these books, asking again while Calibre is busy (408). */
  private async listChunk(
    login: Login,
    ids: number[],
    fields: string
  ): Promise<Map<number, Record<string, unknown>>> {
    const until = Date.now() + this.opts.config.writeWaitSeconds * 1000;
    const found = await this.pollUntil(until, () => this.calibredb.listBooks(login, ids, fields));
    if (!found) throw new Error("Calibre didn't answer a list of the batch's books");
    return found;
  }

  /** Stage 2 (WP20b): every book of the batch, a chunk at a time. */
  private async stage2Books(batch: Batch): Promise<void> {
    const login = this.requireLogin();
    const fields = batch.listFields ?? 'uuid,title,authors,last_modified';
    const chunkSize = Math.max(1, batch.chunkSize ?? 25);
    const final =
      batch.kind === 'apply' ? ['written', 'failed', 'skipped'] : ['restored', 'failed', 'skipped'];
    const books = (batch.books ?? []).filter((b) => !final.includes(b.state));
    await fsp.mkdir(this.opts.config.coverTmpDir, { recursive: true });
    for (let i = 0; i < books.length; i += chunkSize) {
      if (this.stopped) return;
      const chunk = books.slice(i, i + chunkSize);
      this.steps = new StepTimes();
      const before = await this.step('calibre list before', () =>
        this.listChunk(
          login,
          chunk.map((b) => b.calibreId),
          fields
        )
      );
      const attempted: {
        book: Stage2Book;
        error: string | null;
        oldCoverPath: string | null;
        coverSkipped: string | null;
      }[] = [];
      for (const book of chunk) {
        if (this.stopped) return;
        const a = await this.writeBook(batch, login, book, before.get(book.calibreId) ?? null);
        if (a) attempted.push(a);
        // Stage 2's own pause (its setting comes with the batch; the heartbeat's is stage 1's).
        if (a && batch.itemDelaySeconds > 0)
          await this.step('pause', () => sleep(batch.itemDelaySeconds * 1000));
      }
      if (attempted.length === 0) {
        this.steps = null;
        if (batch.stage !== EDIT_STAGE) await this.editsBetween();
        continue;
      }
      const after = await this.step('calibre list after', () =>
        this.listChunk(
          login,
          attempted.map((a) => a.book.calibreId),
          fields
        )
      );
      for (const a of attempted) {
        if (this.stopped) return;
        await this.step('confirm', () =>
          this.confirmBook(batch, login, a, after.get(a.book.calibreId) ?? null, fields)
        );
      }
      this.log.info(`Timing: ${this.steps.summary(chunk.length)}`);
      this.steps = null;
      if (batch.stage !== EDIT_STAGE) await this.editsBetween();
    }
  }

  /** Where Calibre's old cover of a book is kept (apply batch's quarantine folder). */
  private oldCoverFile(batch: Batch, calibreId: number): string {
    return path.join(this.quarantine.batchDir(batch.id), String(calibreId), 'old-cover.jpg');
  }

  /** The batch's cover of a book from the server, into the sidecar's temp folder (checked). */
  private async coverToTmp(batch: Batch, calibreId: number): Promise<string> {
    const base = path.join(this.opts.config.coverTmpDir, `${batch.id}-${calibreId}`);
    // Only this sidecar writes its temp folder: a leftover from a stop is replaced.
    for (const ext of ['jpg', 'png', 'part']) await fsp.rm(`${base}.${ext}`, { force: true });
    const part = `${base}.part`;
    const got = await this.step('cover download', async () => {
      const g = await this.retry(() => this.api.downloadCover(batch.id, calibreId, 'cover', part));
      if (g.sha256 && (await sha256File(part)) !== g.sha256)
        throw new Error('The cover download is incomplete');
      return g;
    });
    const tmp = `${base}.${got.ext === 'png' ? 'png' : 'jpg'}`;
    await fsp.rename(part, tmp);
    return tmp;
  }

  /** Verify with the server, then one set_metadata call. Returns what was attempted, or null. */
  private async writeBook(
    batch: Batch,
    login: Login,
    book: Stage2Book,
    current: Record<string, unknown> | null
  ): Promise<{
    book: Stage2Book;
    error: string | null;
    oldCoverPath: string | null;
    coverSkipped: string | null;
  } | null> {
    const keptOld = batch.kind === 'apply' ? this.oldCoverFile(batch, book.calibreId) : null;
    const oldCoverPath =
      keptOld && (await this.step('quarantine check', () => exists(keptOld))) ? keptOld : null;
    const answer = await this.step('server verify', () =>
      this.retry(() => this.api.verifyBook(batch.id, book.calibreId, { current, oldCoverPath }))
    );
    for (const it of answer.items) {
      const f = book.fields.find((x) => x.itemId === it.itemId);
      if (f) f.state = it.state;
    }
    if (answer.action !== 'write') return null;
    const fields = [...answer.fields];
    let coverSkipped: string | null = null;
    let savedOld = oldCoverPath;
    let tmp: string | null = null;
    if (answer.cover) {
      if (batch.kind === 'apply') {
        if (answer.saveOldCover && !savedOld) {
          try {
            const file = this.oldCoverFile(batch, book.calibreId);
            await this.step('old cover to quarantine', async () => {
              await fsp.mkdir(path.dirname(file), { recursive: true });
              await this.retry(() =>
                this.api.downloadCover(batch.id, book.calibreId, 'old-cover', file)
              );
            });
            savedOld = file;
          } catch (err) {
            coverSkipped = `Calibre's old cover couldn't be kept in the quarantine: ${shorten((err as Error).message, 300)}`;
          }
        }
        if (!coverSkipped && answer.coverFrom) {
          // 1.5.0: the user's Undo of a cover puts back Calibre's earlier picture from the
          // quarantine (setFields checks the path is inside it).
          if (await exists(answer.coverFrom)) fields.push(`cover:${answer.coverFrom}`);
          else coverSkipped = 'The earlier picture is not in the quarantine any more';
        } else if (!coverSkipped) {
          try {
            tmp = await this.coverToTmp(batch, book.calibreId);
            fields.push(`cover:${tmp}`);
          } catch (err) {
            coverSkipped = `The book's cover couldn't be fetched: ${shorten((err as Error).message, 300)}`;
          }
        }
      } else if (answer.oldCoverPath && (await exists(answer.oldCoverPath))) {
        fields.push(`cover:${answer.oldCoverPath}`);
      } else if (answer.coverArchived) {
        // 1.9.4: the quarantine's copy was trimmed: the same picture from the cover archive.
        try {
          tmp = await this.coverToTmp(batch, book.calibreId);
          fields.push(`cover:${tmp}`);
        } catch (err) {
          coverSkipped = `Calibre's old cover couldn't be fetched from the cover archive: ${shorten((err as Error).message, 300)}`;
        }
      } else {
        coverSkipped = "Calibre's old cover is not in the quarantine any more";
      }
    }
    let error: string | null = null;
    if (fields.length > 0) {
      try {
        await this.step(writeKind(fields), () =>
          this.calibredb.setFields(login, book.calibreId, fields, [
            this.opts.config.coverTmpDir,
            this.opts.config.quarantineDir
          ])
        );
      } catch (err) {
        if (this.stopped) throw err;
        error = shorten((err as Error).message, 1000);
        this.log.error(`Book ${book.calibreId}: ${error}`);
      } finally {
        if (tmp) await fsp.rm(tmp, { force: true }).catch(() => {});
      }
    }
    return { book, error, oldCoverPath: savedOld, coverSkipped };
  }

  /**
   * What Calibre shows after the write decides. After an error or a timeout the write may
   * still happen (the content server keeps working after its 408): look again until it shows
   * or the wait is over. Never written twice.
   */
  private async confirmBook(
    batch: Batch,
    login: Login,
    a: {
      book: Stage2Book;
      error: string | null;
      oldCoverPath: string | null;
      coverSkipped: string | null;
    },
    current: Record<string, unknown> | null,
    fields: string
  ): Promise<void> {
    const send = (cur: unknown, finalReport: boolean) =>
      this.retry(() =>
        this.api.writtenBook(batch.id, a.book.calibreId, {
          current: cur,
          error: a.error,
          final: finalReport,
          oldCoverPath: a.oldCoverPath,
          coverSkipped: a.coverSkipped
        })
      );
    let answer = await send(current, false);
    if (!answer.done && (a.error === null || !mayStillHappen(a.error))) {
      // Calibre answered the write (without an error, or with a definite refusal such as
      // "Permission denied"): what it shows now is final. Waiting is only for a write that
      // timed out or lost its connection, which Calibre may still finish (seen on the NAS
      // 2026-11-15: refusals and values Calibre stores differently were waited on for 10 min).
      answer = await send(current, true);
    } else if (!answer.done) {
      const until = Date.now() + this.opts.config.writeWaitSeconds * 1000;
      const done = await this.pollUntil(until, async () => {
        const now =
          (await this.calibredb.listBooks(login, [a.book.calibreId], fields)).get(
            a.book.calibreId
          ) ?? null;
        const r = await send(now, false);
        return r.done ? r : null;
      });
      if (done) answer = done;
      else {
        let last: unknown = null;
        try {
          last =
            (await this.calibredb.listBooks(login, [a.book.calibreId], fields)).get(
              a.book.calibreId
            ) ?? null;
        } catch {
          // Calibre still busy: the server marks what it can't see as failed.
        }
        answer = await send(last, true);
      }
    }
    for (const it of answer.items) {
      const f = a.book.fields.find((x) => x.itemId === it.itemId);
      if (f) f.state = it.state;
    }
  }

  /** The metadata.db snapshot, saved into the batch folder before the first item. */
  private async saveSnapshot(batch: Batch): Promise<void> {
    const dir = this.quarantine.batchDir(batch.id);
    const nameOf = (n: number) => path.join(dir, n === 1 ? 'metadata.db' : `metadata-${n}.db`);
    // An earlier attempt may have saved it already.
    for (let n = 1; n < 100; n++) {
      const file = nameOf(n);
      if (!(await exists(file))) {
        // Each try takes the next free name: a download cut off part way leaves its file (the
        // quarantine is never deleted from), and a try into that name again failed with EEXIST
        // on every retry, holding every batch behind it (found live 2026-11-26: a stage-5 batch
        // stuck 30 minutes with the user's edits queued behind it).
        const saved = await this.retry(async () => {
          let m = n;
          while (m < 100 && (await exists(nameOf(m)))) m++;
          if (m >= 100) throw new Error('Too many snapshot files in the batch folder');
          await this.api.downloadSnapshot(batch.id, nameOf(m));
          return nameOf(m);
        });
        const sha = await sha256File(saved);
        if (batch.snapshotSha256 && sha !== batch.snapshotSha256) {
          throw new Error('The downloaded metadata.db snapshot is incomplete; trying again later');
        }
        await this.retry(() => this.api.snapshotSaved(batch.id, sha));
        return;
      }
      if (batch.snapshotSha256 && (await sha256File(file)) === batch.snapshotSha256) {
        await this.retry(() => this.api.snapshotSaved(batch.id, batch.snapshotSha256!));
        return;
      }
    }
    throw new Error('Too many snapshot files in the batch folder');
  }

  private async applyItem(batch: Batch, item: BatchItem): Promise<void> {
    const login = this.requireLogin();
    if (item.state === 'pending') {
      const book = await this.calibredb.book(login, item.calibreId);
      if (!book) {
        await this.report(batch, item, {
          step: 'skipped',
          detail: 'The copy is no longer in Calibre'
        });
        return;
      }
      if (book.uuid !== item.uuid) {
        await this.report(batch, item, {
          step: 'skipped',
          detail: 'The Calibre id now belongs to another book'
        });
        return;
      }
      if (!hasEpub(book.formats)) {
        await this.report(batch, item, {
          step: 'skipped',
          detail: 'The copy has no EPUB in Calibre any more'
        });
        return;
      }
      const then = calibreTime(item.lastModified);
      const now = calibreTime(book.last_modified);
      if (then !== null && now !== null && Math.abs(now - then) > 1000) {
        await this.report(batch, item, {
          step: 'skipped',
          detail: 'The copy was changed in Calibre since the analysis'
        });
        return;
      }
      const kept = await this.calibredb.book(login, item.kept.calibreId);
      const keptProblem = keptCopyProblem(kept, item.kept.uuid);
      if (keptProblem) {
        await this.report(batch, item, { step: 'skipped', detail: keptProblem });
        return;
      }
      await this.report(batch, item, { step: 'verified' });
    }
    if (item.state === 'verified') {
      const dir = await this.exportItem(batch, item, login);
      const epub = await this.quarantine.epubIn(dir);
      if (!epub) throw new Error('The export has no EPUB');
      const sha = await this.step('hash export', () => sha256File(epub));
      if (sha !== item.sha256) {
        await this.report(batch, item, {
          step: 'failed',
          detail: `The exported EPUB differs from the analysed file (${sha.slice(0, 12)}…); nothing was removed`
        });
        return;
      }
      await this.quarantine.createOnce(
        path.join(this.quarantine.batchDir(batch.id), `${item.calibreId}.json`),
        JSON.stringify(
          {
            removed: {
              calibreId: item.calibreId,
              uuid: item.uuid,
              title: item.title,
              formats: item.formats
            },
            duplicateOf: item.kept,
            sha256: item.sha256,
            exportedTo: path.basename(dir),
            exportedAt: new Date().toISOString()
          },
          null,
          2
        )
      );
      await this.report(batch, item, { step: 'exported', quarantineDir: dir, exportSha256: sha });
    }
    if (item.state === 'exported') {
      // Decided with the user 2026-11-13: the removed copy's own tags (PeepoHappyBooks,
      // TMW-collection-*, ...) are added to the copy that stays instead of leaving with it.
      if (item.addTags.length > 0) {
        const kept = await this.calibredb.book(login, item.kept.calibreId);
        if (!kept || kept.uuid !== item.kept.uuid) throw new Error('The copy to keep is gone');
        const have = new Set(kept.tags.map((t) => t.toLowerCase()));
        const missing = item.addTags.filter((t) => !have.has(t.toLowerCase()));
        if (missing.length > 0) {
          await this.calibredb.setTags(login, kept.id, [...kept.tags, ...missing]);
          const after = await this.calibredb.book(login, kept.id);
          const now = new Set((after?.tags ?? []).map((t) => t.toLowerCase()));
          if (!missing.every((t) => now.has(t.toLowerCase()))) {
            throw new Error('Calibre did not keep the added tags');
          }
          this.log.info(`Added ${missing.join(', ')} to ${kept.id} (from ${item.calibreId})`);
        }
      }
      await this.report(batch, item, { step: 'tagged' });
    }
    if (item.state === 'tagged') {
      const present = await this.calibredb.book(login, item.calibreId);
      if (present) {
        // Right before the one step that can't be taken back by the cleanup alone: the copy
        // that stays must still be there with its EPUB.
        const keptProblem = keptCopyProblem(
          await this.calibredb.book(login, item.kept.calibreId),
          item.kept.uuid
        );
        if (keptProblem) {
          await this.report(batch, item, { step: 'skipped', detail: keptProblem });
          return;
        }
        try {
          await this.calibredb.ok('remove', login, [String(item.calibreId)]);
        } catch (err) {
          // The request can time out while Calibre still removes the book (seen on the NAS,
          // 2026-11-14): look whether it goes before calling the item failed, or the removal
          // would be missing from the records (no Undo, no handoff).
          if (this.stopped) throw err;
          this.log.info(
            `Remove ${item.calibreId}: ${shorten((err as Error).message, 200)}; waiting to see whether Calibre removes it`
          );
          if (!(await this.waitUntilGone(login, item))) throw err;
        }
      }
      if (await this.calibredb.book(login, item.calibreId)) {
        throw new Error('Calibre still lists the copy after remove');
      }
      await this.report(batch, item, { step: 'removed' });
      this.log.info(
        `Removed ${item.calibreId} (duplicate of ${item.kept.calibreId}): ${item.title}`
      );
    }
  }

  /** Exports one copy into a new folder of the batch (or finds an earlier complete export). */
  private async exportItem(batch: Batch, item: BatchItem, login: Login): Promise<string> {
    const earlier = await this.quarantine.findExport(batch.id, item.calibreId, item.sha256);
    if (earlier) return earlier;
    const dir = await this.quarantine.freshName(
      this.quarantine.batchDir(batch.id),
      String(item.calibreId)
    );
    await fsp.mkdir(dir);
    await this.calibredb.ok('export', login, [
      '--to-dir',
      dir,
      '--single-dir',
      '--dont-update-metadata',
      '--template',
      'book',
      String(item.calibreId)
    ]);
    return dir;
  }

  /**
   * Undo: the tags this removal added to the kept copy come off again (only those; other tags,
   * also ones the user added since, stay), then the item is reported as brought back.
   */
  private async restored(
    batch: Batch,
    item: BatchItem,
    report: StepReport,
    after?: () => Promise<void>
  ): Promise<void> {
    if (item.addTags.length > 0) {
      const login = this.requireLogin();
      const kept = await this.calibredb.book(login, item.kept.calibreId);
      if (kept) {
        const off = new Set(item.addTags.map((t) => t.toLowerCase()));
        const left = kept.tags.filter((t) => !off.has(t.toLowerCase()));
        if (left.length !== kept.tags.length) await this.calibredb.setTags(login, kept.id, left);
      }
    }
    // 1.8.0: a fold's Undo takes the format it gave the twin off again, once the copy is back.
    if (after) await after();
    await this.report(batch, item, report);
  }

  /**
   * Undo, once per batch before its items: asks Calibre's trash for all the batch's books that
   * aren't back yet in ONE call. Calibre reads its whole trash on every call (minutes with
   * thousands of entries on the NAS) and keeps restoring after the request itself times out
   * (HTTP 408), so the items then wait for their books to reappear.
   *
   * Never two overlapping requests: the plan is written to the batch's quarantine folder
   * before asking, and after a restart a plan younger than the wait is waited on instead of
   * asking again. A book is re-added from the quarantine only when Calibre answered that it
   * isn't in its trash, so a book that is still coming back is never added a second time.
   */
  private async requestTrashRestore(batch: Batch): Promise<TrashRestorePlan> {
    const open = batch.items.filter((i) => !['restored', 'failed', 'skipped'].includes(i.state));
    const plan: TrashRestorePlan = { requested: [], notInTrash: [], requestedAt: Date.now() };
    if (open.length === 0) return plan;
    if (!this.trashRestore) {
      // Calibre older than 9.18 has no trash restore: re-add from the quarantine.
      plan.notInTrash = open.map((i) => i.calibreId);
      return plan;
    }
    const dir = this.quarantine.batchDir(batch.id);
    const earlier = await latestRestorePlan(dir);
    const waitMs = this.opts.config.trashRestoreWaitSeconds * 1000;
    if (earlier && Date.now() - earlier.requestedAt < waitMs) {
      this.log.info(`Undo ${batch.id}: waiting for the trash restore asked for earlier`);
      return earlier;
    }
    const login = this.requireLogin();
    let present = new Map<number, string>();
    try {
      present = await this.calibredb.presentUuids(
        login,
        open.map((i) => i.calibreId)
      );
    } catch (err) {
      // Calibre is busy: the trash is asked for every book; one already back is simply not
      // in the trash any more, and each item looks for its book before anything else.
      this.log.info(
        `Undo ${batch.id}: couldn't see which books are back yet: ${shorten((err as Error).message, 160)}`
      );
    }
    const notBack = open.filter((i) => present.get(i.calibreId) !== i.uuid);
    // Books the server saw are no longer in Calibre's trash folder go straight to re-adding:
    // on a big trash calibre answers HTTP 408 to every restore, which would also hide its
    // refusal of the whole request because of them (nothing would come back).
    plan.notInTrash.push(
      ...notBack.filter((i) => i.inCalibreTrash === false).map((i) => i.calibreId)
    );
    let ask = notBack.filter((i) => i.inCalibreTrash !== false).map((i) => i.calibreId);
    // Calibre refuses the whole call when any id isn't in its trash, naming those ids: they
    // are set aside (re-added later) and the rest is asked for again.
    for (let attempt = 0; attempt < 5 && ask.length > 0; attempt++) {
      plan.requestedAt = Date.now();
      await this.saveRestorePlan(dir, { ...plan, requested: [...plan.requested, ...ask] });
      let r: RunResult | null = null;
      try {
        r = await this.calibredb.run('trash_restore', login, ask.map(String));
      } catch (err) {
        // Our own time limit stopped calibredb; Calibre may still be working on it.
        this.log.info(`Undo ${batch.id}: ${(err as Error).message}`);
      }
      const missing = r && r.code !== 0 ? notInTrashIds(`${r.stderr}\n${r.stdout}`) : [];
      if (missing.length > 0) {
        plan.notInTrash.push(...ask.filter((id) => missing.includes(id)));
        ask = ask.filter((id) => !missing.includes(id));
        continue;
      }
      plan.requested.push(...ask);
      const said = r
        ? shorten(`${r.stderr}\n${r.stdout}`.trim().split(/\r?\n/).pop() ?? '', 200)
        : '';
      this.log.info(
        `Undo ${batch.id}: asked Calibre's trash for ${ask.length} books (${r ? `exit ${r.code}${said ? `: ${said}` : ''}` : 'no answer yet'})`
      );
      ask = [];
    }
    await this.saveRestorePlan(dir, plan);
    return plan;
  }

  private async saveRestorePlan(dir: string, plan: TrashRestorePlan): Promise<void> {
    // A new file each time: nothing in the quarantine is ever overwritten.
    const file = await this.quarantine.freshName(dir, `trash-restore-${Date.now()}`, '.json');
    await this.quarantine.createOnce(file, JSON.stringify(plan, null, 2));
  }

  /** True once the copy is gone from Calibre, waiting up to the configured time. */
  /**
   * Looks every WAIT_POLL_SECONDS until `check` gives a value or `until` (ms) passes. A look
   * that fails (calibre busy: HTTP 408, a network timeout) only means "not known yet".
   */
  private async pollUntil<T>(until: number, check: () => Promise<T | null>): Promise<T | null> {
    for (;;) {
      try {
        const found = await check();
        if (found !== null) return found;
      } catch (err) {
        if (err instanceof StopWaiting) throw err;
        this.log.info(`Calibre didn't answer yet: ${shorten((err as Error).message, 160)}`);
      }
      if (this.stopped) throw new Error('Stopping');
      if (Date.now() >= until) return null;
      await sleep(
        Math.min(this.opts.config.waitPollSeconds * 1000, Math.max(0, until - Date.now()))
      );
    }
  }

  /** True once the copy is gone from Calibre, waiting up to the configured time. */
  private async waitUntilGone(login: Login, item: BatchItem): Promise<boolean> {
    const until = Date.now() + this.opts.config.removeWaitSeconds * 1000;
    const gone = await this.pollUntil(until, async () => {
      const book = await this.calibredb.book(login, item.calibreId);
      return !book || book.uuid !== item.uuid ? true : null;
    });
    return gone === true;
  }

  /** The book back in Calibre with its UUID, waiting up to the configured time after asking. */
  private async waitForBook(
    login: Login,
    item: BatchItem,
    requestedAt: number
  ): Promise<{ id: number; uuid: string } | null> {
    const until = requestedAt + this.opts.config.trashRestoreWaitSeconds * 1000;
    return this.pollUntil(until, async () => {
      const back = await this.calibredb.book(login, item.calibreId);
      return back && back.uuid === item.uuid ? back : null;
    });
  }

  private async undoItem(
    batch: Batch,
    item: BatchItem,
    plan: TrashRestorePlan,
    after?: () => Promise<void>
  ): Promise<void> {
    const login = this.requireLogin();
    // Already back (an earlier attempt's report was lost, or Calibre finished after a restart)?
    let present: Awaited<ReturnType<Calibredb['book']>> | undefined;
    try {
      present = await this.calibredb.book(login, item.calibreId);
    } catch (err) {
      present = undefined; // Calibre busy: not known yet
      this.log.info(`Calibre didn't answer yet: ${shorten((err as Error).message, 160)}`);
    }
    if (present && present.uuid === item.uuid) {
      await this.restored(
        batch,
        item,
        {
          step: 'restored',
          method: 'trash',
          calibreId: item.calibreId,
          uuid: item.uuid
        },
        after
      );
      return;
    }
    if (plan.requested.includes(item.calibreId)) {
      const back = await this.waitForBook(login, item, plan.requestedAt);
      if (!back) {
        const min = Math.round(this.opts.config.trashRestoreWaitSeconds / 60);
        throw new Error(
          `Calibre hasn't brought this book back from its trash within ${min} min of asking. It may still be working on it: Undo again later (books already back are recognized; nothing is added twice).`
        );
      }
      await this.restored(
        batch,
        item,
        {
          step: 'restored',
          method: 'trash',
          calibreId: back.id,
          uuid: back.uuid
        },
        after
      );
      this.log.info(`Restored ${item.calibreId} from Calibre's trash`);
      return;
    }
    if (!plan.notInTrash.includes(item.calibreId)) {
      throw new Error("Calibre's trash couldn't be asked for this book; Undo again");
    }
    // Not in Calibre's trash any more (expired or emptied): the quarantine copy below.
    // Re-add the quarantined export (new Calibre id and UUID).
    const dir = item.quarantineDir;
    // 1.8.0: a folded copy has no EPUB; its export holds its own file (AZW3, ZIP…).
    const bookFile = !dir
      ? null
      : batch.stage === FORMATS_STAGE
        ? await this.quarantine.bookFileIn(dir)
        : await this.quarantine.epubIn(dir);
    if (!dir || !bookFile) {
      await this.report(batch, item, {
        step: 'failed',
        detail: "Not in Calibre's trash and the quarantine copy is gone"
      });
      return;
    }
    if (present === undefined) {
      // Never re-add without a clear answer that the book isn't back.
      present = await this.pollUntil(
        Date.now() + this.opts.config.removeWaitSeconds * 1000,
        async () => ({ book: await this.calibredb.book(login, item.calibreId) })
      ).then((r) => (r ? r.book : undefined));
      if (present === undefined) throw new Error("Calibre didn't answer; Undo again later");
      if (present && present.uuid === item.uuid) {
        await this.restored(
          batch,
          item,
          {
            step: 'restored',
            method: 'trash',
            calibreId: item.calibreId,
            uuid: item.uuid
          },
          after
        );
        return;
      }
    }
    // The note sits beside the copy's export, so every Undo of this copy (also a later one
    // after a failure) finds an earlier re-add that Calibre finished after a timeout.
    const note = path.join(path.dirname(dir), `${item.calibreId}.readd.json`);
    const newSinceNote = async (before: number[]) => {
      const now = await this.calibredb.idsWithTitle(login, item.title);
      const added = now.filter((id) => !before.includes(id));
      if (added.length > 1)
        throw new StopWaiting('An earlier re-add left more than one copy; check Calibre');
      return added.length === 1 ? await this.calibredb.book(login, added[0]) : null;
    };
    let before: number[];
    if (await exists(note)) {
      before = (JSON.parse(await fsp.readFile(note, 'utf8')) as { idsBefore: number[] }).idsBefore;
      const earlier = await newSinceNote(before);
      if (earlier) {
        await this.restored(
          batch,
          item,
          {
            step: 'restored',
            method: 'readd',
            calibreId: earlier.id,
            uuid: earlier.uuid
          },
          after
        );
        return;
      }
    } else {
      before = await this.calibredb.idsWithTitle(login, item.title);
      await this.quarantine.createOnce(
        note,
        JSON.stringify({ idsBefore: before, at: new Date().toISOString() })
      );
    }
    let back: { id: number; uuid: string } | null = null;
    try {
      const r = await this.calibredb.ok('add', login, [
        '--duplicates',
        '--one-book-per-directory',
        dir
      ]);
      const m = /Added book ids?:\s*([\d,\s]+)/i.exec(r.stdout);
      const newId = m ? Number(m[1].split(',')[0].trim()) : NaN;
      back = Number.isInteger(newId) ? await this.calibredb.book(login, newId) : null;
      if (!back) {
        throw new Error(
          `calibredb add did not report the new book: ${r.stdout.trim().slice(-200)}`
        );
      }
    } catch (err) {
      // The request can time out while Calibre still adds the book: wait for it to appear.
      this.log.info(
        `Re-add ${item.calibreId}: ${shorten((err as Error).message, 200)}; waiting to see whether Calibre added it`
      );
      back = await this.pollUntil(
        Date.now() + this.opts.config.trashRestoreWaitSeconds * 1000,
        () => newSinceNote(before)
      );
      if (!back) throw err;
    }
    await this.restored(
      batch,
      item,
      {
        step: 'restored',
        method: 'readd',
        calibreId: back.id,
        uuid: back.uuid
      },
      after
    );
    this.log.info(`Re-added ${item.calibreId} from the quarantine as ${back.id}`);
  }
}

/**
 * `custom_columns --details` lists a multiple-value text column with this label.
 * calibre 9.18 prints the label, then the column's settings as a Python dict
 * ({'datatype': 'text', 'is_multiple': True, 'label': 'illustrator', ...}); older versions
 * printed "label (id)" with indented "key: value" lines and is_multiple as a dict.
 */
export function hasMultipleTextColumn(output: string, label: string): boolean {
  const block = firstBlock(output, label);
  if (!block) return false;
  const text = /['"]?datatype['"]?\s*:\s*['"]?text\b/i.test(block);
  const multiple =
    /['"]?is_multiple['"]?\s*:\s*(True\b|true\b|\{\s*['"])/.test(block) &&
    !/['"]?is_multiple['"]?\s*:\s*(False\b|false\b|None\b|\{\s*\})/.test(block);
  return text && multiple;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The part of `custom_columns --details` output that describes one column. */
export function firstBlock(output: string, label: string): string | null {
  const name = escapeRegExp(label);
  // calibre 9.x: a dict per column, with one level of nested dicts.
  const labelKey = new RegExp(`['"]label['"]\\s*:\\s*['"]${name}['"]`);
  for (const m of output.matchAll(/\{(?:[^{}]|\{[^{}]*\})*\}/g)) {
    if (labelKey.test(m[0])) return m[0];
  }
  // Older output: "label (id)" followed by indented lines.
  const lines = output.split(/\r?\n/);
  const head = new RegExp(`^${name}\\s*\\(\\d+\\)`);
  const start = lines.findIndex((l) => head.test(l.trim()));
  if (start === -1) return null;
  const out = [lines[start]];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() === '' || /^\S/.test(l)) break;
    out.push(l);
  }
  return out.join('\n');
}

/** The library ids in `calibredb list --with-library http://…/#-` output (one per line). */
export function parseLibraryIds(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/\s/.test(l) && !l.includes(':'));
}

/** EPUB among calibredb's format names. */
export function hasEpub(formats: string[]): boolean {
  return formats.some((f) => f.toUpperCase() === 'EPUB');
}

/** Why the copy that stays can't be relied on, or null when it is there with its EPUB. */
export function keptCopyProblem(
  kept: { uuid: string; formats: string[] } | null,
  uuid: string
): string | null {
  if (!kept || kept.uuid !== uuid) return 'The copy to keep is no longer in Calibre';
  if (!hasEpub(kept.formats)) return 'The copy to keep has no EPUB in Calibre any more';
  return null;
}

/**
 * The ids in calibre's refusal "No entries in the trash bin for the books: 3, 4" (it refuses
 * the whole `trash restore` call when any id isn't in its trash).
 */
export function notInTrashIds(output: string): number[] {
  const m = /No entries in the trash bin for the books:\s*([\d,\s]+)/i.exec(output);
  if (!m) return [];
  return m[1]
    .split(/[,\s]+/)
    .filter((s) => /^\d+$/.test(s))
    .map(Number);
}

/** The newest trash-restore plan saved in a batch's quarantine folder, or null. */
export async function latestRestorePlan(dir: string): Promise<TrashRestorePlan | null> {
  let names: string[];
  try {
    names = await fsp.readdir(dir);
  } catch {
    return null;
  }
  const plans = names
    .map((n) => /^trash-restore-(\d+)(?:-\d+)?\.json$/.exec(n))
    .filter((m): m is RegExpExecArray => m !== null)
    .sort((a, b) => Number(b[1]) - Number(a[1]) || b[0].length - a[0].length);
  for (const m of plans) {
    try {
      const p = JSON.parse(await fsp.readFile(path.join(dir, m[0]), 'utf8')) as TrashRestorePlan;
      if (Array.isArray(p.requested) && Array.isArray(p.notInTrash) && p.requestedAt > 0) return p;
    } catch {
      // A half-written file (stopped while writing): try the one before.
    }
  }
  return null;
}
