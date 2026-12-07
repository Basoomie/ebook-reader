/**
 * English books part I: the daily run with every stage. The books an arrivals run hasn't
 * finished with (held-books.ts), which the library-wide English stages leave alone; the run's
 * own stage-4 lookups (EnStage4.arrivalRead/arrivalStep, through the real fetch queue with a
 * stand-in fetcher) and its stage-4 proposals (En4Write.proposeArrivals: the library's guards,
 * no spot check); the library's propose never beside an open On run's change.
 */
import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import BetterSqlite from 'better-sqlite3';
import type Database from 'better-sqlite3';
import { initCleanupDatabase, openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { arrivalsHeldBooks, ON_RUN_ANALYSIS } from '../src/cleanup/arrivals/held-books';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { FetchQueue, ENGLISH_BOOK_SITES_VERSION } from '../src/cleanup/stage4/queue';
import { setStageMode, updateStage } from '../src/cleanup/stages';
import { saveEvidence, EVIDENCE_VERSION } from '../src/cleanup/stage2';
import { EnStage4, type En4Change } from '../src/cleanup/stage4/en/analysis';
import { En4Write } from '../src/cleanup/stage4/en/write';
import { LibraryFixture } from './helpers/calibre-fixture';
import { addStage2Tables, setStage2Fields } from './helpers/stage2-fixture';
import { makeTempDir } from './helpers/spawn-server';

const LIB = 'english-library';

function freshDb(): Database.Database {
  const s = initCleanupDatabase(makeTempDir('eli-'));
  if (!s.ok) throw new Error(s.error);
  return s.db;
}

function setArrivals(db: Database.Database, mode: 'off' | 'analyse' | 'on'): void {
  db.prepare(
    `INSERT INTO calibre_arrivals_state (library_id, mode, updated_at) VALUES (?, ?, 0)
     ON CONFLICT(library_id) DO UPDATE SET mode = excluded.mode`,
  ).run(LIB, mode);
}

function addRun(
  db: Database.Database,
  id: number,
  mode: 'analyse' | 'on',
  state: 'running' | 'done' | 'failed' | 'stopped',
): void {
  db.prepare(
    `INSERT INTO calibre_arrival_runs (id, trigger, mode, state, phase, started_at, finished_at, library_id)
     VALUES (?, 'now', ?, ?, 'report', 1, ?, ?)`,
  ).run(id, mode, state, state === 'running' ? null : 2, LIB);
}

function know(
  db: Database.Database,
  calibreId: number,
  uuid: string,
  origin: string,
  runId: number | null,
  gone = false,
): void {
  db.prepare(
    `INSERT INTO calibre_known_books (library_id, calibre_id, calibre_uuid, origin, added_at, run_id, gone_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`,
  ).run(LIB, calibreId, uuid, origin, runId, gone ? 3 : null);
}

describe('English books part I: the books a run has not finished with', () => {
  it('holds nothing while the new arrivals are Off or never recorded the library', () => {
    const db = freshDb();
    expect(arrivalsHeldBooks(db, LIB, ['a', 'b'])).toEqual(new Set());
    setArrivals(db, 'analyse');
    expect(arrivalsHeldBooks(db, LIB, ['a', 'b'])).toEqual(new Set());
    know(db, 1, 'a', 'baseline', null);
    setArrivals(db, 'off');
    expect(arrivalsHeldBooks(db, LIB, ['a', 'b'])).toEqual(new Set());
  });

  it('holds new books until a finished On run took them in', () => {
    const db = freshDb();
    setArrivals(db, 'on');
    addRun(db, 1, 'analyse', 'done');
    addRun(db, 2, 'on', 'running');
    addRun(db, 3, 'on', 'done');
    addRun(db, 4, 'on', 'failed');
    addRun(db, 5, 'on', 'stopped');
    know(db, 1, 'base', 'baseline', null);
    know(db, 2, 'moved', 'move', null);
    know(db, 3, 'undone', 'undo', null);
    know(db, 4, 'preview', 'import', 1);
    know(db, 5, 'running', 'import', 2);
    know(db, 6, 'written', 'import', 3);
    know(db, 7, 'failed', 'hand', 4);
    know(db, 8, 'stopped', 'hand', 5);
    know(db, 9, 'waiting', 'hand', null);
    know(db, 10, 'converted', 'format', null);
    // A book gone from Calibre and back under the same uuid: its current row decides.
    know(db, 11, 'back', 'import', 3, true);
    know(db, 12, 'back', 'hand', null);
    const all = [
      'base',
      'moved',
      'undone',
      'preview',
      'running',
      'written',
      'failed',
      'stopped',
      'waiting',
      'converted',
      'back',
      'unrecorded',
    ];
    expect([...arrivalsHeldBooks(db, LIB, all)].sort()).toEqual(
      ['back', 'converted', 'preview', 'running', 'unrecorded', 'waiting'].sort(),
    );
    // Another library's rows hold nothing here.
    expect(arrivalsHeldBooks(db, 'japanese-library', all)).toEqual(new Set());
  });

  it('counts only On runs that did not fail as holding a field', () => {
    const db = freshDb();
    addRun(db, 1, 'analyse', 'done');
    addRun(db, 2, 'on', 'running');
    addRun(db, 3, 'on', 'failed');
    addRun(db, 4, 'on', 'done');
    const ids = (
      db
        .prepare(
          `SELECT value FROM json_each(?) WHERE ${ON_RUN_ANALYSIS.replace('analysis_id', 'value')}`,
        )
        .all(
          JSON.stringify(['arrivals:1', 'arrivals:2', 'arrivals:3', 'arrivals:4', 'en4:x:1']),
        ) as {
        value: string;
      }[]
    ).map((r) => r.value);
    expect(ids).toEqual(['arrivals:2', 'arrivals:4']);
  });
});

const answer = (s: string, status = 200) => ({
  status,
  ms: 10,
  error: null,
  body: brotliCompressSync(Buffer.from(s)),
  encoding: 'br' as const,
});

describe('English books part I: the run’s own stage-4 lookups', () => {
  let dir: string;
  let db: Database.Database;
  let q: FetchQueue;
  let lib: LibraryFixture;
  let clock = 1_000_000;
  const tick = () => (clock += 60_000);
  let held = new Set<string>();

  const pages: Record<string, string> = {
    'https://openlibrary.org/isbn/9780765326355.json': JSON.stringify({
      title: 'The Way of Kings',
      authors: [{ key: '/authors/OL1394865A' }],
      publishers: ['Tor'],
      isbn_13: ['9780765326355'],
    }),
    'https://openlibrary.org/authors/OL1394865A.json': JSON.stringify({
      key: '/authors/OL1394865A',
      name: 'Brandon Sanderson',
    }),
  };

  beforeEach(async () => {
    held = new Set();
    dir = makeTempDir('eli4-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    const s = getSettings(db).fetch;
    const fast = { enabled: true, intervalSeconds: 0.25, inFlight: 4 };
    updateSettings(db, {
      fetch: {
        ...s,
        sites: {
          ...s.sites,
          'amazon-us-search': fast,
          'amazon-us-dp': fast,
          goodreads: fast,
          openlibrary: fast,
          'googlebooks-en': fast,
        },
      },
    });
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    lib = new LibraryFixture(path.join(dir, 'calibre'), 'lib-uuid');
    lib.init();
    addStage2Tables(lib);
    for (const [uuid, title] of [
      ['u1', 'The Way of Kings'],
      ['u2', 'The Way of Kings'],
    ]) {
      const id = await lib.addBook({ uuid, title, authors: ['Brandon Sanderson'], cover: 'none' });
      setStage2Fields(lib, id, { languages: ['eng'] });
      saveEvidence(db, LIB, uuid, {
        v: EVIDENCE_VERSION,
        path: `${uuid}.epub`,
        size: 1,
        mtimeMs: 1,
        file: {
          title,
          creators: [{ name: 'Brandon Sanderson', role: 'aut', fileAs: null }],
          publishers: ['Tor'],
          languages: ['en'],
          identifiers: ['isbn:9780765326355'],
          asin: null,
          cover: null,
        },
        error: null,
        cover: null,
        readAt: 1,
      } as never);
    }
    setStageMode(db, LIB, 4, 'analyse');
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const fetchAll = () => {
    for (let i = 0; i < 50; i++) {
      const got = q.claim(tick(), 0, ENGLISH_BOOK_SITES_VERSION).requests;
      if (!got.length) return;
      for (const c of got) {
        const body = pages[c.url];
        q.report(c.id, c.leaseToken, body ? answer(body) : answer('not found', 404), clock);
      }
    }
  };

  const pass = () =>
    new EnStage4({
      db,
      queue: q,
      libraryId: LIB,
      snapshotFile: () => lib.dbFile,
      settings: () => getSettings(db).en4,
      labelsFile: () => null,
      held: (uuids) => new Set([...uuids].filter((u) => held.has(u))),
    });

  const state = (u: string) =>
    (
      db
        .prepare('SELECT state FROM en4_books WHERE library_id = ? AND calibre_uuid = ?')
        .get(LIB, u) as { state: string } | undefined
    )?.state ?? null;

  it('leaves a held book to its run, which decides it with the same requests', async () => {
    held = new Set(['u2']);
    const p = pass();
    for (let i = 0; i < 30; i++) {
      if (await p.step(() => false)) break;
      fetchAll();
    }
    expect(p.progress()!.phase).toBe('done');
    expect(p.progress()!.decided).toBe(1);
    expect(state('u1')).toBe('decided');
    expect(state('u2')).toBeNull();
    expect(p.settled()).toBe(true);
    const asked = (db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n;

    // The run: its book read, looked up and decided; the same addresses answer it (asked once).
    expect(await p.arrivalRead(['u2', 'gone'])).toBe(1);
    let r = await p.arrivalStep(['u2'], () => false);
    for (let i = 0; i < 30 && !r.done; i++) {
      fetchAll();
      r = await p.arrivalStep(['u2'], () => false);
    }
    expect(r).toMatchObject({ done: true, decided: 1, errors: 0, waiting: 0 });
    expect(state('u2')).toBe('decided');
    expect((db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n).toBe(
      asked,
    );
    expect(p.bookResult('u2')!.decisions).toEqual(p.bookResult('u1')!.decisions);
    // A run book missing from the snapshot counts as an error, never as done quietly.
    const g = await p.arrivalStep(['u2', 'gone'], () => false);
    expect(g).toMatchObject({ done: true, errors: 1 });
    // Once its run is done with it, the library pass decides it again from its stored answers
    // (its row holds the run's decision) before it is settled: no new requests.
    held = new Set();
    expect(p.settled()).toBe(false);
    for (let i = 0; i < 30; i++) if (await p.step(() => false)) break;
    expect(p.settled()).toBe(true);
    expect(p.progress()!).toMatchObject({ phase: 'done', books: 2, decided: 2, held: [] });
    expect((db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n).toBe(
      asked,
    );
    expect(db.prepare('SELECT COUNT(*) AS n FROM proposed_changes').get()).toEqual({ n: 0 });
  });

  it('decides a book its run let go against what the run wrote, not the run’s own decision', async () => {
    held = new Set(['u2']);
    const p = pass();
    for (let i = 0; i < 30; i++) {
      if (await p.step(() => false)) break;
      fetchAll();
    }
    // The run decides its book: the file's ISBN is a change against Calibre's empty identifiers.
    await p.arrivalRead(['u2']);
    let r = await p.arrivalStep(['u2'], () => false);
    for (let i = 0; i < 30 && !r.done; i++) {
      fetchAll();
      r = await p.arrivalStep(['u2'], () => false);
    }
    const fields = (u: string) => (p.bookResult(u)!.changes as En4Change[]).map((c) => c.field);
    const stale = fields('u2');
    expect(stale).toContain('isbn');
    const asked = (db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n;
    // The run writes it; the reader's snapshot changes while the run still holds the book, so
    // the library pass reads again and leaves the book's row (the run's decision) as it was.
    const ro = new BetterSqlite(lib.dbFile, { readonly: true });
    const id = (ro.prepare('SELECT id FROM books WHERE uuid = ?').get('u2') as { id: number }).id;
    ro.close();
    setStage2Fields(lib, id, { identifiers: { isbn: '9780765326355' } });
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(lib.dbFile, later, later);
    for (let i = 0; i < 30; i++) if (await p.step(() => false)) break;
    expect(p.progress()!.held).toEqual(['u2']);
    expect(fields('u2')).toEqual(stale);
    // The run is done with it: the pass is not settled until the book is decided against the
    // snapshot it wrote (so the library's proposals never offer the run's write again).
    held = new Set();
    expect(p.settled()).toBe(false);
    expect(p.needsWork()).toBe(true);
    for (let i = 0; i < 30; i++) if (await p.step(() => false)) break;
    expect(p.settled()).toBe(true);
    expect(fields('u2')).not.toContain('isbn');
    expect(fields('u2')).toEqual(fields('u1').filter((f) => f !== 'isbn'));
    expect((db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n).toBe(
      asked,
    );
  });

  it('reads a decided book again for a run, keeping its stored answers', async () => {
    const p = pass();
    for (let i = 0; i < 30; i++) {
      if (await p.step(() => false)) break;
      fetchAll();
    }
    const before = p.bookResult('u1')!.decisions;
    const asked = (db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n;
    held = new Set(['u1']);
    await p.arrivalRead(['u1']);
    expect(state('u1')).toBe('read');
    let r = await p.arrivalStep(['u1'], () => false);
    for (let i = 0; i < 10 && !r.done; i++) r = await p.arrivalStep(['u1'], () => false);
    expect(r.done).toBe(true);
    expect(p.bookResult('u1')!.decisions).toEqual(before);
    expect((db.prepare('SELECT COUNT(*) AS n FROM fetch_requests').get() as { n: number }).n).toBe(
      asked,
    );
  });
});

describe('English books part I: the run’s stage-4 proposals', () => {
  function setup(heldBooks: Set<string>) {
    const db = freshDb();
    const calibre: Record<
      string,
      { identifiers: Record<string, string>; authors: string[]; title: string }
    > = {
      u1: { identifiers: {}, authors: ['A'], title: 'One' },
      u2: { identifiers: {}, authors: ['B'], title: 'Two' },
      u3: { identifiers: { amazon: 'B-HELD' }, authors: ['C'], title: 'Three' },
    };
    const put = (uuid: string, id: number, changes: En4Change[]) =>
      db
        .prepare(
          `INSERT INTO en4_books (library_id, calibre_uuid, calibre_id, state, decision_json, changes_json, updated_at)
           VALUES (?, ?, ?, 'decided', '{}', ?, 0)`,
        )
        .run(LIB, uuid, id, JSON.stringify(changes));
    const id = (field: 'asin' | 'goodreads', v: string): En4Change => ({
      field,
      old: null,
      new: v,
      from: 'x',
      review: false,
      why: null,
    });
    const title = (v: string): En4Change => ({
      field: 'title',
      old: null,
      new: v,
      from: 'f',
      review: false,
      why: null,
    });
    put('u1', 1, [id('goodreads', '11'), title('One!')]);
    // u2 (the run's book): an Amazon id u3 holds, a Goodreads id of its own, a title.
    put('u2', 2, [id('asin', 'B-HELD'), id('goodreads', '22'), title('Two!')]);
    put('u3', 3, []);
    updateStage(db, LIB, 4, {
      progress: {
        libraryId: LIB,
        phase: 'done',
        finishedAt: 100,
        en4ai: { runId: 'r', phase: 'done', finishedAt: 200 },
      },
    });
    const en4 = {
      progress: () => ({ libraryId: LIB, phase: 'done', finishedAt: 100 }),
      needsWork: () => false,
      readBooks: async () => {},
      heldBooks: () => heldBooks,
      heldJson: () => JSON.stringify([...heldBooks]),
      calibreNow: (u: string) => ({
        title: calibre[u].title,
        authors: calibre[u].authors,
        series: null,
        seriesIndex: null,
        publisher: null,
        identifiers: calibre[u].identifiers,
        illustrators: null,
      }),
      identifierHolders: () => {
        const m = new Map<string, Set<string>>();
        for (const [u, c] of Object.entries(calibre))
          for (const [k, v] of Object.entries(c.identifiers))
            m.set(`${k}\n${v.toLowerCase()}`, new Set([u]));
        return m;
      },
      labelsFile: () => null,
    } as unknown as EnStage4;
    const w = new En4Write({
      db,
      libraryId: LIB,
      en4,
      aiDone: () => true,
      plan: async () => ({ batch: null, reason: null }),
    });
    return { db, w };
  }

  const rows = (db: Database.Database) =>
    (
      db
        .prepare(
          `SELECT calibre_uuid, field, class, analysis_id FROM proposed_changes WHERE stage = 4 ORDER BY id`,
        )
        .all() as { calibre_uuid: string; field: string; class: string; analysis_id: string }[]
    ).map((r) => `${r.analysis_id} ${r.calibre_uuid} ${r.field} ${r.class}`);

  it('proposes the run’s book under the run with the library’s guards and no spot check', async () => {
    const { db, w } = setup(new Set(['u2']));
    addRun(db, 7, 'on', 'running');
    await w.propose();
    // The library leaves the held book alone.
    expect(rows(db)).toEqual([`en4:${LIB}:1 u1 title auto`, `en4:${LIB}:1 u1 identifiers auto`]);
    const spot = w.spotCounts().size;
    const r = await w.proposeArrivals(['u2'], 'arrivals:7');
    expect(r.books).toBe(1);
    expect(r.auto).toEqual({ identifiers: 1, title: 1 });
    expect(r.review).toEqual({ identifiers: 1 });
    expect(
      rows(db)
        .filter((x) => x.startsWith('arrivals:7'))
        .sort(),
    ).toEqual([
      'arrivals:7 u2 identifiers auto',
      'arrivals:7 u2 identifiers review',
      'arrivals:7 u2 title auto',
    ]);
    // Asking again replaces the run's open proposals, never adding twice.
    await w.proposeArrivals(['u2'], 'arrivals:7');
    expect(rows(db).filter((x) => x.startsWith('arrivals:7'))).toHaveLength(3);
    expect(w.spotCounts().size).toBe(spot);
  });

  it('never proposes a field beside an open On run’s change, and replaces the library’s', async () => {
    const { db, w } = setup(new Set());
    addRun(db, 7, 'on', 'done');
    addRun(db, 8, 'analyse', 'done');
    // The library first proposed u2 (before a run took it in again).
    await w.propose();
    expect(rows(db).filter((x) => x.includes(' u2 '))).toHaveLength(3);
    // The On run's proposals of u2 replace the library's open ones.
    await w.proposeArrivals(['u2'], 'arrivals:7');
    expect(rows(db).filter((x) => x.includes(' u2 ') && x.startsWith('en4:'))).toEqual([]);
    // The library deciding again leaves u2's fields to the On run while they are open…
    await w.propose();
    expect(rows(db).filter((x) => x.includes(' u2 ') && x.startsWith('en4:'))).toEqual([]);
    // …but a Preview run's proposals hold nothing.
    db.prepare(
      `UPDATE proposed_changes SET analysis_id = 'arrivals:8' WHERE analysis_id = 'arrivals:7'`,
    ).run();
    await w.propose();
    expect(rows(db).filter((x) => x.includes(' u2 ') && x.startsWith('en4:'))).toHaveLength(3);
  });
});
