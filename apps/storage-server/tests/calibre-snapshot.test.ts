import Database from 'better-sqlite3';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  configureSnapshotCopy,
  configureSnapshotLockWarning,
  snapshotMetadataDb,
  SnapshotFailed,
  SnapshotPostponed,
  SnapshotSkipped,
} from '../src/calibre/snapshot';
import { copyWithoutLock, maxStepPagesFor, nextStepPages } from '../src/calibre/snapshot-worker';
import { CalibreRoot, fingerprint } from './helpers/calibre-fixture';
import { makeTempDir } from './helpers/spawn-server';
import { until } from './helpers/wait';

// Lets a test pretend metadata.db changed between the stat before and after the copy.
const statHook = vi.hoisted(() => ({ bumpAfter: -1, calls: 0 }));
vi.mock('../src/calibre/source-fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/calibre/source-fs')>();
  return {
    ...actual,
    statFile: async (file: string) => {
      const st = await actual.statFile(file);
      if (st && file.endsWith('metadata.db')) {
        statHook.calls++;
        if (statHook.bumpAfter >= 0 && statHook.calls > statHook.bumpAfter) {
          return { ...st, mtimeMs: st.mtimeMs + 1000 };
        }
      }
      return st;
    },
  };
});

async function sourceLibrary() {
  const root = new CalibreRoot();
  const lib = root.library('a');
  await lib.addBook({ title: 'One' });
  return { root, lib };
}

// A copy's time limit in these tests: an hour. Only the test of the limit itself sets a short one;
// a busy PC never runs a good copy past it, and a copy that never ends fails at the hang limit.
const HOUR = 3_600_000;

describe('metadata.db snapshot', () => {
  it('copies metadata.db with the backup API and leaves the source untouched', async () => {
    statHook.bumpAfter = -1;
    const { root, lib } = await sourceLibrary();
    const before = fingerprint(root.dir);
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    const res = await snapshotMetadataDb(lib.dbFile, dest, { timeoutMs: HOUR });
    expect(res.libraryUuid).toBe(lib.uuid);
    expect(fs.existsSync(dest)).toBe(true);
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false);
    expect(fingerprint(root.dir)).toEqual(before);
  });

  it('discards the copy when metadata.db changed while it was copied', async () => {
    const { lib } = await sourceLibrary();
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    statHook.calls = 0;
    statHook.bumpAfter = 1; // the first stat is real, the one after the copy differs
    try {
      await expect(snapshotMetadataDb(lib.dbFile, dest, { timeoutMs: HOUR })).rejects.toThrow(
        SnapshotSkipped,
      );
    } finally {
      statHook.bumpAfter = -1;
    }
    expect(fs.existsSync(dest)).toBe(false);
    expect(fs.readdirSync(path.dirname(dest))).toEqual([]);
  });

  it('keeps the previous snapshot when a new copy fails', async () => {
    const { lib } = await sourceLibrary();
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    await snapshotMetadataDb(lib.dbFile, dest, { timeoutMs: HOUR });
    const good = fs.readFileSync(dest);
    fs.writeFileSync(`${lib.dbFile}-journal`, '');
    await expect(snapshotMetadataDb(lib.dbFile, dest, { timeoutMs: HOUR })).rejects.toThrow(
      /journal/,
    );
    expect(fs.readFileSync(dest).equals(good)).toBe(true);
  });

  it('gives up on a copy that takes too long', async () => {
    const { lib } = await sourceLibrary();
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    await expect(snapshotMetadataDb(lib.dbFile, dest, { timeoutMs: -1 })).rejects.toThrow(
      /took longer/,
    );
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false);
  });

  it('rejects files that are not a Calibre library', async () => {
    const dir = makeTempDir('calibre');
    const notDb = path.join(dir, 'metadata.db');
    fs.writeFileSync(notDb, 'hello');
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    await expect(snapshotMetadataDb(notDb, dest, { timeoutMs: HOUR })).rejects.toThrow(
      SnapshotFailed,
    );
  });
});

