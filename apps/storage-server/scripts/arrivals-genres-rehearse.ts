/**
 * A daily run's own genres for its manga (arrivals/stage5-pass.ts `catalogs`), rehearsed on a
 * working copy of the live cleanup.db and rolled back: the books every past On run of a library
 * added are decided and proposed by the run's own pass, without the catalogs (as before) and with
 * them, from the stored answers and lookups. Each book is compared with the library's own stage-5
 * decision in the copy. Nothing is asked, fetched or written to Calibre.
 *
 *   ts-node -T scripts/arrivals-genres-rehearse.ts --db <copy> --main <ttsu.db copy>
 *     --cache <dir with calibre/> --library <id> --out <report.json> [--sites]
 *
 * --sites: with the user's tags of the free sites too, as far as the copy holds their lists.
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { ArrivalStage5, emptyStage5Pass } from '../src/cleanup/arrivals/stage5-pass';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { MangaCatalogs } from '../src/cleanup/stage5/catalogs/store';
import type { OwnTerms } from '../src/cleanup/stage5/decide';
import { SiteTags } from '../src/cleanup/stage5/site-tags';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => process.argv[process.argv.indexOf(`--${n}`) + 1];
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);

async function main() {
  const db = new Database(arg('db'), { fileMustExist: true });
  const mainDb = new Database(arg('main'), { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache'));
  const LIB = arg('library');
  const { runner } = cleanupAi(db, { log });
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
  const runs = (
    db
      .prepare(
        `SELECT id, progress_json FROM calibre_arrival_runs WHERE library_id = ? AND mode = 'on' AND state = 'done' ORDER BY id`,
      )
      .all(LIB) as { id: number; progress_json: string }[]
  ).map((r) => ({ id: r.id, p: JSON.parse(r.progress_json) as { stage4: Stage4Progress | null } }));
  const books = db.prepare(
    `SELECT calibre_uuid FROM stage4_books WHERE analysis_id = ? AND state = 'proposed' ORDER BY calibre_id`,
  );
  const ownOf = db.prepare(
    `SELECT value_json FROM ai_values WHERE stage = 'calibre5' AND field = 'own' AND item_key = ?`,
  );
  const termsOf = (u: string) => {
    const r = ownOf.get(`${LIB}:${u}`) as { value_json: string } | undefined;
    return r ? Object.keys((JSON.parse(r.value_json) as OwnTerms).terms).sort() : null;
  };
  const changeOf = db.prepare(
    `SELECT calibre_id, old_json, new_json, evidence_json FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND stage = 5 AND field = 'tags' AND state = 'proposed' AND analysis_id = ?`,
  );
  type Seen = { terms: string[] | null; change: Record<string, unknown> | null };
  const pass = async (view: Stage4Progress, uuids: string[], on: boolean) => {
    const s5 = new ArrivalStage5({
      db,
      runner,
      analysis,
      catalogs: on ? new MangaCatalogs(db, queue) : null,
      sites: process.argv.includes('--sites') ? new SiteTags(db, queue) : null,
    });
    const prog = {
      ...emptyStage5Pass(),
      phase: 'catalogs' as ReturnType<typeof emptyStage5Pass>['phase'],
      keys: uuids.map((u) => `${LIB}:${u}`),
    };
    while (prog.phase !== 'done') await s5.step(view, prog, uuids, () => false);
    const seen = new Map<string, Seen>();
    for (const u of uuids)
      seen.set(u, {
        terms: termsOf(u),
        change: (changeOf.get(LIB, u, view.analysisId) as Record<string, unknown>) ?? null,
      });
    return { seen, prog };
  };
  const out: unknown[] = [];
  const n = { runs: 0, books: 0, late: 0, sameAsLibrary: 0, more: 0, less: 0, lost: 0 };
  db.exec('BEGIN');
  try {
    updateSettings(db, { arrivals: { ...getSettings(db).arrivals, catalogWaitMinutes: 0 } });
    for (const r of runs) {
      if (!r.p.stage4) continue;
      const uuids = (books.all(r.p.stage4.analysisId) as { calibre_uuid: string }[]).map(
        (x) => x.calibre_uuid,
      );
      if (!uuids.length) continue;
      const library = new Map(uuids.map((u) => [u, termsOf(u)]));
      const before = await pass(r.p.stage4, uuids, false);
      const after = await pass(r.p.stage4, uuids, true);
      n.runs += 1;
      const late = new Set(after.prog.late ?? []);
      for (const u of uuids) {
        const a = before.seen.get(u)!;
        const b = after.seen.get(u)!;
        const l = library.get(u) ?? null;
        if (!b.terms) continue;
        n.books += 1;
        if (late.has(u)) n.late += 1;
        const lost = (a.terms ?? []).filter((t) => !b.terms!.includes(t));
        const gained = b.terms.filter((t) => !(a.terms ?? []).includes(t));
        const more = l ? b.terms.filter((t) => !l.includes(t)) : [];
        const less = l ? l.filter((t) => !b.terms!.includes(t)) : [];
        if (lost.length) n.lost += 1;
        if (l && !more.length && !less.length) n.sameAsLibrary += 1;
        if (more.length) n.more += 1;
        if (less.length) n.less += 1;
        out.push({
          run: r.id,
          uuid: u,
          late: late.has(u),
          library: l,
          gained,
          lost,
          more,
          less,
          change: b.change,
        });
      }
      log(`run ${r.id}: ${uuids.length} books, ${late.size} without an answer`);
    }
  } finally {
    db.exec('ROLLBACK');
  }
  writeFileSync(arg('out'), JSON.stringify({ n, books: out }, null, 1));
  log(`TOTAL ${JSON.stringify(n)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
