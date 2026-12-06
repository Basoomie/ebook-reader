/**
 * Manga books without a format tag (2026-12-06): the fix rehearsed on a working copy of the live
 * cleanup.db, rolled back at the end. Per library:
 *   1. every stage-5 change the planner would consider (the library's analysis and every earlier
 *      On arrivals run's), held by the deployed rule (heldByGroup, the field `tags`) and by the new
 *      one (stage5/hold.ts); the changes the new rule frees, each listed;
 *   2. the held arrivals runs' changes proposed again (arrivals/run.ts heldRuns5 + repropose),
 *      each listed with the book's tags now;
 *   3. the library's own stage-5 propose phase run again (as a rules change would): it must leave
 *      every open arrivals change alone.
 * Nothing is asked, fetched or written to Calibre.
 *
 *   node scripts/s5-hold-rehearse.js --db <copy> --main <ttsu.db copy> --cache <dir with calibre/>
 *     --out <report.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { ArrivalStage5 } from '../src/cleanup/arrivals/stage5-pass';
import { heldRuns5 } from '../src/cleanup/arrivals/run';
import { heldByGroup } from '../src/cleanup/format-gate';
import { getSettings } from '../src/cleanup/settings';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import { currentAnalysisId, getStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { stage5Holds, stage5LabelKinds } from '../src/cleanup/stage5/hold';
import { Stage5 } from '../src/cleanup/stage5/step';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const LIBS = ['d14fd244-7ce4-4406-8e72-96f0477e1091', '6efee4ba-c851-4f7b-9804-998f52a5d024'];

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
  const kinds = stage5LabelKinds(settings.tagList);
  const kindOf = (l: string) => kinds.get(l.toLowerCase()) ?? 'unknown';
  const report: Record<string, unknown> = {};
  db.exec('BEGIN');
  try {
    for (const LIB of LIBS) {
      log(`library ${LIB}`);
      const pauses = listFieldPauses(db, LIB, 5);
      const oldHeld = heldByGroup(db, LIB, pauses);
      const newHeld = stage5Holds(db, LIB, pauses, settings.tagList);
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
      const describe = (r: Row) => {
        const ch = JSON.parse(r.new_json) as { add: string[]; remove: string[] };
        const ev = JSON.parse(r.evidence_json) as { title?: string; format?: string | null };
        return {
          id: r.calibre_id,
          title: ev.title ?? null,
          analysis: r.analysis_id,
          format: ev.format ?? null,
          tags: JSON.parse(r.old_json) as string[],
          add: ch.add.map((l) => `${l} (${kindOf(l)})`),
          remove: ch.remove,
          oldHeld: oldHeld(r.calibre_uuid, 'tags'),
          newHeld: newHeld(r.calibre_uuid, r.new_json, r.evidence_json),
        };
      };
      const before = open().map(describe);
      log(`  open before: ${before.length}`);

      // 2. The held arrivals runs' changes proposed again, through the real code.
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
      const afterRedo = open().map(describe);
      const arrivalsOpen = afterRedo.filter((x) => x.analysis.startsWith('arrivals:'));

      // 3. The library's own stage-5 propose phase again: open arrivals changes must survive.
      const stage4Ai = new Stage4Ai({ db, libraryId: LIB, runner, analysis, log });
      const s5 = new Stage5({ db, libraryId: LIB, runner, analysis, stage4Ai, log });
      const p4 = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
      const p5 = getStage(db, LIB, 5).progress as unknown as Record<string, unknown>;
      p5.cursor = 0;
      p5.counts = undefined;
      p5.proposed = 0;
      const step = (
        s5 as unknown as {
          proposeStep: (
            a: Stage4Progress,
            b: unknown,
            c: () => boolean,
          ) => Promise<{ finished: boolean }>;
        }
      ).proposeStep.bind(s5);
      for (;;) {
        const r = await step(p4, p5, () => false);
        if (r.finished) break;
      }
      const counts = p5.counts as Record<string, unknown>;
      const final = open().map(describe);
      const finalArrivals = final.filter((x) => x.analysis.startsWith('arrivals:'));
      const lost = arrivalsOpen.filter(
        (a) => !finalArrivals.some((f) => f.id === a.id && f.analysis === a.analysis),
      );
      // The library's own changes before and after its rerun (only the arrivals' books may differ).
      const libKey = (xs: ReturnType<typeof describe>[]) =>
        new Map(
          xs
            .filter((x) => !x.analysis.startsWith('arrivals:'))
            .map((x) => [x.id, JSON.stringify([x.add, x.remove])]),
        );
      const lb = libKey(before);
      const la = libKey(final);
      const arrivalIds = new Set(arrivalsOpen.map((x) => x.id));
      const libDiff = [...new Set([...lb.keys(), ...la.keys()])]
        .filter((id) => lb.get(id) !== la.get(id))
        .map((id) => ({
          id,
          arrivalsBook: arrivalIds.has(id),
          before: lb.get(id) ?? null,
          after: la.get(id) ?? null,
        }));
      const writable = (xs: ReturnType<typeof describe>[]) => xs.filter((x) => !x.newHeld);
      const freedBefore = before.filter((x) => x.oldHeld && !x.newHeld);
      report[LIB] = {
        pauses: pauses.map((p) => `${p.field}:${p.reason}`),
        before: { open: before.length, oldWritable: before.filter((x) => !x.oldHeld).length },
        freedBefore: freedBefore.length,
        redo,
        arrivalsOpenAfterRedo: arrivalsOpen.length,
        libraryRerun: { arrivalsSkipped: counts.arrivals ?? 0, inBatch: counts.inBatch },
        arrivalsLostInRerun: lost.length,
        libraryChangesDiffer: libDiff.length,
        libraryChangesDifferNotArrivals: libDiff.filter((x) => !x.arrivalsBook),
        final: {
          open: final.length,
          writableNew: writable(final).length,
          writableOld: final.filter((x) => !x.oldHeld).length,
          heldNew: final.filter((x) => x.newHeld).length,
        },
        // Every change the deploy would let through that the deployed code held: each checked.
        freed: final.filter((x) => x.oldHeld && !x.newHeld),
        stillHeld: final.filter((x) => x.newHeld),
      };
      log(
        `  ${JSON.stringify({ ...(report[LIB] as object), freed: undefined, stillHeld: undefined })}`,
      );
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
