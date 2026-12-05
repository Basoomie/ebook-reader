import fs from 'fs';
import path from 'path';
import { sortNameEn } from '../src/cleanup/en/names';
const root = 'C:/Data/Projects/local-ttsu/.tmp-e2e/english-b';
// calibre's default author_to_author_sort ("invert"): suffixes kept, the last word first.
function calibreSort(a: string): string {
  const t = a.trim().split(/\s+/);
  if (t.length < 2) return a.trim();
  const suff = new Set([
    'jr',
    'sr',
    'inc',
    'ph.d',
    'phd',
    'md',
    'm.d',
    'i',
    'ii',
    'iii',
    'iv',
    'junior',
    'senior',
  ]);
  const pref = new Set(['mr', 'mrs', 'ms', 'dr', 'prof']);
  let first = 0;
  while (first < t.length && pref.has(t[first].toLowerCase().replace(/\.$/, ''))) first++;
  if (first === t.length) return a;
  let last = t.length - 1;
  while (last > first && suff.has(t[last].toLowerCase().replace(/\.$/, ''))) last--;
  const suffix = t.slice(last + 1).join(' ');
  if (last === first) return a;
  const at = t.slice(last, first + 0 === last ? last : last + 1);
  const rest = t.slice(first, last);
  let s = `${t[last].replace(/,$/, '')}, ${rest.join(' ')}`;
  if (suffix) s += ` ${suffix}`;
  void at;
  return s;
}
for (const half of ['build', 'held']) {
  let n = 0,
    ours = 0,
    cal = 0;
  const miss: string[] = [];
  for (const f of fs.readdirSync(path.join(root, 'labels')).filter((x) => x.startsWith(half))) {
    for (const l of JSON.parse(fs.readFileSync(path.join(root, 'labels', f), 'utf8'))) {
      const sorts: string[] = Array.isArray(l.authors_sort)
        ? l.authors_sort
        : String(l.authors_sort ?? '').split(/\s*&\s*/);
      l.authors.forEach((a: string, i: number) => {
        const want = sorts[i];
        if (!want) return;
        n++;
        const o = sortNameEn(a);
        const c = calibreSort(a);
        if (o === want) ours++;
        else miss.push(`${l.id} ${a} -> ours "${o}" calibre "${c}" label "${want}"`);
        if (c === want) cal++;
      });
    }
  }
  console.log(half, 'names', n, 'ours', ours, 'calibre default', cal);
  console.log(miss.slice(0, 40).join('\n'));
}
