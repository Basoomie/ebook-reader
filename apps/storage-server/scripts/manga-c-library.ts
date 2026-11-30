/**
 * Manga part C, stop 1: how many of the books the import would convert belong to a series one
 * of the libraries already holds (the names' title against Calibre's series names and titles),
 * and how many of those volumes are already there. Reads manga-c-plan.ts's report and an export
 * of the reader's snapshot copies (library.jsonl: id, title, series, number, authors per book).
 *
 *   npx ts-node --transpile-only scripts/manga-c-library.ts <plan.json> <library.jsonl> <out.json>
 */
import fs from 'fs';

const [, , planFile, libFile, outFile] = process.argv;
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8')) as {
  units: {
    rel: string;
    listed: string | null;
    hold: string | null;
    names: { title: string; volume: number | null; japanese: boolean; series: string | null };
  }[];
};
type Book = {
  lib: string;
  id: number;
  title: string;
  idx: number | null;
  series: string | null;
  authors: string | null;
  tags: string | null;
};
const books = fs
  .readFileSync(libFile, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Book);
/** The key two names are compared by (width, case, spaces and marks folded). */
export const key = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s・·、。,.!?！？~〜～:：\-‐―—'"「」『』()（）[\]【】＜＞<>]+/g, '');
const bySeries = new Map<string, Book[]>();
for (const b of books) {
  if (!b.series) continue;
  const k = key(b.series);
  bySeries.set(k, [...(bySeries.get(k) ?? []), b]);
}
const out = [];
let inSeries = 0;
let volumeThere = 0;
let japanese = 0;
const books1 = plan.units.filter((u) => !u.listed && u.hold !== 'webpage');
for (const u of books1) {
  const k = key(u.names.title);
  const hits = k ? (bySeries.get(k) ?? []) : [];
  if (u.names.japanese) japanese++;
  const vol = hits.filter((b) => u.names.volume !== null && b.idx === u.names.volume);
  if (hits.length) inSeries++;
  if (vol.length) volumeThere++;
  out.push({
    rel: u.rel,
    title: u.names.title,
    volume: u.names.volume,
    series: hits.length
      ? [...new Set(hits.map((b) => `${b.series} (${b.authors})`))].slice(0, 3)
      : [],
    sameVolume: vol.map((b) => ({ id: b.id, title: b.title, lib: b.lib.slice(0, 8) })),
  });
}
fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ books: books1.length, japanese, inSeries, volumeThere }, null, 1));
const series = new Map<string, number>();
for (const o of out)
  if (o.series.length) series.set(o.series[0], (series.get(o.series[0]) ?? 0) + 1);
console.log(
  [...series]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 40)
    .map(([s, n]) => `${n} ${s}`)
    .join('\n'),
);
