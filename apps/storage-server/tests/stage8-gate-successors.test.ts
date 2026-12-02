/**
 * Stage 8's gate follows a labeled Calibre id to the book that took its place
 * (src/cleanup/audio/ebook-successors.ts): a better copy a new arrival kept (live 2026-12-02:
 * B024 3746 -> 70569), a copy stage 1/3 removed, a copy folded into its EPUB twin (B168
 * 3059 -> 31285), a chain of those, a removal or a move Undo put back; a book moved to another
 * library or gone with no record stays as written. On a migrated cleanup.db, through
 * AudioStage8.evaluateGate.
 */
import fs from 'fs';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { DiskLock } from '../src/cleanup/disk-lock';
import { ebookSuccessors } from '../src/cleanup/audio/ebook-successors';
import { AudioStage8, scoreEbookGate } from '../src/cleanup/audio/stage8-ebooks';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'lib1';
const OTHER = 'lib2';
const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup() {
  const dir = makeTempDir('s8succ');
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = initCleanupDatabase(dir);
  if (!s.ok) throw new Error(s.error);
  cleanups.push(() => s.db.close());
  return s.db;
}

let next = 1;
function change(db: Database.Database, lib: string, id: number, field = 'book'): number {
  const n = next++;
  db.prepare(
    `INSERT INTO proposed_changes (id, stage, library_id, calibre_id, calibre_uuid, field, source, class, state, created_at, updated_at)
     VALUES (?, 3, ?, ?, ?, ?, 'stage3:text', 'auto', 'applied', 0, 0)`,
  ).run(n, lib, id, `u${id}`, field);
  db.prepare(
    `INSERT OR IGNORE INTO batches (id, stage, library_id, kind, state, item_count, created_at, updated_at)
     VALUES (?, 3, ?, 'apply', 'applied', 1, 0, 0)`,
  ).run(`b${n}`, lib);
  return n;
}

