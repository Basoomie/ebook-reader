/**
 * The server's stalls, part 4 (2026-11-30): the batch planner's snapshot read in slices equals
 * one whole read (a book's two languages on one item_order in the index's order); cleanup.db 51's
 * fetch queue counts, each site's last 501 attempts and stage 2's counts equal counting the rows
 * through any mix of changes.
 */
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { stage2CountsOf } from '../src/cleanup/proposal-counts';
import {
  plannerSnapshot,
  readStage2Snapshot,
  readStage2SnapshotAsync,
} from '../src/cleanup/stage2-snapshot';
import {
  fetchRequestCounts,
  lastAttempts,
  recentAttempts,
} from '../src/cleanup/stage4/fetch-figures';
import { readStage4Extras, readStage4ExtrasAsync } from '../src/cleanup/stage4/snapshot4';
import { makeTempDir } from './helpers/spawn-server';

const cleanupDb = () => {
  const s = initCleanupDatabase(makeTempDir('poll-stalls4'));
  if (!s.ok) throw new Error(s.error);
  return s.db;
};

function rand(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}
const pick = <T>(r: () => number, a: readonly T[]) => a[Math.floor(r() * a.length)];
/** Maps as their entries in order, so key order counts too. */
const text = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) => (x instanceof Map ? { map: [...x.entries()] } : x));

