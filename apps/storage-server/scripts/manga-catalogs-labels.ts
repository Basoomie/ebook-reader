import fs from 'fs';
import { GENRE_IDS, SUBJECT_IDS, TAG_IDS } from '../src/cleanup/stage5/vocab';
const M = 'C:/Data/Projects/local-ttsu/.tmp-e2e/mft/';
const genres: Record<string, [string[], string[]]> = {};
const tags: Record<string, [string[], string[]]> = {};
let n = 0,
  skipped = 0;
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
    const id = key.replace(/^s/, '');
    const y: string[] = l.y ?? [];
    if (y.every((v) => v.startsWith('nf_'))) {
      skipped++;
      continue;
    }
    genres[id] = [y.filter((v) => GENRE_IDS.has(v) || SUBJECT_IDS.has(v)), []];
    tags[id] = [y.filter((v) => TAG_IDS.has(v)), []];
    n++;
  }
}
fs.writeFileSync(M + 'manga-genre-labels-addendum.json', JSON.stringify({ genres, tags }));
console.log({ labeled: n, skipped });