describe('a metadata.db Calibre writes every few milliseconds (NAS 2026-11-15)', () => {
  async function busyLibrary() {
    const { root, lib } = await sourceLibrary();
    // Big enough for many 100-page steps (~8 MB).
    const db = new Database(lib.dbFile);
    db.exec('CREATE TABLE IF NOT EXISTS filler (x BLOB)');
    const ins = db.prepare('INSERT INTO filler VALUES (?)');
    db.transaction(() => {
      for (let i = 0; i < 2000; i++) ins.run(Buffer.alloc(4000, i % 255));
    })();
    return { root, lib, db };
  }

  it('copies it in steps sized to the disk while it keeps changing', async () => {
    statHook.bumpAfter = -1;
    const { lib, db } = await busyLibrary();
    const touch = db.prepare('UPDATE books SET title = ? WHERE id = 1');
    let n = 0;
    // 50 commits a second (Calibre's backlog commits about once a second). Every 2 ms, Windows'
    // disk syncs keep the writer's lock taken nearly all the time and a copy that never waits
    // long for it is postponed: the next test.
    const writer = setInterval(() => touch.run(`t${n++}`), 20);
    try {
      const dest = path.join(makeTempDir('cache'), 'snap.db');
      // From memory a step grows to the whole file within a few steps, so the copy gets
      // through between two writes (before 2026-11-26 100-page steps never did).
      // An hour's limit: the bug (steps that never get between two writes) never ends, and the
      // test fails at its hang limit; a busy PC only makes a good copy slower. No clock.
      const res = await snapshotMetadataDb(lib.dbFile, dest, {
        timeoutMs: HOUR,
        allowChanging: true,
        lockFreeTries: 0,
      });
      expect(res.libraryUuid).toBe(lib.uuid);
      const copy = new Database(res.file, { readonly: true });
      expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
      expect((copy.prepare('SELECT COUNT(*) n FROM filler').get() as { n: number }).n).toBe(2000);
      copy.close();
    } finally {
      clearInterval(writer);
      db.close();
    }
  });

  it('is postponed, never copied in one long step, when Calibre writes between every few steps (2026-11-28)', async () => {
    statHook.bumpAfter = -1;
    const { lib, db } = await busyLibrary();
    const touch = db.prepare('UPDATE books SET title = ? WHERE id = 1');
    let n = 0;
    const writer = setInterval(() => touch.run(`t${n++}`), 2);
    const dir = makeTempDir('cache');
    const dest = path.join(dir, 'snap.db');
    try {
      // Steps held to about 1 ms stand in for a slow disk: the copy needs many steps, Calibre
      // writes between them, and it is given up rather than finished under one long lock.
      const copy = () =>
        snapshotMetadataDb(lib.dbFile, dest, {
          timeoutMs: HOUR,
          allowChanging: true,
          lockFreeTries: 0,
          maxLockMs: 1,
          budgetMs: 300,
        }).catch((e: unknown) => e);
      // The first look can meet the writer's journal of the moment (its own "try later",
      // before any step): look again, as the callers do.
      let err = await copy();
      for (let i = 0; i < 5 && /journal file is present/.test((err as Error).message); i++)
        err = await copy();
      expect(err).toBeInstanceOf(SnapshotPostponed);
      expect(err).toBeInstanceOf(SnapshotSkipped); // the callers' "try later"
      expect((err as Error).message).toMatch(
        /^Calibre kept writing metadata.db: 0 lock-free read\(s\) and \d+ short-lock backup\(s\) in \d+ s found it changed \(last: (Calibre wrote between two steps 3 times|out of time)\)$/,
      );
    } finally {
      clearInterval(writer);
      db.close();
    }
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('step sizes (2026-11-28)', () => {
  it('sizes each step to half the longest lock at the last step pace, at most double the last', () => {
    // From memory: 256 pages in 2 ms → double (512), not the 128,000 the pace allows.
    expect(nextStepPages(256, 2, 2_000)).toBe(512);
    // A cold disk (the NAS: 1 MiB in about 200 ms): 1,280 pages fit in 1 s; it grows there.
    expect(nextStepPages(256, 200, 2_000)).toBe(512);
    expect(nextStepPages(2_048, 1_600, 2_000)).toBe(1_280);
    // A disk that stalls: 256 pages took 5 s → 51 pages, never below 16.
    expect(nextStepPages(256, 5_000, 2_000)).toBe(51);
    expect(nextStepPages(256, 60_000, 2_000)).toBe(16);
  });

  it('never reads more pages in one step than fit in the lock at a cold disk pace (2026-11-29)', () => {
    // The NAS: steps grew 256 → 16,384 pages while metadata.db was in memory (0.05 ms a page);
    // read cold (0.75-1.3 ms a page) such a step held the lock 12.2 s and Calibre refused a write.
    const cap = maxStepPagesFor(2_000, 1.3);
    expect(cap).toBe(1_538);
    let pages = 256;
    for (let i = 0; i < 12; i++) pages = nextStepPages(pages, pages * 0.05, 2_000, cap);
    expect(pages).toBe(cap);
    // At the cold pace the capped step stays inside the lock budget.
    expect(cap * 1.3).toBeLessThanOrEqual(2_000);
    // Without the cap it grows far past it (the sizing deployed until now).
    let old = 256;
    for (let i = 0; i < 12; i++) old = nextStepPages(old, old * 0.05, 2_000);
    expect(old).toBeGreaterThanOrEqual(16_384);
    // Never below the smallest step.
    expect(maxStepPagesFor(2_000, 10_000)).toBe(16);
  });
});

/** A database of about `mb` MB (4 KiB pages) to copy. */
function bigDatabase(mb: number): string {
  const file = path.join(makeTempDir('calibre'), 'metadata.db');
  const db = new Database(file);
  db.exec(
    "CREATE TABLE library_id (id INTEGER PRIMARY KEY, uuid TEXT); INSERT INTO library_id (uuid) VALUES ('u-1')",
  );
  db.exec('CREATE TABLE filler (x BLOB)');
  const ins = db.prepare('INSERT INTO filler VALUES (?)');
  db.transaction(() => {
    for (let i = 0; i < mb * 256; i++) ins.run(Buffer.alloc(4000, i % 255));
  })();
  db.close();
  return file;
}

/** Keeps this thread's event loop busy: every turn runs 50 ms of synchronous work. */
function busyLoop(): () => void {
  let on = true;
  const turn = () => {
    const end = Date.now() + 50;
    // eslint-disable-next-line no-restricted-syntax -- the test keeps the thread busy on purpose; nothing is checked against the clock here
    while (Date.now() < end);
    if (on) setTimeout(turn, 0);
  };
  setTimeout(turn, 0);
  return () => {
    on = false;
  };
}

describe('a busy server (NAS 2026-11-26: the copy took longer than 600 s)', () => {
  it('copies on its own thread: a busy main thread no longer slows the copy', async () => {
    statHook.bumpAfter = -1;
    const source = bigDatabase(20); // about 5,000 pages: 50 steps of 100 pages
    const stop = busyLoop();
    try {
      // The cause, shown with better-sqlite3 itself: on the calling thread each 100-page step
      // waits for a turn of its event loop (here 50 ms of other work, or the timer's own
      // minimum on Linux), so the copy's 50 steps take at least about 20 ms each.
      const inThread = new Database(source, { readonly: true });
      let steps = 0;
      const started = Date.now();
      await inThread.backup(path.join(makeTempDir('cache'), 'in-thread.db'), {
        progress: () => {
          steps += 1;
          return 100;
        },
      });
      // eslint-disable-next-line no-restricted-syntax -- a lower bound showing better-sqlite3's own cost: a busy PC only makes it longer
      const inThreadMs = Date.now() - started;
      inThread.close();
      expect(steps).toBeGreaterThan(40);
      expect(inThreadMs / steps).toBeGreaterThanOrEqual(20);

      // The fix: the same copy on a worker thread, while the main thread is just as busy.
      const dest = path.join(makeTempDir('cache'), 'snap.db');
      // The bug is the copy's steps on this (busy) thread: SQLite's backup is never called here.
      // A clock can't tell that from a busy PC; this can.
      const onThisThread = vi.spyOn(Database.prototype, 'backup');
      const res = await snapshotMetadataDb(source, dest, {
        timeoutMs: HOUR,
        lockFreeTries: 0,
      });
      expect(onThisThread).not.toHaveBeenCalled();
      onThisThread.mockRestore();
      expect(res.libraryUuid).toBe('u-1');
      expect(res.steps).toBeGreaterThan(1);
    } finally {
      stop();
    }
  });

  it('returns the SHA-256 of the copy when asked', async () => {
    const source = bigDatabase(2);
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    const res = await snapshotMetadataDb(source, dest, { timeoutMs: HOUR, hash: true });
    const sha = createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
    expect(res.sha256).toBe(sha);
  });

  it('a copy past its time limit is stopped and leaves no temporary file', async () => {
    const source = bigDatabase(20);
    const dir = makeTempDir('cache');
    const dest = path.join(dir, 'snap.db');
    // eslint-disable-next-line no-restricted-syntax -- the limit this test expects to run out
    await expect(snapshotMetadataDb(source, dest, { timeoutMs: 1 })).rejects.toThrow(
      /took longer than/,
    );
    // The stopped thread's file goes once the thread has stopped.
    await until(
      'waiting while fs.readdirSync(dir).length > 0',
      () => !(fs.readdirSync(dir).length > 0),
    );
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('removes a temporary file an older server left behind', async () => {
    const source = bigDatabase(1);
    const dir = makeTempDir('cache');
    const dest = path.join(dir, 'snap.db');
    fs.writeFileSync(`${dest}.tmp`, 'left behind');
    await snapshotMetadataDb(source, dest, { timeoutMs: HOUR });
    expect(fs.readdirSync(dir)).toEqual(['snap.db']);
  });
});

describe("Calibre's lock (2026-11-27: Calibre's start failed with 'database is locked')", () => {
  it('copies a metadata.db nobody writes without taking any lock', async () => {
    const source = bigDatabase(2);
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    const res = await snapshotMetadataDb(source, dest, { timeoutMs: HOUR });
    expect(res.lockFree).toBe(true);
    expect(res.lockMs).toBe(0);
    expect(res.steps).toBe(0);
    expect(res.libraryUuid).toBe('u-1');
    expect(fs.readFileSync(dest).equals(fs.readFileSync(source))).toBe(true);
  });

  it('never keeps a lock-free read while a journal file is there', () => {
    const source = bigDatabase(1);
    fs.writeFileSync(`${source}-journal`, '');
    const tmp = path.join(makeTempDir('cache'), 'x.tmp');
    expect(copyWithoutLock(source, tmp)).toBe(false);
  });

  it('never keeps a lock-free read that a commit landed in the middle of', () => {
    // The commit comes right after the first 1 MB chunk, at a set point (no race with a timer):
    // the copy then holds that chunk from before the commit and the rest from after it.
    const source = bigDatabase(3);
    const tmp = path.join(makeTempDir('cache'), 'x.tmp');
    expect(copyWithoutLock(source, tmp)).toBe(true); // nothing in between: kept
    const writer = new Database(source);
    const read = fs.readSync.bind(fs) as (...a: unknown[]) => number;
    let calls = 0;
    const spy = vi.spyOn(fs, 'readSync').mockImplementation(((...args: unknown[]) => {
      const n = read(...args);
      // Call 1 is the header, call 2 the first chunk.
      if (++calls === 2)
        writer.prepare('UPDATE filler SET x = zeroblob(4000) WHERE rowid IN (1, 700)').run();
      return n;
    }) as never);
    try {
      expect(copyWithoutLock(source, tmp)).toBe(false);
      expect(calls).toBeGreaterThan(2); // the commit came while the file was still being read
    } finally {
      spy.mockRestore();
      writer.close();
    }
  });

  describe('a write that begins and ends at any two points of a lock-free read (2026-12-24)', () => {
    // The test below failed once on a busy PC: a copy held rows of two commits. Calibre's write
    // began between two of the reader's looks (journal, header). Here a write begins right after
    // the reader's i-th file call and ends right after its j-th, for every i <= j: no clock, no
    // race. A copy that is kept must be the file as it was before the write or after it.
    interface Write {
      begin(): void;
      end(): void;
    }

    /** Runs one lock-free read per pair of points; returns the pairs whose kept copy is mixed. */
    function mixedCopies(source: string, write: Write): { mixed: string[]; kept: number } {
      const tmp = path.join(makeTempDir('cache'), 'x.tmp');
      const names = ['existsSync', 'openSync', 'readSync', 'fstatSync'] as const;
      const real = Object.fromEntries(names.map((n) => [n, fs[n]])) as Record<
        (typeof names)[number],
        (...a: unknown[]) => unknown
      >;
      const mixed: string[] = [];
      let kept = 0;
      let calls = 1;
      for (let i = 0; i < calls; i++) {
        for (let j = i; j < calls; j++) {
          // Last written long ago, so a write now moves the file's time on any clock.
          fs.utimesSync(source, 1_600_000_000, 1_600_000_000);
          const before = fs.readFileSync(source);
          const seen: string[] = [];
          let state: 'before' | 'writing' | 'done' = 'before';
          let writing = false; // the writer's own file calls are not the reader's
          const step = () => {
            writing = true;
            if (state === 'before' && seen.length > i) {
              write.begin();
              state = 'writing';
            }
            if (state === 'writing' && seen.length > j) {
              write.end();
              state = 'done';
            }
            writing = false;
          };
          const spies = names.map((name) =>
            vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
              const result = real[name](...args);
              if (!writing) {
                seen.push(name);
                step();
              }
              return result;
            }) as never),
          );
          let ok: boolean;
          try {
            ok = copyWithoutLock(source, tmp);
          } finally {
            for (const spy of spies) spy.mockRestore();
          }
          calls = Math.max(calls, seen.length);
          // The reader stopped first: finish the write for the next round.
          if (state === 'before') write.begin();
          if (state !== 'done') write.end();
          if (!ok) continue;
          kept += 1;
          const copy = fs.readFileSync(tmp);
          if (!copy.equals(before) && !copy.equals(fs.readFileSync(source)))
            mixed.push(`begun after call ${i + 1}, ended after call ${j + 1}: ${seen.join(' ')}`);
        }
      }
      expect(calls).toBeGreaterThan(8); // the points really covered a whole read
      return { mixed, kept };
    }

    it('a commit: page 1 with the new counter first, then the other pages', () => {
      const source = bigDatabase(2);
      const older = fs.readFileSync(source);
      const db = new Database(source);
      db.exec('UPDATE filler SET x = zeroblob(4000)');
      db.close();
      const newer = fs.readFileSync(source);
      expect(newer.length).toBe(older.length);
      expect(newer.readUInt32BE(24)).not.toBe(older.readUInt32BE(24));
      const page = newer.readUInt16BE(16);
      // SQLite can't be stopped between two page writes, so its writes are played back in its
      // order: the journal, page 1, the other pages, the journal's end.
      let [to, next] = [older, newer];
      const write = (bytes: Buffer, start: number, end: number) => {
        const fd = fs.openSync(source, 'r+');
        fs.writeSync(fd, bytes, start, end - start, start);
        fs.closeSync(fd);
      };
      const { mixed, kept } = mixedCopies(source, {
        begin: () => {
          fs.writeFileSync(`${source}-journal`, 'x');
          write(to, 0, page);
        },
        end: () => {
          write(to, page, to.length);
          fs.unlinkSync(`${source}-journal`);
          [to, next] = [next, to];
        },
      });
      expect(mixed).toEqual([]);
      expect(kept).toBeGreaterThan(0);
    });

    it.each(['COMMIT', 'ROLLBACK'])(
      "a change too big for SQLite's cache (pages written before the counter), then %s",
      (finish) => {
        const source = bigDatabase(2);
        const db = new Database(source);
        db.pragma('cache_size = 10');
        db.pragma('synchronous = OFF');
        const change = db.prepare('UPDATE filler SET x = ?');
        let n = 0;
        try {
          const { mixed, kept } = mixedCopies(source, {
            begin: () => {
              db.exec('BEGIN');
              change.run(Buffer.alloc(4000, 100 + (n++ % 100)));
            },
            end: () => db.exec(finish),
          });
          expect(mixed).toEqual([]);
          expect(kept).toBeGreaterThan(0);
        } finally {
          db.close();
        }
      },
    );
  });

  it('every copy is a committed state while a writer keeps rewriting pages across the file', async () => {
    // Each commit sets every row (pages all over the file) to the same version, so a copy read
    // part-way through a commit would hold two versions.
    const file = path.join(makeTempDir('calibre'), 'metadata.db');
    const db = new Database(file);
    db.exec(
      "CREATE TABLE library_id (id INTEGER PRIMARY KEY, uuid TEXT); INSERT INTO library_id (uuid) VALUES ('u-1');" +
        'CREATE TABLE t (id INTEGER PRIMARY KEY, v INTEGER, pad BLOB)',
    );
    const ins = db.prepare('INSERT INTO t (v, pad) VALUES (0, ?)');
    db.transaction(() => {
      for (let i = 0; i < 300; i++) ins.run(Buffer.alloc(3000, i % 255));
    })();
    // Commits without waiting for the disk, so some reads fall between two of them.
    db.pragma('synchronous = OFF');
    const bump = db.prepare('UPDATE t SET v = ?');
    let v = 0;
    const writer = setInterval(() => bump.run(++v), 15);
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    let lockFree = 0;
    let locked = 0;
    try {
      for (let i = 0; i < 30; i++) {
        // The first look can meet the writer's journal of the moment (the callers' "try
        // later", before anything is read): look again, as they do.
        let res: Awaited<ReturnType<typeof snapshotMetadataDb>> | null = null;
        for (let t = 0; !res; t++) {
          res = await snapshotMetadataDb(file, dest, {
            timeoutMs: HOUR,
            allowChanging: true,
          }).catch((err: unknown) => {
            if (t < 20 && /journal file is present/.test((err as Error).message)) return null;
            throw err;
          });
        }
        if (res.lockFree) lockFree += 1;
        else locked += 1;
        const copy = new Database(dest, { readonly: true });
        try {
          expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
          const n = copy.prepare('SELECT COUNT(DISTINCT v) n FROM t').get() as { n: number };
          expect(n.n).toBe(1);
        } finally {
          copy.close();
        }
      }
    } finally {
      clearInterval(writer);
      db.close();
    }
    expect(v).toBeGreaterThan(30);
    // How many copies were lock-free depends on how fast the PC reads between two commits, not
    // on the code: the lock-free copy is checked on a quiet file and its change detection with a
    // stat hook (above); here every copy, by either path, is one committed state.
    expect(lockFree + locked).toBe(30);
  });

  it('a lock-free copy never makes Calibre wait; a backup holds the lock in short steps', async () => {
    const source = bigDatabase(80);
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    // Stands in for Calibre: takes its exclusive lock every millisecond, waiting for it as
    // Calibre does (up to 10 s, calibre 9.18's BUSY_TIMEOUT). Refused = Calibre's error.
    const calibre = new Database(source);
    calibre.pragma('busy_timeout = 10000');
    let refused = 0;
    let tries = 0;
    const takeLock = () => {
      tries += 1;
      try {
        calibre.exec('BEGIN EXCLUSIVE');
        calibre.exec('COMMIT');
      } catch (err) {
        if (/locked|busy/i.test(String(err))) refused += 1;
        else throw err;
      }
    };
    const run = async (opts: { lockFreeTries?: number; maxLockMs?: number }) => {
      refused = 0;
      tries = 0;
      const timer = setInterval(takeLock, 1);
      try {
        return await snapshotMetadataDb(source, dest, { timeoutMs: HOUR, ...opts });
      } finally {
        clearInterval(timer);
      }
    };
    try {
      const lockFree = await run({});
      expect(lockFree.lockFree).toBe(true);
      expect(lockFree.lockMs).toBe(0);
      expect(tries).toBeGreaterThan(0);
      expect(refused).toBe(0);

      // Steps sized for 4 ms: the file in many short steps, never one step over it (a busy PC
      // only makes steps smaller), and Calibre never refused. No clock.
      const stepped = await run({ lockFreeTries: 0, maxLockMs: 4 });
      expect(stepped.lockFree).toBe(false);
      expect(stepped.steps).toBeGreaterThan(10);
      expect(refused).toBe(0);
      const copy = new Database(dest, { readonly: true });
      expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
      copy.close();
    } finally {
      calibre.close();
    }
  });

  it('a backup begun while Calibre holds its write lock waits for it, never ends with no copy', async () => {
    // SQLite reports 0 pages remaining for a refused first step, and better-sqlite3 then ended
    // the backup as done and deleted the copy ("unable to open database file" on Linux).
    const source = bigDatabase(4);
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    const calibre = new Database(source);
    calibre.pragma('busy_timeout = 2000');
    calibre.exec('BEGIN EXCLUSIVE');
    const release = setTimeout(() => calibre.exec('COMMIT'), 300);
    try {
      const res = await snapshotMetadataDb(source, dest, { timeoutMs: HOUR, lockFreeTries: 0 });
      expect(res.libraryUuid).toBe('u-1');
      expect(res.lockFree).toBe(false);
      const copy = new Database(dest, { readonly: true });
      expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
      copy.close();
    } finally {
      clearTimeout(release);
      if (calibre.inTransaction) calibre.exec('COMMIT');
      calibre.close();
    }
  });

  it('warns when a copy held the lock longer than CALIBRE_LOCK_WARN_SECONDS', async () => {
    const source = bigDatabase(4);
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    const lines: string[] = [];
    configureSnapshotLockWarning(0, (m) => lines.push(m));
    try {
      await snapshotMetadataDb(source, dest, { timeoutMs: HOUR, lockFreeTries: 0 });
      await snapshotMetadataDb(source, dest, { timeoutMs: HOUR });
    } finally {
      configureSnapshotLockWarning(5, (m) => console.warn(m));
    }
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /held its database lock for .* s in one step of \d+ pages \(Calibre gives up after 10 s/,
    );
  });

  it('a backup never takes more pages in one step than CALIBRE_COLD_PAGE_MS allows', async () => {
    const source = bigDatabase(8); // about 2,000 pages
    const dest = path.join(makeTempDir('cache'), 'snap.db');
    // 2 s at 10 ms a page: at most 200 pages a step.
    configureSnapshotCopy({ maxLockSeconds: 2, coldPageMs: 10, trySeconds: 120 });
    try {
      const res = await snapshotMetadataDb(source, dest, { timeoutMs: HOUR, lockFreeTries: 0 });
      expect(res.lockFree).toBe(false);
      expect(res.steps).toBeGreaterThan(9);
      expect(res.lockPages).toBeGreaterThan(0);
      expect(res.lockPages).toBeLessThanOrEqual(200);
      const copy = new Database(dest, { readonly: true });
      expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
      copy.close();
    } finally {
      configureSnapshotCopy({ maxLockSeconds: 2, coldPageMs: 1.3, trySeconds: 120 });
    }
  });
});
