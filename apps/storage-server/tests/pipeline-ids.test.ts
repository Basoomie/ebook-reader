/**
 * One pipeline P1 (the user's plan, 2026-12-13): the id cards on the daily run.
 *  - a new book's ISBN is asked of openBD before the run's stage-4 write, and a change whose ISBN
 *    the guard refuses is made again without it (stage4/arrival-isbns.ts);
 *  - the cards' rules carry a version, and the daily run writes only under the version whose
 *    whole-library spot check the user passed: the pins below fail when a rules file changes
 *    without its version.
 * The daily passes themselves are tested beside their cards (tests/wrong-volume.test.ts,
 * tests/shared-ids.test.ts: the same decisions as the whole-library run, listed, written only
 * under approved rules).
 */
import type Database from 'better-sqlite3';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { SID_RULES_VERSION } from '../src/cleanup/shared-ids/pass';
import type { Stage4Analysis, Stage4Progress } from '../src/cleanup/stage4/analysis';
import { checkArrivalIsbns, type ArrivalIsbnState } from '../src/cleanup/stage4/arrival-isbns';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { openbdRecord } from '../src/cleanup/wrong-volume/openbd';
import { WV_RULES_VERSION } from '../src/cleanup/wrong-volume/pass';
import { makeTempDir } from './helpers/spawn-server';

