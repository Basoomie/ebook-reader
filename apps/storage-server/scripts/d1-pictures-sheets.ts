/**
 * Manga part D1, stop 1: evidence sheets for the labeled sample. For each pair, one PNG with the
 * two copies' pages side by side: the first pages by position, matched pages from the middle, and
 * every kind of unmatched page of each copy (up to 8 each). Reads only the needed picture entries
 * of the EPUBs from the manga-library share (read only).
 *
 *   npx ts-node --transpile-only scripts/d1-pictures-sheets.ts --db <d1-export.db>
 *     --sample <sample.json> --books <manga-library folder> --out <dir> [--distance 4]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { readFileMetadata } from '../src/cleanup/file-metadata';
import { openSourceFile } from '../src/calibre/source-fs';
import { ZipFile } from '../src/migration/zip-read';
import type { ImageFact } from '../src/cleanup/stage3-rules';
import {
  buildPictureIndex,
  measurePictures,
  type PictureBook,
} from '../src/cleanup/stage3-pictures';

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const db = new Database(arg('--db')!, { readonly: true });
const sample = JSON.parse(fs.readFileSync(arg('--sample')!, 'utf8')) as {
  stratum: string;
  a: number;
  b: number;
}[];
const booksDir = arg('--books')!;
const outDir = arg('--out')!;
const maxDistance = Number(arg('--distance') ?? 4);
fs.mkdirSync(outDir, { recursive: true });
const lib = (
  db.prepare(`select id from libraries where name='manga-library'`).get() as { id: string }
).id;
const rows = db
  .prepare(
    `select f.calibre_id id, f.images_json j, b.path, b.title, b.authors, b.series, b.series_index, b.epub_size, b.identifiers
       from facts f join books b on b.library_id=f.library_id and b.id=f.calibre_id and b.uuid=f.calibre_uuid
      where f.library_id=? and f.image_only=1 and f.images_json is not null`,
  )
  .all(lib) as {
  id: number;
  j: string;
  path: string;
  title: string;
  authors: string;
  series: string | null;
  series_index: number;
  epub_size: number;
  identifiers: string | null;
}[];
const meta = new Map(rows.map((r) => [r.id, r]));
const books: PictureBook[] = rows.map((r) => ({
  id: r.id,
  pictures: JSON.parse(r.j) as ImageFact[],
}));
const index = buildPictureIndex(books, { commonBooks: 50, minSide: 200 });
const byId = new Map(books.map((b) => [b.id, b]));

const H = 170;
async function thumb(
  zip: ZipFile | null,
  entry: string | undefined,
  label: string,
): Promise<Buffer> {
  let img: Buffer | null = null;
  if (zip && entry) {
    const e = zip.get(entry);
    if (e) {
      try {
        img = await sharp(await zip.readBytes(e, 64 * 1024 * 1024), { failOn: 'none' })
          .resize({ height: H, width: 130, fit: 'contain', background: '#fff' })
          .png()
          .toBuffer();
      } catch {
        img = null;
      }
    }
  }
  const base = sharp({ create: { width: 130, height: H + 16, channels: 3, background: '#ddd' } });
  const svg = Buffer.from(
    `<svg width="130" height="16"><text x="2" y="12" font-size="12" font-family="Arial">${label}</text></svg>`,
  );
  const parts: sharp.OverlayOptions[] = [{ input: svg, top: H, left: 0 }];
  if (img) parts.unshift({ input: img, top: 0, left: 0 });
  return base.composite(parts).png().toBuffer();
}

async function openBook(id: number): Promise<{ zip: ZipFile; entries: string[] } | null> {
  const m = meta.get(id);
  if (!m) return null;
  const dir = path.join(booksDir, m.path);
  const epub = fs.existsSync(dir)
    ? fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.epub'))
    : undefined;
  if (!epub) return null;
  const file = path.join(dir, epub);
  const md = await readFileMetadata(file, { text: false, cover: false, layout: true });
  const zip = await ZipFile.open(file, openSourceFile);
  return { zip, entries: (md.layout?.images ?? []).map((i) => i.entry) };
}

(async () => {
  const lines: string[] = [];
  let n = 0;
  for (const s of sample) {
    n++;
    const A = byId.get(s.a);
    const B = byId.get(s.b);
    if (!A || !B) {
      lines.push(`${n} ${s.stratum} ${s.a}|${s.b} MISSING FACTS`);
      continue;
    }
    const m = measurePictures(A, B, index, { maxDistance });
    const loose = measurePictures(A, B, index, { maxDistance: 10 });
    const ma = meta.get(s.a)!;
    const mb = meta.get(s.b)!;
    lines.push(
      `${n} [${s.stratum}] ${s.a}|${s.b} at${maxDistance}: ${(m.aInB * 100).toFixed(0)}/${(m.bInA * 100).toFixed(0)} matched ${m.matched} of ${m.pagesA}/${m.pagesB} (pictures ${A.pictures.length}/${B.pictures.length}); at10: ${(loose.aInB * 100).toFixed(0)}/${(loose.bInA * 100).toFixed(0)}; side ${m.sideA}/${m.sideB}; sharper a${m.sharper.a} b${m.sharper.b} t${m.sharper.tradeoff}; unmatched a[${m.unmatchedA.slice(0, 12)}] b[${m.unmatchedB.slice(0, 12)}] extra ${m.extraAt.a}/${m.extraAt.b}; MB ${(ma.epub_size / 1e6).toFixed(1)}/${(mb.epub_size / 1e6).toFixed(1)}\n   A: ${ma.title} | ${ma.authors} | ${ma.series ?? '-'} #${ma.series_index} | ${ma.identifiers ?? ''}\n   B: ${mb.title} | ${mb.authors} | ${mb.series ?? '-'} #${mb.series_index} | ${mb.identifiers ?? ''}`,
    );
    const oa = await openBook(s.a).catch(() => null);
    const ob = await openBook(s.b).catch(() => null);
    const cells: Buffer[] = [];
    const pairCell = async (ia: number | null, ib: number | null) => {
      cells.push(
        await thumb(
          oa?.zip ?? null,
          ia === null ? undefined : oa?.entries[ia],
          ia === null ? '-' : `A${ia}`,
        ),
      );
      cells.push(
        await thumb(
          ob?.zip ?? null,
          ib === null ? undefined : ob?.entries[ib],
          ib === null ? '-' : `B${ib}`,
        ),
      );
    };
    // Row 1: the first 4 pictures by position.
    for (let i = 0; i < 4; i++)
      await pairCell(i < A.pictures.length ? i : null, i < B.pictures.length ? i : null);
    // Row 2: 4 positions spread through the middle.
    for (const f of [0.3, 0.5, 0.7, 0.95]) {
      await pairCell(
        Math.floor(f * (A.pictures.length - 1)),
        Math.floor(f * (B.pictures.length - 1)),
      );
    }
    // Rows 3-4: unmatched pages of each (up to 8 each).
    const ua = m.unmatchedA.slice(0, 8);
    const ub = m.unmatchedB.slice(0, 8);
    for (let i = 0; i < Math.max(ua.length, ub.length); i += 1) {
      await pairCell(ua[i] ?? null, ub[i] ?? null);
    }
    while (cells.length % 8 !== 0) cells.push(await thumb(null, undefined, ''));
    const rowsN = cells.length / 8;
    const W = 8 * 132;
    const sheet = sharp({
      create: { width: W, height: rowsN * (H + 18), channels: 3, background: '#fff' },
    }).composite(
      cells.map((c, i) => ({
        input: c,
        left: (i % 8) * 132 + (i % 2 === 1 ? -2 : 0) + (Math.floor((i % 8) / 2) > 0 ? 0 : 0),
        top: Math.floor(i / 8) * (H + 18),
      })),
    );
    await sheet.png().toFile(path.join(outDir, `${String(n).padStart(3, '0')}-${s.a}-${s.b}.png`));
    await oa?.zip.close();
    await ob?.zip.close();
    process.stdout.write(`${n} `);
  }
  fs.writeFileSync(path.join(outDir, 'sample.txt'), lines.join('\n'));
  console.log('\ndone');
})();
