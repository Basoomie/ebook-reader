/**
 * The audiobook cleanup inside the storage server (WP21a): the Audiobookshelf snapshot
 * (stage 0), identity (stage 1), books and file health (stage 2) and duplicates (stage 3,
 * WP21b). Analysis only: nothing here writes to the audiobook roots or to Audiobookshelf
 * (read-only mounts, the read-only file module, a GET-only ABS client). Every failure is
 * caught and logged; reading is never affected.
 */
import type { DiskPace } from '../disk-pace';
import { ENGLISH_SIDECAR_VERSION, LIBRARY_BATCH_BASE, type LibraryBatch } from './library-changes';
import type Database from 'better-sqlite3';
import type { DiskLock } from '../disk-lock';
import { DISK_OWNERS } from '../disk-lock';
import type { SecretStore } from '../secrets';
import { getSettings } from '../settings';
import { runSteps, runStepsSliced } from '../slices';
import { AbsClient, absKeyRefusal } from './abs-client';
import { AbsCovers, type AudioCover, type AudioCoverRef } from './abs-covers';
import { LibraryFolders, UNIT_FILES_SQL } from './library-folders';
import {
  getSnapshot,
  listSnapshots,
  progressCsv,
  saveSnapshot,
  takeAbsSnapshot,
  type AbsSnapshotData,
} from './abs-snapshot';
import { isWritable, lstatEntry } from './audio-source-fs';
import {
  AUDIO_ANALYSIS_STAGES,
  getAudioStage,
  listAudioStages,
  resumeAudioStage,
  setAudioStageMode,
  updateAudioStage,
  type AudioStageMode,
} from './audio-stages';
import { insideRoot } from './audio-source-fs';
import { cutClip, type ToolPaths } from './probe';
import { AudioStage1, identityCounts, type AudioStage1Progress } from './stage1-identity';
import { AudioStage2, booksCounts } from './stage2-books';
import { AudioStage3, openReviewGroups, stage3SettingsKey, type LoadedCopy } from './stage3-dups';
import {
  AudioStage4,
  STAGE4_UNITS_VERSION,
  stage4SettingsKey,
  stage4StartsOver,
} from './stage4-online';
import { audioSiteLines, onlineList, unitStates } from './online-views';
import { AiRunner, modeOf } from '../../ai/runner';
import { STAGE4_SPEC } from '../stage4/ai-prompt';
import { STAGE5_SPEC } from '../stage5/prompt';
import { META_SPEC } from './meta-prompt';
import { providerOf } from '../../ai/providers';
import { priceOf } from '../../ai/spend';
import { AudioStage5, stage5AskKey, stage5RulesKey } from './stage5-meta';
import { metaList } from './meta-views';
import type { FetchQueue } from '../stage4/queue';
import { AUDIENCE_SPEC } from '../../audience-lookup/prompt';
import { AUDIO_FETCH_SITES } from '../settings';
import type { AudioRoots, WalkResult } from './walk';
import { AudioStage6, type LinkBatch, type LinkOpResult } from './stage6-build';
import { AudioCovers } from './stage6-covers';
import {
  AudioSwitch,
  SWITCH_BATCH_BASE,
  type SwitchAction,
  type SwitchBatch,
  type SwitchReader,
} from './stage6-switch';
import { AUDIO_ON_STAGES } from './audio-stages';
import { stageIds } from './build-inputs';
import { librarySwitched } from './switch-state';
import {
  ARRIVAL_BATCH_BASE,
  AudioStage7,
  type ArrivalBatch,
  type ArrivalOpResult,
  type OtherRun,
  versionAtLeast,
} from './stage7-arrivals';
import { AudioStage8, type CalibreTarget } from './stage8-ebooks';
import { JAPANESE_AUDIO, ownerOf, stageOfRow, stageRow, type AudioLibrary } from './library';
import { DiskLock as DiskLockClass } from '../disk-lock';
import { found, hasWords, listDb, matchesSearch, whenSearching } from '../list-search';

/** A clip can't be cut now (a Calibre job uses the disk): try again in a moment. */
export class AudioBusyError extends Error {}

/** What the review page may record for a group (WP21e applies it). */
export type DupDecision = 'keep_all' | `keep:${string}` | 'clear';

const TICK_MS = 5000;
/** A stage the stopped daily run did not get to: its lists stay as they were. */
const HELD_TEXT = 'Waits for the next daily run';
const ROOTS_CHECK_MS = 60_000;

export interface AudioCleanupOptions {
  db: Database.Database;
  secrets: SecretStore;
  lock: DiskLock;
  /** The pace of bulk deletes on disk1, shared with the Calibre cleanup (disk1-paced-deletes.md). */
  pace?: DiskPace | null;
  /** null: CLEANUP_AUDIO_TORRENTS_DIR / CLEANUP_AUDIO_LIBRARY_DIR are not set. */
  roots: AudioRoots | null;
  tools: ToolPaths;
  /** Stage 3's labeled pairs (labels.json) as text, or why they can't be read. */
  readLabels?: () => { text: string | null; error: string | null };
  /** Library paths of files the reader wrote (merges): they never compete in stage 3. */
  readerWrittenFiles?: () => string[];
  /** Stage 6 (WP21e-1): a hash of the reader's audio links and folders (before vs after). */
  readerState?: () => string | null;
  fetchImpl?: typeof fetch;
  /** Stage 4 (WP21c): the shared fetch queue (the Calibre cleanup's), and its fetcher's state. */
  fetchQueue?: FetchQueue | null;
  fetcherStatus?: () => unknown;
  /**
   * The runner shared with the Calibre cleanup (WP20e: one runner for every stage that asks the
   * models), on the shared AI layer (src/ai/).
   */
  aiRunner: AiRunner;
  /**
   * Stage 8 (WP21g): the Calibre library it pairs with (the cleanup's target library: its
   * snapshot copy and folder, read only), or null; and its gate's labels.
   */
  calibre?: () => CalibreTarget | null;
  readEbookLabels?: () => { text: string | null; error: string | null };
  /**
   * WP22a: the library this service analyses (default Japanese, every stage as before). The
   * English library has stages 1-5 only.
   */
  library?: AudioLibrary;
  /**
   * WP22a: another library's reading of disk1 (the Japanese library's, for the English one): it
   * goes first, as Calibre does; null when it reads nothing now.
   */
  otherReading?: () => string | null;
  /** WP22b: the other library's daily run (one at a time; the English one after the Japanese). */
  otherStage7?: () => OtherRun | null;
  /** WP22b: whether the other library's switch is running (the reader's hold is shared). */
  otherSwitchRunning?: () => boolean;
  log?: (m: string) => void;
  logError?: (m: string, err?: unknown) => void;
}

/**
 * WP22a: the disk lock as a second library sees it: another library's reading counts like a
 * Calibre job (it waits, and a hold is given back at once). The Japanese library uses the lock
 * itself.
 */
export function yieldingLock(base: DiskLock, otherReading: () => string | null): DiskLock {
  const view = Object.create(DiskLockClass.prototype) as DiskLock;
  const other = () => otherReading() !== null;
  Object.assign(view, {
    tryAcquire: (owner: string, side: 'calibre' | 'audio', now?: number) =>
      side === 'audio' && other() && !base.holds(owner) ? false : base.tryAcquire(owner, side, now),
    acquire: async (
      owner: string,
      side: 'calibre' | 'audio',
      shouldStop: () => boolean = () => false,
    ) => {
      while (side === 'audio' && other() && !base.holds(owner)) {
        if (shouldStop()) return false;
        await new Promise((r) => setTimeout(r, 500));
      }
      return base.acquire(owner, side, () => shouldStop() || (side === 'audio' && other()));
    },
    release: (owner: string) => base.release(owner),
    calibreBusy: () => base.calibreBusy() || other(),
    holds: (owner: string) => base.holds(owner),
    shouldYield: (owner: string) => base.shouldYield(owner) || (base.holds(owner) && other()),
    state: () => base.state(),
    setCalibreApplying: (c: () => string | null) => base.setCalibreApplying(c),
  });
  return view;
}

export interface RootsCheck {
  ok: boolean;
  problem: string | null;
  checkedAt: number;
}

/**
 * Both roots must exist, be read-only to this process, and be on one filesystem (same device,
 * so inode numbers can be compared; /mnt/user's FUSE layer would make them up).
 */
export async function checkRoots(roots: AudioRoots | null): Promise<RootsCheck> {
  const now = Date.now();
  if (!roots) {
    return {
      ok: false,
      problem:
        'The audiobook folders are not set up (CLEANUP_AUDIO_TORRENTS_DIR, CLEANUP_AUDIO_LIBRARY_DIR)',
      checkedAt: now,
    };
  }
  const t = await lstatEntry(roots.torrents).catch(() => null);
  const l = await lstatEntry(roots.library).catch(() => null);
  if (!t?.isDir)
    return {
      ok: false,
      problem: `The torrents folder is missing: ${roots.torrents}`,
      checkedAt: now,
    };
  if (!l?.isDir)
    return {
      ok: false,
      problem: `The library folder is missing: ${roots.library}`,
      checkedAt: now,
    };
  for (const [name, dir] of [
    ['torrents', roots.torrents],
    ['library', roots.library],
  ] as const) {
    if (await isWritable(dir)) {
      return {
        ok: false,
        problem: `The ${name} folder is writable; the audiobook cleanup only runs on read-only mounts`,
        checkedAt: now,
      };
    }
  }
  if (t.dev !== l.dev) {
    return {
      ok: false,
      problem:
        'The two folders are on different filesystems, so their inode numbers can’t be compared (mount both from /mnt/disk1)',
      checkedAt: now,
    };
  }
  return { ok: true, problem: null, checkedAt: now };
}

export class AudioCleanupService {
  readonly stage1: AudioStage1 | null;
  readonly stage2: AudioStage2 | null;
  readonly stage3: AudioStage3 | null;
  readonly stage4: AudioStage4 | null;
  /** Stage 5 (WP21d): needs only cleanup.db (no folders, no disk, no fetching). */
  readonly stage5: AudioStage5;
  /** Stage 6 (WP21e-1): the build of japanese-new (needs the folders). */
  readonly stage6: AudioStage6 | null;
  /** WP21e-2: the switch to the new library (after stage 6). */
  readonly switcher: AudioSwitch | null;
  /** WP21e-2: covers for the books without embedded art (stop 3). */
  readonly covers: AudioCovers | null;
  readonly ai: AiRunner;
  private roots: RootsCheck = { ok: false, problem: 'Not checked yet', checkedAt: 0 };
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private running1: Promise<void> | null = null;
  private running2: Promise<void> | null = null;
  private running3: Promise<void> | null = null;
  private running4: Promise<void> | null = null;
  private running5: Promise<void> | null = null;
  private running6: Promise<void> | null = null;
  private runningSwitch: Promise<void> | null = null;
  private runningCovers: Promise<void> | null = null;
  private running7: Promise<void> | null = null;
  /** Stage 7 (WP21f-1): the daily new arrivals (after the switch). */
  readonly stage7: AudioStage7 | null;
  /** Stage 8 (WP21g): the second pass from the Calibre ebooks (a phase of stage 7's run). */
  readonly stage8: AudioStage8 | null;
  private snapshotting: Promise<void> | null = null;
  private stopped = false;
  waiting1: string | null = null;
  waiting2: string | null = null;
  waiting3: string | null = null;
  waiting4: string | null = null;
  waiting5: string | null = null;
  waiting6: string | null = null;

  /** A stage's line on its card (the stall alert reads it: progress/sources/audio.ts). */
  stageLine(stage: number): string | null {
    return (
      [
        null,
        this.waiting1,
        this.waiting2,
        this.waiting3,
        this.waiting4,
        this.waiting5,
        this.waiting6,
      ][stage] ?? null
    );
  }
  private readonly log: (m: string) => void;
  private readonly logError: (m: string, err?: unknown) => void;
  /** WP22a: the library this service analyses. */
  readonly library: AudioLibrary;
  /** The disk lock (for the English library: a view that gives way to the Japanese library). */
  private readonly lock: DiskLock;

