/**
 * The cleanup's quarantine, trimmed at disk1's pace (1.8.0, docs/design/quarantine-trim.md;
 * approved by the user 2026-12-09, "Keep it, auto-trim", 30 days by default).
 *
 * The apply sidecar writes a folder per batch into the quarantine (data/backups/
 * calibre-quarantine) and never deletes one. The server decides which folders are old enough
 * and no longer needed; this sidecar deletes them one batch at a time, as it empties Calibre's
 * trash (trash.ts).
 *
 * The ONLY code of this sidecar that touches the quarantine:
 *   list(after, limit)   one page of the quarantine's folders with their bytes (read only);
 *   deleteFolder(…)      one folder deleted, files and folders inside it, only when it is a
 *                        direct child of the quarantine named like a batch (a batch UUID or
 *                        `arrivals-<n>`), still the listed folder (inode, device, mtime), its
 *                        batch.json naming the same batch (UUID folders), and older than the age
 *                        the server asks AND this sidecar's own floor.
 * Never anything outside the quarantine, never the quarantine itself; never a symlink followed
 * (unlinked as a name); never another filesystem crossed. A test reads this file and checks it.
 */
import fs from 'fs/promises';
import path from 'path';
import { WriteRefused } from './writer';

/** The names of the quarantine's batch folders (apply batches and new-arrivals add batches). */
export const QUARANTINE_FOLDER =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|arrivals-[1-9][0-9]{0,15})$/;
const DAY_MS = 86_400_000;

export interface QuarantineFolder {
  name: string;
  ino: number;
  dev: number;
  mtimeMs: number;
  /** Bytes of the regular files inside (the space freed when none has another name). */
  bytes: number;
  files: number;
  /** A UUID folder's batch.json `id` (null when it has none or it can't be read). */
  batchId: string | null;
}

export interface QuarantineOptions {
  /** /data (the mount of /mnt/disk1/data). */
  dataDir: string;
  /** The quarantine under dataDir (backups/calibre-quarantine). */
  subdir: string;
  /** A folder younger than this is never deleted, whatever the server asks (days). */
  minAgeDays: number;
}

export class QuarantineWriter {
  readonly dir: string;

  constructor(private readonly o: QuarantineOptions) {
    this.dir = path.resolve(o.dataDir, o.subdir);
  }

  /** The quarantine folder, checked: a real folder inside dataDir, not a link. */
  private async root(): Promise<string> {
    const st = await fs.lstat(this.dir).catch(() => null);
    if (!st?.isDirectory() || st.isSymbolicLink())
      throw new WriteRefused(`No quarantine folder: ${this.o.subdir}`);
    const real = await fs.realpath(this.dir);
    const data = await fs.realpath(this.o.dataDir);
    if (real === data || !real.startsWith(data + path.sep))
      throw new WriteRefused(`The quarantine is not inside the data folder: ${this.o.subdir}`);
    return this.dir;
  }

  /** A UUID folder's batch.json id (read only). */
  private async batchJsonId(abs: string): Promise<string | null> {
    try {
      const st = await fs.lstat(path.join(abs, 'batch.json'));
      if (!st.isFile() || st.size > 64 * 1024) return null;
      const j = JSON.parse(await fs.readFile(path.join(abs, 'batch.json'), 'utf8')) as {
        id?: unknown;
      };
      return typeof j.id === 'string' ? j.id : null;
    } catch {
      return null;
    }
  }

  /** Bytes and files inside a folder (read only; never follows a symlink or leaves its disk). */
  private async measure(abs: string, dev: number): Promise<{ bytes: number; files: number }> {
    let bytes = 0;
    let files = 0;
    const walk = async (p: string): Promise<void> => {
      const st = await fs.lstat(p).catch(() => null);
      if (!st || st.dev !== dev) return;
      if (st.isDirectory()) {
        for (const n of await fs.readdir(p).catch(() => [] as string[]))
          await walk(path.join(p, n));
        return;
      }
      files++;
      if (st.isFile() && st.nlink === 1) bytes += st.size;
    };
    for (const n of await fs.readdir(abs).catch(() => [] as string[]))
      await walk(path.join(abs, n));
    return { bytes, files };
  }

  /** One page of the quarantine's batch folders (by name, after `after`), each measured. */
  async list(
    after: string | null,
    limit: number
  ): Promise<{ folders: QuarantineFolder[]; more: boolean }> {
    const root = await this.root();
    const names = (await fs.readdir(root).catch(() => [] as string[]))
      .filter((n) => QUARANTINE_FOLDER.test(n))
      .sort();
    const from = after === null ? 0 : names.findIndex((n) => n > after);
    const page = from < 0 ? [] : names.slice(from, from + Math.max(1, Math.min(limit, 1000)));
    const folders: QuarantineFolder[] = [];
    for (const name of page) {
      const abs = path.join(root, name);
      const st = await fs.lstat(abs).catch(() => null);
      if (!st?.isDirectory() || st.isSymbolicLink()) continue;
      const m = await this.measure(abs, st.dev);
      folders.push({
        name,
        ino: st.ino,
        dev: st.dev,
        mtimeMs: Math.floor(st.mtimeMs),
        bytes: m.bytes,
        files: m.files,
        batchId: name.startsWith('arrivals-') ? null : await this.batchJsonId(abs)
      });
    }
    return { folders, more: from >= 0 && from + page.length < names.length };
  }

  /**
   * One batch folder deleted (its files, then its folders, deepest first). Returns the bytes
   * freed (regular files without another name) and whether it was already gone.
   */
  async deleteFolder(
    name: string,
    listed: { ino: number; dev: number; mtimeMs: number },
    minAgeDays: number,
    now = Date.now()
  ): Promise<{ existed: boolean; freed: number; files: number }> {
    if (typeof name !== 'string' || !QUARANTINE_FOLDER.test(name))
      throw new WriteRefused(`Not a quarantine batch folder: ${String(name).slice(0, 80)}`);
    const root = await this.root();
    const abs = path.join(root, name);
    const st = await fs.lstat(abs).catch(() => null);
    if (!st) return { existed: true, freed: 0, files: 0 };
    if (!st.isDirectory() || st.isSymbolicLink())
      throw new WriteRefused(`Not a real folder: ${name}`);
    if (st.ino !== listed.ino || st.dev !== listed.dev)
      throw new WriteRefused(`Not the listed folder: ${name}`);
    if (Math.floor(st.mtimeMs) !== listed.mtimeMs)
      throw new WriteRefused(`Changed since it was listed: ${name}`);
    const age = Math.max(minAgeDays, this.o.minAgeDays);
    if (now - st.mtimeMs < age * DAY_MS)
      throw new WriteRefused(`Younger than ${age} days: ${name}`);
    if (!name.startsWith('arrivals-') && (await this.batchJsonId(abs)) !== name)
      throw new WriteRefused(`Its batch.json doesn't name this batch: ${name}`);
    let freed = 0;
    let files = 0;
    const remove = async (p: string): Promise<void> => {
      const s = await fs.lstat(p).catch(() => null);
      if (!s) return;
      if (s.dev !== st.dev) throw new WriteRefused(`Another filesystem inside: ${p}`);
      if (s.isDirectory()) {
        for (const n of await fs.readdir(p)) await remove(path.join(p, n));
        await fs.rmdir(p);
        return;
      }
      if (s.isFile() && s.nlink === 1) freed += s.size;
      files++;
      await fs.unlink(p);
    };
    await remove(abs);
    return { existed: false, freed, files };
  }
}
