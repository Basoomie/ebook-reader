/**
 * Manga part C held books, plan 2 stop 1 (read only, nothing asked): what the branch's rules decide
 * for every converted book from the live state (mch-plan2.cjs's export): the library identity
 * (M, N, O with names read afresh, Q), the BOOK☆WALKER pick from the stored answers (decision 1),
 * and the held books P would ask AniList for. Identified books are never re-decided; any whose
 * fresh library identity or pick differs is listed anyway (each must be checked).
 *
 *   npx vite-node scripts/manga-c-plan2-replay.ts <dir of units.json, manga.json, <unit>-<k>.br>
 */
import fs from 'fs';
import path from 'path';
import { brotliDecompressSync } from 'zlib';
import {
  anilistQuery,
  anilistSearch,
  bookEditions,
  libraryIdentity,
  nameKey,
  parseBwKinds,
  pickRecord,
  type LibraryManga,
} from '../src/cleanup/arrivals/identify-pictures';
import { bookNames } from '../src/cleanup/arrivals/identify-names';
import { parseBwList } from '../src/cleanup/stage4/parse';

const dir = process.argv[2];
const units = JSON.parse(fs.readFileSync(path.join(dir, 'units.json'), 'utf8')) as {
  id: number;
  chain: string[] | null;
  rel: string;
  outcome: string | null;
  held: string | null;
  why: string | null;
  identified: string | null;
  identity: { how: string; title: string; series: string | null } | null;
  query: string | null;
  native: string | null;
}[];
const manga = new Map<string, LibraryManga[]>();
for (const [series, authors] of JSON.parse(
  fs.readFileSync(path.join(dir, 'manga.json'), 'utf8'),
) as [string, string[]][]) {
  const k = nameKey(series);
  const l = manga.get(k) ?? [];
  if (!l.some((x) => x.authors.join('&') === authors.join('&'))) l.push({ series, authors });
  manga.set(k, l);
}
const read = (id: number, k: string) => {
  const f = path.join(dir, `${id}-${k}.br`);
  return fs.existsSync(f) ? brotliDecompressSync(fs.readFileSync(f)) : null;
};
const JP = /[\u3040-\u30ff\u3400-\u9fff]/;
const out: Record<string, string[]> = {};
const add = (k: string, l: string) => (out[k] ??= []).push(l);
for (const u of units) {
  if (!u.chain) continue;
  const n = bookNames(u.chain);
  const lib = libraryIdentity(n, manga);
  const held = u.held === 'identify';
  const tag = `${u.id}\t${u.rel.slice(-60)}`;
  if (!held) {
    if (
      u.identity &&
      lib &&
      lib.series &&
      u.identity.how === 'library' &&
      nameKey(lib.series) !== nameKey(u.identity.series ?? '')
    )
      add(
        'identified: library series differs (never re-decided)',
        `${tag}  ${u.identity.series} → ${lib.series}`,
      );
    continue;
  }
  if (lib) {
    add('held → library identity (M/N/O)', `${tag}  → ${lib.title} [${lib.authors.join(', ')}]`);
    continue;
  }
  const series = read(u.id, 'series');
  if (series && u.query) {
    const base = u.native && !n.japanese ? u.native : n.title;
    const pick = pickRecord(
      u.query,
      parseBwList(series),
      true,
      base,
      bookEditions(n),
      undefined,
      n.japanese ? [] : [n.title],
    );
    if (pick) {
      add(
        'held → a volume of the stored series list (decision 1; cover check next)',
        `${tag}  → ${pick[1]}`,
      );
      continue;
    }
  }
  const search = read(u.id, 'search');
  if (search && u.query && !series) {
    const base = u.native && !n.japanese ? u.native : n.title;
    const pick = pickRecord(
      u.query,
      parseBwList(search),
      false,
      base,
      bookEditions(n),
      parseBwKinds(search),
      n.japanese ? [] : [n.title],
    );
    if (pick) {
      add('held → a pick of the stored search (asked live next)', `${tag}  → ${pick[1]}`);
      continue;
    }
  }
  const s2 = n.series ? anilistQuery(n.series) : '';
  if (
    /No store record|series list has no volume/.test(u.why ?? '') &&
    s2 &&
    !JP.test(s2) &&
    (n.japanese || nameKey(s2) !== nameKey(anilistSearch(n)))
  )
    add('held → AniList by the series folder (P; asked live)', `${tag}  AniList 「${s2}」`);
  else add('still held', `${tag}  ${(u.why ?? '').slice(0, 90)}`);
}
for (const [k, l] of Object.entries(out)) {
  console.log(`\n== ${k}: ${l.length}`);
  for (const x of l) console.log(x);
}
