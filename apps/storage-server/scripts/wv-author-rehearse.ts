/**
 * Ids of another volume, rules 3 (a BOOK☆WALKER id whose own saved page is another author's
 * book): the whole-library run ("Look again") on a working copy of cleanup.db, as the card runs
 * it in Preview, up to its spot check. Nothing is fetched: a request the run would send (an ISBN
 * openBD was never asked, an Amazon page never read) is answered "gone", so that id stays
 * unproven, and counted. Main's cleanup.db 78 reads every ISBN's openBD record again (its own
 * texts): --saved-openbd reads them first from openBD's answers already in the fetch cache, in
 * place of asking again. Writes every book the run would change, with its removals and records.
 *
 *   npx ts-node --transpile-only scripts/wv-author-rehearse.ts --db <working cleanup.db>
 *     --main <ttsu.db copy> --cache <folder holding calibre/<library>.db and cleanup/fetch>
 *     --out <result.json> [--library <id>] [--rollback] [--saved-openbd]
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { getSettings } from '../src/cleanup/settings';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { absorbOpenbd } from '../src/cleanup/wrong-volume/openbd';
import { WV_RULES_VERSION, WrongVolumePass, isbn13Of } from '../src/cleanup/wrong-volume/pass';
import { hasKindTag } from '../src/cleanup/wrong-volume/rules';
import { migrateWorkingCopy } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

async function main() {
  const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
  const db = new Database(arg('db')!, { fileMustExist: true });
  // As a deploy: the copy at the code's schema.
  migrateWorkingCopy(db);
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const queue = new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch);
  const analysis = new Stage4Analysis({
    libraryId: LIB,
    cleanup: db,
    main: mainDb,
    calibreDir: '',
    cacheDir: cache,
    dbDir: null,
    queue,
    log,
  });
  const pass = new WrongVolumePass({
    db,
    main: mainDb,
    analysis,
    queue,
    batches: null as never,
    libraryId: LIB,
    writeWait: () => 'a rehearsal never writes',
    log,
  });
  if (process.argv.includes('--saved-openbd')) {
    const ids = db
      .prepare(`SELECT id FROM fetch_requests WHERE site = 'openbd' AND state = 'done' ORDER BY id`)
      .all() as { id: number }[];
    let read = 0;
    for (const r of ids) if (absorbOpenbd(db, queue, r.id)) read++;
    log(`openBD's saved answers read again: ${read} of ${ids.length}`);
  }
  const rollback = process.argv.includes('--rollback');
  if (rollback) db.exec('BEGIN');
  db.prepare(`UPDATE wrong_volume_state SET mode = 'analyse' WHERE library_id = ?`).run(LIB);
  pass.again();
  let unanswered = 0;
  const t0 = Date.now();
  let last = '';
  for (;;) {
    const r = await pass.step();
    const p = pass.state().progress;
    if (p.phase !== last) log(`phase ${(last = p.phase)}`);
    if (r === 'idle') break;
    if (r === 'wait')
      unanswered += db
        .prepare(
          `UPDATE fetch_requests SET state = 'gone' WHERE state NOT IN ('done', 'gone', 'failed')
             AND id IN (SELECT request_id FROM wrong_volume_books WHERE library_id = ? AND state = 'asked')`,
        )
        .run(LIB).changes;
  }
  const p = pass.state().progress;
  log(
    `rules ${WV_RULES_VERSION}: ${JSON.stringify({ select: p.select, verdicts: p.verdicts, removals: p.removals, propose: p.propose, spot: p.spot })} in ${((Date.now() - t0) / 60000).toFixed(1)} min; requests answered "gone": ${unanswered}`,
  );
  const snap = analysis.loadSnapshot(LIB);
  const byUuid = new Map([...snap.books.values()].map((b) => [b.uuid, b]));
  const rows = db
    .prepare(
      `SELECT calibre_uuid u, calibre_id id, isbn, verdict, why, removals_json rj, ids_json ij, proposed, outcome
       FROM wrong_volume_books WHERE library_id = ? AND verdict = 'wrong' ORDER BY calibre_id`,
    )
    .all(LIB) as Record<string, string | number | null>[];
  const out = rows.map((r) => {
    const b = byUuid.get(r.u as string);
    const ids = b?.identifiers ?? {};
    return {
      ...r,
      title: b?.title,
      authors: b?.authors,
      // Whether rules 2 looked at this book at all (an ISBN, or a kind tag with an id to judge).
      rules2Looked:
        !!isbn13Of(ids.isbn) ||
        (hasKindTag(b?.tags ?? []) && (!!ids.isbn || !!ids.amazon_jp || !!ids.natively)),
      change: db
        .prepare(
          `SELECT old_json oj, new_json nj, class, state FROM proposed_changes
           WHERE library_id = ? AND calibre_uuid = ? AND analysis_id = ?`,
        )
        .get(LIB, r.u, pass.aid(p.run)),
    };
  });
  writeFileSync(arg('out')!, JSON.stringify({ progress: p, unanswered, books: out }, null, 1));
  if (rollback) db.exec('ROLLBACK');
  log(`books the run would change: ${out.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
