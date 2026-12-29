/** A renamed tag in a Calibre copy: every reader of tags gives the name the rules know. */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { readMoveCandidates } from '../src/cleanup/move/select';
import { readSnapshotBooks } from '../src/cleanup/stage1';
import { changeTagList, DEFAULT_TAG_LIST } from '../src/cleanup/stage5/tag-list';
import { useTagNames } from '../src/cleanup/stage5/tag-names';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-tag-names-'));
afterEach(() => useTagNames(DEFAULT_TAG_LIST));

function library(): string {
  const file = path.join(dir, 'metadata.db');
  fs.rmSync(file, { force: true });
  const db = new Database(file);
  db.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY, uuid TEXT, title TEXT, timestamp TEXT, last_modified TEXT, path TEXT);
    CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER, format TEXT, name TEXT, uncompressed_size INTEGER);
    CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER, tag INTEGER);
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
    CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
    INSERT INTO books VALUES (1,'u1','A','2026-01-01','2026-01-01','A'), (2,'u2','B','2026-01-01','2026-01-01','B');
    INSERT INTO data (book, format, name) VALUES (1,'EPUB','A'), (2,'EPUB','B');
    INSERT INTO tags VALUES (1,'マンガ'), (2,'漫画'), (3,'学園');
    INSERT INTO books_tags_link (book, tag) VALUES (1,1), (1,3), (2,2);
  `);
  db.close();
  return file;
}

describe('a renamed tag in Calibre', () => {
  it('books with the old and the new name read the same, and both move', () => {
    const file = library();
    const tags = () => [...readSnapshotBooks(file).values()].map((b) => b.tags);
    expect(tags()).toEqual([['マンガ', '学園'].sort(), ['漫画']]);
    useTagNames(
      changeTagList(DEFAULT_TAG_LIST, [], { group: 'format', edit: 'fmt_manga', ja: '漫画' })
        .tagList,
    );
    expect(tags()).toEqual([['マンガ', '学園'].sort(), ['マンガ']]);
    for (const setting of ['マンガ', '漫画'])
      expect(readMoveCandidates(file, [setting]).map((c) => c.calibreId)).toEqual([1, 2]);
  });
});