  /** A stage's audio_stages row (stage 0, the Audiobookshelf snapshot, is shared). */
  private r(stage: number): number {
    return stage === 0 ? 0 : stageRow(this.library, stage);
  }

  /** A disk-lock owner name of this library. */
  private own(owner: string): string {
    return ownerOf(this.library, owner);
  }

  /**
   * WP22a: what of this library reads disk1 now (another library waits meanwhile), or null.
   * Stages 1-4's reading phases, the build, the switch and the daily run.
   */
  readingNow(): string | null {
    const name = `the ${this.library.label} library's`;
    if (this.running1 && this.stage1?.reading()) return `${name} stage 1`;
    if (this.running2) return `${name} stage 2`;
    const p3 = this.running3 ? this.stage3?.progress() : null;
    if (p3 && ['fingerprints', 'decode', 'verify'].includes(p3.phase)) return `${name} stage 3`;
    if (this.stage4?.reading()) return `${name} stage 4`;
    if (this.running6 || this.runningSwitch) return `${name} stage 6`;
    // A run that only waits for the other library's run reads nothing (both waited, 2026-12-29).
    if (this.running7 && !this.stage7?.waitsForOther()) return `${name} stage 7`;
    return null;
  }

  /** The waiting line when another library reads the disk (null when none does). */
  private otherLine(): string | null {
    const o = this.opts.otherReading?.() ?? null;
    return o ? `Waiting for the disk: ${o} is reading` : null;
  }

  private absCovers: AbsCovers | null = null;

  constructor(private readonly opts: AudioCleanupOptions) {
    this.log = opts.log ?? console.log;
    this.logError = opts.logError ?? console.error;
    this.library = opts.library ?? JAPANESE_AUDIO;
    this.lock = opts.otherReading ? yieldingLock(opts.lock, opts.otherReading) : opts.lock;
    const library = this.library;
    const lock = this.lock;
    const primary = library.primary;
    this.stage1 = opts.roots
      ? new AudioStage1({ db: opts.db, roots: opts.roots, lock, library, log: this.log })
      : null;
    this.stage2 = opts.roots
      ? new AudioStage2({
          db: opts.db,
          roots: opts.roots,
          tools: opts.tools,
          calibreBusy: () => {
            const s = opts.lock.state();
            return (
              s.calibreApplying !== null ||
              s.holder?.side === 'calibre' ||
              s.waiting.some((w) => w.side === 'calibre') ||
              (opts.otherReading?.() ?? null) !== null
            );
          },
          library,
          log: this.log,
        })
      : null;
    this.stage3 = opts.roots
      ? new AudioStage3({
          db: opts.db,
          roots: opts.roots,
          tools: opts.tools,
          lock,
          calibreBusy: () => lock.calibreBusy(),
          readLabels: opts.readLabels,
          readerWrittenFiles: opts.readerWrittenFiles,
          library,
          log: this.log,
        })
      : null;
    this.stage4 =
      opts.roots && this.stage3 && opts.fetchQueue
        ? new AudioStage4({
            db: opts.db,
            roots: opts.roots,
            tools: opts.tools,
            lock,
            queue: opts.fetchQueue,
            stage3: this.stage3,
            calibreBusy: () => lock.calibreBusy(),
            readLabels: opts.readLabels,
            library,
            log: this.log,
          })
        : null;
    this.ai = opts.aiRunner;
    this.stage5 = new AudioStage5({
      db: opts.db,
      runner: this.ai,
      readLabels: opts.readLabels,
      // WP21f-1: the new arrivals are decided with the arrivals' setup (default J).
      designs: (stage4Id) => this.stage7?.designsFor(stage4Id) ?? new Map(),
      library,
      log: this.log,
    });
    // The ebook pass (English part H2: every library with stage 8, each with the Calibre library
    // whose audio folder is its own); the build, the switch and the daily run are every library's
    // that has stages 6 and 7 (WP22b: the English library too). The Japanese pass keeps the shared
    // lock itself, as before; another library's gives way to the Japanese library.
    this.stage8 =
      library.stages.includes(8) && opts.calibre
        ? new AudioStage8({
            db: opts.db,
            lock: primary ? opts.lock : lock,
            calibre: opts.calibre,
            readLabels: opts.readEbookLabels,
            library: primary ? undefined : library,
            log: this.log,
          })
        : null;
    this.stage7 =
      library.stages.includes(7) && opts.roots
        ? new AudioStage7({
            library,
            otherRun: () => this.opts.otherStage7?.() ?? null,
            stuck: (n) =>
              n === 4 &&
              (this.opts.fetcherStatus?.() as { online?: boolean } | undefined)?.online === false,
            stage8: this.stage8,
            db: opts.db,
            aiSettings: () => opts.aiRunner.settings(),
            roots: {
              torrents: opts.roots.torrents,
              library: opts.roots.library,
              media: opts.roots.media ?? null,
            },
            lock,
            reanalyse: (n, listing) => this.reanalyse(n, listing),
            abs: () => {
              const s = getSettings(this.db).audiobooks;
              const key = this.opts.secrets.read('absApiKey');
              return s.absUrl && key
                ? { baseUrl: s.absUrl, apiKey: key, timeoutMs: s.absTimeoutSeconds * 1000 }
                : null;
            },
            fetchImpl: opts.fetchImpl,
            log: this.log,
          })
        : null;
    this.stage6 =
      library.stages.includes(6) && opts.roots
        ? new AudioStage6({
            library,
            db: opts.db,
            roots: {
              torrents: opts.roots.torrents,
              library: opts.roots.library,
              media: opts.roots.media ?? null,
            },
            lock,
            stage5: this.stage5,
            readerWritten: opts.readerWrittenFiles,
            log: this.log,
          })
        : null;
    this.switcher =
      this.stage6 && opts.roots
        ? new AudioSwitch({
            library,
            otherRunning: () => this.opts.otherSwitchRunning?.() ?? false,
            db: opts.db,
            stage6: this.stage6,
            roots: {
              torrents: opts.roots.torrents,
              library: opts.roots.library,
              media: opts.roots.media ?? null,
            },
            lock,
            pace: opts.pace ?? null,
            absLibraries: () => this.absLibraries(),
            log: this.log,
          })
        : null;
    const switcher = this.switcher;
    this.covers =
      this.stage6 && switcher
        ? new AudioCovers({
            library,
            db: opts.db,
            stage6: this.stage6,
            media: opts.roots?.media ?? null,
            switchState: () => switcher.state(),
            abs: () => {
              const s = getSettings(this.db).audiobooks;
              const key = this.opts.secrets.read('absApiKey');
              return s.absUrl && key
                ? { baseUrl: s.absUrl, apiKey: key, timeoutMs: s.absTimeoutSeconds * 1000 }
                : null;
            },
            fetchImpl: opts.fetchImpl,
            log: this.log,
          })
        : null;
  }

  /** WP21e-2: the reader's side of the switch (the server gives it once its audio services exist). */
  attachReader(reader: SwitchReader): void {
    this.switcher?.attachReader(reader);
    this.stage7?.attachReader(reader);
    void this.tick();
  }

  /** Audiobookshelf's libraries and folders now (a GET-only snapshot), or null. */
  private async absLibraries(): Promise<{ name: string | null; folders: string[] }[] | null> {
    const s = getSettings(this.db).audiobooks;
    if (!s.absUrl || !this.opts.secrets.read('absApiKey')) return null;
    await this.takeSnapshot();
    const p0 = getAudioStage(this.db, this.r(0)).progress as {
      lastId?: number;
      error?: string | null;
    };
    if (p0.error || !p0.lastId) return null;
    const snap = getSnapshot(this.db, p0.lastId);
    return snap ? snap.libraries.map((l) => ({ name: l.name, folders: l.folders })) : null;
  }

  get db(): Database.Database {
    return this.opts.db;
  }

