/**
 * Series under two names: a new run of the real pass in Preview on a working copy of cleanup.db
 * (with stage 4's real analysis and the reader's snapshot copy), inside one transaction rolled
 * back at the end, so the copy stays as it was. Reports the pairs and answers against the run
 * the copy holds: pairs added or gone, answers changed. Writes nothing but the report.
 *
 *   npx ts-node --transpile-only scripts/sdc-pairs-preview.ts --db <copy/cleanup.db>
 *     --main <ttsu.db copy> --cache <folder holding calibre/<library>.db> --out <report.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import type { FetchQueue } from '../src/cleanup/stage4/queue';
import { SeriesPairs } from '../src/cleanup/series-pairs/pass';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

type Row = {
  short_name: string;
  long_name: string;
  grp: string;
  answer: string | null;
  rule: string | null;
  held: string | null;
};

async function main() {
  const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
  const db = new Database(arg('db')!, { fileMustExist: true });
  const analysis = new Stage4Analysis({
    libraryId: LIB,
    cleanup: db,
    main: new Database(arg('main')!, { readonly: true, fileMustExist: true }),
    calibreDir: '',
    cacheDir: path.resolve(arg('cache')!),
    dbDir: null,
    queue: {} as FetchQueue,
    log,
  });
  const rows = () =>
    db
      .prepare(
        'SELECT short_name, long_name, grp, answer, rule, held FROM series_pairs WHERE library_id = ?',
      )
      .all(LIB) as Row[];
  const before = rows();
  db.exec('BEGIN');
  const pass = new SeriesPairs({
    db,
    source: {
      books: (l) => analysis.seriesPairBooks(l),
      facts: (l, uuid) => analysis.seriesPairFacts(l, uuid),
      stamp: (l) => analysis.snapshotStamp(l),
    },
    batches: { plan: async () => ({ batch: null, reason: 'Nothing left to write' }) as never },
    targetLibrary: () => LIB,
    writeWait: () => null,
    log,
  });
  pass.setMode('analyse');
  pass.again();
  for (let i = 0; i < 200_000; i++) {
    const r = await pass.step();
    if (r === 'idle' || r === 'wait') break;
  }
  const after = rows();
  const p = pass.state().progress;
  const proposals = db
    .prepare(
      `SELECT calibre_id id, class, old_json o, new_json n FROM proposed_changes WHERE source = 'series-pairs'
         AND library_id = ? AND analysis_id = ? AND state = 'proposed'`,
    )
    .all(LIB, `series-pairs:${p.run}`);
  db.exec('ROLLBACK');
  const k = (r: Row) => `${r.short_name} / ${r.long_name}`;
  const b = new Map(before.map((r) => [k(r), r]));
  const a = new Map(after.map((r) => [k(r), r]));
  const report = {
    counts: p.counts,
    before: before.length,
    after: after.length,
    added: after.filter((r) => !b.has(k(r))),
    gone: before.filter((r) => !a.has(k(r))).map(k),
    changed: after
      .filter(
        (r) => b.has(k(r)) && (b.get(k(r))!.answer !== r.answer || b.get(k(r))!.held !== r.held),
      )
      .map((r) => ({ pair: k(r), was: b.get(k(r)), now: r })),
    proposals,
  };
  writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
  log(
    `pairs ${before.length} -> ${after.length}; added ${report.added.length}, gone ${report.gone.length}, changed ${report.changed.length}; ${JSON.stringify(p.counts)}`,
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
