/**
 * The manga move's held books of every run (2026-12-23), rehearsed on copies: the real counter
 * pass (count-service, the reader's own counter bundle) over a copy of ttsu.db with the Calibre
 * library read from `--calibre-dir` (read only), then the real move pass's next round on a copy
 * of cleanup.db with the reader's Calibre snapshot. Nothing is written but the working copies:
 * the write step's wait is a stand-in ("Rehearsal"), so no batch is made.
 *
 *   npx ts-node --transpile-only scripts/manga-move-held-rehearse.ts count --ttsu <copy> --calibre-dir Z:/media/books --out <json>
 *   npx ts-node --transpile-only scripts/manga-move-held-rehearse.ts move --db <copy> --ttsu <counted copy> --metadata <jl snapshot copy> --work <dir> --out <json>
 *
 * Run once with main's code and once with the branch's on fresh copies; compare the two outputs.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { SNAPSHOT_DIRNAME } from '../src/calibre/indexer';
import { listLibraries } from '../src/calibre/libraries';
import { DEFAULT_COUNTS_CONFIG } from '../src/config';
import { CharCountService } from '../src/counts/count-service';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { MOVE_STAGE } from '../src/cleanup/field-stages';
import { booksWithReaderData } from '../src/cleanup/handoff';
import { MovePass } from '../src/cleanup/move/pass';
import { getMoveState } from '../src/cleanup/move/state';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

async function count() {
  const db = new Database(arg('ttsu')!);
  const before = new Map(
    (
      db.prepare('SELECT book_id, status, characters, error FROM char_counts').all() as {
        book_id: string;
        status: string;
        characters: number | null;
        error: string | null;
      }[]
    ).map((r) => [r.book_id, r]),
  );
  const svc = new CharCountService({
    db,
    calibreDir: arg('calibre-dir')!,
    config: { ...DEFAULT_COUNTS_CONFIG, concurrency: Number(arg('concurrency') ?? 2) },
    log,
  });
  // The copy must hold this spec, else every book would be counted again.
  const specs = db
    .prepare('SELECT spec, COUNT(*) AS n FROM char_counts GROUP BY spec ORDER BY n DESC LIMIT 3')
    .all() as { spec: string; n: number }[];
  log(`spec ${svc.spec}; in the copy ${JSON.stringify(specs)}; counter build ${svc.counter.build}`);
  if (specs[0]?.spec !== svc.spec) throw new Error('The copy was counted with another spec');
  const t = Date.now();
  svc.wake();
  await svc.idle();
  await svc.stop();
  const after = db
    .prepare(
      `SELECT c.book_id, c.status, c.characters, c.error, b.library_id, b.title
       FROM char_counts c JOIN books b ON b.id = c.book_id`,
    )
    .all() as {
    book_id: string;
    status: string;
    characters: number | null;
    error: string | null;
    library_id: string;
    title: string;
  }[];
  const changed = after.filter((r) => {
    const b = before.get(r.book_id);
    return !b || b.status !== r.status || b.characters !== r.characters || b.error !== r.error;
  });
  log(
    `counted ${svc.processed} in ${Math.round((Date.now() - t) / 1000)} s; ${changed.length} changed`,
  );
  fs.writeFileSync(
    arg('out')!,
    JSON.stringify(
      changed.map((r) => ({ ...r, before: before.get(r.book_id) ?? null })),
      null,
      1,
    ),
  );
  db.close();
}

async function move() {
  const work = arg('work')!;
  fs.mkdirSync(work, { recursive: true });
  const db = openCleanupDatabase(arg('db')!);
  const main = new Database(arg('ttsu')!);
  const libs = listLibraries(main);
  const lib = libs.find((l) => l.folder === 'japanese-library')!.id;
  const cacheDir = path.join(work, 'cache');
  const snap = path.join(cacheDir, SNAPSHOT_DIRNAME, `${lib}.db`);
  fs.mkdirSync(path.dirname(snap), { recursive: true });
  fs.copyFileSync(arg('metadata')!, snap);
  const rows = () =>
    db
      .prepare(
        `SELECT id, calibre_id, calibre_uuid, analysis_id, class, state, review_reason,
           json_extract(evidence_json, '$.hold') AS hold, json_extract(evidence_json, '$.holdDetail') AS detail,
           json_extract(evidence_json, '$.chars') AS chars, json_extract(evidence_json, '$.title') AS title
         FROM proposed_changes WHERE stage = ${MOVE_STAGE} AND library_id = ? AND source = 'move'`,
      )
      .all(lib) as Record<string, unknown>[];
  const before = rows();
  const pass = new MovePass({
    db,
    main,
    cacheDir,
    batches: null as never,
    sourceLibrary: () => lib,
    writeWait: () => 'Rehearsal: nothing is written',
    withData: (ids) => booksWithReaderData(main, ids),
    log,
  });
  log(`mode ${getMoveState(db).mode}, ${JSON.stringify(getMoveState(db).progress.counts)}`);
  const steps: { phase: string; ms: number; r: string }[] = [];
  for (let i = 0; i < 200; i++) {
    const phase = getMoveState(db).progress.phase;
    const t = performance.now();
    const r = await pass.step();
    steps.push({ phase, ms: Math.round(performance.now() - t), r });
    if (r !== 'more') break;
  }
  const st = getMoveState(db);
  log(`phase ${st.progress.phase}: ${JSON.stringify(st.progress.counts)}`);
  const held = pass.heldList(lib, st.progress.run, 0, 2000);
  fs.writeFileSync(
    arg('out')!,
    JSON.stringify(
      {
        steps,
        progress: st.progress,
        before,
        after: rows(),
        heldTotal: held.total,
        held: held.books.map((b) => ({ uuid: b.uuid, hold: b.hold, detail: b.holdDetail })),
      },
      null,
      1,
    ),
  );
  db.close();
  main.close();
}

(process.argv[2] === 'count' ? count() : move()).catch((err) => {
  console.error(err);
  process.exit(1);
});
