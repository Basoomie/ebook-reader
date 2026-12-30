/**
 * WP21f-2: changes to books already in the library, as part of stage 7's daily run, after the
 * new arrivals (decided with the user 2026-11-21; B0's proofs on a scratch ABS 2.37.1 on the
 * NAS). Its own mode (`audiobooks.libraryChanges`, default Preview), so a stage 7 that is On adds
 * new books while these stay a Preview until approved. Steps, each resumable with its progress:
 *
 *   sync       the ledger (audio_library_books): every book stage 6 or 7 built, once
 *   plan       each book's current plan (stage 6's plan code) against what was built and last
 *              written: field changes, a move, numbered link names (library-plan.ts); for the
 *              books that differ, their metadata.json now (your ABS edits), their inodes and
 *              what ABS has (GET only: item, every user's progress and bookmarks); the reader's
 *              links they change; the files the reader wrote that get their original name.
 *              Preview ends here.
 *   preflight  (On) the sidecar checks every operation may be made (write access, hard links)
 *   hold       the reader's hold (the switch's: scans, merges, PC jobs, link edits, writes wait)
 *              while folders or links move; refused while the reader is busy
 *   snapshot   a verified copy of ttsu.db when a reader link changes
 *   apply      the sidecar 1.3.0 under the shared disk lock (Calibre first, 2 s turns, leases):
 *              link renames, metadata.json replacements (only over the file read), moves (no
 *              target ever exists), emptied folders removed, reader files linked
 *   remap      the reader's links in one transaction (guarded by the old values; confirmed_at
 *              kept; never saveLink)
 *   rescan     the reader's own scan while held; verify; release
 *   abs_scan   one library scan in ABS (abs-library-scan.ts), then every changed book checked
 *              there: the same item at its new folder, our values, progress and bookmarks as
 *              before
 */
import type Database from 'better-sqlite3';
import { stageIds } from './build-inputs';
import { planSwaps, swapNote, type SwapNote } from './swaps';
import { sharedByDedup } from './inode-moves';
import path from 'path';
import { DISK_OWNERS, type DiskLock } from '../disk-lock';
import { getSettings } from '../settings';
import { getLink, resolveLink } from '../../audio/audio-links';
import { AbsClient } from './abs-client';
import { AbsLibraryScan } from './abs-library-scan';
import { AbsClearFields, CLEARABLE, type Clearable } from './abs-clear-fields';
import { type ExistingTree } from './arrivals-plan';
import { getAudioStage } from './audio-stages';
import { JAPANESE_AUDIO, ownerOf, stageRow, type AudioLibrary } from './library';
import { insideRoot, lstatEntry, readSmall } from './audio-source-fs';
import type { PlannedBook } from './build-plan';
import { keptAsBuilt } from './library-keep';
import { AbsSetFields, SETTABLE, type Settable } from './abs-set-fields';
import {
  absKeptSomething,
  leftBehind,
  libraryFolder,
  orderMoves,
  planLibraryChanges,
  sha256,
  type AbsBookState,
  type LedgerBook,
  type LibraryPlanInput,
  type PlannedChange,
} from './library-plan';
import type { SwitchReader } from './stage6-switch';
import { found, listDb } from '../list-search';

/** Library changes' batch ids: from 3e9 (cleanup.db v20's seed row), below the book archives' 4e9. */
export const LIBRARY_BATCH_BASE = 3_000_000_000;
/** 1.4.2: a folder under a temporary name may go into a new folder of its parent (WP21g). */
export const LIBRARY_SIDECAR_VERSION = '1.4.2';
/** WP22b: the sidecar that knows the English library's folders. */
export const ENGLISH_SIDECAR_VERSION = '1.5.0';
/** WP22b follow-up: a link may go up from a part folder into its book's own folder (1.6.1). */
export const LIFT_SIDECAR_VERSION = '1.6.1';
/** swapOut/swapIn ("Use the new copy"): an older sidecar is never given one. */
export const SWAP_SIDECAR_VERSION = '1.10.0';
const HOLD_MS = 2000;
const SLICE = 200;
/** metadata.json and covers in a book folder: ours or Audiobookshelf's, never the reader's. */
const ABS_OR_OURS = /^(metadata\.json|cover\.(jpe?g|png|webp))$/i;
/** The reader's own folders of a library and where their files' originals go in its torrents. */
function readerRoots(lib: AudioLibrary): Record<string, string> {
  return { [`${lib.folder}-generated`]: 'AI', [`${lib.folder}-merged`]: '_merged' };
}

export type ChangesPhase =
  | 'sync'
  | 'seen'
  | 'plan'
  | 'read'
  | 'preflight'
  | 'hold'
  | 'snapshot'
  | 'apply'
  | 'remap'
  | 'rescan'
  | 'release'
  | 'abs_scan'
  | 'abs_verify'
  | 'done';

export interface ChangesProgress {
  mode: 'analyse' | 'on';
  phase: ChangesPhase;
  startedAt: number;
  phaseStartedAt: number;
  /** Work per phase (waiting for Calibre or ABS left out). */
  phaseTimes: Record<string, { ms: number; items: number }>;
  waitMs: number;
  waitSince: number | null;
  waiting: string | null;
  /** The phase's bar. */
  done: number;
  total: number;
  ledger: number;
  /** Set when the run's changes were put back (`undo`): the operations made to do so. */
  undone?: { metadata: number; renames: number; moves: number };
  /** Books whose plan differs from what was built (read before deciding). */
  candidates: number;
  /**
   * What Audiobookshelf made of our last write, per book not known yet (item 6): proven by time
   * (`seen`), not provable (`unproven`: a differing field stays yours), not in ABS yet (asked
   * again next run); `skipped` says why the step didn't run (ABS not set up).
   */
  seen?: {
    checked: number;
    proven: number;
    unproven: number;
    notInAbs: number;
    cursor: number;
    skipped: string | null;
  };
  counts: {
    changes: number;
    metadata: number;
    moves: number;
    renames: number;
    renamesHeld: number;
    rmdirs: number;
    readerFiles: number;
    readerWaiting: number;
    links: number;
    reviews: number;
    kept: number;
    userFields: number;
    /** Fields where Audiobookshelf kept an older value (to look at; item 6). */
    absKept?: number;
  };
  apply: {
    total: number;
    done: number;
    failed: number;
    batches: number;
    lockWaitMs: number;
    yields: number;
  };
  preflightProblems: string[];
  snapshot: string | null;
  remap: { changed: number; resolveBefore: number; resolveAfter: number } | null;
  abs: {
    library: string | null;
    before: number | null;
    after: number | null;
    scannedAt: number | null;
    verified: number;
    notYet: number;
    /** Books whose emptied fields were cleared through ABS's edit call (missing before B1's fix). */
    cleared?: number;
    /** Books whose kept older values were set to the cleanup's through ABS's edit call (item 6). */
    set?: number;
    problems: string[];
    error: string | null;
  };
  error: string | null;
}

export interface ChangesDeps {
  db: Database.Database;
  /** The read-only view of media/audiobooks (CLEANUP_AUDIO_MEDIA_DIR), or null. */
  media: string | null;
  lock: DiskLock;
  abs: () => { baseUrl: string; apiKey: string; timeoutMs: number } | null;
  fetchImpl?: typeof fetch;
  reader: () => SwitchReader | null;
  /** The library's folders now (stage 7's). */
  tree: () => Promise<ExistingTree>;
  /** Every unit's current plan (stage 6's plan code on the current analysis). */
  plan: () => Promise<PlannedBook[]>;
  sidecarVersion: () => { version: string | null; lastSeen: number | null };
  now?: () => number;
  log?: (m: string) => void;
  /** WP22b: the library (default Japanese). */
  library?: AudioLibrary;
}

export interface LibraryBatchOp {
  id: number;
  kind:
    | 'replace_metadata'
    | 'move_book'
    | 'rmdir'
    | 'reader_link'
    | 'rename_file'
    | 'swap_out'
    | 'swap_in';
  book: string | null;
  dst: string;
  src: { rel: string; raw: string | null } | null;
  size: number | null;
  mtimeMs: number | null;
  dev: number | null;
  ino: number | null;
  bytes: string | null;
  sha256: string | null;
}

export interface LibraryBatch {
  id: number;
  /** WP22b: the library whose folders the batch changes (absent: Japanese). */
  library?: string;
  kind: 'library_preflight' | 'library';
  leaseSeconds: number;
  ops: LibraryBatchOp[];
}

export interface LibraryOpResult {
  id: number;
  ok: boolean;
  problem?: string | null;
  error?: string | null;
  existed?: boolean;
  removed?: boolean;
  dev?: number;
  ino?: number;
}

