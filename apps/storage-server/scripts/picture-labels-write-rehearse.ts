/**
 * The labels-only write (2026-12-24) rehearsed on copies of the live databases: the real planner
 * (`plan(lib, { checkedLabelsOnly: true })`) on a copy of cleanup.db, ttsu.db and the server's
 * own copy of the Calibre library (`<cache>/calibre/<library id>.db`). Lists what the batch would
 * write, book by book, and every stage-5 proposal of the library that is not in the batch and
 * changed in any way (there must be none). Nothing is sent to Calibre; everything done to the
 * copy of cleanup.db is rolled back at the end.
 *
 *   ts-node -T scripts/picture-labels-write-rehearse.ts --db <cleanup.db copy> --main <ttsu.db copy>
 *     --cache <folder holding calibre/<library id>.db> --library <id> --out <json> [--list <file>]
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import os from 'os';
import { BatchService } from '../src/cleanup/batches';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { currentAnalysisId } from '../src/cleanup/stages';
import {
  addCheckedPictureLabels,
  openCheckedLabelChanges,
} from '../src/cleanup/stage5/checked-pictures';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const db = new Database(arg('db')!);
  const main = new Database(arg('main')!, { readonly: true });
  const lib = arg('library')!;
  migrateCleanup(db);
  db.exec('BEGIN');
  try {
    if (arg('list')) {
      const res = addCheckedPictureLabels(db, readFileSync(arg('list')!, 'utf8').split(/\r?\n/));
      console.log('list', JSON.stringify(res));
    }
    const analysis = currentAnalysisId(db, lib, 5);
    const t0 = process.hrtime.bigint();
    const open = openCheckedLabelChanges(db, lib, analysis);
    const countMs = Number(process.hrtime.bigint() - t0) / 1e6;
    const again: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t = process.hrtime.bigint();
      openCheckedLabelChanges(db, lib, analysis);
      again.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    again.sort((x, y) => x - y);
    console.log(
      `count: first ${countMs.toFixed(1)} ms, then median ${again[10].toFixed(1)} ms, worst ${again[19].toFixed(1)} ms of 20`,
    );
    const all = () =>
      new Map(
        (
          db
            .prepare(
              `SELECT id, stage, calibre_uuid, field, class, state, review_reason, new_json, decided_by, updated_at
               FROM proposed_changes WHERE library_id = ? AND state IN ('proposed', 'queued', 'skipped')
                 AND stage IN (4, 5)`,
            )
            .all(lib) as { id: number }[]
        ).map((r) => [r.id, JSON.stringify(r)]),
      );
    const before = all();
    const stagesBefore = JSON.stringify(db.prepare('SELECT * FROM stages').all());
    const pausesBefore = JSON.stringify(db.prepare('SELECT * FROM stage_field_pauses').all());
    const batches = new BatchService({
      cleanup: db,
      main,
      calibreDir: os.tmpdir(),
      cacheDir: arg('cache')!,
    });
    const t1 = process.hrtime.bigint();
    const { batch, reason } = await batches.stage5.plan(lib, { checkedLabelsOnly: true });
    const planMs = Number(process.hrtime.bigint() - t1) / 1e6;
    const after = all();
    const inBatch = batch
      ? (db
          .prepare(
            `SELECT p.id, p.calibre_id, p.calibre_uuid, p.field, p.old_json, p.new_json, p.evidence_json,
                    p.analysis_id, c.label
             FROM batch_items i JOIN proposed_changes p ON p.id = i.change_id
             LEFT JOIN checked_picture_labels c ON c.library_id = p.library_id AND c.calibre_uuid = p.calibre_uuid
             WHERE i.batch_id = ? ORDER BY p.calibre_id, p.id`,
          )
          .all(batch.id) as {
          id: number;
          calibre_id: number;
          calibre_uuid: string;
          field: string;
          old_json: string;
          new_json: string;
          evidence_json: string;
          analysis_id: string;
          label: string | null;
        }[])
      : [];
    const ids = new Set(inBatch.map((r) => r.id));
    const others: unknown[] = [];
    for (const [id, was] of before)
      if (!ids.has(id) && after.get(id) !== was)
        others.push({
          id,
          was: JSON.parse(was),
          now: after.get(id) ? JSON.parse(after.get(id)!) : null,
        });
    for (const [id, now] of after)
      if (!ids.has(id) && !before.has(id)) others.push({ id, was: null, now: JSON.parse(now) });
    const report = {
      library: lib,
      analysis,
      openBefore: open,
      openAfter: openCheckedLabelChanges(db, lib, analysis),
      countMs,
      planMs,
      reason,
      batch: batch ? { id: batch.id, stage: batch.stage, kind: batch.kind } : null,
      stagesChanged: stagesBefore !== JSON.stringify(db.prepare('SELECT * FROM stages').all()),
      pausesChanged:
        pausesBefore !== JSON.stringify(db.prepare('SELECT * FROM stage_field_pauses').all()),
      otherProposalsChanged: others,
      writes: inBatch.map((r) => ({
        calibreId: r.calibre_id,
        uuid: r.calibre_uuid,
        field: r.field,
        listed: r.label,
        title: (JSON.parse(r.evidence_json) as { title?: string }).title ?? null,
        old: JSON.parse(r.old_json) as unknown,
        new: JSON.parse(r.new_json) as unknown,
        analysis: r.analysis_id,
      })),
    };
    writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
    console.log(
      `open before ${open} (counted in ${countMs.toFixed(1)} ms), plan ${planMs.toFixed(0)} ms, batch ${batch ? batch.id : 'none'} (${reason ?? 'no reason'}), changes in it ${inBatch.length}, fields ${[...new Set(inBatch.map((r) => r.field))].join(',')}, not listed ${inBatch.filter((r) => !r.label).length}, other proposals changed ${others.length}, stages changed ${report.stagesChanged}, pauses changed ${report.pausesChanged}, open after ${report.openAfter}`,
    );
  } finally {
    db.exec('ROLLBACK');
    db.close();
    main.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
