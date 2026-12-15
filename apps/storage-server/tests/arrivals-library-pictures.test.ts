// The arrivals' compare reads the libraries' picture books stage 3 lacks pages for. Run 34
// (2026-12-01) never left that step: books whose EPUB was rewritten after stage 3 read its text
// (part C's metadata embed) were read again on every call, since their pages were compared with
// stage 3's older size and mtime. The step must end, whatever the books are like.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { ensureLibraryPictures } from '../src/cleanup/arrivals/pictures';
import { openStage3Cache } from '../src/cleanup/stage3';
import { SourcePacer } from '../src/cleanup/arrivals/sources-fs';
import type { SnapshotBook } from '../src/cleanup/stage1';
import type { Stage3Reader } from '../src/counts/book-text-worker';
import { makeTempDir } from './helpers/spawn-server';
import { watchWaits } from './helpers/timers';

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
    expect(await call()).toEqual({ left: 0, pending: 3, stopped: false });
    expect(reads.sort()).toEqual(['Book 2 (2)', 'Book 3 (3)', 'Book 4 (4)']);
    // Again: nothing is read twice, nothing is left.
    reads.length = 0;
    expect(await call()).toEqual({ left: 0, pending: 0, stopped: false });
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
    expect(await call()).toEqual({ left: 3, pending: 5, stopped: false });
    expect(await call()).toEqual({ left: 1, pending: 3, stopped: false });
    expect(await call()).toEqual({ left: 0, pending: 1, stopped: false });
    expect(await call()).toEqual({ left: 0, pending: 0, stopped: false });
  });

  it('a reader process that stopped or crashed is not the book’s fault: tried again next call', async () => {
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
    expect(await call()).toEqual({ left: 0, pending: 1, stopped: false });
  });

  it("copies a current book's stored pages to the index cache (read by id, not with every row)", async () => {
    const t = setup();
    t.add(1, { pages: true });
    const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
    const r = await ensureLibraryPictures(
      t.db,
      t.cacheDir,
      fakeReader(new Set(), []),
      lib,
      new SourcePacer(0),
      () => false,
      { limit: 200 },
    );
    expect(r).toEqual({ left: 0, pending: 0, stopped: false });
    const cache = openStage3Cache(t.cacheDir);
    try {
      expect(
        cache
          .prepare('SELECT facts FROM pictures WHERE library_id = ? AND calibre_id = 1')
          .get(LIB),
      ).toEqual({ facts: '[{"h":"0"}]' });
    } finally {
      cache.close();
    }
  });
});

describe("run 66: the library's picture books are read a little at every call", () => {
  it('a stream that ends part way keeps its reads and counts the books not checked yet', async () => {
    const t = setup();
    for (let id = 1; id <= 6; id++) t.add(id);
    t.add(7, { pages: true });
    const reads: string[] = [];
    const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
    let budget = 0;
    const call = (n: number) => {
      budget = n;
      // The stream ends after `n` reads (the check comes before each book).
      return ensureLibraryPictures(
        t.db,
        t.cacheDir,
        fakeReader(new Set(), reads),
        lib,
        new SourcePacer(0),
        () => reads.length >= budget,
        { limit: 200 },
      );
    };
    // Two reads, then the stream ends: 4 books to read are left, unchecked ones counted (book 7
    // is current: never counted).
    expect(await call(2)).toEqual({ left: 4, pending: 6, stopped: true });
    expect(reads).toEqual(['Book 1 (1)', 'Book 2 (2)']);
    // The next call goes on from the third book: nothing is read twice.
    expect(await call(5)).toEqual({ left: 1, pending: 4, stopped: true });
    expect(await call(100)).toEqual({ left: 0, pending: 1, stopped: false });
    expect(reads).toEqual([1, 2, 3, 4, 5, 6].map((i) => `Book ${i} (${i})`));
  });

  it("reads from disk1's own path when the file is there, else from the library folder", async () => {
    const t = setup();
    t.add(1);
    t.add(2);
    // The disk path holds book 1 only (same bytes, size and mtime).
    const readDir = path.join(path.dirname(t.libDir), 'disk1-books');
    const rel = t.books.get(1)!.filePath;
    fs.mkdirSync(path.dirname(path.join(readDir, rel)), { recursive: true });
    fs.copyFileSync(path.join(t.libDir, rel), path.join(readDir, rel));
    const st = fs.statSync(path.join(t.libDir, rel));
    fs.utimesSync(path.join(readDir, rel), st.atime, st.mtime);
    const files: string[] = [];
    const reader = {
      pictures: async (file: string) => {
        files.push(file);
        return { ok: true, data: { images: [], vertical: null, coverSide: null, bytesRead: 1 } };
      },
    } as unknown as Stage3Reader;
    const lib = { libraryId: LIB, libDir: t.libDir, readDir, books: t.books };
    expect(
      await ensureLibraryPictures(t.db, t.cacheDir, reader, lib, new SourcePacer(0), () => false, {
        limit: 200,
      }),
    ).toEqual({ left: 0, pending: 2, stopped: false });
    expect(files).toEqual([path.join(readDir, rel), path.join(t.libDir, t.books.get(2)!.filePath)]);
  });

  it('waits before a read while the server lags, then reads', async () => {
    const t = setup();
    t.add(1);
    const reads: string[] = [];
    const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
    let lagging = 2;
    const pause = () => lagging-- > 0;
    // The 1 s waits fire at once; the test sees each one asked for.
    const waits = watchWaits({ skip: (ms) => ms === 1000 });
    const result = await ensureLibraryPictures(
      t.db,
      t.cacheDir,
      fakeReader(new Set(), reads),
      lib,
      new SourcePacer(0),
      () => false,
      { limit: 200, pause },
    ).finally(() => waits.stop());
    expect(result).toEqual({ left: 0, pending: 1, stopped: false });
    expect(reads).toEqual(['Book 1 (1)']);
    // Two lagging answers: two waits of 1 s before the read.
    expect(waits.fired).toBe(2);
    expect(lagging).toBe(-1);
  });

  it('a stream that ends while it waits for the server reads nothing and keeps the book left', async () => {
    const t = setup();
    t.add(1);
    const reads: string[] = [];
    const lib = { libraryId: LIB, libDir: t.libDir, books: t.books };
    let looks = 0;
    expect(
      await ensureLibraryPictures(
        t.db,
        t.cacheDir,
        fakeReader(new Set(), reads),
        lib,
        new SourcePacer(0),
        () => looks > 0,
        { limit: 200, pause: () => (looks++, true) },
      ),
    ).toEqual({ left: 1, pending: 1, stopped: true });
    expect(reads).toEqual([]);
  });
});
