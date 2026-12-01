/**
 * The pace of every bulk delete on disk1 (disk1-paced-deletes.md, after the NAS stall of
 * 2026-12-01: english-old's 73 GB deleted in one go during a parity check made one sync of
 * disk1 take 49 minutes; every write waited and shfs hung every share).
 *
 * One rule for every deleter (the audiobook switch's old library, Calibre's trash), and one
 * delete batch out at a time across them. Before a batch is handed out:
 *  1. a running parity check makes it wait (a paused one doesn't: each batch looks again);
 *  2. a sync slower than `slowSyncSeconds` (the one running now, or the last one) makes it wait;
 *  3. after the previous batch, `commitGroups` groups born after its report must have committed
 *     (a large file's frees run on over a few groups).
 * A batch frees at most `deleteBatchGb` (counted from the listed sizes); a batch whose groups
 * synced slower than half the slow mark halves the next one (down to 256 MB), quick ones double
 * it back up to the setting.
 *
 * Fails closed: when the pool's state can't be read, nothing is deleted.
 */
import { readDiskState, parityText, type DiskState } from '../disk/zfs-state';
import type { DiskSettings } from './settings';

const MIN_BATCH = 256 * 1024 * 1024;
/** How long one reading of /proc is reused (the deleters' loops look about once a second). */
const READ_CACHE_MS = 500;

export interface PaceGate {
  /** Why the next delete batch must wait (plain words), or null: it may go now. */
  wait: string | null;
  /** The bytes the next batch may free. */
  batchBytes: number;
  state: DiskState;
}

export interface PaceDeps {
  settings: () => DiskSettings;
  procDir: string;
  read?: (procDir: string, pool: string) => Promise<DiskState>;
  now?: () => number;
}

export class DiskPace {
  private readonly read: (procDir: string, pool: string) => Promise<DiskState>;
  private readonly now: () => number;
  private cache: { at: number; pool: string; state: DiskState } | null = null;
  /** The deleter whose batch is out now. */
  private out: { owner: string; since: number } | null = null;
  /** The last reported batch: the pool's open group then (its frees are in it or later). */
  private after: { owner: string; openTxg: number | null; at: number } | null = null;
  private bytes: number | null = null;
  /** The last few batches' freed bytes and when they ended (the cards' pace). */
  private readonly marks: { at: number; bytes: number; owner: string }[] = [];

  constructor(private readonly deps: PaceDeps) {
    this.read = deps.read ?? readDiskState;
    this.now = deps.now ?? Date.now;
  }

  async state(): Promise<DiskState> {
    const pool = this.deps.settings().pool;
    const now = this.now();
    if (this.cache && this.cache.pool === pool && now - this.cache.at < READ_CACHE_MS)
      return this.cache.state;
    const state = await this.read(this.deps.procDir, pool);
    this.cache = { at: now, pool, state };
    return state;
  }

  /** The bytes the next batch may free (the setting, or less after a slow sync). */
  batchBytes(): number {
    const max = Math.max(MIN_BATCH, this.deps.settings().deleteBatchGb * 1024 ** 3);
    if (this.bytes === null || this.bytes > max) this.bytes = max;
    return this.bytes;
  }

  /** Whether `owner` may hand out a delete batch now, and if not why. */
  async gate(owner: string): Promise<PaceGate> {
    const s = this.deps.settings();
    const state = await this.state();
    const batchBytes = this.batchBytes();
    const wait = (w: string): PaceGate => ({ wait: w, batchBytes, state });
    if (this.out && this.out.owner !== owner) return wait('Waiting for another deletion’s batch');
    if (state.error || !state.pool) return wait(`Waiting: ${state.error ?? 'no disk state'}`);
    const p = state.pool;
    if (state.parity.state === 'running')
      return wait(
        `Waiting while ${parityText(state.parity)}: nothing is deleted until it ends or pauses`,
      );
    if (p.syncing && p.syncing.seconds > s.slowSyncSeconds)
      return wait(
        `Waiting for ${p.pool} to finish writing (this write has taken ${secs(p.syncing.seconds)})`,
      );
    if (p.behindSeconds > Math.max(30, s.slowSyncSeconds * 6))
      return wait(`Waiting for ${p.pool}: nothing committed for ${secs(p.behindSeconds)}`);
    if (p.lastCommitted && p.lastCommitted.syncSeconds > s.slowSyncSeconds)
      return wait(
        `Waiting for ${p.pool} to be quick again (its last write took ${secs(p.lastCommitted.syncSeconds)})`,
      );
    const a = this.after;
    if (a && a.openTxg === null) {
      // The state could not be read at the report: count from the group open now.
      a.openTxg = p.openTxg ?? p.lastCommitted?.txg ?? null;
      return wait(`Waiting for ${p.pool} to commit the last batch`);
    }
    if (a && a.openTxg !== null && p.lastCommitted) {
      const target = a.openTxg + s.commitGroups;
      if (p.lastCommitted.txg < target)
        return wait(
          `Waiting for ${p.pool} to commit the last batch (${Math.max(0, p.lastCommitted.txg - a.openTxg)} of ${s.commitGroups} groups)`,
        );
      // Done: halve after a slow commit, double back after a quick one.
      const slowest = p.slowestSince(a.openTxg);
      const max = Math.max(MIN_BATCH, s.deleteBatchGb * 1024 ** 3);
      if (slowest > s.slowSyncSeconds / 2) this.bytes = Math.max(MIN_BATCH, this.batchBytes() / 2);
      else if (slowest < s.slowSyncSeconds / 4) this.bytes = Math.min(max, this.batchBytes() * 2);
      this.after = null;
    }
    return { wait: null, batchBytes: this.batchBytes(), state };
  }

  /** A batch of `owner` was handed out. */
  begin(owner: string): void {
    this.out = { owner, since: this.now() };
  }

  /** `owner`'s batch was reported (or its lease ran out): its frees are now ZFS's to commit. */
  async end(owner: string, freedBytes: number): Promise<void> {
    if (this.out?.owner === owner) this.out = null;
    this.cache = null;
    let openTxg: number | null = null;
    try {
      openTxg = (await this.state()).pool?.openTxg ?? null;
    } catch {
      openTxg = null;
    }
    const at = this.now();
    // Unknown (unreadable): the next gate waits on the readable state anyway.
    this.after = { owner, openTxg, at };
    this.marks.push({ at, bytes: freedBytes, owner });
    while (this.marks.length > 200) this.marks.shift();
  }

  /** Forgets `owner`'s batch without a report (a stopped run). */
  cancel(owner: string): void {
    if (this.out?.owner === owner) this.out = null;
  }

  /** Bytes per second freed by `owner` over the last `windowMs` (waits included), or null. */
  pace(owner: string, windowMs = 30 * 60_000): number | null {
    const now = this.now();
    const m = this.marks.filter((x) => x.owner === owner && now - x.at <= windowMs);
    if (m.length < 2) return null;
    const span = (m[m.length - 1].at - m[0].at) / 1000;
    if (span <= 0) return null;
    // The first mark's bytes were freed before the window's start.
    const bytes = m.slice(1).reduce((x, y) => x + y.bytes, 0);
    return bytes / span;
  }
}

export function secs(s: number): string {
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 120) return `${Math.round(s)} s`;
  return `${Math.round(s / 60)} min`;
}
