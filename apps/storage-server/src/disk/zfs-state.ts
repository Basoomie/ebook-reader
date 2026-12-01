/**
 * How the NAS's disks are doing, read from the host's /proc (the NAS stall of 2026-12-01,
 * decisions.md; plan docs/design/disk1-paced-deletes.md). Read only, a few KB of procfs: it
 * never waits on a disk.
 *
 * - `/proc/spl/kstat/zfs/<pool>/txgs`: ZFS's last transaction groups, one line each:
 *   `txg birth state ndirty nread nwritten reads writes otime qtime wtime stime`; `birth` is in
 *   ns since boot (the clock of /proc/uptime), the four times are ns spent open, quiescing,
 *   waiting to sync and syncing; state O open, Q quiescing, W waiting, S syncing, C committed.
 *   An idle pool still commits a group every zfs_txg_timeout (5 s on the NAS, measured).
 * - `/proc/mdstat` (Unraid's own form, `key=value` lines): a parity check runs while
 *   `mdResyncPos` and `mdResync` are both non-zero; `mdResync` 0 with a position is a paused
 *   check (Unraid's ArrayOperation page reads it so; measured 2026-12-01).
 *
 * Both are visible inside the containers as on the host (measured in ttsu-storage and
 * ttsu-cleanup-link): no mount. Tests point `procDir` at a stand-in folder (ZFS_PROC_DIR).
 */
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';

export interface TxgRow {
  txg: number;
  /** ns since boot. */
  birth: number;
  state: string;
  reads: number;
  writes: number;
  otime: number;
  qtime: number;
  wtime: number;
  stime: number;
}

export interface PoolState {
  pool: string;
  /** The last committed group: its number, how long its sync took (s), how long ago it ended (s). */
  lastCommitted: { txg: number; syncSeconds: number; agoSeconds: number } | null;
  /** The group syncing now and for how long (s), with its reads so far (0 until it ends). */
  syncing: { txg: number; seconds: number } | null;
  /** The open group (the one taking writes now). */
  openTxg: number | null;
  /** Seconds since the pool last committed a group (normally at most ~5 s plus a sync). */
  behindSeconds: number;
  /** The slowest sync among the groups from `from` on (s), for a deletion's batch. */
  slowestSince(from: number): number;
}

export type ParityState =
  | { state: 'none' }
  | { state: 'running' | 'paused'; action: string | null; percent: number | null };

export interface DiskState {
  pool: PoolState | null;
  parity: ParityState;
  /** Why the pool or the parity state could not be read (the deletes then wait). */
  error: string | null;
}

const NS = 1e9;

export function parseTxgs(text: string): TxgRow[] {
  const rows: TxgRow[] = [];
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 12 || !/^\d+$/.test(f[0])) continue;
    const n = (i: number) => Number(f[i]);
    rows.push({
      txg: n(0),
      birth: n(1),
      state: f[2],
      reads: n(6),
      writes: n(7),
      otime: n(8),
      qtime: n(9),
      wtime: n(10),
      stime: n(11),
    });
  }
  return rows.sort((a, b) => a.txg - b.txg);
}

/** The pool's state from its groups at `uptime` (seconds since boot, /proc/uptime). */
export function poolState(pool: string, rows: TxgRow[], uptime: number): PoolState {
  const nowNs = uptime * NS;
  const committed = rows.filter((r) => r.state === 'C');
  const last = committed[committed.length - 1] ?? null;
  const lastEnd = last ? last.birth + last.otime + last.qtime + last.wtime + last.stime : null;
  const s = rows.find((r) => r.state === 'S') ?? null;
  const open = rows.filter((r) => r.state === 'O').pop() ?? null;
  const behind =
    lastEnd !== null
      ? Math.max(0, (nowNs - lastEnd) / NS)
      : rows.length
        ? Math.max(0, (nowNs - rows[0].birth) / NS)
        : 0;
  return {
    pool,
    lastCommitted: last
      ? {
          txg: last.txg,
          syncSeconds: last.stime / NS,
          agoSeconds: Math.max(0, (nowNs - lastEnd!) / NS),
        }
      : null,
    syncing: s
      ? {
          txg: s.txg,
          seconds: Math.max(0, (nowNs - (s.birth + s.otime + s.qtime + s.wtime)) / NS),
        }
      : null,
    openTxg: open?.txg ?? null,
    behindSeconds: behind,
    slowestSince(from: number): number {
      let m = 0;
      for (const r of committed) if (r.txg >= from) m = Math.max(m, r.stime / NS);
      return m;
    },
  };
}

