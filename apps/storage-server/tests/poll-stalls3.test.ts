/**
 * The server's stalls, part 3 (2026-11-30): cleanup.db 49's counts stay equal to counting the
 * rows through any mix of inserts, updates and deletes; the planner's manga books come from the
 * new index; the labels file is read again only when it changes.
 */
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { initCleanupDatabase } from '../src/cleanup/cleanup-db';
import { mangaBooks } from '../src/cleanup/format-gate';
import {
  arrivalPairCounts,
  proposalCount,
  proposalCountsByState,
} from '../src/cleanup/proposal-counts';
import { loadGold } from '../src/cleanup/stage2-gate';
import { makeTempDir } from './helpers/spawn-server';
import { measureInThisTest, offAfterEach } from './helpers/measuring';

const cleanupDb = () => {
  const s = initCleanupDatabase(makeTempDir('poll-stalls3'));
  if (!s.ok) throw new Error(s.error);
  return s.db;
};

// A seeded random sequence, so a failure can be run again.
function rand(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}
const pick = <T>(r: () => number, a: readonly T[]) => a[Math.floor(r() * a.length)];

function proposalsMatch(db: Database.Database) {
  const rows = db
    .prepare(
      `SELECT library_id AS l, stage AS s, COALESCE(analysis_id, '') AS a, field AS f, class AS c,
              state AS st, COUNT(*) AS n
       FROM proposed_changes GROUP BY 1, 2, 3, 4, 5, 6`,
    )
    .all() as { l: string; s: number; a: string; f: string; c: string; st: string; n: number }[];
  const stored = db
    .prepare(
      `SELECT library_id AS l, stage AS s, analysis_id AS a, field AS f, class AS c, state AS st, n
       FROM proposal_counts WHERE n <> 0`,
    )
    .all();
  expect(stored).toEqual(expect.arrayContaining(rows));
  expect(stored.length).toBe(rows.length);
}

offAfterEach();

