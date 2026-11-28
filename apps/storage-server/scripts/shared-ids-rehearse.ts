/**
 * Store ids on several books: the pass run on working copies of the live databases, every phase
 * the deploy runs, inside one transaction that is rolled back (the copies are left as they were).
 * The lookups are answered from records fetched once into a folder (`<key>-<value>.txt`, status
 * on the first line); a lookup with no saved record is counted and set aside so the run can go on
 * to its proposals. Prints the counts, the proposals' shapes, the slowest step and the query
 * plans of the polled queries at the run's end size.
 *
 *   npx ts-node --transpile-only scripts/shared-ids-rehearse.ts --db <copy/cleanup.db>
 *     --main <copy/ttsu.db> --cache <folder holding calibre/<library>.db> --rec <folder>
 *     --out <report.json>
 */
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { SharedIdsPass } from '../src/cleanup/shared-ids/pass';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
const db = new Database(arg('db')!, { fileMustExist: true });
db.pragma('busy_timeout = 5000');
migrateCleanup(db);
const main = new Database(arg('main')!, { readonly: true, fileMustExist: true });
const tmp = mkdtempSync(path.join(os.tmpdir(), 'sid-rehearse-'));
const queue = new FetchQueue(db, tmp, () => getSettings(db).fetch);
const a = new Stage4Analysis({
  libraryId: LIB,
  cleanup: db,
  main,
  calibreDir: '',
  cacheDir: path.resolve(arg('cache')!),
  dbDir: null,
  queue,
});
const rec = arg('rec')!;
const pass = new SharedIdsPass({
  db,
  main,
  analysis: a,
  queue,
  batches: { plan: async () => ({ batch: null, reason: 'Nothing left to write' }) } as never,
  libraryId: LIB,
  stage4Done: () => true,
  writeWait: () => null,
  log: (m) => console.log(m),
});

const answered = { saved: 0, missing: 0 };
/** The stand-in fetcher's clock: always forward, so each site's pace lets it claim again. */
let clock = Date.now();
/** The fetcher: each claimed lookup answered from the saved records; the rest left queued. */
function fetchSaved(): number {
  let n = 0;
  for (let i = 0; i < 200; i++) {
    const got = queue.claim((clock += 10_000), 0, '1.5.0').requests;
    if (!got.length) break;
    for (const c of got) {
      // Every lookup handled counts (saved or parked): the loop goes on while there are any.
      if (c.site === 'ndlsearch' || c.site === 'googlebooks') n++;
      const u = new URL(c.url);
      const [key, value] =
        c.site === 'ndlsearch'
          ? ['isbn', u.searchParams.get('isbn')!]
          : c.site === 'googlebooks'
            ? ['google', u.searchParams.get('id')!]
            : ['amazon', u.pathname.split('/').pop()!];
      const f = path.join(rec, `${key}-${value.replace(/[^\w-]/g, '_')}.txt`);
      if (!existsSync(f)) {
        // Not saved: left unanswered (counted below).
        db.prepare(
          `UPDATE fetch_requests SET state = 'queued', lease_token = NULL, next_at = 9e15 WHERE id = ?`,
        ).run(c.id);
        continue;
      }
      const raw = readFileSync(f, 'utf8');
      const nl = raw.indexOf('\n');
      queue.report(c.id, c.leaseToken, {
        status: Number(raw.slice(0, nl)) || 200,
        ms: 1,
        error: null,
        body: brotliCompressSync(Buffer.from(raw.slice(nl + 1))),
        encoding: 'br',
      });
      answered.saved++;
    }
  }
  return n;
}