/** A Calibre-shaped metadata.db with the tables the snapshot reads (Calibre's own schema). */
function makeSnapshot(file: string, books: number, r: () => number): void {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, sort TEXT, author_sort TEXT,
      has_cover BOOL DEFAULT 0, path TEXT NOT NULL DEFAULT '', uuid TEXT, last_modified TEXT,
      series_index REAL NOT NULL DEFAULT 1.0);
    CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, format TEXT NOT NULL,
      uncompressed_size INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL);
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT,
      link TEXT NOT NULL DEFAULT '', UNIQUE(name));
    CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
      author INTEGER NOT NULL, UNIQUE(book, author));
    CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, UNIQUE (name));
    CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
      tag INTEGER NOT NULL, UNIQUE(book, tag));
    CREATE TABLE identifiers (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
      type TEXT NOT NULL DEFAULT 'isbn' COLLATE NOCASE, val TEXT NOT NULL COLLATE NOCASE,
      UNIQUE(book, type));
    CREATE TABLE publishers (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE,
      sort TEXT COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(name));
    CREATE TABLE books_publishers_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
      publisher INTEGER NOT NULL, UNIQUE(book));
    CREATE TABLE languages (id INTEGER PRIMARY KEY, lang_code TEXT NOT NULL COLLATE NOCASE,
      link TEXT NOT NULL DEFAULT '', UNIQUE(lang_code));
    CREATE TABLE books_languages_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
      lang_code INTEGER NOT NULL, item_order INTEGER NOT NULL DEFAULT 0, UNIQUE(book, lang_code));
    CREATE INDEX books_languages_link_bidx ON books_languages_link (book);
    CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT,
      link TEXT NOT NULL DEFAULT '', UNIQUE (name));
    CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
      series INTEGER NOT NULL, UNIQUE(book));
    CREATE TABLE comments (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, text TEXT NOT NULL
      COLLATE NOCASE, UNIQUE(book));
    CREATE TABLE custom_columns (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL,
      name TEXT NOT NULL, datatype TEXT NOT NULL, display TEXT DEFAULT '{}');
    INSERT INTO custom_columns (id, label, name, datatype) VALUES (1, 'illustrator', 'Illustrator', 'text');
    CREATE TABLE custom_column_1 (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL
      COLLATE NOCASE, link TEXT NOT NULL DEFAULT '', UNIQUE(value));
    CREATE TABLE books_custom_column_1_link (id INTEGER PRIMARY KEY AUTOINCREMENT,
      book INTEGER NOT NULL, value INTEGER NOT NULL, UNIQUE(book, value));
  `);
  const langs = ['jpn', 'eng', 'zho', 'kor'];
  db.transaction(() => {
    for (let i = 0; i < 40; i++) {
      db.prepare('INSERT INTO authors (name) VALUES (?)').run(`Author|${i}`);
      db.prepare('INSERT INTO tags (name) VALUES (?)').run(
        `tag ${String.fromCharCode(97 + (i % 26))}${i}`,
      );
      db.prepare('INSERT INTO publishers (name) VALUES (?)').run(`Pub ${i}`);
      db.prepare('INSERT INTO series (name) VALUES (?)').run(`Series ${i}`);
      db.prepare('INSERT INTO custom_column_1 (value) VALUES (?)').run(`Ill ${i}`);
    }
    for (const l of langs) db.prepare('INSERT INTO languages (lang_code) VALUES (?)').run(l);
    // Ids with gaps past one slice, a book without a uuid, links added in shuffled order.
    for (let k = 0; k < books; k++) {
      const id = 1 + k * 3;
      db.prepare(
        'INSERT INTO books (id, title, sort, author_sort, has_cover, path, uuid, last_modified, series_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        `T${id}`,
        `t${id}`,
        `s${id}`,
        k % 2,
        `A/T${id} (${id})`,
        k % 50 === 7 ? '' : `u-${id}`,
        `2026-11-${10 + (k % 18)}`,
        k % 9,
      );
      if (k % 4 !== 0)
        db.prepare("INSERT INTO data (book, format, name) VALUES (?, 'EPUB', ?)").run(id, `f${id}`);
    }
    const ids = (db.prepare('SELECT id FROM books').all() as { id: number }[]).map((x) => x.id);
    for (let n = 0; n < books * 6; n++) {
      const b = pick(r, ids);
      const k = Math.floor(r() * 40) + 1;
      const which = r();
      const ins = (sql: string, ...a: unknown[]) =>
        db.prepare(`INSERT OR IGNORE INTO ${sql}`).run(...a);
      if (which < 0.2) ins('books_authors_link (book, author) VALUES (?, ?)', b, k);
      else if (which < 0.4) ins('books_tags_link (book, tag) VALUES (?, ?)', b, k);
      else if (which < 0.55)
        ins(
          'identifiers (book, type, val) VALUES (?, ?, ?)',
          b,
          pick(r, ['isbn', 'ISBN', 'amazon_jp', 'google']),
          `v${n}`,
        );
      else if (which < 0.62) ins('books_publishers_link (book, publisher) VALUES (?, ?)', b, k);
      else if (which < 0.75)
        // item_order often 0 for every language (as calibre writes it).
        ins(
          'books_languages_link (book, lang_code, item_order) VALUES (?, ?, ?)',
          b,
          1 + Math.floor(r() * 4),
          r() < 0.7 ? 0 : Math.floor(r() * 3),
        );
      else if (which < 0.82) ins('books_series_link (book, series) VALUES (?, ?)', b, k);
      else if (which < 0.9) ins('comments (book, text) VALUES (?, ?)', b, `c${n}`);
      else ins('books_custom_column_1_link (book, value) VALUES (?, ?)', b, k);
    }
  })();
  db.close();
}

/** The whole reads before part 4, as they were. */
function wholeLanguages(file: string): Map<number, string[]> {
  const db = new Database(file, { readonly: true });
  const out = new Map<number, string[]>();
  for (const l of db
    .prepare(
      `SELECT l.book, g.lang_code FROM books_languages_link l JOIN languages g ON g.id = l.lang_code
       ORDER BY l.book, l.item_order`,
    )
    .all() as { book: number; lang_code: string }[])
    out.set(l.book, [...(out.get(l.book) ?? []), l.lang_code]);
  db.close();
  return out;
}

describe("the batch planner's snapshot read in slices", () => {
  it('equals one whole read, in every order', async () => {
    const file = path.join(makeTempDir('poll-stalls4-snap'), 'snap.db');
    makeSnapshot(file, 900, rand(5));
    const snap = readStage2Snapshot(file);
    const async = await readStage2SnapshotAsync(file);
    expect(text(async)).toBe(text(snap));
    expect(snap.books.size).toBe(900 - 18);
    // Languages in the whole read's order, ties on item_order included.
    const langs = wholeLanguages(file);
    for (const [id, b] of snap.books) expect(b.languages).toEqual(langs.get(id) ?? []);
    // Authors' '|' read as ',', the first publisher, illustrators per book.
    expect(snap.names.author.get('author,3')).toBe('Author,3');
    const planner = await plannerSnapshot(file);
    expect(text(planner.snap)).toBe(text(snap));
    expect([...planner.byUuid.keys()]).toEqual([...snap.books.values()].map((b) => b.uuid));
    // Read again only when the file changes.
    expect(await plannerSnapshot(file)).toBe(planner);
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(file, t, t);
    expect(await plannerSnapshot(file)).not.toBe(planner);
    expect(text(await readStage4ExtrasAsync(file))).toBe(text(readStage4Extras(file)));
    const ex = readStage4Extras(file);
    expect(ex.size).toBe(900);
    for (const e of ex.values()) if (e.series === null) expect(e.seriesIndex).toBeNull();
  });
});

describe("cleanup.db 51's fetch queue figures", () => {
  it('equal counting and joining the rows through every change', () => {
    const db = cleanupDb();
    const r = rand(13);
    const sites = ['amazon-dp', 'amazon-search', 'bookmeter', 'audible'];
    const states = ['queued', 'leased', 'done', 'gone', 'failed'];
    let key = 0;
    const counted = () =>
      db
        .prepare('SELECT site, state, COUNT(*) AS n FROM fetch_requests GROUP BY site, state')
        .all();
    const joined = (site: string) =>
      db
        .prepare(
          `SELECT a.at, r.created_at AS created FROM fetch_attempts a
           JOIN fetch_requests r ON r.id = a.request_id
           WHERE a.site = ? ORDER BY a.at DESC LIMIT 501`,
        )
        .all(site);
    const recentOld = (since: number) =>
      db
        .prepare(
          `SELECT site, COUNT(*) AS n, SUM(outcome = 'challenge') AS challenges, SUM(outcome = 'error') AS errors,
             AVG(ms) AS ms, MIN(at) AS first FROM fetch_attempts WHERE at >= ? GROUP BY site`,
        )
        .all(since);
    let at = 1000;
    for (let i = 0; i < 2500; i++) {
      const op = r();
      const ids = (db.prepare('SELECT id FROM fetch_requests').all() as { id: number }[]).map(
        (x) => x.id,
      );
      if (op < 0.3 || ids.length === 0) {
        db.prepare(
          `INSERT INTO fetch_requests (site, key, url, state, created_at, updated_at)
           VALUES (?, ?, 'u', ?, ?, 0)`,
        ).run(pick(r, sites), `k${key++}`, pick(r, states), Math.floor(r() * 5000));
      } else if (op < 0.75) {
        // Attempts, often on the same millisecond.
        const id = pick(r, ids);
        const site = (
          db.prepare('SELECT site FROM fetch_requests WHERE id = ?').get(id) as {
            site: string;
          }
        ).site;
        if (r() < 0.7) at += Math.floor(r() * 3);
        db.prepare(
          `INSERT INTO fetch_attempts (request_id, site, at, ms, outcome) VALUES (?, ?, ?, ?, ?)`,
        ).run(id, site, at, Math.floor(r() * 900), pick(r, ['ok', 'error', 'challenge']));
      } else if (op < 0.95) {
        db.prepare('UPDATE fetch_requests SET state = ? WHERE id = ?').run(
          pick(r, states),
          pick(r, ids),
        );
      } else {
        // Only a request without attempts can go (cleanup.db's foreign keys).
        db.prepare(
          `DELETE FROM fetch_requests WHERE id = ? AND NOT EXISTS (
             SELECT 1 FROM fetch_attempts WHERE request_id = fetch_requests.id)`,
        ).run(pick(r, ids));
      }
      if (i % 100 === 0) {
        expect(fetchRequestCounts(db)).toEqual(expect.arrayContaining(counted()));
        expect(fetchRequestCounts(db).length).toBe(counted().length);
        for (const s of sites) expect(lastAttempts(db, s)).toEqual(joined(s));
        expect(recentAttempts(db, sites, at - 200)).toEqual(
          expect.arrayContaining(recentOld(at - 200)),
        );
        expect(recentAttempts(db, sites, at - 200).length).toBe(recentOld(at - 200).length);
      }
    }
    expect(fetchRequestCounts(db, ['audible'])).toEqual(
      (counted() as { site: string }[]).filter((c) => c.site === 'audible'),
    );
    for (const s of sites) expect(lastAttempts(db, s)).toEqual(joined(s));
    db.close();
  });
});

describe("stage 2's counts", () => {
  it('equal counting the rows for any current analysis, decided rows included', () => {
    const db = cleanupDb();
    const r = rand(17);
    const analyses = ['an-1', 'an-2', null];
    const states = ['proposed', 'queued', 'applied', 'kept', 'skipped', 'undone'];
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, new_json,
         source, class, state, analysis_id, decided_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '"x"', 'test', ?, ?, ?, ?, 0, 0)`,
    );
    for (let i = 0; i < 1500; i++) {
      ins.run(
        pick(r, [2, 2, 2, 4]),
        pick(r, ['lib-a', 'lib-b']),
        i,
        `u${i}`,
        pick(r, ['title', 'authors', 'tags']),
        pick(r, ['auto', 'review']),
        pick(r, states),
        pick(r, analyses),
        r() < 0.2 ? 'user' : null,
      );
      if (r() < 0.2)
        db.prepare('UPDATE proposed_changes SET state = ?, decided_by = ? WHERE id = ?').run(
          pick(r, states),
          r() < 0.5 ? 'user' : null,
          1 + Math.floor(r() * (i + 1)),
        );
    }
    const old = (lib: string, a: string | null) =>
      db
        .prepare(
          `SELECT field, class, state, COUNT(*) AS n FROM proposed_changes WHERE stage = 2 AND library_id = ?
           AND ((state IN ('queued', 'applied', 'undone', 'kept') OR analysis_id = ?) OR decided_by IS NOT NULL)
           GROUP BY field, class, state`,
        )
        .all(lib, a);
    for (const lib of ['lib-a', 'lib-b', 'lib-c'])
      for (const a of ['an-1', 'an-2', 'an-9', null])
        expect(stage2CountsOf(db, lib, a)).toEqual(old(lib, a));
    db.close();
  });
});
