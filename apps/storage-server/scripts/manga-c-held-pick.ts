/**
 * Manga part C held books, plan G: the BOOK☆WALKER pick from stored searches, before and after
 * (read only). Takes a folder of `<unit>-search.html` answers (copied from the NAS's fetch cache)
 * and a JSON of the units' names (`[{ id, names, query, native }]`, from identify_json).
 *
 *   npx vite-node scripts/manga-c-held-pick.ts <dumps dir> <units.json>
 */
import fs from 'fs';
import path from 'path';
import { bookEditions, parseBwKinds, pickRecord } from '../src/cleanup/arrivals/identify-pictures';
import { parseBwList } from '../src/cleanup/stage4/parse';
import type { Names } from '../src/cleanup/arrivals/identify-names';

const [dir, unitsFile] = process.argv.slice(2);
const units = JSON.parse(fs.readFileSync(unitsFile, 'utf8')) as {
  id: number;
  names: Names;
  query: string;
  native: string | null;
}[];
for (const u of units) {
  const file = path.join(dir, `${u.id}-search.html`);
  if (!fs.existsSync(file)) continue;
  const body = fs.readFileSync(file);
  const base = u.native && !u.names.japanese ? u.native : u.names.title;
  const list = parseBwList(body);
  const before = pickRecord(u.query, list, false, base, bookEditions(u.names));
  const after = pickRecord(
    u.query,
    list,
    false,
    base,
    bookEditions(u.names),
    parseBwKinds(body),
    u.names.japanese ? [] : [u.names.title],
  );
  console.log(
    `${u.id}\t${u.query}\n   before: ${before ? `${before[1]} ${before[0]}` : '-'}\n   after:  ${after ? `${after[1]} ${after[0]}` : '-'}`,
  );
}
