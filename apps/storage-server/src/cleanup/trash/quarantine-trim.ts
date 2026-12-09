/**
 * The cleanup's quarantine, trimmed at disk1's pace (docs/design/quarantine-trim.md; approved by
 * the user 2026-12-09, "Keep it, auto-trim", the keep time a setting, 30 days by default).
 *
 * The apply sidecar writes a folder per batch into the quarantine (data/backups/
 * calibre-quarantine): `<batch uuid>/` (batch.json, the batch's metadata.db copy, removed and
 * moved books' exports, a cover's earlier picture before the cover archive) and `arrivals-<n>/`
 * (new arrivals' add notes, an Undo's export). It never deletes one, so the quarantine grows with
 * every batch. Here the linking sidecar (1.8.0, its quarantine.ts) deletes the folders the
 * cleanup no longer needs, one batch at a time, each waiting for disk1 (DiskPace, the disk lock,
 * as Calibre's trash: calibre-trash.ts).
 *
 * A folder is deleted only when (quarantineVerdicts):
 *  - its batch is in cleanup.db and finished (applied, partial, failed or undone; an arrivals add
 *    batch done, failed or undone) more than `disk.quarantineKeepDays` ago;
 *  - no Undo of that batch is planned or running;
 *  - every earlier cover it holds for an Undo (field_undo.old_cover_path) is also in the cover
 *    archive, and the apply sidecar is 1.9.4 (it then takes the picture from the archive);
 *  - a UUID folder's batch.json names its batch (the sidecar checks this again).
 * Anything else (a name the cleanup doesn't know, an open batch) is never deleted and is shown.
 * What is lost: Undo of a removal or move older than the keep time works only while Calibre's
 * trash still holds the book (its quarantine copy was the last fallback).
 *
 * Mode Off / Preview / On (one for the whole quarantine): Preview and On list the quarantine
 * through the sidecar (a page of folders at a time, each measured) when the last listing is older
 * than `trashListHours`, or on "List again"; On deletes what is due.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import type { DiskLock } from '../disk-lock';
import type { DiskPace } from '../disk-pace';
import type { CoverArchive } from '../edits/cover-archive';
import type { DiskSettings } from '../settings';
import { versionAtLeast } from '../stage4/queue';

export const QTRIM_BATCH_BASE = 6_000_000_000;
/** The linking sidecar that trims the quarantine (quarantine.ts). */
export const QTRIM_SIDECAR_VERSION = '1.8.0';
/** The apply sidecar that writes an Undo's earlier cover from the cover archive. */
export const COVER_UNDO_SIDECAR_VERSION = '1.9.4';
const DAY_MS = 86_400_000;
const LIST_PAGE = 100;
const DELETE_OPS = 50;
const LEASE_SECONDS = 900;
const OWNER = 'The cleanup quarantine (trimming at disk1’s pace)';
const PACE_OWNER = 'quarantine-trim';
const TICK_MS = 2000;
/** The verdicts are worked out again after this long (or at once after a claim or a listing). */
const VERDICT_MS = 60_000;

