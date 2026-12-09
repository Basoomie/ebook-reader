/**
 * The English cleanup's cached Goodreads pages, by the book each page is about (2026-12-09).
 *
 * Part D asks Goodreads by ISBN only (`isbn:<isbn>`, stage4/en/analysis.ts), and by every ISBN it
 * heard of a book: the book's own and those another record (Amazon's, Google's) gives. A book's
 * saved Goodreads id is then often the book of a page asked by an ISBN Calibre doesn't carry, so
 * the first fill's keys (`show:<id>`, the book's Calibre ISBNs) missed 168 of english-library's
 * 365 saved ids whose page was in the cache. This index finds a saved id's page wherever it was
 * asked: each page is named by its own `getBookByLegacyId` argument, and `parseGoodreadsRating`
 * still reads a page only when its book is the saved id's.
 *
 * Built off the event loop's long paths: the folder is listed and each new or changed file read
 * and decompressed asynchronously, a turn between files; a file seen before with the same size and
 * time is not read again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliDecompress } from 'node:zlib';

const unbrotli = promisify(brotliDecompress);
const nextTurn = () => new Promise<void>((r) => setImmediate(r));

/** The book a Goodreads page is about: the argument of its `getBookByLegacyId` query. */
const BOOK_ID_RE = /getBookByLegacyId\(\{\\"legacyId\\":\\"(\d+)\\"\}\)/;

export function goodreadsPageBookId(html: string): string | null {
  const m = BOOK_ID_RE.exec(html);
  return m ? m[1] : null;
}

/** The Goodreads queue site's folder under CACHE_DIR/cleanup (service.ts `fetchCacheFile`). */
const FOLDER = path.join('fetch', 'goodreads');

export class GoodreadsPages {
  /** Relative file -> what it was when read and the book id it names (null: none). */
  private readonly files = new Map<string, { size: number; mtime: number; id: string | null }>();
  private busy: Promise<void> | null = null;

  /** Reads the files added or changed since the last look; one look at a time. */
  refresh(root: string): Promise<void> {
    if (!this.busy) this.busy = this.look(root).finally(() => (this.busy = null));
    return this.busy;
  }

  /** Every book id with a page, and its pages (relative to CACHE_DIR/cleanup). */
  byBook(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const [file, f] of this.files) {
      if (!f.id) continue;
      const list = out.get(f.id);
      if (list) list.push(file);
      else out.set(f.id, [file]);
    }
    return out;
  }

  private async look(root: string): Promise<void> {
    const seen = new Set<string>();
    const top = path.join(root, FOLDER);
    let dirs: fs.Dirent[];
    try {
      dirs = await fs.promises.readdir(top, { withFileTypes: true });
    } catch {
      this.files.clear();
      return;
    }
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      let names: string[];
      try {
        names = await fs.promises.readdir(path.join(top, d.name));
      } catch {
        continue;
      }
      for (const name of names) {
        if (!name.endsWith('.br')) continue;
        const rel = path.join(FOLDER, d.name, name);
        seen.add(rel);
        const abs = path.join(root, rel);
        let st: fs.Stats;
        try {
          st = await fs.promises.stat(abs);
        } catch {
          continue;
        }
        const mtime = Math.round(st.mtimeMs);
        const known = this.files.get(rel);
        if (known && known.size === st.size && known.mtime === mtime) continue;
        let id: string | null = null;
        try {
          id = goodreadsPageBookId((await unbrotli(await fs.promises.readFile(abs))).toString());
        } catch {
          // unreadable file: no book
        }
        this.files.set(rel, { size: st.size, mtime, id });
        await nextTurn();
      }
    }
    for (const rel of [...this.files.keys()]) if (!seen.has(rel)) this.files.delete(rel);
  }
}
