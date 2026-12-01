/**
 * Calibre's trash, emptied at disk1's pace (disk1-paced-deletes.md, approved by the user
 * 2026-12-01 "Approve as recommended"; the NAS stall of 2026-12-01).
 *
 * Calibre 9.18 deletes every trash entry older than 14 days (its `expire_old_trash_after`) in one
 * go inside a `calibredb remove`: on 2026-12-01 manga-library's trash held 2,301 books, 120.5 GB,
 * due ~12-12. Here the linking sidecar (1.7.0, its trash.ts) deletes them first, one batch at a
 * time, each waiting for disk1 to commit the last (DiskPace), after `trashKeepDays` (13). The
 * user also sets Calibre's own "Permanently delete after" to 365 days, so Calibre never empties
 * it in one go even when this falls behind.
 *
 * Per reader library (the cleanup's `?library=`), mode Off / Preview / On:
 *  - Preview and On list the trash through the sidecar (its folders, then each folder a page of
 *    entries at a time with their bytes) when the last listing is older than `trashListHours`
 *    or on "List again"; the listing reads disk1, so it holds the disk lock (Calibre first);
 *  - On deletes the entries of `b` and `f` older than `trashKeepDays`, and those of an `old-*`
 *    folder once the user chose to delete that folder (then the emptied folder itself);
 *  - every batch holds the disk lock (never beside a Calibre batch) and passes the pace's gate.
 * An entry is deleted only when it is still the listed one (inode, device, mtime: the sidecar
 * checks); a failed entry pauses the library's deletion with its reason.
 */
import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import type { DiskLock } from '../disk-lock';
import type { DiskPace } from '../disk-pace';
import type { DiskSettings } from '../settings';
import { versionAtLeast } from '../stage4/queue';

export const TRASH_BATCH_BASE = 5_000_000_000;
/** The linking sidecar that empties Calibre's trash (trash.ts) and checks disk1 itself. */
export const TRASH_SIDECAR_VERSION = '1.7.0';
const DAY_MS = 86_400_000;
const LIST_PAGE = 500;
const DELETE_OPS = 200;
const LEASE_SECONDS = 600;
const OWNER = 'Calibre’s trash (deleting at disk1’s pace)';
const TICK_MS = 2000;

export type TrashMode = 'off' | 'analyse' | 'on';

/**
 * The entries due for deleting (alias `e`; the parameter is the cutoff: now - trashKeepDays).
 * Shared with the stall alert's source (progress/sources/calibre.ts).
 */
export const TRASH_DUE_WHERE = `e.state = 'listed' AND (
      (e.folder IN ('b', 'f') AND e.mtime_ms < ?)
      OR (e.folder LIKE 'old-%' AND EXISTS (SELECT 1 FROM calibre_trash_folders t
           WHERE t.library = e.library AND t.folder = e.folder AND t.confirmed_at IS NOT NULL)))`;

export interface TrashDeps {
  db: Database.Database;
  /** The reader libraries the cleanup works on (primary first). */
  libraries: () => string[];
  /** A reader library's Calibre folder (its name under media/books), or null. */
  folderOf: (library: string) => string | null;
  lock: DiskLock;
  pace: DiskPace;
  settings: () => DiskSettings;
  now?: () => number;
  log?: (m: string) => void;
}

interface Listing {
  run: string;
  startedAt: number;
  /** null until the folders are known; then the folders left, each from `after`. */
  queue: { folder: string; after: string | null }[] | null;
  entries: number;
}

interface StateRow {
  library: string;
  mode: TrashMode;
  on_at: number | null;
  listed_at: number | null;
  listing_json: string | null;
  pause_reason: string | null;
  pause_detail: string | null;
}