/** The due folders at the trim's last look (the stall alert's progress source reads it). */
let lastDue = 0;
export function quarantineDueCount(): number {
  return lastDue;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ARRIVALS = /^arrivals-([1-9][0-9]{0,15})$/;

export type QuarantineMode = 'off' | 'analyse' | 'on';

/** Why a folder stays (or null: it is due). */
export type KeepReason =
  | 'young'
  | 'unknown'
  | 'open'
  | 'undo'
  | 'cover'
  | 'cover_sidecar'
  | 'batch_json';

export const KEEP_WORDS: Record<KeepReason, string> = {
  young: 'its batch finished less than the keep time ago',
  unknown: 'no batch of this name in the cleanup’s records',
  open: 'its batch is not finished',
  undo: 'an Undo of its batch is waiting',
  cover: 'it holds an earlier cover the cover archive lacks',
  cover_sidecar: 'it holds an earlier cover: waiting for the apply sidecar 1.9.4',
  batch_json: 'its batch.json doesn’t name this batch',
};

export interface Verdict {
  due: boolean;
  reason: KeepReason | null;
  /** When its batch finished (null: unknown or not finished). */
  finishedAt: number | null;
}

export interface VerdictInputs {
  db: Database.Database;
  /** The cover archive's picture kept before a write (null: none). */
  keptBefore: (changeId: number) => string | null;
  now: number;
  keepDays: number;
  /** The apply sidecar's version (null: never seen). */
  applyVersion: string | null;
}

/** The folder a quarantine path is in (a batch UUID or arrivals-<n>), or null. */
export function quarantineFolderOf(p: string): string | null {
  for (const seg of p.split(/[\\/]/)) if (UUID.test(seg) || ARRIVALS.test(seg)) return seg;
  return null;
}

/**
 * The earlier covers an Undo reads from the quarantine. Read from the partial index
 * field_undo_cover (cleanup.db 76): field_undo itself holds every field's Undo (620,000 rows on
 * the NAS), and reading it whole held the main thread up to 5.6 s once a minute.
 */
export const QUARANTINE_COVERS_SQL = `SELECT change_id, old_cover_path FROM field_undo
  WHERE old_cover_path IS NOT NULL`;

/**
 * Each listed folder's verdict (pure apart from reading cleanup.db and the archive's files).
 * `folders`: name and the batch.json id the sidecar read.
 */
export function quarantineVerdicts(
  folders: { name: string; batchJson: string | null; mtimeMs?: number | null }[],
  i: VerdictInputs,
): Map<string, Verdict> {
  const cutoff = i.now - i.keepDays * DAY_MS;
  const batches = new Map(
    (
      i.db
        .prepare(`SELECT id, state, COALESCE(finished_at, updated_at) AS fin FROM batches`)
        .all() as { id: string; state: string; fin: number | null }[]
    ).map((r) => [r.id, r]),
  );
  const undoWaiting = new Set(
    (
      i.db
        .prepare(
          `SELECT undo_of FROM batches WHERE kind = 'undo' AND undo_of IS NOT NULL
             AND state IN ('planned', 'claimed')`,
        )
        .all() as { undo_of: string }[]
    ).map((r) => r.undo_of),
  );
  const arrivals = new Map(
    (
      i.db
        .prepare(
          `SELECT id, state, COALESCE(finished_at, updated_at) AS fin FROM calibre_arrival_batches`,
        )
        .all() as { id: number; state: string; fin: number | null }[]
    ).map((r) => [r.id, r]),
  );
  const arrivalUndoWaiting = new Set(
    (
      i.db
        .prepare(
          `SELECT undo_of FROM calibre_arrival_batches WHERE kind = 'undo_add'
             AND undo_of IS NOT NULL AND state IN ('planned', 'claimed')`,
        )
        .all() as { undo_of: number }[]
    ).map((r) => r.undo_of),
  );
  // The earlier covers an Undo reads from the quarantine, by folder.
  const covers = new Map<string, number[]>();
  for (const r of i.db.prepare(QUARANTINE_COVERS_SQL).iterate() as Iterable<{
    change_id: number;
    old_cover_path: string;
  }>) {
    const f = quarantineFolderOf(r.old_cover_path);
    if (!f) continue;
    const list = covers.get(f) ?? [];
    list.push(r.change_id);
    covers.set(f, list);
  }
  const applyNew = versionAtLeast(i.applyVersion, COVER_UNDO_SIDECAR_VERSION);
  const out = new Map<string, Verdict>();
  for (const f of folders) {
    const keep = (reason: KeepReason, finishedAt: number | null = null): Verdict => ({
      due: false,
      reason,
      finishedAt,
    });
    let v: Verdict;
    // Written to later (an Undo's note): the sidecar counts its age from then, so it waits too.
    const touchedLately = f.mtimeMs != null && f.mtimeMs >= cutoff;
    const a = ARRIVALS.exec(f.name);
    if (a) {
      const b = arrivals.get(Number(a[1]));
      if (!b) v = keep('unknown');
      else if (!['done', 'failed', 'undone'].includes(b.state)) v = keep('open');
      else if (arrivalUndoWaiting.has(b.id)) v = keep('undo', b.fin);
      else if (b.fin === null || b.fin >= cutoff || touchedLately)
        v = keep('young', touchedLately ? Math.max(b.fin ?? 0, f.mtimeMs!) : b.fin);
      else v = { due: true, reason: null, finishedAt: b.fin };
    } else if (UUID.test(f.name)) {
      const b = batches.get(f.name);
      if (!b) v = keep('unknown');
      else if (!['applied', 'partial', 'failed', 'undone'].includes(b.state)) v = keep('open');
      else if (undoWaiting.has(b.id)) v = keep('undo', b.fin);
      else if (b.fin === null || b.fin >= cutoff || touchedLately)
        v = keep('young', touchedLately ? Math.max(b.fin ?? 0, f.mtimeMs!) : b.fin);
      else if (f.batchJson !== f.name) v = keep('batch_json', b.fin);
      else {
        const held = covers.get(f.name) ?? [];
        if (held.some((c) => i.keptBefore(c) === null)) v = keep('cover', b.fin);
        else if (held.length && !applyNew) v = keep('cover_sidecar', b.fin);
        else v = { due: true, reason: null, finishedAt: b.fin };
      }
    } else v = keep('unknown');
    out.set(f.name, v);
  }
  return out;
}

export interface QuarantineDeps {
  db: Database.Database;
  lock: DiskLock;
  pace: DiskPace;
  settings: () => DiskSettings;
  archive: () => CoverArchive | null;
  now?: () => number;
  log?: (m: string) => void;
}

interface Listing {
  run: string;
  startedAt: number;
  after: string | null;
  folders: number;
}

interface StateRow {
  mode: QuarantineMode;
  on_at: number | null;
  listed_at: number | null;
  listing_json: string | null;
  pause_reason: string | null;
  pause_detail: string | null;
}

interface FolderRow {
  id: number;
  name: string;
  ino: number;
  dev: number;
  mtime_ms: number;
  bytes: number;
  files: number;
  batch_json: string | null;
  state: string;
}

export interface QuarantineOp {
  id: number;
  kind: 'quarantine_list' | 'quarantine_delete';
  dst: string;
  src: null;
  size: null;
  mtimeMs: null;
  dev: null;
  ino: null;
  bytes: null;
  quarantine: {
    after?: string | null;
    limit?: number | null;
    name?: string | null;
    ino?: number | null;
    dev?: number | null;
    mtimeMs?: number | null;
    minAgeDays?: number | null;
  };
}

export interface QuarantineBatch {
  id: number;
  kind: 'quarantine_list' | 'quarantine_delete';
  leaseSeconds: number;
  pace?: { pool: string; slowSyncSeconds: number; maxBytes: number };
  ops: QuarantineOp[];
}

export interface QuarantineResult {
  id: number;
  ok: boolean;
  error?: string | null;
  existed?: boolean;
  freed?: number;
  files?: number;
  quarantineFolders?: {
    name: string;
    ino: number;
    dev: number;
    mtimeMs: number;
    bytes: number;
    files: number;
    batchId: string | null;
  }[];
  more?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class QuarantineTrim {
  private readonly db: Database.Database;
  private readonly now: () => number;
  private readonly log: (m: string) => void;
  private waiting: string | null = null;
  private ready: number | null = null;
  private listReady = false;
  private verdictCache: { at: number; map: Map<string, Verdict> } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: QuarantineDeps) {
    this.db = deps.db;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((m) => console.log(m));
  }

  start(): void {
    this.timer = setInterval(() => {
      if (!this.ticking)
        this.ticking = this.tick()
          .catch((err) => this.log(`The quarantine's trim: ${(err as Error).message}`))
          .finally(() => (this.ticking = null));
    }, TICK_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.ticking;
  }

  // ------------------------------------------------------------------------------- state

  private row(): StateRow {
    return this.db
      .prepare(
        'SELECT mode, on_at, listed_at, listing_json, pause_reason, pause_detail FROM quarantine_trim_state WHERE id = 1',
      )
      .get() as StateRow;
  }

  private save(r: StateRow): void {
    this.db
      .prepare(
        `UPDATE quarantine_trim_state SET mode = ?, on_at = ?, listed_at = ?, listing_json = ?,
           pause_reason = ?, pause_detail = ?, updated_at = ? WHERE id = 1`,
      )
      .run(
        r.mode,
        r.on_at,
        r.listed_at,
        r.listing_json,
        r.pause_reason,
        r.pause_detail,
        this.now(),
      );
  }

  private listing(r: StateRow): Listing | null {
    return r.listing_json ? (JSON.parse(r.listing_json) as Listing) : null;
  }

  setMode(mode: QuarantineMode): void {
    if (!['off', 'analyse', 'on'].includes(mode))
      throw new Error('Mode must be off, analyse or on');
    const r = this.row();
    if (mode === 'on' && r.mode !== 'on') r.on_at = this.now();
    if (mode === 'off') r.listing_json = null;
    r.mode = mode;
    r.pause_reason = null;
    r.pause_detail = null;
    this.save(r);
  }

  /** "List again": a new listing starts at the next look. */
  listAgain(): void {
    const r = this.row();
    if (r.mode === 'off') throw new Error('Switch it to Preview or On first');
    r.listed_at = null;
    if (!r.listing_json) this.save(r);
  }

  /** Resume after a pause (a folder that failed is looked at again at the next listing). */
  resume(): void {
    const r = this.row();
    r.pause_reason = null;
    r.pause_detail = null;
    r.listed_at = null;
    this.db
      .prepare(
        `UPDATE quarantine_folders SET state = 'listed', error = NULL WHERE state = 'failed'`,
      )
      .run();
    this.save(r);
  }

  private pause(reason: string, detail: string): void {
    const r = this.row();
    r.pause_reason = reason;
    r.pause_detail = detail;
    this.save(r);
    this.log(`The quarantine's trim paused: ${detail}`);
  }

  // ------------------------------------------------------------------------------- what is due

  private applyVersion(): string | null {
    const r = this.db.prepare('SELECT version FROM sidecar_status WHERE id = 1').get() as
      | { version: string | null }
      | undefined;
    return r?.version ?? null;
  }

  /** Every listed folder's verdict (kept a minute; worked out again after a claim or listing). */
  verdicts(fresh = false): Map<string, Verdict> {
    const now = this.now();
    if (!fresh && this.verdictCache && now - this.verdictCache.at < VERDICT_MS)
      return this.verdictCache.map;
    const folders = this.db
      .prepare(
        `SELECT name, batch_json AS batchJson, mtime_ms AS mtimeMs FROM quarantine_folders WHERE state = 'listed'`,
      )
      .all() as { name: string; batchJson: string | null; mtimeMs: number }[];
    const archive = this.deps.archive();
    // Listed only when a folder holds a cover (quarantineVerdicts asks only then).
    let lookup: ((c: number) => string | null) | null = null;
    const map = quarantineVerdicts(folders, {
      db: this.db,
      keptBefore: (c) => {
        if (!archive) return null;
        lookup ??= archive.keptBeforeLookup();
        return lookup(c);
      },
      now,
      keepDays: this.deps.settings().quarantineKeepDays,
      applyVersion: this.applyVersion(),
    });
    this.verdictCache = { at: now, map };
    let due = 0;
    for (const x of map.values()) if (x.due) due++;
    lastDue = due;
    return map;
  }

  private dueRows(fresh = false): FolderRow[] {
    const v = this.verdicts(fresh);
    return (
      this.db
        .prepare(`SELECT * FROM quarantine_folders WHERE state = 'listed' ORDER BY name`)
        .all() as FolderRow[]
    ).filter((r) => v.get(r.name)?.due === true);
  }

  private sidecar(): { online: boolean; version: string | null } {
    const r = this.db
      .prepare('SELECT version, last_seen_at FROM link_sidecar_status WHERE id = 1')
      .get() as { version: string | null; last_seen_at: number | null } | undefined;
    return {
      online: !!r?.last_seen_at && this.now() - r.last_seen_at < 90_000,
      version: r?.version ?? null,
    };
  }

  private inFlight(): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM quarantine_trim_batches WHERE state = 'claimed' AND lease_until >= ? LIMIT 1`,
        )
        .get(this.now()) !== undefined
    );
  }

  private expireLeases(): void {
    const expired = this.db
      .prepare(
        `SELECT id, kind FROM quarantine_trim_batches WHERE state = 'claimed' AND lease_until < ?`,
      )
      .all(this.now()) as { id: number; kind: string }[];
    if (!expired.length) return;
    this.db.transaction(() => {
      for (const b of expired) {
        this.db
          .prepare(`UPDATE quarantine_trim_batches SET state = 'expired' WHERE id = ?`)
          .run(b.id);
        this.db
          .prepare(
            `UPDATE quarantine_folders SET state = 'listed', batch_id = NULL WHERE batch_id = ? AND state = 'claimed'`,
          )
          .run(b.id);
      }
    })();
    for (const b of expired) if (b.kind === 'delete') void this.deps.pace.end(PACE_OWNER, 0);
    this.releaseLock();
  }

  private releaseLock(): void {
    if (this.deps.lock.holds(OWNER) && !this.inFlight()) this.deps.lock.release(OWNER);
  }

  private takeLock(): boolean {
    if (!this.deps.lock.tryAcquire(OWNER, 'audio')) return false;
    if (this.deps.lock.shouldYield(OWNER)) {
      this.deps.lock.release(OWNER);
      return false;
    }
    return true;
  }

  // ------------------------------------------------------------------------------- the loop

  /** One look: whether a listing or a delete batch may go now. */
  async tick(): Promise<void> {
    if (this.stopped) return;
    this.expireLeases();
    if (this.inFlight()) return;
    this.ready = null;
    this.listReady = false;
    const r = this.row();
    if (r.mode === 'off' || r.pause_reason) {
      this.waiting = null;
      this.releaseLock();
      return;
    }
    const sc = this.sidecar();
    if (!sc.online) {
      this.waiting = 'Waiting for the linking sidecar (it is offline)';
      return;
    }
    if (!versionAtLeast(sc.version, QTRIM_SIDECAR_VERSION)) {
      this.waiting = `Waiting for the linking sidecar ${QTRIM_SIDECAR_VERSION} (this one is ${sc.version ?? 'unknown'})`;
      return;
    }
    const s = this.deps.settings();
    const due = r.listed_at === null || this.now() - r.listed_at > s.trashListHours * 3600_000;
    if (due && !r.listing_json) {
      const l: Listing = { run: randomUUID(), startedAt: this.now(), after: null, folders: 0 };
      r.listing_json = JSON.stringify(l);
      this.save(r);
    }
    if (r.listing_json) {
      if (!this.takeLock()) {
        this.waiting = 'Waiting while the Calibre cleanup or another job uses the disk';
        return;
      }
      this.waiting = null;
      this.listReady = true;
      return;
    }
    if (r.mode !== 'on' || this.dueRows().length === 0) {
      this.waiting = null;
      this.releaseLock();
      return;
    }
    const g = await this.deps.pace.gate(PACE_OWNER);
    if (g.wait) {
      this.waiting = g.wait;
      this.releaseLock();
      return;
    }
    if (!this.takeLock()) {
      this.waiting = 'Waiting while the Calibre cleanup or another job uses the disk';
      return;
    }
    this.waiting = null;
    this.ready = g.batchBytes;
  }

  /** The sidecar should poll fast. */
  active(): boolean {
    return this.ready !== null || this.listReady || this.inFlight();
  }

  ownsBatch(id: number): boolean {
    return id >= QTRIM_BATCH_BASE;
  }

  // ------------------------------------------------------------------------------- batches

  /** The next batch for the sidecar, or null. */
  claim(): QuarantineBatch | null {
    if (this.inFlight()) return null;
    if (this.listReady) {
      this.listReady = false;
      return this.claimList();
    }
    if (this.ready !== null) {
      const bytes = this.ready;
      this.ready = null;
      return this.claimDelete(bytes);
    }
    return null;
  }

  private newBatch(kind: 'list' | 'delete', ops: number, bytes: number): number {
    const now = this.now();
    return Number(
      this.db
        .prepare(
          `INSERT INTO quarantine_trim_batches (kind, state, ops, bytes, claimed_at, lease_until)
           VALUES (?, 'claimed', ?, ?, ?, ?)`,
        )
        .run(kind, ops, bytes, now, now + LEASE_SECONDS * 1000).lastInsertRowid,
    );
  }

  private static readonly BASE = {
    dst: '',
    src: null,
    size: null,
    mtimeMs: null,
    dev: null,
    ino: null,
    bytes: null,
  } as const;

  private claimList(): QuarantineBatch | null {
    const l = this.listing(this.row());
    if (!l) return null;
    const rowId = this.newBatch('list', 1, 0);
    return {
      id: QTRIM_BATCH_BASE + rowId,
      kind: 'quarantine_list',
      leaseSeconds: LEASE_SECONDS,
      ops: [
        {
          id: 1,
          kind: 'quarantine_list',
          ...QuarantineTrim.BASE,
          quarantine: { after: l.after, limit: LIST_PAGE },
        },
      ],
    };
  }

  private claimDelete(bound: number): QuarantineBatch | null {
    const s = this.deps.settings();
    // Decided again right before the folders are handed out.
    const rows = this.dueRows(true).slice(0, DELETE_OPS);
    const take: FolderRow[] = [];
    let sum = 0;
    for (const r of rows) {
      if (take.length && sum + r.bytes > bound) break;
      take.push(r);
      sum += r.bytes;
    }
    if (!take.length) {
      this.releaseLock();
      return null;
    }
    const rowId = this.newBatch('delete', take.length, sum);
    const upd = this.db.prepare(
      `UPDATE quarantine_folders SET state = 'claimed', batch_id = ? WHERE id = ? AND state = 'listed'`,
    );
    this.db.transaction(() => {
      for (const r of take) upd.run(rowId, r.id);
    })();
    this.verdictCache = null;
    this.deps.pace.begin(PACE_OWNER);
    return {
      id: QTRIM_BATCH_BASE + rowId,
      kind: 'quarantine_delete',
      leaseSeconds: LEASE_SECONDS,
      pace: { pool: s.pool, slowSyncSeconds: s.slowSyncSeconds, maxBytes: Math.max(bound, sum) },
      ops: take.map((r) => ({
        id: r.id,
        kind: 'quarantine_delete',
        ...QuarantineTrim.BASE,
        quarantine: {
          name: r.name,
          ino: r.ino,
          dev: r.dev,
          mtimeMs: r.mtime_ms,
          minAgeDays: s.quarantineKeepDays,
        },
      })),
    };
  }

  /** The sidecar's results of a batch (safe to send twice). */
  report(batchId: number, results: QuarantineResult[]): { accepted: number } {
    const rowId = batchId - QTRIM_BATCH_BASE;
    const b = this.db.prepare('SELECT * FROM quarantine_trim_batches WHERE id = ?').get(rowId) as
      | { id: number; kind: string; state: string }
      | undefined;
    if (!b) throw new Error('No such batch');
    if (b.state !== 'claimed') return { accepted: 0 };
    const now = this.now();
    let accepted = 0;
    let freed = 0;
    if (b.kind === 'list') accepted = this.listReport(results);
    else {
      let failure: string | null = null;
      this.db.transaction(() => {
        const ok = this.db.prepare(
          `UPDATE quarantine_folders SET state = ?, freed = ?, done_at = ?, batch_id = NULL
           WHERE id = ? AND batch_id = ? AND state = 'claimed'`,
        );
        const bad = this.db.prepare(
          `UPDATE quarantine_folders SET state = 'failed', error = ?, done_at = ?, batch_id = NULL
           WHERE id = ? AND batch_id = ? AND state = 'claimed'`,
        );
        for (const r of results) {
          if (r.ok) {
            accepted += ok.run(
              r.existed ? 'gone' : 'deleted',
              r.freed ?? 0,
              now,
              r.id,
              rowId,
            ).changes;
            freed += r.freed ?? 0;
          } else {
            accepted += bad.run((r.error ?? 'failed').slice(0, 500), now, r.id, rowId).changes;
            failure ??= r.error ?? 'A folder could not be deleted';
          }
        }
        // Not reached (the sidecar stopped for disk1): handed out again later.
        this.db
          .prepare(
            `UPDATE quarantine_folders SET state = 'listed', batch_id = NULL WHERE batch_id = ? AND state = 'claimed'`,
          )
          .run(rowId);
      })();
      if (failure) this.pause('sidecar_failed', failure);
      void this.deps.pace.end(PACE_OWNER, freed);
    }
    this.db
      .prepare(
        `UPDATE quarantine_trim_batches SET state = 'reported', reported_at = ?, freed = ? WHERE id = ?`,
      )
      .run(now, freed, rowId);
    this.verdictCache = null;
    this.releaseLock();
    return { accepted };
  }

  private listReport(results: QuarantineResult[]): number {
    const r = this.row();
    const l = this.listing(r);
    const res = results[0];
    if (!l || !res) return 0;
    if (!res.ok) {
      r.listing_json = null;
      this.save(r);
      this.pause('list_failed', `The quarantine could not be listed: ${res.error ?? 'failed'}`);
      return 1;
    }
    const folders = res.quarantineFolders ?? [];
    const up = this.db.prepare(
      `INSERT INTO quarantine_folders (name, ino, dev, mtime_ms, bytes, files, batch_json, seen_run)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET
         seen_run = excluded.seen_run,
         -- Another folder under the same name, or one that came back: listed afresh.
         state = CASE WHEN quarantine_folders.ino != excluded.ino
                        OR quarantine_folders.mtime_ms != excluded.mtime_ms
                        OR quarantine_folders.state IN ('gone', 'deleted')
                      THEN 'listed' ELSE quarantine_folders.state END,
         ino = excluded.ino, dev = excluded.dev, mtime_ms = excluded.mtime_ms,
         bytes = excluded.bytes, files = excluded.files, batch_json = excluded.batch_json`,
    );
    this.db.transaction(() => {
      for (const f of folders)
        up.run(f.name, f.ino, f.dev, f.mtimeMs, f.bytes, f.files, f.batchId, l.run);
    })();
    l.folders += folders.length;
    if (res.more && folders.length) {
      l.after = folders[folders.length - 1].name;
      r.listing_json = JSON.stringify(l);
    } else {
      // Done: what the listing no longer saw is gone (emptied by hand).
      this.db
        .prepare(
          `UPDATE quarantine_folders SET state = 'gone', done_at = ?
           WHERE state IN ('listed', 'failed') AND seen_run != ?`,
        )
        .run(this.now(), l.run);
      r.listed_at = this.now();
      r.listing_json = null;
      this.log(`The quarantine: listed ${l.folders} batch folders`);
    }
    this.save(r);
    this.verdictCache = null;
    return 1;
  }

  // ------------------------------------------------------------------------------- the card

  status() {
    const r = this.row();
    const l = this.listing(r);
    const v = this.verdicts();
    const rows = this.db
      .prepare(`SELECT name, bytes, state FROM quarantine_folders WHERE state = 'listed'`)
      .all() as { name: string; bytes: number; state: string }[];
    const kept: Record<string, { folders: number; bytes: number }> = {};
    let dueFolders = 0;
    let dueBytes = 0;
    let listedBytes = 0;
    for (const f of rows) {
      listedBytes += f.bytes;
      const x = v.get(f.name);
      if (x?.due) {
        dueFolders++;
        dueBytes += f.bytes;
      } else {
        const k = x?.reason ?? 'unknown';
        kept[k] ??= { folders: 0, bytes: 0 };
        kept[k].folders++;
        kept[k].bytes += f.bytes;
      }
    }
    const done = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(freed), 0) AS freed FROM quarantine_folders
         WHERE state = 'deleted'`,
      )
      .get() as { n: number; freed: number };
    const run = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(freed), 0) AS freed FROM quarantine_folders
         WHERE state = 'deleted' AND done_at >= ?`,
      )
      .get(r.on_at ?? 0) as { n: number; freed: number };
    const pace = this.deps.pace.pace(PACE_OWNER);
    const failures = this.db
      .prepare(
        `SELECT name, error FROM quarantine_folders WHERE state = 'failed' ORDER BY name LIMIT 20`,
      )
      .all() as { name: string; error: string | null }[];
    // The next folder that becomes due, and when.
    const keepDays = this.deps.settings().quarantineKeepDays;
    let nextDueAt: number | null = null;
    for (const f of rows) {
      const x = v.get(f.name);
      if (x?.reason === 'young' && x.finishedAt !== null) {
        const at = x.finishedAt + keepDays * DAY_MS;
        if (nextDueAt === null || at < nextDueAt) nextDueAt = at;
      }
    }
    return {
      mode: r.mode,
      keepDays,
      listedAt: r.listed_at,
      listing: l ? { startedAt: l.startedAt, folders: l.folders } : null,
      pause: r.pause_reason ? { reason: r.pause_reason, detail: r.pause_detail } : null,
      waiting: this.waiting,
      folders: rows.length,
      bytes: listedBytes,
      due: { folders: dueFolders, bytes: dueBytes },
      kept: Object.entries(kept)
        .map(([reason, k]) => ({
          reason,
          words: KEEP_WORDS[reason as KeepReason] ?? reason,
          folders: k.folders,
          bytes: k.bytes,
        }))
        .sort((a, b) => b.folders - a.folders),
      nextDueAt,
      deleted: { folders: done.n, freedBytes: done.freed },
      run: {
        since: r.on_at,
        deleted: run.n,
        freedBytes: run.freed,
        leftBytes: dueBytes,
        etaSeconds: pace && pace > 0 && dueBytes > 0 ? Math.round(dueBytes / pace) : null,
      },
      failures,
    };
  }

  /** Waits for the next look (tests). */
  async settle(): Promise<void> {
    await this.ticking;
    await sleep(0);
  }
}
