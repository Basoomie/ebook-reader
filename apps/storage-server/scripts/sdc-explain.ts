/**
 * The series step for one book's series, explained (read only): every book's facts as the step
 * reads them and the step's choice. From facts saved by series-order-run.ts --facts.
 *
 *   npx ts-node --transpile-only scripts/sdc-explain.ts <facts.json> <calibre id> [...]
 */
import { readFileSync } from 'fs';
import { orderSeries, printedNumber, type SeriesBook } from '../src/cleanup/stage4/series-order';
import { seriesKey } from '../src/cleanup/stage4/series-spelling';

const facts = JSON.parse(readFileSync(process.argv[2], 'utf8')) as SeriesBook[];
for (const id of process.argv.slice(3).map(Number)) {
  const b0 = facts.find((b) => b.calibreId === id);
  if (!b0) {
    console.log(`${id}: not in the facts`);
    continue;
  }
  const g = facts.filter((b) => seriesKey(b.name) === seriesKey(b0.name));
  const ch = new Map(orderSeries(g).map((c) => [c.uuid, c]));
  console.log(`== ${b0.name} (${g.length} books)`);
  for (const b of [...g].sort((a, c) => (a.index ?? 0) - (c.index ?? 0))) {
    const c = ch.get(b.uuid);
    console.log(
      `${b.calibreId === id ? '>>' : '  '} ${b.calibreId} ${b.title} | own0 ${b.own[0] ?? '-'} | kind ${b.kind} | now ${b.index} (${b.indexFrom}) | printed ${printedNumber(b.own[0] ?? b.title, b.name)} | date ${b.date} | lists ${JSON.stringify(b.lists ?? null)} | -> ${c ? `${c.index} ${c.from}${c.guess ? ' GUESS' : ''}${c.review ? ' REVIEW ' + c.review : ''}` : '-'}`,
    );
    if (b.calibreId === id) {
      console.log(`     records: ${b.records.slice(0, 3).join(' / ')}`);
      console.log(`     storeSeries: ${b.storeSeries.join(' / ')}`);
      console.log(
        `     pool: ${b.pool
          .slice(0, 12)
          .map(
            (e) =>
              `${e.from}:${e.title}${e.order != null ? '@' + e.order + (e.type ? '/' + e.type : '') : ''}`,
          )
          .join(' | ')}`,
      );
    }
  }
}
