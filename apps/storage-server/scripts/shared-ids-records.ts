/**
 * Shared store ids: the lookup groups decided with real records (fetched once into a folder as
 * `<key>-<value>.txt`, the status on the first line), on working copies, read only. Prints each
 * group's decision with the books and the record, for labeling.
 *
 *   npx ts-node --transpile-only scripts/shared-ids-records.ts --db <copy/cleanup.db>
 *     --main <copy/ttsu.db> --cache <folder holding calibre/<library>.db> --rec <folder>
 *     --out <report.json>
 */
import Database from 'better-sqlite3';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import type { FetchQueue } from '../src/cleanup/stage4/queue';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { recordTitles } from '../src/cleanup/shared-ids/records';
import { LOOKUP_SITE, decideGroup, type SidBook } from '../src/cleanup/shared-ids/rules';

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
const rec = arg('rec')!;
const sample = JSON.parse(readFileSync(path.join(rec, 'sample.json'), 'utf8')) as {
  k: string;
  v: string;
  books: { uuid: string }[];
}[];
const pair = a.textPair(LIB);
const elsewhere = a.sidElsewhere(LIB);
const out: unknown[] = [];
const counts: Record<string, number> = {};
for (const g of sample) {
  const f = path.join(rec, `${g.k}-${g.v.replace(/[^\w-]/g, '_')}.txt`);
  if (!existsSync(f)) continue;
  const raw = readFileSync(f, 'utf8');
  const nl = raw.indexOf('\n');
  const status = raw.slice(0, nl);
  const body = raw.slice(nl + 1);
  const site = LOOKUP_SITE[g.k as keyof typeof LOOKUP_SITE]!;
  const record = status === '404' || status === '410' ? [] : recordTitles(site, body);
  const books = g.books
    .map((b) => a.sidBook(LIB, b.uuid))
    .filter((b): b is SidBook => !!b)
    // --record-only: what the record alone says (the books' own evidence set aside).
    .map((b) => (arg('record-only') ? { ...b, evidence: {}, printedIsbns: [] } : b));
  const d =
    record === null
      ? { kind: 'review', why: 'Its record could not be read' }
      : decideGroup(g.k, g.v, books, pair, record, elsewhere, site !== 'googlebooks');
  const o =
    d.kind === 'settled' ? `settled ${d.how}` : d.kind === 'review' ? `review: ${d.why}` : d.kind;
  counts[`${g.k} ${o}`] = (counts[`${g.k} ${o}`] ?? 0) + 1;
  out.push({
    key: g.k,
    value: g.v,
    status,
    record,
    decision: d,
    stored: (g as { decision?: unknown }).decision,
    books: books.map((b) => ({
      uuid: b.uuid,
      calibreId: b.calibreId,
      titles: b.titles,
      series: b.series,
      index: b.index,
    })),
    elsewhere:
      d.kind === 'settled' && d.elsewhere
        ? d.elsewhere.map((u) => {
            const b = a.sidBook(LIB, u);
            return b ? `${b.calibreId} ${b.titles[0]} (${b.series} ${b.index})` : u;
          })
        : undefined,
  });
}
console.log(JSON.stringify(counts, null, 1));
writeFileSync(arg('out')!, JSON.stringify(out, null, 1));
