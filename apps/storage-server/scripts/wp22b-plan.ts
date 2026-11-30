/**
 * WP22b stop 1: the English library's stage 6 plan on a working copy of the live cleanup.db
 * (the one scripts/wp22b-redecide.ts wrote: English stage 5 decided again with the corrections
 * and rules 4, from the stored answers). Nothing is written anywhere but --out and that working
 * copy's build tables. Runs the stage's own plan phase, then reports the counts, the labeled
 * books' check, 20 books drawn at random (fixed seed), the move list, the other files of the
 * live library (twins, Audiobookshelf's own, those that go to _from-library) and EXPLAIN.
 *
 *   npx vite-node scripts/wp22b-plan.ts -- --db <work-cleanup.db> --labels <labels-en.json>
 *     --out <dir>
 */
import fs from 'fs';
import path from 'path';
import { AudioStage5 } from '../src/cleanup/audio/stage5-meta';
import { AudioStage6 } from '../src/cleanup/audio/stage6-build';
import { DiskLock } from '../src/cleanup/disk-lock';
import { stageIds, gatesPassed } from '../src/cleanup/audio/build-inputs';
import { ENGLISH_AUDIO, stageRow } from '../src/cleanup/audio/library';
import { cleanupAi } from './lib/cleanup-ai';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  throw new Error(`--${name} is required`);
}

const out = arg('out');
fs.mkdirSync(out, { recursive: true });
// Opened through the server's own migrations (the working copy may predate cleanup.db 54).
const db = openCleanupDatabase(arg('db'));
const log = (m: string) => console.log(m);
const { runner } = cleanupAi(db, { log: () => undefined });
const labelsText = fs.readFileSync(arg('labels'), 'utf8');
const stage5 = new AudioStage5({
  db,
  runner,
  library: ENGLISH_AUDIO,
  readLabels: () => ({ text: labelsText, error: null }),
  log,
});
const stage6 = new AudioStage6({
  db,
  library: ENGLISH_AUDIO,
  // The NAS's mount of the live English library is /cleanup-audio/en-library: its last part
  // names the move list's old paths, read as `english/` by the switch.
  roots: { torrents: '/nonexistent/en-torrents', library: '/nonexistent/english', media: null },
  lock: new DiskLock(),
  stage5,
  readerWritten: () => [],
  log,
});

