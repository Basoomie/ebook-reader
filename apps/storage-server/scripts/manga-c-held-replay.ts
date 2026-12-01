/**
 * Manga part C held books, stop 1: the BOOK☆WALKER pick of every converted book replayed from its
 * stored answers, with main's rules and this branch's (read only, nothing asked). For each book:
 * the search's pick both ways, and where the old pick's series list is stored, the volume picked
 * from it both ways. Identified books whose pick changes are listed first: each must be checked
 * (the 334 added and the identified ones are the labeled set, checked by eye at stop 2 and 3).
 *
 *   npx vite-node scripts/manga-c-held-replay.ts <dir of units.json and <unit>-<search|series>.br>
 *
 * Needs `src/cleanup/arrivals/identify-pictures.main.ts` (and identify-names.main.ts): main's
 * files, copied there for this run only (git show origin/main:…), never committed.
 */
import fs from 'fs';
import path from 'path';
import { brotliDecompressSync } from 'zlib';
import * as now from '../src/cleanup/arrivals/identify-pictures';
import * as main from '../src/cleanup/arrivals/identify-pictures.main';
import { parseBwList } from '../src/cleanup/stage4/parse';
import type { Names } from '../src/cleanup/arrivals/identify-names';

const dir = process.argv[2];
const units = JSON.parse(fs.readFileSync(path.join(dir, 'units.json'), 'utf8')) as {
  id: number;
  outcome: string | null;
  names: Names;
  query: string | null;
  native: string | null;
  held: string | null;
  how: string | null;
  pick: string | null;
  title: string | null;
}[];
const read = (id: number, k: string) => {
  const f = path.join(dir, `${id}-${k}.br`);
  return fs.existsSync(f) ? brotliDecompressSync(fs.readFileSync(f)) : null;
};
const show = (c: [string, string] | null) =>
  c ? `${c[1]}  ${c[0].replace('https://bookwalker.jp/', '')}` : '-';

const changed: string[] = [];
const heldNew: string[] = [];
let same = 0;
let replayed = 0;
for (const u of units) {
  if (!u.query || !u.names) continue;
  const search = read(u.id, 'search');
  if (!search) continue;
  replayed++;
  const n = u.names;
  const base = u.native && !n.japanese ? u.native : n.title;
  const list = parseBwList(search);
  const old = main.pickRecord(u.query, list, false, base, main.bookEditions(n));
  const neu = now.pickRecord(
    u.query,
    list,
    false,
    base,
    now.bookEditions(n),
    now.parseBwKinds(search),
    n.japanese ? [] : [n.title],
  );
  // The volume from the stored series list (the old pick's), both ways.
  let oldVol: [string, string] | null = null;
  let newVol: [string, string] | null = null;
  const series = read(u.id, 'series');
  if (series) {
    const vols = parseBwList(series);
    oldVol = main.pickRecord(u.query, vols, true, base, main.bookEditions(n));
    newVol = now.pickRecord(
      u.query,
      vols,
      true,
      base,
      now.bookEditions(n),
      undefined,
      n.japanese ? [] : [n.title],
    );
  }
  const differs = old?.[0] !== neu?.[0] || (old?.[0] === neu?.[0] && oldVol?.[0] !== newVol?.[0]);
  if (!differs) {
    same++;
    continue;
  }
  const line =
    `${u.id}\t${u.query}  [${u.held ? `held: ${u.held.slice(0, 45)}` : `identified ${u.how}: ${u.title}`}${u.outcome ? `, ${u.outcome}` : ''}]\n` +
    `   main:   ${show(old)}${series ? `  → ${show(oldVol)}` : ''}\n` +
    `   branch: ${show(neu)}${series && old?.[0] === neu?.[0] ? `  → ${show(newVol)}` : old?.[0] !== neu?.[0] ? '  → (another list: asked live)' : ''}`;
  (u.held ? heldNew : changed).push(line);
}
console.log(`replayed ${replayed} searches; the same pick both ways: ${same}`);
console.log(`\n== identified books whose pick changes (each to check): ${changed.length}`);
for (const l of changed) console.log(l);
console.log(`\n== held books whose pick changes: ${heldNew.length}`);
for (const l of heldNew) console.log(l);
