/**
 * Shared store ids (shared-ids/rules.ts), measured on working copies, read only: every value two
 * or more Calibre books of the library hold, decided from the books' own evidence; counts by key
 * and outcome, and examples of each.
 *
 *   npx ts-node --transpile-only scripts/shared-ids-measure.ts --db <copy/cleanup.db>
 *     --main <copy/ttsu.db> --cache <folder holding calibre/<library>.db> --out <report.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import type { FetchQueue } from '../src/cleanup/stage4/queue';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { decideGroup, type SidBook } from '../src/cleanup/shared-ids/rules';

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
const t0 = Date.now();
const groups = main
  .prepare(
    `SELECT bi.type AS k, bi.value AS v, group_concat(bs.calibre_uuid, ',') AS us, COUNT(*) AS n
     FROM book_identifiers bi JOIN book_sources bs ON bs.book_id = bi.book_id
     WHERE bs.kind = 'calibre' AND bs.library_id = ? AND bs.missing_at IS NULL
     GROUP BY bi.type, bi.value HAVING COUNT(*) > 1`,
  )
  .all(LIB) as { k: string; v: string; us: string; n: number }[];
console.log(`groups ${groups.length} (${Date.now() - t0} ms)`);
const sameText = a.textPair(LIB);
const cache = new Map<string, SidBook | null>();
const book = (u: string) => {
  if (!cache.has(u)) cache.set(u, a.sidBook(LIB, u));
  return cache.get(u)!;
};
const res: Record<string, Record<string, number>> = {};
const lookups: {
  k: string;
  v: string;
  books: { uuid: string; calibreId: number; titles: string[] }[];
}[] = [];
const ex: Record<string, unknown[]> = {};
const allOut: { k: string; v: string; o: string; lose: string[] }[] = [];
for (const g of groups) {
  const bs = g.us
    .split(',')
    .map(book)
    .filter((b): b is SidBook => !!b);
  const d = decideGroup(g.k, g.v, bs, sameText);
  const o =
    d.kind === 'review' ? `review: ${d.why}` : d.kind === 'settled' ? `settled ${d.how}` : d.kind;
  (res[g.k] ??= {})[o] = (res[g.k][o] ?? 0) + 1;
  allOut.push({ k: g.k, v: g.v, o, lose: d.kind === 'settled' ? d.lose : [] });
  if (d.kind === 'lookup' || (d.kind === 'settled' && arg('settled-too')))
    lookups.push({
      k: g.k,
      v: g.v,
      books: bs.map((b) => ({ uuid: b.uuid, calibreId: b.calibreId, titles: b.titles })),
      decision: d,
    } as never);
  const e = (ex[`${g.k} ${o}`] ??= []);
  if (e.length < 8)
    e.push({
      v: g.v,
      books: bs.map(
        (b) =>
          `${b.calibreId} ${b.titles[0]} | ev ${JSON.stringify(b.evidence[g.k] ?? [])}${g.k === 'isbn' ? ' printed ' + b.printedIsbns.join(',') : ''}`,
      ),
      decision: d,
    });
}
console.log(`decided (${Date.now() - t0} ms)`);
for (const [k, r] of Object.entries(res)) console.log(k, JSON.stringify(r));
writeFileSync(arg('out')!, JSON.stringify({ res, ex }, null, 1));
if (arg('all-out')) writeFileSync(arg('all-out')!, JSON.stringify(allOut));
if (arg('lookups')) writeFileSync(arg('lookups')!, JSON.stringify(lookups));