export interface TrashOp {
  id: number;
  kind: 'trash_folders' | 'trash_list' | 'trash_delete' | 'trash_rmdir';
  dst: string;
  src: null;
  size: number | null;
  mtimeMs: number | null;
  dev: number | null;
  ino: number | null;
  bytes: null;
  trash: {
    library: string;
    folder?: string | null;
    after?: string | null;
    limit?: number | null;
    name?: string | null;
    ino?: number | null;
    dev?: number | null;
    mtimeMs?: number | null;
    minAgeDays?: number | null;
  };
}

export interface TrashBatch {
  id: number;
  kind: 'trash_list' | 'trash_delete';
  leaseSeconds: number;
  pace?: { pool: string; slowSyncSeconds: number; maxBytes: number };
  ops: TrashOp[];
}

export interface TrashResult {
  id: number;
  ok: boolean;
  error?: string | null;
  existed?: boolean;
  freed?: number;
  files?: number;
  folders?: string[];
  trashEntries?: {
    name: string;
    dir: boolean;
    ino: number;
    dev: number;
    mtimeMs: number;
    bytes: number;
    files: number;
  }[];
  more?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CalibreTrash {
  private readonly db: Database.Database;
  private readonly now: () => number;
  private readonly log: (m: string) => void;
  /** Why each library's deletion waits now (the card's line). */
  private readonly waiting = new Map<string, string | null>();
  /** The library whose delete batch the pace allowed, with its bytes (one claim uses it). */
  private ready: { library: string; bytes: number } | null = null;
  /** A listing batch may be handed out (the disk lock is held for it). */
  private listReady: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private stopped = false;

  constructor(private readonly deps: TrashDeps) {
    this.db = deps.db;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((m) => console.log(m));
  }

  start(): void {
    this.timer = setInterval(() => {
      if (!this.ticking)
        this.ticking = this.tick()
          .catch((err) => this.log(`Calibre's trash: ${(err as Error).message}`))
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

  private row(library: string): StateRow {
    const r = this.db
      .prepare('SELECT * FROM calibre_trash_state WHERE library = ?')
      .get(library) as StateRow | undefined;
    return (
      r ?? {
        library,
        mode: 'off',
        on_at: null,
        listed_at: null,
        listing_json: null,
        pause_reason: null,
        pause_detail: null,
      }
    );
  }

  private save(r: StateRow): void {
    this.db
      .prepare(
        `INSERT INTO calibre_trash_state (library, mode, on_at, listed_at, listing_json,
           pause_reason, pause_detail, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (library) DO UPDATE SET mode = excluded.mode, on_at = excluded.on_at,
           listed_at = excluded.listed_at, listing_json = excluded.listing_json,
           pause_reason = excluded.pause_reason, pause_detail = excluded.pause_detail,
           updated_at = excluded.updated_at`,
      )
      .run(
        r.library,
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

  private checkLibrary(library: string): void {
    if (!this.deps.libraries().includes(library))
      throw new Error('The cleanup does not work on that library');
  }

  setMode(library: string, mode: TrashMode): void {
    this.checkLibrary(library);
    if (!['off', 'analyse', 'on'].includes(mode))
      throw new Error('Mode must be off, analyse or on');
    const r = this.row(library);
    if (mode === 'on' && r.mode !== 'on') r.on_at = this.now();
    if (mode === 'off') r.listing_json = null;
    r.mode = mode;
    r.pause_reason = null;
    r.pause_detail = null;
    this.save(r);
  }

  /** "List again": a new listing starts at the next look. */
  listAgain(library: string): void {
    this.checkLibrary(library);
    const r = this.row(library);
    if (r.mode === 'off') throw new Error('Switch it to Preview or On first');
    r.listed_at = null;
    if (!r.listing_json) this.save(r);
  }

  /** The user's choice for an old-* folder: delete it (true) or leave it (false). */
  confirmFolder(library: string, folder: string, yes: boolean): void {
    this.checkLibrary(library);
    if (!/^old-/.test(folder)) throw new Error('Only a folder renamed aside (old-…) is chosen');
    const known = this.db
      .prepare('SELECT 1 FROM calibre_trash_entries WHERE library = ? AND folder = ? LIMIT 1')
      .get(library, folder);
    if (!known) throw new Error(`No listed folder ${folder}`);
    this.db
      .prepare(
        `INSERT INTO calibre_trash_folders (library, folder, confirmed_at) VALUES (?, ?, ?)
         ON CONFLICT (library, folder) DO UPDATE SET confirmed_at = excluded.confirmed_at`,
      )
      .run(library, folder, yes ? this.now() : null);
  }

  /** Resume after a pause (the entry that failed is listed again at the next listing). */
  resume(library: string): void {
    this.checkLibrary(library);
    const r = this.row(library);
    r.pause_reason = null;
    r.pause_detail = null;
    r.listed_at = null;
    this.db
      .prepare(
        `UPDATE calibre_trash_entries SET state = 'listed', error = NULL WHERE library = ? AND state = 'failed'`,
      )
      .run(library);
    this.save(r);
  }

  private pause(library: string, reason: string, detail: string): void {
    const r = this.row(library);
    r.pause_reason = reason;
    r.pause_detail = detail;
    this.save(r);
    this.log(`Calibre's trash of ${library} paused: ${detail}`);
  }

  // ------------------------------------------------------------------------------- what is due

  /** The SQL condition of an entry due for deletion (b/f past the keep days, chosen old-*). */
  private dueWhere(): string {
    return TRASH_DUE_WHERE;
  }

  private cutoff(): number {
    return this.now() - this.deps.settings().trashKeepDays * DAY_MS;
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

  private inFlight(): { library: string; kind: string } | null {
    return (
      (this.db
        .prepare(
          `SELECT library, kind FROM calibre_trash_batches WHERE state = 'claimed' AND lease_until >= ? LIMIT 1`,
        )
        .get(this.now()) as { library: string; kind: string } | undefined) ?? null
    );
  }

  private expireLeases(): void {
    const expired = this.db
      .prepare(
        `SELECT id, kind FROM calibre_trash_batches WHERE state = 'claimed' AND lease_until < ?`,
      )
      .all(this.now()) as { id: number; kind: string }[];
    if (!expired.length) return;
    this.db.transaction(() => {
      for (const b of expired) {
        this.db
          .prepare(`UPDATE calibre_trash_batches SET state = 'expired' WHERE id = ?`)
          .run(b.id);
        this.db
          .prepare(
            `UPDATE calibre_trash_entries SET state = 'listed', batch_id = NULL WHERE batch_id = ? AND state = 'claimed'`,
          )
          .run(b.id);
      }
    })();
    for (const b of expired) if (b.kind === 'delete') void this.deps.pace.end(this.paceOwner(), 0);
    this.releaseLock();
  }

  private paceOwner(): string {
    return 'calibre-trash';
  }

  private releaseLock(): void {
    if (this.deps.lock.holds(OWNER) && !this.inFlight()) this.deps.lock.release(OWNER);
  }

  // ------------------------------------------------------------------------------- the loop

  /** One look: what each library needs, whether a batch may go now. */
  async tick(): Promise<void> {
    if (this.stopped) return;
    this.expireLeases();
    if (this.inFlight()) return;
    this.ready = null;
    this.listReady = null;
    const s = this.deps.settings();
    const sc = this.sidecar();
    for (const library of this.deps.libraries()) {
      const r = this.row(library);
      if (r.mode === 'off' || r.pause_reason) {
        this.waiting.set(library, null);
        continue;
      }
      if (!this.deps.folderOf(library)) {
        this.waiting.set(library, 'The library has no Calibre folder');
        continue;
      }
      if (!sc.online) {
        this.waiting.set(library, 'Waiting for the linking sidecar (it is offline)');
        continue;
      }
      if (!versionAtLeast(sc.version, TRASH_SIDECAR_VERSION)) {
        this.waiting.set(
          library,
          `Waiting for the linking sidecar ${TRASH_SIDECAR_VERSION} (this one is ${sc.version ?? 'unknown'})`,
        );
        continue;
      }
      // A listing when due (or asked for).
      const due = r.listed_at === null || this.now() - r.listed_at > s.trashListHours * 3600_000;
      if (due && !r.listing_json) {
        const l: Listing = { run: randomUUID(), startedAt: this.now(), queue: null, entries: 0 };
        r.listing_json = JSON.stringify(l);
        this.save(r);
      }
      if (r.listing_json) {
        if (!this.takeLock()) {
          this.waiting.set(
            library,
            'Waiting while the Calibre cleanup or another job uses the disk',
          );
          continue;
        }
        this.waiting.set(library, null);
        this.listReady = library;
        return;
      }
      if (r.mode !== 'on') {
        this.waiting.set(library, null);
        continue;
      }
      if (!this.dueCount(library) && !this.emptiedFolder(library)) {
        this.waiting.set(library, null);
        continue;
      }
      const g = await this.deps.pace.gate(this.paceOwner());
      if (g.wait) {
        this.waiting.set(library, g.wait);
        this.releaseLock();
        continue;
      }
      if (!this.takeLock()) {
        this.waiting.set(library, 'Waiting while the Calibre cleanup or another job uses the disk');
        continue;
      }
      this.waiting.set(library, null);
      this.ready = { library, bytes: g.batchBytes };
      return;
    }
    this.releaseLock();
  }

  private takeLock(): boolean {
    if (!this.deps.lock.tryAcquire(OWNER, 'audio')) return false;
    if (this.deps.lock.shouldYield(OWNER)) {
      this.deps.lock.release(OWNER);
      return false;
    }
    return true;
  }

  private dueCount(library: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM calibre_trash_entries e WHERE e.library = ? AND ${this.dueWhere()}`,
        )
        .get(library, this.cutoff()) as { n: number }
    ).n;
  }

  /** A chosen old-* folder whose entries are all deleted (its folder is removed next). */
  private emptiedFolder(library: string): string | null {
    const r = this.db
      .prepare(
        `SELECT t.folder FROM calibre_trash_folders t
         WHERE t.library = ? AND t.confirmed_at IS NOT NULL AND t.removed_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM calibre_trash_entries e WHERE e.library = t.library
             AND e.folder = t.folder AND e.state IN ('listed', 'claimed', 'failed'))
           AND EXISTS (SELECT 1 FROM calibre_trash_entries e WHERE e.library = t.library
             AND e.folder = t.folder)
         LIMIT 1`,
      )
      .get(library) as { folder: string } | undefined;
    return r?.folder ?? null;
  }

  /** The sidecar should poll fast. */
  active(): boolean {
    return this.ready !== null || this.listReady !== null || this.inFlight() !== null;
  }

  ownsBatch(id: number): boolean {
    return id >= TRASH_BATCH_BASE;
  }

  // ------------------------------------------------------------------------------- batches

  /** The next batch for the sidecar, or null. */
  claim(): TrashBatch | null {
    if (this.inFlight()) return null;
    const now = this.now();
    if (this.listReady) {
      const library = this.listReady;
      this.listReady = null;
      return this.claimList(library, now);
    }
    if (this.ready) {
      const { library, bytes } = this.ready;
      this.ready = null;
      return this.claimDelete(library, bytes, now);
    }
    return null;
  }

  private newBatch(library: string, kind: 'list' | 'delete', ops: number, bytes: number): number {
    const now = this.now();
    return Number(
      this.db
        .prepare(
          `INSERT INTO calibre_trash_batches (library, kind, state, ops, bytes, claimed_at, lease_until)
           VALUES (?, ?, 'claimed', ?, ?, ?, ?)`,
        )
        .run(library, kind, ops, bytes, now, now + LEASE_SECONDS * 1000).lastInsertRowid,
    );
  }

  private claimList(library: string, _now: number): TrashBatch | null {
    const r = this.row(library);
    const l = this.listing(r);
    const folder = this.deps.folderOf(library);
    if (!l || !folder) return null;
    const rowId = this.newBatch(library, 'list', 1, 0);
    const base = {
      dst: '',
      src: null,
      size: null,
      mtimeMs: null,
      dev: null,
      ino: null,
      bytes: null,
    };
    const op: TrashOp =
      l.queue === null
        ? { id: 1, kind: 'trash_folders', ...base, trash: { library: folder } }
        : {
            id: 1,
            kind: 'trash_list',
            ...base,
            trash: {
              library: folder,
              folder: l.queue[0].folder,
              after: l.queue[0].after,
              limit: LIST_PAGE,
            },
          };
    return {
      id: TRASH_BATCH_BASE + rowId,
      kind: 'trash_list',
      leaseSeconds: LEASE_SECONDS,
      ops: [op],
    };
  }

  private claimDelete(library: string, bound: number, _now: number): TrashBatch | null {
    const folder = this.deps.folderOf(library);
    if (!folder) return null;
    const s = this.deps.settings();
    const base = {
      dst: '',
      src: null,
      size: null,
      mtimeMs: null,
      dev: null,
      ino: null,
      bytes: null,
    };
    const emptied = this.emptiedFolder(library);
    const rows = (
      this.db
        .prepare(
          `SELECT * FROM calibre_trash_entries e WHERE e.library = ? AND ${this.dueWhere()}
           ORDER BY e.folder, e.mtime_ms, e.name LIMIT ?`,
        )
        .all(library, this.cutoff(), DELETE_OPS) as {
        id: number;
        folder: string;
        name: string;
        ino: number;
        dev: number;
        mtime_ms: number;
        bytes: number;
      }[]
    ).filter(Boolean);
    const take: typeof rows = [];
    let sum = 0;
    for (const r of rows) {
      if (take.length && sum + r.bytes > bound) break;
      take.push(r);
      sum += r.bytes;
    }
    if (!take.length && !emptied) return null;
    const rowId = this.newBatch(library, 'delete', take.length || 1, sum);
    const ops: TrashOp[] = [];
    if (take.length) {
      const upd = this.db.prepare(
        `UPDATE calibre_trash_entries SET state = 'claimed', batch_id = ? WHERE id = ? AND state = 'listed'`,
      );
      this.db.transaction(() => {
        for (const r of take) upd.run(rowId, r.id);
      })();
      for (const r of take)
        ops.push({
          id: r.id,
          kind: 'trash_delete',
          ...base,
          trash: {
            library: folder,
            folder: r.folder,
            name: r.name,
            ino: r.ino,
            dev: r.dev,
            mtimeMs: r.mtime_ms,
            minAgeDays: r.folder.startsWith('old-') ? 0 : s.trashKeepDays,
          },
        });
    } else {
      ops.push({
        id: 0,
        kind: 'trash_rmdir',
        ...base,
        trash: { library: folder, folder: emptied },
      });
    }
    this.deps.pace.begin(this.paceOwner());
    return {
      id: TRASH_BATCH_BASE + rowId,
      kind: 'trash_delete',
      leaseSeconds: LEASE_SECONDS,
      pace: { pool: s.pool, slowSyncSeconds: s.slowSyncSeconds, maxBytes: Math.max(bound, sum) },
      ops,
    };
  }

  /** The sidecar's results of a batch (safe to send twice). */
  report(batchId: number, results: TrashResult[]): { accepted: number } {
    const rowId = batchId - TRASH_BATCH_BASE;
    const b = this.db.prepare('SELECT * FROM calibre_trash_batches WHERE id = ?').get(rowId) as
      | { id: number; library: string; kind: string; state: string }
      | undefined;
    if (!b) throw new Error('No such batch');
    if (b.state !== 'claimed') return { accepted: 0 };
    const now = this.now();
    let accepted = 0;
    let freed = 0;
    if (b.kind === 'list') accepted = this.listReport(b.library, results);
    else {
      const folderRemoved = results.find((r) => r.id === 0);
      let failure: string | null = null;
      this.db.transaction(() => {
        const ok = this.db.prepare(
          `UPDATE calibre_trash_entries SET state = ?, freed = ?, done_at = ?, batch_id = NULL
           WHERE id = ? AND batch_id = ? AND state = 'claimed'`,
        );
        const bad = this.db.prepare(
          `UPDATE calibre_trash_entries SET state = 'failed', error = ?, done_at = ?, batch_id = NULL
           WHERE id = ? AND batch_id = ? AND state = 'claimed'`,
        );
        for (const r of results) {
          if (r.id === 0) continue;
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
            failure ??= r.error ?? 'An entry could not be deleted';
          }
        }
        // Not reached (the sidecar stopped for disk1): handed out again later.
        this.db
          .prepare(
            `UPDATE calibre_trash_entries SET state = 'listed', batch_id = NULL WHERE batch_id = ? AND state = 'claimed'`,
          )
          .run(rowId);
        if (folderRemoved) {
          const f = this.emptiedFolder(b.library);
          if (folderRemoved.ok && f)
            this.db
              .prepare(
                'UPDATE calibre_trash_folders SET removed_at = ? WHERE library = ? AND folder = ?',
              )
              .run(now, b.library, f);
          else if (!folderRemoved.ok)
            failure ??= folderRemoved.error ?? 'The folder could not be removed';
          accepted++;
        }
      })();
      if (failure) this.pause(b.library, 'sidecar_failed', failure);
      void this.deps.pace.end(this.paceOwner(), freed);
    }
    this.db
      .prepare(
        `UPDATE calibre_trash_batches SET state = 'reported', reported_at = ?, freed = ? WHERE id = ?`,
      )
      .run(now, freed, rowId);
    this.releaseLock();
    return { accepted };
  }

  private listReport(library: string, results: TrashResult[]): number {
    const r = this.row(library);
    const l = this.listing(r);
    const res = results[0];
    if (!l || !res) return 0;
    if (!res.ok) {
      r.listing_json = null;
      this.save(r);
      this.pause(library, 'list_failed', `The trash could not be listed: ${res.error ?? 'failed'}`);
      return 1;
    }
    if (l.queue === null) {
      l.queue = (res.folders ?? []).map((folder) => ({ folder, after: null }));
    } else {
      const entries = res.trashEntries ?? [];
      const head = l.queue[0];
      const up = this.db.prepare(
        `INSERT INTO calibre_trash_entries (library, folder, name, is_dir, ino, dev, mtime_ms, bytes,
           files, seen_run) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (library, folder, name) DO UPDATE SET
           seen_run = excluded.seen_run,
           -- Another entry under the same name (Calibre trashed the book again): listed afresh.
           state = CASE WHEN calibre_trash_entries.ino != excluded.ino
                          OR calibre_trash_entries.mtime_ms != excluded.mtime_ms
                          OR calibre_trash_entries.state = 'gone'
                        THEN 'listed' ELSE calibre_trash_entries.state END,
           is_dir = excluded.is_dir, ino = excluded.ino, dev = excluded.dev,
           mtime_ms = excluded.mtime_ms, bytes = excluded.bytes, files = excluded.files`,
      );
      this.db.transaction(() => {
        for (const e of entries)
          up.run(
            library,
            head.folder,
            e.name,
            e.dir ? 1 : 0,
            e.ino,
            e.dev,
            e.mtimeMs,
            e.bytes,
            e.files,
            l.run,
          );
      })();
      l.entries += entries.length;
      if (res.more && entries.length) head.after = entries[entries.length - 1].name;
      else l.queue.shift();
    }
    if (l.queue.length === 0) {
      // Done: what the listing no longer saw is gone (Calibre restored or expired it).
      this.db
        .prepare(
          `UPDATE calibre_trash_entries SET state = 'gone', done_at = ? WHERE library = ?
             AND state IN ('listed', 'failed') AND seen_run != ?`,
        )
        .run(this.now(), library, l.run);
      r.listed_at = this.now();
      r.listing_json = null;
      this.log(`Calibre's trash of ${library}: listed ${l.entries} entries`);
    } else r.listing_json = JSON.stringify(l);
    this.save(r);
    return 1;
  }

  // ------------------------------------------------------------------------------- the card

  status(library: string) {
    this.checkLibrary(library);
    const r = this.row(library);
    const l = this.listing(r);
    const cutoff = this.cutoff();
    const folders = this.db
      .prepare(
        `SELECT e.folder,
           SUM(e.state = 'listed') AS entries,
           COALESCE(SUM(CASE WHEN e.state = 'listed' THEN e.bytes END), 0) AS bytes,
           SUM(e.state = 'listed' AND e.folder IN ('b', 'f') AND e.mtime_ms < ?) AS due,
           COALESCE(SUM(CASE WHEN e.state = 'listed' AND e.folder IN ('b', 'f') AND e.mtime_ms < ? THEN e.bytes END), 0) AS dueBytes,
           SUM(e.state IN ('deleted', 'gone')) AS deleted,
           COALESCE(SUM(CASE WHEN e.state = 'deleted' THEN e.freed END), 0) AS freed,
           SUM(e.state = 'failed') AS failed,
           MIN(CASE WHEN e.state = 'listed' THEN e.mtime_ms END) AS oldest,
           t.confirmed_at AS confirmedAt, t.removed_at AS removedAt
         FROM calibre_trash_entries e
         LEFT JOIN calibre_trash_folders t ON t.library = e.library AND t.folder = e.folder
         WHERE e.library = ? GROUP BY e.folder ORDER BY e.folder`,
      )
      .all(cutoff, cutoff, library) as {
      folder: string;
      entries: number;
      bytes: number;
      due: number;
      dueBytes: number;
      deleted: number;
      freed: number;
      failed: number;
      oldest: number | null;
      confirmedAt: number | null;
      removedAt: number | null;
    }[];
    // An old-* folder chosen for deletion: all its entries are due.
    for (const f of folders)
      if (f.folder.startsWith('old-')) {
        f.due = f.confirmedAt ? f.entries : 0;
        f.dueBytes = f.confirmedAt ? f.bytes : 0;
      }
    const run = this.db
      .prepare(
        `SELECT COALESCE(SUM(freed), 0) AS freed, COUNT(*) AS n FROM calibre_trash_entries
         WHERE library = ? AND state = 'deleted' AND done_at >= ?`,
      )
      .get(library, r.on_at ?? 0) as { freed: number; n: number };
    const left = folders.reduce((x, f) => x + f.dueBytes, 0);
    const pace = this.deps.pace.pace(this.paceOwner());
    const failures = this.db
      .prepare(
        `SELECT folder, name, error FROM calibre_trash_entries WHERE library = ? AND state = 'failed' LIMIT 20`,
      )
      .all(library) as { folder: string; name: string; error: string | null }[];
    return {
      mode: r.mode,
      folder: this.deps.folderOf(library),
      keepDays: this.deps.settings().trashKeepDays,
      listedAt: r.listed_at,
      listing: l
        ? { startedAt: l.startedAt, entries: l.entries, folder: l.queue?.[0]?.folder ?? null }
        : null,
      pause: r.pause_reason ? { reason: r.pause_reason, detail: r.pause_detail } : null,
      waiting: this.waiting.get(library) ?? null,
      folders,
      run: {
        since: r.on_at,
        deleted: run.n,
        freedBytes: run.freed,
        leftBytes: left,
        etaSeconds: pace && pace > 0 && left > 0 ? Math.round(left / pace) : null,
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