export function parseMdstat(text: string): ParityState {
  const kv = new Map<string, string>();
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) kv.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const num = (k: string) => {
    const v = Number(kv.get(k));
    return Number.isFinite(v) ? v : 0;
  };
  const pos = num('mdResyncPos');
  if (pos <= 0) return { state: 'none' };
  const size = num('mdResyncSize');
  return {
    state: num('mdResync') !== 0 ? 'running' : 'paused',
    action: kv.get('mdResyncAction') ?? null,
    percent: size > 0 ? Math.min(100, (pos / size) * 100) : null,
  };
}

function parseUptime(text: string): number {
  const v = Number(text.trim().split(/\s+/)[0]);
  if (!Number.isFinite(v)) throw new Error('/proc/uptime is not readable');
  return v;
}

function build(
  pool: string,
  txgs: string | Error,
  mdstat: string | Error,
  uptime: string | Error,
): DiskState {
  let error: string | null = null;
  let p: PoolState | null = null;
  try {
    if (txgs instanceof Error) throw txgs;
    if (uptime instanceof Error) throw uptime;
    const rows = parseTxgs(txgs);
    if (!rows.length) throw new Error(`no transaction groups listed for ${pool}`);
    p = poolState(pool, rows, parseUptime(uptime));
  } catch (err) {
    error = `${pool}'s state can't be read (${(err as Error).message})`;
  }
  let parity: ParityState = { state: 'none' };
  if (mdstat instanceof Error) {
    // Unraid always has /proc/mdstat; without it a running check could not be seen.
    error ??= `the parity check's state can't be read (${mdstat.message})`;
  } else parity = parseMdstat(mdstat);
  return { pool: p, parity, error };
}

const txgsFile = (procDir: string, pool: string) =>
  path.join(procDir, 'spl', 'kstat', 'zfs', pool, 'txgs');

/** A pool name as ZFS allows it (no path parts). */
export function validPool(pool: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/.test(pool);
}

export async function readDiskState(procDir: string, pool: string): Promise<DiskState> {
  const read = (f: string) => fsp.readFile(f, 'utf8').catch((e: Error) => e);
  if (!validPool(pool))
    return { pool: null, parity: { state: 'none' }, error: `"${pool}" is not a pool name` };
  const [t, m, u] = await Promise.all([
    read(txgsFile(procDir, pool)),
    read(path.join(procDir, 'mdstat')),
    read(path.join(procDir, 'uptime')),
  ]);
  return build(pool, t, m, u);
}

/** The same, read at once (procfs never waits on a disk): the notification watcher's check. */
export function readDiskStateSync(procDir: string, pool: string): DiskState {
  const read = (f: string) => {
    try {
      return fs.readFileSync(f, 'utf8');
    } catch (e) {
      return e as Error;
    }
  };
  if (!validPool(pool))
    return { pool: null, parity: { state: 'none' }, error: `"${pool}" is not a pool name` };
  return build(
    pool,
    read(txgsFile(procDir, pool)),
    read(path.join(procDir, 'mdstat')),
    read(path.join(procDir, 'uptime')),
  );
}

/** Every pool ZFS lists (disk1, cache, …), for the alert. */
export function listPoolsSync(procDir: string): string[] {
  try {
    return fs
      .readdirSync(path.join(procDir, 'spl', 'kstat', 'zfs'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && validPool(d.name))
      .filter((d) => fs.existsSync(txgsFile(procDir, d.name)))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

/** Where /proc is (ZFS_PROC_DIR in tests and e2e; /proc on the NAS). */
export function procDir(): string {
  return (process.env.ZFS_PROC_DIR ?? '').trim() || '/proc';
}

/** "a parity check is running (34 %)" for messages. */
export function parityText(p: ParityState): string {
  if (p.state === 'none') return 'no parity check';
  const what = /check/i.test(p.action ?? '') || !p.action ? 'parity check' : 'parity operation';
  const pct =
    p.percent !== null
      ? ` (${p.percent < 1 ? p.percent.toFixed(1) : Math.floor(p.percent)} %)`
      : '';
  return `a ${what} is ${p.state === 'running' ? 'running' : 'paused'}${pct}`;
}
