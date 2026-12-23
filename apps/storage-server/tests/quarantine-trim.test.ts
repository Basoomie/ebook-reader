/**
 * The cleanup quarantine trimmed at disk1's pace (docs/design/quarantine-trim.md): the rules of
 * what may go, the linking sidecar's confined delete (1.8.0, cleanup-link/src/quarantine.ts) and
 * a whole round (Preview lists and deletes nothing; On deletes exactly the due folders).
 */
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { LinkWorker } from '../../cleanup-link/src/worker';
import { QuarantineWriter } from '../../cleanup-link/src/quarantine';
import { WriteRefused } from '../../cleanup-link/src/writer';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { DiskLock } from '../src/cleanup/disk-lock';
import { DiskPace } from '../src/cleanup/disk-pace';
import { CoverArchive } from '../src/cleanup/edits/cover-archive';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import {
  QUARANTINE_COVERS_SQL,
  QuarantineTrim,
  quarantineFolderOf,
  quarantineVerdicts,
} from '../src/cleanup/trash/quarantine-trim';
import { startFakeProc } from './helpers/fake-proc';
import { makeTempDir } from './helpers/spawn-server';

const LINK_SRC = path.join(__dirname, '..', '..', 'cleanup-link', 'src');
const DAY = 86_400_000;
const NOW = Date.now();

const U = {
  old: '11111111-1111-4111-8111-111111111111', // applied 60 days ago: due
  young: '22222222-2222-4222-8222-222222222222', // applied 10 days ago
  open: '33333333-3333-4333-8333-333333333333', // still claimed
  undo: '44444444-4444-4444-8444-444444444444', // an Undo of it planned
  cover: '55555555-5555-4555-8555-555555555555', // holds a cover the archive lacks
  coverOk: '66666666-6666-4666-8666-666666666666', // holds a cover the archive has
  unknown: '77777777-7777-4777-8777-777777777777', // not in cleanup.db
  undoer: '88888888-8888-4888-8888-888888888888', // the Undo batch of U.undo
};

const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

function db0() {
  const dir = makeTempDir('qtrim');
  const c = initCleanupDatabase(dir);
  if (!c.ok) throw new Error('no cleanup.db');
  closers.push(() => c.db.close());
  return { dir, db: c.db };
}

function batch(
  db: ReturnType<typeof db0>['db'],
  id: string,
  state: string,
  finishedAt: number | null,
  kind = 'apply',
  undoOf: string | null = null,
) {
  db.prepare(
    `INSERT INTO batches (id, stage, library_id, kind, undo_of, state, item_count, created_at,
       finished_at, updated_at) VALUES (?, 2, 'lib1', ?, ?, ?, 1, ?, ?, ?)`,
  ).run(id, kind, undoOf, state, NOW - 90 * DAY, finishedAt, finishedAt ?? NOW);
}

function arrival(db: ReturnType<typeof db0>['db'], id: number, state: string, fin: number) {
  db.prepare(
    `INSERT INTO calibre_arrival_batches (id, library_id, kind, state, item_count, created_at,
       finished_at, updated_at) VALUES (?, 'lib1', 'add', ?, 1, ?, ?, ?)`,
  ).run(id, state, fin, fin, fin);
}

/** A cover's earlier picture in a folder (field_undo needs a proposed change). */
function cover(db: ReturnType<typeof db0>['db'], batchId: string, changeId: number, q: string) {
  db.pragma('foreign_keys = OFF');
  db.prepare(
    `INSERT INTO field_undo (batch_id, change_id, library_id, calibre_id, calibre_uuid, field,
       old_json, new_json, old_cover_path, created_at)
     VALUES (?, ?, 'lib1', 1, 'u', 'cover', 'null', 'null', ?, ?)`,
  ).run(batchId, changeId, path.join(q, batchId, '1', 'old-cover.jpg'), NOW);
  db.pragma('foreign_keys = ON');
}

