/**
 * Shared store ids: what stage 4's guard holds back (`heldElsewhere`), on working copies, read
 * only. For every book with stage-4 answers, each id its own evidence gives that Calibre lacks:
 * whether another book of the library holds it, and whether the guard lets it through (the two
 * are one book) or holds it (they are not). Prints the counts by key and examples.
 *
 *   npx ts-node --transpile-only scripts/shared-ids-guard-measure.ts --db <copy/cleanup.db>
 *     --main <copy/ttsu.db> --cache <folder holding calibre/<library>.db> --out <report.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import type { FetchQueue } from '../src/cleanup/stage4/queue';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const LIB = arg('library') ?? '6efee4ba-c851-4f7b-9804-998f52a5d024';
const db = new Database(arg('db')!, { readonly: true, fileMustExist: true });
const main = new Database(arg('main')!, { readonly: true, fileMustExist: true });
const a = new Stage4Analysis({
  libraryId: LIB,
  cleanup: db,
  main,
  calibreDir: '',
  cacheDir: path.resolve(arg('cache')!),
  dbDir: null,
  queue: {} as FetchQueue,
});
async function run(): Promise<void> {
  await a.prepareSharedIds(LIB);
  const uuids = (
    db
      .prepare(`SELECT calibre_uuid FROM stage4_books WHERE library_id = ? AND state = 'proposed'`)
      .all(LIB) as { calibre_uuid: string }[]
  ).map((r) => r.calibre_uuid);
  const counts: Record<string, { free: number; same: number; held: number }> = {};
  const ex: unknown[] = [];
  for (const u of uuids) {
    const b = a.sidBook(LIB, u);
    const ids = a.snapshotBook(LIB, u)?.identifiers ?? {};
    if (!b) continue;
    const held = a.heldElsewhere(LIB, u);
    for (const [k, vals] of Object.entries(b.evidence))
      for (const v of vals ?? []) {
        if (ids[k]) continue;
        const c = (counts[k] ??= { free: 0, same: 0, held: 0 });
        const others = a.holdersOf(LIB, k, v).filter((x) => x !== u);
        if (!others.length) c.free++;
        else if (held(k, v)) {
          c.held++;
          if (ex.length < 40)
            ex.push({
              key: k,
              value: v,
              book: `${b.calibreId} ${b.titles[0]} (${b.series} ${b.index})`,
              others: others.map((o) => {
                const ob = a.sidBook(LIB, o);
                return ob ? `${ob.calibreId} ${ob.titles[0]} (${ob.series} ${ob.index})` : o;
              }),
            });
        } else c.same++;
      }
  }
  console.log(JSON.stringify(counts, null, 1));
  writeFileSync(arg('out')!, JSON.stringify({ counts, ex }, null, 1));
}
void run();
