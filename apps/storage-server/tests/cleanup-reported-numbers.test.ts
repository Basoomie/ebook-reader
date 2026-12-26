/**
 * Numbers and rows the cleanup pages show that the server already held and did not report
 * (the pages' redesign, 2026-12-26). Reading only: nothing here is written or stored.
 *  - Audiobooks, "Books and file health": the files without chapters and without a cover, the
 *    rows behind the two counts the step always showed.
 *  - Audiobooks, "Same recording twice?": how many groups have no choice of the user yet.
 *  - Books, five id steps: `?run=new` reads a step's list from the rows its daily pass keeps.
 */
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import type Database from 'better-sqlite3';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { errorHandler } from '../src/api/errors';
import { AudioCleanupService } from '../src/cleanup/audio/audio-cleanup-service';
import { ENGLISH_AUDIO, JAPANESE_AUDIO, type AudioLibrary } from '../src/cleanup/audio/library';
import { booksCounts } from '../src/cleanup/audio/stage2-books';
import { openReviewGroups } from '../src/cleanup/audio/stage3-dups';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import type { CleanupService } from '../src/cleanup/cleanup-service';
import { createCleanupRouter } from '../src/cleanup/routes';
import { makeTempDir } from './helpers/spawn-server';

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

function freshDb(): Database.Database {
  const s = initCleanupDatabase(makeTempDir('reported-numbers'));
  if (!s.ok) throw new Error(s.error);
  closers.push(() => s.db.close());
  return s.db;
}

const plan = (db: Database.Database, sql: string, ...args: unknown[]) =>
  (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[])
    .map((r) => r.detail)
    .join(' | ');

describe('audiobooks: the files without chapters and without a cover', () => {
  let ino = 1;
  function file(
    db: Database.Database,
    rel: string,
    h: { format: string; chapters: number | null; cover: number | null; ok?: number } | null,
    o: { library?: string; root?: string; kind?: string; gone?: boolean } = {},
  ): void {
    const id = Number(
      db
        .prepare(
          `INSERT INTO audio_files (library, root, rel_path, ext, kind, size, mtime_ms, dev, ino, nlink, first_seen_at, seen_at, gone_at)
           VALUES (?, ?, ?, '.m4b', ?, 1, 1, 1, ?, 1, 1, 1, ?)`,
        )
        .run(
          o.library ?? 'japanese',
          o.root ?? 'torrents',
          rel,
          o.kind ?? 'audio',
          ino++,
          o.gone ? 2 : null,
        ).lastInsertRowid,
    );
    if (h)
      db.prepare(
        `INSERT INTO audio_file_health (file_id, size, mtime_ms, format, chapter_count, has_cover, header_ok, checked_at)
         VALUES (?, 1, 1, ?, ?, ?, ?, 1)`,
      ).run(id, h.format, h.chapters, h.cover, h.ok ?? 1);
  }
  const files = (db: Database.Database, library: AudioLibrary, list: string) =>
    AudioCleanupService.prototype.files.call({ db, stage1: null, library } as never, list) as {
      total: number;
      items: Record<string, unknown>[];
    };

  it('lists exactly the files the step’s two counts count, each library’s own', () => {
    const db = freshDb();
    file(db, 'A/whole.m4b', { format: 'mp4', chapters: 12, cover: 1 });
    file(db, 'B/no-chapters.m4b', { format: 'mp4', chapters: 0, cover: 1 });
    file(db, 'C/never-counted.m4b', { format: 'mp4', chapters: null, cover: 1 });
    file(db, 'D/track.mp3', { format: 'mp3', chapters: 0, cover: 0 });
    file(db, 'E/unreadable.m4b', { format: 'mp3', chapters: 0, cover: 0, ok: 0 });
    file(db, 'F/gone.m4b', { format: 'mp4', chapters: 0, cover: 0 }, { gone: true });
    file(db, 'G/not-checked.m4b', null);
    file(db, 'H/in-library.m4b', { format: 'mp4', chapters: 0, cover: 0 }, { root: 'library' });
    file(db, 'Y/english.m4b', { format: 'mp4', chapters: 0, cover: 0 }, { library: 'english' });

    const chapters = files(db, JAPANESE_AUDIO, 'no_chapters');
    expect(chapters.items.map((i) => i.rel_path)).toEqual([
      'H/in-library.m4b',
      'B/no-chapters.m4b',
      'C/never-counted.m4b',
    ]);
    expect(chapters.total).toBe(3);
    const cover = files(db, JAPANESE_AUDIO, 'no_cover');
    expect(cover.items.map((i) => i.rel_path)).toEqual(['H/in-library.m4b', 'D/track.mp3']);
    expect(cover.total).toBe(2);
    expect(files(db, ENGLISH_AUDIO, 'no_chapters').items.map((i) => i.rel_path)).toEqual([
      'Y/english.m4b',
    ]);
    expect(files(db, ENGLISH_AUDIO, 'no_cover').total).toBe(1);

    // The rows have the neighbouring lists' columns.
    const damaged = db.prepare('UPDATE audio_file_health SET start_decode_ok = 0').run();
    expect(damaged.changes).toBeGreaterThan(0);
    expect(Object.keys(chapters.items[0]).sort()).toEqual(
      Object.keys(files(db, JAPANESE_AUDIO, 'damaged').items[0]).sort(),
    );

    // Each list holds what the step's count counts (both folders together).
    const k = booksCounts(db, 'none', 'japanese');
    expect(k['torrents.health.mp4_no_chapters'] + k['library.health.mp4_no_chapters']).toBe(
      chapters.total,
    );
    expect(k['torrents.health.no_cover'] + k['library.health.no_cover']).toBe(cover.total);
  });

  it('reads the library’s files through an index, never every file of both libraries', () => {
    const db = freshDb();
    for (const where of [
      `f.library = 'japanese' AND f.gone_at IS NULL AND f.kind = 'audio' AND h.format = 'mp4' AND COALESCE(h.chapter_count, 0) = 0`,
      `f.library = 'japanese' AND f.gone_at IS NULL AND f.kind = 'audio' AND h.has_cover = 0 AND h.header_ok = 1`,
    ]) {
      const p = plan(
        db,
        `SELECT COUNT(*) FROM audio_files f JOIN audio_file_health h ON h.file_id = f.id WHERE ${where}`,
      );
      expect(p, p).toMatch(/SEARCH f USING (COVERING )?INDEX audio_files_/);
      expect(p, p).toMatch(/SEARCH h USING INTEGER PRIMARY KEY/);
    }
  });
});

