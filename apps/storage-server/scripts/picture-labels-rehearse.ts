/**
 * Picture books checked page by page (2026-12-24): the hold rehearsed on copies of the live
 * databases. Per library, every open automatic stage-5 change the planner would consider, held or
 * not by the deployed hold (`before`: no checked list) and by the new one (`after`: the list in
 * the file given). Every change whose outcome differs is listed with the book's tags now, what is
 * added and removed. Nothing is asked, fetched or written to Calibre; the copy of cleanup.db gets
 * migration 82 and nothing else (the list is read from the file, in a transaction rolled back).
 *
 *   ts-node -T scripts/picture-labels-rehearse.ts --db <cleanup.db copy> --main <ttsu.db copy>
 *     --list <file of: library uuid label> --out <json>
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { isMangaLibrary } from '../src/cleanup/format-gate';
import { getSettings } from '../src/cleanup/settings';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import { currentAnalysisId } from '../src/cleanup/stages';
import { arrivalMangaBooks } from '../src/cleanup/stage5/arrival-manga';
import {
  addCheckedPictureLabels,
  checkedPictureLabels,
} from '../src/cleanup/stage5/checked-pictures';
import { stage5Holds } from '../src/cleanup/stage5/hold';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
interface Row {
  id: number;
  calibre_id: number;
  calibre_uuid: string;
  old_json: string;
  new_json: string;
  evidence_json: string;
  analysis_id: string;
}

function main() {
  const db = new Database(arg('db')!, { fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  migrateCleanup(db);
  const settings = getSettings(db);
  const rules = {
    folders: settings.move.arrivalMangaFolders,
    maxChars: settings.move.arrivalMangaMaxChars,
  };
  const libs = (
    db.prepare('SELECT DISTINCT library_id AS l FROM proposed_changes WHERE stage = 5').all() as {
      l: string;
    }[]
  ).map((r) => r.l);
  const report: Record<string, unknown> = {};
  db.exec('BEGIN');
  try {
    const listed = addCheckedPictureLabels(db, readFileSync(arg('list')!, 'utf8').split(/\r?\n/));
    console.log('list', JSON.stringify(listed));
    for (const lib of libs) {
      const pauses = listFieldPauses(db, lib, 5);
      const rows = db
        .prepare(
          `SELECT id, calibre_id, calibre_uuid, old_json, new_json, evidence_json, analysis_id
           FROM proposed_changes
           WHERE stage = 5 AND library_id = ? AND field = 'tags' AND state = 'proposed'
             AND class = 'auto'
             AND (analysis_id = ? OR decided_by IS NOT NULL OR analysis_id IN (
               SELECT 'arrivals:' || id FROM calibre_arrival_runs
               WHERE mode = 'on' AND state <> 'failed'))
           ORDER BY calibre_id, id`,
        )
        .all(lib, currentAnalysisId(db, lib, 5)) as Row[];
      const yes = isMangaLibrary(db, lib)
        ? new Set<string>()
        : arrivalMangaBooks(
            db,
            mainDb,
            lib,
            rows.filter((r) => r.new_json.includes('マンガ')).map((r) => r.calibre_uuid),
            rules,
          );
      const checked = isMangaLibrary(db, lib) ? new Map() : checkedPictureLabels(db, lib);
      const before = stage5Holds(db, lib, pauses, settings.tagList, (u) => yes.has(u));
      const after = stage5Holds(
        db,
        lib,
        pauses,
        settings.tagList,
        (u) => yes.has(u),
        (u) => checked.get(u) ?? null,
      );
      const changed: unknown[] = [];
      let heldBefore = 0;
      let heldAfter = 0;
      let toHeld = 0;
      for (const r of rows) {
        const b = before(r.calibre_uuid, r.new_json, r.evidence_json);
        const a = after(r.calibre_uuid, r.new_json, r.evidence_json);
        if (b) heldBefore += 1;
        if (a) heldAfter += 1;
        if (!b && a) toHeld += 1;
        if (a !== b) {
          const ch = JSON.parse(r.new_json) as { add?: string[]; remove?: string[] };
          const ev = JSON.parse(r.evidence_json) as { title?: string };
          changed.push({
            uuid: r.calibre_uuid,
            id: r.calibre_id,
            title: ev.title ?? null,
            analysis: r.analysis_id,
            tags: JSON.parse(r.old_json) as unknown,
            add: ch.add ?? [],
            remove: ch.remove ?? [],
            checked: checked.get(r.calibre_uuid) ?? null,
            before: b ? 'held' : 'written',
            after: a ? 'held' : 'written',
          });
        }
      }
      console.log(
        `${lib}: open ${rows.length}, held before ${heldBefore}, held after ${heldAfter}, ` +
          `held -> written ${changed.length - toHeld}, written -> held ${toHeld}, ` +
          `listed ${checked.size}`,
      );
      report[lib] = { open: rows.length, heldBefore, heldAfter, toHeld, changed };
    }
  } finally {
    db.exec('ROLLBACK');
  }
  writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
  db.close();
  mainDb.close();
}
main();
