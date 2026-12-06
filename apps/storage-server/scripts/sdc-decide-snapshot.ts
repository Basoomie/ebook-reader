/**
 * Stage 4's decide phase (ai-step.ts decideStep) run once over every book of the library's
 * analysis on a working copy of cleanup.db, as a rules deploy runs it (the rules key changes:
 * every book decided again from its stored answers, then proposed again through proposeWithAi,
 * where proposals.ts's guards decide automatic or review). Nothing is asked or fetched. Writes
 * every open stage-4 proposal after the run, by book and field, for diffing two builds' runs.
 *
 *   npx ts-node --transpile-only scripts/sdc-decide-snapshot.ts --db <working cleanup.db>
 *     --main <ttsu.db copy> --cache <folder holding calibre/<library>.db> --out <snapshot.json>
 *     [--library <id>] [--rollback] (one transaction, rolled back: the copy stays as it was)
 *     [--no-series] (decide only; by default the series step runs after it, as on a deploy)
 *     [--evidence <calibre id,...>] (those books' proposals carry their evidence_json as `ev`)
 *     [--keep-order] (keep the last series step's choices while deciding; a rules deploy clears
 *     them first (ai-step.ts step), so by default they are cleared here too: rules 31's live run,
 *     2026-12-06, decided otherwise than a measurement that kept them)
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { clearSeriesOrder } from '../src/cleanup/stage4/series-order-store';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { cleanupAi } from './lib/cleanup-ai';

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
  const analysis = new Stage4Analysis({
    libraryId: LIB,
    cleanup: db,
    main: mainDb,
    calibreDir: '',
    cacheDir: cache,
    dbDir: null,
    queue: new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch),
    log,
  });
  const { runner } = cleanupAi(db, { log });
  const ai = new Stage4Ai({ db, libraryId: LIB, runner, analysis, log });
  const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
  const rollback = process.argv.includes('--rollback');
  if (rollback) db.exec('BEGIN');
  const prog = {
    ...(ai.progress() as unknown as Record<string, unknown>),
    cursor: 0,
    decided: 0,
    invented: 0,
    seriesOrder: null,
    phaseStartedAt: Date.now(),
  } as Record<string, unknown>;
  type Step = (
    p: Stage4Progress,
    a: unknown,
    stop: () => boolean,
  ) => Promise<{ finished: boolean; items: number }>;
  const steps = ai as unknown as { decideStep: Step; spellingStep: Step; seriesStep: Step };
  const decide = steps.decideStep.bind(ai);
  const spelling = steps.spellingStep.bind(ai);
  const series = steps.seriesStep.bind(ai);
  // As the deploy: the rules key changed, so the series order is cleared before deciding.
  if (!process.argv.includes('--keep-order')) clearSeriesOrder(db, LIB);
  const t0 = Date.now();
  for (;;) {
    const r = await decide(p, prog, () => false);
    if (r.finished) break;
    if ((prog.decided as number) % 2000 < r.items) log(`decided ${prog.decided}`);
  }
  log(`decided ${prog.decided} books in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  // Then the spelling and series steps, as the deploy runs them after decide.
  if (!process.argv.includes('--no-series')) {
    prog.cursor = 0;
    for (;;) {
      const r = await spelling(p, prog, () => false);
      if (r.finished) break;
    }
    log(`spelling step: ${JSON.stringify(prog.spelling ?? null)}`);
    prog.cursor = 0;
    for (;;) {
      const r = await series(p, prog, () => false);
      if (r.finished) break;
    }
    const so = prog.seriesOrder as { changed?: number; books?: number } | null;
    log(`series step: ${so?.books} books, ${so?.changed} proposed again`);
  }
  const rows = db
    .prepare(
      `SELECT calibre_uuid u, calibre_id id, field, class, old_json oj, new_json nj, review_reason rr,
              evidence_json ev
       FROM proposed_changes WHERE stage = 4 AND library_id = ? AND state = 'proposed'`,
    )
    .all(LIB) as {
    u: string;
    id: number;
    field: string;
    class: string;
    oj: string | null;
    nj: string | null;
    rr: string | null;
    ev: string | null;
  }[];
  const withEv = new Set((arg('evidence') ?? '').split(',').filter(Boolean).map(Number));
  const out: Record<string, unknown> = {};
  for (const r of rows)
    out[`${r.u}|${r.field}`] = {
      id: r.id,
      cls: r.class,
      oj: r.oj,
      nj: r.nj,
      rr: r.rr,
      ...(withEv.has(r.id) ? { ev: r.ev } : {}),
    };
  writeFileSync(arg('out')!, JSON.stringify({ decided: prog.decided, proposals: out }));
  if (rollback) db.exec('ROLLBACK');
  log(`open proposals ${rows.length}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
