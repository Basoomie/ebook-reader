/**
 * One pipeline P4: the books a finished new-arrivals run left before their proposals (reopened by
 * a one-time pass after their run, or left by a run that was cut) taken into the library's
 * analysis (analysis.ts adoptRunBooks), on a working copy of cleanup.db, as the server's round
 * runs it: the analysis's own step until it is done again (lookups, proposals, the final pass),
 * then the AI step's decide, spelling and series steps from the stored answers (as
 * scripts/text-aside-rehearse.ts --decide). Nothing is asked or fetched: the books whose evidence
 * for the models changed are counted and listed (the live run asks the models about those).
 * Writes every open stage-4 proposal before and after, by book and field.
 *
 *   npx ts-node --transpile-only scripts/pipeline-p4-adopt.ts --db <working cleanup.db>
 *     --main <ttsu.db copy> --cache <folder holding calibre/<library>.db and cleanup/fetch>
 *     --out <report.json> [--library <id>] [--rollback] [--control]
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { evidenceHash } from '../src/ai/runner';
import { MANGA_FORMATS } from '../src/cleanup/format-gate';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { STAGE4_EVIDENCE_VERSION, stage4Evidence } from '../src/cleanup/stage4/ai-prompt';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { clearSeriesOrder } from '../src/cleanup/stage4/series-order-store';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

type Row = {
  u: string;
  id: number;
  field: string;
  class: string;
  oj: string | null;
  nj: string | null;
  rr: string | null;
  a: string | null;
};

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
  const open = () => {
    const out: Record<string, unknown> = {};
    for (const r of db
      .prepare(
        `SELECT calibre_uuid u, calibre_id id, field, class, old_json oj, new_json nj, review_reason rr, analysis_id a
         FROM proposed_changes WHERE stage = 4 AND library_id = ? AND state = 'proposed'`,
      )
      .all(LIB) as Row[])
      out[`${r.u}|${r.field}`] = { id: r.id, cls: r.class, oj: r.oj, nj: r.nj, rr: r.rr, a: r.a };
    return out;
  };
  const states = () =>
    db
      .prepare(
        `SELECT CASE WHEN analysis_id LIKE 'arrivals:%' THEN 'run' ELSE 'library' END a, state, COUNT(*) n
         FROM stage4_books WHERE library_id = ? GROUP BY 1, 2`,
      )
      .all(LIB);
  const rollback = process.argv.includes('--rollback');
  if (rollback) db.exec('BEGIN');
  const adopted = (
    db
      .prepare(
        `SELECT s.calibre_uuid u FROM stage4_books s
         WHERE s.library_id = ? AND s.analysis_id LIKE 'arrivals:%' AND s.state IN ('read', 'waiting', 'ready')
           AND NOT EXISTS (SELECT 1 FROM calibre_arrival_runs r
             WHERE r.id = CAST(substr(s.analysis_id, 10) AS INTEGER) AND r.finished_at IS NULL)`,
      )
      .all(LIB) as { u: string }[]
  ).map((r) => r.u);
  const before = open();
  const statesBefore = states();
  log(`books a finished run left open: ${adopted.length}; states ${JSON.stringify(statesBefore)}`);
  const hashBefore = new Map<string, string>();
  const hashOf = db.prepare(
    `SELECT evidence_hash h FROM ai_items WHERE stage = 'calibre4' AND item_key = ?`,
  );
  for (const u of adopted) {
    const r = hashOf.get(`${LIB}:${u}`) as { h: string } | undefined;
    if (r) hashBefore.set(u, r.h);
  }
  const openRows = db.prepare(
    `SELECT 1 FROM stage4_books WHERE analysis_id = ? AND state IN ('read', 'waiting', 'ready') LIMIT 1`,
  );
  const t0 = Date.now();
  let steps = 0;
  // --control: the same decide, spelling and series steps without the take-up, to tell its
  // changes from what deciding the library again changes by itself.
  for (; !process.argv.includes('--control'); ) {
    const done = await analysis.step(() => false);
    steps++;
    const p = analysis.progress()!;
    if (steps % 20 === 0) log(`step ${steps}: ${p.phase} ${p.finalDone ?? ''}`);
    if (done) break;
    // Live, the lookups end once the fetcher has emptied Natively's and the readings' queues.
    // Nothing is fetched here: with every book of the analysis proposed, go on to the final pass.
    if (p.phase === 'lookups' && !openRows.get(p.analysisId)) {
      p.phase = 'final';
      p.finalCursor = 0;
      (analysis as unknown as { save: (p: Stage4Progress, s: string) => void }).save(
        p,
        'analysing',
      );
      log('lookups: every book proposed; on to the final pass (no fetcher here)');
    }
  }
  const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
  log(
    `analysis ${p.phase}${p.error ? ` FAILED: ${p.error}` : ''} after ${steps} steps, ${((Date.now() - t0) / 60000).toFixed(1)} min; states ${JSON.stringify(states())}`,
  );
  // The models' evidence of the books taken up: the same as when they were asked, or new.
  const changedEvidence: string[] = [];
  const noItem: string[] = [];
  for (const u of adopted) {
    const inp = analysis.aiInputs(p, u);
    if (!inp) {
      noItem.push(u);
      continue;
    }
    const h = evidenceHash(
      STAGE4_EVIDENCE_VERSION,
      stage4Evidence(inp.base, { manga: MANGA_FORMATS.has(inp.decision.values.fmt) }),
    );
    if (hashBefore.get(u) !== h) changedEvidence.push(u);
  }
  log(
    `evidence for the models: ${changedEvidence.length} changed, ${noItem.length} without inputs, of ${adopted.length}`,
  );
  const { runner } = cleanupAi(db, { log });
  const ai = new Stage4Ai({ db, libraryId: LIB, runner, analysis, log });
  const prog = {
    ...((getStage(db, LIB, 4).progress as unknown as { ai?: Record<string, unknown> }).ai ?? {}),
    analysisId: p.analysisId,
    rulesFinishedAt: p.finishedAt,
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
  const s = ai as unknown as { decideStep: Step; spellingStep: Step; seriesStep: Step };
  clearSeriesOrder(db, LIB);
  for (const f of [s.decideStep, s.spellingStep, s.seriesStep]) {
    prog.cursor = 0;
    for (;;) {
      const r = await f.bind(ai)(p, prog, () => false);
      if (r.finished) break;
    }
  }
  log(`decided ${prog.decided}; series step ${JSON.stringify(prog.seriesOrder ?? null)}`);
  const after = open();
  writeFileSync(
    arg('out')!,
    JSON.stringify({
      library: LIB,
      adopted,
      changedEvidence,
      noItem,
      statesBefore,
      statesAfter: states(),
      before,
      after,
    }),
  );
  if (rollback) db.exec('ROLLBACK');
  log(`open proposals ${Object.keys(before).length} -> ${Object.keys(after).length}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