/** A removal (stage 1/3, or a new arrival's better copy kept over a library book). */
function removed(
  db: Database.Database,
  gone: number,
  kept: number,
  restored?: number,
  lib = LIB,
): void {
  const n = change(db, lib, gone);
  db.prepare(
    `INSERT INTO undo_records (batch_id, change_id, library_id, removed_calibre_id, removed_uuid,
       kept_calibre_id, kept_uuid, restored_at, restored_calibre_id, restored_uuid, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
  ).run(
    `b${n}`,
    n,
    lib,
    gone,
    `u${gone}`,
    kept,
    `u${kept}`,
    restored === undefined ? null : 1,
    restored ?? null,
    restored === undefined ? null : `u${restored}`,
  );
}

function folded(db: Database.Database, gone: number, twin: number, state = 'written'): void {
  const n = change(db, LIB, gone, 'fold');
  db.prepare(
    `INSERT INTO calibre_format_writes (change_id, batch_id, library_id, kind, calibre_id, calibre_uuid,
       twin_id, twin_uuid, state, written_at) VALUES (?, ?, ?, 'fold', ?, ?, ?, ?, ?, 0)`,
  ).run(n, `b${n}`, LIB, gone, `u${gone}`, twin, `u${twin}`, state);
}

function moved(db: Database.Database, gone: number, to: number, back?: number): void {
  const n = change(db, LIB, gone, 'library');
  db.prepare(
    `INSERT INTO calibre_moves (change_id, batch_id, from_library_id, from_calibre_id, from_uuid,
       to_library_id, to_calibre_id, to_uuid, state, moved_at, back_calibre_id, back_uuid)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(
    n,
    `b${n}`,
    LIB,
    gone,
    `u${gone}`,
    OTHER,
    to,
    `v${to}`,
    back === undefined ? 'moved' : 'undone',
    back ?? null,
    back === undefined ? null : `u${back}`,
  );
}

describe('stage 8 gate: labeled ids followed to their successors', () => {
  it('follows each kind of successor, and leaves the rest as written', () => {
    const db = setup();
    removed(db, 3746, 70569); // a new arrival's better copy kept (B024)
    removed(db, 10, 11); // stage 3 removed a copy...
    removed(db, 11, 12); // ...and its kept copy was replaced later: followed again
    folded(db, 3059, 31285); // folded into its EPUB twin (B168)
    folded(db, 40, 41, 'undone'); // a fold Undo put back: the book itself
    removed(db, 50, 51, 52); // a removal Undo put back under a new id
    removed(db, 55, 56, 55); // ...or under its own id: the book itself
    moved(db, 60, 900); // moved to manga-library: nothing here took its place
    moved(db, 70, 901, 71); // moved and moved back by Undo
    removed(db, 80, 81, 81, OTHER); // another library's records never count here
    removed(db, 90, 91); // a loop in the records: kept as written
    removed(db, 91, 90);
    const f = ebookSuccessors(db, LIB);
    expect(f([3746])).toEqual([70569]);
    expect(f([10])).toEqual([12]);
    expect(f([3059, 31285])).toEqual([31285]);
    expect(f([40])).toEqual([40]);
    expect(f([50])).toEqual([52]);
    expect(f([55])).toEqual([55]);
    expect(f([60])).toEqual([60]);
    expect(f([70])).toEqual([71]);
    expect(f([80])).toEqual([80]);
    expect(f([90])).toEqual([90]);
    expect(f([6831, 45348])).toEqual([6831, 45348]); // no record: the books themselves
  });

  it('two copies replaced by one kept copy (B235) count it as right', () => {
    const db = setup();
    removed(db, 6831, 70405);
    removed(db, 45348, 70405);
    const g = scoreEbookGate(
      [{ id: 'B235', kind: 'audible_standalone', torrent: 't.m4b', calibre: [6831, 45348] }],
      () => 'u',
      () => ({ cls: 'auto', id: 70405, title: '29歳独身は異世界で自由に生きた……かった。' }),
      ebookSuccessors(db, LIB),
    );
    expect(g.passed).toBe(true);
    expect(g.followed).toEqual([{ id: 'B235', from: [6831, 45348], to: [70405] }]);
  });

  it('AudioStage8.evaluateGate passes with replaced labeled books, and still fails a wrong pair', () => {
    const db = setup();
    // Stage 5's units as the gate finds them (by torrent path).
    db.prepare('UPDATE audio_stages SET progress_json = ? WHERE stage = 5').run(
      JSON.stringify({ analysisId: 'a5', stage4Id: 'a4' }),
    );
    const units: [string, string, number | null, string][] = [
      ['u1', 'このすば 4 上.m4b', 70569, 'auto'], // replaced (3746 -> 70569)
      ['u2', 'ぼくたちのリメイク 2.m4b', 31285, 'auto'], // folded (3059 -> 31285)
      ['u3', '無職転生 8.m4b', 79229, 'auto'], // replaced (17937 -> 79229)
      ['u4', 'お母さん 上.m4b', null, 'review'], // removed, not paired automatically
      ['u5', '神様 7.m4b', 81826, 'auto'], // a new ebook where the label says none: still wrong
    ];
    for (const [key, torrent, id, cls] of units) {
      db.prepare(
        `INSERT INTO audio_meta_units (analysis_id, unit_key, name, kind, state, updated_at)
         VALUES ('a5', ?, ?, 'record', 'decided', 0)`,
      ).run(key, torrent);
      db.prepare(
        `INSERT INTO audio_online_units (analysis_id, unit_key, copy_keys, book_keys, name, kind, state, inputs_json, updated_at)
         VALUES ('a4', ?, '[]', '[]', ?, 'lookup', 'decided', ?, 0)`,
      ).run(
        key,
        torrent,
        JSON.stringify({ opening: [{ root: 'torrents', rel: torrent }], paths: [] }),
      );
      db.prepare(
        `INSERT INTO audio_ebook_pairs (unit_key, library_id, calibre_id, class, kind, audio_title, audio_hash, rules_version, decided_at)
         VALUES (?, ?, ?, ?, 'x', ?, 'h', 1, 0)`,
      ).run(key, LIB, id, cls, torrent);
    }
    removed(db, 3746, 70569);
    folded(db, 3059, 31285);
    removed(db, 17937, 79229);
    removed(db, 7516, 6069);
    const labels = [
      { id: 'B024', kind: 'split', torrent: 'このすば 4 上.m4b', calibre: [3746] },
      {
        id: 'B168',
        kind: 'audible_series',
        torrent: 'ぼくたちのリメイク 2.m4b',
        calibre: [3059, 31285],
      },
      { id: 'B196', kind: 'audible_series', torrent: '無職転生 8.m4b', calibre: [17937] },
      { id: 'B027', kind: 'split', torrent: 'お母さん 上.m4b', calibre: [7516] },
    ];
    const text = { v: JSON.stringify({ books: labels }) };
    const s8 = new AudioStage8({
      db,
      lock: new DiskLock(),
      calibre: () => ({ libraryId: LIB, snapshotFile: '', libraryDir: '' }),
      readLabels: () => ({ text: text.v, error: null }),
    });
    const g = s8.evaluateGate();
    expect(g.wrong).toEqual([]);
    expect(g.passed).toBe(true);
    expect(g.followed!.map((x) => x.id)).toEqual(['B024', 'B168', 'B196', 'B027']);
    expect(g.kinds.split).toMatchObject({ withEbook: 2, found: 1, right: 1, review: 1 });

    // Without the records the same labels fail, as on 2026-12-02.
    const asWritten = scoreEbookGate(
      labels,
      (t) => units.find((u) => u[1] === t)![0],
      (u) => {
        const r = units.find((x) => x[0] === u)!;
        return { cls: r[3], id: r[2], title: r[1] };
      },
    );
    expect(asWritten.wrong.map((w) => w.id)).toEqual(['B024', 'B196']);

    // A label of none whose pair is a new ebook is no successor: still wrong.
    text.v = JSON.stringify({
      books: [
        ...labels,
        { id: 'B178', kind: 'audible_series', torrent: '神様 7.m4b', calibre: [] },
      ],
    });
    const g2 = s8.evaluateGate();
    expect(g2.passed).toBe(false);
    expect(g2.wrong).toEqual([{ id: 'B178', title: '神様 7.m4b', got: 81826, want: null }]);
  });
});