function versionAtLeast(v: string | null, want: string): boolean {
  if (!v) return false;
  const a = v.split('.').map(Number);
  const b = want.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

const emptyCounts = (): ChangesProgress['counts'] => ({
  changes: 0,
  metadata: 0,
  moves: 0,
  renames: 0,
  renamesHeld: 0,
  rmdirs: 0,
  readerFiles: 0,
  readerWaiting: 0,
  links: 0,
  reviews: 0,
  kept: 0,
  userFields: 0,
  absKept: 0,
});

/** The phases before the first change is made (`apply` until the sidecar is given one). */
const BEFORE_CHANGES = new Set<ChangesPhase>([
  'sync',
  'seen',
  'plan',
  'read',
  'preflight',
  'hold',
  'snapshot',
  'apply',
]);

export class LibraryChanges {
  private readonly db: Database.Database;
  private readonly now: () => number;
  private readonly log: (m: string) => void;
  private handing = false;
  /** The plan phase's in-memory work between slices (rebuilt after a restart). */
  private work: {
    runId: number;
    candidates: LedgerBook[];
    plans: Map<number, PlannedBook>;
    tree: ExistingTree;
  } | null = null;
  /** The seen step's ABS items and our library scans (rebuilt after a restart). */
  private seenWork: {
    items: Map<string, { id: string; addedAt: number | null }> | null;
    scans: number[];
  } | null = null;

  /** WP22b: the library, its main folder with a slash, its owner name and reader folders. */
  readonly lib: AudioLibrary;
  private readonly L: string;
  private readonly OWNER: string;
  private readonly READER_ROOTS: Record<string, string>;
  private readonly sidecarMin: string;

  constructor(private readonly deps: ChangesDeps) {
    this.db = deps.db;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => undefined);
    this.lib = deps.library ?? JAPANESE_AUDIO;
    this.L = `${this.lib.liveFolders.main}/`;
    this.OWNER = ownerOf(this.lib, DISK_OWNERS.audio7);
    this.READER_ROOTS = readerRoots(this.lib);
    // Every library's changes may join part folders (WP22b follow-up), which needs 1.6.0.
    this.sidecarMin = LIFT_SIDECAR_VERSION;
  }

  start(mode: 'analyse' | 'on'): ChangesProgress {
    const now = this.now();
    return {
      mode,
      phase: 'sync',
      startedAt: now,
      phaseStartedAt: now,
      phaseTimes: {},
      waitMs: 0,
      waitSince: null,
      waiting: null,
      done: 0,
      total: 0,
      ledger: 0,
      candidates: 0,
      counts: emptyCounts(),
      apply: { total: 0, done: 0, failed: 0, batches: 0, lockWaitMs: 0, yields: 0 },
      preflightProblems: [],
      snapshot: null,
      remap: null,
      abs: {
        library: null,
        before: null,
        after: null,
        scannedAt: null,
        verified: 0,
        notYet: 0,
        problems: [],
        error: null,
      },
      error: null,
    };
  }

  private setPhase(c: ChangesProgress, phase: ChangesPhase, items = 0): void {
    this.waitFor(c, null);
    const now = this.now();
    const t = (c.phaseTimes[c.phase] ??= { ms: 0, items: 0 });
    t.ms += Math.max(0, now - c.phaseStartedAt - c.waitMs);
    t.items += items;
    c.waitMs = 0;
    c.phase = phase;
    c.phaseStartedAt = now;
    c.done = 0;
    c.total = 0;
    c.waiting = null;
    this.log(`Audiobooks stage 7: library changes: ${phase}`);
  }

  /** Opens (a reason) or closes (null) a wait that is not work. */
  private waitFor(c: ChangesProgress, reason: string | null): void {
    const now = this.now();
    if (reason) {
      c.waitSince ??= now;
      c.waiting = reason;
    } else if (c.waitSince !== null) {
      c.waitMs += now - c.waitSince;
      c.waitSince = null;
      c.waiting = null;
    }
  }

  // ---- the ledger ------------------------------------------------------------------------------

  /** Every book stage 6 or 7 built gets its ledger row once (its folder, links, metadata). */
  syncLedger(): number {
    const db = this.db;
    const now = this.now();
    const put = db.prepare(
      `INSERT OR IGNORE INTO audio_library_books (library, folder, base_folder, area, origin_ref, unit_key, files_json, metadata, decided, updated_at)
       VALUES ('${this.lib.key}', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const analysis =
      (getAudioStage(db, stageRow(this.lib, 6)).progress as { analysisId?: string }).analysisId ??
      null;
    let n = 0;
    db.transaction(() => {
      if (analysis) {
        const ops = db.prepare(
          `SELECT dst, src_file_id FROM audio_build_ops WHERE analysis_id = ? AND book_id = ? AND kind = 'link' ORDER BY id`,
        );
        for (const b of db
          .prepare(
            `SELECT id, folder, base_folder, area, unit_key, metadata FROM audio_build_books WHERE analysis_id = ? AND state IN ('build', 'pending')`,
          )
          .all(analysis) as {
          id: number;
          folder: string;
          base_folder: string;
          area: 'main' | 'ai';
          unit_key: string;
          metadata: Buffer;
        }[]) {
          const folder = libraryFolder(b.folder);
          const files = (
            ops.all(analysis, b.id) as { dst: string; src_file_id: number | null }[]
          ).map((o) => ({
            fileId: o.src_file_id,
            name: libraryFolder(o.dst).slice(folder.length + 1),
          }));
          n += put.run(
            folder,
            libraryFolder(b.base_folder),
            b.area,
            `b:${b.id}`,
            b.unit_key,
            JSON.stringify(files),
            b.metadata,
            b.metadata,
            now,
          ).changes;
        }
      }
      const aops = db.prepare(
        `SELECT dst, src_file_id FROM audio_arrival_ops WHERE run_id = ? AND book_folder = ? AND kind = 'link' ORDER BY id`,
      );
      for (const b of db
        .prepare(
          `SELECT id, run_id, folder, base_folder, area, unit_key, metadata FROM audio_arrival_books WHERE library = ? AND state = 'built'`,
        )
        .all(this.lib.key) as {
        id: number;
        run_id: number;
        folder: string;
        base_folder: string;
        area: 'main' | 'ai';
        unit_key: string;
        metadata: Buffer;
      }[]) {
        const files = (
          aops.all(b.run_id, b.folder) as { dst: string; src_file_id: number | null }[]
        ).map((o) => ({
          fileId: o.src_file_id,
          name: o.dst.slice(b.folder.length + 1),
        }));
        n += put.run(
          b.folder,
          b.base_folder,
          b.area,
          `a:${b.id}`,
          b.unit_key,
          JSON.stringify(files),
          b.metadata,
          b.metadata,
          now,
        ).changes;
      }
      this.fillSwitchedFiles(now);
      this.backfillWritten();
    })();
    return n;
  }

  /**
   * A pending book of stage 6 (library-only files, WP21e-2) has no build links: the switch's
   * from_library step linked its files (`audio_switch_ops` kind 'link', no book id, the book's
   * folder in `dst`). Its ledger row was written with no files, so no plan ever found it (plans
   * are found by the files' inodes). Its files come from those links: each file the live torrent
   * file the link was made from (`src_rel` under the torrents folder, the same inode), its name
   * the link's within the book's folder. Never by the device number: the share's device number
   * changes between mounts (51 at the switch, 53 in today's scans). Only rows with no files; one
   * with a link no live torrent file has stays as it is.
   */
  private fillSwitchedFiles(now: number): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT l.id, l.folder, b.folder AS build_folder
           FROM audio_library_books l JOIN audio_build_books b ON b.id = CAST(substr(l.origin_ref, 3) AS INTEGER)
          WHERE l.library = ? AND l.files_json = '[]' AND l.origin_ref LIKE 'b:%' AND b.state = 'pending'`,
      )
      .all(this.lib.key) as { id: number; folder: string; build_folder: string }[];
    if (!rows.length) return;
    const links = db.prepare(
      `SELECT dst, src_rel, ino FROM audio_switch_ops
        WHERE kind = 'link' AND phase = 'from_library' AND state = 'done' AND ino IS NOT NULL
          AND substr(dst, 1, ?) = ? ORDER BY id`,
    );
    const fileOf = db.prepare(
      `SELECT id FROM audio_files
        WHERE library = ? AND root = 'torrents' AND rel_path = ? AND ino = ? AND gone_at IS NULL
        ORDER BY id DESC LIMIT 1`,
    );
    const put = db.prepare(
      'UPDATE audio_library_books SET files_json = ?, updated_at = ? WHERE id = ?',
    );
    for (const r of rows) {
      if (libraryFolder(r.build_folder) !== r.folder) continue;
      const prefix = `${r.build_folder}/`;
      const byName = new Map<string, number | null>();
      for (const o of links.all(prefix.length, prefix) as {
        dst: string;
        src_rel: string;
        ino: number;
      }[]) {
        const name = o.dst.slice(prefix.length);
        if (name.includes('/')) continue;
        byName.set(
          name,
          (fileOf.get(this.lib.key, o.src_rel, o.ino) as { id: number } | undefined)?.id ?? null,
        );
      }
      if (!byName.size || [...byName.values()].some((id) => id === null)) {
        this.log(`Audiobooks: ${r.folder} has library-only files no live torrent file holds`);
        continue;
      }
      const files = [...byName].map(([name, fileId]) => ({ fileId, name }));
      put.run(JSON.stringify(files), now, r.id);
      this.log(`Audiobooks: ${r.folder}: its ${files.length} switched file(s) in the ledger`);
    }
  }

  /**
   * When we last wrote each book's metadata.json, in which run, and the file just before that
   * write (item 6), for rows that don't know it yet: new books (their build's or arrival's
   * metadata operation) and books from before cleanup.db v22 (the last applied change that wrote
   * metadata.json; the file before it is what we wrote before: the build's bytes or the change
   * before it).
   */
  private backfillWritten(): void {
    const db = this.db;
    const rows = db
      .prepare(
        `SELECT id, folder, origin_ref FROM audio_library_books WHERE library = ? AND written_at IS NULL ORDER BY id`,
      )
      .all(this.lib.key) as { id: number; folder: string; origin_ref: string }[];
    if (!rows.length) return;
    // Stage 6's build wrote it; the 5 library-only books' by the switch (its from_library step).
    const buildAt = db.prepare(
      `SELECT COALESCE(
         (SELECT MAX(done_at) FROM audio_build_ops WHERE book_id = @id AND kind = 'metadata'),
         (SELECT MAX(done_at) FROM audio_switch_ops WHERE book_id = @id AND kind = 'metadata' AND state = 'done')
       ) AS t`,
    );
    const buildBytes = db.prepare('SELECT metadata FROM audio_build_books WHERE id = ?');
    const arrival = db.prepare(
      'SELECT run_id, folder, metadata FROM audio_arrival_books WHERE id = ?',
    );
    const arrivalAt = db.prepare(
      `SELECT MAX(done_at) AS t FROM audio_arrival_ops WHERE run_id = ? AND book_folder = ? AND kind = 'metadata'`,
    );
    const writes = db.prepare(
      `SELECT c.run_id, c.metadata_new,
              (SELECT MAX(o.done_at) FROM audio_library_ops o WHERE o.change_id = c.id AND o.kind = 'replace_metadata' AND o.state = 'done') AS t
         FROM audio_library_changes c
        WHERE c.book_id = ? AND c.state = 'applied' AND c.metadata_new IS NOT NULL ORDER BY c.run_id`,
    );
    const put = db.prepare(
      'UPDATE audio_library_books SET written_at = ?, written_run = ?, before = ? WHERE id = ?',
    );
    for (const r of rows) {
      const kind = r.origin_ref.slice(0, 2);
      const ref = Number(r.origin_ref.slice(2));
      let at: number | null = null;
      let origin: Buffer | null = null;
      if (kind === 'b:') {
        at = (buildAt.get({ id: ref }) as { t: number | null }).t;
        origin = (buildBytes.get(ref) as { metadata: Buffer } | undefined)?.metadata ?? null;
      } else {
        const a = arrival.get(ref) as
          | { run_id: number; folder: string; metadata: Buffer }
          | undefined;
        if (a) {
          at = (arrivalAt.get(a.run_id, a.folder) as { t: number | null }).t;
          origin = a.metadata;
        }
      }
      const history: { bytes: Buffer | null; at: number | null; run: number | null }[] = [
        { bytes: origin, at, run: null },
      ];
      for (const w of writes.all(r.id) as {
        run_id: number;
        metadata_new: Buffer;
        t: number | null;
      }[])
        history.push({ bytes: w.metadata_new, at: w.t, run: w.run_id });
      const last = history[history.length - 1];
      const before = history.length > 1 ? history[history.length - 2].bytes : null;
      // An unknown time stays unknown (0): the seen step then needs Audiobookshelf's import of
      // the book as the evidence (taking "now" made a file look older than our write).
      put.run(last.at ?? 0, last.run, before, r.id);
    }
  }

  /**
   * What Audiobookshelf made of our last write, for each book of japanese/ that doesn't know it
   * yet (item 6): the book's metadata.json now counts as Audiobookshelf's version of our write
   * only when its last change came with Audiobookshelf's own scan of the book after our write:
   * the item's import (`addedAt`) or a library scan we asked for (a run's `scannedAt`), within
   * `librarySeenSlackSeconds` (proven on a scratch ABS 2.37.1: it rewrites metadata.json within
   * 0.1 s of the item's scan; the live library scan of 4,787 books rewrote ST 黄's 32 s after we
   * asked). Otherwise it is not provable and a differing field stays yours. A book ABS doesn't
   * show yet is asked again at the next run. Read only; waits while Calibre uses the disk.
   */
  private async seenStep(c: ChangesProgress): Promise<'more' | 'wait'> {
    c.seen ??= { checked: 0, proven: 0, unproven: 0, notInAbs: 0, cursor: 0, skipped: null };
    const s = c.seen;
    const media = this.deps.media;
    const client = this.absClient();
    if (!client || !media) {
      s.skipped = !client
        ? 'Audiobookshelf is not set up (address and API key): what it made of our writes is not known, so a differing field stays yours'
        : 'The library view is not mounted';
      this.setPhase(c, 'plan');
      return 'more';
    }
    if (this.deps.lock.calibreBusy()) {
      this.waitFor(c, 'Waiting while the Calibre cleanup uses the disk');
      return 'wait';
    }
    this.waitFor(c, null);
    const w = (this.seenWork ??= { items: null, scans: [] });
    if (!w.items) {
      const lib = await this.absLibrary(client);
      if (!lib) {
        s.skipped = `Audiobookshelf has no library on …/${this.lib.liveFolders.main}`;
        this.setPhase(c, 'plan');
        return 'more';
      }
      w.items = await this.absItemTimes(client, lib.id);
      w.scans = (
        this.db
          .prepare('SELECT progress_json FROM audio_arrival_runs WHERE library = ?')
          .all(this.lib.key) as {
          progress_json: string;
        }[]
      )
        .map((r) => {
          try {
            return (JSON.parse(r.progress_json) as { changes?: { abs?: { scannedAt?: number } } })
              .changes?.abs?.scannedAt;
          } catch {
            return undefined;
          }
        })
        .filter((t): t is number => typeof t === 'number');
    }
    const rows = this.db
      .prepare(
        `SELECT id, folder, written_at FROM audio_library_books
          WHERE library = ? AND area = 'main' AND seen_state IS NULL AND id > ? ORDER BY id LIMIT ?`,
      )
      .all(this.lib.key, s.cursor, SLICE) as {
      id: number;
      folder: string;
      written_at: number | null;
    }[];
    if (c.total === 0)
      c.total = (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM audio_library_books WHERE library = ? AND area = 'main' AND seen_state IS NULL`,
          )
          .get(this.lib.key) as { n: number }
      ).n;
    const slack = getSettings(this.db).audiobooks.librarySeenSlackSeconds * 1000;
    const TOL = 2000;
    const put = this.db.prepare(
      'UPDATE audio_library_books SET seen = ?, seen_at = ?, seen_state = ?, seen_detail = ? WHERE id = ?',
    );
    const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, 'Z');
    for (const r of rows) {
      s.cursor = r.id;
      s.checked++;
      c.done++;
      const item = w.items.get(r.folder.slice(this.L.length));
      if (!item) {
        s.notInAbs++;
        continue;
      }
      const file = insideRoot(media, `${r.folder}/metadata.json`);
      const st = await lstatEntry(file);
      const bytes = st?.isFile ? await readSmall(file, 1024 * 1024) : null;
      if (!st || !bytes) {
        put.run(null, null, 'unproven', 'Its metadata.json could not be read', r.id);
        s.unproven++;
        continue;
      }
      const m = st.mtimeMs;
      const wrote = r.written_at ?? 0;
      const anchors = [
        ...(item.addedAt !== null ? [{ at: item.addedAt, what: "Audiobookshelf's import" }] : []),
        ...w.scans.map((t) => ({ at: t, what: 'a library scan of the cleanup' })),
      ].filter((a) => a.at >= wrote - TOL);
      let hit =
        m >= wrote - TOL ? anchors.find((a) => m >= a.at - TOL && m <= a.at + slack) : undefined;
      if (!hit && m >= wrote - TOL) {
        // The item's own last scan (a scan Audiobookshelf ran itself, after an arrival: the 5
        // library-only books rewritten 0.3-0.6 s after their lastScan on 2026-11-21), one GET.
        const full = await client
          .get<{
            lastScan?: number | null;
          }>(`/items/${encodeURIComponent(item.id)}?expanded=1`)
          .catch(() => null);
        const last = typeof full?.lastScan === 'number' ? full.lastScan : null;
        if (last !== null && last >= wrote - TOL && m >= last - TOL && m <= last + slack)
          hit = { at: last, what: "Audiobookshelf's scan of the book" };
      }
      if (hit) {
        put.run(
          bytes,
          Math.round(m),
          'seen',
          `metadata.json last changed ${iso(m)}, in ${hit.what} of ${iso(hit.at)}`,
          r.id,
        );
        s.proven++;
      } else {
        put.run(
          null,
          Math.round(m),
          'unproven',
          `metadata.json last changed ${iso(m)}, not in Audiobookshelf's scan after the cleanup's write of ${iso(wrote)}`,
          r.id,
        );
        s.unproven++;
      }
    }
    if (rows.length === SLICE) return 'more';
    this.seenWork = null;
    this.setPhase(c, 'plan', s.checked);
    return 'more';
  }

  /** relPath -> the item's import time (addedAt) of every item of the library (GET only). */
  private async absItemTimes(
    client: AbsClient,
    libraryId: string,
  ): Promise<Map<string, { id: string; addedAt: number | null }>> {
    const out = new Map<string, { id: string; addedAt: number | null }>();
    for (let page = 0; page < 1000; page++) {
      const r = await client.get<{
        results?: { id: string; relPath?: string; addedAt?: number }[];
      }>(`/libraries/${encodeURIComponent(libraryId)}/items?limit=500&page=${page}&minified=1`);
      const rs = r?.results ?? [];
      for (const it of rs)
        if (it.relPath)
          out.set(it.relPath.replace(/\\/g, '/'), {
            id: it.id,
            addedAt: typeof it.addedAt === 'number' ? it.addedAt : null,
          });
      if (rs.length < 500) break;
    }
    return out;
  }

  private ledger(): (LedgerBook & { unitKey: string | null })[] {
    const owners = new Map<number, Set<string>>();
    for (const o of this.db.prepare('SELECT book_id, field FROM audio_library_owners').all() as {
      book_id: number;
      field: string;
    }[]) {
      const set = owners.get(o.book_id) ?? new Set<string>();
      set.add(o.field);
      owners.set(o.book_id, set);
    }
    return (
      this.db
        .prepare(
          `SELECT id, folder, base_folder, area, unit_key, files_json, metadata, decided, folder_ino,
                  before, CASE WHEN seen_state = 'seen' THEN seen END AS seen FROM audio_library_books
           WHERE library = ? ORDER BY id`,
        )
        .all(this.lib.key) as {
        id: number;
        folder: string;
        base_folder: string;
        area: 'main' | 'ai';
        unit_key: string | null;
        files_json: string;
        metadata: Buffer;
        decided: Buffer;
        folder_ino: number | null;
        before: Buffer | null;
        seen: Buffer | null;
      }[]
    ).map((r) => ({
      before: r.before,
      seen: r.seen,
      yours: owners.get(r.id) ?? new Set<string>(),
      id: r.id,
      folder: r.folder,
      baseFolder: r.base_folder,
      area: r.area,
      unitKey: r.unit_key,
      files: (JSON.parse(r.files_json) as { fileId: number; name: string; ino?: number }[]).map(
        (f) => ({
          fileId: f.fileId,
          name: f.name,
          ino: f.ino ?? 0,
        }),
      ),
      metadata: r.metadata,
      decided: r.decided,
      folderIno: r.folder_ino,
    }));
  }

  // ---- steps -------------------------------------------------------------------------------------

  async step(
    runId: number,
    c: ChangesProgress,
    stop: () => boolean,
  ): Promise<'more' | 'wait' | 'done' | { pause: string }> {
    try {
      switch (c.phase) {
        case 'sync':
          c.ledger = this.syncLedger() + 0;
          c.ledger = (
            this.db
              .prepare('SELECT COUNT(*) AS n FROM audio_library_books WHERE library = ?')
              .get(this.lib.key) as { n: number }
          ).n;
          this.setPhase(c, 'seen', c.ledger);
          return 'more';
        case 'seen':
          return await this.seenStep(c);
        case 'plan':
          return await this.planStep(runId, c);
        case 'read':
          return await this.readStep(runId, c);
        case 'preflight':
          return this.preflightStep(runId, c);
        case 'hold':
          return await this.holdStep(runId, c);
        case 'snapshot':
          return await this.snapshotStep(runId, c);
        case 'apply':
          return await this.applyStep(runId, c, stop);
        case 'remap':
          return this.remapStep(runId, c);
        case 'rescan':
          return await this.rescanStep(runId, c);
        case 'release':
          return this.releaseStep(runId, c);
        case 'abs_scan':
          return await this.absScanStep(runId, c);
        case 'abs_verify':
          return await this.absVerifyStep(runId, c);
        case 'done':
          return 'done';
      }
    } catch (err) {
      c.error = (err as Error).message;
      return { pause: `Library changes: ${c.error}` };
    }
  }

  /** Whether a plan leaves a book's place, names and every value it has, and only fills in more. */
  private onlyAdds(b: LedgerBook, plan: PlannedBook): boolean {
    const prefix = plan.folder + '/';
    if (libraryFolder(plan.baseFolder) !== b.baseFolder) return false;
    if (!plan.files.every((f) => b.files.some((x) => x.name === f.dst.slice(prefix.length))))
      return false;
    const now = JSON.parse(b.metadata.toString('utf8')) as Record<string, unknown>;
    const next = JSON.parse(plan.metadata.toString('utf8')) as Record<string, unknown>;
    return Object.entries(now).every(([key, v]) => {
      if (v === null || v === '') return true;
      if (Array.isArray(v)) {
        const have = new Set((next[key] as unknown[] | undefined)?.map((x) => JSON.stringify(x)));
        return v.every((x) => have.has(JSON.stringify(x)));
      }
      return JSON.stringify(next[key]) === JSON.stringify(v);
    });
  }

  /** The pure comparison of every ledger book with its current plan; the ones that differ. */
  private async planStep(runId: number, c: ChangesProgress): Promise<'more'> {
    const plans = await this.deps.plan();
    const byIno = new Map<number, PlannedBook>();
    const byFile = new Map<number, PlannedBook>();
    const shared = sharedByDedup(this.db);
    const inoOf = this.db.prepare('SELECT ino FROM audio_files WHERE id = ?');
    for (const b of plans)
      for (const f of b.files) {
        const r = inoOf.get(f.fileId) as { ino: number } | undefined;
        if (r) byIno.set(r.ino, b);
        byFile.set(f.fileId, b);
      }
    const ledger = this.ledger();
    const libIno = this.db.prepare(
      `SELECT ino FROM audio_files WHERE library = '${this.lib.key}' AND root = 'library' AND rel_path = ? AND gone_at IS NULL`,
    );
    const candidates: LedgerBook[] = [];
    const planOf = new Map<number, PlannedBook>();
    for (const b of ledger) {
      // The recording now: the plan whose files are this book's links (by inode, so a recording
      // whose units were rekeyed is followed). The links' inodes come from stage 1's walk of the
      // library (`library` rows: japanese/…), else the torrent file the ledger names.
      let cur: PlannedBook | undefined;
      let twin: PlannedBook | undefined;
      for (const f of b.files) {
        const rel = b.folder.startsWith(this.L)
          ? `${b.folder.slice(this.L.length)}/${f.name}`
          : null;
        const ino =
          (rel ? (libIno.get(rel) as { ino: number } | undefined)?.ino : undefined) ??
          (inoOf.get(f.fileId) as { ino: number } | undefined)?.ino;
        if (ino !== undefined) {
          f.ino = ino;
          // Duplicates hard-linked into one file share the inode (run 70: a book took its
          // removed twin's title and genres): there the book's own torrent file speaks first.
          cur ??= shared.has(ino) ? byFile.get(f.fileId) : byIno.get(ino);
          if (shared.has(ino)) twin ??= byIno.get(ino);
        }
      }
      // A duplicate's plan stands in only where it takes nothing from the book.
      if (!cur && twin && this.onlyAdds(b, twin)) cur = twin;
      if (!cur) continue;
      planOf.set(b.id, cur);
      const prefix = cur.folder + '/';
      const differs =
        !cur.metadata.equals(b.decided) ||
        libraryFolder(cur.baseFolder) !== b.baseFolder ||
        cur.files.some((f) => !b.files.some((x) => x.name === f.dst.slice(prefix.length))) ||
        absKeptSomething(b);
      if (differs) candidates.push(b);
    }
    this.work = { runId, candidates, plans: planOf, tree: await this.deps.tree() };
    c.candidates = candidates.length;
    this.setPhase(c, 'read', ledger.length);
    c.total = candidates.length;
    return 'more';
  }

  /** The books that differ: metadata.json and inodes now, ABS's state; then the plan. */
  private async readStep(runId: number, c: ChangesProgress): Promise<'more' | 'wait'> {
    if (!this.work || this.work.runId !== runId) {
      // After a restart: plan again (nothing was written yet).
      this.setPhase(c, 'plan');
      return 'more';
    }
    const media = this.deps.media;
    if (!media) throw new Error('The library view (CLEANUP_AUDIO_MEDIA_DIR) is not mounted');
    if (this.deps.lock.calibreBusy()) {
      this.waitFor(c, 'Waiting while the Calibre cleanup uses the disk');
      return 'wait';
    }
    this.waitFor(c, null);
    const w = this.work as typeof this.work & {
      disk?: Map<number, Buffer | null>;
      inos?: Map<number, number | null>;
      abs?: Map<number, AbsBookState | null>;
    };
    w.disk ??= new Map();
    w.inos ??= new Map();
    // Each book's metadata.json, folder inode and links' inodes (read only, a slice per step).
    const slice = w.candidates.slice(c.done, c.done + SLICE);
    for (const b of slice) {
      w.disk.set(
        b.id,
        await readSmall(insideRoot(media, `${b.folder}/metadata.json`), 1024 * 1024),
      );
      const st = await lstatEntry(insideRoot(media, b.folder));
      w.inos.set(b.id, st && st.isDir ? st.ino : null);
      for (const f of b.files) {
        const fst = await lstatEntry(insideRoot(media, `${b.folder}/${f.name}`));
        if (fst?.isFile) f.ino = fst.ino;
      }
      b.folderIno = w.inos.get(b.id) ?? null;
    }
    c.done += slice.length;
    if (c.done < w.candidates.length) return 'more';
    // A book whose folder is gone (a copy taken out of the library, or removed by hand) has
    // nothing to change: a move of it would stop the run ("the folder to move is missing").
    const gone = w.candidates.filter((b) => w.inos!.get(b.id) === null);
    if (gone.length) {
      this.log(`library changes: ${gone.length} books have no folder in the library: left alone`);
      w.candidates = w.candidates.filter((b) => w.inos!.get(b.id) !== null);
      c.candidates = c.done = c.total = w.candidates.length;
    }
    // What ABS has for them (GET only), for the books whose links would be renamed.
    w.abs = await this.absStates(w.candidates, c);
    const choices = this.db.prepare(
      'SELECT field, choice FROM audio_library_choices WHERE book_id = ?',
    );
    const rels = this.db.prepare('SELECT rel_path FROM audio_files WHERE id = ?');
    const tagsOf = this.db.prepare('SELECT tags_json FROM audio_file_health WHERE file_id = ?');
    const input: LibraryPlanInput = {
      areaDirs: this.lib.liveFolders,
      fileTags: (b) => {
        const r = b.files[0]
          ? (tagsOf.get(b.files[0].fileId) as { tags_json: string | null } | undefined)
          : undefined;
        try {
          return r?.tags_json ? (JSON.parse(r.tags_json) as Record<string, string>) : null;
        } catch {
          return null;
        }
      },
      books: w.candidates,
      current: (b) => w.plans.get(b.id) ?? null,
      disk: (b) => w.disk!.get(b.id) ?? null,
      abs: (b) => w.abs!.get(b.id) ?? null,
      keep: (b) =>
        keptAsBuilt(
          b.files
            .map((f) => (rels.get(f.fileId) as { rel_path: string } | undefined)?.rel_path)
            .filter((x): x is string => !!x),
        ),
      tree: w.tree,
      choices: (b) =>
        Object.fromEntries(
          (choices.all(b.id) as { field: string; choice: string }[]).map((r) => [
            r.field,
            r.choice,
          ]),
        ),
    };
    // A name the disk has although the walk didn't list it (made since, by anyone) is taken: the
    // plan is made again around it, before anything is held or moved.
    let changes = planLibraryChanges(input);
    for (let round = 0; ; round++) {
      const sources = new Set(changes.map((ch) => (ch.folderTo ? ch.folderFrom : '')));
      const taken: string[] = [];
      for (const ch of changes)
        if (
          ch.folderTo &&
          !sources.has(ch.folderTo) &&
          (await lstatEntry(insideRoot(media, ch.folderTo)))
        )
          taken.push(ch.folderTo);
      if (!taken.length) break;
      if (round >= 20)
        throw new Error(`Library changes: ${taken[0]} is there, and no other name was found`);
      for (const t of taken) {
        w.tree.dirs.add(t);
        w.tree.bookDirs.add(t);
      }
      changes = planLibraryChanges(input);
    }
    await this.record(runId, c, changes, w.candidates, w.abs);
    // Every user's progress and bookmarks before anything changes (GET only), compared after
    // ABS's scan: nothing may be lost (B0 proved a library scan keeps them).
    c.abs.problems = [];
    const before = await this.absProgress().catch(() => null);
    if (before)
      this.db
        .prepare(`UPDATE audio_library_changes SET abs_before_json = ? WHERE run_id = ?`)
        .run(JSON.stringify(before), runId);
    this.work = null;
    // The library's own mode (WP22b: the English library's is audiobooks.libraryChangesEn).
    const a = getSettings(this.db).audiobooks;
    const own = this.lib.primary ? a.libraryChanges : (a.libraryChangesEn ?? 'analyse');
    if (c.mode === 'analyse' || own !== 'on') {
      this.setPhase(c, 'done', changes.length);
      return 'more';
    }
    const ops = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM audio_library_ops WHERE run_id = ?`)
        .get(runId) as { n: number }
    ).n;
    this.setPhase(c, ops ? 'preflight' : 'done', changes.length);
    return 'more';
  }

  /**
   * WP21g: stage 8's Preview. What the library changes would do with stage 8's values (`withPlans`)
   * for the books whose plan they change (against `withoutPlans`): each book's metadata.json now
   * (read only, waiting while Calibre uses the disk), what ABS has (GET only), then the same pure
   * planner. Nothing is recorded or written.
   */
  async dryRun(
    withPlans: PlannedBook[],
    withoutPlans: PlannedBook[],
    onProgress: (done: number, total: number, waiting: string | null) => void = () => undefined,
  ): Promise<{ changes: PlannedChange[]; books: Map<number, LedgerBook> }> {
    this.syncLedger();
    const media = this.deps.media;
    if (!media) throw new Error('The library view (CLEANUP_AUDIO_MEDIA_DIR) is not mounted');
    const inoOf = this.db.prepare('SELECT ino FROM audio_files WHERE id = ?');
    const libIno = this.db.prepare(
      `SELECT ino FROM audio_files WHERE library = '${this.lib.key}' AND root = 'library' AND rel_path = ? AND gone_at IS NULL`,
    );
    const byIno = (plans: PlannedBook[]) => {
      const m = new Map<number, PlannedBook>();
      for (const b of plans)
        for (const f of b.files) {
          const r = inoOf.get(f.fileId) as { ino: number } | undefined;
          if (r) m.set(r.ino, b);
        }
      return m;
    };
    const withIno = byIno(withPlans);
    const withoutIno = byIno(withoutPlans);
    const candidates: LedgerBook[] = [];
    const planOf = new Map<number, PlannedBook>();
    for (const b of this.ledger()) {
      let cur: PlannedBook | undefined;
      let base: PlannedBook | undefined;
      for (const f of b.files) {
        const rel = b.folder.startsWith(this.L)
          ? `${b.folder.slice(this.L.length)}/${f.name}`
          : null;
        const ino =
          (rel ? (libIno.get(rel) as { ino: number } | undefined)?.ino : undefined) ??
          (inoOf.get(f.fileId) as { ino: number } | undefined)?.ino;
        if (ino !== undefined) {
          f.ino = ino;
          cur ??= withIno.get(ino);
          base ??= withoutIno.get(ino);
        }
      }
      if (!cur || !base) continue;
      if (cur.metadata.equals(base.metadata) && cur.baseFolder === base.baseFolder) continue;
      candidates.push(b);
      planOf.set(b.id, cur);
    }
    const disk = new Map<number, Buffer | null>();
    for (let i = 0; i < candidates.length; ) {
      if (this.deps.lock.calibreBusy()) {
        onProgress(i, candidates.length, 'Waiting while the Calibre cleanup uses the disk');
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      for (const b of candidates.slice(i, i + SLICE)) {
        disk.set(
          b.id,
          await readSmall(insideRoot(media, `${b.folder}/metadata.json`), 1024 * 1024),
        );
        const st = await lstatEntry(insideRoot(media, b.folder));
        b.folderIno = st && st.isDir ? st.ino : null;
      }
      i = Math.min(candidates.length, i + SLICE);
      onProgress(i, candidates.length, null);
      await new Promise((r) => setImmediate(r));
    }
    const there = candidates.filter((b) => b.folderIno !== null);
    const abs = await this.absStates(there, this.start('analyse'));
    const choices = this.db.prepare(
      'SELECT field, choice FROM audio_library_choices WHERE book_id = ?',
    );
    const rels = this.db.prepare('SELECT rel_path FROM audio_files WHERE id = ?');
    const tagsOf = this.db.prepare('SELECT tags_json FROM audio_file_health WHERE file_id = ?');
    const changes = planLibraryChanges({
      areaDirs: this.lib.liveFolders,
      fileTags: (b) => {
        const r = b.files[0]
          ? (tagsOf.get(b.files[0].fileId) as { tags_json: string | null } | undefined)
          : undefined;
        try {
          return r?.tags_json ? (JSON.parse(r.tags_json) as Record<string, string>) : null;
        } catch {
          return null;
        }
      },
      books: there,
      current: (b) => planOf.get(b.id) ?? null,
      disk: (b) => disk.get(b.id) ?? null,
      abs: (b) => abs.get(b.id) ?? null,
      keep: (b) =>
        keptAsBuilt(
          b.files
            .map((f) => (rels.get(f.fileId) as { rel_path: string } | undefined)?.rel_path)
            .filter((x): x is string => !!x),
        ),
      tree: await this.deps.tree(),
      choices: (b) =>
        Object.fromEntries(
          (choices.all(b.id) as { field: string; choice: string }[]).map((r) => [
            r.field,
            r.choice,
          ]),
        ),
    });
    return { changes, books: new Map(candidates.map((b) => [b.id, b])) };
  }

  /** ABS's item, progress and bookmarks of the candidate books (GET only). Null per book: not asked. */
  private async absStates(
    books: LedgerBook[],
    c: ChangesProgress,
  ): Promise<Map<number, AbsBookState | null>> {
    const out = new Map<number, AbsBookState | null>();
    const client = this.absClient();
    if (!client || books.length === 0) return out;
    try {
      const lib = await this.absLibrary(client);
      if (!lib) throw new Error(`Audiobookshelf has no library on …/${this.lib.liveFolders.main}`);
      c.abs.library = lib.name;
      const items = await this.absItems(client, lib.id);
      c.abs.before = items.size;
      const users =
        (await client.get<{ users?: { id: string; username?: string }[] }>('/users'))?.users ?? [];
      const progress = new Map<
        string,
        { user: string; currentTime: number; isFinished: boolean }[]
      >();
      const marks = new Map<string, { user: string; time: number }[]>();
      for (const u of users) {
        const full = await client.get<{
          username?: string;
          mediaProgress?: {
            libraryItemId?: string;
            currentTime?: number;
            isFinished?: boolean;
            episodeId?: string | null;
          }[];
          bookmarks?: { libraryItemId?: string; time?: number }[];
        }>(`/users/${encodeURIComponent(u.id)}`);
        const name = full?.username ?? u.username ?? u.id;
        for (const m of full?.mediaProgress ?? []) {
          if (!m.libraryItemId) continue;
          const l = progress.get(m.libraryItemId) ?? [];
          l.push({
            user: name,
            currentTime: m.currentTime ?? 0,
            isFinished: m.isFinished === true,
          });
          progress.set(m.libraryItemId, l);
        }
        for (const m of full?.bookmarks ?? []) {
          if (!m.libraryItemId) continue;
          const l = marks.get(m.libraryItemId) ?? [];
          l.push({ user: name, time: m.time ?? 0 });
          marks.set(m.libraryItemId, l);
        }
      }
      // Each item under every folder above it (one pass over the items).
      const under = new Map<string, string[]>();
      for (const [r, x] of items) {
        const parts = r.split('/');
        for (let i = 1; i <= parts.length; i++) {
          const k = parts.slice(0, i).join('/');
          const l = under.get(k);
          if (l) l.push(x);
          else under.set(k, [x]);
        }
      }
      for (const b of books) {
        if (b.area !== 'main') continue;
        const rel = b.folder.slice(this.L.length);
        const id = items.get(rel) ?? null;
        // WP22b follow-up: a book whose part folders ABS reads as items of their own: their
        // listening counts as the book's (the join renames their files).
        const ids = under.get(rel) ?? [];
        const pr = ids.flatMap((x) => progress.get(x) ?? []);
        const bm = ids.flatMap((x) => marks.get(x) ?? []);
        out.set(b.id, {
          found: ids.length > 0,
          itemId: id,
          inProgress: pr.some((x) => !x.isFinished && x.currentTime > 0),
          finished: pr.some((x) => x.isFinished),
          bookmarks: bm.length,
          places: pr
            .filter((x) => !x.isFinished)
            .map((x) => ({ user: x.user, seconds: x.currentTime, file: null })),
        });
      }
    } catch (err) {
      c.abs.error = (err as Error).message;
      for (const b of books) out.set(b.id, null);
    }
    return out;
  }

  /** Every user's progress (currentTime, finished) and bookmarks per ABS item (GET only). */
  private async absProgress(): Promise<Record<
    string,
    { progress: string[]; bookmarks: string[] }
  > | null> {
    const client = this.absClient();
    if (!client) return null;
    const users =
      (await client.get<{ users?: { id: string; username?: string }[] }>('/users'))?.users ?? [];
    const out: Record<string, { progress: string[]; bookmarks: string[] }> = {};
    const at = (id: string) => (out[id] ??= { progress: [], bookmarks: [] });
    for (const u of users) {
      const full = await client.get<{
        mediaProgress?: { libraryItemId?: string; currentTime?: number; isFinished?: boolean }[];
        bookmarks?: { libraryItemId?: string; time?: number }[];
      }>(`/users/${encodeURIComponent(u.id)}`);
      for (const m of full?.mediaProgress ?? [])
        if (m.libraryItemId)
          at(m.libraryItemId).progress.push(
            `${u.id}:${Math.round(m.currentTime ?? 0)}:${m.isFinished ? 1 : 0}`,
          );
      for (const m of full?.bookmarks ?? [])
        if (m.libraryItemId)
          at(m.libraryItemId).bookmarks.push(`${u.id}:${Math.round(m.time ?? 0)}`);
    }
    for (const v of Object.values(out)) {
      v.progress.sort();
      v.bookmarks.sort();
    }
    return out;
  }

  /** Records the changes, their operations and the reader links they change. */
  private async record(
    runId: number,
    c: ChangesProgress,
    changes: PlannedChange[],
    books: LedgerBook[],
    abs: Map<number, AbsBookState | null> = new Map(),
  ): Promise<void> {
    const db = this.db;
    const byId = new Map(books.map((b) => [b.id, b]));
    const reader = this.deps.reader();
    const now = this.now();
    const counts = emptyCounts();
    // The reader-written files that get their original name (read only).
    const readerFiles = await this.readerFiles(c);
    // Your "Use the new copy" choices, and each one's item in Audiobookshelf (GET only).
    const analysis = stageIds(db, this.lib).ids?.s3;
    const planned = analysis ? planSwaps(db, this.lib, analysis) : { swaps: [], refused: [] };
    const sidecar = this.deps.sidecarVersion().version;
    const tooOld = !versionAtLeast(sidecar, SWAP_SIDECAR_VERSION);
    const itemOf = new Map<number, string>();
    const client = planned.swaps.length ? this.absClient() : null;
    const absLib = client ? await this.absLibrary(client).catch(() => null) : null;
    if (client && absLib) {
      const items = await this.absItems(client, absLib.id).catch(() => new Map<string, string>());
      for (const w of planned.swaps) {
        const item = items.get(w.folder.slice(this.L.length));
        if (item) itemOf.set(w.bookId, item);
      }
    }
    db.transaction(() => {
      db.prepare('DELETE FROM audio_library_changes WHERE run_id = ?').run(runId);
      db.prepare('DELETE FROM audio_library_ops WHERE run_id = ?').run(runId);
      db.prepare('DELETE FROM audio_library_links WHERE run_id = ?').run(runId);
      const putChange = db.prepare(
        `INSERT INTO audio_library_changes (run_id, book_id, state, folder_from, folder_to, base_to, fields_json, user_fields_json,
           conflicts_json, renames_json, renames_held, reviews_json, skipped, metadata_new, decided_new, metadata_sha_read, abs_item_id, created_at,
           metadata_read, abs_kept_json, abs_set_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      let seq = 0;
      const putOp = db.prepare(
        `INSERT INTO audio_library_ops (run_id, change_id, seq, kind, book, src_rel, dst, size, mtime_ms, dev, ino, bytes, sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const moves: { from: string; to: string; ino: number; change: number }[] = [];
      for (const ch of changes) {
        const b = byId.get(ch.bookId)!;
        const applies =
          ch.skipped === null &&
          (ch.metadataNew !== null ||
            ch.folderTo !== null ||
            (ch.renames.length > 0 && !ch.renamesHeld));
        const state = ch.skipped ? 'skipped' : applies ? 'planned' : 'review';
        const id = Number(
          putChange.run(
            runId,
            ch.bookId,
            state,
            ch.folderFrom,
            ch.folderTo,
            ch.baseTo,
            JSON.stringify(ch.fields),
            JSON.stringify(ch.userFields),
            JSON.stringify(ch.conflicts),
            JSON.stringify(ch.renames),
            ch.renamesHeld ? 1 : 0,
            JSON.stringify(ch.reviews),
            ch.skipped,
            ch.metadataNew,
            ch.decidedNew,
            ch.metadataShaRead,
            abs.get(ch.bookId)?.itemId ?? null,
            now,
            ch.metadataNew ? ch.metadataRead : null,
            JSON.stringify(ch.absKept),
            JSON.stringify(ch.absSet),
          ).lastInsertRowid,
        );
        if (ch.skipped) {
          counts.kept++;
          continue;
        }
        counts.changes++;
        counts.reviews += ch.reviews.length ? 1 : 0;
        counts.userFields += ch.userFields.length;
        counts.absKept = (counts.absKept ?? 0) + ch.absKept.length;
        if (!ch.renamesHeld)
          for (const r of ch.renames) {
            putOp.run(
              runId,
              id,
              ++seq,
              'rename_file',
              ch.folderFrom,
              r.from,
              r.to,
              null,
              null,
              null,
              r.ino,
              null,
              null,
            );
            counts.renames++;
          }
        else counts.renamesHeld += ch.renames.length;
        if (ch.metadataNew) {
          putOp.run(
            runId,
            id,
            ++seq,
            'replace_metadata',
            ch.folderFrom,
            null,
            `${ch.folderFrom}/metadata.json`,
            null,
            null,
            null,
            null,
            ch.metadataNew,
            ch.metadataShaRead,
          );
          counts.metadata++;
        }
        if (ch.folderTo && b.folderIno)
          moves.push({ from: ch.folderFrom, to: ch.folderTo, ino: b.folderIno, change: id });
        else if (ch.folderTo) {
          const reviews = [
            ...ch.reviews,
            {
              kind: 'abs_unknown',
              text: `Its folder could not be read: it stays at ${ch.folderFrom} for now`,
            },
          ];
          db.prepare(
            `UPDATE audio_library_changes SET reviews_json = ?, folder_to = NULL WHERE id = ?`,
          ).run(JSON.stringify(reviews), id);
        }
      }
      const changeOf = new Map(moves.map((m) => [m.from, m.change]));
      for (const m of orderMoves(moves)) {
        putOp.run(
          runId,
          changeOf.get(m.from) ?? null,
          ++seq,
          'move_book',
          null,
          m.from,
          m.to,
          null,
          null,
          null,
          m.ino,
          null,
          null,
        );
      }
      counts.moves = moves.length;
      const targets = moves.map((m) => m.to);
      for (const d of leftBehind(moves)) {
        if (targets.some((t) => t === d || t.startsWith(d + '/'))) continue;
        putOp.run(runId, null, ++seq, 'rmdir', null, null, d, null, null, null, null, null, null);
        counts.rmdirs++;
      }
      for (const f of readerFiles.ready) {
        putOp.run(
          runId,
          null,
          ++seq,
          'reader_link',
          null,
          f.rel,
          f.dst,
          f.size,
          f.mtimeMs,
          f.dev,
          f.ino,
          null,
          null,
        );
        counts.readerFiles++;
      }
      counts.readerWaiting = readerFiles.waiting;
      // Your "Use the new copy" choices: the old files' library names go, the download's come in.
      const changed = new Set(changes.filter((ch) => !ch.skipped).map((ch) => ch.bookId));
      // Why a choice waits is kept with its question, shown on the page.
      const why = db.prepare(
        `UPDATE audio_arrival_reviews SET detail_json = json_set(detail_json, '$.waits', ?) WHERE id = ?`,
      );
      for (const r of planned.refused) why.run(r.why, r.reviewId);
      const swaps: typeof planned.swaps = [];
      for (const w of planned.swaps) {
        const wait = tooOld
          ? `Waiting for the linking sidecar ${SWAP_SIDECAR_VERSION} or newer`
          : changed.has(w.bookId)
            ? 'Its details change first; the new copy follows in the next run'
            : null;
        why.run(wait, w.reviewId);
        if (!wait) swaps.push(w);
      }
      for (const w of swaps) {
        const note: SwapNote = { kind: 'swap', text: 'Your choice: the new copy', ...w };
        const id = Number(
          putChange.run(
            runId,
            w.bookId,
            'planned',
            w.folder,
            null,
            null,
            '[]',
            '[]',
            '[]',
            '[]',
            0,
            JSON.stringify([note]),
            null,
            null,
            null,
            null,
            itemOf.get(w.bookId) ?? null,
            now,
            null,
            '[]',
            '[]',
          ).lastInsertRowid,
        );
        for (const [kind, files] of [
          ['swap_out', w.out],
          ['swap_in', w.in],
        ] as const)
          for (const f of files)
            putOp.run(
              runId,
              id,
              ++seq,
              kind,
              w.folder,
              f.rel,
              f.name,
              f.size,
              f.mtimeMs,
              f.dev,
              f.ino,
              null,
              null,
            );
        counts.changes++;
      }
      // The reader's links these moves, renames and swaps change.
      if (reader) {
        const links = reader.db
          .prepare(
            `SELECT * FROM audio_links WHERE state = 'linked' AND folder_rel_path IS NOT NULL`,
          )
          .all() as {
          user_id: string;
          book_id: string;
          folder_rel_path: string;
          file_name: string | null;
        }[];
        const putLink = db.prepare(
          `INSERT INTO audio_library_links (run_id, user_id, book_id, old_folder, old_file, new_folder, new_file, status, playable_before)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'planned', ?)`,
        );
        // A link to a swapped file follows to the one new file.
        for (const w of swaps)
          for (const l of links) {
            if (l.folder_rel_path !== w.folder || !w.out.some((f) => f.name === l.file_name))
              continue;
            const link = getLink(reader.db, l.user_id, l.book_id);
            putLink.run(
              runId,
              l.user_id,
              l.book_id,
              l.folder_rel_path,
              l.file_name,
              w.folder,
              w.in[0].name,
              link && resolveLink(reader.db, link).playable ? 1 : 0,
            );
            counts.links++;
          }
        for (const ch of changes) {
          if (ch.skipped) continue;
          const to = ch.folderTo ?? ch.folderFrom;
          const renames = ch.renamesHeld ? [] : ch.renames;
          if (to === ch.folderFrom && renames.length === 0) continue;
          for (const l of links) {
            const inside =
              l.folder_rel_path === ch.folderFrom ||
              l.folder_rel_path.startsWith(ch.folderFrom + '/');
            if (!inside) continue;
            const sub = l.folder_rel_path.slice(ch.folderFrom.length);
            const fileRel = l.file_name ? `${sub ? sub.slice(1) + '/' : ''}${l.file_name}` : null;
            const r = fileRel ? renames.find((x) => x.from === fileRel) : undefined;
            const newFile = r ? r.to.split('/').pop()! : l.file_name;
            const newFolder =
              to + (r && r.to.includes('/') ? '/' + r.to.split('/').slice(0, -1).join('/') : sub);
            if (newFolder === l.folder_rel_path && newFile === l.file_name) continue;
            const link = getLink(reader.db, l.user_id, l.book_id);
            const before = link ? resolveLink(reader.db, link).playable : false;
            putLink.run(
              runId,
              l.user_id,
              l.book_id,
              l.folder_rel_path,
              l.file_name,
              newFolder,
              newFile,
              before ? 1 : 0,
            );
            counts.links++;
          }
        }
      }
    })();
    c.counts = counts;
  }

  /**
   * Files the reader wrote in japanese-generated/ and japanese-merged/ with no other name (link
   * count 1), settled (unchanged for the settle minutes) and not being written (audio_writes):
   * ready to get their original name under the torrents' AI/ or _merged/.
   */
  private async readerFiles(c: ChangesProgress): Promise<{
    ready: { rel: string; dst: string; size: number; mtimeMs: number; dev: number; ino: number }[];
    waiting: number;
  }> {
    const media = this.deps.media;
    const out: {
      rel: string;
      dst: string;
      size: number;
      mtimeMs: number;
      dev: number;
      ino: number;
    }[] = [];
    let waiting = 0;
    if (!media) return { ready: out, waiting };
    const settle = getSettings(this.db).audiobooks.arrivalsSettleMinutes * 60_000;
    const reader = this.deps.reader();
    const writing = new Set<string>();
    if (reader)
      for (const r of reader.db
        .prepare(
          `SELECT temp_rel_path, final_rel_path FROM audio_writes WHERE state IN ('reserving', 'writing', 'published')`,
        )
        .all() as { temp_rel_path: string | null; final_rel_path: string | null }[]) {
        if (r.final_rel_path) writing.add(r.final_rel_path);
        if (r.temp_rel_path) writing.add(r.temp_rel_path);
      }
    const now = this.now();
    // The reader's own record of the files it wrote (never our own files there: the AI books'
    // links and their metadata.json). Over SMB every file shows link count 1; the server reads
    // through the disk's own mount, where a file with another name shows 2.
    const written = reader
      ? (
          reader.db
            .prepare(
              `SELECT DISTINCT final_rel_path AS rel FROM audio_writes WHERE state = 'done' AND final_rel_path IS NOT NULL`,
            )
            .all() as { rel: string }[]
        ).map((r) => r.rel)
      : [];
    for (const rel of written) {
      const parts = rel.split('/');
      const root = parts[0];
      const name = parts[parts.length - 1];
      if (!this.READER_ROOTS[root] || parts.length < 2) continue;
      if (name.startsWith('.') || ABS_OR_OURS.test(name)) continue;
      const s = await lstatEntry(insideRoot(media, rel));
      if (!s || !s.isFile || s.nlink !== 1) continue;
      if (writing.has(rel) || now - s.mtimeMs < settle) {
        waiting++;
        continue;
      }
      out.push({
        rel,
        dst: `${this.READER_ROOTS[root]}/${parts.slice(1).join('/')}`,
        size: s.size,
        mtimeMs: Math.floor(s.mtimeMs),
        dev: s.dev,
        ino: s.ino,
      });
    }
    void c;
    return { ready: out, waiting };
  }

  private preflightStep(runId: number, c: ChangesProgress): 'more' | 'wait' | { pause: string } {
    const left = this.db
      .prepare(`SELECT COUNT(*) AS n FROM audio_library_ops WHERE run_id = ? AND preflight IS NULL`)
      .get(runId) as { n: number };
    c.total = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM audio_library_ops WHERE run_id = ?`)
        .get(runId) as { n: number }
    ).n;
    c.done = c.total - left.n;
    if (left.n > 0) {
      this.waitFor(
        c,
        this.sidecarReady() ? null : `Waiting for the linking sidecar ${this.sidecarMin} or newer`,
      );
      return 'wait';
    }
    const problems = (
      this.db
        .prepare(
          `SELECT preflight FROM audio_library_ops WHERE run_id = ? AND preflight <> 'ok' ORDER BY seq LIMIT 20`,
        )
        .all(runId) as { preflight: string }[]
    ).map((r) => r.preflight);
    c.preflightProblems = problems;
    if (problems.length) {
      this.db.prepare(`UPDATE audio_library_ops SET preflight = NULL WHERE run_id = ?`).run(runId);
      return {
        pause: `Library changes: the sidecar can't make ${problems.length} change(s): ${problems[0]}`,
      };
    }
    const moves = this.needsHold(runId);
    this.setPhase(c, moves ? 'hold' : 'apply', c.total);
    return 'more';
  }

  private needsHold(runId: number): boolean {
    return (
      (
        this.db
          .prepare(
            `SELECT COUNT(*) AS n FROM audio_library_ops WHERE run_id = ? AND kind IN ('move_book', 'rename_file', 'swap_out')`,
          )
          .get(runId) as { n: number }
      ).n > 0
    );
  }

  private async holdStep(runId: number, c: ChangesProgress): Promise<'more' | 'wait'> {
    const reader = this.deps.reader();
    if (!reader) {
      this.waitFor(c, "Waiting for the reader's audiobook services");
      return 'wait';
    }
    if (!reader.held('switch')) {
      const busy = reader.busy();
      if (busy.length) {
        this.waitFor(c, `Waiting for the reader: ${busy[0]}`);
        return 'wait';
      }
      reader.setHold('switch', true);
    }
    this.waitFor(c, 'Waiting for the reader’s scan to finish');
    await reader.scanIdle();
    this.waitFor(c, null);
    this.setPhase(c, 'snapshot');
    void runId;
    return 'more';
  }

  private async snapshotStep(runId: number, c: ChangesProgress): Promise<'more'> {
    const links = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM audio_library_links WHERE run_id = ?`)
        .get(runId) as { n: number }
    ).n;
    const reader = this.deps.reader();
    if (links > 0 && reader && !c.snapshot) c.snapshot = await reader.snapshot('library-changes');
    this.setPhase(c, 'apply', links);
    return 'more';
  }

  private sidecarReady(): boolean {
    const s = this.deps.sidecarVersion();
    return (
      !!s.lastSeen && this.now() - s.lastSeen < 90_000 && versionAtLeast(s.version, this.sidecarMin)
    );
  }

  /**
   * A run asked to stop leaves these changes out while none was made: the sidecar was never given
   * one (its preflight only reads). Once one was, or a stopped run is being put back, they finish.
   */
  canLeaveOut(runId: number, c: ChangesProgress): boolean {
    if (c.undone || !BEFORE_CHANGES.has(c.phase)) return false;
    return (
      this.db
        .prepare(
          `SELECT 1 FROM audio_library_batches WHERE run_id = ? AND kind = 'library' LIMIT 1`,
        )
        .get(runId) === undefined
    );
  }

  /** Left out: the reader is let go when these changes had asked it to wait. */
  leaveOut(c: ChangesProgress): void {
    this.giveBack();
    if (c.phase === 'hold' || c.phase === 'snapshot' || c.phase === 'apply') this.letReaderGo();
  }

  private letReaderGo(): void {
    const reader = this.deps.reader();
    if (!reader?.held('switch')) return;
    reader.setHold('switch', false);
    reader.wakeScan();
    reader.resumeMerges();
  }

  private inFlight(now = this.now()): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM audio_library_batches WHERE state = 'claimed' AND lease_until >= ? LIMIT 1`,
        )
        .get(now) !== undefined
    );
  }

  private expireLeases(now = this.now()): void {
    for (const b of this.db
      .prepare(`SELECT id FROM audio_library_batches WHERE state = 'claimed' AND lease_until < ?`)
      .all(now) as { id: number }[]) {
      this.db.transaction(() => {
        this.db
          .prepare(`UPDATE audio_library_batches SET state = 'expired' WHERE id = ?`)
          .run(b.id);
        this.db
          .prepare(
            `UPDATE audio_library_ops SET state = 'planned', batch_id = NULL WHERE batch_id = ? AND state = 'claimed'`,
          )
          .run(b.id);
      })();
    }
  }

  private async applyStep(
    runId: number,
    c: ChangesProgress,
    stop: () => boolean,
  ): Promise<'more' | 'wait' | { pause: string }> {
    this.expireLeases();
    const counts = this.db
      .prepare(`SELECT state, COUNT(*) AS n FROM audio_library_ops WHERE run_id = ? GROUP BY state`)
      .all(runId) as { state: string; n: number }[];
    const n = (s: string) => counts.find((x) => x.state === s)?.n ?? 0;
    c.total = counts.reduce((t, x) => t + x.n, 0);
    c.done = n('done');
    c.apply.total = c.total;
    c.apply.done = c.done;
    c.apply.failed = n('failed');
    if (n('failed') > 0) {
      const f = this.db
        .prepare(
          `SELECT result_json FROM audio_library_ops WHERE run_id = ? AND state = 'failed' ORDER BY seq LIMIT 1`,
        )
        .get(runId) as { result_json: string | null };
      this.giveBack();
      return {
        pause: `Library changes: a change failed: ${(f.result_json ?? '').slice(0, 300)} (Continue tries it again)`,
      };
    }
    if (n('planned') === 0 && n('claimed') === 0) {
      this.giveBack();
      this.setPhase(c, 'remap', c.done);
      return 'more';
    }
    if (!this.sidecarReady()) {
      this.waitFor(c, `Waiting for the linking sidecar ${this.sidecarMin} or newer`);
      return 'wait';
    }
    // The disk lock in turns (Calibre first).
    const lock = this.deps.lock;
    if (lock.holds(this.OWNER) && lock.shouldYield(this.OWNER) && !this.inFlight()) {
      lock.release(this.OWNER);
      this.handing = false;
      c.apply.yields++;
    }
    if (!lock.holds(this.OWNER)) {
      this.waitFor(c, 'Waiting for the disk (Calibre first)');
      const t = this.now();
      const got = await Promise.race([
        lock.acquire(this.OWNER, 'audio', stop),
        new Promise<boolean>((r) => setTimeout(() => r(false), HOLD_MS)),
      ]);
      c.apply.lockWaitMs += this.now() - t;
      if (!got && !lock.holds(this.OWNER)) return 'wait';
    }
    this.waitFor(c, null);
    this.handing = lock.holds(this.OWNER) && !lock.shouldYield(this.OWNER);
    return 'wait';
  }

  giveBack(): void {
    this.handing = false;
    if (this.deps.lock.holds(this.OWNER) && !this.inFlight()) this.deps.lock.release(this.OWNER);
  }

  private remapStep(runId: number, c: ChangesProgress): 'more' {
    const reader = this.deps.reader();
    const links = this.db
      .prepare(`SELECT * FROM audio_library_links WHERE run_id = ? AND status = 'planned'`)
      .all(runId) as {
      id: number;
      user_id: string;
      book_id: string;
      old_folder: string;
      old_file: string | null;
      new_folder: string;
      new_file: string | null;
    }[];
    if (links.length && reader) {
      const upd = reader.db.prepare(
        `UPDATE audio_links SET folder_rel_path = ?, file_name = ? WHERE user_id = ? AND book_id = ? AND folder_rel_path IS ? AND file_name IS ?`,
      );
      const now = reader.db.prepare(
        `SELECT folder_rel_path, file_name FROM audio_links WHERE user_id = ? AND book_id = ?`,
      );
      reader.db.transaction(() => {
        for (const l of links) {
          if (
            upd.run(l.new_folder, l.new_file, l.user_id, l.book_id, l.old_folder, l.old_file)
              .changes === 0
          ) {
            const r = now.get(l.user_id, l.book_id) as
              | { folder_rel_path: string | null; file_name: string | null }
              | undefined;
            if (!r || r.folder_rel_path !== l.new_folder || r.file_name !== l.new_file)
              throw new Error(
                `The reader's link of book ${l.book_id} changed during the library changes`,
              );
          }
        }
      })();
      this.db
        .prepare(
          `UPDATE audio_library_links SET status = 'remapped' WHERE run_id = ? AND status = 'planned'`,
        )
        .run(runId);
    }
    c.remap = { changed: links.length, resolveBefore: 0, resolveAfter: 0 };
    // Without a move or rename there is no hold and no rescan, but the ledger is still updated
    // (release) before ABS's scan: a run that only wrote metadata.json skipped both before
    // (found 2026-11-21, item 6).
    this.setPhase(c, this.needsHold(runId) ? 'rescan' : 'release', links.length);
    return 'more';
  }

  private async rescanStep(runId: number, c: ChangesProgress): Promise<'more'> {
    const reader = this.deps.reader();
    if (reader?.held('switch')) await reader.scanForSwitch();
    // Every remapped link resolves now (a link that played before still plays).
    if (reader) {
      const rows = this.db
        .prepare(
          `SELECT user_id, book_id, playable_before FROM audio_library_links WHERE run_id = ?`,
        )
        .all(runId) as { user_id: string; book_id: string; playable_before: number }[];
      let ok = 0;
      for (const r of rows) {
        const l = getLink(reader.db, r.user_id, r.book_id);
        if (l && resolveLink(reader.db, l).playable) ok++;
      }
      c.remap = {
        changed: rows.length,
        resolveBefore: rows.filter((r) => r.playable_before).length,
        resolveAfter: ok,
      };
      if (ok < c.remap.resolveBefore)
        throw new Error(
          `${c.remap.resolveBefore - ok} reader link(s) no longer play after the changes`,
        );
    }
    this.setPhase(c, 'release');
    return 'more';
  }

  private releaseStep(runId: number, c: ChangesProgress): 'more' {
    this.letReaderGo();
    this.updateLedger(runId);
    this.setPhase(c, 'abs_scan');
    return 'more';
  }

  /** The ledger after the run: folders, link names and the metadata.json written. */
  private updateLedger(runId: number): void {
    const db = this.db;
    const now = this.now();
    const choiceOf = db.prepare(
      'SELECT choice FROM audio_library_choices WHERE book_id = ? AND field = ?',
    );
    const own = db.prepare(
      `INSERT INTO audio_library_owners (book_id, field, since, run_id, evidence) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (book_id, field) DO NOTHING`,
    );
    const disown = db.prepare('DELETE FROM audio_library_owners WHERE book_id = ? AND field = ?');
    const unchoose = db.prepare(
      'DELETE FROM audio_library_choices WHERE book_id = ? AND field = ?',
    );
    for (const ch of db
      .prepare(
        `SELECT id, book_id, folder_to, base_to, renames_json, renames_held, metadata_new, decided_new,
                metadata_read, fields_json, user_fields_json, reviews_json FROM audio_library_changes WHERE run_id = ? AND state = 'planned'`,
      )
      .all(runId) as {
      id: number;
      book_id: number;
      folder_to: string | null;
      base_to: string | null;
      renames_json: string;
      renames_held: number;
      metadata_new: Buffer | null;
      decided_new: Buffer | null;
      metadata_read: Buffer | null;
      fields_json: string;
      user_fields_json: string;
      reviews_json: string;
    }[]) {
      const open = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM audio_library_ops WHERE change_id = ? AND state <> 'done'`,
          )
          .get(ch.id) as { n: number }
      ).n;
      if (open) continue;
      const b = db
        .prepare(
          'SELECT folder, base_folder, files_json, metadata FROM audio_library_books WHERE id = ?',
        )
        .get(ch.book_id) as {
        folder: string;
        base_folder: string;
        files_json: string;
        metadata: Buffer;
      };
      let files = JSON.parse(b.files_json) as { fileId: number; name: string }[];
      const swap = swapNote(ch.reviews_json);
      if (swap) {
        files = swap.in.map((f) => ({ fileId: f.fileId, name: f.name }));
        // Swapped: the question is answered, and offers to put the old copy back. Put back:
        // it is the library's copy you kept.
        db.prepare(
          swap.back
            ? `UPDATE audio_arrival_reviews SET decision = 'keep_current', resolved_at = NULL,
                 detail_json = json_remove(detail_json, '$.swapped', '$.waits') WHERE id = ?`
            : `UPDATE audio_arrival_reviews SET resolved_at = ${Math.trunc(now)},
                 detail_json = json_set(json_remove(detail_json, '$.waits'), '$.swapped', ${Math.trunc(now)}) WHERE id = ?`,
        ).run(swap.reviewId);
      }
      if (!ch.renames_held)
        for (const r of JSON.parse(ch.renames_json) as { from: string; to: string }[]) {
          const f = files.find((x) => x.name === r.from);
          if (f) f.name = r.to;
        }
      db.prepare(
        `UPDATE audio_library_books SET folder = ?, base_folder = ?, files_json = ?, metadata = ?, decided = COALESCE(?, decided), updated_at = ? WHERE id = ?`,
      ).run(
        ch.folder_to ?? b.folder,
        ch.base_to ?? b.base_folder,
        JSON.stringify(files),
        ch.metadata_new ?? b.metadata,
        ch.decided_new,
        now,
        ch.book_id,
      );
      if (ch.metadata_new) {
        // When we wrote and the file before it (item 6); what ABS makes of it is proven again by
        // the next run's seen step (its scan of this write is the evidence).
        const at = (
          db
            .prepare(
              `SELECT MAX(done_at) AS t FROM audio_library_ops WHERE change_id = ? AND kind = 'replace_metadata'`,
            )
            .get(ch.id) as { t: number | null }
        ).t;
        db.prepare(
          `UPDATE audio_library_books SET written_at = ?, written_run = ?, before = ?, seen = NULL, seen_at = NULL,
             seen_state = NULL, seen_detail = NULL WHERE id = ?`,
        ).run(at ?? now, runId, ch.metadata_read, ch.book_id);
        // Your fields, kept by this write, stay yours at every later write (a field once yours is
        // never taken back: the ledger alone would read it as ours next time).
        for (const f of JSON.parse(ch.user_fields_json) as string[]) {
          const chose = (choiceOf.get(ch.book_id, f) as { choice: string } | undefined)?.choice;
          own.run(
            ch.book_id,
            f,
            now,
            runId,
            chose === 'mine'
              ? 'You chose to keep this value in Audiobookshelf'
              : 'Its metadata.json value differed from what the cleanup wrote, with no sign that Audiobookshelf changed it',
          );
        }
        // A field you gave back to the cleanup ("Use the cleanup's") is ours again; the choice is
        // spent, so a later edit of yours counts as yours again.
        for (const f of JSON.parse(ch.fields_json) as { field: string }[])
          if (
            (choiceOf.get(ch.book_id, f.field) as { choice: string } | undefined)?.choice === 'ours'
          ) {
            disown.run(ch.book_id, f.field);
            unchoose.run(ch.book_id, f.field);
          }
      }
      db.prepare(`UPDATE audio_library_changes SET state = 'applied' WHERE id = ?`).run(ch.id);
    }
    db.prepare(
      `UPDATE audio_library_reader_files SET state = 'linked', linked_at = ? WHERE rel IN (SELECT src_rel FROM audio_library_ops WHERE run_id = ? AND kind = 'reader_link' AND state = 'done')`,
    ).run(now, runId);
  }

  private absClient(): AbsClient | null {
    const a = this.deps.abs();
    return a ? new AbsClient({ ...a, fetchImpl: this.deps.fetchImpl }) : null;
  }

  private async absLibrary(client: AbsClient): Promise<{ id: string; name: string } | null> {
    const libs =
      (
        await client.get<{
          libraries?: { id: string; name?: string; folders?: { fullPath?: string }[] }[];
        }>('/libraries')
      )?.libraries ?? [];
    const root = getSettings(this.db).audiobooks.absMediaFolder;
    const want = `${root === '/' ? '' : root}/${this.lib.liveFolders.main}`;
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
    const l = libs.find((x) => (x.folders ?? []).some((f) => norm(f.fullPath ?? '') === want));
    return l ? { id: l.id, name: l.name ?? l.id } : null;
  }

  /** relPath -> item id of every item of the library (paged, minified). */
  private async absItems(client: AbsClient, libraryId: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (let page = 0; page < 1000; page++) {
      const r = await client.get<{ results?: { id: string; relPath?: string }[]; total?: number }>(
        `/libraries/${encodeURIComponent(libraryId)}/items?limit=500&page=${page}&minified=1`,
      );
      const rs = r?.results ?? [];
      for (const it of rs) if (it.relPath) out.set(it.relPath.replace(/\\/g, '/'), it.id);
      if (rs.length < 500) break;
    }
    return out;
  }

  private async absScanStep(runId: number, c: ChangesProgress): Promise<'more'> {
    const applied = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM audio_library_changes WHERE run_id = ? AND state = 'applied' AND folder_from LIKE '${this.lib.liveFolders.main}/%'`,
        )
        .get(runId) as { n: number }
    ).n;
    const a = this.deps.abs();
    // After an undo Audiobookshelf looks again too: it may have read the half-done state.
    const look = applied > 0 || !!c.undone;
    if (!look || !a) {
      if (look && !a)
        c.abs.error =
          'Audiobookshelf is not set up (address and API key): scan the library in ABS once';
      this.setPhase(c, 'done');
      return 'more';
    }
    const client = this.absClient()!;
    const lib = await this.absLibrary(client);
    if (!lib) {
      c.abs.error = `Audiobookshelf has no library on …/${this.lib.liveFolders.main}`;
      this.setPhase(c, 'done');
      return 'more';
    }
    await new AbsLibraryScan({ ...a, fetchImpl: this.deps.fetchImpl }).scan(lib.id);
    c.abs.scannedAt = this.now();
    this.setPhase(c, 'abs_verify', applied);
    return 'more';
  }

  /** Every changed book in ABS: the same item at its new folder, progress and bookmarks kept. */
  private async absVerifyStep(runId: number, c: ChangesProgress): Promise<'more' | 'wait'> {
    const client = this.absClient();
    if (!client) {
      this.setPhase(c, 'done');
      return 'more';
    }
    const lib = await this.absLibrary(client);
    if (!lib) {
      this.setPhase(c, 'done');
      return 'more';
    }
    const items = await this.absItems(client, lib.id);
    const rows = this.db
      .prepare(
        `SELECT id, folder_from, folder_to, abs_item_id, abs_before_json FROM audio_library_changes WHERE run_id = ? AND state = 'applied' AND folder_from LIKE '${this.lib.liveFolders.main}/%'`,
      )
      .all(runId) as {
      id: number;
      folder_from: string;
      folder_to: string | null;
      abs_item_id: string | null;
      abs_before_json: string | null;
    }[];
    let ok = 0;
    const problems: string[] = [];
    for (const r of rows) {
      const rel = (r.folder_to ?? r.folder_from).slice(this.L.length);
      const id = items.get(rel);
      if (!id) continue;
      if (r.abs_item_id && id !== r.abs_item_id)
        problems.push(
          `${rel}: Audiobookshelf shows it as a new item (${id}, was ${r.abs_item_id})`,
        );
      ok++;
    }
    c.total = rows.length;
    c.done = ok;
    const waited = this.now() - (c.abs.scannedAt ?? this.now());
    const limit = getSettings(this.db).audiobooks.arrivalsAbsWaitMinutes * 60_000;
    if (ok < rows.length && waited < limit) {
      this.waitFor(
        c,
        `Waiting for Audiobookshelf's scan (${ok} of ${rows.length} changed books seen)`,
      );
      await new Promise((r) => setTimeout(r, 5000));
      return 'wait';
    }
    this.waitFor(c, null);
    // The fields a change emptied: ABS keeps its own value when its metadata file has an empty
    // one (found at stop B1), so they are cleared through its edit call, never a field you
    // edited, then read back.
    const a = this.deps.abs();
    if (a) {
      const clearer = new AbsClearFields({ ...a, fetchImpl: this.deps.fetchImpl });
      const fieldsOf = this.db.prepare(
        'SELECT fields_json, user_fields_json FROM audio_library_changes WHERE id = ?',
      );
      const empty = (v: unknown) =>
        v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
      for (const r of rows) {
        const id = items.get((r.folder_to ?? r.folder_from).slice(this.L.length));
        if (!id) continue;
        const f = fieldsOf.get(r.id) as { fields_json: string; user_fields_json: string };
        const mine = new Set(JSON.parse(f.user_fields_json) as string[]);
        const emptied = (JSON.parse(f.fields_json) as { field: string; to: unknown }[]).filter(
          (x) => empty(x.to) && !mine.has(x.field),
        );
        const fields = emptied
          .map((x) => x.field)
          .filter((x): x is Clearable => (CLEARABLE as readonly string[]).includes(x));
        const tags = emptied.some((x) => x.field === 'tags');
        if (!fields.length && !tags) continue;
        try {
          await clearer.clear(id, fields, tags);
          c.abs.cleared = (c.abs.cleared ?? 0) + 1;
          const now = await client.get<{
            media?: { metadata?: Record<string, unknown>; tags?: unknown[] };
          }>(`/items/${encodeURIComponent(id)}`);
          const m = now?.media?.metadata ?? {};
          const left = fields.filter((x) => !empty(m[x]));
          if (left.length || (tags && !empty(now?.media?.tags)))
            problems.push(
              `${r.folder_to ?? r.folder_from}: Audiobookshelf still shows ${[...left, ...(tags && !empty(now?.media?.tags) ? ['tags'] : [])].join(', ')}`,
            );
        } catch (err) {
          problems.push(`${r.folder_to ?? r.folder_from}: ${(err as Error).message}`);
        }
      }
      // The fields where ABS kept an older value and you chose the cleanup's (item 6): set
      // through its edit call to the values just written, then read back.
      const setter = new AbsSetFields({ ...a, fetchImpl: this.deps.fetchImpl });
      const setOf = this.db.prepare(
        'SELECT abs_set_json, metadata_new FROM audio_library_changes WHERE id = ?',
      );
      for (const r of rows) {
        const id = items.get((r.folder_to ?? r.folder_from).slice(this.L.length));
        const s = setOf.get(r.id) as { abs_set_json: string; metadata_new: Buffer | null };
        const fields = (JSON.parse(s.abs_set_json) as string[]).filter((x): x is Settable =>
          (SETTABLE as readonly string[]).includes(x),
        );
        if (!id || !fields.length || !s.metadata_new) continue;
        try {
          await setter.set(id, s.metadata_new, fields);
          c.abs.set = (c.abs.set ?? 0) + 1;
          const now = await client.get<{
            media?: { metadata?: Record<string, unknown>; tags?: unknown[] };
          }>(`/items/${encodeURIComponent(id)}`);
          const shown = absShown(now?.media?.metadata ?? {}, now?.media?.tags ?? []);
          const want = JSON.parse(s.metadata_new.toString('utf8')) as Record<string, unknown>;
          const off = fields.filter((f) => !sameValue(f, shown[f], want[f]));
          if (off.length)
            problems.push(
              `${r.folder_to ?? r.folder_from}: Audiobookshelf still shows another ${off.join(', ')}`,
            );
        } catch (err) {
          problems.push(`${r.folder_to ?? r.folder_from}: ${(err as Error).message}`);
        }
      }
    }
    // Progress and bookmarks of every changed book's item as before the changes.
    const before = rows[0]?.abs_before_json
      ? (JSON.parse(rows[0].abs_before_json) as Record<
          string,
          { progress: string[]; bookmarks: string[] }
        >)
      : null;
    const after = before ? await this.absProgress().catch(() => null) : null;
    if (before && after)
      for (const r of rows) {
        if (!r.abs_item_id) continue;
        const b = before[r.abs_item_id] ?? { progress: [], bookmarks: [] };
        const a = after[r.abs_item_id] ?? { progress: [], bookmarks: [] };
        if (JSON.stringify(b) !== JSON.stringify(a))
          problems.push(
            `${r.folder_to ?? r.folder_from}: progress or bookmarks differ in Audiobookshelf after the scan`,
          );
      }
    c.abs.problems = problems;
    c.abs.after = items.size;
    c.abs.verified = ok;
    c.abs.notYet = rows.length - ok;
    this.setPhase(c, 'done', rows.length);
    return 'more';
  }

  // ---- the sidecar's batches ---------------------------------------------------------------------

  claim(runId: number, c: ChangesProgress): LibraryBatch | null {
    this.expireLeases();
    if (!this.sidecarReady() || this.inFlight()) return null;
    const s = getSettings(this.db).audiobooks;
    const pre = c.phase === 'preflight';
    if (!pre && !(c.phase === 'apply' && this.handing)) return null;
    const ops = this.db
      .prepare(
        pre
          ? `SELECT * FROM audio_library_ops WHERE run_id = ? AND preflight IS NULL ORDER BY seq LIMIT ?`
          : `SELECT * FROM audio_library_ops WHERE run_id = ? AND state = 'planned' ORDER BY seq LIMIT ?`,
      )
      .all(runId, pre ? s.buildPreflightOps : s.buildBatchOps) as {
      id: number;
      kind: LibraryBatchOp['kind'];
      book: string | null;
      src_rel: string | null;
      dst: string;
      size: number | null;
      mtime_ms: number | null;
      dev: number | null;
      ino: number | null;
      bytes: Buffer | null;
      sha256: string | null;
    }[];
    if (!ops.length) return null;
    // The preflight sees a move from a temporary name (a cycle, or a book moving into its own
    // folder) as the folder that becomes it: the same folder, which doesn't exist under that name
    // until the run moves it aside.
    const asideOf = new Map<string, string>();
    if (pre)
      for (const r of this.db
        .prepare(
          `SELECT src_rel, dst FROM audio_library_ops WHERE run_id = ? AND kind = 'move_book' AND src_rel IS NOT NULL`,
        )
        .all(runId) as { src_rel: string; dst: string }[])
        asideOf.set(r.dst, r.src_rel);
    const preSrc = (rel: string | null) => {
      let cur = rel;
      for (let k = 0; cur !== null && k < 10 && /\/\.ttsu-move-\d+$/.test(cur); k++)
        cur = asideOf.get(cur) ?? cur;
      return cur;
    };
    const now = this.now();
    const id = Number(
      this.db
        .prepare(
          `INSERT INTO audio_library_batches (run_id, kind, state, ops, claimed_at, lease_until) VALUES (?, ?, 'claimed', ?, ?, ?)`,
        )
        .run(
          runId,
          pre ? 'library_preflight' : 'library',
          ops.length,
          now,
          now + s.buildLeaseSeconds * 1000,
        ).lastInsertRowid,
    );
    if (!pre)
      for (const o of ops)
        this.db
          .prepare(`UPDATE audio_library_ops SET state = 'claimed', batch_id = ? WHERE id = ?`)
          .run(id, o.id);
    else this.db.prepare(`UPDATE audio_library_batches SET state = 'claimed' WHERE id = ?`).run(id);
    return {
      id,
      kind: pre ? 'library_preflight' : 'library',
      leaseSeconds: s.buildLeaseSeconds,
      ops: ops.map((o) => ({
        id: o.id,
        kind: o.kind,
        book: o.book,
        dst: o.dst,
        src: o.src_rel !== null ? { rel: pre ? preSrc(o.src_rel)! : o.src_rel, raw: null } : null,
        size: o.size,
        mtimeMs: o.mtime_ms,
        dev: o.dev,
        ino: o.ino,
        bytes: o.bytes ? o.bytes.toString('base64') : null,
        sha256: o.sha256,
      })),
    };
  }

  report(batchId: number, results: LibraryOpResult[]): { accepted: number } {
    const batch = this.db
      .prepare('SELECT * FROM audio_library_batches WHERE id = ?')
      .get(batchId) as { id: number; run_id: number; kind: string; state: string } | undefined;
    if (!batch) throw new Error('No such batch');
    const now = this.now();
    let accepted = 0;
    this.db.transaction(() => {
      for (const r of results) {
        if (batch.kind === 'library_preflight') {
          accepted += this.db
            .prepare(`UPDATE audio_library_ops SET preflight = ? WHERE id = ? AND run_id = ?`)
            .run(r.ok ? 'ok' : (r.problem ?? 'refused'), r.id, batch.run_id).changes;
        } else {
          accepted += this.db
            .prepare(
              `UPDATE audio_library_ops SET state = ?, result_json = ?, done_at = ? WHERE id = ? AND batch_id = ?`,
            )
            .run(r.ok ? 'done' : 'failed', JSON.stringify(r), now, r.id, batchId).changes;
        }
      }
      // Ops of the batch the sidecar didn't reach (it stops at a failure) go back to planned.
      this.db
        .prepare(
          `UPDATE audio_library_ops SET state = 'planned', batch_id = NULL WHERE batch_id = ? AND state = 'claimed'`,
        )
        .run(batchId);
      this.db.prepare(`UPDATE audio_library_batches SET state = 'done' WHERE id = ?`).run(batchId);
    })();
    return { accepted };
  }

  /** Continue after a pause: failed operations are tried again (each is safe to repeat). */
  retryFailed(runId: number): void {
    this.db
      .prepare(
        `UPDATE audio_library_ops SET state = 'planned', batch_id = NULL WHERE run_id = ? AND state = 'failed'`,
      )
      .run(runId);
  }

  /**
   * Puts back what a run's library changes did before they stopped half-way: the inverse of every
   * finished operation, made by the same sidecar with the same guards (metadata.json only over
   * the bytes this run wrote, a folder only by its inode, never over a name). The rest of the
   * plan is dropped, the ledger stays as before the run, and the run goes on from its check
   * (release of the reader, one Audiobookshelf scan). Only before the reader's links were moved.
   */
  undo(runId: number, c: ChangesProgress): { metadata: number; renames: number; moves: number } {
    const db = this.db;
    if (c.phase !== 'apply') throw new Error(`Nothing to put back in phase ${c.phase}`);
    if (c.undone) throw new Error('This run is already being put back');
    if (this.inFlight()) throw new Error('The sidecar is still working on a batch');
    const out = { metadata: 0, renames: 0, moves: 0 };
    db.transaction(() => {
      const ops = db
        .prepare(`SELECT * FROM audio_library_ops WHERE run_id = ? AND state = 'done' ORDER BY seq`)
        .all(runId) as {
        id: number;
        change_id: number | null;
        seq: number;
        kind: string;
        book: string | null;
        src_rel: string | null;
        dst: string;
        ino: number | null;
        bytes: Buffer | null;
      }[];
      const moves = ops.filter((o) => o.kind === 'move_book');
      /** Where a book's folder is now, after the moves that were made. */
      const nowAt = (folder: string) =>
        moves.reduce((at, m) => (m.src_rel === at ? m.dst : at), folder);
      const last = (
        db.prepare('SELECT MAX(seq) AS n FROM audio_library_ops WHERE run_id = ?').get(runId) as {
          n: number | null;
        }
      ).n;
      let seq = last ?? 0;
      const put = db.prepare(
        `INSERT INTO audio_library_ops (run_id, change_id, seq, kind, book, src_rel, dst, ino, bytes, sha256)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      db.prepare(
        `DELETE FROM audio_library_ops WHERE run_id = ? AND state IN ('planned', 'failed')`,
      ).run(runId);
      const readOf = db.prepare('SELECT metadata_read FROM audio_library_changes WHERE id = ?');
      // The files inside the book folders first (where the folders are now), then the folders.
      for (const o of [...ops].reverse()) {
        if (o.kind === 'replace_metadata' && o.book && o.bytes) {
          const read = (readOf.get(o.change_id) as { metadata_read: Buffer | null } | undefined)
            ?.metadata_read;
          if (!read) throw new Error(`The metadata.json before the change is not known: ${o.book}`);
          const at = nowAt(o.book);
          put.run(
            runId,
            o.change_id,
            ++seq,
            'replace_metadata',
            at,
            null,
            `${at}/metadata.json`,
            null,
            read,
            sha256(o.bytes),
          );
          out.metadata++;
        } else if (o.kind === 'swap_out' || o.kind === 'swap_in') {
          db.prepare(
            `INSERT INTO audio_library_ops (run_id, change_id, seq, kind, book, src_rel, dst, size, mtime_ms, dev, ino)
             SELECT run_id, change_id, ?, ?, book, src_rel, dst, size, mtime_ms, dev, ino FROM audio_library_ops WHERE id = ?`,
          ).run(++seq, o.kind === 'swap_out' ? 'swap_in' : 'swap_out', o.id);
          // Asked again, not done again by the next run.
          db.prepare(
            `UPDATE audio_arrival_reviews SET decision = NULL, decided_at = NULL WHERE id = (
               SELECT json_extract(reviews_json, '$[0].reviewId') FROM audio_library_changes WHERE id = ?)`,
          ).run(o.change_id);
        } else if (o.kind === 'rename_file' && o.book && o.src_rel) {
          put.run(
            runId,
            o.change_id,
            ++seq,
            'rename_file',
            nowAt(o.book),
            o.dst,
            o.src_rel,
            o.ino,
            null,
            null,
          );
          out.renames++;
        }
      }
      for (const m of [...moves].reverse()) {
        put.run(runId, m.change_id, ++seq, 'move_book', null, m.dst, m.src_rel, m.ino, null, null);
        out.moves++;
      }
      // The ledger follows only applied changes; the reader's links never moved.
      db.prepare(
        `UPDATE audio_library_changes SET state = 'failed' WHERE run_id = ? AND state = 'planned'`,
      ).run(runId);
      db.prepare(
        `UPDATE audio_library_links SET status = 'undone' WHERE run_id = ? AND status = 'planned'`,
      ).run(runId);
    })();
    c.undone = out;
    this.setPhase(c, 'preflight', 0);
    this.log(
      `library changes of run ${runId}: putting back ${out.moves} folders and ${out.metadata} metadata files`,
    );
    return out;
  }

  /** A review choice for a book: a field 'mine' | 'ours', or 'rename' 'now'. */
  choose(bookId: number, field: string, choice: string): void {
    const ok =
      (field === 'rename' && choice === 'now') ||
      (field === 'move' && choice === 'now') ||
      (/^[a-zA-Z]{1,40}$/.test(field) &&
        field !== 'rename' &&
        field !== 'move' &&
        (choice === 'mine' || choice === 'ours'));
    if (!ok) throw new Error('Not a choice');
    this.db
      .prepare(
        `INSERT INTO audio_library_choices (book_id, field, choice, decided_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (book_id, field) DO UPDATE SET choice = excluded.choice, decided_at = excluded.decided_at`,
      )
      .run(bookId, field, choice, this.now());
  }

  /** The page's lists: the changes of a run, its review items, its reader files, its links. */
  list(
    runId: number,
    kind: 'changes' | 'review' | 'reader' | 'links' | 'kept',
    opts: { offset?: number; limit?: number } = {},
  ): { total: number; items: unknown[] } {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
    const offset = Math.max(opts.offset ?? 0, 0);
    const db = this.db;
    if (kind === 'reader' || kind === 'links') {
      const where =
        kind === 'reader'
          ? `FROM audio_library_ops WHERE run_id = ? AND kind = 'reader_link'${found.text('src_rel', 'dst')}`
          : `FROM audio_library_links WHERE run_id = ?${found.text('old_folder', 'old_file', 'new_folder')}`;
      const total = (
        listDb(db).prepare(`SELECT COUNT(*) AS n ${where}`).get(runId) as { n: number }
      ).n;
      const items = listDb(db)
        .prepare(
          kind === 'reader'
            ? `SELECT src_rel AS rel, dst, size, state ${where} ORDER BY seq LIMIT ? OFFSET ?`
            : `SELECT book_id, old_folder, old_file, new_folder, new_file, status ${where} ORDER BY id LIMIT ? OFFSET ?`,
        )
        .all(runId, limit, offset);
      return { total, items };
    }
    const cond =
      (kind === 'review'
        ? `AND reviews_json <> '[]'`
        : kind === 'kept'
          ? `AND state = 'skipped'`
          : `AND state <> 'skipped'`) + found.text('folder_from', 'folder_to');
    const total = (
      listDb(db)
        .prepare(`SELECT COUNT(*) AS n FROM audio_library_changes WHERE run_id = ? ${cond}`)
        .get(runId) as { n: number }
    ).n;
    const choiceRows = db.prepare(
      'SELECT field, choice FROM audio_library_choices WHERE book_id = ?',
    );
    const items = (
      listDb(db)
        .prepare(
          `SELECT id, book_id, state, folder_from, folder_to, fields_json, user_fields_json, conflicts_json, renames_json,
             renames_held, reviews_json, skipped, abs_kept_json, abs_item_id FROM audio_library_changes WHERE run_id = ? ${cond} ORDER BY folder_from LIMIT ? OFFSET ?`,
        )
        .all(runId, limit, offset) as Record<string, unknown>[]
    ).map((r) => ({
      id: r.id,
      bookId: r.book_id,
      state: r.state,
      folderFrom: r.folder_from,
      folderTo: r.folder_to,
      // The book's Audiobookshelf item, when the run recorded it (the page's cover).
      absItemId: (r.abs_item_id as string | null) ?? null,
      fields: JSON.parse(r.fields_json as string),
      userFields: JSON.parse(r.user_fields_json as string),
      conflicts: JSON.parse(r.conflicts_json as string),
      absKept: JSON.parse((r.abs_kept_json as string | null) ?? '[]'),
      renames: JSON.parse(r.renames_json as string),
      renamesHeld: r.renames_held === 1,
      reviews: JSON.parse(r.reviews_json as string),
      skipped: r.skipped,
      // The choices already stored for this book, by field (the page shows them as made).
      choices: Object.fromEntries(
        (choiceRows.all(r.book_id) as { field: string; choice: string }[]).map((c) => [
          c.field,
          c.choice,
        ]),
      ),
    }));
    return { total, items };
  }
}

/** An ABS item's media metadata in metadata.json's form (series `Name #6`, authors as names). */
export function absShown(m: Record<string, unknown>, tags: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...m, tags };
  if (Array.isArray(m.series))
    out.series = (m.series as { name?: string; sequence?: string | null }[]).map((s) =>
      s.sequence ? `${s.name} #${s.sequence}` : (s.name ?? ''),
    );
  if (Array.isArray(m.authors))
    out.authors = (m.authors as { name?: string }[]).map((x) =>
      typeof x === 'string' ? x : (x.name ?? ''),
    );
  return out;
}

/** One field's two values, compared as the planner does (lists of names in any order). */
export function sameValue(_field: string, a: unknown, b: unknown): boolean {
  const n = (v: unknown) => {
    if (v === undefined || v === '') v = null;
    if (Array.isArray(v)) return JSON.stringify([...v].map(String).sort());
    return JSON.stringify(v);
  };
  return n(a) === n(b);
}

/** The library-relative name of a stage-6 path under media/audiobooks (for tests and reports). */
export function mediaRel(p: string): string {
  return path.posix.normalize(p.replace(/\\/g, '/'));
}