function seed(db: ReturnType<typeof db0>['db'], q = '/quarantine') {
  batch(db, U.old, 'applied', NOW - 60 * DAY);
  batch(db, U.young, 'applied', NOW - 10 * DAY);
  batch(db, U.open, 'claimed', null);
  batch(db, U.undo, 'applied', NOW - 60 * DAY);
  batch(db, U.undoer, 'planned', null, 'undo', U.undo);
  batch(db, U.cover, 'applied', NOW - 60 * DAY);
  batch(db, U.coverOk, 'partial', NOW - 60 * DAY);
  cover(db, U.cover, 901, q);
  cover(db, U.coverOk, 902, q);
  arrival(db, 7, 'done', NOW - 45 * DAY);
  arrival(db, 8, 'done', NOW - 3 * DAY);
}

describe('the quarantine trim: what may go', () => {
  it('only finished batches past the keep time, with no Undo waiting and every cover archived', () => {
    const { db } = db0();
    seed(db);
    const names = [...Object.values(U), 'arrivals-7', 'arrivals-8', 'arrivals-9'];
    const folders = names.map((name) => ({ name, batchJson: name, mtimeMs: NOW - 70 * DAY }));
    const v = quarantineVerdicts(folders, {
      db,
      keptBefore: (c) => (c === 902 ? 'a'.repeat(64) : null),
      now: NOW,
      keepDays: 30,
      applyVersion: '1.9.4',
    });
    const reason = (n: string) => (v.get(n)!.due ? 'due' : v.get(n)!.reason);
    expect(Object.fromEntries(names.map((n) => [n, reason(n)]))).toEqual({
      [U.old]: 'due',
      [U.young]: 'young',
      [U.open]: 'open',
      [U.undo]: 'undo',
      [U.cover]: 'cover',
      [U.coverOk]: 'due',
      [U.unknown]: 'unknown',
      [U.undoer]: 'open',
      'arrivals-7': 'due',
      'arrivals-8': 'young',
      'arrivals-9': 'unknown',
    });
    // An older apply sidecar can't write an Undo's cover from the archive: kept.
    const old = quarantineVerdicts(folders, {
      db,
      keptBefore: () => 'a'.repeat(64),
      now: NOW,
      keepDays: 30,
      applyVersion: '1.9.3',
    });
    expect(old.get(U.coverOk)!.reason).toBe('cover_sidecar');
    expect(old.get(U.old)!.due).toBe(true);
    // A longer keep time keeps them; a folder written to lately waits; a wrong batch.json stays.
    const longer = quarantineVerdicts(folders, {
      db,
      keptBefore: () => 'a'.repeat(64),
      now: NOW,
      keepDays: 90,
      applyVersion: '1.9.4',
    });
    expect([...longer.values()].some((x) => x.due)).toBe(false);
    const odd = quarantineVerdicts(
      [
        { name: U.old, batchJson: U.old, mtimeMs: NOW - 5 * DAY },
        { name: 'arrivals-7', batchJson: null, mtimeMs: NOW - 5 * DAY },
        { name: U.coverOk, batchJson: U.old, mtimeMs: NOW - 70 * DAY },
        { name: 'notes', batchJson: null, mtimeMs: NOW - 70 * DAY },
      ],
      { db, keptBefore: () => 'a'.repeat(64), now: NOW, keepDays: 30, applyVersion: '1.9.4' },
    );
    expect([...odd.values()].map((x) => x.reason)).toEqual([
      'young',
      'young',
      'batch_json',
      'unknown',
    ]);
  });

  it('reads the earlier covers from their partial index, never all of field_undo', () => {
    const { db } = db0();
    const plan = (
      db.prepare(`EXPLAIN QUERY PLAN ${QUARANTINE_COVERS_SQL}`).all() as { detail: string }[]
    )
      .map((r) => r.detail)
      .join(' | ');
    expect(plan).toContain('USING COVERING INDEX field_undo_cover');
    expect(plan).not.toMatch(/SCAN field_undo(?! USING)/);
  });

  it('the archive listed once answers as keptBefore does, change by change', () => {
    const { dir, db } = db0();
    const covers = path.join(dir, 'covers');
    fs.mkdirSync(covers);
    const sha = (c: string) => c.repeat(64);
    const row = db.prepare(
      `INSERT INTO cover_archive (library_id, calibre_uuid, calibre_id, sha256, ext, bytes, source,
         change_id, kept_at) VALUES ('lib1', ?, 1, ?, ?, 1, ?, ?, ?)`,
    );
    row.run('u1', sha('a'), 'jpg', 'before', 1, 1); // file there
    row.run('u2', sha('b'), 'png', 'quarantine', 2, 1); // file there (png)
    row.run('u3', sha('c'), 'jpg', 'before', 3, 1); // file missing
    row.run('u4', sha('d'), 'jpg', 'seen', 4, 1); // not a 'before' picture
    row.run('u5', sha('e'), 'jpg', 'before', 5, 2); // two kept: the first one counts
    row.run('u5', sha('f'), 'jpg', 'before', 5, 1);
    for (const f of [`${sha('a')}.jpg`, `${sha('b')}.png`, `${sha('d')}.jpg`, `${sha('e')}.jpg`])
      fs.writeFileSync(path.join(covers, f), 'x');
    const archive = new CoverArchive(db, covers);
    const lookup = archive.keptBeforeLookup();
    for (const c of [1, 2, 3, 4, 5, 6]) expect(lookup(c)).toBe(archive.keptBefore(c));
    expect([1, 2, 3, 4, 5, 6].map(lookup)).toEqual([sha('a'), sha('b'), null, null, null, null]);
    // No archive folder at all: nothing is kept.
    expect(new CoverArchive(db, path.join(dir, 'none')).keptBeforeLookup()(1)).toBeNull();
  });

  it('a quarantine path names its batch folder', () => {
    expect(quarantineFolderOf(`/quarantine/${U.old}/12/old-cover.jpg`)).toBe(U.old);
    expect(quarantineFolderOf('C:\\q\\arrivals-12\\3.add.json')).toBe('arrivals-12');
    expect(quarantineFolderOf('/covers/abc.jpg')).toBeNull();
  });
});

