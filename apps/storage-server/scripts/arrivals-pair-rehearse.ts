/**
 * What the stronger pair's terms (stage 5 rules 17) change in a new-arrivals run, rehearsed on a
 * working copy of the live cleanup.db and rolled back: the books every past On run of a library
 * added are decided and proposed by the run's own pass with the pair's gate held, then passed.
 * Nothing is asked, fetched or written to Calibre.
 *
 *   ts-node -T scripts/arrivals-pair-rehearse.ts --db <copy> --main <ttsu.db copy>
 *     --cache <dir with calibre/> --library <id> --gate <manga-pair-rehearse report> --out <report.json>
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { ArrivalStage5, emptyStage5Pass } from '../src/cleanup/arrivals/stage5-pass';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { MangaCatalogs } from '../src/cleanup/stage5/catalogs/store';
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
  const changeOf = db.prepare(
    `SELECT calibre_id, old_json, new_json FROM proposed_changes INDEXED BY proposed_changes_book
     WHERE library_id = ? AND calibre_uuid = ? AND stage = 5 AND field = 'tags' AND state = 'proposed' AND analysis_id = ?`,
  );
  // The library's own gate of the pair (manga-pair-rehearse.ts's report): its refusals.
  const stored = (
    JSON.parse(readFileSync(arg('gate'), 'utf8')) as Record<string, { gateFull: { pair: object } }>
  )[LIB].gateFull.pair;
  const gate = (held: boolean) => {
    const row = db
      .prepare(`SELECT progress_json FROM stages WHERE stage = 5 AND library_id = ?`)
      .get(LIB) as { progress_json: string };
    const p = JSON.parse(row.progress_json) as { gate?: Record<string, unknown> };
    p.gate = {
      ...p.gate,
      pair: { ...stored, held: { genres: held, tags: held } },
    };
    db.prepare(
      `UPDATE stages SET mode = 'on', progress_json = ? WHERE stage = 5 AND library_id = ?`,
    ).run(JSON.stringify(p), LIB);
  };
  type Change = { add: string[]; remove: string[] };
  const pass = async (view: Stage4Progress, uuids: string[], held: boolean) => {
    gate(held);
    const s5 = new ArrivalStage5({ db, runner, analysis, catalogs: new MangaCatalogs(db, queue) });
    const prog = {
      ...emptyStage5Pass(),
      phase: 'catalogs' as ReturnType<typeof emptyStage5Pass>['phase'],
      keys: uuids.map((u) => `${LIB}:${u}`),
    };
    while (prog.phase !== 'done') await s5.step(view, prog, uuids, () => false);
    return new Map(
      uuids.map((u) => {
        const r = changeOf.get(LIB, u, view.analysisId) as
          | { calibre_id: number; old_json: string; new_json: string }
          | undefined;
        return [
          u,
          r
            ? {
                id: r.calibre_id,
                tags: JSON.parse(r.old_json) as string[],
                ...(JSON.parse(r.new_json) as Change),
              }
            : null,
        ];
      }),
    );
  };
  const out: unknown[] = [];
  const n = { runs: 0, books: 0, gain: 0, terms: 0, lost: 0, removals: 0, bothLeads: 0 };
  db.exec('BEGIN');
  try {
    updateSettings(db, { arrivals: { ...getSettings(db).arrivals, catalogWaitMinutes: 0 } });
    for (const r of runs) {
      if (!r.p.stage4) continue;
      const uuids = (books.all(r.p.stage4.analysisId) as { calibre_uuid: string }[]).map(
        (x) => x.calibre_uuid,
      );
      if (!uuids.length) continue;
      const before = await pass(r.p.stage4, uuids, true);
      const after = await pass(r.p.stage4, uuids, false);
      n.runs += 1;
      for (const u of uuids) {
        const a = before.get(u);
        const b = after.get(u);
        n.books += 1;
        const gained = (b?.add ?? []).filter((t) => !(a?.add ?? []).includes(t));
        const lost = (a?.add ?? []).filter((t) => !(b?.add ?? []).includes(t));
        if (lost.length) n.lost += 1;
        if (JSON.stringify(a?.remove ?? []) !== JSON.stringify(b?.remove ?? [])) n.removals += 1;
        if (!gained.length) continue;
        n.gain += 1;
        n.terms += gained.length;
        const all = new Set([...b!.tags, ...b!.add]);
        if (all.has('男性主人公') && all.has('女性主人公')) n.bothLeads += 1;
        out.push({ run: r.id, uuid: u, id: b!.id, tags: b!.tags, gained, lost });
      }
      log(`run ${r.id}: ${uuids.length} books`);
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
