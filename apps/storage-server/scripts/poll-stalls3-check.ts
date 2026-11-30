/**
 * The server's stalls, part 3 (2026-11-30): on a copy of the live cleanup.db, migrated to 49,
 * every count the new code reads is compared with counting the rows as the old code did, for
 * every library, stage, analysis, field, class and state present and every new-arrivals pair,
 * plus the batch planner's manga books; then timings old against new.
 *   npx ts-node --transpile-only scripts/poll-stalls3-check.ts <copy of cleanup.db>
 * Never point it at the live database: it migrates the copy in place.
 */
import Database from 'better-sqlite3';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { arrivalPairCounts, proposalCount } from '../src/cleanup/proposal-counts';
import { mangaBooks } from '../src/cleanup/format-gate';

const db = new Database(process.argv[2]);
db.pragma('journal_mode = WAL');
let t = performance.now();
migrateCleanup(db);
console.log(
  `migrated to ${db.pragma('user_version', { simple: true })} in ${(performance.now() - t).toFixed(0)} ms`,
);

let bad = 0;
let checked = 0;
const groups = db
  .prepare(
    `SELECT library_id AS l, stage AS s, analysis_id AS a, field AS f, class AS c, state AS st, COUNT(*) AS n
     FROM proposed_changes WHERE analysis_id IS NOT NULL GROUP BY 1, 2, 3, 4, 5, 6`,
  )
  .all() as { l: string; s: number; a: string; f: string; c: string; st: string; n: number }[];
for (const g of groups) {
  checked++;
  const got = proposalCount(db, {
    library: g.l,
    stage: g.s,
    analysis: g.a,
    fields: [g.f],
    states: [g.st],
    cls: g.c,
  });
  if (got !== g.n) {
    bad++;
    if (bad < 10) console.log('DIFFERENT', g, got);
  }
}
// The stored rows for groups that no longer have rows are 0.
const stale = db
  .prepare(
    `SELECT COUNT(*) AS n FROM proposal_counts pc WHERE n <> (SELECT COUNT(*) FROM proposed_changes p
       WHERE p.library_id = pc.library_id AND p.stage = pc.stage AND COALESCE(p.analysis_id, '') = pc.analysis_id
         AND p.field = pc.field AND p.class = pc.class AND p.state = pc.state)`,
  )
  .get() as { n: number };
console.log(
  `proposal counts: ${checked} groups checked, ${bad} different, ${stale.n} stored rows off`,
);

const pairs = (
  db.prepare('SELECT DISTINCT pair_key AS k FROM calibre_arrival_files').all() as { k: string }[]
).map((r) => r.k);
const ADDED_AS = `json_extract(facts_json, '$.addedAs') IS NOT NULL`;
const old = (key: string) => {
  const n = (sql: string) => (db.prepare(sql).get(key) as { n: number }).n;
  return {
    wouldAdd:
      n(`SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome IN ('new', 'better') AND pair_key = ?
      AND gone_at IS NULL AND json_extract(facts_json, '$.compared') IS NOT NULL AND NOT (outcome = 'better' AND ${ADDED_AS})`),
    added:
      n(`SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome IN ('added', 'better') AND pair_key = ?
      AND gone_at IS NULL AND (outcome = 'added' OR ${ADDED_AS})`),
    waiting:
      n(`SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome IN ('pending', 'waiting') AND pair_key = ?
      AND gone_at IS NULL AND kind IN ('epub', 'archive', 'volume')`),
    notImported:
      n(`SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome IN ('not_imported', 'unreadable')
      AND pair_key = ? AND gone_at IS NULL`),
  };
};
for (const k of pairs) {
  const a = old(k);
  const b = arrivalPairCounts(db, k);
  const same = JSON.stringify(a) === JSON.stringify(b);
  if (!same) bad++;
  console.log(`pair ${k.slice(0, 30)}: ${same ? 'same' : 'DIFFERENT'} ${JSON.stringify(b)}`);
}

for (const lib of (
  db.prepare("SELECT DISTINCT library_id AS l FROM stages WHERE library_id <> ''").all() as {
    l: string;
  }[]
).map((r) => r.l)) {
  const oldSet = new Set(
    (
      db
        .prepare(
          `SELECT calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_counts
           WHERE stage = 4 AND library_id = ? AND state = 'proposed' AND field = 'format'
             AND new_json IN ('"manga"', '"image-only"')`,
        )
        .all(lib) as { calibre_uuid: string }[]
    ).map((r) => r.calibre_uuid),
  );
  t = performance.now();
  const got = mangaBooks(db, lib);
  const ms = performance.now() - t;
  const same = got === 'all' || (got.size === oldSet.size && [...oldSet].every((u) => got.has(u)));
  if (!same) bad++;
  console.log(
    `mangaBooks ${lib.slice(0, 8)}: ${got === 'all' ? 'all' : got.size} ${same ? 'same' : 'DIFFERENT'} (${ms.toFixed(1)} ms)`,
  );
}
console.log(bad ? `\n${bad} DIFFERENCES` : '\nevery count the same');
db.close();
