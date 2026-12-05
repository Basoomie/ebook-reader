/**
 * The manga genre labels of the catalogs study (two blind samples, `.tmp-e2e/mft/mls*`), written
 * as label entries the stage-5 gate can score: a label unit is `s<series id>` (a series) or
 * `b<book id>` (a book without one); it is attached to the unit's first volume by that book's
 * manga-library Calibre id, as `n<calibre id>` (manga-library-native ids; the old japanese-library
 * ids of moved books stay as they are). The map comes from `scripts/mc-map.cjs` run read-only on
 * the live reader database: {key: {cid, uuid, n}}.
 *   npx vite-node scripts/manga-catalogs-labels.ts
 */
import fs from 'fs';
import { GENRE_IDS, SUBJECT_IDS, TAG_IDS } from '../src/cleanup/stage5/vocab';
const M = 'C:/Data/Projects/local-ttsu/.tmp-e2e/mft/';
const map: Record<string, { cid: number; uuid: string; n: number }> = JSON.parse(
  fs.readFileSync(M + 'mc-map.json', 'utf8'),
);
const genres: Record<string, [string[], string[]]> = {};
const tags: Record<string, [string[], string[]]> = {};
let n = 0,
  skipped = 0,
  unmapped = 0;
for (const [dir, lab] of [
  ['mls', 'labels-settled.json'],
  ['mls2', 'labels.json'],
]) {
  const L = JSON.parse(fs.readFileSync(M + dir + '/' + lab, 'utf8'));
  for (const [key, l] of Object.entries<any>(L)) {
    if (l.x) {
      skipped++;
      continue;
    }
    const y: string[] = l.y ?? [];
    if (y.every((v) => v.startsWith('nf_'))) {
      skipped++;
      continue;
    }
    const at = map[key];
    if (!at) {
      unmapped++;
      continue;
    }
    const id = `n${at.cid}`;
    genres[id] = [y.filter((v) => GENRE_IDS.has(v) || SUBJECT_IDS.has(v)), []];
    tags[id] = [y.filter((v) => TAG_IDS.has(v)), []];
    n++;
  }
}
fs.writeFileSync(M + 'manga-genre-labels-addendum.json', JSON.stringify({ genres, tags }));
console.log({ labeled: n, skipped, unmapped });
