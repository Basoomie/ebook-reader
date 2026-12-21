/**
 * The one pipeline's gap:stage3-rules, rehearsed: stage 3's finished analysis of a library takes in
 * the books that came after it (a daily run's, a move's) with its own steps, as the deployed
 * server's round does (needsNewBooks, takeInNewBooks, then the analysis's steps to the end), on
 * WORKING COPIES of the live cleanup.db and ttsu.db, the reader's snapshot and stage 3's sketch
 * cache. Book files are read (only those whose stored facts don't match the file) from the
 * Calibre folder given, read only, by the real reader processes. Never point it at a live
 * database: it writes the copy it is given. Reports each phase's time, the longest main-thread
 * stretch and the progress at the end; the pairs and proposals are compared afterwards.
 *
 *   npx ts-node --transpile-only scripts/stage3-take-in-rehearse.ts --db <cleanup.db copy>
 *     --main <ttsu.db copy> --cache <dir: calibre/<lib>.db, cleanup/stage3.db>
 *     --calibre <folder holding the libraries' folders> --db-dir <dir: cleanup/reference-sample>
 *     --library <reader library name> [--out <report.json>]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import { performance } from 'perf_hooks';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { Stage3Analysis } from '../src/cleanup/stage3';
import { COUNTER_BUNDLE, readCounterInfo } from '../src/counts/counter-bundle';
import { Stage3Worker } from '../src/counts/book-text-worker';

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const dbFile = arg('--db')!;
const mainFile = arg('--main')!;
const cacheDir = arg('--cache')!;
const calibreDir = arg('--calibre')!;
const dbDir = arg('--db-dir')!;
const libName = arg('--library')!;
const out = arg('--out');
if (!dbFile || !mainFile || !cacheDir || !calibreDir || !dbDir || !libName)
  throw new Error('--db, --main, --cache, --calibre, --db-dir, --library');

(async () => {
  const report: Record<string, unknown> = {};
  const cleanup = new Database(dbFile);
  migrateCleanup(cleanup);
  const main = new Database(mainFile, { readonly: true });
  const lib = (
    main.prepare(`SELECT id FROM libraries WHERE name = ?`).get(libName) as { id: string }
  ).id;
  const dup = getSettings(cleanup).duplicates;
  const reader = new Stage3Worker(
    {
      bundle: COUNTER_BUNDLE,
      importOptions: { importHTMLFixMode: 'Off', restrictImportFixToAnchor: true },
      timeoutMs: () => dup.textTimeoutSeconds * 1000,
      log: (m) => console.log(m),
    },
    // At most 4 reader processes on the PC (never every core).
    Math.min(4, dup.textWorkers),
  );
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
    calibreDir,
    cacheDir,
    dbDir,
    reader: () => reader,
    counterBuild: readCounterInfo(COUNTER_BUNDLE).build,
    calibreWriting: () => false,
    log: (m) => console.log(m),
  });
  const p0 = analysis.progress()!;
  const found = analysis.newBooks(p0);
  report.before = {
    phase: p0.phase,
    lookedThrough: p0.lookedThrough ?? null,
    textCursor: p0.textCursor,
    newBooks: found.ids.length,
    unsettled: found.unsettled,
    needsReclassify: analysis.needsReclassify(p0),
    needsPictures: analysis.needsPictures(p0),
    classes: p0.classes,
    toRemove: p0.toRemove,
    review: p0.review,
  };
  console.log(JSON.stringify(report.before));
  const t0 = performance.now();
  // A take-in stopped part way (a restart) goes on from its saved progress, as the server's does.
  if (p0.phase !== 'done' && p0.newFrom != null) console.log('Resuming a take-in at', p0.phase);
  else if (!analysis.needsNewBooks(p0)) throw new Error('Nothing to take in on this copy');
  else analysis.takeInNewBooks();
  const times: Record<string, number> = {};
  for (let i = 0; i < 1_000_000; i++) {
    const phase = analysis.progress()!.phase;
    phaseNow = phase;
    const s = performance.now();
    const done = await analysis.step(() => false);
    times[phase] = (times[phase] ?? 0) + (performance.now() - s);
    if (i % 20 === 0) {
      const q = analysis.progress()!;
      console.log(
        `${phase} text ${q.textDone}/${q.textTotal} read ${q.textRead} pictures ${q.picturesDone}/${q.picturesTotal} compare ${q.compareDone}/${q.compareTotal} quality ${q.qualityDone}/${q.qualityTotal}`,
      );
    }
    if (done) break;
  }
  clearInterval(timer);
  reader.close();
  const p = analysis.progress()!;
  report.after = {
    phase: p.phase,
    error: p.error,
    lookedThrough: p.lookedThrough,
    newBooksTaken: p.newBooksTaken,
    textDone: p.textDone,
    textRead: p.textRead,
    textErrors: p.textErrors,
    picturesTotal: p.picturesTotal,
    picturesRead: p.picturesRead,
    picturesErrors: p.picturesErrors,
    candidates: p.candidates,
    compareTotal: p.compareTotal,
    compareDone: p.compareDone,
    compareErrors: p.compareErrors,
    qualityTotal: p.qualityTotal,
    qualityErrors: p.qualityErrors,
    classes: p.classes,
    sets: p.sets,
    toRemove: p.toRemove,
    review: p.review,
    gate: p.gate,
    needsNewBooksAgain: analysis.needsNewBooks(p),
  };
  report.totalMs = Math.round(performance.now() - t0);
  report.phaseMs = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(v)]));
  report.worstStallMs = Math.round(worst);
  report.worstStallByPhase = worstBy;
  const json = JSON.stringify(report, null, 1);
  if (out) fs.writeFileSync(out, json);
  console.log(json);
  process.exit(0);
})();