describe('proposal counts kept by triggers', () => {
  it('equal the rows through inserts, updates and deletes', () => {
    const db = cleanupDb();
    const r = rand(7);
    const libs = ['lib-a', 'lib-b'];
    const analyses = ['an-1', 'an-2', null];
    const fields = ['title', 'identifiers', 'tags', 'format'];
    const states = ['proposed', 'queued', 'applied', 'kept', 'skipped', 'undone'];
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, new_json,
         source, class, state, analysis_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, '"x"', 'test', ?, ?, ?, 0, 0)`,
    );
    for (let i = 0; i < 600; i++) {
      const op = r();
      const ids = (db.prepare('SELECT id FROM proposed_changes').all() as { id: number }[]).map(
        (x) => x.id,
      );
      if (op < 0.5 || ids.length === 0) {
        ins.run(
          pick(r, [2, 4, 5]),
          pick(r, libs),
          i,
          `u${i}`,
          pick(r, fields),
          pick(r, ['auto', 'review']),
          pick(r, states),
          pick(r, analyses),
        );
      } else if (op < 0.85) {
        const id = pick(r, ids);
        const col = pick(r, ['state', 'class', 'analysis_id', 'field', 'library_id', 'updated_at']);
        const value =
          col === 'state'
            ? pick(r, states)
            : col === 'class'
              ? pick(r, ['auto', 'review'])
              : col === 'analysis_id'
                ? pick(r, analyses)
                : col === 'field'
                  ? pick(r, fields)
                  : col === 'library_id'
                    ? pick(r, libs)
                    : i;
        db.prepare(`UPDATE proposed_changes SET ${col} = ? WHERE id = ?`).run(value, id);
      } else {
        db.prepare('DELETE FROM proposed_changes WHERE id = ?').run(pick(r, ids));
      }
      if (i % 50 === 0) proposalsMatch(db);
    }
    proposalsMatch(db);
    // The readers' answers equal counting the rows.
    const count = (sql: string, ...p: unknown[]) => (db.prepare(sql).get(...p) as { n: number }).n;
    expect(
      proposalCount(db, {
        library: 'lib-a',
        stage: 4,
        analysis: 'an-1',
        fields: ['title', 'identifiers'],
        states: ['applied'],
        cls: 'auto',
      }),
    ).toBe(
      count(
        `SELECT COUNT(*) AS n FROM proposed_changes WHERE library_id = 'lib-a' AND stage = 4
         AND analysis_id = 'an-1' AND field IN ('title', 'identifiers') AND state = 'applied' AND class = 'auto'`,
      ),
    );
    const byState = proposalCountsByState(db, {
      library: 'lib-b',
      stage: 4,
      analysis: 'an-2',
      fields: ['identifiers'],
      states: ['proposed', 'applied', 'undone'],
    });
    for (const s of ['proposed', 'applied', 'undone'])
      expect(byState[s]).toBe(
        count(
          `SELECT COUNT(*) AS n FROM proposed_changes WHERE library_id = 'lib-b' AND stage = 4
           AND analysis_id = 'an-2' AND field = 'identifiers' AND state = ?`,
          s,
        ),
      );
    db.close();
  });
});

describe("new arrivals' counts kept by triggers", () => {
  it("equal counting the pair's files through every change", () => {
    const db = cleanupDb();
    const r = rand(11);
    const outcomes = ['pending', 'waiting', 'new', 'added', 'better', 'not_imported', 'unreadable'];
    const kinds = ['epub', 'archive', 'volume', 'other'];
    const facts = [
      null,
      '{}',
      '{"compared":1}',
      '{"addedAs":{"calibreId":3}}',
      '{"compared":1,"addedAs":{}}',
    ];
    const ins = db.prepare(
      `INSERT INTO calibre_arrival_files (pair_key, rel_path, size, mtime_ms, first_seen_at, seen_at,
         kind, outcome, facts_json, gone_at) VALUES (?, ?, 1, 1, 0, 0, ?, ?, ?, ?)`,
    );
    const ADDED_AS = `json_extract(facts_json, '$.addedAs') IS NOT NULL`;
    const old = (key: string) => {
      const n = (sql: string) => (db.prepare(sql).get(key) as { n: number }).n;
      return {
        wouldAdd:
          n(`SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome IN ('new', 'better')
          AND pair_key = ? AND gone_at IS NULL AND json_extract(facts_json, '$.compared') IS NOT NULL
          AND NOT (outcome = 'better' AND ${ADDED_AS})`),
        added:
          n(`SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome IN ('added', 'better')
          AND pair_key = ? AND gone_at IS NULL AND (outcome = 'added' OR ${ADDED_AS})`),
        waiting:
          n(`SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome IN ('pending', 'waiting')
          AND pair_key = ? AND gone_at IS NULL AND kind IN ('epub', 'archive', 'volume')`),
        notImported: n(`SELECT COUNT(*) AS n FROM calibre_arrival_files
          WHERE outcome IN ('not_imported', 'unreadable') AND pair_key = ? AND gone_at IS NULL`),
      };
    };
    for (let i = 0; i < 500; i++) {
      const op = r();
      const ids = (
        db.prepare('SELECT id FROM calibre_arrival_files').all() as { id: number }[]
      ).map((x) => x.id);
      if (op < 0.5 || ids.length === 0) {
        ins.run(
          pick(r, ['p1', 'p2']),
          `f${i}`,
          pick(r, kinds),
          pick(r, outcomes),
          pick(r, facts),
          r() < 0.2 ? 5 : null,
        );
      } else if (op < 0.9) {
        const col = pick(r, ['outcome', 'facts_json', 'gone_at', 'kind', 'pair_key', 'detail']);
        const value =
          col === 'outcome'
            ? pick(r, outcomes)
            : col === 'facts_json'
              ? pick(r, facts)
              : col === 'gone_at'
                ? pick(r, [null, 9])
                : col === 'kind'
                  ? pick(r, kinds)
                  : col === 'pair_key'
                    ? pick(r, ['p1', 'p2'])
                    : 'x';
        db.prepare(`UPDATE calibre_arrival_files SET ${col} = ? WHERE id = ?`).run(
          value,
          pick(r, ids),
        );
      } else {
        db.prepare('DELETE FROM calibre_arrival_files WHERE id = ?').run(pick(r, ids));
      }
      if (i % 50 === 0)
        for (const k of ['p1', 'p2']) expect(arrivalPairCounts(db, k)).toEqual(old(k));
    }
    for (const k of ['p1', 'p2']) expect(arrivalPairCounts(db, k)).toEqual(old(k));
    db.close();
  });
});

describe("the batch planner's manga books", () => {
  it('come from the index of exactly those rows', () => {
    const db = cleanupDb();
    const ins = db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, new_json,
         source, class, state, created_at, updated_at)
       VALUES (?, 'lib', ?, ?, ?, ?, 'test', 'auto', ?, 0, 0)`,
    );
    ins.run(4, 1, 'a', 'format', '"manga"', 'proposed');
    ins.run(4, 2, 'b', 'format', '"image-only"', 'proposed');
    ins.run(4, 3, 'c', 'format', '"novel"', 'proposed');
    ins.run(4, 4, 'd', 'format', '"manga"', 'applied');
    ins.run(4, 5, 'e', 'title', '"manga"', 'proposed');
    ins.run(5, 6, 'f', 'format', '"manga"', 'proposed');
    const books = mangaBooks(db, 'lib');
    expect(books === 'all' ? books : [...books].sort()).toEqual(['a', 'b']);
    db.prepare("UPDATE proposed_changes SET new_json = '\"manga\"' WHERE calibre_uuid = 'c'").run();
    db.prepare("UPDATE proposed_changes SET state = 'applied' WHERE calibre_uuid = 'a'").run();
    const after = mangaBooks(db, 'lib');
    expect(after === 'all' ? after : [...after].sort()).toEqual(['b', 'c']);
    db.close();
  });
});

describe('the labeled books', () => {
  it('are read again only when their file changes', () => {
    measureInThisTest();
    const dir = makeTempDir('poll-stalls3-gold');
    const file = path.join(dir, 'labels.json');
    fs.writeFileSync(file, JSON.stringify({ a: { title: 'A' } }));
    const first = loadGold(file);
    expect(first.gold).toEqual({ a: { title: 'A' } });
    expect(loadGold(file).gold).toBe(first.gold);
    fs.writeFileSync(file, JSON.stringify({ a: { title: 'A' }, b: { title: 'Bee' } }));
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(file, t, t);
    expect(loadGold(file).gold).toEqual({ a: { title: 'A' }, b: { title: 'Bee' } });
    expect(loadGold(path.join(dir, 'missing.json')).gold).toBeNull();
  });
});