/** A quarantine on disk: /data/backups/calibre-quarantine/<folders>. */
function quarantineOnDisk(dir: string) {
  const data = path.join(dir, 'data');
  const q = path.join(data, 'backups', 'calibre-quarantine');
  const other = path.join(data, 'backups', 'japanese-library-2026-11-11');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'metadata.db'), 'x'.repeat(50));
  const old = (p: string, days: number) => {
    const t = new Date(NOW - days * DAY);
    fs.utimesSync(p, t, t);
  };
  const make = (name: string, days: number, files: Record<string, number>, json = name) => {
    const f = path.join(q, name);
    fs.mkdirSync(f, { recursive: true });
    if (!name.startsWith('arrivals-'))
      fs.writeFileSync(path.join(f, 'batch.json'), JSON.stringify({ id: json }));
    for (const [rel, size] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(f, rel)), { recursive: true });
      fs.writeFileSync(path.join(f, rel), 'y'.repeat(size));
      old(path.dirname(path.join(f, rel)), days);
    }
    old(f, days);
  };
  make(U.old, 60, { 'metadata.db': 1000, '12/book.epub': 300, '12/old-cover.jpg': 40 });
  make(U.young, 10, { 'metadata.db': 500 });
  make(U.undo, 60, { 'metadata.db': 200 });
  make(U.cover, 60, { '1/old-cover.jpg': 30 });
  make(U.coverOk, 60, { '1/old-cover.jpg': 20 });
  make(U.unknown, 60, { 'metadata.db': 10 });
  make('arrivals-7', 45, { '3.add.json': 5 });
  make('arrivals-8', 3, { '4.add.json': 5 });
  // Not a batch folder: never listed, never deleted.
  fs.mkdirSync(path.join(q, 'notes'));
  fs.writeFileSync(path.join(q, 'notes', 'x.txt'), 'keep');
  return { data, q, other };
}