describe('audiobooks: the copy groups with no choice yet', () => {
  function group(db: Database.Database, analysis: string, key: string, outcome: string): void {
    db.prepare(
      `INSERT INTO audio_dup_groups (analysis_id, group_key, kind, first_test, tests_json, members, outcome)
       VALUES (?, ?, 'group', 'title', '[]', 2, ?)`,
    ).run(analysis, key, outcome);
  }
  const decide = (db: Database.Database, key: string) =>
    db
      .prepare(
        `INSERT INTO audio_dup_decisions (group_key, member_keys, decision, decided_at) VALUES (?, '[]', 'keep_all', 1)`,
      )
      .run(key);

  it('counts this analysis’ groups to look at that have no choice, and follows each choice', () => {
    const db = freshDb();
    group(db, 'a', 'g1', 'review');
    group(db, 'a', 'g2', 'review');
    group(db, 'a', 'g3', 'review');
    group(db, 'a', 'g4', 'auto');
    group(db, 'old', 'g9', 'review');
    expect(openReviewGroups(db, 'a')).toBe(3);
    decide(db, 'g2');
    decide(db, 'g4'); // a choice on a proven group is none of these
    decide(db, 'gone'); // a choice kept from an earlier analysis
    expect(openReviewGroups(db, 'a')).toBe(2);
    decide(db, 'g1');
    decide(db, 'g3');
    expect(openReviewGroups(db, 'a')).toBe(0);
    expect(openReviewGroups(db, 'old')).toBe(1);
    db.prepare(`DELETE FROM audio_dup_decisions WHERE group_key = 'g3'`).run();
    expect(openReviewGroups(db, 'a')).toBe(1);
    expect(openReviewGroups(db, 'never')).toBe(0);
  });

  it('is read through the groups’ index and one key lookup per group', () => {
    const db = freshDb();
    const p = plan(
      db,
      `SELECT COUNT(*) AS n FROM audio_dup_groups g INDEXED BY audio_dup_groups_outcome
       WHERE g.analysis_id = 'a' AND g.outcome = 'review'
         AND NOT EXISTS (SELECT 1 FROM audio_dup_decisions d WHERE d.group_key = g.group_key)`,
    );
    expect(p, p).toMatch(
      /SEARCH g USING INDEX audio_dup_groups_outcome \(analysis_id=\? AND outcome=\?\)/,
    );
    expect(p, p).toMatch(/SEARCH d USING (COVERING )?INDEX sqlite_autoindex_audio_dup_decisions_1/);
    expect(p, p).not.toMatch(/SCAN/);
  });
});

