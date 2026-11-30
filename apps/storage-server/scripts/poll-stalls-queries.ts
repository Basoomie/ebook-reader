/**
 * The server's stalls, part 3 (2026-11-30): the queries a live profile still named after part 2,
 * on a copy of the live cleanup.db: each one's plan, the rows it reads (SQLite's own count of
 * rows stepped through), its time with a cold page cache (the cache dropped first, as the NAS
 * reads them through shfs) and warm, and its result (so two builds can be compared).
 *   npx ts-node --transpile-only scripts/poll-stalls-queries.ts <copy of cleanup.db>
 * Opens the copy read-only.
 */
import Database from 'better-sqlite3';

const db = new Database(process.argv[2], { readonly: true, fileMustExist: true });
const libs = (
  db.prepare("SELECT DISTINCT library_id AS l FROM stages WHERE library_id <> ''").all() as {
    l: string;
  }[]
).map((r) => r.l);
const lib = libs[0];
const analysis = (stage: number) =>
  (
    db
      .prepare(
        `SELECT analysis_id AS a, COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
         WHERE stage = ? AND library_id = ? GROUP BY analysis_id ORDER BY n DESC LIMIT 1`,
      )
      .get(stage, lib) as { a: string } | undefined
  )?.a ?? '';
const pairs = (
  db.prepare('SELECT DISTINCT pair_key AS k FROM calibre_arrival_files').all() as { k: string }[]
).map((r) => r.k);
const a4 = analysis(4);
const a5 = analysis(5);
const sid =
  (
    db
      .prepare(
        "SELECT analysis_id AS a FROM proposed_changes WHERE analysis_id LIKE 'shared-ids:%' LIMIT 1",
      )
      .get() as { a: string } | undefined
  )?.a ?? 'shared-ids:1';

const QUERIES: { name: string; sql: string; params: unknown[] }[] = [
  {
    name: 'mangaBooks',
    sql: `SELECT calibre_uuid FROM proposed_changes INDEXED BY proposed_changes_counts
          WHERE stage = 4 AND library_id = ? AND state = 'proposed' AND field = 'format'
            AND new_json IN ('"manga"', '"image-only"')`,
    params: [lib],
  },
  {
    name: 'write4 n(applied)',
    sql: `SELECT COUNT(*) AS n FROM proposed_changes WHERE stage = 4 AND library_id = ? AND state = ?
          AND field IN ('title','authors','author_sort','illustrator','series','description','identifiers','cover')
          AND analysis_id = ?`,
    params: [lib, 'applied', a4],
  },
  {
    name: 'write5 n(applied)',
    sql: `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
          WHERE stage = 5 AND library_id = ? AND state = ? AND field = 'tags' AND analysis_id = ?`,
    params: [lib, 'applied', a5],
  },
  {
    name: 'shared ids proposalCounts (applied)',
    sql: `SELECT COUNT(*) AS n FROM proposed_changes INDEXED BY proposed_changes_counts
          WHERE stage = 4 AND library_id = ? AND state = ? AND field = 'identifiers' AND analysis_id = ?`,
    params: [lib, 'applied', sid],
  },
  {
    name: 'movedCount',
    sql: `SELECT COUNT(*) AS n FROM calibre_moves WHERE from_library_id = ? AND state = 'moved'`,
    params: [lib],
  },
  ...pairs.flatMap((key) => [
    {
      name: `arrivals wouldAdd ${key.slice(0, 20)}`,
      sql: `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
            WHERE outcome IN ('new', 'better') AND pair_key = ? AND gone_at IS NULL
              AND json_extract(facts_json, '$.compared') IS NOT NULL
              AND NOT (outcome = 'better' AND json_extract(facts_json, '$.addedAs') IS NOT NULL)`,
      params: [key],
    },
    {
      name: `arrivals added ${key.slice(0, 20)}`,
      sql: `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
            WHERE outcome IN ('added', 'better') AND pair_key = ? AND gone_at IS NULL
              AND (outcome = 'added' OR json_extract(facts_json, '$.addedAs') IS NOT NULL)`,
      params: [key],
    },
    {
      name: `arrivals notImported ${key.slice(0, 20)}`,
      sql: `SELECT COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
            WHERE outcome IN ('not_imported', 'unreadable') AND pair_key = ? AND gone_at IS NULL`,
      params: [key],
    },
  ]),
];

console.log(`library ${lib}; stage 4 ${a4}; stage 5 ${a5}; ${sid}; pairs ${pairs.length}`);
for (const q of QUERIES) {
  let stmt;
  try {
    stmt = db.prepare(q.sql);
  } catch (e) {
    console.log(`${q.name}: ${(e as Error).message}`);
    continue;
  }
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.params) as { detail: string }[])
    .map((r) => r.detail)
    .join(' / ');
  db.pragma('cache_size = -2048');
  db.pragma('shrink_memory');
  let t = performance.now();
  const out = stmt.all(...q.params);
  const cold = performance.now() - t;
  t = performance.now();
  stmt.all(...q.params);
  const warm = performance.now() - t;
  const result = out.length === 1 ? JSON.stringify(out[0]) : `${out.length} rows`;
  console.log(
    `${q.name.padEnd(40)} cold ${cold.toFixed(0).padStart(5)} ms, warm ${warm.toFixed(0).padStart(4)} ms  ${result}\n    ${plan}`,
  );
}
db.close();
