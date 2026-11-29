/**
 * Manga part D1, stop 1: the deploy's picture step rehearsed on WORKING COPIES of the live
 * cleanup.db and ttsu.db (one-step copies) and the reader's snapshot of manga-library's
 * metadata.db. It migrates the copy (timed), restarts stage 3's finished analysis of
 * manga-library at its pictures phase as the deployed server does (needsPictures), and runs the
 * real phases: pictures (the cache rows copied from the stored facts; the books without facts are
 * NOT read: a stand-in reader leaves them out, the live Preview reads them), candidates (the real
 * page index and rules), the quality step and the copy choice. Files are never read: with
 * `--assume-black-and-white` every stored page's colour is set to 0 first (the colour sampling is
 * covered by the tests; the live Preview reads it). Reports the counts by class and rule, the
 * proposals, the gate, each phase's time and the slowest main-thread step, and EXPLAINs the new
 * queries. Never point it at a live database: it migrates and writes the copy it is given.
 *
 *   npx ts-node --transpile-only scripts/d1-pictures-rehearse.ts --db <cleanup.db copy>
 *     --main <ttsu.db copy> --snapshot <manga-library metadata snapshot> --work <empty dir>
 *     [--labels <manga-picture-pairs.json>] [--assume-black-and-white] [--out <report.json>]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { updateSettings, getSettings } from '../src/cleanup/settings';
import { Stage3Analysis } from '../src/cleanup/stage3';
import type { Stage3Reader } from '../src/counts/book-text-worker';

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const dbFile = arg('--db')!;
const mainFile = arg('--main')!;
const snapshot = arg('--snapshot')!;
const work = arg('--work')!;
const labels = arg('--labels');
const out = arg('--out');
if (!dbFile || !mainFile || !snapshot || !work) throw new Error('--db, --main, --snapshot, --work');

(async () => {
  const report: Record<string, unknown> = {};
  const cleanup = new Database(dbFile);
  const before = cleanup.pragma('user_version', { simple: true });
  let t = performance.now();
  migrateCleanup(cleanup);
  report.migration = {
    from: before,
    to: cleanup.pragma('user_version', { simple: true }),
    ms: Math.round(performance.now() - t),
  };
  report.reopenedArrivals = (
    cleanup
      .prepare(
        `SELECT COUNT(*) AS n FROM calibre_arrival_files WHERE outcome = 'new' AND gone_at IS NULL
           AND json_extract(facts_json, '$.text.imageOnly') = 1 AND json_extract(facts_json, '$.compared') IS NULL`,
      )
      .get() as { n: number }
  ).n;
  const main = new Database(mainFile, { readonly: true });
  const lib = (
    main.prepare(`SELECT id FROM libraries WHERE name = 'manga-library'`).get() as { id: string }
  ).id;
  // The reader's snapshot where the analysis reads it (cacheDir/calibre/<library>.db).
  const cacheDir = path.join(work, 'cache');
  fs.mkdirSync(path.join(cacheDir, 'calibre'), { recursive: true });
  fs.copyFileSync(snapshot, path.join(cacheDir, 'calibre', `${lib}.db`));
  if (process.argv.includes('--assume-black-and-white')) {
    t = performance.now();
    const rows = cleanup
      .prepare(
        `SELECT calibre_id, images_json FROM text_facts WHERE library_id = ? AND image_only = 1 AND images_json IS NOT NULL`,
      )
      .all(lib) as { calibre_id: number; images_json: string }[];
    const put = cleanup.prepare(
      'UPDATE text_facts SET images_json = ? WHERE library_id = ? AND calibre_id = ?',
    );
    cleanup.transaction(() => {
      for (const r of rows) {
        const xs = JSON.parse(r.images_json) as { chroma?: number }[];
        put.run(
          JSON.stringify(xs.map((x) => ({ ...x, chroma: x.chroma ?? 0 }))),
          lib,
          r.calibre_id,
        );
      }
    })();
    report.assumedBlackAndWhite = { books: rows.length, ms: Math.round(performance.now() - t) };
  }
  if (labels) {
    updateSettings(cleanup, { gate: { ...getSettings(cleanup).gate, picturePairsFile: labels } });
  }
  // The books without stored page facts are left out (the live Preview reads them).
  const reader: Stage3Reader = {
    text: async () => ({ ok: false, code: 'skipped', message: 'not read in the rehearsal' }),
    compare: async () => ({ ok: false, code: 'skipped', message: 'not read in the rehearsal' }),
    index: async () => ({
      ok: true,
      data: { pairs: [], stats: { books: 0, postings: 0, ms: 0 } } as never,
    }),
    pictures: async () => ({ ok: false, code: 'skipped', message: 'not read in the rehearsal' }),
    close: () => {},
  };
  // Slowest synchronous stretch: a timer that should fire every 50 ms.
  let worst = 0;
  const worstBy: Record<string, number> = {};
  let phaseNow = '';
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - 50);
    worstBy[phaseNow] = Math.max(worstBy[phaseNow] ?? 0, Math.round(now - last - 50));
    last = now;
  }, 50);
  const analysis = new Stage3Analysis({
    cleanup,
    libraryId: lib,
    main,
    calibreDir: work,
    cacheDir,
    dbDir: work,
    reader: () => reader,
    counterBuild: 'rehearsal',
    log: (m) => console.log(m),
  });
  const p0 = analysis.progress();
  report.before = {
    phase: p0?.phase,
    picturesVersion: p0?.picturesVersion ?? null,
    classes: p0?.classes,
    toRemove: p0?.toRemove,
  };
  if (!p0 || !analysis.needsPictures(p0))
    throw new Error('The copy has no finished analysis to restart');
  analysis.startPictures();
  const times: Record<string, number> = {};
  for (let i = 0; i < 100_000; i++) {
    const phase = analysis.progress()!.phase;
    phaseNow = phase;
    const s = performance.now();
    const done = await analysis.step(() => false);
    times[phase] = (times[phase] ?? 0) + (performance.now() - s);
    if (done) break;
  }
  clearInterval(timer);
  const p = analysis.progress()!;
  report.after = {
    phase: p.phase,
    error: p.error,
    picturesTotal: p.picturesTotal,
    picturesDone: p.picturesDone,
    picturesErrors: p.picturesErrors,
    pictureStats: p.pictureStats,
    qualityTotal: p.qualityTotal,
    qualityErrors: p.qualityErrors,
    classes: p.classes,
    toRemove: p.toRemove,
    review: p.review,
    sets: p.sets,
    setsWithoutKeeper: p.setsWithoutKeeper,
    removedWithData: p.removedWithData,
    bothWithData: p.bothWithData,
    tagsCopied: p.tagsCopied,
    gate: p.gate,
  };
  report.phaseMs = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(v)]));
  report.worstStallMs = Math.round(worst);
  report.worstStallByPhase = worstBy;
  report.pictureRules = cleanup
    .prepare(
      `SELECT class, rule, COUNT(*) AS n FROM content_pairs WHERE analysis_id = ? AND source = 'pictures'
       GROUP BY class, rule ORDER BY n DESC`,
    )
    .all(p.analysisId);
  report.proposals = cleanup
    .prepare(
      `SELECT source, state, COUNT(*) AS n FROM proposed_changes WHERE stage = 3 AND library_id = ?
       GROUP BY source, state`,
    )
    .all(lib);
  const explain = (sql: string, ...a: unknown[]) =>
    (cleanup.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...a) as { detail: string }[]).map(
      (r) => r.detail,
    );
  report.explain = {
    pairsView: explain(
      `SELECT p.* FROM content_pairs p WHERE p.analysis_id = ? AND p.source = 'pictures' ORDER BY p.a_id, p.b_id LIMIT 50`,
      p.analysisId,
    ),
    pairsCount: explain(
      `SELECT COUNT(*) FROM content_pairs p WHERE p.analysis_id = ? AND p.source = 'pictures'`,
      p.analysisId,
    ),
    gateAuto: explain(
      `SELECT COUNT(*) FROM content_pairs INDEXED BY content_pairs_source WHERE analysis_id = ? AND source = 'pictures' AND class = 'duplicate'`,
      p.analysisId,
    ),
    notImported: explain(
      `SELECT COUNT(*) FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
       WHERE outcome IN ('not_imported', 'unreadable') AND pair_key = ? AND gone_at IS NULL`,
      'x',
    ),
  };
  t = performance.now();
  cleanup
    .prepare(
      `SELECT COUNT(*) FROM calibre_arrival_files INDEXED BY calibre_arrival_files_outcome
       WHERE outcome IN ('not_imported', 'unreadable') AND pair_key = ? AND gone_at IS NULL`,
    )
    .get('pmx0rvsun|manga');
  report.notImportedMs = Math.round((performance.now() - t) * 10) / 10;
  const json = JSON.stringify(report, null, 1);
  if (out) fs.writeFileSync(out, json);
  console.log(json);
})();
