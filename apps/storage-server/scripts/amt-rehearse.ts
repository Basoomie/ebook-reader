/**
 * New arrivals' manga outside the manga library, A1 (2026-12-08): the fix rehearsed on one-step
 * copies of the live databases, rolled back at the end. Per library:
 *   1. every open stage-5 change the planner would consider (the library's analysis and every
 *      earlier On arrivals run's), held or not by the deployed rule (マンガ alone for a book the
 *      three facts of arrival-manga.ts call manga) — `before`;
 *   2. the held arrivals runs' changes proposed again (heldRuns5 at S5_REDO_VERSION 2, the
 *      library's automatic format where the run's is gone) — through the real code;
 *   3. the open changes again, held or not by A1 (hold.ts: as a book of the manga library) —
 *      `after`. Every book whose change or outcome differs is listed.
 * Nothing is asked, fetched or written to Calibre.
 *
 *   node amt-rehearse.cjs --db <copy> --main <ttsu.db copy> --cache <dir with calibre/> --out <json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { ArrivalStage5 } from '../src/cleanup/arrivals/stage5-pass';
import { heldRuns5 } from '../src/cleanup/arrivals/run';
import { getSettings } from '../src/cleanup/settings';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import { currentAnalysisId } from '../src/cleanup/stages';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { arrivalMangaBooks } from '../src/cleanup/stage5/arrival-manga';
import { stage5Holds, stage5LabelKinds } from '../src/cleanup/stage5/hold';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const LIBS = [
  '6efee4ba-c851-4f7b-9804-998f52a5d024',
  'd14fd244-7ce4-4406-8e72-96f0477e1091',
  'a1727eb4-890c-4bfe-9cbd-1901e2a021b2',
];
const MANGA = 'マンガ';

interface Row {
  id: number;
  calibre_id: number;
  calibre_uuid: string;
  old_json: string;
  new_json: string;
  evidence_json: string;
  analysis_id: string;
}

async function main() {
  const db = new Database(arg('db')!, { fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const settings = getSettings(db);
  const rules = {
    folders: settings.move.arrivalMangaFolders,
    maxChars: settings.move.arrivalMangaMaxChars,
  };
  const kinds = stage5LabelKinds(settings.tagList);
  const kindOf = (l: string) => kinds.get(l.toLowerCase()) ?? 'unknown';
  const report: Record<string, unknown> = {};
  db.exec('BEGIN');
  try {
    for (const LIB of LIBS) {
      log(`library ${LIB}`);
      const pauses = listFieldPauses(db, LIB, 5);
      const open = () =>
        db
          .prepare(
            `SELECT id, calibre_id, calibre_uuid, old_json, new_json, evidence_json, analysis_id
             FROM proposed_changes
             WHERE stage = 5 AND library_id = ? AND field = 'tags' AND state = 'proposed' AND class = 'auto'
               AND (analysis_id = ? OR analysis_id IN (
                 SELECT 'arrivals:' || id FROM calibre_arrival_runs WHERE mode = 'on' AND state <> 'failed'))
             ORDER BY calibre_id`,
          )
          .all(LIB, currentAnalysisId(db, LIB, 5)) as Row[];
      const facts = (rows: Row[]) =>
        arrivalMangaBooks(
          db,
          mainDb,
          LIB,
          rows.filter((r) => r.new_json.includes(MANGA)).map((r) => r.calibre_uuid),
          rules,
        );
      // The deployed rule: マンガ alone for a book the three facts call manga.
      const deployedHold = (rows: Row[]) => {
        const yes = facts(rows);
        const only = new Set(
          rows
            .filter((r) => {
              const add = (JSON.parse(r.new_json) as { add?: string[] }).add ?? [];
              return add.length > 0 && add.every((l) => l === MANGA);
            })
            .map((r) => r.calibre_uuid),
        );
        return stage5Holds(db, LIB, pauses, settings.tagList, (u) => yes.has(u) && only.has(u));
      };
      const a1Hold = (rows: Row[]) => {
        const yes = facts(rows);
        return stage5Holds(db, LIB, pauses, settings.tagList, (u) => yes.has(u));
      };
      const describe = (r: Row, held: boolean) => {
        const ch = JSON.parse(r.new_json) as { add: string[]; remove: string[] };
        const ev = JSON.parse(r.evidence_json) as { title?: string; format?: string | null };
        return {
          uuid: r.calibre_uuid,
          id: r.calibre_id,
          title: ev.title ?? null,
          analysis: r.analysis_id,
          format: ev.format ?? null,
          tags: JSON.parse(r.old_json) as string[],
          add: ch.add.map((l) => `${l} (${kindOf(l)})`),
          remove: ch.remove,
          held,
        };
      };
      const b = open();
      const bh = deployedHold(b);
      const before = new Map(
        b.map((r) => [
          r.calibre_uuid,
          describe(r, bh(r.calibre_uuid, r.new_json, r.evidence_json)),
        ]),
      );
      log(`  open before: ${before.size}`);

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
      const s5a = new ArrivalStage5({ db, runner, analysis });
      const redo: { run: number; books: number; proposed: number }[] = [];
      for (const r of heldRuns5(db, LIB, -1)) {
        const k = r.uuids.length ? s5a.repropose(r.view, r.uuids) : 0;
        r.done();
        redo.push({ run: r.runId, books: r.uuids.length, proposed: k });
      }
      log(`  reproposed: ${JSON.stringify(redo)}`);

      const a = open();
      const ah = a1Hold(a);
      const after = new Map(
        a.map((r) => [
          r.calibre_uuid,
          describe(r, ah(r.calibre_uuid, r.new_json, r.evidence_json)),
        ]),
      );
      const outcome = (x: ReturnType<typeof describe> | undefined) =>
        x ? (x.held ? 'held' : 'written') : 'none';
      const diff: unknown[] = [];
      const tally: Record<string, number> = {};
      for (const u of new Set([...before.keys(), ...after.keys()])) {
        const x = before.get(u);
        const y = after.get(u);
        const k = `${outcome(x)} -> ${outcome(y)}`;
        tally[k] = (tally[k] ?? 0) + 1;
        const same =
          x && y && JSON.stringify([x.add, x.remove]) === JSON.stringify([y.add, y.remove]);
        if (outcome(x) !== outcome(y) || !same)
          diff.push({ change: k, same: !!same, before: x ?? null, after: y ?? null });
      }
      report[LIB] = {
        pauses: pauses.map((p) => `${p.field}:${p.reason}`),
        redo,
        open: { before: before.size, after: after.size },
        tally,
        written: {
          before: [...before.values()].filter((x) => !x.held).length,
          after: [...after.values()].filter((x) => !x.held).length,
        },
        diff,
      };
      log(`  ${JSON.stringify({ ...(report[LIB] as object), diff: diff.length })}`);
    }
  } finally {
    db.exec('ROLLBACK');
  }
  writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
  log('REHEARSE END');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
