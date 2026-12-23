/**
 * Bulk deletes on disk1 at the pool's pace (disk1-paced-deletes.md, approved 2026-12-01 after
 * the NAS stall of 2026-12-01): the reading of /proc (ZFS's txgs, Unraid's mdstat) on the
 * numbers measured on the NAS; the shared pace (parity check, slow syncs, waiting for the last
 * batch's commits, the byte bound and its halving); the linking sidecar's own look between
 * entries; and Calibre's trash emptied through the real sidecar code (trash.ts) from the
 * server's CalibreTrash, entry by entry, never a young one, an old-* folder only on the user's
 * word.
 */
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { LinkWorker } from '../../cleanup-link/src/worker';
import { TrashWriter } from '../../cleanup-link/src/trash';
import { lookAtDisk } from '../../cleanup-link/src/zfs';
import { WriteRefused } from '../../cleanup-link/src/writer';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { DiskLock } from '../src/cleanup/disk-lock';
import { DiskPace } from '../src/cleanup/disk-pace';
import { boundByBytes } from '../src/cleanup/audio/stage6-switch';
import { DEFAULT_SETTINGS, getSettings, updateSettings } from '../src/cleanup/settings';
import { CalibreTrash, TRASH_BATCH_BASE } from '../src/cleanup/trash/calibre-trash';
import {
  parseMdstat,
  parseTxgs,
  poolState,
  readDiskState,
  type DiskState,
} from '../src/disk/zfs-state';
import { startFakeProc, type FakeProc } from './helpers/fake-proc';
import { makeTempDir } from './helpers/spawn-server';

const LINK_SRC = path.join(__dirname, '..', '..', 'cleanup-link', 'src');
const DAY = 86_400_000;

// As read on the NAS 2026-12-01 ~04:15 PST (`tail -4 /proc/spl/kstat/zfs/disk1/txgs`, then the
// syncing row of 04:25, and `/proc/mdstat`'s resync lines with the check paused at 0 %).
const TXGS = `txg      birth            state ndirty       nread        nwritten     reads    writes   otime        qtime        wtime        stime
3713201  1648068684736    C     0            0            0            0        0        5120054621   1993         6877         26636
3713202  1653188739357    C     0            0            0            0        0        5120849193   2452         6867         32020
3713203  1658309588550    C     0            0            0            0        0        5118948926   1775         6051         25038
3713204  1663428537476    O     0            0            0            0        0        0            0            0            0
`;
const SYNCING = `txg      birth            state ndirty       nread        nwritten     reads    writes   otime        qtime        wtime        stime
3713273  2016706195955    C     2768896      217088       2953216      33       122      5119983601   1941         5600         212524646
3713274  2021826179556    S     0            0            0            0        0        5118975668   2177         4541         0
3713275  2026945155224    O     0            0            0            0        0        0            0            0            0
`;
const MDSTAT_PAUSED = `mdState=STARTED
mdResyncAction=check P
mdResyncSize=23437770700
mdResyncCorr=1
mdResync=0
mdResyncPos=87624
mdResyncDt=0
mdResyncDb=0
`;

const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

function proc(o: Parameters<typeof startFakeProc>[0] = {}): FakeProc {
  const p = startFakeProc({ everyMs: 0, ...o });
  closers.push(() => p.stop());
  return p;
}

