/**
 * Calibre's trash, emptied at disk1's pace (1.7.0, disk1-paced-deletes.md; decided by the user
 * 2026-12-01). Calibre 9.18 deletes every trash entry older than 14 days in one go inside a
 * `calibredb remove` (manga-library held 120 GB due on 2026-12-12); the server hands out one
 * batch at a time when disk1 has committed the last one.
 *
 * The ONLY code of this sidecar that touches a Calibre library, and only its `.caltrash`:
 *   folders(library)          the folders of <library>/.caltrash (read only);
 *   list(library, folder, …)  one page of a trash folder's entries with their bytes (read only);
 *   deleteEntry(…)            one entry of `.caltrash/b`, `.caltrash/f` or a `.caltrash/old-*`
 *                             folder deleted, files and folders inside it, only when it is still
 *                             the listed entry (inode, device, mtime) and, in b/f, older than
 *                             the age the server asks AND this sidecar's own floor;
 *   removeFolder(…)           an emptied `.caltrash/old-*` folder removed (rmdir).
 * Never a book folder, metadata.db or anything outside `.caltrash`; never a symlink followed
 * (unlinked as a name); never another filesystem crossed. A test reads this file and checks it.
 */
import fs from 'fs/promises';
import path from 'path';
import { WriteRefused } from './writer';

/** The trash folders entries are deleted from: Calibre's two and the ones renamed aside. */
export const TRASH_FOLDER = /^(b|f|old-[A-Za-z0-9._-]{1,100})$/;
const DAY_MS = 86_400_000;

export interface TrashEntry {
  name: string;
  dir: boolean;
  ino: number;
  dev: number;
  mtimeMs: number;
  /** Bytes of the regular files inside (the space freed when none has another name). */
  bytes: number;
  files: number;
}

export interface TrashOptions {
  /** /data (the mount of /mnt/disk1/data). */
  dataDir: string;
  /** The Calibre libraries' folder under dataDir (media/books). */
  booksSubdir: string;
  /** An entry of b or f younger than this is never deleted, whatever the server asks (days). */
  minAgeDays: number;
}

function oneName(name: string, what: string): string {
  if (
    typeof name !== 'string' ||
    name === '' ||
    name === '.' ||
    name === '..' ||
    /[/\\\0]/.test(name) ||
    name.length > 255
  )
    throw new WriteRefused(`Not one ${what} name: ${String(name).slice(0, 80)}`);
  return name;
}

export class TrashWriter {
  readonly books: string;

  constructor(private readonly o: TrashOptions) {
    this.books = path.resolve(o.dataDir, o.booksSubdir);
  }

  /** <books>/<library>/.caltrash, checked: a real Calibre library folder with a real trash. */
  private async root(library: string): Promise<string> {
    oneName(library, 'library');
    if (library.startsWith('.')) throw new WriteRefused(`Not a library: ${library}`);
    const lib = path.join(this.books, library);
    const lst = await fs.lstat(lib).catch(() => null);
    if (!lst?.isDirectory() || lst.isSymbolicLink())
      throw new WriteRefused(`Not a library folder: ${library}`);
    const db = await fs.lstat(path.join(lib, 'metadata.db')).catch(() => null);
    if (!db?.isFile()) throw new WriteRefused(`Not a Calibre library (no metadata.db): ${library}`);
    const trash = path.join(lib, '.caltrash');
    const tst = await fs.lstat(trash).catch(() => null);
    if (!tst?.isDirectory() || tst.isSymbolicLink())
      throw new WriteRefused(`No trash folder in ${library}`);
    const real = await fs.realpath(trash);
    const booksReal = await fs.realpath(this.books);
    if (path.dirname(path.dirname(real)) !== booksReal)
      throw new WriteRefused(`The trash of ${library} is not inside ${this.o.booksSubdir}`);
    return trash;
  }

