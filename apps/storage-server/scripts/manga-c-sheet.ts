/**
 * Manga part C, stop 1: a contact sheet of sample books (first page beside the picked store
 * cover) for checking matches by eye. Fetches nothing.
 *   npx ts-node --transpile-only scripts/manga-c-sheet.ts <measure dir> <out.jpg> <i,i,...>
 */
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';

const [dir, out, list] = process.argv.slice(2);
const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
const sample = JSON.parse(fs.readFileSync(path.join(dir, 'sample', 'sample.json'), 'utf8'));
const norm = (u: string) => {
  try {
    return decodeURIComponent(u.replace(/\+/g, ' '));
  } catch {
    return u;
  }
};
const byUrl = new Map<string, { text?: string; b64?: string }>();
for (const f of fs.readdirSync(dir).filter((x) => /^probe-out.*\.jsonl$/.test(x)))
  for (const l of fs.readFileSync(path.join(dir, f), 'utf8').split('\n'))
    if (l.trim()) {
      const o = JSON.parse(l);
      if (o.kind !== 'anilist') byUrl.set(norm(o.url), o);
    }
const H = 260;
async function main() {
  const tiles: sharp.OverlayOptions[] = [];
  const ids = list.split(',').map(Number);
  const W = 3 * 220;
  let y = 0;
  for (const i of ids) {
    const r = results.find((x: { i: number }) => x.i === i);
    const s = sample[i];
    const page = fs.readFileSync(path.join(dir, 'firsts', s.first));
    const d = r.pick ? byUrl.get(norm(r.pick.url)) : null;
    const im = d?.text ? /<meta property="og:image" content="([^"]+)"/.exec(d.text)?.[1] : null;
    const cov = im ? byUrl.get(norm(im))?.b64 : null;
    const a = await sharp(page, { failOn: 'none' })
      .resize({ height: H, width: 420, fit: 'inside' })
      .jpeg()
      .toBuffer();
    tiles.push({ input: a, left: 0, top: y });
    if (cov)
      tiles.push({
        input: await sharp(Buffer.from(cov, 'base64'))
          .resize({ height: H, width: 200, fit: 'inside' })
          .jpeg()
          .toBuffer(),
        left: 430,
        top: y,
      });
    const label = `#${i}`;
    tiles.push({
      input: Buffer.from(
        `<svg width="60" height="30"><rect width="60" height="30" fill="yellow"/><text x="4" y="22" font-size="20">${label}</text></svg>`,
      ),
      left: 0,
      top: y,
    });
    y += H + 6;
  }
  await sharp({ create: { width: W, height: y, channels: 3, background: '#fff' } })
    .composite(tiles)
    .jpeg({ quality: 70 })
    .toFile(out);
  for (const i of ids) {
    const r = results.find((x: { i: number }) => x.i === i);
    console.log(`#${i} ${r.query} -> ${r.pick?.title}`);
  }
}
void main();
