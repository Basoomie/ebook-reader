/**
 * Manga part D1, stop 1: picture duplicates measured on the picture facts stage 3 already stored
 * (an export of the live cleanup.db's text_facts and the reader's metadata.db snapshots, made on
 * the NAS by repair/d1-export.cjs). Read only: nothing is written but the output files.
 *
 *   npx ts-node --transpile-only scripts/d1-pictures-measure.ts --db <d1-export.db> --out <dir>
 *
 * Writes <out>/pairs.json (every candidate pair with its measure) and prints the distribution.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import type { ImageFact } from '../src/cleanup/stage3-rules';
import {
  type PictureBook,
  buildPictureIndex,
  classifyPictures,
  DEFAULT_PICTURE_RULES,
  measurePictures,
  pictureCandidates,
} from '../src/cleanup/stage3-pictures';

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const dbFile = arg('--db');
const outDir = arg('--out');
if (!dbFile || !outDir) throw new Error('--db and --out are required');
const db = new Database(dbFile, { readonly: true });
const lib = (
  db.prepare(`select id from libraries where name='manga-library'`).get() as { id: string }
).id;

interface Row {
  calibre_id: number;
  images_json: string;
  title: string;
  authors: string | null;
  series: string | null;
  series_index: number | null;
  epub_size: number | null;
  kind: string | null;
  file_title: string | null;
}
const rows = db
  .prepare(
    `select f.calibre_id, f.images_json, b.title, b.authors, b.series, b.series_index, b.epub_size, f.kind, f.file_title
       from facts f join books b on b.library_id = f.library_id and b.id = f.calibre_id and b.uuid = f.calibre_uuid
      where f.library_id = ? and f.image_only = 1 and f.images_json is not null`,
  )
  .all(lib) as Row[];
const t0 = performance.now();
const books: PictureBook[] = rows.map((r) => ({
  id: r.calibre_id,
  pictures: JSON.parse(r.images_json) as ImageFact[],
}));
const meta = new Map(rows.map((r) => [r.calibre_id, r]));
const index = buildPictureIndex(books, { commonBooks: 50, minSide: 200 });
const t1 = performance.now();
const cands = pictureCandidates(index, {
  minShared: 3,
  maxDistance: Number(arg('--distance') ?? 4),
});
const t2 = performance.now();
const byId = new Map(books.map((b) => [b.id, b]));
const R = DEFAULT_PICTURE_RULES;
const titlesOf = (r: Row) => [r.title, r.file_title ?? ''].filter(Boolean);
const classify = (a: number, b: number) => {
  const m = measurePictures(byId.get(a)!, byId.get(b)!, index, { maxDistance: R.samePageBits });
  const p = measurePictures(byId.get(a)!, byId.get(b)!, index, { maxDistance: R.presentBits });
  return { m, p, v: classifyPictures(titlesOf(meta.get(a)!), titlesOf(meta.get(b)!), m, p, R) };
};
const out = cands.map((c) => {
  const { m, p, v } = classify(c.a, c.b);
  const ma = meta.get(c.a)!;
  const mb = meta.get(c.b)!;
  return {
    a: c.a,
    b: c.b,
    shared: c.shared,
    ...m,
    at10: {
      aInB: p.aInB,
      bInA: p.bInA,
      unA: p.unmatchedA.length,
      unB: p.unmatchedB.length,
      sharper: p.sharper,
    },
    verdict: v,
    aTitle: ma.title,
    bTitle: mb.title,
    aAuthors: ma.authors,
    bAuthors: mb.authors,
    aSeries: ma.series ? `${ma.series} #${ma.series_index}` : null,
    bSeries: mb.series ? `${mb.series} #${mb.series_index}` : null,
    aMB: Math.round((ma.epub_size ?? 0) / 1e5) / 10,
    bMB: Math.round((mb.epub_size ?? 0) / 1e5) / 10,
  };
});
const t3 = performance.now();
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'pairs.json'), JSON.stringify(out));
const band = (x: number) =>
  x >= 0.95 ? '>=95' : x >= 0.8 ? '80-95' : x >= 0.5 ? '50-80' : x >= 0.1 ? '10-50' : '<10';
const dist: Record<string, number> = {};
for (const p of out) {
  const hi = Math.max(p.aInB, p.bInA);
  const lo = Math.min(p.aInB, p.bInA);
  const k = `${band(hi)} / ${band(lo)}`;
  dist[k] = (dist[k] ?? 0) + 1;
}
console.log(
  JSON.stringify(
    {
      books: books.length,
      pages: index.pages,
      commonPages: index.commonPages,
      candidates: cands.length,
      ms: {
        index: Math.round(t1 - t0),
        candidates: Math.round(t2 - t1),
        measure: Math.round(t3 - t2),
      },
      distribution: Object.entries(dist).sort(),
      verdicts: Object.entries(
        out.reduce(
          (acc: Record<string, number>, o) => (
            (acc[
              `${o.verdict.cls}:${o.verdict.rule}${o.verdict.keep ? ':' + o.verdict.keep : ''}`
            ] =
              (acc[
                `${o.verdict.cls}:${o.verdict.rule}${o.verdict.keep ? ':' + o.verdict.keep : ''}`
              ] ?? 0) + 1),
            acc
          ),
          {},
        ),
      ).sort(),
    },
    null,
    1,
  ),
);

// The labeled sample: the rules' outcome against each label.
const labelsFile = arg('--labels');
if (labelsFile) {
  const labels = JSON.parse(fs.readFileSync(labelsFile, 'utf8')) as {
    n: number;
    a: number;
    b: number;
    truth: string;
    evidence: string;
  }[];
  const rows2: string[] = [];
  const tally: Record<string, number> = {};
  for (const l of labels) {
    const v = byId.has(l.a) && byId.has(l.b) ? classify(l.a, l.b).v : null;
    const got = !v
      ? 'missing'
      : v.cls === 'duplicate'
        ? v.keep === 'tie'
          ? 'remove_either'
          : v.keep === 'a'
            ? 'remove_b'
            : 'remove_a'
        : v.cls === 'review'
          ? 'review'
          : 'stay';
    // Wrong = an automatic outcome that differs from the label (a removal that shouldn't happen,
    // or keeps the worse copy, or a copy left as "different"); review is never wrong.
    const ok =
      got === l.truth ||
      got === 'review' ||
      (l.truth === 'remove_either' && got.startsWith('remove'));
    const k = ok
      ? got === l.truth
        ? 'right'
        : got === 'review'
          ? 'review (label ' + l.truth + ')'
          : 'right (either)'
      : 'WRONG';
    tally[k] = (tally[k] ?? 0) + 1;
    if (!ok || got !== l.truth)
      rows2.push(
        `${l.n} ${l.a}|${l.b} label ${l.truth} got ${got} ${v ? v.rule + ': ' + v.reason : ''}`,
      );
  }
  console.log(JSON.stringify(tally, null, 1));
  console.log(rows2.join(String.fromCharCode(10)));
}
