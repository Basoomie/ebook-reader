// The arrivals' compare reads the libraries' picture books stage 3 lacks pages for. Run 34
// (2026-12-01) never left that step: books whose EPUB was rewritten after stage 3 read its text
// (part C's metadata embed) were read again on every call, since their pages were compared with
// stage 3's older size and mtime. The step must end, whatever the books are like.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// The NAS's share layer makes each file check wait (0.46 s on the NAS, run 66): a stand-in wait.
const statWait = { ms: 0 };
vi.mock('../src/calibre/source-fs', async (orig) => {
  const real = await orig<typeof import('../src/calibre/source-fs')>();
  return {
    ...real,
    statFile: async (file: string) => {
      if (statWait.ms) await new Promise((r) => setTimeout(r, statWait.ms));
      return real.statFile(file);
    },
  };
});
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { ensureLibraryPictures } from '../src/cleanup/arrivals/pictures';
import { SourcePacer } from '../src/cleanup/arrivals/sources-fs';
import type { SnapshotBook } from '../src/cleanup/stage1';
import type { Stage3Reader } from '../src/counts/book-text-worker';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'lib-a';

function setup() {
  const dir = makeTempDir('arr-libpics');
  const s = initCleanupDatabase(dir);
  if (!s.ok) throw new Error(s.error);
  const db = s.db;
  const libDir = path.join(dir, 'library');
  const cacheDir = path.join(dir, 'cache');
  const books = new Map<number, SnapshotBook>();
  const add = (id: number, opts: { file?: boolean; stale?: boolean; pages?: boolean } = {}) => {
    const rel = `Author/Book ${id} (${id})/book.epub`;
    const abs = path.join(libDir, rel);
    const size = 1000 + id;
    let mtime = 1_700_000_000_000;
    if (opts.file !== false) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.alloc(size));
      fs.utimesSync(abs, mtime / 1000, mtime / 1000);
      const st = fs.statSync(abs);
      mtime = Math.floor(st.mtimeMs);
    }
    // Stage 3's text facts: the file as it was (a rewritten file has another size and mtime now).
    const factSize = opts.stale ? size - 7 : size;
    const factMtime = opts.stale ? mtime - 60_000 : mtime;
    db.prepare(
      `INSERT INTO text_facts (library_id, calibre_id, calibre_uuid, file_path, size, mtime_ms,
         samples, image_only, quality_size, quality_mtime_ms, images_json)
       VALUES (?, ?, ?, ?, ?, ?, '[]', 1, ?, ?, ?)`,
    ).run(
      LIB,
      id,
      `u${id}`,
      rel,
      factSize,
      factMtime,
      opts.pages ? factSize : null,
      opts.pages ? factMtime : null,
      opts.pages ? '[{"h":"0"}]' : null,
    );
    books.set(id, {
      calibreId: id,
      uuid: `u${id}`,
      title: `Book ${id}`,
      timestamp: null,
      lastModified: null,
      filePath: rel,
      formats: ['EPUB'],
      tags: [],
    });
  };
  return { db, libDir, cacheDir, books, add };
}

function fakeReader(fail: Set<string>, reads: string[]): Stage3Reader {
  return {
    pictures: async (file: string) => {
      reads.push(path.basename(path.dirname(file)));
      if ([...fail].some((f) => file.includes(f)))
        return { ok: false, code: 'read_failed', message: 'not a zip' };
      return {
        ok: true,
        data: { images: [{ h: '1' }], vertical: true, coverSide: null, bytesRead: 10 },
      };
    },
  } as unknown as Stage3Reader;
}

