/**
 * One series replayed on a working copy as a rules deploy runs it (decide → spelling → series),
 * for only the books of that series; prints each book's stored number and the step's order.
 * One transaction, rolled back.
 *
 *   node scripts/sdc-series-replay.js --db <cleanup.db copy> --main <ttsu.db copy> --cache <dir>
 *     --series <name> [--library <id>] [--seed] (the copy's ttsu.db AI settings, as live)
 */
import Database from 'better-sqlite3';
import path from 'path';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { seriesKey } from '../src/cleanup/stage4/series-spelling';
import { cleanupAi, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
  const db = new Database(arg('db')!, { fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const key = seriesKey(arg('series')!);
  const log = (m: string) => console.log(m);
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
  const seed = process.argv.includes('--seed') ? readAiSeed(db, mainDb) : null;
  const { runner } = cleanupAi(db, { seed, log });
  const ai = new Stage4Ai({ db, libraryId: LIB, runner, analysis, log });
  const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
  const after = analysis.seriesStateAfterOn(p);
  const uuids = new Set(
    [...after].filter(([, a]) => seriesKey(a.name ?? '') === key).map(([u]) => u),
  );
  const ids = db
    .prepare(`SELECT calibre_uuid u, calibre_id id FROM stage4_books WHERE library_id = ?`)
    .all(LIB) as { u: string; id: number }[];
  const idOf = new Map(ids.map((r) => [r.u, r.id]));
  const extra = new Set((arg('ids') ?? '').split(',').filter(Boolean).map(Number));
  for (const r of ids) if (extra.has(r.id)) uuids.add(r.u);
  console.log('BOOKS', [...uuids].map((u) => idOf.get(u)).join(','));
  db.exec('BEGIN');
  const x = ai as unknown as Record<string, unknown>;
  const books = (x.books as (...a: unknown[]) => { calibre_uuid: string }[]).bind(ai);
  x.books = (pp: unknown, aft: number, lim: number, w: boolean) =>
    books(pp, aft, 1e9, w)
      .filter((r) => uuids.has(r.calibre_uuid) && (r as { calibre_id: number }).calibre_id > aft)
      .slice(0, lim);
  const sso = analysis.seriesStateAfterOn.bind(analysis);
  analysis.seriesStateAfterOn = (pp: Stage4Progress) =>
    new Map(
      [...sso(pp)].filter(([u, a]) => {
        if (uuids.has(u)) console.log('STEP', idOf.get(u), JSON.stringify(a));
        return uuids.has(u);
      }),
    );
  const sb = analysis.seriesBook.bind(analysis);
  analysis.seriesBook = (pp, u, a) => {
    const f = sb(pp, u, a);
    if (f) console.log('FACT', f.calibreId, JSON.stringify({ ...f, pool: f.pool.length }));
    if (f && process.argv.includes('--pool'))
      for (const e of f.pool)
        if (e.order != null) console.log('POOL', f.calibreId, JSON.stringify(e));
    return f;
  };
  if (process.argv.includes('--drop'))
    db.prepare(
      `DELETE FROM proposed_changes WHERE stage = 4 AND library_id = ? AND field = 'series' AND state = 'proposed' AND calibre_uuid IN (${[...uuids].map(() => '?').join(',')})`,
    ).run(LIB, ...uuids);
  const prog = {
    ...(ai.progress() as unknown as Record<string, unknown>),
    cursor: 0,
    decided: 0,
    invented: 0,
    seriesOrder: null,
    phaseStartedAt: Date.now(),
  } as Record<string, unknown>;
  type Step = (p: Stage4Progress, a: unknown, s: () => boolean) => Promise<{ finished: boolean }>;
  const s = ai as unknown as { decideStep: Step; spellingStep: Step; seriesStep: Step };
  for (const step of [s.decideStep, s.spellingStep, s.seriesStep]) {
    prog.cursor = 0;
    while (!(await step.call(ai, p, prog, () => false)).finished);
  }
  for (const u of uuids) {
    const v = db
      .prepare(
        `SELECT field, value_json, source, flagged, reason, design FROM ai_values WHERE stage = 'calibre4' AND item_key = ? AND field IN ('se', 'ix')`,
      )
      .all(`${LIB}:${u}`);
    console.log('AI', idOf.get(u), JSON.stringify(v));
  }
  for (const r of db
    .prepare(
      `SELECT calibre_id, idx, src, guess, review FROM stage4_series_order WHERE library_id = ? AND series_key = ? ORDER BY idx`,
    )
    .all(LIB, key))
    console.log('SO', JSON.stringify(r));
  for (const r of db
    .prepare(
      `SELECT calibre_id, class, new_json, review_reason FROM proposed_changes WHERE stage = 4 AND library_id = ? AND field = 'series' AND state = 'proposed' AND calibre_uuid IN (${[...uuids].map(() => '?').join(',')})`,
    )
    .all(LIB, ...uuids))
    console.log('P', JSON.stringify(r));
  db.exec('ROLLBACK');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