async function main_(): Promise<void> {
  db.exec('BEGIN');
  const t0 = Date.now();
  try {
    pass.setMode('analyse');
    let parked = false;
    for (let i = 0; i < 2_000_000; i++) {
      const st = pass.state();
      if (st.progress.phase === 'spot' && st.progress.spot.drawnAt !== null) break;
      if (st.progress.phase === 'done') break;
      const r = await pass.step();
      if (r === 'idle') break;
      if (r === 'wait') {
        if (fetchSaved() > 0) continue;
        if (parked) break;
        // Lookups with no saved record: set aside so the run goes on to its proposals.
        const left = db
          .prepare(
            `UPDATE shared_ids_groups SET outcome = 'review', why = 'rehearsal: no saved record' WHERE library_id = ? AND outcome = 'lookup'`,
          )
          .run(LIB).changes;
        answered.missing = left;
        parked = true;
      }
    }
    const p = pass.state().progress;
    const removals = db
      .prepare(
        `SELECT key, how, outcome, COUNT(*) AS n FROM shared_ids_removals WHERE library_id = ? GROUP BY key, how, outcome ORDER BY n DESC`,
      )
      .all(LIB);
    const groups = db
      .prepare(
        `SELECT key, outcome, how, why, COUNT(*) AS n FROM shared_ids_groups WHERE library_id = ? GROUP BY key, outcome, how, why ORDER BY key, n DESC`,
      )
      .all(LIB);
    const props = db
      .prepare(
        `SELECT calibre_id, old_json, new_json, evidence_json FROM proposed_changes WHERE analysis_id = ? AND state = 'proposed'`,
      )
      .all(`shared-ids:${p.run}`) as {
      calibre_id: number;
      old_json: string;
      new_json: string;
      evidence_json: string;
    }[];
    const emptied = props.filter((r) => Object.keys(JSON.parse(r.new_json)).length === 0).length;
    // Every proposal changes exactly the keys it names, nothing else.
    const bad = props.filter((r) => {
      const o = JSON.parse(r.old_json) as Record<string, string>;
      const n = JSON.parse(r.new_json) as Record<string, string>;
      const rm = (JSON.parse(r.evidence_json) as { removed: Record<string, string> }).removed;
      for (const k of Object.keys(o))
        if (k in rm ? k in n || o[k] !== rm[k] : n[k] !== o[k]) return true;
      return Object.keys(n).some((k) => !(k in o));
    }).length;
    const plans = [
      `SELECT g.key, g.value FROM shared_ids_groups g INDEXED BY shared_ids_groups_outcome JOIN fetch_requests r ON r.id = g.request_id WHERE g.library_id = '${LIB}' AND g.outcome = 'lookup' AND r.state IN ('done', 'gone', 'failed') LIMIT 50`,
      `SELECT outcome, how, COUNT(*) FROM shared_ids_groups INDEXED BY shared_ids_groups_outcome WHERE library_id = '${LIB}' GROUP BY outcome, how`,
      `SELECT key, how, outcome, COUNT(*) FROM shared_ids_removals INDEXED BY shared_ids_removals_counts WHERE library_id = '${LIB}' GROUP BY key, how, outcome`,
      `SELECT COUNT(*) FROM proposed_changes INDEXED BY proposed_changes_counts WHERE stage = 4 AND library_id = '${LIB}' AND state = 'proposed' AND field = 'identifiers' AND analysis_id = 'shared-ids:1'`,
      `SELECT COUNT(*) FROM shared_ids_groups INDEXED BY shared_ids_groups_outcome WHERE library_id = '${LIB}' AND outcome = 'lookup'`,
    ].map((q) => ({
      q: q.slice(0, 90),
      plan: (db.prepare(`EXPLAIN QUERY PLAN ${q}`).all() as { detail: string }[]).map(
        (x) => x.detail,
      ),
    }));
    const report = {
      ms: Date.now() - t0,
      phase: p.phase,
      times: p.times,
      longestStepMs: p.longestStepMs,
      groups: p.groups,
      lookup: { ...p.lookup, ...answered },
      outcomes: groups,
      removals,
      propose: p.propose,
      proposals: props.length,
      emptied,
      bad,
      spot: pass.spotCounts(),
      plans,
    };
    console.log(JSON.stringify({ ...report, outcomes: undefined, plans: undefined }, null, 1));
    writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
  } finally {
    db.exec('ROLLBACK');
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}
void main_();
