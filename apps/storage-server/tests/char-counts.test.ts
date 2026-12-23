/**
 * Character counts (WP3b): the background pass, its records and the catalog API.
 * Real counts use the committed counter bundle on the web app's synthetic EPUBs,
 * whose expected values were captured from the browser import. Failure handling
 * uses a stand-in counter (same protocol, behaviour chosen by the file contents).
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { readCounterInfo } from '../src/counts/counter-bundle';
import { CharCountService } from '../src/counts/count-service';
import { forgetCounts, getCountRecord } from '../src/counts/count-records';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, migrate } from '../src/db/migrations';
import { CalibreRoot, fingerprint, FixtureBook, LibraryFixture } from './helpers/calibre-fixture';
import { enableLibrary, IndexerEnv, makeIndexerEnv } from './helpers/indexer-env';
import { makeTempDir } from './helpers/spawn-server';
import { untilFile } from './helpers/wait';
import type { CountsConfig } from '../src/config';

const WEB_FIXTURES = path.resolve(__dirname, '..', '..', 'web', 'tests', 'fixtures');
const expected = JSON.parse(
  fs.readFileSync(path.join(WEB_FIXTURES, 'synthetic.expected.json'), 'utf8'),
) as { books: Record<string, Record<string, { characters?: number; error?: string }>> };

function webEpub(name: string): Buffer {
  return fs.readFileSync(path.join(WEB_FIXTURES, name));
}

function expectedCount(name: string, mode = 'Off|restrictToAnchor=true'): number {
  return expected.books[name][mode].characters!;
}

/**
 * A stand-in for vendor/epub-count.cjs (it loads in milliseconds, unlike jsdom).
 * The EPUB's contents choose what happens: a number is the count (plus 1000 with
 * the Extended import fix, to show the settings reach the counter), HANG never
 * answers, CRASH exits, BAD throws.
 */
function fakeCounter(version = 1, reportedVersion = version): string {
  const file = path.join(makeTempDir('counter'), 'fake-count.cjs');
  fs.writeFileSync(
    file,
    `/*
 * epub-count-version: ${version}
 * build: 00000000fa4ec0de
 */
exports.EPUB_COUNT_VERSION = ${reportedVersion};
exports.countEpubForServer = async (blob, options) => {
  const text = Buffer.from(await blob.slice(0, 32).arrayBuffer()).toString('utf8').trim();
  if (text === 'HANG') {
    require('fs').writeFileSync(__filename + '.hanging', '');
    return new Promise(() => {});
  }
  if (text === 'CRASH') process.exit(3);
  if (text === 'BAD') throw new Error('not an EPUB');
  return { characters: Number(text) + (options.importHTMLFixMode === 'Extended' ? 1000 : 0) };
};
`,
  );
  return file;
}

const envs: IndexerEnv[] = [];
afterEach(async () => {
  while (envs.length) await envs.pop()!.close();
});

interface Setup {
  e: IndexerEnv;
  root: CalibreRoot;
  lib: LibraryFixture;
  libId: string;
  ids: Map<string, number>;
}

async function indexed(
  books: FixtureBook[],
  counts: Partial<CountsConfig> = {},
  counterFile?: string,
): Promise<Setup> {
  const root = new CalibreRoot();
  const lib = root.library('a');
  const ids = new Map<string, number>();
  for (const book of books) ids.set(book.title, await lib.addBook({ cover: 'none', ...book }));
  const e = makeIndexerEnv(
    root.dir,
    {},
    {},
    { config: { background: true, timeoutSeconds: 3600, ...counts }, counterFile },
  );
  envs.push(e);
  await e.indexer.start({ timer: false });
  const libId = enableLibrary(e.db, 'a');
  return { e, root, lib, libId, ids };
}

/** One indexer poll (which wakes the counter) and the whole counting pass. */
async function poll(e: IndexerEnv): Promise<void> {
  await e.indexer.tick();
  await e.counts.idle();
}

function bookId(e: IndexerEnv, title: string): string {
  return (e.db.prepare('SELECT id FROM books WHERE title = ?').get(title) as { id: string }).id;
}