  private async folderPath(library: string, folder: string): Promise<string> {
    if (!TRASH_FOLDER.test(folder)) throw new WriteRefused(`Not a trash folder: ${folder}`);
    const dir = path.join(await this.root(library), folder);
    const st = await fs.lstat(dir).catch(() => null);
    if (!st) return dir;
    if (!st.isDirectory() || st.isSymbolicLink())
      throw new WriteRefused(`Not a real folder: .caltrash/${folder}`);
    return dir;
  }

  /** The folders of the library's trash (the deletable ones only). */
  async folders(library: string): Promise<string[]> {
    const trash = await this.root(library);
    const out: string[] = [];
    for (const d of await fs.readdir(trash, { withFileTypes: true }))
      if (d.isDirectory() && TRASH_FOLDER.test(d.name)) out.push(d.name);
    return out.sort();
  }

  /** Bytes and files inside an entry (read only; never follows a symlink or leaves its disk). */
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
      if (st.isFile()) bytes += st.size;
    };
    await walk(abs);
    return { bytes, files };
  }

  /** One page of a trash folder's entries (by name, after `after`), each measured. */
  async list(
    library: string,
    folder: string,
    after: string | null,
    limit: number
  ): Promise<{ entries: TrashEntry[]; more: boolean }> {
    const dir = await this.folderPath(library, folder);
    const names = (await fs.readdir(dir).catch(() => [] as string[])).sort();
    const from = after === null ? 0 : names.findIndex((n) => n > after);
    const page = from < 0 ? [] : names.slice(from, from + Math.max(1, Math.min(limit, 5000)));
    const entries: TrashEntry[] = [];
    for (const name of page) {
      const abs = path.join(dir, name);
      const st = await fs.lstat(abs).catch(() => null);
      if (!st) continue;
      const m = st.isDirectory() ? await this.measure(abs, st.dev) : null;
      entries.push({
        name,
        dir: st.isDirectory(),
        ino: st.ino,
        dev: st.dev,
        mtimeMs: Math.floor(st.mtimeMs),
        bytes: m ? m.bytes : st.isFile() ? st.size : 0,
        files: m ? m.files : 1
      });
    }
    return { entries, more: from >= 0 && from + page.length < names.length };
  }

  /**
   * One trash entry deleted (its files, then its folders, deepest first). Returns the bytes
   * freed (regular files without another name) and whether it was already gone.
   */
  async deleteEntry(
    library: string,
    folder: string,
    name: string,
    listed: { ino: number; dev: number; mtimeMs: number },
    minAgeDays: number,
    now = Date.now()
  ): Promise<{ existed: boolean; freed: number; files: number }> {
    oneName(name, 'trash entry');
    const dir = await this.folderPath(library, folder);
    const abs = path.join(dir, name);
    const st = await fs.lstat(abs).catch(() => null);
    if (!st) return { existed: true, freed: 0, files: 0 };
    if (st.ino !== listed.ino || st.dev !== listed.dev)
      throw new WriteRefused(`Not the listed entry: .caltrash/${folder}/${name}`);
    if (Math.floor(st.mtimeMs) !== listed.mtimeMs)
      throw new WriteRefused(`Changed since it was listed: .caltrash/${folder}/${name}`);
    if (folder === 'b' || folder === 'f') {
      const age = Math.max(minAgeDays, this.o.minAgeDays);
      if (now - st.mtimeMs < age * DAY_MS)
        throw new WriteRefused(
          `Younger than ${age} days: .caltrash/${folder}/${name} (Calibre may still restore it)`
        );
    }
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

  /** An emptied `.caltrash/old-*` folder removed (rmdir fails on anything left in it). */
  async removeFolder(library: string, folder: string): Promise<{ existed: boolean }> {
    if (!/^old-/.test(folder)) throw new WriteRefused(`Only an old-* trash folder: ${folder}`);
    const dir = await this.folderPath(library, folder);
    const st = await fs.lstat(dir).catch(() => null);
    if (!st) return { existed: true };
    await fs.rmdir(dir);
    return { existed: false };
  }
}
