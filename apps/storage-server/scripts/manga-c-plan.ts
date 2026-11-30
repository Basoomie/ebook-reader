/**
 * Manga part C, stop 1: what the import would make of a source folder, from a file listing taken
 * on the NAS (`find … -printf '%P\t%s\t%T@\n'`, read only): every picture book units.ts plans
 * (with the server's own rules), the files the conversion would take (archives, CBZ, Kindle),
 * and what each book's names say. Reads only the listing; writes a JSON report.
 *
 *   npx ts-node --transpile-only scripts/manga-c-plan.ts <listing.tsv> <out.json> [minPages]
 */
import fs from 'fs';
import { classifyName } from '../src/cleanup/arrivals/catalog';
import { bookNames } from '../src/cleanup/arrivals/identify-names';
import { planUnits, type UnitFile } from '../src/cleanup/arrivals/units';

const [, , listing, out, minArg] = process.argv;
const minPages = Number(minArg ?? 40);
const rows = fs
  .readFileSync(listing, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    const [rel, size, mtime] = l.split('\t');
    return { rel, size: Number(size), mtime: Math.round(Number(mtime) * 1000) };
  });
const other: UnitFile[] = [];
const files: { rel: string; size: number; kind: string; format: string }[] = [];
for (const r of rows) {
  if (r.rel.split('/').some((p) => p.startsWith('.') || p === '_extracted')) continue;
  const c = classifyName(r.rel);
  if (c.kind === 'other') other.push({ rel: r.rel, size: r.size, mtime: r.mtime, firstSeen: 0 });
  else if (c.kind !== 'epub')
    files.push({ rel: r.rel, size: r.size, kind: c.kind, format: c.format });
}
async function main() {
  const t0 = Date.now();
  // The longest stretch between two turns, as the server would give its thread (25 ms slices).
  let last = performance.now();
  let longest = 0;
  let sliceAt = performance.now();
  const units = await planUnits(other, minPages, async () => {
    if (performance.now() - sliceAt < 25) return;
    longest = Math.max(longest, performance.now() - last);
    await new Promise((r) => setImmediate(r));
    last = sliceAt = performance.now();
  });
  longest = Math.max(longest, performance.now() - last);
  const ms = Date.now() - t0;
  const describe = (rel: string) => bookNames(rel.split('/').filter(Boolean));
  const out1 = units.map((u) => ({
    kind: u.kind,
    rel: u.rel,
    pages: u.pages,
    bytes: u.bytes,
    hold: u.hold ?? null,
    listed: u.listed ?? null,
    mokuro: u.mokuroRel ?? null,
    first: u.files[0]?.[0] ?? null,
    exts: [...new Set(u.files.map(([f]) => f.slice(f.lastIndexOf('.') + 1).toLowerCase()))],
    names: describe(u.rel),
  }));
  const out2 = files.map((f) => ({ ...f, names: describe(f.rel) }));
  const count = <T>(xs: T[], key: (x: T) => string) =>
    xs.reduce<Record<string, number>>((a, x) => ((a[key(x)] = (a[key(x)] ?? 0) + 1), a), {});
  const books = out1.filter((u) => !u.listed);
  const summary = {
    files: rows.length,
    pictureRows: other.length,
    planMs: ms,
    longestStretchMs: Math.round(longest),
    units: out1.length,
    byKind: count(out1, (u) => u.kind),
    byState: count(out1, (u) => (u.listed ? 'listed' : u.hold ? `held:${u.hold}` : 'convert')),
    pagesSpread: count(out1, (u) =>
      u.pages < 10
        ? '<10'
        : u.pages < 40
          ? '10-39'
          : u.pages < 100
            ? '40-99'
            : u.pages < 200
              ? '100-199'
              : '200+',
    ),
    books: books.length,
    japanese: books.filter((u) => u.names.japanese).length,
    withAuthors: books.filter((u) => u.names.authors.length).length,
    withVolume: books.filter((u) => u.names.volume !== null).length,
    avif: books.filter((u) => u.exts.includes('avif')).length,
    otherFiles: count(out2, (f) => `${f.kind}:${f.format}`),
  };
  fs.writeFileSync(out, JSON.stringify({ summary, units: out1, files: out2 }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
}
void main();