describe('reading /proc (as measured on the NAS)', () => {
  it('the last commit, the open group and how far behind, from the real lines', () => {
    const rows = parseTxgs(TXGS);
    expect(rows.map((r) => [r.txg, r.state])).toEqual([
      [3713201, 'C'],
      [3713202, 'C'],
      [3713203, 'C'],
      [3713204, 'O'],
    ]);
    // /proc/uptime read 1664.47 in the same minute.
    const p = poolState('disk1', rows, 1664.47);
    expect(p.lastCommitted!.txg).toBe(3713203);
    expect(p.lastCommitted!.syncSeconds).toBeCloseTo(0.000025, 6);
    expect(p.openTxg).toBe(3713204);
    // The last commit ended when the open group was born (1663.4285 s): ~1 s ago.
    expect(p.behindSeconds).toBeCloseTo(1.04, 1);
    expect(p.syncing).toBeNull();
    expect(p.slowestSince(3713202)).toBeCloseTo(0.000032, 6);
  });

  it('a group syncing now and for how long', () => {
    const p = poolState('disk1', parseTxgs(SYNCING), 2030);
    expect(p.syncing!.txg).toBe(3713274);
    // Sync started at birth + otime + qtime + wtime = 2026.945 s.
    expect(p.syncing!.seconds).toBeCloseTo(3.05, 1);
    expect(p.lastCommitted!.syncSeconds).toBeCloseTo(0.2125, 3);
  });

  it('a paused parity check is not a running one (Unraid reads mdResync 0 so)', () => {
    expect(parseMdstat(MDSTAT_PAUSED)).toEqual({
      state: 'paused',
      action: 'check P',
      percent: expect.closeTo(0.000374, 5),
    });
    expect(parseMdstat(MDSTAT_PAUSED.replace('mdResync=0', 'mdResync=23437770700'))).toMatchObject({
      state: 'running',
    });
    expect(parseMdstat(MDSTAT_PAUSED.replace('mdResyncPos=87624', 'mdResyncPos=0'))).toEqual({
      state: 'none',
    });
  });

  it('fails closed: no file, no state (the deletes wait)', async () => {
    const dir = makeTempDir('no-proc');
    const d = await readDiskState(dir, 'disk1');
    expect(d.pool).toBeNull();
    expect(d.error).toMatch(/disk1's state can't be read/);
    expect((await lookAtDisk(dir, 'disk1', 5)).stop).toMatch(/can't be read/);
    expect((await readDiskState(dir, '../etc')).error).toMatch(/not a pool name/);
  });

  it('the server and the sidecar read the stand-in the same way', async () => {
    const p = proc();
    expect((await readDiskState(p.dir, 'disk1')).error).toBeNull();
    expect((await lookAtDisk(p.dir, 'disk1', 5)).stop).toBeNull();
    p.set({ parity: 'paused' });
    expect((await lookAtDisk(p.dir, 'disk1', 5)).stop).toBeNull();
    p.set({ parity: 'running' });
    expect((await readDiskState(p.dir, 'disk1')).parity.state).toBe('running');
    expect((await lookAtDisk(p.dir, 'disk1', 5)).stop).toMatch(/parity check is running/);
    p.set({ parity: 'none', syncSeconds: 9 });
    expect((await lookAtDisk(p.dir, 'disk1', 5)).stop).toMatch(/last write took 9\.0 s/);
    p.set({ syncSeconds: 0.03, syncingSeconds: 7 });
    expect((await lookAtDisk(p.dir, 'disk1', 5)).stop).toMatch(/writing for 7\.0 s/);
  });
});

describe('the pace shared by every deletion', () => {
  function pace(p: FakeProc, over: Partial<typeof DEFAULT_SETTINGS.disk> = {}) {
    const s = { ...DEFAULT_SETTINGS.disk, ...over };
    return new DiskPace({ settings: () => s, procDir: p.dir, now: () => Date.now() + 1e6 * 0 });
  }
  /** Reads afresh (the pace keeps a reading half a second). */
  async function gate(d: DiskPace, owner: string) {
    (d as unknown as { cache: unknown }).cache = null;
    return d.gate(owner);
  }

  it('waits for a running parity check, slow syncs, and the last batch’s commits', async () => {
    const p = proc();
    const d = pace(p);
    expect((await gate(d, 'a')).wait).toBeNull();
    expect((await gate(d, 'a')).batchBytes).toBe(2 * 1024 ** 3);
    d.begin('a');
    // One batch out at a time across deletions.
    expect((await gate(d, 'b')).wait).toMatch(/another deletion/);
    await d.end('a', 1000);
    // The group open at the report holds the batch's frees; two born after it must commit too.
    expect((await gate(d, 'a')).wait).toMatch(/commit the last batch \(0 of 2 groups\)/);
    p.tick();
    expect((await gate(d, 'a')).wait).toMatch(/0 of 2 groups/);
    p.tick();
    expect((await gate(d, 'a')).wait).toMatch(/1 of 2 groups/);
    p.tick();
    expect((await gate(d, 'a')).wait).toBeNull();
    p.set({ parity: 'running' });
    expect((await gate(d, 'a')).wait).toMatch(
      /a parity check is running .*: nothing is deleted until it ends or pauses/,
    );
    p.set({ parity: 'paused' });
    expect((await gate(d, 'a')).wait).toBeNull();
    p.set({ syncingSeconds: 12 });
    expect((await gate(d, 'a')).wait).toMatch(/this write has taken 12 s/);
    p.set({ syncingSeconds: null, syncSeconds: 6 });
    expect((await gate(d, 'a')).wait).toMatch(/last write took 6\.0 s/);
    p.set({ stalled: true });
    for (let i = 0; i < 8; i++) p.tick();
    expect((await gate(d, 'a')).wait).toMatch(/nothing committed for 40 s|this write has taken/);
  });

  it('halves the next batch after a slow commit, doubles back after quick ones', async () => {
    const p = proc();
    const d = pace(p, { deleteBatchGb: 2, slowSyncSeconds: 5 });
    expect((await gate(d, 'a')).batchBytes).toBe(2 * 1024 ** 3);
    d.begin('a');
    await d.end('a', 0);
    p.set({ syncSeconds: 3 }); // slower than half of 5 s, quicker than 5 s
    p.tick();
    p.tick();
    p.tick();
    expect((await gate(d, 'a')).batchBytes).toBe(1024 ** 3);
    d.begin('a');
    await d.end('a', 0);
    p.tick();
    p.tick();
    p.tick();
    expect((await gate(d, 'a')).batchBytes).toBe(512 * 1024 ** 2);
    p.set({ syncSeconds: 0.03 });
    d.begin('a');
    await d.end('a', 0);
    // The groups born after the report: their syncs were quick.
    p.tick();
    p.tick();
    p.tick();
    p.tick();
    p.tick();
    p.tick();
    expect((await gate(d, 'a')).batchBytes).toBe(1024 ** 3);
  });

  it('a delete batch frees at most the bound (one entry at least)', () => {
    const rows = [
      { size: 600, is_dir: 0, n: 1 },
      { size: 0, is_dir: 1, n: 2 },
      { size: 500, is_dir: 0, n: 3 },
      { size: 10, is_dir: 0, n: 4 },
    ];
    expect(boundByBytes(rows, 1000).map((r) => r.n)).toEqual([1, 2]);
    expect(boundByBytes(rows, 100).map((r) => r.n)).toEqual([1]);
    expect(boundByBytes(rows, 2000).map((r) => r.n)).toEqual([1, 2, 3, 4]);
  });

  it('the settings: one group, refused out of range', () => {
    const dir = makeTempDir('disk-settings');
    const c = initCleanupDatabase(dir);
    if (!c.ok) throw new Error('no cleanup.db');
    closers.push(() => c.db.close());
    expect(getSettings(c.db).disk).toEqual({
      pool: 'disk1',
      deleteBatchGb: 2,
      slowSyncSeconds: 5,
      commitGroups: 2,
      trashKeepDays: 13,
      trashListHours: 24,
      // quarantine-trim.md: the user's default, 30 days.
      quarantineKeepDays: 30,
    });
    expect(() => updateSettings(c.db, { disk: { quarantineKeepDays: 3 } })).toThrow(/7 to 3650/);
    expect(() => updateSettings(c.db, { disk: { deleteBatchGb: 50 } })).toThrow(/0\.1 to 20/);
    expect(() => updateSettings(c.db, { disk: { trashKeepDays: 3 } })).toThrow(/7 to 365/);
    expect(() => updateSettings(c.db, { disk: { pool: '../x' } })).toThrow(/pool name/);
    updateSettings(c.db, { disk: { deleteBatchGb: 0.5 } });
    expect(getSettings(c.db).disk.deleteBatchGb).toBe(0.5);
  });
});

// ---------------------------------------------------------------------------------------------

/** A Calibre library under data/media/books with a trash: b (old and young), f, old-b-…. */
function library(dir: string) {
  const books = path.join(dir, 'data', 'media', 'books');
  const lib = path.join(books, 'japanese-library');
  const trash = path.join(lib, '.caltrash');
  fs.mkdirSync(trash, { recursive: true });
  fs.writeFileSync(path.join(lib, 'metadata.db'), 'calibre');
  // A book folder outside the trash: never touched.
  fs.mkdirSync(path.join(lib, 'Author', 'Book (1)'), { recursive: true });
  fs.writeFileSync(path.join(lib, 'Author', 'Book (1)', 'book.epub'), 'x'.repeat(100));
  const entry = (folder: string, name: string, ageDays: number, bytes = 1000) => {
    const e = path.join(trash, folder, name);
    fs.mkdirSync(path.join(e, 'data'), { recursive: true });
    fs.writeFileSync(path.join(e, 'book.epub'), 'e'.repeat(bytes));
    fs.writeFileSync(path.join(e, 'data', 'cover.jpg'), 'c'.repeat(10));
    const t = new Date(Date.now() - ageDays * DAY);
    fs.utimesSync(path.join(e, 'data'), t, t);
    fs.utimesSync(e, t, t);
    return e;
  };
  entry('b', '101', 20);
  entry('b', '102', 15);
  entry('b', '103', 2);
  entry('f', '201', 30, 50);
  entry('old-b-2026-11-29', '301', 5);
  entry('old-b-2026-11-29', '302', 4);
  return { data: path.join(dir, 'data'), lib, trash, entry };
}

describe("Calibre's trash: the sidecar's trash.ts", () => {
  it('lists with bytes, deletes only the listed entry, never a young one in b/f', async () => {
    const dir = makeTempDir('trash-writer');
    const L = library(dir);
    const w = new TrashWriter({ dataDir: L.data, booksSubdir: 'media/books', minAgeDays: 7 });
    expect(await w.folders('japanese-library')).toEqual(['b', 'f', 'old-b-2026-11-29']);
    const page1 = await w.list('japanese-library', 'b', null, 2);
    expect(page1.entries.map((e) => [e.name, e.bytes, e.files])).toEqual([
      ['101', 1010, 2],
      ['102', 1010, 2],
    ]);
    expect(page1.more).toBe(true);
    const page2 = await w.list('japanese-library', 'b', '102', 2);
    expect(page2.entries.map((e) => e.name)).toEqual(['103']);
    expect(page2.more).toBe(false);
    const [e101, , e103] = [...page1.entries, ...page2.entries];
    // Young (2 days): refused whatever the server asks.
    await expect(w.deleteEntry('japanese-library', 'b', '103', e103, 0)).rejects.toThrow(
      /Younger than 7 days/,
    );
    // Another inode under the name, or a changed mtime: refused (not ino + 1: NTFS inodes above
    // 2^53 round to the same number).
    await expect(
      w.deleteEntry('japanese-library', 'b', '101', { ...e101, ino: e101.ino === 7 ? 8 : 7 }, 13),
    ).rejects.toThrow(/Not the listed entry/);
    await expect(
      w.deleteEntry('japanese-library', 'b', '101', { ...e101, mtimeMs: e101.mtimeMs + 1 }, 13),
    ).rejects.toThrow(/Changed since it was listed/);
    const r = await w.deleteEntry('japanese-library', 'b', '101', e101, 13);
    expect(r).toEqual({ existed: false, freed: 1010, files: 2 });
    expect(fs.existsSync(path.join(L.trash, 'b', '101'))).toBe(false);
    // Already gone counts as done.
    expect(await w.deleteEntry('japanese-library', 'b', '101', e101, 13)).toEqual({
      existed: true,
      freed: 0,
      files: 0,
    });
    // Never outside .caltrash, never a non-trash folder, never a path in a name.
    for (const [lib, folder, name] of [
      ['japanese-library', 'Author', 'Book (1)'],
      ['japanese-library', 'b', '../../Author'],
      ['japanese-library', '..', 'b'],
      ['..', 'b', '101'],
      ['missing-library', 'b', '102'],
    ])
      await expect(w.deleteEntry(lib, folder, name, e101, 13)).rejects.toThrow(WriteRefused);
    // An old-* folder: only when emptied, and never b or f.
    await expect(w.removeFolder('japanese-library', 'b')).rejects.toThrow(/Only an old-\*/);
    await expect(w.removeFolder('japanese-library', 'old-b-2026-11-29')).rejects.toThrow();
    expect(fs.existsSync(path.join(L.lib, 'Author', 'Book (1)', 'book.epub'))).toBe(true);
    expect(fs.existsSync(path.join(L.lib, 'metadata.db'))).toBe(true);
  });

  it('only trash.ts deletes, with exactly its abilities', () => {
    const strip = (s: string) =>
      s
        .replace(/\r\n/g, '\n')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
    const src = strip(fs.readFileSync(path.join(LINK_SRC, 'trash.ts'), 'utf8'));
    expect(Object.getOwnPropertyNames(TrashWriter.prototype).sort()).toEqual([
      'constructor',
      'deleteEntry',
      'folderPath',
      'folders',
      'list',
      'measure',
      'removeFolder',
      'root',
    ]);
    const count = (re: RegExp) => (src.match(re) ?? []).length;
    expect(count(/fs\.unlink\(/g)).toBe(1);
    expect(count(/fs\.rmdir\(/g)).toBe(2);
    expect(src).not.toMatch(
      /\b(writeFile|appendFile|mkdir|rename|link|symlink|copyFile|cp|rm|rmSync|truncate|utimes|chmod|chown|createWriteStream)\(/,
    );
    expect(src).not.toMatch(/fs\.open\(|O_CREAT|O_WRONLY|O_RDWR/);
    // In deleteEntry: the inode, mtime and age checks come before the first removal.
    const body = src.slice(src.indexOf('async deleteEntry('), src.indexOf('async removeFolder('));
    for (const guard of ['Not the listed entry', 'Changed since it was listed', 'Younger than'])
      expect(body.indexOf(guard)).toBeLessThan(body.indexOf('fs.unlink('));
    expect(body.indexOf('s.dev !== st.dev')).toBeLessThan(body.indexOf('fs.unlink('));
    // The zfs look only reads.
    const zfs = strip(fs.readFileSync(path.join(LINK_SRC, 'zfs.ts'), 'utf8'));
    expect(zfs).not.toMatch(/\b(writeFile|unlink|rmdir|rename|mkdir|link|rm)\(/);
  });
});

describe("Calibre's trash emptied at disk1's pace (server and sidecar)", () => {
  function setup() {
    const dir = makeTempDir('trash-pace');
    const L = library(dir);
    const c = initCleanupDatabase(dir);
    if (!c.ok) throw new Error('no cleanup.db');
    const db = c.db;
    closers.push(() => db.close());
    const p = proc();
    db.prepare(
      `INSERT INTO link_sidecar_status (id, sidecar_id, version, last_seen_at) VALUES (1, 'x', '1.7.0', ?)`,
    ).run(Date.now() + 3600_000);
    const lock = new DiskLock();
    const pace = new DiskPace({ settings: () => getSettings(db).disk, procDir: p.dir });
    // The report doesn't wait for the pace's own note of it; the test does.
    let noted: Promise<void> = Promise.resolve();
    const end = pace.end.bind(pace);
    pace.end = (owner, bytes) => (noted = end(owner, bytes));
    const trash = new CalibreTrash({
      db,
      libraries: () => ['lib1'],
      folderOf: () => 'japanese-library',
      lock,
      pace,
      settings: () => getSettings(db).disk,
      log: () => undefined,
    });
    const worker = new LinkWorker(
      {
        serverUrl: 'http://127.0.0.1:1',
        token: 'ttsu_x',
        dataDir: L.data,
        dirMode: 0o777,
        fileMode: 0o666,
        serverTimeoutSeconds: 3600,
        bsdtar: 'bsdtar',
        archiveCharset: 'CP932',
        sevenZip: '7zz',
        procDir: p.dir,
        diskPool: 'disk1',
        slowSyncSeconds: 5,
        deleteMaxBatchBytes: 20 * 1024 ** 3,
        booksSubdir: 'media/books',
        trashMinAgeDays: 7,
      },
      () => undefined,
    );
    /** One look and, when a batch is out, the sidecar's work and report. */
    const step = async () => {
      (pace as unknown as { cache: unknown }).cache = null;
      await trash.tick();
      const b = trash.claim();
      if (!b) return null;
      const results = await worker.process(b as never);
      trash.report(b.id, results as never);
      // The pace notes the pool's open group after the report (it reads /proc).
      await noted;
      return { batch: b, results };
    };
    const until = async (cond: () => boolean, n = 200) => {
      for (let i = 0; i < n && !cond(); i++) {
        await step();
        p.tick();
      }
      expect(cond()).toBe(true);
    };
    const exists = (rel: string) => fs.existsSync(path.join(L.trash, rel));
    return { L, db, p, lock, pace, trash, worker, step, until, exists };
  }

  it('Preview lists and deletes nothing; On deletes what is past 13 days; old-* only on the word', async () => {
    const t = setup();
    expect(t.trash.status('lib1').mode).toBe('off');
    expect(await t.step()).toBeNull();
    t.trash.setMode('lib1', 'analyse');
    await t.until(() => t.trash.status('lib1').listedAt !== null);
    const s = t.trash.status('lib1');
    expect(s.folders.map((f) => [f.folder, f.entries, f.due])).toEqual([
      ['b', 3, 2],
      ['f', 1, 1],
      ['old-b-2026-11-29', 2, 0],
    ]);
    // Preview: nothing deleted however long it runs.
    for (let i = 0; i < 5; i++) {
      await t.step();
      t.p.tick();
    }
    expect(['b/101', 'b/102', 'b/103', 'f/201'].every(t.exists)).toBe(true);
    // On: the entries past 13 days go; the young one and old-* stay.
    t.trash.setMode('lib1', 'on');
    await t.until(() => !t.exists('b/101') && !t.exists('b/102') && !t.exists('f/201'));
    expect(t.exists('b/103')).toBe(true);
    expect(t.exists('old-b-2026-11-29/301')).toBe(true);
    for (let i = 0; i < 5; i++) {
      await t.step();
      t.p.tick();
    }
    expect(t.exists('old-b-2026-11-29/301')).toBe(true);
    // The user's word: the folder renamed aside is emptied, then removed.
    t.trash.confirmFolder('lib1', 'old-b-2026-11-29', true);
    await t.until(() => !t.exists('old-b-2026-11-29'));
    expect(t.exists('b/103')).toBe(true);
    expect(fs.existsSync(path.join(t.L.lib, 'Author', 'Book (1)', 'book.epub'))).toBe(true);
    const done = t.trash.status('lib1');
    expect(done.folders.find((f) => f.folder === 'b')).toMatchObject({ deleted: 2, entries: 1 });
    expect(done.folders.find((f) => f.folder.startsWith('old-'))!.removedAt).not.toBeNull();
    expect(done.run.freedBytes).toBe(1010 * 4 + 60);
  });

  it('one batch at a time, each waiting for the pool to commit; parity and slow syncs wait', async () => {
    const t = setup();
    t.trash.setMode('lib1', 'analyse');
    await t.until(() => t.trash.status('lib1').listedAt !== null);
    // Each entry "200 MB" and batches of at most 0.1 GB (256 MB, the smallest batch): one entry
    // a batch.
    t.db.prepare('UPDATE calibre_trash_entries SET bytes = 200 * 1024 * 1024').run();
    updateSettings(t.db, { disk: { deleteBatchGb: 0.1 } });
    t.trash.setMode('lib1', 'on');
    const first = await t.step();
    expect(first!.batch.kind).toBe('trash_delete');
    expect(first!.batch.ops).toHaveLength(1);
    expect(first!.batch.pace).toMatchObject({ pool: 'disk1', slowSyncSeconds: 5 });
    // No new group committed since the report: nothing handed out.
    expect(await t.step()).toBeNull();
    expect(t.trash.status('lib1').waiting).toMatch(/commit the last batch/);
    t.p.tick();
    t.p.tick();
    t.p.tick();
    // A parity check started: still nothing.
    t.p.set({ parity: 'running' });
    expect(await t.step()).toBeNull();
    expect(t.trash.status('lib1').waiting).toMatch(/parity check is running/);
    t.p.set({ parity: 'none', syncSeconds: 8 });
    expect(await t.step()).toBeNull();
    expect(t.trash.status('lib1').waiting).toMatch(/last write took 8\.0 s/);
    t.p.set({ syncSeconds: 0.03 });
    const second = await t.step();
    expect(second!.batch.ops).toHaveLength(1);
    // A Calibre job holding the disk: the trash waits for it.
    t.p.tick();
    t.p.tick();
    t.p.tick();
    expect(t.lock.tryAcquire('Calibre stage 3', 'calibre')).toBe(true);
    expect(await t.step()).toBeNull();
    expect(t.trash.status('lib1').waiting).toMatch(/Calibre cleanup or another job uses the disk/);
    t.lock.release('Calibre stage 3');
    expect(await t.step()).not.toBeNull();
  });

  it('the sidecar stops a batch when a parity check starts; the rest is handed out again', async () => {
    const t = setup();
    t.trash.setMode('lib1', 'analyse');
    await t.until(() => t.trash.status('lib1').listedAt !== null);
    t.trash.setMode('lib1', 'on');
    await t.trash.tick();
    const b = t.trash.claim()!;
    expect(b.ops.length).toBeGreaterThan(1);
    t.p.set({ parity: 'running' });
    const results = await t.worker.process(b as never);
    expect(results).toEqual([]);
    t.trash.report(b.id, results as never);
    expect(t.trash.status('lib1').folders.find((f) => f.folder === 'b')!.due).toBe(2);
    expect(t.exists('b/101')).toBe(true);
    t.p.set({ parity: 'none' });
    await t.until(() => !t.exists('b/101') && !t.exists('b/102'));
  });

  it('an entry changed since the listing pauses the deletion with its reason; a new listing takes it again', async () => {
    const t = setup();
    t.trash.setMode('lib1', 'analyse');
    await t.until(() => t.trash.status('lib1').listedAt !== null);
    const later = new Date(Date.now() - 19 * DAY);
    fs.utimesSync(path.join(t.L.trash, 'b', '101'), later, later);
    t.trash.setMode('lib1', 'on');
    await t.until(() => t.trash.status('lib1').pause !== null);
    expect(t.trash.status('lib1').pause!.detail).toMatch(/Changed since it was listed/);
    expect(t.exists('b/101')).toBe(true);
    t.trash.resume('lib1');
    await t.until(() => !t.exists('b/101'));
  });

  it('batch ids are its own; every polled query uses an index', () => {
    const t = setup();
    expect(TRASH_BATCH_BASE).toBeGreaterThan(4e9);
    t.trash.ownsBatch(TRASH_BATCH_BASE + 1);
    const plan = (sql: string, ...a: unknown[]) =>
      (t.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...a) as { detail: string }[])
        .map((x) => x.detail)
        .join(' | ');
    for (const sql of [
      `SELECT COUNT(*) AS n FROM calibre_trash_entries e WHERE e.library = 'l' AND e.state = 'listed' AND ((e.folder IN ('b', 'f') AND e.mtime_ms < 5))`,
      `SELECT library, kind FROM calibre_trash_batches WHERE state = 'claimed' AND lease_until >= 5 LIMIT 1`,
      `UPDATE calibre_trash_entries SET state = 'listed', batch_id = NULL WHERE batch_id = 3 AND state = 'claimed'`,
    ])
      expect(plan(sql), sql).not.toMatch(/SCAN calibre_trash/);
  });
});

export type { DiskState };
