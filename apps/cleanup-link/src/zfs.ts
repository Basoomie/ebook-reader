/**
 * The sidecar's own look at disk1 between deleted entries (1.7.0, disk1-paced-deletes.md): the
 * server paces the batches, and the sidecar stops a batch at once when a parity check starts or
 * the pool's sync turns slow. Read only, from /proc (the same view as on the host, measured in
 * this container 2026-12-01); the same rules as the server's src/disk/zfs-state.ts (both are
 * tested on the same fixtures there).
 */
import fs from 'fs/promises';
import path from 'path';

export interface DiskLook {
  /** Why deleting must stop now, or null. */
  stop: string | null;
}

/** The pool's state now: a running parity check, a slow sync, or an unreadable state stops. */
export async function lookAtDisk(
  procDir: string,
  pool: string,
  slowSyncSeconds: number
): Promise<DiskLook> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,254}$/.test(pool))
    return { stop: `"${pool}" is not a pool name` };
  let txgs: string;
  let mdstat: string;
  let uptime: string;
  try {
    [txgs, mdstat, uptime] = await Promise.all([
      fs.readFile(path.join(procDir, 'spl', 'kstat', 'zfs', pool, 'txgs'), 'utf8'),
      fs.readFile(path.join(procDir, 'mdstat'), 'utf8'),
      fs.readFile(path.join(procDir, 'uptime'), 'utf8')
    ]);
  } catch (err) {
    return { stop: `${pool}'s state can't be read (${(err as Error).message})` };
  }
  const kv = new Map<string, string>();
  for (const line of mdstat.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) kv.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  const n = (k: string) => Number(kv.get(k) ?? 0) || 0;
  if (n('mdResyncPos') > 0 && n('mdResync') !== 0) return { stop: 'a parity check is running' };
  const now = Number(uptime.trim().split(/\s+/)[0]) * 1e9;
  if (!Number.isFinite(now)) return { stop: '/proc/uptime is not readable' };
  let lastC: number[] | null = null;
  for (const line of txgs.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 12 || !/^\d+$/.test(f[0])) continue;
    const v = f.map(Number);
    if (f[2] === 'S') {
      const syncing = (now - (v[1] + v[8] + v[9] + v[10])) / 1e9;
      if (syncing > slowSyncSeconds)
        return { stop: `${pool} has been writing for ${syncing.toFixed(1)} s` };
    }
    if (f[2] === 'C' && (!lastC || v[0] > lastC[0])) lastC = v;
  }
  if (!lastC) return { stop: `no transaction groups listed for ${pool}` };
  if (lastC[11] / 1e9 > slowSyncSeconds)
    return { stop: `${pool}'s last write took ${(lastC[11] / 1e9).toFixed(1)} s` };
  return { stop: null };
}
