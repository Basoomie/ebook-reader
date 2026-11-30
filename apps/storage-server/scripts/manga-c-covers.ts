// Stop 1 experiment: cover matching between a scan's first page and a store cover. Positives: the
// pick whose title has the book's volume (checked by eye later); negatives: other covers the
// searches showed for the same book (other volumes of the series, other books). Prints the
// distance spreads of several matchers.
//   npx ts-node --transpile-only <this> <measure dir>
import fs from 'fs';
import path from 'path';
import {
  coverDistance,
  pictureHash,
  scanHashes,
  storeHashes,
} from '../src/cleanup/arrivals/identify-pictures';

const dir = process.argv[2];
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
const coverOf = (url: string): Buffer | null => {
  const d = byUrl.get(norm(url));
  const im = d?.text ? /<meta property="og:image" content="([^"]+)"/.exec(d.text)?.[1] : null;
  const img = im ? byUrl.get(norm(im)) : null;
  return img?.b64 ? Buffer.from(img.b64, 'base64') : null;
};

async function main() {
  const pos: number[][] = [];
  const neg: number[][] = [];
  for (const r of results) {
    if (!r.pick || r.missing.length) continue;
    const s = sample[r.i];
    const f = s.first ? path.join(dir, 'firsts', s.first) : null;
    if (!f || !fs.existsSync(f)) continue;
    const page = fs.readFileSync(f);
    const pw = [await pictureHash(page)].filter(Boolean) as string[];
    const pc = await scanHashes([page]);
    const vol = r.names.volume;
    const score = async (url: string) => {
      const c = coverOf(url);
      if (!c) return null;
      const cw = [await pictureHash(c)].filter(Boolean) as string[];
      return [coverDistance(cw, pw) ?? 64, coverDistance(await storeHashes(c), pc) ?? 64];
    };
    const p = await score(r.pick.url);
    if (p) pos.push([...p, r.i]);
    for (const c of r.cands) {
      if (c.url === r.pick.url) continue;
      const sameVol =
        vol !== null && new RegExp(`(^|\\D)${vol}(\\D|$)`).test(String(c.title).normalize('NFKC'));
      if (sameVol) continue; // possibly the same book (another edition): not a negative
      const n = await score(c.url);
      if (n) neg.push([...n, r.i]);
    }
  }
  const spread = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    return `n=${s.length} min=${s[0]} p10=${q(0.1)} p50=${q(0.5)} p90=${q(0.9)} max=${s[s.length - 1]}`;
  };
  console.log('whole  pos', spread(pos.map((x) => x[0])), '| neg', spread(neg.map((x) => x[0])));
  console.log('crops  pos', spread(pos.map((x) => x[1])), '| neg', spread(neg.map((x) => x[1])));
  for (let t = 4; t <= 20; t += 2)
    console.log(
      `crops <= ${t}: pos ${pos.filter((x) => x[1] <= t).length}/${pos.length}, neg ${neg.filter((x) => x[1] <= t).length}/${neg.length}`,
    );
  console.log('pos', JSON.stringify(pos.map((x) => `${x[2]}:${x[0]}/${x[1]}`)));
  console.log(
    'neg<=16',
    JSON.stringify(neg.filter((x) => x[1] <= 16).map((x) => `${x[2]}:${x[0]}/${x[1]}`)),
  );
}
void main();
