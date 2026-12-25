/**
 * The books a move left under the other library's analysis id (analysis.ts movedBooksStep,
 * 2026-12-24), rehearsed on a WORKING COPY of cleanup.db by the app's own steps, rolled back at
 * the end: the one-time pass, stage 4's AI step (the series order cleared, decide, spelling,
 * series, gate), then stage 5's whole step. Nothing is asked: a question the steps would send is
 * counted by model and left unanswered. Nothing is fetched or written to Calibre.
 *
 *   node -r ts-node/register/transpile-only scripts/moved-books-rehearse.ts
 *     --db <working cleanup.db under .tmp-e2e> --main <ttsu.db copy> --cache <folder with
 *     calibre/<library>.db> --library <id> --out <json>
 *     [--dbdir <folder with cleanup/reference-sample>] [--without] (the pass not run: a rules
 *     deploy as before) [--evidence] (stage 4's evidence built again too, as after a later lookup)
 *     [--fetch-cache <CACHE_DIR/cleanup, read only> --local-cache <folder under .tmp-e2e>] (the
 *     catalogs' works nobody looked up are asked from this PC at each site's pace; the copy then
 *     keeps this run's result instead of being rolled back)
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { brotliDecompressSync } from 'zlib';
import { getSettings } from '../src/cleanup/settings';
import { getStage, listStages, updateStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import {
  MOVED_BOOKS_VERSION,
  Stage4Analysis,
  type Stage4Progress,
} from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { MangaCatalogs } from '../src/cleanup/stage5/catalogs/store';
import { Stage5 } from '../src/cleanup/stage5/step';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const has = (n: string) => process.argv.includes(`--${n}`);
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

/** Reads stored answers from the local folder first, then the NAS's cache (read only). */
class OverlayQueue extends FetchQueue {
  constructor(
    private readonly odb: Database.Database,
    local: string,
    private readonly shared: string,
    settings: ConstructorParameters<typeof FetchQueue>[2],
  ) {
    super(odb, local, settings);
  }
  override readAnswer(id: number): Buffer | null {
    const own = super.readAnswer(id);
    if (own) return own;
    const file = this.odb
      .prepare('SELECT cache_file FROM fetch_requests WHERE id = ?')
      .pluck()
      .get(id) as string | null | undefined;
    if (!file) return null;
    try {
      return brotliDecompressSync(readFileSync(path.join(this.shared, file)));
    } catch {
      return null;
    }
  }
}

/** Asks what the queue hands out now; how many answers came in. */
async function pump(queue: FetchQueue, asked: Record<string, number>): Promise<number> {
  const { requests } = queue.claim(Date.now(), 0, '99.0.0');
  await Promise.all(
    requests.map(async (c) => {
      const t0 = Date.now();
      let answer: Parameters<FetchQueue['report']>[2];
      try {
        const post = c.method === 'POST';
        const res = await fetch(c.url, {
          method: post ? 'POST' : 'GET',
          body: post ? (c.body ?? '') : undefined,
          headers: {
            Accept: c.accept ?? '*/*',
            ...(post ? { 'Content-Type': 'application/json' } : {}),
          },
          signal: AbortSignal.timeout(60_000),
        });
        answer = {
          status: res.status,
          ms: Date.now() - t0,
          error: null,
          body: Buffer.from(await res.arrayBuffer()),
          encoding: 'identity',
        };
      } catch (e) {
        answer = {
          status: null,
          ms: Date.now() - t0,
          error: String(e),
          body: null,
          encoding: 'identity',
        };
      }
      queue.report(c.id, c.leaseToken, answer);
      const k = `${c.site} ${answer.status ?? 'error'}`;
      asked[k] = (asked[k] ?? 0) + 1;
    }),
  );
  return requests.length;
}