  start({ timer = true }: { timer?: boolean } = {}): void {
    if (timer) {
      this.timer = setInterval(() => void this.tick(), TICK_MS);
      this.timer.unref();
      // The page's figures read once in turns, so its first look finds them in the page cache.
      this.statusSliced().catch(() => undefined);
    }
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.ticking;
    await this.running1;
    await this.running2;
    await this.running3;
    await this.running4;
    await this.running5;
    await this.running6;
    await this.runningSwitch;
    await this.runningCovers;
    await this.running7;
    await this.snapshotting;
    this.lock.release(this.own(DISK_OWNERS.audio7));
    this.lock.release(this.own(DISK_OWNERS.audio1));
    this.lock.release(this.own(DISK_OWNERS.audio3));
    this.lock.release(this.own(DISK_OWNERS.audio4));
    this.lock.release(this.own(DISK_OWNERS.audio6));
    this.lock.release(this.own(DISK_OWNERS.audio6switch));
  }

  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.ticking) return this.ticking;
    this.ticking = (async () => {
      // Set before the round runs: a step that asks a stage to run again calls tick() from
      // inside the round (WP21f-1: stage 7's first step started a second stage-7 loop).
      await Promise.resolve();
      try {
        await this.round();
      } catch (err) {
        this.logError('Audiobook cleanup: round failed:', err);
      } finally {
        this.ticking = null;
      }
    })();
    return this.ticking;
  }

  private async round(): Promise<void> {
    if (Date.now() - this.roots.checkedAt > ROOTS_CHECK_MS || !this.roots.ok) {
      this.roots = await checkRoots(this.opts.roots);
    }
    this.round1();
    this.round2();
    this.round3();
    this.round4();
    this.round5();
    if (this.stage6 || this.stage7) {
      this.round6();
      this.roundSwitch();
      this.round7();
    }
    // What the providers still keep of collected batches (at the batch poll pace). Settings >
    // AI's batch tests are polled by the shared AI layer itself.
    await this.ai.sweepBatchData().catch((err: Error) => this.logError('AI: batch data:', err));
  }

  /** Whether a stage may not start by itself: the daily run was stopped before it, or is not there yet. */
  private held(stage: number): boolean {
    const from = this.stage7?.heldFrom() ?? null;
    return from !== null && stage >= from;
  }

  private round1(): void {
    const st = getAudioStage(this.db, this.r(1));
    if (st.mode === 'off' || !this.stage1) {
      this.waiting1 = st.mode === 'off' ? null : this.roots.problem;
      return;
    }
    if (!this.roots.ok) {
      this.waiting1 = this.roots.problem;
      return;
    }
    const p = this.stage1.progress() ?? this.stage1.restart();
    if (p.phase === 'done') {
      this.waiting1 = p.error ? `The analysis failed: ${p.error}` : 'Preview: nothing is changed';
      return;
    }
    if (this.held(1)) {
      this.waiting1 = HELD_TEXT;
      return;
    }
    this.waiting1 = this.waiting1Text(p);
    if (!this.running1) this.run1();
  }

  /**
   * What stage 1 is doing now. Both its listing (walk) and its hashing wait while a Calibre job
   * uses the disk, so both say so (found live 2026-11-17: the listing waited but the page said
   * "Analysing").
   */
  private waiting1Text(p: AudioStage1Progress): string {
    if (p.phase === 'walk' || p.phase === 'hash') {
      const other = this.otherLine();
      if (other) return other;
      const lock = this.lock.state();
      if (lock.calibreApplying) return `Waiting for the disk: ${lock.calibreApplying}`;
      if (lock.holder && lock.holder.owner !== this.own(DISK_OWNERS.audio1)) {
        return `Waiting for the disk: ${lock.holder.owner} is reading`;
      }
      if (lock.waiting.some((w) => w.side === 'calibre'))
        return 'Giving the disk to the Calibre cleanup';
    }
    return 'Analysing';
  }

  private run1(): void {
    const stage = this.stage1!;
    const stop = () =>
      this.stopped || getAudioStage(this.db, this.r(1)).mode === 'off' || this.held(1);
    this.running1 = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          const done = await stage.step(stop);
          if (done) break;
          const p = stage.progress();
          if (p) this.waiting1 = this.waiting1Text(p);
          // A step that gave the disk away (or is waiting for it) lets the Calibre job run.
          if (p?.phase === 'hash' && !this.lock.holds(this.own(DISK_OWNERS.audio1))) {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      } catch (err) {
        this.logError('Audiobook cleanup: stage 1 failed:', err);
      } finally {
        this.lock.release(this.own(DISK_OWNERS.audio1));
        this.running1 = null;
        void this.tick();
      }
    })();
  }

  private round2(): void {
    const st = getAudioStage(this.db, this.r(2));
    if (st.mode === 'off' || !this.stage2) {
      this.waiting2 = st.mode === 'off' ? null : this.roots.problem;
      return;
    }
    if (!this.roots.ok) {
      this.waiting2 = this.roots.problem;
      return;
    }
    const p = this.stage2.progress() ?? this.stage2.restart();
    if (p.phase === 'done') {
      this.waiting2 = p.error ? `The analysis failed: ${p.error}` : 'Preview: nothing is changed';
      return;
    }
    if (this.stage1Reading()) {
      this.waiting2 = 'Waiting for stage 1 to finish reading the files (both read the same disk)';
      return;
    }
    this.waiting2 =
      this.otherLine() ??
      (this.lock.calibreBusy() ? 'Waiting while the Calibre cleanup uses the disk' : 'Analysing');
    if (!this.running2) this.run2();
  }

  /** Stage 2 starts only once stage 1 has finished listing and hashing (found live 2026-11-17:
   * stage 2 said "Analysing" while its listing was queued behind stage 1's). */
  private stage1Reading(): boolean {
    return getAudioStage(this.db, this.r(1)).mode !== 'off' && this.stage1?.reading() === true;
  }

  private run2(): void {
    const stage = this.stage2!;
    const stop = () =>
      this.stopped || getAudioStage(this.db, this.r(2)).mode === 'off' || this.stage1Reading();
    this.running2 = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          const done = await stage.step(stop);
          if (done) break;
        }
      } catch (err) {
        this.logError('Audiobook cleanup: stage 2 failed:', err);
      } finally {
        this.running2 = null;
        void this.tick();
      }
    })();
  }

  private round3(): void {
    const st = getAudioStage(this.db, this.r(3));
    if (st.mode === 'off' || !this.stage3) {
      this.waiting3 = st.mode === 'off' ? null : this.roots.problem;
      return;
    }
    if (!this.roots.ok) {
      this.waiting3 = this.roots.problem;
      return;
    }
    // Stage 3 compares what stages 1 and 2 found: it starts once both have finished, and
    // starts over when either ran again.
    const s1 = getAudioStage(this.db, this.r(1)).progress as {
      analysisId?: string;
      phase?: string;
    };
    const s2 = getAudioStage(this.db, this.r(2)).progress as {
      analysisId?: string;
      phase?: string;
    };
    if (s1.phase !== 'done' || s2.phase !== 'done') {
      this.waiting3 = 'Waiting for stages 1 and 2 to finish (stage 3 compares what they found)';
      return;
    }
    if (this.held(3)) {
      this.waiting3 = HELD_TEXT;
      return;
    }
    let p = this.stage3.progress();
    if (!p || (p.stage1Id && (p.stage1Id !== s1.analysisId || p.stage2Id !== s2.analysisId))) {
      if (this.running3) return;
      p = this.stage3.restart();
    }
    // Changed settings: compare again from the stored measurements (nothing read twice).
    const key = stage3SettingsKey(getSettings(this.db).audiobooks);
    if (p.rulesKey && p.rulesKey !== key && p.phase !== 'copies' && p.phase !== 'candidates') {
      if (this.running3) return;
      this.stage3.recompare();
      p = this.stage3.progress()!;
    }
    if (p.phase === 'done') {
      this.waiting3 = p.error ? `The analysis failed: ${p.error}` : 'Preview: nothing is changed';
      return;
    }
    this.waiting3 = this.waiting3Text();
    if (!this.running3) this.run3();
  }

  /** What stage 3 is doing now, and what it waits for. */
  private waiting3Text(): string {
    const p = this.stage3?.progress();
    const lock = this.lock.state();
    const other = this.otherLine();
    if (other && p && ['fingerprints', 'decode', 'verify'].includes(p.phase)) return other;
    if (p?.phase === 'fingerprints' && this.lock.calibreBusy()) {
      return 'Waiting while the Calibre cleanup uses the disk';
    }
    if (p?.phase === 'decode' && !this.lock.holds(this.own(DISK_OWNERS.audio3))) {
      if (lock.calibreApplying) return `Waiting for the disk: ${lock.calibreApplying}`;
      if (lock.holder && lock.holder.owner !== this.own(DISK_OWNERS.audio3)) {
        return `Waiting for the disk: ${lock.holder.owner} is reading`;
      }
      if (lock.waiting.some((w) => w.side === 'calibre'))
        return 'Giving the disk to the Calibre cleanup';
    }
    return 'Analysing';
  }

  /** Stages 1 and 2 have both finished (stage 3 works only on what they found). */
  private stages12Done(): boolean {
    const s1 = getAudioStage(this.db, this.r(1)).progress as { phase?: string };
    const s2 = getAudioStage(this.db, this.r(2)).progress as { phase?: string };
    return s1.phase === 'done' && s2.phase === 'done';
  }

  private run3(): void {
    const stage = this.stage3!;
    // Stage 3 also stops when stage 1 or 2 runs again (found live 2026-11-18: it kept reading
    // while stage 2 listed the folders again); round3 then waits and starts it over.
    const stop = () =>
      this.stopped || getAudioStage(this.db, this.r(3)).mode === 'off' || !this.stages12Done();
    this.running3 = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          const done = await stage.step(stop);
          this.waiting3 = this.waiting3Text();
          if (done) break;
          // Let the server answer requests between steps (each is short).
          await new Promise((r) => setImmediate(r));
          const p = stage.progress();
          if (p?.phase === 'decode' && !this.lock.holds(this.own(DISK_OWNERS.audio3))) {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      } catch (err) {
        this.logError('Audiobook cleanup: stage 3 failed:', err);
      } finally {
        this.lock.release(this.own(DISK_OWNERS.audio3));
        this.running3 = null;
        void this.tick();
      }
    })();
  }

  /**
   * Stage 4 (WP21c): looks the recordings stage 3 found up online. It starts once stage 3 has
   * finished, starts over when stage 3 runs again, and decides again (nothing fetched twice)
   * when its settings change. It needs the fetch container (the Calibre cleanup's queue).
   */
  private round4(): void {
    const st = getAudioStage(this.db, this.r(4));
    if (st.mode === 'off' || !this.stage4) {
      this.waiting4 =
        st.mode === 'off'
          ? null
          : !this.opts.fetchQueue
            ? 'The fetch container is not set up'
            : this.roots.problem;
      return;
    }
    if (!this.roots.ok) {
      this.waiting4 = this.roots.problem;
      return;
    }
    const s3 = this.stage3?.progress();
    if (!s3 || s3.phase !== 'done' || s3.error) {
      this.waiting4 = 'Waiting for stage 3 to finish (stage 4 looks up the recordings it found)';
      return;
    }
    if (this.held(4)) {
      this.waiting4 = HELD_TEXT;
      return;
    }
    let p = this.stage4.progress();
    // A new stage-3 analysis, or units built by older code (WP21c follow-up (2): titles and
    // folders), start over from the units; every answer comes from the cache.
    if (!p || stage4StartsOver(p, s3.analysisId, this.library)) {
      if (this.running4) return;
      if (p)
        this.log(
          `Audiobooks stage 4: starting over (units v${p.unitsVersion ?? 1}, now v${STAGE4_UNITS_VERSION}; stage 3 ${s3.analysisId})`,
        );
      p = this.stage4.restart();
    }
    if (p.phase === 'done') {
      // A settings change after the analysis finished: decide again from the stored answers.
      const key = stage4SettingsKey(getSettings(this.db).audiobooks, this.library);
      if (p.rulesKey && p.rulesKey !== key && !p.error && !this.running4) {
        this.stage4.redecide();
        p = this.stage4.progress()!;
      } else {
        // A corrected labels.json scores the gate again (nothing is looked up again).
        this.stage4.refreshGate();
        this.waiting4 = p.error ? `The analysis failed: ${p.error}` : 'Preview: nothing is changed';
        return;
      }
    }
    this.waiting4 = this.waiting4Text();
    if (!this.running4) this.run4();
  }

  /** What stage 4 is doing now, and what it waits for. */
  private waiting4Text(): string {
    const p = this.stage4?.progress();
    if ((p?.phase === 'lookups' || p?.phase === 'records') && this.stage4?.waitingForDisk()) {
      const other = this.otherLine();
      if (other) return other;
      const lock = this.lock.state();
      if (lock.calibreApplying) return `Waiting for the disk: ${lock.calibreApplying}`;
      if (this.lock.calibreBusy()) return 'Waiting while the Calibre cleanup uses the disk';
    }
    if (p?.phase === 'lookups') {
      const f = this.opts.fetcherStatus?.() as { online?: boolean } | undefined;
      if (f && f.online === false) return 'Waiting for the fetch container (it is offline)';
      return 'Looking up';
    }
    if (p?.phase === 'records') return 'Checking recordings that share a store record';
    return 'Analysing';
  }

  /** Stage 3 has finished the analysis stage 4 works on. */
  private stage3Done(): boolean {
    const s3 = this.stage3?.progress();
    const p = this.stage4?.progress();
    return (
      !!s3 && s3.phase === 'done' && !s3.error && (!p?.stage3Id || p.stage3Id === s3.analysisId)
    );
  }

  private run4(): void {
    const stage = this.stage4!;
    const stop = () =>
      this.stopped || getAudioStage(this.db, this.r(4)).mode === 'off' || !this.stage3Done();
    this.running4 = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          // Changed settings: every unit is decided again from the answers it has.
          const p = stage.progress();
          const key = stage4SettingsKey(getSettings(this.db).audiobooks, this.library);
          if (p && p.rulesKey && p.rulesKey !== key && p.phase === 'lookups') stage.redecide();
          const done = await stage.step(stop);
          this.waiting4 = this.waiting4Text();
          if (done) break;
          await new Promise((r) => setImmediate(r));
        }
      } catch (err) {
        this.logError('Audiobook cleanup: stage 4 failed:', err);
      } finally {
        this.lock.release(this.own(DISK_OWNERS.audio4));
        this.running4 = null;
        void this.tick();
      }
    })();
  }

  /**
   * Stage 5 (WP21d): decides the metadata of the recordings stage 4 looked up. It starts once
   * stage 4 has finished, starts over when stage 4 runs again, decides again (nobody asked again)
   * when its rules' settings change, and asks again (answers already given are kept) when the
   * models, the prompt or the labeled-only setting change. It reads nothing but cleanup.db.
   */
  private round5(): void {
    const st = getAudioStage(this.db, this.r(5));
    if (st.mode === 'off') {
      this.waiting5 = null;
      return;
    }
    const s4 = getAudioStage(this.db, this.r(4)).progress as {
      analysisId?: string;
      phase?: string;
      error?: string | null;
      rulesKey?: string | null;
    };
    if (!s4?.analysisId || s4.phase !== 'done' || s4.error) {
      this.waiting5 = 'Waiting for stage 4 to finish (stage 5 decides from the records it found)';
      return;
    }
    if (this.held(5)) {
      this.waiting5 = HELD_TEXT;
      return;
    }
    const s4Rules = s4.rulesKey ?? null;
    let p = this.stage5.progress();
    if (p && p.stage4Rules === undefined) {
      // An analysis made before stage 4's rules key was kept: recorded, not started over.
      this.stage5.noteStage4Rules(s4Rules);
      p = this.stage5.progress();
    }
    if (
      !p ||
      (p.stage4Id && p.stage4Id !== s4.analysisId) ||
      (p.stage4Rules !== undefined && p.stage4Rules !== s4Rules)
    ) {
      if (this.running5) return;
      if (p)
        this.log(
          p.stage4Id && p.stage4Id !== s4.analysisId
            ? `Audiobooks stage 5: starting over (stage 4 ${s4.analysisId})`
            : `Audiobooks stage 5: starting over (stage 4 decided again with changed rules)`,
        );
      p = this.stage5.restart(s4Rules);
    }
    if (p.phase === 'done') {
      if (!p.error && !this.running5) {
        if (p.askKey && p.askKey !== stage5AskKey(this.db, this.stage5.prof)) this.stage5.reask();
        else if (p.rulesKey && p.rulesKey !== stage5RulesKey(this.db, this.stage5.prof))
          this.stage5.redecide();
        else {
          this.stage5.refreshGate();
          this.waiting5 = p.error
            ? `The analysis failed: ${p.error}`
            : 'Preview: nothing is changed';
          return;
        }
        p = this.stage5.progress()!;
      } else {
        this.waiting5 = p.error ? `The analysis failed: ${p.error}` : 'Preview: nothing is changed';
        return;
      }
    }
    this.waiting5 = this.waiting5Text();
    if (!this.running5) this.run5(s4.analysisId, s4Rules);
  }

  private waiting5Text(): string {
    const p = this.stage5.progress();
    if (p?.phase === 'models') return p.wait ?? 'Asking the models';
    if (p?.phase === 'evidence') return 'Building the evidence records';
    if (p?.phase === 'decide') return 'Deciding';
    return 'Analysing';
  }

  private run5(stage4Id: string, stage4Rules: string | null): void {
    const stage = this.stage5;
    const stop = () => {
      if (this.stopped || getAudioStage(this.db, this.r(5)).mode === 'off') return true;
      const s4 = getAudioStage(this.db, this.r(4)).progress as {
        analysisId?: string;
        phase?: string;
        rulesKey?: string | null;
      };
      return (
        s4?.analysisId !== stage4Id || s4.phase !== 'done' || (s4.rulesKey ?? null) !== stage4Rules
      );
    };
    this.running5 = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          const p = stage.progress();
          if (
            p &&
            p.phase === 'decide' &&
            p.rulesKey &&
            p.rulesKey !== stage5RulesKey(this.db, this.stage5.prof)
          )
            stage.redecide();
          const r = await stage.step(stop, stage4Id);
          this.waiting5 = this.waiting5Text();
          if (r === 'done') break;
          if (r === 'wait') {
            // Waiting for the providers' batches, the limit or a key: check again in a moment.
            for (let i = 0; i < 10 && !stop(); i++)
              await new Promise((res) => setTimeout(res, 500));
          } else await new Promise((res) => setImmediate(res));
        }
      } catch (err) {
        this.logError('Audiobook cleanup: stage 5 failed:', err);
      } finally {
        this.running5 = null;
        void this.tick();
      }
    })();
  }

  /**
   * Stage 6 (WP21e-1): plans the new library from stages 1-5 (Preview), then, when switched On,
   * builds it through the linking sidecar and checks it. A new analysis of stages 1-5 plans
   * again; after the build has started it pauses the stage instead.
   */
  private round6(): void {
    let st = getAudioStage(this.db, this.r(6));
    if (st.pauseReason && this.stage6?.settleAfterSwitch()) st = getAudioStage(this.db, this.r(6));
    if (st.mode === 'off' || !this.stage6) {
      this.stage6?.giveBack();
      this.waiting6 = st.mode === 'off' ? null : this.roots.problem;
      return;
    }
    if (!this.roots.ok) {
      this.waiting6 = this.roots.problem;
      return;
    }
    this.waiting6 = this.waiting6Text();
    if (!this.running6 && !st.pauseReason) this.run6(st.mode === 'on' ? 'on' : 'analyse');
  }

  /** What stage 6 does now, and what it waits for. */
  private waiting6Text(): string {
    const s6 = this.stage6;
    if (!s6) return 'The audiobook folders are not set up';
    const st = getAudioStage(this.db, this.r(6));
    if (st.pauseReason) return `Paused: ${st.pauseDetail ?? st.pauseReason}`;
    if (librarySwitched(this.db, this.library))
      return 'Built, checked and switched: new books are added by stage 7';
    const { ids, problem } = stageIds(this.db, this.library);
    const p = s6.progress();
    if (!ids && !s6.buildStarted(p)) return problem ?? 'Waiting for stages 1-5';
    const lock = this.lock.state();
    const sidecar = s6.sidecar();
    switch (p?.phase) {
      case undefined:
      case 'plan':
        return 'Planning (reads only cleanup.db)';
      case 'preflight':
        if (!sidecar.online)
          return 'Planned. Waiting for the linking sidecar to check the planned torrent files (start ttsu-cleanup-link)';
        if (this.lock.calibreBusy()) return 'Waiting while the Calibre cleanup uses the disk';
        return 'The linking sidecar is checking the planned torrent files (read only)';
      case 'planned':
        return st.mode === 'on'
          ? 'Starting the build'
          : `Preview: planned, nothing written. Switch On to build ${this.library.buildFolders.main}`;
      case 'walk_before':
      case 'walk_after':
        if (st.mode !== 'on' && p.phase === 'walk_before')
          return 'Preview: the build waits (switch On to continue)';
        if (this.lock.calibreBusy()) return 'Waiting while the Calibre cleanup uses the disk';
        return p.phase === 'walk_before'
          ? 'Listing the torrents and the live library (before the build)'
          : 'Listing the torrents and the live library again (after the build)';
      case 'build':
        if (st.mode !== 'on') return 'Preview: the build waits (switch On to continue)';
        if (!sidecar.online) return 'Waiting for the linking sidecar (it is offline)';
        if (s6.isHanding())
          return 'Building: the linking sidecar makes the folders, links and metadata files';
        if (lock.calibreApplying) return `Waiting for the disk: ${lock.calibreApplying}`;
        if (lock.holder && lock.holder.owner !== this.own(DISK_OWNERS.audio6))
          return `Waiting for the disk: ${lock.holder.owner} is using it`;
        if (lock.waiting.some((w) => w.side === 'calibre'))
          return 'Giving the disk to the Calibre cleanup';
        return 'Building';
      case 'check':
        if (this.lock.calibreBusy()) return 'Waiting while the Calibre cleanup uses the disk';
        return 'Checking the new folders, the torrents, the library, Audiobookshelf and the reader';
      case 'done':
        return p.check?.passed
          ? 'Built and checked'
          : 'Built; the check found problems (see Details)';
    }
    return 'Working';
  }

  private run6(mode: 'analyse' | 'on'): void {
    const stage = this.stage6!;
    const stop = () => {
      if (this.stopped) return true;
      const st = getAudioStage(this.db, this.r(6));
      return st.mode !== mode || st.pauseReason !== null;
    };
    const hooks = {
      absSnapshot: async (): Promise<number | null> => {
        const s = getSettings(this.db).audiobooks;
        if (!s.absUrl || !this.opts.secrets.read('absApiKey')) return null;
        await this.takeSnapshot();
        const p0 = getAudioStage(this.db, this.r(0)).progress as {
          lastId?: number;
          error?: string | null;
        };
        return p0.error ? null : (p0.lastId ?? null);
      },
      readerState: () => this.opts.readerState?.() ?? null,
      absCompare: (a: number, b: number) =>
        compareAbsSnapshots(getSnapshot(this.db, a), getSnapshot(this.db, b)),
    };
    this.running6 = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          const done = await stage.step(stop, mode, hooks);
          this.waiting6 = this.waiting6Text();
          if (done) break;
          await new Promise((r) => setImmediate(r));
        }
      } catch (err) {
        this.logError('Audiobook cleanup: stage 6 failed:', err);
        const p = stage.progress();
        if (p) {
          p.error = (err as Error).message.slice(0, 500);
          updateAudioStage(this.db, this.r(6), {
            progress: p as unknown as Record<string, unknown>,
          });
        }
      } finally {
        stage.giveBack();
        this.running6 = null;
        void this.tick();
      }
    })();
  }

  /**
   * Stage 7 (WP21f-1): starts the daily run when it is due (or Run now) and runs its phases while
   * it isn't paused. A run asked to stop goes on to its next safe point, also when the stage was
   * switched Off (setMode asks it to stop).
   */
  private round7(): void {
    const s7 = this.stage7;
    if (!s7 || this.running7) return;
    const st = getAudioStage(this.db, this.r(7));
    if ((st.mode === 'off' && !s7.stopping()) || st.pauseReason) {
      s7.giveBack();
      return;
    }
    if (!this.roots.ok) return;
    if (!s7.maybeStart()) return;
    const stop = () => {
      if (this.stopped) return true;
      const x = getAudioStage(this.db, this.r(7));
      return (x.mode === 'off' && !s7.stopping()) || x.pauseReason !== null;
    };
    this.running7 = (async () => {
      // Set before the first step (it calls tick() through reanalyse()).
      await Promise.resolve();
      try {
        for (;;) {
          if (stop()) break;
          const r = await s7.step(stop);
          if (r === 'done') break;
          if (r === 'wait') {
            for (let i = 0; i < 4 && !stop(); i++) await new Promise((res) => setTimeout(res, 500));
          } else await new Promise((res) => setImmediate(res));
        }
      } catch (err) {
        this.logError('Audiobook cleanup: stage 7 failed:', err);
      } finally {
        s7.giveBack();
        this.running7 = null;
        void this.tick();
      }
    })();
  }

  /** WP21e-2: runs the switch's phases while it is running and not paused. */
  private roundSwitch(): void {
    this.roundCovers();
    const sw = this.switcher;
    if (!sw || this.runningSwitch || !sw.isRunning() || sw.pause()) return;
    if (!this.roots.ok) return;
    const stop = () => this.stopped || !sw.isRunning() || sw.pause() !== null;
    this.runningSwitch = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          const done = await sw.step(stop);
          if (done) break;
          await new Promise((r) => setImmediate(r));
        }
      } catch (err) {
        this.logError('Audiobook cleanup: the switch failed:', err);
      } finally {
        sw.giveBack();
        this.runningSwitch = null;
        void this.tick();
      }
    })();
  }

  /** WP21e-2 stop 3: sets the covers while that run is on and not paused. */
  private roundCovers(): void {
    const c = this.covers;
    if (!c || this.runningCovers || !c.isRunning() || c.pause()) return;
    const stop = () => this.stopped || !c.isRunning() || c.pause() !== null;
    this.runningCovers = (async () => {
      try {
        for (;;) {
          if (stop()) break;
          if (await c.step(stop)) break;
          await new Promise((r) => setImmediate(r));
        }
      } catch (err) {
        this.logError('Audiobook cleanup: covers failed:', err);
      } finally {
        this.runningCovers = null;
      }
    })();
  }

  coversStart(): void {
    if (!this.covers) throw new Error('The audiobook folders are not set up');
    this.covers.start();
    void this.tick();
  }

  coversResume(): void {
    if (!this.covers) throw new Error('The audiobook folders are not set up');
    this.covers.resume();
    void this.tick();
  }

  /** The page's switch actions (each asked first on the page). */
  async switchStart(action: SwitchAction): Promise<void> {
    if (!this.switcher) throw new Error('The audiobook folders are not set up');
    if (this.running6) throw new Error('Stage 6 is working; wait for it or switch it to Preview');
    await this.switcher.start(action);
    this.log(`Audiobooks: ${action} started from the page`);
    void this.tick();
  }

  switchResume(): void {
    if (!this.switcher) throw new Error('The audiobook folders are not set up');
    this.switcher.resume();
    void this.tick();
  }

  async switchCancel(): Promise<void> {
    if (!this.switcher) throw new Error('The audiobook folders are not set up');
    await this.runningSwitch;
    this.switcher.cancel();
    void this.tick();
  }

  /** The linking sidecar's routes (/api/v1/cleanup-link/*). */
  /** WP22b: whether the switch or the daily run wants the sidecar to poll quickly. */
  linkActive(): boolean {
    return !!(this.switcher?.active() || this.stage7?.active() || this.stage6?.active());
  }

  linkHeartbeat(body: Parameters<AudioStage6['heartbeat']>[0]) {
    if (!this.stage6) throw new Error('The audiobook folders are not set up');
    const r = this.stage6.heartbeat(body);
    if (this.switcher?.active() || this.stage7?.active()) return { active: true, pollSeconds: 1 };
    return r;
  }

  linkClaim(): LinkBatch | SwitchBatch | ArrivalBatch | LibraryBatch | null {
    // WP22b: another library's batches go only to a sidecar that knows its folders (1.5.0).
    if (!this.library.primary) {
      const v = this.db.prepare('SELECT version FROM link_sidecar_status WHERE id = 1').get() as
        | { version: string | null }
        | undefined;
      if (!versionAtLeast(v?.version ?? null, ENGLISH_SIDECAR_VERSION)) return null;
    }
    // WP22b: each component's batch names its library (the sidecar's roots).
    return this.switcher?.claim() ?? this.stage7?.claim() ?? this.stage6?.claim() ?? null;
  }

  /**
   * WP22b: whether a sidecar batch is this library's (its run or analysis): one sidecar works for
   * both libraries, so its report goes to the service that handed the batch out.
   */
  ownsLinkBatch(batchId: number): boolean {
    const db = this.db;
    if (batchId >= ARRIVAL_BATCH_BASE) {
      const t = batchId >= LIBRARY_BATCH_BASE ? 'audio_library_batches' : 'audio_arrival_batches';
      const r = db
        .prepare(
          `SELECT r.library FROM ${t} b JOIN audio_arrival_runs r ON r.id = b.run_id WHERE b.id = ?`,
        )
        .get(batchId) as { library: string } | undefined;
      return r?.library === this.library.key;
    }
    if (batchId >= SWITCH_BATCH_BASE) {
      const r = db
        .prepare('SELECT run_id FROM audio_switch_batches WHERE id = ?')
        .get(batchId - SWITCH_BATCH_BASE) as { run_id: string } | undefined;
      return !!r && !!this.switcher && r.run_id === this.switcher.progress()?.runId;
    }
    const r = db
      .prepare('SELECT analysis_id FROM audio_build_batches WHERE id = ?')
      .get(batchId) as { analysis_id: string } | undefined;
    return !!r && !!this.stage6 && r.analysis_id === this.stage6.progress()?.analysisId;
  }

  /** WP22b: whether this library's switch runs (the other library's waits). */
  switchRunning(): boolean {
    return this.switcher?.isRunning() ?? false;
  }

  /** WP22b: this library's daily run, for the other library's schedule. */
  stage7Brief(): OtherRun | null {
    return this.stage7?.brief() ?? null;
  }

  linkReport(batchId: number, results: LinkOpResult[]) {
    if (!this.stage6) throw new Error('The audiobook folders are not set up');
    const r =
      batchId >= ARRIVAL_BATCH_BASE && this.stage7
        ? this.stage7.report(batchId, results as unknown as ArrivalOpResult[])
        : batchId >= SWITCH_BATCH_BASE && this.switcher
          ? this.switcher.report(batchId, results)
          : this.stage6.report(batchId, results);
    void this.tick();
    return r;
  }

  /**
   * A list row's cover from Audiobookshelf (abs-covers.ts; GET only, nothing written). Null: the
   * book has none, or the recording is no library book. Throws AbsError when ABS can't be asked.
   */
  cover(ref: AudioCoverRef): Promise<AudioCover | null> {
    return this.absItems().cover(ref);
  }

  private absItems(): AbsCovers {
    return (this.absCovers ??= new AbsCovers({
      db: this.db,
      lib: this.library,
      abs: () => {
        const s = getSettings(this.db).audiobooks;
        const key = this.opts.secrets.read('absApiKey');
        return s.absUrl && key
          ? { baseUrl: s.absUrl, apiKey: key, timeoutMs: s.absTimeoutSeconds * 1000 }
          : null;
      },
      mediaFolder: () => getSettings(this.db).audiobooks.absMediaFolder,
      unitFolder: (unitKey) => this.unitFolder(unitKey),
      fetchImpl: this.opts.fetchImpl,
    }));
  }

  /** The library book made of a recording's files (stage 4's unit → stage 3's copies → files). */
  private unitFolder(unitKey: string): string | null {
    const analysis = (n: number) =>
      (getAudioStage(this.db, this.r(n)).progress as { analysisId?: string }).analysisId;
    const [copies, units] = [analysis(3), analysis(4)];
    if (!copies || !units) return null;
    const files = this.db.prepare(UNIT_FILES_SQL).all(copies, units, unitKey) as {
      file_ids: string;
    }[];
    return new LibraryFolders(this.db, this.library).ofAny(
      files.map((c) => JSON.parse(c.file_ids) as number[]),
    );
  }

  /** The Audiobooks page was opened: Audiobookshelf's item list is read ahead of its lists. */
  warmLinks(): void {
    this.absItems().warm();
  }

  /**
   * A list's rows with `absItemUrl`: the page in Audiobookshelf of the row's library book
   * ("Open in Audiobookshelf"), null for a row that is no library book. Reading only.
   */
  async withLinks<T extends { items: unknown[] }>(
    page: T,
    refOf: (row: Record<string, unknown>) => AudioCoverRef | null,
  ): Promise<T> {
    const rows = page.items as Record<string, unknown>[];
    const urls = await this.absItems().itemUrls(rows.map(refOf));
    return { ...page, items: rows.map((r, i) => ({ ...r, absItemUrl: urls[i] })) };
  }

  /**
   * Stage 7's lists, with what their rows show of the library: a proven copy's row names the
   * library's book (`absFolder`), a better copy both recordings (`recordings`).
   */
  arrivals(
    list: string,
    opts: { offset?: number; limit?: number; run?: number | null; reason?: string | null } = {},
  ) {
    const page: { total: number; items: unknown[] } = this.stage7?.list(list, opts) ?? {
      total: 0,
      items: [],
    };
    const rows = page.items as Record<string, unknown>[];
    if (!rows.length) return page;
    if (['identical', 'duplicate', 'better', 'copies'].includes(list)) {
      const at = this.copiesByKey();
      return {
        ...page,
        items: rows.map((r) => {
          const d = JSON.parse(String(r.detail_json ?? '{}')) as { linked?: string[] };
          return { ...r, absFolder: at(d.linked).find((c) => c.absFolder)?.absFolder ?? null };
        }),
      };
    }
    if (list.startsWith('review') && rows.some((r) => r.kind === 'better_copy')) {
      const at = this.copiesByKey();
      return {
        ...page,
        items: rows.map((r) => {
          if (r.kind !== 'better_copy') return r;
          const d = r.detail as { arrivals?: string[]; linked?: string[] };
          return {
            ...r,
            recordings: { new: at(d.arrivals), have: at(d.linked).filter((c) => c.absFolder) },
          };
        }),
      };
    }
    return page;
  }

  /** Stage 3's copies by their keys, as its lists show them (a key it no longer has is left out). */
  private copiesByKey() {
    const p = this.stage3?.progress();
    const copies = this.stage3 && p ? this.stage3.loadCopies(p.analysisId) : null;
    const idOf = this.db.prepare(
      'SELECT id FROM audio_dup_copies WHERE analysis_id = ? AND copy_key = ?',
    );
    const folders = new LibraryFolders(this.db, this.library);
    return (keys: string[] | undefined) =>
      (keys ?? []).flatMap((k) => {
        const r = p ? (idOf.get(p.analysisId, k) as { id: number } | undefined) : undefined;
        const c = r && copies?.get(r.id);
        return c ? [this.copyView(c, folders)] : [];
      });
  }

  /** A page of `arrivals` with the rows' links; a better copy's are on the library's recording. */
  async linkArrivals(list: string, page: { total: number; items: unknown[] }) {
    const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
    if (list.startsWith('review')) {
      type Have = { absFolder: string | null; absItemUrl?: string | null };
      const have = (page.items as { recordings?: { have: Have[] } }[]).flatMap(
        (r) => r.recordings?.have ?? [],
      );
      const urls = await this.absItems().itemUrls(have.map((c) => ({ folder: c.absFolder })));
      have.forEach((c, i) => (c.absItemUrl = urls[i]));
      return page;
    }
    if (list.startsWith('library_') && list !== 'library_reader' && list !== 'library_links')
      return this.withLinks(page, (r) => ({
        itemId: text(r.absItemId),
        // The folder the book is in now: where it went once the change is made.
        folder: (r.state === 'applied' ? text(r.folderTo) : null) ?? text(r.folderFrom),
      }));
    if (list === 'plan')
      return this.withLinks(page, (r) => ({
        itemId: text(r.abs_item_id),
        folder: r.state === 'built' ? text(r.folder) : null,
      }));
    if (list === 'new') return this.withLinks(page, (r) => ({ unitKey: text(r.unit_key) }));
    if (list === 'identical' || list === 'duplicate' || list === 'better')
      return this.withLinks(page, (r) => ({ folder: text(r.absFolder) }));
    return page;
  }

  /** WP21f-2: a review choice of the library changes (applied at the next run). */
  libraryChoice(bookId: number, field: string, choice: string): void {
    if (!this.stage7) throw new Error('The audiobook folders are not set up');
    if (!Number.isSafeInteger(bookId) || bookId <= 0) throw new Error('Not a book');
    this.stage7.changes.choose(bookId, field, choice);
  }

  /** Stage 8's lists, review choices and CSV. */
  ebooks(list: string, opts: { offset?: number; limit?: number } = {}) {
    if (!this.stage8) return { total: 0, items: [] };
    return this.stage8.list(list, opts);
  }

  ebookChoice(unitKey: string, field: string, value: unknown): void {
    if (!this.stage8) throw new Error('Stage 8 is not set up');
    this.stage8.choose(unitKey, field, value);
  }

  ebooksCsv(): string {
    return this.stage8?.csv() ?? '';
  }

  arrivalsDecide(reviewId: number, decision: string): void {
    if (!this.stage7) throw new Error('The audiobook folders are not set up');
    this.stage7.decide(reviewId, decision);
  }

  /** The page's "Stop the run": the run ends at its next safe point. */
  arrivalsStop(): void {
    if (!this.stage7) throw new Error('The audiobook folders are not set up');
    this.stage7.requestStop('page');
    void this.tick();
  }

  arrivalsResume(): void {
    if (!this.stage7) throw new Error('The audiobook folders are not set up');
    this.stage7.resume();
    void this.tick();
  }

  /** Puts back the library changes of a daily run that stopped half-way, then finishes the run. */
  arrivalsUndoChanges() {
    if (!this.stage7) throw new Error('The audiobook folders are not set up');
    const out = this.stage7.undoChanges();
    void this.tick();
    return out;
  }

  arrivalsCsv(): string {
    return this.stage7?.planCsv() ?? '';
  }

  /** Stage 6's lists and downloads. */
  build(list: string, opts: { offset?: number; limit?: number } = {}) {
    return this.stage6?.list(list, opts) ?? { total: 0, items: [] };
  }

  buildCsv(which: 'moves' | 'plan'): string {
    if (!this.stage6) return '';
    return which === 'moves' ? this.stage6.movesCsv() : this.stage6.planCsv();
  }

  /** "Check again": the after-walk and the check, once more (nothing is written). */
  buildCheckAgain(): void {
    if (!this.stage6) throw new Error('The audiobook folders are not set up');
    if (this.running6) throw new Error('Stage 6 is working; switch it to Preview first');
    this.stage6.checkAgain();
    void this.tick();
  }

  /** An answer reached the shared queue: stage 4's loop takes it on its next step. */
  answerArrived(): void {
    if (!this.stopped && !this.running4 && getAudioStage(this.db, this.r(4)).mode !== 'off') {
      void this.tick();
    }
  }

  async setMode(stage: number, mode: AudioStageMode): Promise<void> {
    if (!AUDIO_ANALYSIS_STAGES.includes(stage)) throw new Error('No such stage');
    if (!this.library.stages.includes(stage))
      throw new Error(`The ${this.library.label} library has no stage ${stage} yet`);
    if (stage === 8) {
      // Stage 8 (WP21g) runs inside stage 7's daily run; On only once its gate passed.
      if (!this.stage8) throw new Error('The Calibre library is not set up for stage 8');
      if (mode === 'on') {
        const g = this.stage8.progress()?.gate;
        if (!g?.passed)
          throw new Error(
            "Stage 8's gate on the labeled recordings has not passed yet: run it in Preview first",
          );
        this.log(
          'Audiobooks stage 8: switched On (paired books get their genres, tags and series)',
        );
      }
      setAudioStageMode(this.db, this.r(stage), mode);
      void this.tick();
      return;
    }
    if (stage === 7) {
      if (!this.stage7) throw new Error('The audiobook folders are not set up');
      if (mode === 'on') {
        const refusals = await this.stage7.onRefusals();
        if (refusals.length) throw new Error(refusals.join('; '));
        this.log('Audiobooks stage 7: switched On (new books are added to the library)');
      }
      // A run going on keeps its mode; Off stops it at its next safe point (the user, 2026-12-27).
      if (mode === 'off') this.stage7.requestStop('off');
      setAudioStageMode(this.db, this.r(stage), mode);
      void this.tick();
      return;
    }
    if (mode === 'on') {
      if (!AUDIO_ON_STAGES.includes(stage))
        throw new Error('Only stage 6 (the build) can be switched on');
      if (!this.stage6) throw new Error('The audiobook folders are not set up');
      const refusals = this.stage6.onRefusals();
      const foreign = await this.stage6.foreignFolders();
      if (foreign.length)
        refusals.push(
          `${foreign.join(' and ')} already exist (not made by this build): remove them first`,
        );
      if (refusals.length) throw new Error(refusals.join('; '));
      this.log('Audiobooks stage 6: switched On (the build starts)');
    }
    if (stage <= 5 && mode !== 'off' && getAudioStage(this.db, this.r(stage)).mode === 'off')
      this.stage7?.liftHold();
    setAudioStageMode(this.db, this.r(stage), mode);
    void this.tick();
  }

  /**
   * "Run the analysis again" (keeps the hashes and health of unchanged files). `listing`: the
   * daily run's stage 2 takes stage 1's listing of the same run.
   */
  reanalyse(stage: number, listing: WalkResult | null = null): void {
    if (!this.library.stages.includes(stage))
      throw new Error(`The ${this.library.label} library has no stage ${stage} yet`);
    this.log(
      `Audiobooks${this.library.primary ? '' : ` (${this.library.label} library)`} stage ${stage}: run the analysis again (asked from the page)`,
    );
    if (stage === 8) {
      // Stage 8 runs inside stage 7's run: its "Run now" is stage 7's.
      if (!this.stage7 || !this.stage8) throw new Error('Stage 8 is not set up');
      // The run first: a refused "Run now" (a run is going, stage 7 is Off) changes nothing.
      this.stage7.requestRun();
      this.stage8.begin(null);
      // A Preview pass whose check failed paused stage 8, and every later run passed it by:
      // asking for a run is asking for the pass again.
      if (getAudioStage(this.db, this.r(8)).pauseReason === 'failed')
        resumeAudioStage(this.db, this.r(8));
      void this.tick();
      return;
    }
    if (stage === 7) {
      // Stage 7's "Run now".
      if (!this.stage7) throw new Error('The audiobook folders are not set up');
      this.stage7.requestRun();
      void this.tick();
      return;
    }
    if (stage === 6) {
      if (!this.stage6) throw new Error('The audiobook folders are not set up');
      if (this.running6) throw new Error('Stage 6 is working; switch it Off first');
      this.stage6.restart();
      void this.tick();
      return;
    }
    // A stage run again (the next daily run's first step, or "Run again" on the page) lifts what a
    // stopped run held back.
    this.stage7?.liftHold();
    if (stage === 5) {
      if (this.running5) throw new Error('Stage 5 is analysing; switch it Off first');
      const s4 = getAudioStage(this.db, this.r(4)).progress as { rulesKey?: string | null };
      this.stage5.restart(s4?.rulesKey ?? null);
      void this.tick();
      return;
    }
    if (stage === 1 && this.stage1) this.stage1.restart();
    else if (stage === 2 && this.stage2) this.stage2.restart(listing);
    else if (stage === 3 && this.stage3) {
      if (this.running3) throw new Error('Stage 3 is analysing; switch it Off first');
      this.stage3.restart();
    } else if (stage === 4 && this.stage4) {
      if (this.running4) throw new Error('Stage 4 is looking up; switch it Off first');
      this.stage4.restart();
    } else throw new Error('The audiobook folders are not set up');
    void this.tick();
  }

  /**
   * Whether Audiobookshelf takes a key before it is saved: the reason to refuse, or null. Without
   * an address there is nothing to ask (the key is checked when it is first used).
   */
  async absKeyRefusal(key: string): Promise<string | null> {
    const s = getSettings(this.db).audiobooks;
    if (!s.absUrl) return null;
    return absKeyRefusal({
      baseUrl: s.absUrl,
      apiKey: key,
      timeoutMs: s.absTimeoutSeconds * 1000,
      fetchImpl: this.opts.fetchImpl,
    });
  }

  /** Stage 0: takes a read-only snapshot of Audiobookshelf now. */
  takeSnapshot(): Promise<void> {
    if (this.snapshotting) return this.snapshotting;
    const s = getSettings(this.db).audiobooks;
    const key = this.opts.secrets.read('absApiKey');
    if (!s.absUrl || !key) {
      throw new Error('Fill in the Audiobookshelf address and API key (Settings tab)');
    }
    updateAudioStage(this.db, this.r(0), {
      state: 'taking',
      progress: {
        ...getAudioStage(this.db, this.r(0)).progress,
        startedAt: Date.now(),
        error: null,
      },
    });
    const client = new AbsClient({
      baseUrl: s.absUrl,
      apiKey: key,
      timeoutMs: s.absTimeoutSeconds * 1000,
      fetchImpl: this.opts.fetchImpl,
    });
    this.snapshotting = (async () => {
      try {
        const data = await takeAbsSnapshot(client, s.absUrl);
        const id = saveSnapshot(this.db, data);
        updateAudioStage(this.db, this.r(0), {
          state: 'ready',
          progress: { lastId: id, takenAt: data.takenAt, error: null },
        });
        this.log(
          `Audiobook cleanup: Audiobookshelf snapshot ${id} (${data.progress.length} progress entries)`,
        );
      } catch (err) {
        updateAudioStage(this.db, this.r(0), {
          state: 'failed',
          progress: {
            ...getAudioStage(this.db, this.r(0)).progress,
            error: (err as Error).message.slice(0, 500),
          },
        });
      } finally {
        this.snapshotting = null;
      }
    })();
    return this.snapshotting;
  }

  snapshot(id: number): AbsSnapshotData | null {
    return getSnapshot(this.db, id);
  }

  snapshotCsv(id: number): string | null {
    const d = getSnapshot(this.db, id);
    return d ? progressCsv(d) : null;
  }

  status() {
    return runSteps(this.statusSteps());
  }

  /** The status for the page's request: each stage's counts in a turn of their own. */
  statusSliced() {
    return runStepsSliced(this.statusSteps());
  }

  private *statusSteps() {
    const p1 = this.stage1?.progress() ?? null;
    const p2 = this.stage2?.progress() ?? null;
    const p3 = this.stage3?.progress() ?? null;
    const snapshots = listSnapshots(this.db);
    const stage1 = {
      waiting: this.waiting1,
      progress: p1
        ? { ...p1, walk: p1.walk ? { ...p1.walk, errors: p1.walk.errors.slice(0, 20) } : null }
        : null,
      counts:
        p1?.phase === 'done' && !p1.error
          ? identityCounts(this.db, p1.analysisId, this.library.key)
          : (p1?.counts ?? null),
    };
    yield;
    const stage2 = {
      waiting: this.waiting2,
      progress: p2
        ? { ...p2, walk: p2.walk ? { ...p2.walk, errors: p2.walk.errors.slice(0, 20) } : null }
        : null,
      counts:
        p2?.phase === 'done' && !p2.error
          ? booksCounts(this.db, p2.analysisId, this.library.key)
          : (p2?.counts ?? null),
    };
    yield;
    const stage3 = {
      waiting: this.waiting3,
      progress: p3
        ? {
            ...p3,
            gateCopyIds: undefined,
            gate: p3.gate ? { ...p3.gate, results: undefined } : null,
          }
        : null,
      // review_open: counted on every read (the user's choices change it), never stored.
      counts: p3?.counts
        ? {
            ...p3.counts,
            review_open: p3.counts.review ? openReviewGroups(this.db, p3.analysisId) : 0,
          }
        : null,
    };
    yield;
    const stage4 = this.stage4Status();
    yield;
    const stage5 = { available: true, waiting: this.waiting5, ...this.stage5.status() };
    yield;
    const stage6 = this.stage6
      ? { available: true, waiting: this.waiting6, ...this.stage6.status() }
      : { available: false, waiting: this.waiting6 };
    yield;
    const stage7 = this.stage7
      ? { available: true, ...this.stage7.status() }
      : { available: false };
    yield;
    const stage8 = this.stage8
      ? { available: true, ...this.stage8.status() }
      : { available: false };
    yield;
    return {
      library: this.library.key,
      roots: this.roots,
      // WP22a: each library's stages under their own numbers (the English rows 11-15 as 1-5).
      stages: listAudioStages(this.db, this.library).map((r) => ({
        ...r,
        stage: stageOfRow(r.stage).stage,
      })),
      lock: this.lock.state(),
      stage0: {
        snapshotting: this.snapshotting !== null,
        // The one snapshot serves every library; its failure is said on each one's view.
        error:
          (getAudioStage(this.db, 0).progress as { error?: string | null } | null)?.error ?? null,
        latest: snapshots[0] ?? null,
        snapshots: snapshots.slice(0, 10),
        absUrlSet: getSettings(this.db).audiobooks.absUrl !== '',
        keySet: this.opts.secrets.read('absApiKey') !== null,
      },
      stage1,
      stage2,
      stage3,
      stage4,
      stage5,
      stage6,
      stage7,
      stage8,
      switch: this.switcher
        ? { available: true, ...this.switcher.status(), covers: this.covers?.status() ?? null }
        : { available: false },
    };
  }

  /** Stage 4's card: progress, the sites' queues and time left, the gate. */
  private stage4Status() {
    const p4 = this.stage4?.progress() ?? null;
    const lines = audioSiteLines(this.db, p4, Date.now(), this.stage4?.sites());
    return {
      available: this.stage4 !== null,
      waiting: this.waiting4,
      fetcher: this.opts.fetcherStatus?.() ?? null,
      progress: p4 ? { ...p4, gate: p4.gate ? { ...p4.gate, results: undefined } : null } : null,
      units: p4 ? unitStates(this.db, p4.analysisId) : {},
      sites: lines.sites,
      secondsLeft: lines.secondsLeft,
      ratios: lines.ratios,
      counts: p4?.counts ?? null,
    };
  }

  /** Stage 5's lists (paged). */
  meta(
    list: string,
    opts: { offset?: number; limit?: number } = {},
  ): { total: number; items: Record<string, unknown>[] } {
    const p = this.stage5.progress();
    if (!p) return { total: 0, items: [] };
    return metaList(this.db, p, list, opts, this.stage5);
  }

  /**
   * The cleanup's AI choices for /cleanup: the model per task with its price, mode and whether
   * its provider offers it, the steps that ask models, and this month's spending. The keys, the
   * provider settings and the limit are Settings > AI (the shared layer, /ai/status).
   */
  aiStatus() {
    const s = getSettings(this.db);
    const core = this.ai.core;
    const ps = core.settings();
    const checks = core.modelChecks();
    const room = core.room();
    const tasks = Object.entries(s.models).map(([task, model]) => {
      const provider = providerOf(model);
      const c = checks[provider];
      return {
        task,
        model,
        provider,
        price: priceOf(ps, model),
        checked: c ? (c.models ? c.models.includes(model) : null) : null,
        mode: modeOf(ps, model),
      };
    });
    return {
      settings: s.ai,
      // The models of Settings > AI's list (the ones a task can choose), with their prices.
      prices: Object.fromEntries(
        ps.models.flatMap((m) => {
          const price = priceOf(ps, m);
          return price ? [[m, price]] : [];
        }),
      ),
      spend: {
        spentUsd: room.spentUsd,
        reservedUsd: room.reservedUsd,
        limitUsd: room.limitUsd,
        resumesOn: room.resumesOn,
      },
      keys: {
        anthropic: core.key('anthropic') !== null,
        openai: core.key('openai') !== null,
      },
      checks: Object.fromEntries(
        Object.entries(checks).map(([p, c]) => [
          p,
          { checkedAt: c.checkedAt, error: c.error, models: c.models?.length ?? null },
        ]),
      ),
      tasks,
      // The steps that ask models today, each with the model tasks it uses now (Settings > AI
      // shows only these; other tasks stay saved until their step is built: WP20e, WP20f, the
      // upgrade pass).
      steps: [
        {
          id: META_SPEC.stage,
          name: 'Audiobook metadata (stage 5)',
          about:
            "Both models read every recording. A value is confirmed when the rules are sure or both models agree; otherwise the second model's answer is kept as the best guess, marked unconfirmed.",
          models: [
            { task: META_SPEC.tasks.primary, role: 'First model' },
            { task: META_SPEC.tasks.secondary, role: 'Second model' },
          ],
        },
        {
          // WP21f-1: the new arrivals' setup J (default): E, then the stronger pair.
          id: `${META_SPEC.stage}.upgrade`,
          name: 'New audiobooks: the second look (setup J)',
          about:
            'After both models above, two stronger models look again at what they decided or guessed, for the new audiobooks of the daily run only. A value both stronger models agree on is confirmed.',
          models: [
            { task: META_SPEC.tasks.upgradePrimary, role: 'First stronger model' },
            { task: META_SPEC.tasks.upgradeSecondary, role: 'Second stronger model' },
          ],
        },
        {
          id: STAGE4_SPEC.stage,
          name: 'Calibre online sources (stage 4)',
          about:
            "Both models read every book. A value is confirmed when the rules are sure or both models agree; otherwise the second model's answer is kept as the best guess, marked unconfirmed.",
          models: [
            { task: STAGE4_SPEC.tasks.primary, role: 'First model' },
            { task: STAGE4_SPEC.tasks.secondary, role: 'Second model' },
          ],
        },
        {
          id: STAGE5_SPEC.stage,
          name: 'Calibre genres and tags (stage 5)',
          about:
            'Both models read every book. A genre or tag is applied only when both models give it; RanobeDB and the store categories add theirs. Each book gets its own.',
          models: [
            { task: STAGE5_SPEC.tasks.primary, role: 'First model' },
            { task: STAGE5_SPEC.tasks.secondary, role: 'Second model' },
          ],
        },
        {
          // WP20g: the new books' setup J (default): E, then the stronger pair.
          id: `${STAGE4_SPEC.stage}.upgrade`,
          name: 'New Calibre books: the second look (setup J)',
          about:
            'After both online-sources models above, two stronger models look again where a value was left open or only guessed, for the books the daily new arrivals add only. A value both stronger models agree on is confirmed.',
          models: [
            { task: STAGE4_SPEC.tasks.upgradePrimary, role: 'First stronger model' },
            { task: STAGE4_SPEC.tasks.upgradeSecondary, role: 'Second stronger model' },
          ],
        },
        {
          // WP20g: new books' genres and tags (Sonnet AND Sol, chosen after stop 1).
          id: `${STAGE5_SPEC.stage}.arrivals`,
          name: 'New Calibre books: genres and tags',
          about:
            'For the books the daily new arrivals add, these two models read each book instead of the two above. A genre or tag is applied only when both give it; RanobeDB and the store categories add theirs.',
          models: [
            { task: STAGE5_SPEC.tasks.upgradePrimary, role: 'First model' },
            { task: STAGE5_SPEC.tasks.upgradeSecondary, role: 'Second model' },
          ],
        },
        {
          id: AUDIENCE_SPEC.stage,
          name: 'New light novels: whom they are for',
          about:
            'Asked only about a new light novel the Audience rules have no clue for and BookLive has an answer for. It is filled only when BookLive and both models agree.',
          models: [
            { task: AUDIENCE_SPEC.tasks.primary, role: 'First model' },
            { task: AUDIENCE_SPEC.tasks.secondary, role: 'Second model' },
          ],
        },
      ],
    };
  }

  /** Stage 4's lists (paged). */
  online(
    list: string,
    opts: { offset?: number; limit?: number } = {},
  ): { total: number; items: Record<string, unknown>[] } {
    const p = this.stage4?.progress();
    if (!this.stage4 || !p) return { total: 0, items: [] };
    return onlineList(this.db, p, list, opts);
  }

  /**
   * "Ask again" for an audio site: its given-up requests go back to the queue, and every unit
   * not matched automatically is looked up again (its answered steps come from the cache).
   */
  retryOnlineSite(site: string): { requests: number; units: number } {
    if (!(AUDIO_FETCH_SITES as readonly string[]).includes(site)) throw new Error('No such site');
    if (!this.opts.fetchQueue) throw new Error('The fetch container is not set up');
    const requests = this.opts.fetchQueue.retryFailed(site);
    const p = this.stage4?.progress();
    let units = 0;
    if (p && this.stage4 && requests > 0) {
      if (p.phase === 'done') this.stage4.redecide();
      else {
        units = this.db
          .prepare(
            `UPDATE audio_online_units SET state = 'ready', updated_at = ?
             WHERE analysis_id = ? AND kind = 'lookup' AND (state = 'error' OR (state = 'decided' AND class <> 'auto'))`,
          )
          .run(Date.now(), p.analysisId).changes;
      }
    }
    void this.tick();
    return { requests, units };
  }

  // -------------------------------------------------------------------------------------------
  // Stage 3's lists, decisions and clips

  private copyView(c: LoadedCopy, folders: LibraryFolders) {
    const f = this.stage3!.factsOf(c);
    return {
      id: c.id,
      key: c.key,
      kind: c.kind,
      name: c.name,
      paths: c.files
        .slice(0, 20)
        .map((x) => `${x.root === 'library' ? 'library' : 'torrents'}/${x.rel}`),
      fileIds: c.files.map((x) => x.id),
      // The library book made of this copy (its cover is asked for with it), or null.
      absFolder: folders.of(c.files.map((x) => x.id)),
      files: c.files.length,
      seconds: c.seconds,
      codec: f.codec,
      bitrate: f.bitrate === null ? null : Math.round(f.bitrate),
      sampleRate: f.sampleRate,
      chapters: f.chapters.length,
      cover: f.hasCover,
      asins: c.asins,
      absAsins: c.absAsins,
      ai: c.ai,
      damage: f.damage,
      damageDetail: f.damageDetail ?? null,
      excluded: c.excluded,
    };
  }

  /** Stage 3's lists (paged): groups and review items with their copies side by side. */
  dups(
    list: string,
    { offset = 0, limit = 50 }: { offset?: number; limit?: number } = {},
  ): { total: number; items: Record<string, unknown>[] } {
    const p = this.stage3?.progress();
    if (!this.stage3 || !p) return { total: 0, items: [] };
    const copies = this.stage3.loadCopies(p.analysisId);
    const folders = new LibraryFolders(this.db, this.library);
    if (list === 'gate') {
      const results = p.gate?.results ?? [];
      return {
        total: results.length,
        items: results.slice(offset, offset + limit) as unknown as Record<string, unknown>[],
      };
    }
    if (list === 'excluded' || list === 'different') {
      if (list === 'excluded') {
        const all = [...copies.values()].filter((c) => c.excluded && matchesSearch(c.name, c.key));
        return {
          total: all.length,
          items: all.slice(offset, offset + limit).map((c) => this.copyView(c, folders)),
        };
      }
      const where = `analysis_id = ? AND verdict = 'different'${whenSearching(
        ` AND EXISTS (SELECT 1 FROM audio_dup_copies c WHERE c.id IN (a_id, b_id) AND ${hasWords(['c.name', 'c.copy_key'])})`,
      )}`;
      const total = (
        listDb(this.db)
          .prepare(`SELECT COUNT(*) AS n FROM audio_dup_pairs WHERE ${where}`)
          .get(p.analysisId) as { n: number }
      ).n;
      const rows = listDb(this.db)
        .prepare(`SELECT * FROM audio_dup_pairs WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`)
        .all(p.analysisId, limit, offset) as Record<string, unknown>[];
      return {
        total,
        items: rows.map((r) => ({
          id: r.id,
          test: r.test,
          verdict: r.verdict,
          scores: r.scores_json ? JSON.parse(r.scores_json as string) : null,
          lengthDiff: r.length_diff,
          detail: r.detail,
          copies: [copies.get(r.a_id as number), copies.get(r.b_id as number)]
            .filter((c): c is LoadedCopy => !!c)
            .map((c) => this.copyView(c, folders)),
        })),
      };
    }
    let where: string;
    const params: unknown[] = [p.analysisId];
    if (list === 'review') where = `g.analysis_id = ? AND g.outcome = 'review'`;
    else if (list === 'auto')
      where = `g.analysis_id = ? AND g.outcome = 'auto' AND g.kind = 'group'`;
    else if (list === 'unsure')
      where = `g.analysis_id = ? AND g.outcome = 'review' AND g.kind = 'unsure'`;
    else if (list === 'damaged') where = `g.analysis_id = ? AND g.damaged = 1`;
    else if (list.startsWith('test:')) {
      where = `g.analysis_id = ? AND g.first_test = ? AND g.kind = 'group'`;
      params.push(list.slice(5));
    } else throw new Error('No such list');
    where += whenSearching(
      ` AND EXISTS (SELECT 1 FROM audio_dup_members m JOIN audio_dup_copies c ON c.id = m.copy_id
          WHERE m.group_id = g.id AND ${hasWords(['c.name', 'c.copy_key'])})`,
    );
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM audio_dup_groups g WHERE ${where}`)
        .get(...params) as { n: number }
    ).n;
    const groups = listDb(this.db)
      .prepare(`SELECT g.* FROM audio_dup_groups g WHERE ${where} ORDER BY g.id LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as Record<string, unknown>[];
    const members = this.db.prepare(
      'SELECT copy_id, rank, role, against_json FROM audio_dup_members WHERE group_id = ? ORDER BY rank',
    );
    const pairBetween = this.db.prepare(
      `SELECT a_id, b_id, test, verdict, fp_verdict, scores_json, length_diff, detail FROM audio_dup_pairs
       WHERE analysis_id = ? AND a_id = ? AND b_id = ?`,
    );
    const decision = this.db.prepare(
      'SELECT decision, decided_by, decided_at FROM audio_dup_decisions WHERE group_key = ?',
    );
    const items = groups.map((g) => {
      const ms = members.all(g.id) as {
        copy_id: number;
        rank: number;
        role: string;
        against_json: string | null;
      }[];
      const ids = ms.map((m) => m.copy_id);
      const pairs: Record<string, unknown>[] = [];
      for (let i = 0; i < ids.length && pairs.length < 10; i++)
        for (let j = i + 1; j < ids.length && pairs.length < 10; j++) {
          const r = pairBetween.get(
            p.analysisId,
            Math.min(ids[i], ids[j]),
            Math.max(ids[i], ids[j]),
          ) as Record<string, unknown> | undefined;
          if (r)
            pairs.push({
              ...r,
              scores: r.scores_json ? JSON.parse(r.scores_json as string) : null,
              scores_json: undefined,
            });
        }
      return {
        id: g.id,
        groupKey: g.group_key,
        kind: g.kind,
        firstTest: g.first_test,
        tests: JSON.parse(g.tests_json as string),
        rule: g.rule,
        outcome: g.outcome,
        reviewReason: g.review_reason,
        damaged: g.damaged === 1,
        bestCopyId: g.best_copy_id,
        decision: decision.get(g.group_key) ?? null,
        copies: ms
          .map((m) => {
            const c = copies.get(m.copy_id);
            return c ? { ...this.copyView(c, folders), rank: m.rank, role: m.role } : null;
          })
          .filter(Boolean),
        pairs,
      };
    });
    return { total, items };
  }

  /** Records the user's choice for a group (WP21e applies it); 'clear' forgets it. */
  decideDup(groupId: number, decision: DupDecision): void {
    const p = this.stage3?.progress();
    if (!this.stage3 || !p) throw new Error('Stage 3 has not run');
    const g = this.db
      .prepare('SELECT id, group_key FROM audio_dup_groups WHERE id = ? AND analysis_id = ?')
      .get(groupId, p.analysisId) as { id: number; group_key: string } | undefined;
    if (!g) throw new Error('No such group in the current analysis');
    const copies = this.stage3.loadCopies(p.analysisId);
    const keys = (
      this.db.prepare('SELECT copy_id FROM audio_dup_members WHERE group_id = ?').all(g.id) as {
        copy_id: number;
      }[]
    ).map((m) => copies.get(m.copy_id)?.key ?? String(m.copy_id));
    if (decision === 'clear') {
      this.db.prepare('DELETE FROM audio_dup_decisions WHERE group_key = ?').run(g.group_key);
      return;
    }
    if (
      decision !== 'keep_all' &&
      !(decision.startsWith('keep:') && keys.includes(decision.slice(5)))
    ) {
      throw new Error('decision must be keep_all, keep:<a copy of this group> or clear');
    }
    this.db
      .prepare(
        `INSERT INTO audio_dup_decisions (group_key, member_keys, decision, decided_by, decided_at)
         VALUES (?, ?, ?, 'you', ?)
         ON CONFLICT(group_key) DO UPDATE SET member_keys = excluded.member_keys,
           decision = excluded.decision, decided_by = 'you', decided_at = excluded.decided_at`,
      )
      .run(g.group_key, JSON.stringify(keys), decision, Date.now());
  }

  /**
   * A few seconds from the start or the end of a copy (mp3), for the review page. Waits like
   * every audiobook read: while a Calibre job uses the disk it is refused (AudioBusyError) and
   * the page tries again (decided with the user, 2026-11-18).
   */
  async clip(copyId: number, at: 'start' | 'end'): Promise<Buffer> {
    const p = this.stage3?.progress();
    if (!this.stage3 || !p || !this.opts.roots) throw new Error('Stage 3 has not run');
    const c = this.stage3.loadCopies(p.analysisId).get(copyId);
    if (!c || c.files.length === 0) throw new Error('No such copy');
    if (this.lock.calibreBusy()) {
      throw new AudioBusyError(
        'The Calibre cleanup is using the disk; the clip plays when it is free',
      );
    }
    const f = at === 'start' ? c.files[0] : c.files[c.files.length - 1];
    const s = getSettings(this.db).audiobooks;
    const buf = await cutClip(insideRoot(this.opts.roots[f.root], f.rel, f.raw), this.opts.tools, {
      at,
      seconds: s.dupClipSeconds,
      timeoutMs: s.toolTimeoutSeconds * 1000,
    });
    if (!buf) throw new Error('The clip could not be cut from this file');
    return buf;
  }

  /** Stage 1's and 2's file lists (paged), each file with what stage 2 found in it. */
  files(
    list: string,
    { offset = 0, limit = 50 }: { offset?: number; limit?: number } = {},
  ): { total: number; items: Record<string, unknown>[] } {
    const p1 = this.stage1?.progress();
    let where: string;
    const params: unknown[] = [];
    let from = 'audio_files f';
    let extra = '';
    const identity = (cls: string, root: string) => {
      from = 'audio_identity c JOIN audio_files f ON f.id = c.file_id';
      extra = ', c.class, c.ai_original, c.group_sha256, c.original_file_ids, c.detail';
      params.push(p1?.analysisId ?? '', cls, root);
      return `c.analysis_id = ? AND c.class = ? AND f.root = ?`;
    };
    switch (list) {
      case 'library_only':
      case 'size_only':
      case 'unhashed':
      case 'linked':
        where = identity(list, 'library');
        break;
      case 'torrent_only':
      case 'torrent_copy':
        where = identity(list, 'torrents');
        break;
      case 'archive_torrents':
        where = identity('archive', 'torrents');
        break;
      case 'archive_library':
        where = identity('archive', 'library');
        break;
      case 'ai':
        from = 'audio_identity c JOIN audio_files f ON f.id = c.file_id';
        extra = ', c.class, c.ai_original, c.original_file_ids';
        where = `c.analysis_id = ? AND c.ai_original = 1 AND f.root = 'library'`;
        params.push(p1?.analysisId ?? '');
        break;
      case 'mojibake':
        where = `f.library = ? AND f.decoded_path IS NOT NULL AND f.gone_at IS NULL`;
        params.push(this.library.key);
        break;
      case 'raw_names':
        where = `f.library = ? AND f.rel_path_raw IS NOT NULL AND f.gone_at IS NULL`;
        params.push(this.library.key);
        break;
      case 'unreadable':
      case 'damaged':
      case 'ext_mismatch':
        // Each library's own files only (WP22a: both libraries share audio_files).
        from = 'audio_files f JOIN audio_file_health h ON h.file_id = f.id';
        where =
          list === 'unreadable'
            ? `f.library = ? AND f.gone_at IS NULL AND h.header_ok = 0`
            : list === 'damaged'
              ? `f.library = ? AND f.gone_at IS NULL AND h.header_ok = 1 AND (h.start_decode_ok = 0 OR h.end_decode_ok = 0)`
              : `f.library = ? AND f.gone_at IS NULL AND h.header_ok = 1 AND f.ext <> '.' || h.format AND NOT (h.format = 'mp4' AND f.ext IN ('.m4b', '.m4a', '.mp4', '.aac'))`;
        params.push(this.library.key);
        break;
      case 'no_chapters':
      case 'no_cover':
        // The files behind stage 2's counts mp4_no_chapters and no_cover (booksCounts), read
        // the same way: each library's own audio files that are still there.
        from = 'audio_files f JOIN audio_file_health h ON h.file_id = f.id';
        where =
          list === 'no_chapters'
            ? `f.library = ? AND f.gone_at IS NULL AND f.kind = 'audio' AND h.format = 'mp4' AND COALESCE(h.chapter_count, 0) = 0`
            : `f.library = ? AND f.gone_at IS NULL AND f.kind = 'audio' AND h.has_cover = 0 AND h.header_ok = 1`;
        params.push(this.library.key);
        break;
      default:
        throw new Error('No such list');
    }
    where += found.text('f.rel_path', 'f.decoded_path');
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM ${from} WHERE ${where}`)
        .get(...params) as {
        n: number;
      }
    ).n;
    const items = listDb(this.db)
      .prepare(
        `SELECT f.id, f.root, f.rel_path, f.decoded_path, f.rel_path_raw IS NOT NULL AS raw_name, f.size,
           f.ext, f.nlink, f.sha256, fh.format, fh.codec, fh.duration, fh.error, fh.decode_error ${extra}
         FROM ${from} LEFT JOIN audio_file_health fh ON fh.file_id = f.id
         WHERE ${where} ORDER BY f.root, f.rel_path LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Record<string, unknown>[];
    // For library copies and AI files: the original's path.
    const orig = this.db.prepare('SELECT root, rel_path FROM audio_files WHERE id = ?');
    for (const it of items) {
      if (typeof it.original_file_ids === 'string') {
        const ids = JSON.parse(it.original_file_ids) as number[];
        it.originals = ids.slice(0, 5).map((id) => orig.get(id));
        delete it.original_file_ids;
      }
    }
    return { total, items };
  }

  /** Stage 2's books (paged): likely_copies, unclear, parts, decoded (mojibake names). */
  books(
    list: string,
    { offset = 0, limit = 50 }: { offset?: number; limit?: number } = {},
  ): { total: number; items: Record<string, unknown>[] } {
    const p2 = this.stage2?.progress();
    const params: unknown[] = [p2?.analysisId ?? ''];
    let where: string;
    if (list === 'likely_copies' || list === 'unclear' || list === 'parts') {
      where = 'b.analysis_id = ? AND b.multi_class = ?';
      params.push(list);
    } else if (list === 'decoded') {
      where = 'b.analysis_id = ? AND b.name_decoded IS NOT NULL';
    } else throw new Error('No such list');
    where += found.text('b.unit_rel_path', 'b.name_raw', 'b.name_decoded');
    const total = (
      listDb(this.db)
        .prepare(`SELECT COUNT(*) AS n FROM audio_books b WHERE ${where}`)
        .get(...params) as {
        n: number;
      }
    ).n;
    const items = listDb(this.db)
      .prepare(
        `SELECT b.id, b.root, b.unit_rel_path, b.unit_kind, b.source, b.name_raw, b.name_decoded,
           b.file_count, b.total_seconds, b.multi_class, b.class_reason
         FROM audio_books b WHERE ${where} ORDER BY b.root, b.unit_rel_path LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Record<string, unknown>[];
    const files = this.db.prepare(
      `SELECT f.rel_path, f.size, h.duration, h.format, h.codec, h.chapter_count FROM audio_book_files bf
       JOIN audio_files f ON f.id = bf.file_id LEFT JOIN audio_file_health h ON h.file_id = f.id
       WHERE bf.book_id = ? ORDER BY bf.position LIMIT 20`,
    );
    const ids = this.db
      .prepare('SELECT file_id FROM audio_book_files WHERE book_id = ? ORDER BY position LIMIT 20')
      .pluck();
    const folders = new LibraryFolders(this.db, this.library);
    for (const it of items) {
      it.files = files.all(it.id);
      // The library book made of these files (its cover and its link), or null.
      it.absFolder = folders.of(ids.all(it.id) as number[]);
    }
    return { total, items };
  }
}

/** Audiobookshelf before vs after (WP21e-1): libraries, their folders, item counts, progress. */
export function compareAbsSnapshots(
  a: AbsSnapshotData | null,
  b: AbsSnapshotData | null,
): { same: boolean; detail: string } {
  if (!a || !b) return { same: false, detail: 'A snapshot is missing' };
  const libs = (d: AbsSnapshotData) =>
    JSON.stringify(
      d.libraries
        .map((l) => ({
          id: l.id,
          name: l.name,
          folders: [...l.folders].sort(),
          items: l.itemCount,
        }))
        .sort((x, y) => (x.id < y.id ? -1 : 1)),
    );
  const progress = (d: AbsSnapshotData) =>
    JSON.stringify(
      d.progress
        .map((p) => [p.user, p.libraryItemId, p.isFinished, p.inAbs])
        .sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1)),
    );
  const diffs: string[] = [];
  if (libs(a) !== libs(b)) diffs.push('libraries, folders or item counts changed');
  if (progress(a) !== progress(b)) diffs.push('listening progress entries changed');
  const items = b.libraries.reduce((n, l) => n + (l.itemCount ?? 0), 0);
  return {
    same: diffs.length === 0,
    detail: diffs.length
      ? diffs.join('; ')
      : `${b.libraries.length} libraries, ${items} items, ${b.progress.length} progress entries: the same`,
  };
}
