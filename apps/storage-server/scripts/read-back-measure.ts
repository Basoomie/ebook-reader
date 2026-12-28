/**
 * The daily runs' "Read back what was written" over every past run's writes (read only): what
 * `readBack` says of them against the reader's present copies of Calibre's metadata.db.
 * Usage: node read-back-measure.cjs <cleanup.db> <cache dir>
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import { snapshotFile } from '../src/calibre/indexer';
import { readBack, type WrittenChange } from '../src/cleanup/arrivals/read-back';
import { readStage2SnapshotAsync } from '../src/cleanup/stage2-snapshot';
import { readStage4ExtrasAsync } from '../src/cleanup/stage4/snapshot4';

async function main() {
  const [dbFile, cacheDir] = process.argv.slice(2);
  const db = new Database(dbFile, { readonly: true, fileMustExist: true });
  const libs = db
    .prepare('SELECT DISTINCT library_id FROM calibre_arrival_runs WHERE library_id IS NOT NULL')
    .pluck()
    .all() as string[];
  for (const lib of libs) {
    const file = snapshotFile(cacheDir, lib);
    if (!fs.existsSync(file)) continue;
    const rows = db
      .prepare(
        `SELECT id, calibre_id, calibre_uuid, field, new_json, updated_at, analysis_id FROM proposed_changes
         WHERE stage IN (2, 4, 5) AND library_id = ? AND state = 'applied' AND analysis_id LIKE 'arrivals:%'
           AND EXISTS (SELECT 1 FROM field_undo u WHERE u.change_id = proposed_changes.id
                       AND u.library_id = proposed_changes.library_id)`,
      )
      .all(lib) as (WrittenChange & { analysis_id: string })[];
    const t = Date.now();
    const all = await readBack(db, lib, file, rows);
    console.log(
      `\n== ${lib}: ${rows.length} written, ${all.fields} compared, ${all.same} as written, ${all.differ.length} differ (${Date.now() - t} ms), ${new Set(rows.map((r) => r.analysis_id)).size} runs`,
    );
    const by: Record<string, { written: number; differ: number }> = {};
    for (const r of rows) (by[r.field] ??= { written: 0, differ: 0 }).written++;
    for (const d of all.differ) by[d.field].differ++;
    console.log(JSON.stringify(by));
    const books = new Map(
      [...(await readStage2SnapshotAsync(file)).books.values()].map((b) => [b.uuid, b]),
    );
    const extras = await readStage4ExtrasAsync(file);
    let gone = 0;
    const seen: Record<string, number> = {};
    for (const d of all.differ) {
      const uuid = rows.find(
        (r) => r.calibre_id === d.calibreId && r.field === d.field,
      )!.calibre_uuid;
      const b = books.get(uuid);
      if (!b) {
        gone++;
        continue;
      }
      seen[d.field] = (seen[d.field] ?? 0) + 1;
      if (seen[d.field] > 12) continue;
      const w = rows.filter((r) => r.calibre_id === d.calibreId && r.field === d.field);
      const now: Record<string, unknown> = { ...b, ...extras.get(b.calibreId) };
      const key =
        {
          illustrator: 'illustrators',
          description: 'comments',
          author_sort: 'authorSort',
          cover: 'hasCover',
        }[d.field] ?? d.field;
      const v = d.field === 'series' ? [now.series, now.seriesIndex] : now[key];
      console.log(
        `${d.field} #${d.calibreId} ${w.map((r) => r.analysis_id + ' ' + new Date(r.updated_at).toISOString() + ' wrote ' + r.new_json.slice(0, 260)).join(' | ')}\n   now ${JSON.stringify(v)?.slice(0, 260)}  modified ${b.lastModified}`,
      );
    }
    console.log(
      `books no longer in Calibre: ${gone} values; still there and different: ${JSON.stringify(seen)}`,
    );
  }
}
void main();
