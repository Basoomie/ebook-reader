/**
 * Series under two names (series-pairs/pass.ts): one run of the real pass (Preview: pairs, signals,
 * proposals) on a working copy of cleanup.db, with stage 4's analysis as the live server builds its
 * source. Writes every pair's answer and the run's proposals to --out, for diffing two builds.
 * Nothing is written to Calibre; --rollback leaves the copy as it was.
 *
 *   npx ts-node --transpile-only scripts/sdc-pairs-measure.ts --db <working cleanup.db>
 *     --main <ttsu.db> --cache <folder holding calibre/<library>.db> --out <report.json>
 *     [--library <id>] [--rollback]
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { getSettings } from '../src/cleanup/settings';
import { SeriesPairs, seriesPairsAnalysisId } from '../src/cleanup/series-pairs/pass';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

async function main() {
  const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
  const db = new Database(arg('db')!, { fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const a4 = new Stage4Analysis({
    libraryId: LIB,
    cleanup: db,
    main: mainDb,
    calibreDir: '',
    cacheDir: cache,
    dbDir: null,
    queue: new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch),
    log,
  });
  const rollback = process.argv.includes('--rollback');
  if (rollback) db.exec('BEGIN');
  const pass = new SeriesPairs({
    db,
    source: {
      books: (lib) => a4.seriesPairBooks(lib),
      facts: (lib, uuid) => a4.seriesPairFacts(lib, uuid),
      stamp: (lib) => a4.snapshotStampAsync(lib),
    },
    batches: { plan: async () => ({ batch: null, reason: 'Nothing left to write (measuring)' }) },
    targetLibrary: () => LIB,
    writeWait: () => null,
    log,
  });
  pass.setMode('analyse');
  pass.again();
  let steps = 0;
  for (; steps < 200000; steps++) {
    const r = await pass.step();
    const ph = pass.state().progress.phase;
    if (r === 'idle' || r === 'wait' || ph === 'write' || ph === 'done') break;
  }
  const p = pass.state().progress;
  log(`steps ${steps}, phase ${p.phase}, pairs ${p.pairs}, run ${p.run}`);
  const pairs = db
    .prepare(
      `SELECT short_name s, long_name l, answer a, held h, rule r, kept_name k FROM series_pairs WHERE library_id = ? ORDER BY short_name, long_name`,
    )
    .all(LIB);
  const proposals = db
    .prepare(
      `SELECT calibre_id id, old_json o, new_json n FROM proposed_changes WHERE source = 'series-pairs' AND library_id = ? AND analysis_id = ? AND state = 'proposed' ORDER BY calibre_id`,
    )
    .all(LIB, seriesPairsAnalysisId(p.run));
  writeFileSync(arg('out')!, JSON.stringify({ pairs, proposals }));
  log(`pairs ${pairs.length}, proposals ${proposals.length}`);
  if (rollback) db.exec('ROLLBACK');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