async function main() {
  const lib = arg('library')!;
  const file = path.resolve(arg('db')!);
  if (!/\.tmp-e2e/.test(file)) throw new Error('a working copy under .tmp-e2e only');
  const cache = path.resolve(arg('cache')!);
  const db = new Database(file, { fileMustExist: true });
  const local = arg('local-cache') ? path.resolve(arg('local-cache')!) : null;
  if (local && !/\.tmp-e2e/.test(local)) throw new Error('--local-cache under .tmp-e2e only');
  const settings = () => getSettings(db).fetch;
  const queue = local
    ? new OverlayQueue(db, local, arg('fetch-cache')!, settings)
    : new FetchQueue(db, path.join(cache, 'cleanup'), settings);
  const analysis = new Stage4Analysis({
    libraryId: lib,
    cleanup: db,
    main: new Database(arg('main')!, { readonly: true, fileMustExist: true }),
    calibreDir: '',
    cacheDir: cache,
    dbDir: arg('dbdir') ?? null,
    queue,
    log,
  });
  const { runner } = cleanupAi(db, { log });
  const asked = () =>
    db
      .prepare(
        `SELECT id, stage, model, role, item_key k FROM ai_requests WHERE state = 'queued' AND stage IN ('calibre4','calibre5')`,
      )
      .all() as { id: number; stage: string; model: string; role: string; k: string }[];
  (runner as unknown as { step: () => Promise<unknown> }).step = async () => ({
    pending: 0,
    wait: null,
    sent: 0,
    answered: 0,
  });
  let keep = false;
  db.exec('BEGIN');
  try {
    const queuedBefore = new Set(asked().map((a) => a.id));
    const p = getStage(db, lib, 4).progress as unknown as Stage4Progress & {
      ai: Record<string, unknown>;
    };
    p.ai.rulesKey = null; // a rules deploy
    if (has('evidence')) p.ai.evidenceBuild = -1;
    if (has('without')) p.movedBooks = { phase: 'done', version: MOVED_BOOKS_VERSION, taken: 0 };
    updateStage(db, lib, 4, { progress: p as unknown as Record<string, unknown> });
    if (!has('without')) {
      await (analysis as unknown as { step: (s: () => boolean) => Promise<unknown> }).step(
        () => false,
      );
      log(`moved books taken in: ${analysis.progress()?.movedBooks?.taken}`);
    }
    const ai = new Stage4Ai({ db, libraryId: lib, runner, analysis, log });
    let t = Date.now();
    while ((await ai.step(() => false)) !== 'done');
    log(`stage 4: ${ai.progress()?.decided} decided in ${Math.round((Date.now() - t) / 1000)} s`);
    const s5 = new Stage5({
      db,
      libraryId: lib,
      runner,
      analysis,
      stage4Ai: ai,
      dbDir: arg('dbdir') ?? null,
      catalogs: new MangaCatalogs(db, queue),
      log,
    });
    // The catalogs' works nobody looked up yet are counted, their books decided without them.
    let worksOpen = 0;
    const steps = s5 as unknown as {
      catalogsStep: (a: unknown, b: { catalogsWalked?: boolean }, c: unknown) => Promise<string>;
    };
    const walk = steps.catalogsStep.bind(s5);
    steps.catalogsStep = async (a, b, c) => {
      // Requests other steps left waiting on the copy are not this rehearsal's to ask.
      if (local)
        db.prepare(
          `UPDATE fetch_requests SET state = 'failed', error = 'rehearsal: not asked',
             lease_token = NULL WHERE state IN ('queued', 'leased')`,
        ).run();
      while (!b.catalogsWalked) await walk(a, b, c);
      if (local) {
        const got: Record<string, number> = {};
        let said = Date.now();
        while ((await walk(a, b, c)) !== 'done') {
          if (!(await pump(queue, got))) await new Promise((r) => setTimeout(r, 300));
          if (Date.now() - said < 20_000) continue;
          said = Date.now();
          log(
            `catalogs: ${JSON.stringify(new MangaCatalogs(db, queue).progress(lib))}, ${JSON.stringify(got)}`,
          );
        }
        log(`catalogs done, asked from this PC: ${JSON.stringify(got)}`);
      }
      worksOpen = db
        .prepare(`SELECT COUNT(*) FROM manga_catalog_units WHERE library_id = ? AND state = 'open'`)
        .pluck()
        .get(lib) as number;
      return 'done';
    };
    t = Date.now();
    for (;;) {
      const r = await s5.step(lib, () => false);
      if (r === 'done') break;
      if (r === 'wait') throw new Error('stage 5 waits');
    }
    const p5 = s5.progress();
    log(`stage 5: ${p5?.decided} decided in ${Math.round((Date.now() - t) / 1000)} s`);
    const rows = db
      .prepare(
        `SELECT stage, calibre_uuid u, calibre_id id, field, class cls, source, analysis_id a,
                old_json oj, new_json nj, review_reason rr, evidence_json ev
         FROM proposed_changes WHERE stage IN (4, 5) AND library_id = ? AND state = 'proposed'`,
      )
      .all(lib);
    const questions = asked().filter((a) => !queuedBefore.has(a.id));
    const count: Record<string, number> = {};
    for (const q of questions)
      count[`${q.stage} ${q.model} ${q.role}`] =
        (count[`${q.stage} ${q.model} ${q.role}`] ?? 0) + 1;
    log(
      `questions it would send: ${JSON.stringify(count)}; catalog works to look up: ${worksOpen}`,
    );
    writeFileSync(
      arg('out')!,
      JSON.stringify({
        decided4: ai.progress()?.decided,
        gate4: ai.progress()?.gate,
        decided5: p5?.decided,
        gate5: p5?.gate,
        counts5: p5?.counts,
        stages: listStages(db, lib).map((s) => [s.stage, s.mode, s.pauseReason, s.pauseDetail]),
        questions,
        worksOpen,
        rows,
      }),
    );
    keep = !!local;
  } finally {
    db.exec(keep ? 'COMMIT' : 'ROLLBACK');
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
