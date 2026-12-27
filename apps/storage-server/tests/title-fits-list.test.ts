/**
 * The list “Shortened titles” (src/cleanup/title-fits.ts): one row per book, its newest entry,
 * and the count is of books. The table keeps one entry per title change.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { listTitleFits } from '../src/cleanup/title-fits';

const LIB = 'japanese-library';
let dir: string;
let db: Database.Database;

/** A title change that was shortened or cut: the table's triggers list it. */
function fitted(stage: number, book: number, written: string, state: string, lib = LIB): number {
  return Number(
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json,
           source, evidence_json, class, state, analysis_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'title', 'null', ?, 'rules', ?, 'auto', ?, 'a', 0, 0)`,
      )
      .run(
        stage,
        lib,
        book,
        `u${book}`,
        JSON.stringify(written),
        JSON.stringify({ fit: { from: `長い題名 ${book}`, step: 'cut', rules: [] } }),
        state,
      ).lastInsertRowid,
  );
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-title-fits-'));
  db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the list of shortened titles', () => {
  it('shows each book once, by its newest entry, and counts books', () => {
    fitted(2, 1, '題名 1 (2)', 'applied');
    fitted(4, 1, '題名 1 (4)', 'applied');
    fitted(2, 2, '題名 2', 'applied');
    fitted(5, 1, '題名 1 (5)', 'proposed');
    fitted(2, 3, '他の蔵書', 'applied', 'manga-library');
    // Every title change keeps its entry.
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM calibre_title_fits').get() as { n: number }).n,
    ).toBe(5);

    const all = listTitleFits(db, null, LIB, 0, 20);
    expect(all.total).toBe(2);
    expect(all.items.map((r) => [r.calibreId, r.stage, r.written, r.state])).toEqual([
      [1, 5, '題名 1 (5)', 'proposed'],
      [2, 2, '題名 2', 'applied'],
    ]);
    // The row's shape is as before.
    expect(Object.keys(all.items[0]).sort()).toEqual(
      ['calibreId', 'id', 'now', 'original', 'rules', 'stage', 'state', 'step', 'written'].sort(),
    );
    expect(all.items[0]).toMatchObject({
      original: '長い題名 1',
      step: 'cut',
      rules: [],
      now: null,
    });

    // Pages are of books.
    expect(listTitleFits(db, null, LIB, 1, 1).items.map((r) => r.calibreId)).toEqual([2]);
    expect(listTitleFits(db, null, LIB, 2, 20).items).toEqual([]);
    expect(listTitleFits(db, null, 'manga-library', 0, 20).total).toBe(1);
  });

  it('keeps an entry without a book as a row of its own', () => {
    const put = db.prepare(
      `INSERT INTO calibre_title_fits (library_id, calibre_id, calibre_uuid, stage, original, written, step,
         created_at, updated_at) VALUES (?, NULL, NULL, 0, ?, ?, 'cut', 0, 0)`,
    );
    put.run(LIB, '長い A', 'A…');
    put.run(LIB, '長い B', 'B…');
    const all = listTitleFits(db, null, LIB, 0, 20);
    expect(all.total).toBe(2);
    expect(all.items.map((r) => r.written)).toEqual(['B…', 'A…']);
  });
});