describe('the linking sidecar’s quarantine delete (1.8.0)', () => {
  it('lists batch folders only, and deletes only the listed, old, named folder', async () => {
    const dir = makeTempDir('qtrim-w');
    const Q = quarantineOnDisk(dir);
    const w = new QuarantineWriter({
      dataDir: Q.data,
      subdir: 'backups/calibre-quarantine',
      minAgeDays: 7,
    });
    const p1 = await w.list(null, 3);
    expect(p1.more).toBe(true);
    const all = [...p1.folders, ...(await w.list(p1.folders[2].name, 100)).folders];
    expect(all.map((f) => f.name)).toEqual(
      [
        ...Object.values(U).filter((u) => u !== U.open && u !== U.undoer),
        'arrivals-7',
        'arrivals-8',
      ].sort(),
    );
    const old = all.find((f) => f.name === U.old)!;
    expect(old).toMatchObject({
      bytes: 1340 + JSON.stringify({ id: U.old }).length,
      batchId: U.old,
    });
    const listed = { ino: old.ino, dev: old.dev, mtimeMs: old.mtimeMs };
    // Refused: younger than the server's age, the sidecar's floor, or changed since the listing.
    await expect(w.deleteFolder(U.old, listed, 90)).rejects.toThrow(/Younger than 90/);
    const young = all.find((f) => f.name === 'arrivals-8')!;
    await expect(w.deleteFolder('arrivals-8', young, 1)).rejects.toThrow(/Younger than 7/);
    await expect(
      w.deleteFolder(U.old, { ...listed, mtimeMs: listed.mtimeMs + 1 }, 30),
    ).rejects.toThrow(/Changed since it was listed/);
    // (A small number: on Windows inodes are too large for "+ 1" to change them.)
    await expect(w.deleteFolder(U.old, { ...listed, ino: 12345 }, 30)).rejects.toThrow(
      /Not the listed folder/,
    );
    // Never a name outside the batch folders, nor a batch.json naming another batch.
    for (const name of ['notes', '..', '../japanese-library-2026-11-11', '', U.old + '/12'])
      await expect(w.deleteFolder(name, listed, 30)).rejects.toThrow(WriteRefused);
    fs.writeFileSync(path.join(Q.q, U.unknown, 'batch.json'), JSON.stringify({ id: U.young }));
    const t = new Date(NOW - 60 * DAY);
    fs.utimesSync(path.join(Q.q, U.unknown), t, t);
    const unk = (await w.list(null, 100)).folders.find((f) => f.name === U.unknown)!;
    await expect(w.deleteFolder(U.unknown, unk, 30)).rejects.toThrow(/batch\.json/);
    // The listed folder, old enough: deleted whole.
    expect(await w.deleteFolder(U.old, listed, 30)).toEqual({
      existed: false,
      freed: old.bytes,
      files: 4,
    });
    expect(fs.existsSync(path.join(Q.q, U.old))).toBe(false);
    expect(await w.deleteFolder(U.old, listed, 30)).toEqual({ existed: true, freed: 0, files: 0 });
    expect(fs.existsSync(path.join(Q.q, 'notes', 'x.txt'))).toBe(true);
    expect(fs.existsSync(path.join(Q.other, 'metadata.db'))).toBe(true);
  });

  it('only quarantine.ts deletes there, with exactly its abilities', () => {
    const strip = (s: string) =>
      s
        .replace(/\r\n/g, '\n')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
    const src = strip(fs.readFileSync(path.join(LINK_SRC, 'quarantine.ts'), 'utf8'));
    expect(Object.getOwnPropertyNames(QuarantineWriter.prototype).sort()).toEqual([
      'batchJsonId',
      'constructor',
      'deleteFolder',
      'list',
      'measure',
      'root',
    ]);
    const count = (re: RegExp) => (src.match(re) ?? []).length;
    expect(count(/fs\.unlink\(/g)).toBe(1);
    expect(count(/fs\.rmdir\(/g)).toBe(1);
    expect(src).not.toMatch(
      /\b(writeFile|appendFile|mkdir|rename|link|symlink|copyFile|cp|rm|rmSync|truncate|utimes|chmod|chown|createWriteStream)\(/,
    );
    expect(src).not.toMatch(/fs\.open\(|O_CREAT|O_WRONLY|O_RDWR/);
    // Every check comes before the first removal.
    const body = src.slice(src.indexOf('async deleteFolder('));
    for (const guard of [
      'Not a quarantine batch folder',
      'Not a real folder',
      'Not the listed folder',
      'Changed since it was listed',
      'Younger than',
      "Its batch.json doesn't name this batch",
      's.dev !== st.dev',
    ])
      expect(body.indexOf(guard), guard).toBeLessThan(body.indexOf('fs.unlink('));
  });
});

describe('the quarantine trim: a whole round (server and sidecar)', () => {
  it('Preview lists and deletes nothing; On deletes exactly the due folders at the pace', async () => {
    const { dir, db } = db0();
    const Q = quarantineOnDisk(dir);
    seed(db, Q.q);
    // The cover the archive has (902): its picture file is in the archive.
    const archiveDir = path.join(dir, 'covers');
    fs.mkdirSync(archiveDir);
    fs.writeFileSync(path.join(archiveDir, `${'b'.repeat(64)}.jpg`), 'pic');
    const keptBefore = (c: number) => (c === 902 ? 'b'.repeat(64) : null);
    const archive = { keptBefore, keptBeforeLookup: () => keptBefore } as never;
    db.prepare(`UPDATE sidecar_status SET version = '1.9.4' WHERE id = 1`).run();
    db.prepare(
      `INSERT INTO link_sidecar_status (id, sidecar_id, version, last_seen_at) VALUES (1, 'x', '1.8.0', ?)`,
    ).run(Date.now() + 3600_000);
    const p = startFakeProc({ everyMs: 0 });
    closers.push(() => p.stop());
    const lock = new DiskLock();
    const pace = new DiskPace({ settings: () => getSettings(db).disk, procDir: p.dir });
    // The report doesn't wait for the pace's own note of it; the test does.
    let noted: Promise<void> = Promise.resolve();
    const end = pace.end.bind(pace);
    pace.end = (owner, bytes) => (noted = end(owner, bytes));
    const trim = new QuarantineTrim({
      db,
      lock,
      pace,
      settings: () => getSettings(db).disk,
      archive: () => archive,
      log: () => undefined,
    });
    const worker = new LinkWorker(
      {
        serverUrl: 'http://127.0.0.1:1',
        token: 'ttsu_x',
        dataDir: Q.data,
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
        quarantineSubdir: 'backups/calibre-quarantine',
        quarantineMinAgeDays: 7,
      },
      () => undefined,
    );
    const step = async () => {
      (pace as unknown as { cache: unknown }).cache = null;
      await trim.tick();
      const b = trim.claim();
      if (!b) return null;
      const results = await worker.process(b as never);
      trim.report(b.id, results as never);
      await noted;
      return b;
    };
    const until = async (cond: () => boolean, n = 200) => {
      for (let i = 0; i < n && !cond(); i++) {
        await step();
        p.tick();
      }
      expect(cond()).toBe(true);
    };
    const exists = (n: string) => fs.existsSync(path.join(Q.q, n));

    expect(getSettings(db).disk.quarantineKeepDays).toBe(30);
    expect(trim.status().mode).toBe('off');
    expect(await step()).toBeNull();
    trim.setMode('analyse');
    await until(() => trim.status().listedAt !== null);
    const s = trim.status();
    expect(s.folders).toBe(8);
    expect(s.due.folders).toBe(3); // U.old, U.coverOk, arrivals-7
    expect(Object.fromEntries(s.kept.map((k) => [k.reason, k.folders]))).toEqual({
      young: 2,
      undo: 1,
      cover: 1,
      unknown: 1,
    });
    for (let i = 0; i < 5; i++) {
      await step();
      p.tick();
    }
    expect([U.old, U.coverOk, 'arrivals-7'].every(exists)).toBe(true);
    // On: exactly the due folders go.
    trim.setMode('on');
    await until(() => !exists(U.old) && !exists(U.coverOk) && !exists('arrivals-7'));
    for (const n of [U.young, U.undo, U.cover, U.unknown, 'arrivals-8', 'notes'])
      expect(exists(n), n).toBe(true);
    expect(fs.existsSync(path.join(Q.other, 'metadata.db'))).toBe(true);
    const done = trim.status();
    expect(done.deleted.folders).toBe(3);
    expect(done.due.folders).toBe(0);
    expect(done.pause).toBeNull();
    // A longer keep time set afterwards: nothing more goes.
    updateSettings(db, { disk: { ...getSettings(db).disk, quarantineKeepDays: 365 } });
    trim.listAgain();
    await until(() => trim.status().listing === null && trim.status().listedAt !== null);
    expect(trim.status().due.folders).toBe(0);
    expect(lock.holds('The cleanup quarantine (trimming at disk1’s pace)')).toBe(false);
  });
});