async function apiBook(e: IndexerEnv, title: string) {
  const res = await request(e.app)
    .get(`/api/v1/books/${bookId(e, title)}`)
    .set('Authorization', `Bearer ${e.token()}`);
  expect(res.status).toBe(200);
  return res.body as { charCount: number | null; charCountStatus: string };
}

describe('character counts', () => {
  it("counts each EPUB with the reader's rules, reads no images and never writes to Calibre", async () => {
    const names = [
      'synthetic-epub3.epub',
      'synthetic-epub2-ncx.epub',
      'synthetic-epub3-navonly.epub',
    ];
    const { e, root, libId } = await indexed(
      names.map((name) => ({ title: name, epub: webEpub(name) })),
      { background: false },
    );
    await poll(e);
    const before = fingerprint(root.dir);

    // Indexed, not counted yet.
    for (const name of names) {
      expect(await apiBook(e, name)).toMatchObject({ charCount: null, charCountStatus: 'pending' });
    }
    const libs = await request(e.app)
      .get('/api/v1/libraries')
      .set('Authorization', `Bearer ${e.token()}`);
    expect(libs.body.libraries.find((l: { id: string }) => l.id === libId).counts).toEqual({
      counted: 0,
      pending: 3,
      errors: 0,
    });

    (e.counts as unknown as { opts: { config: CountsConfig } }).opts.config.background = true;
    await poll(e);

    for (const name of names) {
      expect(await apiBook(e, name)).toEqual(
        expect.objectContaining({ charCount: expectedCount(name), charCountStatus: 'counted' }),
      );
      const record = getCountRecord(e.db, bookId(e, name))!;
      expect(record).toMatchObject({ status: 'ok', spec: 'v1|Off|anchor', attempts: 0 });
      expect(record.build).toBe(readCounterInfo().build);
      // Only the ZIP directory and the text entries are read, never the whole file.
      expect(record.bytesRead).toBeGreaterThan(0);
      expect(record.bytesRead).toBeLessThan(webEpub(name).length);
    }
    const list = await request(e.app)
      .get('/api/v1/books')
      .set('Authorization', `Bearer ${e.token()}`);
    expect(list.body.books.map((b: { charCountStatus: string }) => b.charCountStatus)).toEqual([
      'counted',
      'counted',
      'counted',
    ]);
    const after = await request(e.app)
      .get('/api/v1/libraries')
      .set('Authorization', `Bearer ${e.token()}`);
    expect(after.body.libraries.find((l: { id: string }) => l.id === libId).counts).toEqual({
      counted: 3,
      pending: 0,
      errors: 0,
    });
    expect(fingerprint(root.dir)).toEqual(before);

    // Nothing to do on the next poll.
    const processed = e.counts.processed;
    await poll(e);
    expect(e.counts.processed).toBe(processed);
  });

  it('counts again when the EPUB changes (keeping the old count meanwhile) or the spec changes', async () => {
    const { e, root, lib, ids } = await indexed(
      [{ title: 'Book', epub: Buffer.from('12') }],
      {},
      fakeCounter(),
    );
    const setBackground = (on: boolean) => {
      (e.counts as unknown as { opts: { config: CountsConfig } }).opts.config.background = on;
    };
    await poll(e);
    expect(await apiBook(e, 'Book')).toMatchObject({ charCount: 12, charCountStatus: 'counted' });

    // Calibre replaces the EPUB; until the pass runs the old count is shown as pending.
    lib.replaceEpub(ids.get('Book')!, Buffer.from('345'));
    lib.age();
    setBackground(false);
    await poll(e);
    expect(await apiBook(e, 'Book')).toMatchObject({ charCount: 12, charCountStatus: 'pending' });
    setBackground(true);
    await poll(e);
    expect(await apiBook(e, 'Book')).toMatchObject({ charCount: 345, charCountStatus: 'counted' });

    // Other import settings: a new spec, so the book is counted again with them.
    const extended = new CharCountService({
      db: e.db,
      calibreDir: root.dir,
      config: { ...e.counts['opts'].config, background: true, importFixMode: 'Extended' },
      counterFile: e.counts.counter.file,
      log: () => {},
    });
    try {
      expect(extended.spec).toBe('v1|Extended|anchor');
      expect(extended.pending(10).map((b) => b.bookId)).toEqual([bookId(e, 'Book')]);
      extended.wake();
      await extended.idle();
    } finally {
      await extended.stop();
    }
    expect(getCountRecord(e.db, bookId(e, 'Book'))).toMatchObject({
      spec: 'v1|Extended|anchor',
      characters: 1345,
    });
    // A server still configured with the old settings sees that count as out of date.
    expect((await apiBook(e, 'Book')).charCountStatus).toBe('pending');
  });

  it('records failures, keeps them until the source changes or a retry, and blames each book only', async () => {
    const counter = fakeCounter();
    const { e, lib, ids } = await indexed(
      [
        { title: 'Good', epub: Buffer.from('12') },
        { title: 'Bad', epub: Buffer.from('BAD') },
        { title: 'Gone', epub: Buffer.from('3') },
      ],
      {},
      counter,
    );
    fs.unlinkSync(lib.epubFile(ids.get('Gone')!));
    await poll(e);

    expect(await apiBook(e, 'Good')).toMatchObject({ charCount: 12, charCountStatus: 'counted' });
    expect(await apiBook(e, 'Bad')).toMatchObject({ charCount: null, charCountStatus: 'error' });
    expect(getCountRecord(e.db, bookId(e, 'Bad'))).toMatchObject({
      status: 'error',
      errorCode: 'bad_epub',
      error: 'not an EPUB',
      attempts: 1,
    });
    expect(getCountRecord(e.db, bookId(e, 'Gone'))).toMatchObject({
      errorCode: 'file_missing',
      attempts: 1,
    });

    // Not tried again on the next poll.
    const processed = e.counts.processed;
    await poll(e);
    expect(e.counts.processed).toBe(processed);

    // `cli counts retry` forgets the failures: tried again (and still failing).
    expect(forgetCounts(e.db, { errors: true })).toBe(2);
    await poll(e);
    expect(e.counts.processed).toBe(processed + 2);

    // The user fixes the book in Calibre: counted.
    lib.replaceEpub(ids.get('Bad')!, Buffer.from('77'));
    lib.age();
    await poll(e);
    expect(await apiBook(e, 'Bad')).toMatchObject({ charCount: 77, charCountStatus: 'counted' });
  });

  it('keeps a count when reading the book again for its language fails', async () => {
    const { e, lib, ids } = await indexed(
      [{ title: 'Good', epub: Buffer.from('12') }],
      {},
      fakeCounter(),
    );
    await poll(e);
    const id = bookId(e, 'Good');
    // As the update leaves an English book counted before: its text not read for its language.
    const unread = () =>
      e.db.prepare('UPDATE char_counts SET text_language = NULL WHERE book_id = ?').run(id);
    unread();
    fs.writeFileSync(lib.epubFile(ids.get('Good')!), 'BAD');
    await poll(e);
    expect(await apiBook(e, 'Good')).toMatchObject({ charCount: 12, charCountStatus: 'counted' });
    expect(getCountRecord(e.db, id)).toMatchObject({ status: 'ok', textLanguage: null });

    // Not tried again on every poll.
    fs.writeFileSync(lib.epubFile(ids.get('Good')!), '12');
    await poll(e);
    expect(getCountRecord(e.db, id)!.textLanguage).toBeNull();
  });

  // 2026-11-28 live: the manga move re-binds a book's source to manga-library before that
  // library's index has its new folder, so the counter found no file at the old path; when the
  // index then gave the new path, the moved copy (made before the failure) was taken for "the
  // file that failure was made from" and the failure was kept. 5,211 books stayed uncounted.
  it('never takes a file found later for the file a "file missing" failure was made from', async () => {
    const { e, lib, ids } = await indexed(
      [{ title: 'Gone', epub: Buffer.from('3') }],
      {},
      fakeCounter(),
    );
    const id = ids.get('Gone')!;
    const file = lib.epubFile(id);
    fs.unlinkSync(file);
    await poll(e);
    expect(getCountRecord(e.db, bookId(e, 'Gone'))).toMatchObject({
      errorCode: 'file_missing',
      fileBytes: null,
    });

    // The file is there now, older than the failure, and Calibre's key moved on.
    fs.writeFileSync(file, '45');
    const past = new Date(Date.now() - 3_600_000);
    fs.utimesSync(file, past, past);
    lib.setTitle(id, 'Gone');
    lib.age();
    await poll(e);
    expect(await apiBook(e, 'Gone')).toMatchObject({ charCount: 45, charCountStatus: 'counted' });
  });

  it('waits for the index of a source a cleanup re-bound, instead of failing on its old path', async () => {
    const { e, lib, ids } = await indexed(
      [{ title: 'Moved', epub: Buffer.from('12') }],
      {},
      fakeCounter(),
    );
    await poll(e);
    expect(await apiBook(e, 'Moved')).toMatchObject({ charCount: 12 });

    // As the manga move leaves it (move-handoff.ts): the old library's path, no hashes, no
    // last_modified, until the new library's index rewrites the row. The new copy is older.
    const id = ids.get('Moved')!;
    lib.replaceEpub(id, Buffer.from('345'));
    const past = new Date(Date.now() - 3_600_000);
    fs.utimesSync(lib.epubFile(id), past, past);
    lib.age();
    e.db
      .prepare(
        `UPDATE book_sources SET file_path = 'Old/Moved (77028)/Moved - Old.epub', meta_hash = NULL,
           meta2_hash = NULL, calibre_last_modified = NULL WHERE book_id = ?`,
      )
      .run(bookId(e, 'Moved'));
    const processed = e.counts.processed;
    e.counts.wake();
    await e.counts.idle();
    expect(e.counts.processed).toBe(processed);
    expect(getCountRecord(e.db, bookId(e, 'Moved'))).toMatchObject({
      status: 'ok',
      characters: 12,
    });

    await poll(e);
    expect(await apiBook(e, 'Moved')).toMatchObject({ charCount: 345, charCountStatus: 'counted' });
  });

  it('counts again the "file missing" failures an earlier version kept for a file that is there', async () => {
    const { e, root } = await indexed(
      [{ title: 'Stuck', epub: Buffer.from('12') }],
      {},
      fakeCounter(),
    );
    await poll(e);
    // What the earlier version left: the current key and the file's identity on a failure.
    e.db
      .prepare(
        `UPDATE char_counts SET status = 'error', error_code = 'file_missing', characters = NULL,
           error = 'ENOENT', attempts = 1 WHERE book_id = ?`,
      )
      .run(bookId(e, 'Stuck'));
    e.db.prepare('UPDATE books SET char_count = NULL WHERE id = ?').run(bookId(e, 'Stuck'));
    expect((await apiBook(e, 'Stuck')).charCountStatus).toBe('error');

    const restarted = new CharCountService({
      db: e.db,
      calibreDir: root.dir,
      config: { ...e.counts['opts'].config, background: true },
      counterFile: e.counts.counter.file,
      log: () => {},
    });
    try {
      restarted.wake();
      await restarted.idle();
    } finally {
      await restarted.stop();
    }
    expect(await apiBook(e, 'Stuck')).toMatchObject({ charCount: 12, charCountStatus: 'counted' });
  });

  it('counts again the picture-only books an older counter build failed, never one this build failed', async () => {
    const { e, root } = await indexed(
      [
        { title: 'Old', epub: Buffer.from('12') },
        { title: 'Now', epub: Buffer.from('123') },
        { title: 'Other', epub: Buffer.from('1234') },
      ],
      {},
      fakeCounter(),
    );
    await poll(e);
    const fail = (title: string, error: string, build: string) =>
      e.db
        .prepare(
          `UPDATE char_counts SET status = 'error', error_code = 'bad_epub', characters = NULL,
             error = ?, build = ?, attempts = 1 WHERE book_id = ?`,
        )
        .run(error, build, bookId(e, title));
    const spine = 'Unable to find valid body content while parsing EPUB';
    fail('Old', spine, 'older-build');
    fail('Now', spine, e.counts.counter.build);
    fail('Other', 'item toc.xhtml not found', 'older-build');
    for (const t of ['Old', 'Now', 'Other'])
      e.db.prepare('UPDATE books SET char_count = NULL WHERE id = ?').run(bookId(e, t));

    const restarted = new CharCountService({
      db: e.db,
      calibreDir: root.dir,
      config: { ...e.counts['opts'].config, background: true },
      counterFile: e.counts.counter.file,
      log: () => {},
    });
    try {
      restarted.wake();
      await restarted.idle();
    } finally {
      await restarted.stop();
    }
    expect(await apiBook(e, 'Old')).toMatchObject({ charCount: 12, charCountStatus: 'counted' });
    expect((await apiBook(e, 'Now')).charCountStatus).toBe('error');
    expect((await apiBook(e, 'Other')).charCountStatus).toBe('error');
  });

  it('replaces a counter that hangs or crashes and carries on with the next book', async () => {
    const { e } = await indexed(
      [
        { title: 'Hang', epub: Buffer.from('HANG') },
        { title: 'Crash', epub: Buffer.from('CRASH') },
        { title: 'Fine', epub: Buffer.from('5') },
      ],
      // eslint-disable-next-line no-restricted-syntax -- the limit this test expects to run out; it starts once the counter is ready, so the other books' few milliseconds of counting never near it
      { timeoutSeconds: 3 },
      fakeCounter(),
    );
    await poll(e);
    expect(getCountRecord(e.db, bookId(e, 'Hang'))).toMatchObject({
      errorCode: 'timeout',
      error: 'no result after 3 s',
    });
    expect(getCountRecord(e.db, bookId(e, 'Crash'))).toMatchObject({ errorCode: 'crashed' });
    expect(getCountRecord(e.db, bookId(e, 'Crash'))!.error).toContain('code 3');
    expect(await apiBook(e, 'Fine')).toMatchObject({ charCount: 5, charCountStatus: 'counted' });
  });

  it('pauses after too many crashes in a row instead of marking every book', async () => {
    const { e } = await indexed(
      [1, 2, 3, 4].map((n) => ({ title: `Crash ${n}`, epub: Buffer.from('CRASH') })),
      { maxConsecutiveFailures: 2 },
      fakeCounter(),
    );
    await poll(e);
    const failed = e.db.prepare("SELECT COUNT(*) AS n FROM char_counts WHERE status = 'error'");
    expect((failed.get() as { n: number }).n).toBe(2);
    expect(e.logs.filter((l) => l.includes('counting paused'))).toHaveLength(1);
  });

  it('blames no book when the counter cannot start, and reports it once', async () => {
    const { e } = await indexed([{ title: 'Book', epub: Buffer.from('1') }], {}, fakeCounter(1, 2));
    await poll(e);
    await poll(e);
    expect(e.db.prepare('SELECT COUNT(*) AS n FROM char_counts').get()).toEqual({ n: 0 });
    const reports = e.logs.filter((l) => l.includes('the counter cannot start'));
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain('reports version 2 but its header says 1');
    expect(await apiBook(e, 'Book')).toMatchObject({ charCountStatus: 'pending' });
  });

  it('stops a count in progress without recording it', async () => {
    // The count never ends, and its own limit is an hour: a stop that waited for the count
    // instead of dropping it would never return.
    const counter = fakeCounter();
    const { e } = await indexed(
      [{ title: 'Hang', epub: Buffer.from('HANG') }],
      { timeoutSeconds: 3600 },
      counter,
    );
    await e.indexer.tick();
    await untilFile(`${counter}.hanging`);
    await e.counts.stop();
    expect(e.db.prepare('SELECT COUNT(*) AS n FROM char_counts').get()).toEqual({ n: 0 });
  });
});

describe('migration 6', () => {
  it('adds char_counts to a version-5 database and keeps the books', () => {
    const file = path.join(makeTempDir('db'), 'ttsu.db');
    const db = new Database(file);
    for (const m of MIGRATIONS.filter((m) => m.version <= 5)) db.exec(m.sql);
    db.pragma('user_version = 5');
    db.prepare(
      "INSERT INTO libraries (id, folder, name, enabled, available, discovered_at, updated_at) VALUES ('l', 'a', 'A', 0, 1, 1, 1)",
    ).run();
    db.prepare(
      "INSERT INTO books (id, library_id, title, added_at, created_at, updated_at) VALUES ('b', 'l', 'T', 1, 1, 1)",
    ).run();
    expect(migrate(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(db.prepare('SELECT id, char_count FROM books').all()).toEqual([
      { id: 'b', char_count: null },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM char_counts').get()).toEqual({ n: 0 });
    db.close();
  });
});