const SRC = path.join(__dirname, '..', 'src', 'cleanup');
/** One hash over the files, line endings aside (the checkout is CRLF on Windows). */
const hashOf = (files: string[]): string => {
  const h = createHash('sha256');
  for (const f of files) h.update(readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n'));
  return h.digest('hex').slice(0, 16);
};

describe('one pipeline P1: the id cards’ rules carry a version', () => {
  // What each card decides with. A change to any of these files needs the card's version bumped
  // (WV_RULES_VERSION / SID_RULES_VERSION) and its new hash added here: the daily run then only
  // lists that card's removals until the user passes a whole-library spot check under the new
  // version. A change that cannot alter a decision (a comment, the card's display) keeps the
  // version: replace the hash of the current version instead, and say so in the commit.
  const WV_FILES = [
    'wrong-volume/rules.ts',
    'wrong-volume/kind.ts',
    'wrong-volume/author.ts',
    'wrong-volume/id-kind.ts',
    'wrong-volume/openbd.ts',
    'wrong-volume/pass.ts',
    'wrong-volume/listing.ts',
  ];
  const SID_FILES = ['shared-ids/rules.ts', 'shared-ids/records.ts', 'shared-ids/pass.ts'];
  const WV_PINS: Record<number, string> = {
    2: 'a3d5a57fae228d48',
    3: '1edd11c3ae0b49e4',
    // Re-pinned 2026-12-22: a look that leaves nothing to write and nothing waiting stands in
    // for the spot check (pipeline/empty-look.ts); no decision changes.
    4: '65a0e0869168d55f',
  };
  const SID_PINS: Record<number, string> = {
    2: '38915aa2087d2445',
    // Re-pinned 2026-12-22: a look that leaves nothing to write and nothing waiting stands in
    // for the spot check (pipeline/empty-look.ts); no decision changes.
    3: '058e74b554177ba5',
  };

  it('Ids of another volume: its files are those of its version', () => {
    expect(
      hashOf(WV_FILES),
      'wrong-volume/ changed: bump WV_RULES_VERSION and pin the new hash (or re-pin if no decision can change)',
    ).toBe(WV_PINS[WV_RULES_VERSION]);
  });

  it('Ids on several books: its files are those of its version', () => {
    expect(
      hashOf(SID_FILES),
      'shared-ids/ changed: bump SID_RULES_VERSION and pin the new hash (or re-pin if no decision can change)',
    ).toBe(SID_PINS[SID_RULES_VERSION]);
  });
});

describe('one pipeline P1: a new book’s ISBN is judged before the run writes it', () => {
  const LIB = 'lib';
  const AID = 'arrivals:7';
  let db: Database.Database;
  let q: FetchQueue;
  let clock = 1_000_000;
  const view = { libraryId: LIB, analysisId: AID } as unknown as Stage4Progress;
  // openBD: …031 is volume 3 (another volume of book a), …024 the book's own, …999 unknown.
  const OPENBD: Record<string, string> = { '9784000000031': 'X 3', '9784000000024': 'Y 2' };
  const OWN: Record<string, string> = { a: 'X 1', b: 'Y 2', c: 'Z', d: 'W' };
  let asked: string[][] = [];
  const analysis = {
    loadSnapshot: () => ({}),
    snapshotBook: (_l: string, u: string) => ({ uuid: u, title: OWN[u] }),
    // The guard as stage 4 has it: an ISBN never asked about is not judged; one whose record is
    // not the book is refused.
    refusesId: (_l: string, b: { uuid: string }) => (_k: string, v: string) => {
      const r = openbdRecord(db, v);
      return !!r && r.title !== OWN[b.uuid];
    },
    // Stage 4's change made again: the same ids, without what the guard refuses.
    proposalsFor: (_p: unknown, u: string) => {
      const give: Record<string, Record<string, string>> = {
        a: { isbn: '9784000000031', bookmeter: 'm1', natively: 'n3' },
        b: { isbn: '9784000000024' },
        c: { isbn: '9784000000999', amazon_jp: 'B0' },
        d: { isbn: '9784000000031' },
      };
      const ok = Object.fromEntries(
        Object.entries(give[u]).filter(
          ([k, v]) =>
            !(k === 'isbn' && analysis.refusesId(LIB, { uuid: u })('isbn', v)) &&
            // What was found by a refused ISBN goes with it.
            !(k === 'natively' && analysis.refusesId(LIB, { uuid: u })('isbn', give[u].isbn)),
        ),
      );
      return {
        proposals: Object.keys(ok).length
          ? [{ field: 'identifiers', old: {}, new: ok, class: 'auto', reason: null }]
          : [],
      };
    },
  };
  const propose = (u: string, ids: Record<string, string>, cls = 'auto') =>
    db
      .prepare(
        `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
           evidence_json, class, review_reason, state, analysis_id, created_at, updated_at)
         VALUES (4, ?, 1, ?, 'identifiers', '{}', ?, 'stage4', '{}', ?, ?, 'proposed', ?, 1, 1)`,
      )
      .run(LIB, u, JSON.stringify(ids), cls, cls === 'review' ? 'a best guess' : null, AID);
  const fetchAll = (fail = false) => {
    for (let i = 0; i < 10; i++) {
      const got = q.claim((clock += 60_000), 0, '1.8.0').requests;
      if (!got.length) return;
      for (const c of got) {
        const isbns = /isbn=([^&]*)/.exec(c.body ?? '')?.[1].split(',') ?? [];
        asked.push(isbns);
        const body = JSON.stringify(
          isbns.map((x) => (OPENBD[x] ? { summary: { isbn: x, title: OPENBD[x] } } : null)),
        );
        q.report(
          c.id,
          c.leaseToken,
          fail
            ? { status: 503, headers: {}, body: Buffer.from('') }
            : { status: 200, headers: {}, body: Buffer.from(body) },
          clock,
        );
      }
    }
  };
  const rows = () =>
    (
      db
        .prepare(
          `SELECT calibre_uuid AS u, new_json, class, review_reason FROM proposed_changes ORDER BY calibre_uuid`,
        )
        .all() as { u: string; new_json: string; class: string; review_reason: string | null }[]
    ).map((r) => [r.u, JSON.parse(r.new_json), r.class, r.review_reason]);

  beforeEach(() => {
    const dir = makeTempDir('pipeline-ids-');
    db = openCleanupDatabase(path.join(dir, 'cleanup.db'));
    q = new FetchQueue(db, path.join(dir, 'cache'), () => getSettings(db).fetch);
    asked = [];
  });
  afterEach(() => db.close());

  const deps = () => ({ db, queue: q, analysis: analysis as unknown as Stage4Analysis });

  it('asks openBD once for every ISBN the run would add, and leaves out the ones it refuses', () => {
    propose('a', { isbn: '9784000000031', bookmeter: 'm1', natively: 'n3' }, 'review');
    propose('b', { isbn: '9784000000024' });
    propose('c', { isbn: '9784000000999', amazon_jp: 'B0' });
    propose('d', { isbn: '9784000000031' });
    const before = rows();
    const st: ArrivalIsbnState = {};
    expect(checkArrivalIsbns(deps(), view, st)).toBe('wait');
    // Nothing is changed while openBD has not answered.
    expect(rows()).toEqual(before);
    expect(checkArrivalIsbns(deps(), view, st)).toBe('wait');
    fetchAll();
    expect(checkArrivalIsbns(deps(), view, st)).toBe('done');
    expect(asked).toEqual([['9784000000024', '9784000000031', '9784000000999']]);
    expect(rows()).toEqual([
      // Another volume's ISBN and the page found by it are left out; the rest of the change and
      // its class (a best guess in review) stay.
      ['a', { bookmeter: 'm1' }, 'review', 'a best guess'],
      // The book's own ISBN, and one openBD has no record of: as they were.
      ['b', { isbn: '9784000000024' }, 'auto', null],
      ['c', { isbn: '9784000000999', amazon_jp: 'B0' }, 'auto', null],
      // d's only change was that ISBN: nothing is left to write.
    ]);
    expect(st).toMatchObject({ asked: 3, refused: 2, unanswered: 0, done: true });
    // Done is done: a later call asks and changes nothing.
    expect(checkArrivalIsbns(deps(), view, st)).toBe('done');
    expect(asked.length).toBe(1);
  });

  it('never asks about an ISBN the book already holds, nor one read before', () => {
    db.prepare(
      `INSERT INTO proposed_changes (stage, library_id, calibre_id, calibre_uuid, field, old_json, new_json, source,
         evidence_json, class, state, analysis_id, created_at, updated_at)
       VALUES (4, ?, 1, 'b', 'identifiers', ?, ?, 'stage4', '{}', 'auto', 'proposed', ?, 1, 1)`,
    ).run(
      LIB,
      JSON.stringify({ isbn: '9784000000024' }),
      JSON.stringify({ isbn: '9784000000024', bookmeter: 'm2' }),
      AID,
    );
    const st: ArrivalIsbnState = {};
    expect(checkArrivalIsbns(deps(), view, st)).toBe('done');
    expect(st).toMatchObject({ asked: 0, refused: 0 });
    expect(q.claim(clock, 0, '1.8.0').requests).toEqual([]);
  });

  it('an ISBN openBD never answers does not hold the run for good: the ids step judges it', () => {
    propose('a', { isbn: '9784000000031', bookmeter: 'm1' });
    const before = rows();
    const st: ArrivalIsbnState = {};
    let r: 'done' | 'wait' = 'wait';
    for (let i = 0; i < 40 && r === 'wait'; i++) {
      r = checkArrivalIsbns(deps(), view, st, (clock += 3_600_000));
      fetchAll(true);
    }
    expect(r).toBe('done');
    expect(st).toMatchObject({ refused: 0, unanswered: 1 });
    expect(rows()).toEqual(before);
  });
});
