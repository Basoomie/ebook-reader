/**
 * Cleanup leftovers' live Preview: the text pages' pass (version 2, and 3: another author's page) (analysis.ts TEXT_PAGES_VERSION)
 * run once over a library on a working copy of cleanup.db, as the deploy runs it: books version 1
 * set aside are marked from their set-aside page (read from the fetch cache) and proposed again,
 * with proposals.ts's hold on their fields. Nothing is asked or fetched. Writes every open stage-4
 * proposal after the run, by book and field (as sdc-decide-snapshot.ts), and the marked books.
 *
 *   npx ts-node --transpile-only scripts/text-aside-rehearse.ts --db <working cleanup.db>
 *     --main <ttsu.db copy> --cache <folder holding calibre/<library>.db and cleanup/fetch>
 *     --out <snapshot.json> [--library <id>] [--rollback]
 *     [--decide] (then the AI step's decide, spelling and series steps over every book, as the
 *     rules version's change runs them after the pass: as scripts/sdc-decide-snapshot.ts)
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import { gunzipSync } from 'zlib';
import path from 'path';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import {
  Stage4Analysis,
  TEXT_PAGES_VERSION,
  type Stage4Progress,
} from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { clearSeriesOrder } from '../src/cleanup/stage4/series-order-store';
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
  const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
  log(`text pages before: ${JSON.stringify(p.textPages ?? null)}`);
  const rollback = process.argv.includes('--rollback');
  if (rollback) db.exec('BEGIN');
  // As the deploy: version 1 is done, so version 2 starts from the beginning.
  p.textPages = undefined;
  const step = (
    analysis as unknown as { textPagesStep: (p: Stage4Progress) => Promise<void> }
  ).textPagesStep.bind(analysis);
  const t0 = Date.now();
  for (;;) {
    await step(p);
    const st = p.textPages!;
    if (st.phase === 'done' && st.version === TEXT_PAGES_VERSION) break;
    if (st.done % 5000 < 200) log(`passed ${st.done}/${st.total}`);
  }
  log(
    `text pages: ${JSON.stringify(p.textPages)} in ${((Date.now() - t0) / 60000).toFixed(1)} min`,
  );
  if (process.argv.includes('--decide')) {
    const { runner } = cleanupAi(db, { log });
    const ai = new Stage4Ai({ db, libraryId: LIB, runner, analysis, log });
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
    clearSeriesOrder(db, LIB);
    for (const s of [steps.decideStep, steps.spellingStep, steps.seriesStep]) {
      prog.cursor = 0;
      for (;;) {
        const r = await s.bind(ai)(p, prog, () => false);
        if (r.finished) break;
      }
    }
    log(`decided ${prog.decided}; series step ${JSON.stringify(prog.seriesOrder ?? null)}`);
  }
  const marked: string[] = [];
  for (const r of db
    .prepare(
      `SELECT calibre_uuid u, data FROM evidence_records WHERE library_id = ? AND kind = 'online'`,
    )
    .iterate(LIB) as Iterable<{ u: string; data: Buffer }>) {
    const ev = JSON.parse(gunzipSync(r.data).toString());
    if (ev?.bookwalker?.text_aside) marked.push(r.u);
  }
  const rows = db
    .prepare(
      `SELECT calibre_uuid u, calibre_id id, field, class, old_json oj, new_json nj, review_reason rr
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
  }[];
  const out: Record<string, unknown> = {};
  for (const r of rows)
    out[`${r.u}|${r.field}`] = { id: r.id, cls: r.class, oj: r.oj, nj: r.nj, rr: r.rr };
  writeFileSync(arg('out')!, JSON.stringify({ textPages: p.textPages, marked, proposals: out }));
  if (rollback) db.exec('ROLLBACK');
  log(`marked ${marked.length}, open proposals ${rows.length}`);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