async function main() {
  // The working copy was filled from the live v48 file: its English stage rows are 1-5 (the
  // copy replaced the table); cleanup.db 54's rows 6 and 7 are added again.
  db.prepare(
    `INSERT OR IGNORE INTO audio_library_stages (library, stage, updated_at) VALUES ('english', 6, 0), ('english', 7, 0)`,
  ).run();
  db.prepare(
    `INSERT OR IGNORE INTO audio_switch (id, state, progress_json, updated_at) VALUES (2, 'none', '{}', 0)`,
  ).run();
  db.prepare(
    `UPDATE audio_library_stages SET mode = 'analyse' WHERE library = 'english' AND stage = 6`,
  ).run();
  const { ids, problem } = stageIds(db, ENGLISH_AUDIO);
  if (!ids) throw new Error(`English stages 1-5 not usable: ${problem}`);
  let longestLag = 0;
  let last = performance.now();
  const lagTimer = setInterval(() => {
    const now = performance.now();
    longestLag = Math.max(longestLag, now - last - 10);
    last = now;
  }, 10);
  const t1 = Date.now();
  let p = stage6.restart();
  await stage6.plan(p, ids);
  const planMs = Date.now() - t1;
  clearInterval(lagTimer);
  p = stage6.progress()!;
  const labels = stage6.labelCheck();
  const sample = stage6.list('sample', { limit: 30 }).items.slice(0, 20);
  const collisions = stage6.list('collisions', { limit: 500 });
  const pending = stage6.list('pending', { limit: 50 });
  const unplaced = stage6.list('unplaced_pdfs', { limit: 1000 });
  const moveCounts = db
    .prepare(
      `SELECT outcome, COUNT(*) AS n FROM audio_build_moves WHERE analysis_id = ? GROUP BY outcome`,
    )
    .all(p.analysisId);
  const unaccounted = stage6.list('moves:unaccounted', { limit: 100 });
  fs.writeFileSync(path.join(out, 'moves.csv'), stage6.movesCsv());
  fs.writeFileSync(path.join(out, 'plan.csv'), stage6.planCsv());
  const folders = (
    db
      .prepare(
        `SELECT folder, files, pdfs, state FROM audio_build_books WHERE analysis_id = ? ORDER BY folder`,
      )
      .all(p.analysisId) as { folder: string; files: number; pdfs: number; state: string }[]
  ).map(
    (b) =>
      `${b.folder}  (${b.files} files${b.pdfs ? `, ${b.pdfs} PDF` : ''}${b.state === 'pending' ? ', library-only: linked at the switch' : ''})`,
  );
  fs.writeFileSync(path.join(out, 'folders.txt'), folders.join('\n') + '\n');

  // The live library's other files: Audiobookshelf's own, a torrent twin (name and size), or none
  // (those go to _from-library at the switch).
  const ABS_OWN = /(^|\/)(metadata\.json|cover\.(jpe?g|png|webp))$/i;
  const twin = db.prepare(
    `SELECT rel_path FROM audio_files WHERE library = 'english' AND root = 'torrents' AND gone_at IS NULL AND size = ?
       AND (rel_path = ? OR rel_path LIKE ? ESCAPE '\\') LIMIT 1`,
  );
  const others = { absOwn: 0, twin: 0, noTwin: [] as string[] };
  const byExt: Record<string, number> = {};
  for (const f of db
    .prepare(
      `SELECT rel_path, size, ext FROM audio_files WHERE library = 'english' AND root = 'library' AND kind <> 'audio' AND gone_at IS NULL`,
    )
    .all() as { rel_path: string; size: number; ext: string }[]) {
    byExt[f.ext] = (byExt[f.ext] ?? 0) + 1;
    if (ABS_OWN.test(f.rel_path)) others.absOwn++;
    else {
      const name = f.rel_path.split('/').pop()!;
      if (twin.get(f.size, name, `%/${name.replace(/[%_\\]/g, (c) => `\\${c}`)}`)) others.twin++;
      else others.noTwin.push(f.rel_path);
    }
  }
  const notLinked = db
    .prepare(
      `SELECT ext, COUNT(*) AS n, SUM(size) AS bytes FROM audio_files WHERE library = 'english' AND root = 'torrents'
       AND gone_at IS NULL AND kind <> 'audio' AND ext <> '.pdf' GROUP BY ext ORDER BY n DESC`,
    )
    .all();

  const a = p.analysisId;
  const explain: string[] = [];
  for (const [name, sql, args] of [
    [
      'stage row',
      `SELECT * FROM audio_library_stages WHERE library = 'english' AND stage = ?`,
      [6],
    ],
    [
      'claim preflight',
      `SELECT * FROM audio_build_ops INDEXED BY audio_build_ops_preflight WHERE analysis_id = ? AND preflight IS NULL AND kind IN ('link', 'pdf') ORDER BY id LIMIT 500`,
      [a],
    ],
    [
      'claim build',
      `SELECT * FROM audio_build_ops WHERE analysis_id = ? AND state = 'planned' ORDER BY id LIMIT 50`,
      [a],
    ],
    [
      'build counts',
      `SELECT state, COUNT(*) AS n FROM audio_build_ops WHERE analysis_id = ? GROUP BY state`,
      [a],
    ],
    [
      'moves counts',
      `SELECT outcome, COUNT(*) AS n FROM audio_build_moves WHERE analysis_id = ? GROUP BY outcome`,
      [a],
    ],
    ['the switch row', `SELECT * FROM audio_switch WHERE id = 2`, []],
    ['english runs', `SELECT COUNT(*) AS n FROM audio_arrival_runs WHERE library = 'english'`, []],
    [
      'english reviews',
      `SELECT kind, COUNT(*) AS n FROM audio_arrival_reviews WHERE library = 'english' AND resolved_at IS NULL GROUP BY kind`,
      [],
    ],
    [
      'english archives',
      `SELECT id FROM audio_archives WHERE library = 'english' AND state = 'new' AND mtime_ms <= ? ORDER BY id`,
      [0],
    ],
    [
      'english ledger',
      `SELECT id FROM audio_library_books WHERE library = 'english' ORDER BY id`,
      [],
    ],
  ] as [string, string, unknown[]][]) {
    const plan = (db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...args) as { detail: string }[])
      .map((r) => r.detail)
      .join(' | ');
    const st = db.prepare(sql);
    const t = process.hrtime.bigint();
    for (let i = 0; i < 20; i++) st.all(...args);
    explain.push(
      `${name}: ${(Number(process.hrtime.bigint() - t) / 20 / 1e6).toFixed(3)} ms -- ${plan}`,
    );
  }
  const report = {
    stage5: { rulesKey: stage5.progress()!.rulesKey, gate: stage5.progress()!.gate?.passed },
    stageRow6: stageRow(ENGLISH_AUDIO, 6),
    ids,
    gates: gatesPassed(db, ENGLISH_AUDIO),
    planMs,
    planLongestSyncMs: p.planLongestMs,
    longestEventLoopLagMs: Math.round(longestLag),
    counts: p.counts,
    libraryOther: p.libraryOther,
    moveCounts,
    unaccounted: unaccounted.items,
    labels,
    collisions: collisions.total,
    pending: pending.items.map((b) => ({ folder: (b as { folder: string }).folder })),
    unplacedPdfs: unplaced.items,
    otherFiles: { byExt, ...others },
    torrentFilesNotLinked: notLinked,
    explain,
  };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(out, 'sample.json'), JSON.stringify(sample, null, 2));
  fs.writeFileSync(path.join(out, 'collisions.json'), JSON.stringify(collisions.items, null, 2));
  console.log(
    JSON.stringify(
      {
        ...report,
        unplacedPdfs: report.unplacedPdfs.length,
        labels: { ...labels, valuesWrong: labels.valuesWrong.length },
      },
      null,
      2,
    ),
  );
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
