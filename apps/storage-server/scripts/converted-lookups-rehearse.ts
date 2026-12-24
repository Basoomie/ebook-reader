/**
 * The converted books looked up under the converter's title "in" (analysis.ts
 * convertedLookupsStep, 2026-12-24) looked up again on a WORKING COPY of cleanup.db, by the
 * analysis's own steps, as the server's round runs them: listed, read again, looked up, proposed.
 * The answers nobody fetched yet are asked from this PC at each site's own pace and kept in a
 * local folder; the NAS's fetch cache is only read. Then the AI step's evidence is built and its
 * questions are queued and counted by model, never sent: no key is read, no money is spent.
 *
 *   node -r ts-node/register/transpile-only scripts/converted-lookups-rehearse.ts
 *     --db <working cleanup.db under .tmp-e2e> --main <ttsu.db copy> --cache <folder with
 *     calibre/<library>.db> --books <the Calibre libraries' folder, read only> --fetch-cache
 *     <CACHE_DIR/cleanup, read only> --local-cache <folder under .tmp-e2e> --sites <a,b,...>
 *     --library <id> --out <report.json> [--again <uuid,uuid>: listed again first]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { brotliDecompressSync } from 'zlib';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { askRelook, CONVERTED_LOOKUPS_REASON } from '../src/cleanup/stage4/relook';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string): string => {
  const i = process.argv.indexOf(`--${n}`);
  if (i < 0) throw new Error(`--${n} is needed`);
  return process.argv[i + 1];
};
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
    const r = this.odb.prepare('SELECT cache_file FROM fetch_requests WHERE id = ?').get(id) as
      | { cache_file: string | null }
      | undefined;
    if (!r?.cache_file) return null;
    try {
      return brotliDecompressSync(fs.readFileSync(path.join(this.shared, r.cache_file)));
    } catch {
      return null;
    }
  }
}

async function main() {
  const lib = arg('library');
  const file = path.resolve(arg('db'));
  const local = path.resolve(arg('local-cache'));
  if (!/\.tmp-e2e/.test(file) || !/\.tmp-e2e/.test(local))
    throw new Error('working copies under .tmp-e2e only');
  const sites = new Set(arg('sites').split(','));
  const db = new Database(file, { fileMustExist: true });
  const queue = new OverlayQueue(db, local, arg('fetch-cache'), () => getSettings(db).fetch);
  const analysis = new Stage4Analysis({
    libraryId: lib,
    cleanup: db,
    main: new Database(arg('main'), { readonly: true, fileMustExist: true }),
    calibreDir: arg('books'),
    cacheDir: path.resolve(arg('cache')),
    dbDir: null,
    queue,
    log,
  });
  const fetched: Record<string, number> = {};
  const refused: Record<string, number> = {};
  const skipped: Record<string, number> = {};
  /** Asks what the queue hands out now, one after another; true when anything moved. */
  const pump = async (): Promise<boolean> => {
    let moved = false;
    for (const r of db
      .prepare(`SELECT id, site FROM fetch_requests WHERE state IN ('queued', 'leased')`)
      .all() as { id: number; site: string }[]) {
      if (sites.has(r.site)) continue;
      db.prepare(
        `UPDATE fetch_requests SET state = 'failed', error = 'rehearsal: not asked',
           lease_token = NULL, finished_at = ?, updated_at = ? WHERE id = ?`,
      ).run(Date.now(), Date.now(), r.id);
      db.prepare('UPDATE fetch_waiters SET ready = 1 WHERE request_id = ?').run(r.id);
      skipped[r.site] = (skipped[r.site] ?? 0) + 1;
      moved = true;
    }
    const { requests } = queue.claim(Date.now(), 0, '99.0.0');
    await Promise.all(
      requests.map(async (c) => {
        const t0 = Date.now();
        let answer: Parameters<FetchQueue['report']>[2];
        try {
          const res = await fetch(c.url, {
            method: c.method === 'POST' ? 'POST' : 'GET',
            body: c.method === 'POST' ? (c.body ?? '') : undefined,
            headers: {
              'Accept-Language': 'ja,en;q=0.5',
              Accept: c.accept ?? '*/*',
              ...(c.method === 'POST'
                ? {
                    'Content-Type': (c.body ?? '').trimStart().startsWith('{')
                      ? 'application/json'
                      : 'application/x-www-form-urlencoded',
                  }
                : {}),
            },
            signal: AbortSignal.timeout(60_000),
          });
          if (res.status >= 400) refused[c.site] = (refused[c.site] ?? 0) + 1;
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
        fetched[c.site] = (fetched[c.site] ?? 0) + 1;
        moved = true;
      }),
    );
    return moved;
  };
  const listed = () =>
    (
      db
        .prepare(`SELECT calibre_uuid u FROM stage4_relook WHERE library_id = ? AND reason = ?`)
        .all(lib, 'converted-lookups') as { u: string }[]
    ).map((r) => r.u);
  const open = db.prepare(
    `SELECT COUNT(*) AS n FROM stage4_books WHERE analysis_id = ? AND state IN ('read', 'waiting', 'ready')`,
  );
  if (process.argv.includes('--again'))
    for (const u of arg('again').split(',')) askRelook(db, lib, u, CONVERTED_LOOKUPS_REASON);
  let said = 0;
  for (;;) {
    // A look at Bookmeter again (bookmeter-reask.ts) is its own daily work, not this rehearsal's.
    const before = analysis.progress()!;
    if (before.phase === 'done' && listed().length && !analysis.relookPending(lib)) break;
    await analysis.step(() => false);
    const p = analysis.progress()!;
    if (p.error) throw new Error(p.error);
    const left = (open.get(p.analysisId) as { n: number }).n;
    if (Date.now() - said > 15_000) {
      said = Date.now();
      log(`${p.phase}: ${left} books open, fetched ${JSON.stringify(fetched)}`);
    }
    if (p.phase === 'lookups' && !left) {
      // Live, the lookups end once the readings' and Natively's queues are empty too.
      p.phase = 'final';
      p.finalCursor = 0;
      (analysis as unknown as { save(p: Stage4Progress, s: string): void }).save(p, 'analysing');
    }
    if (p.phase === 'lookups' && !(await pump())) await new Promise((r) => setTimeout(r, 300));
  }
  log(
    `looked up again: ${listed().length} books; fetched ${JSON.stringify(fetched)}, refused ${JSON.stringify(refused)}, not asked ${JSON.stringify(skipped)}`,
  );
  // The evidence and the questions, by the AI step's own code; its asking (runner.step) never runs.
  const { runner } = cleanupAi(db, { log });
  (runner as unknown as { step: () => Promise<unknown> }).step = async () => ({
    pending: 1,
    wait: null,
    sent: 0,
    answered: 0,
  });
  const ai = new Stage4Ai({ db, libraryId: lib, runner, analysis, log });
  for (;;) {
    const r = await ai.step(() => false);
    if (ai.progress()?.phase === 'models' && r === 'wait') break;
  }
  const p = getStage(db, lib, 4).progress as unknown as Stage4Progress;
  const mine = new Set(listed().map((u) => `${lib}:${u}`));
  const asked = db
    .prepare(
      `SELECT item_key k, model, role FROM ai_requests WHERE stage = 'calibre4' AND run_id = ? AND state = 'queued'`,
    )
    .all(p.analysisId) as { k: string; model: string; role: string }[];
  const count: Record<string, number> = {};
  for (const a of asked) {
    const key = `${a.model} ${mine.has(a.k) ? 'looked up again' : 'other book'}`;
    count[key] = (count[key] ?? 0) + 1;
  }
  log(`questions waiting: ${JSON.stringify(count)}`);
  fs.writeFileSync(
    arg('out'),
    JSON.stringify({ books: listed(), fetched, refused, skipped, count, asked }),
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
