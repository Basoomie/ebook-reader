/**
 * The library changes' ledger and the switch's library-only books (WP21e-2 pending books): their
 * files were linked by the switch's from_library step, not by stage 6, so their ledger rows had
 * no files and no plan ever found them (found 2026-12-07: ティアムーン帝国物語 10/13/14/15/17 and
 * the English The Molecule of More). syncLedger fills them from the switch's links.
 */
import fs from 'fs';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { DiskLock } from '../src/cleanup/disk-lock';
import { LibraryChanges } from '../src/cleanup/audio/library-changes';
import { ENGLISH_AUDIO, JAPANESE_AUDIO, type AudioLibrary } from '../src/cleanup/audio/library';
import { makeTempDir } from './helpers/spawn-server';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function openDb(): Database.Database {
  const dir = makeTempDir('ledger-switched');
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = initCleanupDatabase(dir);
  if (!s.ok) throw new Error(s.error);
  cleanups.push(() => s.db.close());
  return s.db;
}

function changesFor(db: Database.Database, lib: AudioLibrary): LibraryChanges {
  const refuse = () => {
    throw new Error('not used');
  };
  return new LibraryChanges({
    db,
    media: null,
    lock: new DiskLock(5),
    abs: () => null,
    reader: refuse,
    tree: refuse,
    plan: refuse,
    sidecarVersion: () => null,
    library: lib.primary ? undefined : lib,
  } as unknown as ConstructorParameters<typeof LibraryChanges>[0]);
}

let nextBuild = 100;
function addBook(
  db: Database.Database,
  lib: AudioLibrary,
  o: { build: string; state: 'build' | 'pending'; files: string; live: boolean },
): number {
  const buildId = nextBuild++;
  db.prepare(
    `INSERT INTO audio_build_books (id, analysis_id, unit_key, copy_key, area, state, folder, base_folder,
       author, title, notes_json, files, pdfs, cover, metadata)
     VALUES (?, 'a', 'u:old', 'c', 'main', ?, ?, ?, 'A', 'T', '[]', 1, 0, 0, ?)`,
  ).run(buildId, o.state, o.build, o.build, Buffer.from('{}'));
  const live = o.build.replace(/^(japanese|english)-new/, '$1');
  const r = db
    .prepare(
      `INSERT INTO audio_library_books (library, folder, base_folder, area, origin_ref, unit_key, files_json, metadata, decided, updated_at)
       VALUES (?, ?, ?, 'main', ?, 'u:old', ?, ?, ?, 1)`,
    )
    .run(lib.key, live, live, `b:${buildId}`, o.files, Buffer.from('{}'), Buffer.from('{}'));
  return Number(r.lastInsertRowid);
}

let nextOp = 1;
/** A link of the switch: made on device 51 (the scans since see the share as device 53). */
function addLink(
  db: Database.Database,
  dst: string,
  srcRel: string,
  ino: number,
  state = 'done',
): void {
  db.prepare(
    `INSERT INTO audio_switch_ops (id, run_id, phase, seq, kind, src_rel, dst, size, dev, ino, state)
     VALUES (?, 'r1', 'from_library', ?, 'link', ?, ?, 1, 51, ?, ?)`,
  ).run(nextOp, nextOp++, srcRel, dst, ino, state);
}

let nextFile = 1000;
function addFile(
  db: Database.Database,
  lib: AudioLibrary,
  root: 'torrents' | 'library',
  rel: string,
  ino: number,
  gone: number | null = null,
): number {
  const id = nextFile++;
  db.prepare(
    `INSERT INTO audio_files (id, library, root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink,
       first_seen_at, seen_at, gone_at)
     VALUES (?, ?, ?, ?, 'm4b', 'audio', 1, 1, 53, ?, 2, 1, 1, ?)`,
  ).run(id, lib.key, root, rel, ino, gone);
  return id;
}

const files = (db: Database.Database, id: number) =>
  JSON.parse(
    (
      db.prepare('SELECT files_json FROM audio_library_books WHERE id = ?').get(id) as {
        files_json: string;
      }
    ).files_json,
  ) as { fileId: number; name: string }[];

