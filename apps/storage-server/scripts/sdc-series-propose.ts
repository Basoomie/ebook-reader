/**
 * The library's series phase (ai-step.ts seriesStep) run once on a working copy of cleanup.db, as a
 * rules deploy runs it: every book's facts, each series ordered, its rows written, then each book
 * whose choice differs proposed again through stage 4's own proposeWithAi (where proposals.ts's
 * guards decide automatic or review). Reports the series proposals that come out, by class, and
 * the given books' proposals. Writes only the working copy.
 *
 *   npx ts-node --transpile-only scripts/sdc-series-propose.ts --db <working cleanup.db>
 *     --main <ttsu.db copy> --cache <folder holding calibre/<library>.db> --out <report.json>
 *     [--library <id>] [--ids <comma-separated calibre ids to report>]
 *     [--all] (propose every book in a series again, not only those the order changes)
 *     [--without-merged-into] (the code before the merged-name fix, for a before/after diff)
 *     [--snapshot <file>] (every open stage-4 series proposal after the run, for diffing two runs)
 *     [--rollback] (everything in one transaction, rolled back at the end: the copy stays as it was)
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { storedAiValues } from '../src/cleanup/stage4/ai-decide';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { getSettings } from '../src/cleanup/settings';
import { orderSeries, type SeriesBook } from '../src/cleanup/stage4/series-order';
import {
  clearSeriesOrder,
  writeSeriesOrder,
  type SeriesOrderRow,
} from '../src/cleanup/stage4/series-order-store';
import { seriesKey } from '../src/cleanup/stage4/series-spelling';
import { getStage } from '../src/cleanup/stages';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

async function main() {
  const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
  const db = new Database(arg('db')!, { fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const analysis = new Stage4Analysis({
    libraryId: LIB,
    cleanup: db,
    main: mainDb,
    calibreDir: '',
    cacheDir: path.resolve(arg('cache')!),
    dbDir: null,
    // The stored answers (the kind guards read Amazon and Natively pages); nothing is fetched.
    queue: new FetchQueue(
      db,
      path.join(path.resolve(arg('cache')!), 'cleanup'),
      () => getSettings(db).fetch,
    ),
    log,
  });
  if (process.argv.includes('--without-merged-into'))
    (analysis as unknown as { mergedInto: () => null }).mergedInto = () => null;
  const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
  const rollback = process.argv.includes('--rollback');
  if (rollback) db.exec('BEGIN');
  const before = new Map<string, { cls: string; nj: string }>();
  for (const r of db
    .prepare(
      `SELECT calibre_uuid u, class, new_json nj FROM proposed_changes
       WHERE stage = 4 AND library_id = ? AND field = 'series' AND state = 'proposed'`,
    )
    .all(LIB) as { u: string; class: string; nj: string }[])
    before.set(r.u, { cls: r.class, nj: r.nj });

  const after = analysis.seriesStateAfterOn(p);
  const open = new Map<string, number | null>();
  for (const [u, v] of before)
    if (v.cls === 'review')
      open.set(u, (JSON.parse(v.nj) as { index?: number | null } | null)?.index ?? null);
  const facts: SeriesBook[] = [];
  for (const [uuid, a] of after) {
    if (!a.name) continue;
    const b = analysis.seriesBook(p, uuid, a);
    if (b) facts.push(b);
  }
  log(`facts ${facts.length}`);
  const by = new Map<string, SeriesBook[]>();
  for (const b of facts) {
    const k = seriesKey(b.name);
    if (k) by.set(k, [...(by.get(k) ?? []), b]);
  }
  if (arg('facts')) {
    // The step's facts of the given books' series (for sdc-explain.ts).
    const want = new Set((arg('ids') ?? '').split(',').filter(Boolean).map(Number));
    const keys = new Set(facts.filter((b) => want.has(b.calibreId)).map((b) => seriesKey(b.name)));
    writeFileSync(arg('facts')!, JSON.stringify(facts.filter((b) => keys.has(seriesKey(b.name)))));
  }
  clearSeriesOrder(db, LIB);
  const changed: string[] = [];
  const disagree: Record<string, unknown>[] = [];
  const rows: SeriesOrderRow[] = [];
  for (const [key, g] of by) {
    const choices = new Map(orderSeries(g).map((c) => [c.uuid, c]));
    // Books whose Amazon and RanobeDB list places disagree (the disagreement measurement).
    if (arg('disagree'))
      for (const b of g) {
        const l = b.lists;
        if (l?.amazon != null && l.ranobedb != null && l.amazon !== l.ranobedb)
          disagree.push({
            id: b.calibreId,
            series: b.name,
            title: b.title,
            now: b.index,
            from: b.indexFrom,
            amazon: l.amazon,
            rdb: l.ranobedb,
            rdbType: l.ranobedbType,
            n: g.length,
            choice: choices.get(b.uuid)?.index,
            via: choices.get(b.uuid)?.from ?? null,
            review: choices.get(b.uuid)?.review ?? null,
          });
      }
    for (const b of g) {
      const c = choices.get(b.uuid);
      const a = after.get(b.uuid)!;
      rows.push({
        calibreUuid: b.uuid,
        calibreId: b.calibreId,
        series: b.name,
        seriesKey: key,
        index: c ? c.index : b.index,
        src: c ? c.from : 'calibre',
        guess: !!c?.guess,
        reason: c?.reason ?? null,
        title: c?.title ?? a.title,
        titleSrc: c?.title !== undefined ? (c.titleFrom ?? null) : null,
        review: c?.review ?? null,
        storeAgrees: !!c?.storeAgrees,
      });
      if (!c) continue;
      if (
        c.index !== b.index ||
        c.title !== undefined ||
        c.review !== undefined ||
        (c.guess && a.proposed) ||
        (open.has(b.uuid) && open.get(b.uuid) !== c.index)
      )
        changed.push(b.uuid);
    }
  }
  writeSeriesOrder(db, LIB, rows);
  if (arg('disagree')) writeFileSync(arg('disagree')!, JSON.stringify(disagree));
  if (process.argv.includes('--all')) {
    changed.length = 0;
    for (const b of facts) changed.push(b.uuid);
  }
  changed.sort();
  log(`order: ${by.size} series, ${changed.length} books to propose again`);
  let n = 0;
  for (const uuid of changed) {
    await analysis.proposeWithAi(p, uuid, storedAiValues(db, `${LIB}:${uuid}`));
    if (++n % 500 === 0) log(`proposed ${n}`);
  }
  const now = new Map<
    string,
    {
      cls: string;
      nj: string;
      rr: string | null;
      id: number;
      from: string | null;
      src: string;
      oj: string | null;
      ev: string | null;
    }
  >();
  for (const r of db
    .prepare(
      `SELECT calibre_uuid u, calibre_id id, class, new_json nj, review_reason rr, source src, old_json oj, evidence_json ev,
         json_extract(evidence_json, '$.seriesOrder.from') AS "from" FROM proposed_changes
       WHERE stage = 4 AND library_id = ? AND field = 'series' AND state = 'proposed'`,
    )
    .all(LIB) as {
    u: string;
    id: number;
    class: string;
    nj: string;
    rr: string | null;
    from: string | null;
    src: string;
    oj: string | null;
    ev: string | null;
  }[])
    now.set(r.u, {
      cls: r.class,
      nj: r.nj,
      rr: r.rr,
      id: r.id,
      from: r.from,
      src: r.src,
      oj: r.oj,
      ev: r.class === 'auto' ? r.ev : null,
    });
  const count = (m: Map<string, { cls: string }>) => {
    const o: Record<string, number> = {};
    for (const v of m.values()) o[v.cls] = (o[v.cls] ?? 0) + 1;
    return o;
  };
  const newAuto = [...now].filter(([u, v]) => v.cls === 'auto' && before.get(u)?.nj !== v.nj);
  const ids = new Set((arg('ids') ?? '').split(',').filter(Boolean).map(Number));
  const report = {
    before: count(before),
    after: count(now),
    changed: changed.length,
    newAuto: newAuto.map(([u, v]) => ({ uuid: u, id: v.id, new: JSON.parse(v.nj) })),
    given: [...now.values()].filter((v) => ids.has(v.id)),
  };
  writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
  if (arg('snapshot'))
    writeFileSync(
      arg('snapshot')!,
      JSON.stringify(
        Object.fromEntries([...now].map(([u, v]) => [u, { ...v, nj: JSON.parse(v.nj) }])),
      ),
    );
  if (rollback) db.exec('ROLLBACK');
  log(
    `before ${JSON.stringify(report.before)} after ${JSON.stringify(report.after)} new auto ${newAuto.length}`,
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