describe('books: a step’s list from the rows of its daily pass', () => {
  const LIB = 'japanese-library';
  type Call = [who: string, ...args: unknown[]];

  /** The app with each step's two readers (the card's, the daily pass's) as stand-ins. */
  function appWith(daily: boolean) {
    const calls: Call[] = [];
    const answer = (who: string) => ({ total: 1, items: [{ from: who }] });
    const reader = (who: string) => ({
      listGroups: (...a: unknown[]) => (calls.push([who, ...a]), answer(who)),
      listLinks: (...a: unknown[]) => (calls.push([who, ...a]), answer(who)),
      list: (...a: unknown[]) => (calls.push([who, ...a]), answer(who)),
      listBooks: (...a: unknown[]) => (calls.push([who, ...a]), answer(who)),
      state: () => ({ progress: { run: who === 'card' ? 3 : 8 } }),
    });
    const card = reader('card');
    const own = daily ? reader('daily') : null;
    const service = {
      libraryOr: () => LIB,
      noPassesFor: () => null,
      sharedIdsOf: () => card,
      rdbSeriesOf: () => card,
      seriesLinksOf: () => card,
      wrongVolumeOf: () => card,
      lp: () => ({
        listings: card,
        sharedIdsNew: own,
        rdbSeriesNew: own,
        seriesLinksNew: own,
        wrongVolumeNew: own,
        listingsNew: own,
      }),
    } as unknown as CleanupService;
    const app = express();
    app.use(express.json());
    app.use('/api/v1', createCleanupRouter({ service }));
    app.use(errorHandler);
    const server: Server = app.listen(0);
    closers.push(() => server.close());
    const port = (server.address() as AddressInfo).port;
    const get = async (path: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/cleanup/${path}`);
      return { status: r.status, body: (await r.json()) as { total: number; items: unknown[] } };
    };
    return { get, calls };
  }

  const ROUTES: [path: string, args: unknown[]][] = [
    ['shared-ids/list?outcome=same', [{ outcome: 'same', key: null, how: null }, 0, 20]],
    ['rdb-series/list?outcome=join', ['join', 0, 20]],
    ['series-links/list?part=isbn', ['isbn', true, 0, 20]],
    ['wrong-volume/list?wrong=0', [false, 0, 20]],
  ];

  it('reads the card’s rows as before, and the daily pass’s with run=new, by the same reader', async () => {
    const { get, calls } = appWith(true);
    for (const [path, args] of ROUTES) {
      calls.length = 0;
      expect((await get(path)).body).toEqual({ total: 1, items: [{ from: 'card' }] });
      // The daily pass's rows say so, so a page never takes the card's for them.
      expect((await get(`${path}&run=new`)).body).toEqual({
        total: 1,
        items: [{ from: 'daily' }],
        run: 'new',
      });
      expect((await get(`${path}&run=other`)).body).toEqual({
        total: 1,
        items: [{ from: 'card' }],
      });
      expect(calls, path).toEqual([
        ['card', ...args],
        ['daily', ...args],
        ['card', ...args],
      ]);
    }
    // Bookmeter links: the reader takes the library and its own pass's number.
    calls.length = 0;
    expect((await get('bookmeter-links/list?state=keep')).body.items).toEqual([{ from: 'card' }]);
    expect((await get('bookmeter-links/list?state=keep&run=new')).body.items).toEqual([
      { from: 'daily' },
    ]);
    expect(calls).toEqual([
      ['card', LIB, 3, 'keep', 0, 20],
      ['daily', LIB, 8, 'keep', 0, 20],
    ]);
  });

  it('answers an empty list where a library has no daily pass', async () => {
    const { get, calls } = appWith(false);
    for (const [path] of [...ROUTES, ['bookmeter-links/list?state=keep', []] as const]) {
      const r = await get(`${path}&run=new`);
      expect(r.status, path).toBe(200);
      expect(r.body, path).toEqual({ total: 0, items: [], run: 'new' });
    }
    expect(calls).toEqual([]);
    expect((await get('wrong-volume/list?wrong=1')).body.total).toBe(1);
  });
});