describe('the ledger: files of the switch’s library-only books', () => {
  it('fills a pending book from the switch’s links (Japanese): the torrent file each was made from', () => {
    const db = openDb();
    const folder =
      'japanese-new/餅月望/ティアムーン帝国物語シリーズ/Vol 13 - ティアムーン帝国物語13';
    const id = addBook(db, JAPANESE_AUDIO, {
      build: folder,
      state: 'pending',
      files: '[]',
      live: true,
    });
    const src = '_from-library/Vol 13/[13] ティアムーン帝国物語13 [B0C5BZ7ZVS].m4b';
    addLink(db, `${folder}/[13] ティアムーン帝国物語13 [B0C5BZ7ZVS].m4b`, src, 3238950);
    // The library's own rows of the inode, and another torrent file of it, are never taken.
    addFile(db, JAPANESE_AUDIO, 'library', 'x/[13].m4b', 3238950);
    addFile(db, JAPANESE_AUDIO, 'torrents', 'other/[13].m4b', 3238950);
    const tor = addFile(db, JAPANESE_AUDIO, 'torrents', src, 3238950);
    // Another book's link beside it, in a folder whose name starts the same.
    addLink(db, `${folder}x/other.m4b`, 'o/other.m4b', 999);
    changesFor(db, JAPANESE_AUDIO).syncLedger();
    expect(files(db, id)).toEqual([
      { fileId: tor, name: '[13] ティアムーン帝国物語13 [B0C5BZ7ZVS].m4b' },
    ]);
  });

  it('fills an English pending book from the English switch’s links', () => {
    const db = openDb();
    const folder = 'english-new/Daniel Z. Lieberman MD/The Molecule of More';
    const id = addBook(db, ENGLISH_AUDIO, {
      build: folder,
      state: 'pending',
      files: '[]',
      live: true,
    });
    const src = '_from-library/The Molecule of More/The Molecule of More.mp3';
    addLink(db, `${folder}/The Molecule of More.mp3`, src, 4084384);
    const tor = addFile(db, ENGLISH_AUDIO, 'torrents', src, 4084384);
    // The Japanese library's file of the same path and inode is never taken for an English book.
    addFile(db, JAPANESE_AUDIO, 'torrents', src, 4084384);
    changesFor(db, ENGLISH_AUDIO).syncLedger();
    expect(files(db, id)).toEqual([{ fileId: tor, name: 'The Molecule of More.mp3' }]);
  });

  it('leaves a row as it is when a link has no live torrent file of its path and inode, or is not done', () => {
    const db = openDb();
    const a = 'japanese-new/A/One';
    const one = addBook(db, JAPANESE_AUDIO, {
      build: a,
      state: 'pending',
      files: '[]',
      live: true,
    });
    addLink(db, `${a}/1.m4b`, 'one/1.m4b', 11);
    addLink(db, `${a}/2.m4b`, 'one/2.m4b', 12);
    addLink(db, `${a}/3.m4b`, 'one/3.m4b', 13);
    addFile(db, JAPANESE_AUDIO, 'torrents', 'one/1.m4b', 11);
    addFile(db, JAPANESE_AUDIO, 'torrents', 'one/2.m4b', 12, 9); // gone
    addFile(db, JAPANESE_AUDIO, 'torrents', 'one/3.m4b', 99); // another file at the path now
    const b = 'japanese-new/B/Two';
    const two = addBook(db, JAPANESE_AUDIO, {
      build: b,
      state: 'pending',
      files: '[]',
      live: true,
    });
    addLink(db, `${b}/1.m4b`, 'two/1.m4b', 21, 'planned');
    addFile(db, JAPANESE_AUDIO, 'torrents', 'two/1.m4b', 21);
    changesFor(db, JAPANESE_AUDIO).syncLedger();
    expect(files(db, one)).toEqual([]);
    expect(files(db, two)).toEqual([]);
  });

  it('never touches a built book or a row that has files', () => {
    const db = openDb();
    const a = 'japanese-new/C/Built';
    const built = addBook(db, JAPANESE_AUDIO, {
      build: a,
      state: 'build',
      files: '[]',
      live: true,
    });
    addLink(db, `${a}/1.m4b`, 'c/1.m4b', 31);
    addFile(db, JAPANESE_AUDIO, 'torrents', 'c/1.m4b', 31);
    const b = 'japanese-new/D/Has files';
    const kept = JSON.stringify([{ fileId: 5, name: 'old.m4b' }]);
    const has = addBook(db, JAPANESE_AUDIO, {
      build: b,
      state: 'pending',
      files: kept,
      live: true,
    });
    addLink(db, `${b}/1.m4b`, 'd/1.m4b', 41);
    addFile(db, JAPANESE_AUDIO, 'torrents', 'd/1.m4b', 41);
    changesFor(db, JAPANESE_AUDIO).syncLedger();
    expect(files(db, built)).toEqual([]);
    expect(files(db, has)).toEqual([{ fileId: 5, name: 'old.m4b' }]);
  });
});