describe("the arrivals' read of the library's picture books always ends", () => {
  it('a rewritten file, a book that cannot be read and a missing file: read once, then nothing left', async () => {
    const t = setup();
    t.add(1, { pages: true }); // current: nothing to read
    t.add(2, { stale: true }); // rewritten after stage 3 read its text (run 34's 66 books)
    t.add(3); // never read
    t.add(4); // can't be read
    t.add(5, { file: false }); // not there (the next snapshot)
    const reads: string[] = [];
    const reader = fakeReader(new Set(['Book 4 (4)']), reads);
    const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
    const call = () =>
      ensureLibraryPictures(t.db, t.cacheDir, reader, lib, new SourcePacer(0), () => false, {
        limit: 200,
      });
    expect(await call()).toEqual({ left: 0, pending: 3 });
    expect(reads.sort()).toEqual(['Book 2 (2)', 'Book 3 (3)', 'Book 4 (4)']);
    // Again: nothing is read twice, nothing is left.
    reads.length = 0;
    expect(await call()).toEqual({ left: 0, pending: 0 });
    expect(reads).toEqual([]);
    const row = (id: number) =>
      t.db
        .prepare('SELECT images_json, quality_error FROM text_facts WHERE calibre_id = ?')
        .get(id) as { images_json: string | null; quality_error: string | null };
    expect(row(2).images_json).toBe('[{"h":"1"}]');
    expect(row(4)).toMatchObject({ images_json: null });
    expect(row(4).quality_error).toMatch(/^read_failed/);
  });

  it('counts down in parts of `limit`', async () => {
    const t = setup();
    for (let id = 1; id <= 5; id++) t.add(id);
    const reads: string[] = [];
    const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
    const call = () =>
      ensureLibraryPictures(
        t.db,
        t.cacheDir,
        fakeReader(new Set(), reads),
        lib,
        new SourcePacer(0),
        () => false,
        { limit: 2 },
      );
    expect(await call()).toEqual({ left: 3, pending: 5 });
    expect(await call()).toEqual({ left: 1, pending: 3 });
    expect(await call()).toEqual({ left: 0, pending: 1 });
    expect(await call()).toEqual({ left: 0, pending: 0 });
  });

  it('a reader process that stopped or crashed is not the bookâ€™s fault: tried again next call', async () => {
    const t = setup();
    t.add(1);
    let crash = true;
    const reader = {
      pictures: async () =>
        crash
          ? { ok: false, code: 'crashed', message: 'exit 1' }
          : { ok: true, data: { images: [], vertical: null, coverSide: null, bytesRead: 1 } },
    } as unknown as Stage3Reader;
    const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
    const call = () =>
      ensureLibraryPictures(t.db, t.cacheDir, reader, lib, new SourcePacer(0), () => false, {
        limit: 200,
      });
    expect(await call()).toBeNull();
    crash = false;
    expect(await call()).toEqual({ left: 0, pending: 1 });
  });

  // Run 66 (2026-12-09): 601 file checks one at a time outlasted the run's 5-minute stream on
  // every call, so no call ever read a book. Checked together, the same books are read in the
  // same order, and a call ends inside its time.
  it('file checks wait together: the same reads in the same order, within the time', async () => {
    const make = () => {
      const t = setup();
      for (let id = 1; id <= 40; id++) t.add(id, { stale: id % 2 === 0, pages: id % 3 === 0 });
      return t;
    };
    const run = async (atOnce: number, budgetMs: number) => {
      const t = make();
      const reads: string[] = [];
      const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
      const end = Date.now() + budgetMs;
      const out = await ensureLibraryPictures(
        t.db,
        t.cacheDir,
        fakeReader(new Set(['Book 7 (7)']), reads),
        lib,
        new SourcePacer(0),
        () => Date.now() > end,
        { limit: 200, atOnce },
      );
      const rows = t.db
        .prepare(
          'SELECT calibre_id, quality_size, images_json, quality_error IS NOT NULL e FROM text_facts ORDER BY calibre_id',
        )
        .all();
      return { out, reads, rows };
    };
    statWait.ms = 40;
    try {
      // One at a time: 40 checks of 40 ms outlast a 1 s budget, nothing is read (run 66).
      const slow = await run(1, 1000);
      expect(slow.out).toBeNull();
      expect(slow.reads).toEqual([]);
      // Together: done well inside it, every book read once.
      const fast = await run(16, 1000);
      // The 27 books without pages.
      expect(fast.out).toEqual({ left: 0, pending: 27 });
      // The same result as one at a time with all the time it needs.
      const whole = await run(1, 60_000);
      expect(fast.out).toEqual(whole.out);
      expect(fast.reads).toEqual(whole.reads);
      expect(fast.rows).toEqual(whole.rows);
    } finally {
      statWait.ms = 0;
    }
  });

  // Run 66 after the fix above: the books were read one at a time (13 s each), ~70 an hour. They
  // are read several at a time now, with the same rows saved; a call cut short keeps and counts
  // what it read, and the next call reads only the rest.
  it('reads several books at a time: the same rows, and a call cut short counts what it read', async () => {
    const make = () => {
      const t = setup();
      for (let id = 1; id <= 30; id++) t.add(id, { stale: id % 2 === 0, pages: id % 5 === 0 });
      return t;
    };
    const slowReader = (reads: string[], peak: { now: number; max: number }) =>
      ({
        pictures: async (file: string) => {
          peak.now++;
          peak.max = Math.max(peak.max, peak.now);
          await new Promise((r) => setTimeout(r, 15));
          peak.now--;
          reads.push(path.basename(path.dirname(file)));
          if (file.includes('Book 9 (9)'))
            return { ok: false, code: 'read_failed', message: 'not a zip' };
          const id = Number(/\((\d+)\)/.exec(file)![1]);
          return {
            ok: true,
            data: {
              images: [{ h: String(id) }],
              vertical: id % 2 === 0,
              coverSide: id,
              bytesRead: 10,
            },
          };
        },
      }) as unknown as Stage3Reader;
    const rowsOf = (t: ReturnType<typeof make>) =>
      t.db
        .prepare(
          `SELECT calibre_id, quality_size, quality_mtime_ms, images_json, vertical, cover_side,
                  quality_error IS NOT NULL e FROM text_facts ORDER BY calibre_id`,
        )
        .all();
    const run = async (readsAtOnce: number, stopAt = Infinity) => {
      const t = make();
      const reads: string[] = [];
      const stop = () => reads.length >= stopAt;
      const peak = { now: 0, max: 0 };
      const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
      const out = await ensureLibraryPictures(
        t.db,
        t.cacheDir,
        slowReader(reads, peak),
        lib,
        new SourcePacer(0),
        stop,
        { limit: 200, atOnce: 16, readsAtOnce },
      );
      return { t, out, reads, peak, lib };
    };
    const one = await run(1);
    const six = await run(6);
    expect(one.peak.max).toBe(1);
    expect(six.peak.max).toBe(6);
    expect(six.out).toEqual(one.out);
    // Every book but the 6 with pages (5, 10, ... 30).
    expect(six.out).toEqual({ left: 0, pending: 24 });
    expect([...six.reads].sort()).toEqual([...one.reads].sort());
    expect(rowsOf(six.t)).toEqual(rowsOf(one.t));

    // Cut short after the first reads: what was read is saved and counted.
    const cut = await run(6, 8);
    expect(cut.out?.stopped).toBe(true);
    const readFirst = cut.reads.length;
    expect(readFirst).toBeGreaterThanOrEqual(8);
    expect(readFirst).toBeLessThan(24);
    expect(cut.out).toMatchObject({ pending: 24, left: 24 - readFirst });
    // The next call reads only the rest, and the rows end as in one whole call.
    const rest: string[] = [];
    const out2 = await ensureLibraryPictures(
      cut.t.db,
      cut.t.cacheDir,
      slowReader(rest, { now: 0, max: 0 }),
      cut.lib,
      new SourcePacer(0),
      () => false,
      { limit: 200, atOnce: 16, readsAtOnce: 6 },
    );
    expect(out2).toEqual({ left: 0, pending: 24 - readFirst });
    expect(rest.filter((r) => cut.reads.includes(r))).toEqual([]);
    expect([...cut.reads, ...rest].sort()).toEqual([...one.reads].sort());
    expect(rowsOf(cut.t).map((r) => ({ ...(r as object), quality_at: 0 }))).toEqual(
      rowsOf(one.t).map((r) => ({ ...(r as object), quality_at: 0 })),
    );
  });
});
