/**
 * Manga part C, stop 1: the identification measured on the labeled sample. Reads the sample
 * (manga-c-sample.ts), the probe's answers (probe-out.jsonl from the fetch container: AniList,
 * BOOK☆WALKER's searches, detail pages and covers) and the books' first pages (copied read only
 * on the NAS). For each book: the names' facts, the candidates, the automatic choice (stage 4's
 * BOOK☆WALKER pick on the name's title and volume), each candidate cover's pHash distance to the
 * first page, and the outcome against the labels (labels.json, when given). Writes results.json
 * and evidence.html (the first page beside each candidate cover, for labeling). Fetches nothing.
 *
 *   npx ts-node --transpile-only scripts/manga-c-measure.ts <dir with sample/, firsts/, probe-out*.jsonl> [labels.json]
 */
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { phashOfPixels } from '../src/cleanup/stage3-images';
import { parseBwDetail, parseBwList, type Candidate } from '../src/cleanup/stage4/parse';
import { closeTitles, nums, pickByVolume } from '../src/cleanup/stage4/pick';

const dir = process.argv[2];
const labelsFile = process.argv[3];
type Names = {
  title: string;
  volume: number | null;
  part: string | null;
  authors: string[];
  japanese: boolean;
  series: string | null;
};
const sample = JSON.parse(fs.readFileSync(path.join(dir, 'sample', 'sample.json'), 'utf8')) as {
  stratum: string;
  rel: string;
  kind: string;
  first: string | null;
  names: Names;
}[];
type Ans = {
  key: string;
  kind: string;
  url: string;
  status?: number;
  text?: string;
  b64?: string;
  error?: string;
};
const answers: Ans[] = [];
for (const f of fs.readdirSync(dir).filter((x) => /^probe-out.*\.jsonl$/.test(x)))
  for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n'))
    if (line.trim()) answers.push(JSON.parse(line) as Ans);
const byKey = new Map(answers.map((a) => [a.key, a]));
const byUrl = new Map(answers.map((a) => [a.url, a]));
const labels =
  labelsFile && fs.existsSync(labelsFile)
    ? (JSON.parse(fs.readFileSync(labelsFile, 'utf8')) as Record<
        string,
        { bw: string | null; title?: string; volume?: number | null; authors?: string[] }
      >)
    : {};

const hamming = (a: string, b: string) => {
  let n = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
};
async function phash(bytes: Buffer): Promise<string | null> {
  try {
    const { data } = await sharp(bytes, { failOn: 'none' })
      .greyscale()
      .resize(32, 32, { fit: 'fill' })
      .raw()
      .toBuffer({ resolveWithObject: true });
    return phashOfPixels(data);
  } catch {
    return null;
  }
}

interface Cand {
  url: string;
  title: string;
  detailTitle: string | null;
  credits: { role: string; name: string }[];
  image: string | null;
  distance: number | null;
}

async function main() {
  const out: unknown[] = [];
  let html = `<!doctype html><meta charset="utf-8"><style>body{font:13px sans-serif;margin:8px}
.u{display:flex;gap:8px;border-bottom:2px solid #888;padding:6px 0;align-items:flex-start}
.u img{height:220px;border:1px solid #ccc}.c{width:170px}.c b{color:#060}.n{width:260px}
.pick{outline:4px solid #e60}</style>`;
  for (let i = 0; i < sample.length; i++) {
    const s = sample[i];
    const n = s.names;
    const vol = n.part ?? (n.volume !== null ? String(n.volume) : '');
    const q1 = vol ? `${n.title} ${vol}` : n.title;
    const searches = [byKey.get(`bw:${q1}`), byKey.get(`bw:${n.title}`)].filter(Boolean) as Ans[];
    // AniList (English names): the native title, then its own BOOK☆WALKER search (round 2).
    const ani = n.series ? byKey.get(`anilist:${n.series}`) : undefined;
    let native: string | null = null;
    if (ani?.text) {
      try {
        const m = (
          JSON.parse(ani.text) as {
            data?: { Page?: { media?: { title?: { native?: string } }[] } };
          }
        ).data?.Page?.media?.[0];
        native = m?.title?.native ?? null;
      } catch {
        native = null;
      }
    }
    if (native) {
      const nq = vol ? `${native} ${vol}` : native;
      for (const k of [`bw:${nq}`, `bw:${native}`]) {
        const a = byKey.get(k);
        if (a) searches.unshift(a);
      }
    }
    const cands: Candidate[] = [];
    for (const a of searches)
      for (const c of a.text ? parseBwList(a.text) : [])
        if (!cands.some((x) => x[0] === c[0])) cands.push(c);
    const qtitle = native && !n.japanese ? (vol ? `${native} ${vol}` : native) : q1;
    const pool = closeTitles(
      qtitle,
      cands.filter((c) => /\/de[0-9a-f-]{20,}/.test(c[0])),
    );
    const pick = pickByVolume(qtitle, pool, false, (c) => /\/de[0-9a-f-]{20,}/.test(c[0]));
    const firstFile = s.first ? path.join(dir, 'firsts', s.first) : null;
    const firstHash =
      firstFile && fs.existsSync(firstFile) ? await phash(fs.readFileSync(firstFile)) : null;
    const cs: Cand[] = [];
    for (const [url, title] of cands.slice(0, 8)) {
      const d = byUrl.get(url);
      const detail = d?.text ? parseBwDetail(d.text) : null;
      const imgUrl = d?.text
        ? (/<meta property="og:image" content="([^"]+)"/.exec(d.text)?.[1] ?? null)
        : null;
      const img = imgUrl ? byUrl.get(imgUrl) : undefined;
      const h = img?.b64 ? await phash(Buffer.from(img.b64, 'base64')) : null;
      cs.push({
        url,
        title,
        detailTitle: detail?.title ?? null,
        credits: detail?.credits ?? [],
        image: img?.b64 ? `data:image/jpeg;base64,${img.b64}` : null,
        distance: h && firstHash ? hamming(h, firstHash) : null,
      });
    }
    const picked = pick
      ? (cs.find((c) => c.url === pick[0]) ?? {
          url: pick[0],
          title: pick[1],
          detailTitle: null,
          credits: [],
          image: null,
          distance: null,
        })
      : null;
    const label = labels[s.rel];
    const row = {
      i,
      stratum: s.stratum,
      rel: s.rel,
      names: n,
      native,
      qtitle,
      pick: picked
        ? {
            url: picked.url,
            title: picked.title,
            distance: picked.distance,
            credits: picked.credits,
          }
        : null,
      volumeInPick: picked ? (vol ? nums(picked.title).has(Number(n.volume)) : null) : null,
      cands: cs.map((c) => ({ url: c.url, title: c.title, distance: c.distance })),
      label: label ?? null,
      right: label ? (label.bw ?? null) === (picked?.url ?? null) : null,
    };
    out.push(row);
    const pageImg =
      firstFile && fs.existsSync(firstFile)
        ? `data:image/jpeg;base64,${(
            await sharp(fs.readFileSync(firstFile), { failOn: 'none' })
              .resize(160)
              .jpeg({ quality: 70 })
              .toBuffer()
              .catch(() => Buffer.alloc(0))
          ).toString('base64')}`
        : '';
    html += `<div class="u" id="u${i}"><div class="n"><b>#${i} ${s.stratum}</b><br>${s.rel.replace(/&/g, '&amp;').replace(/</g, '&lt;')}<br>→ ${n.title} | ${vol} | ${n.authors.join('、')}${native ? `<br>AniList: ${native}` : ''}</div>${pageImg ? `<img src="${pageImg}">` : '<div>(no first page)</div>'}`;
    for (const [k, c] of cs.slice(0, 4).entries())
      html += `<div class="c ${picked?.url === c.url ? 'pick' : ''}">${c.image ? `<img src="${c.image}">` : '<div>(no cover)</div>'}<br><b>${k + 1}</b> ${c.title}<br>d=${c.distance ?? '?'}<br>${c.credits.map((x) => `${x.role}:${x.name}`).join(' ')}<br><small>${c.url.slice(23, 60)}</small></div>`;
    html += '</div>';
  }
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(dir, 'evidence.html'), html);
  const rows = out as {
    stratum: string;
    pick: unknown;
    right: boolean | null;
    native: string | null;
  }[];
  const by = (k: string) => rows.filter((r) => r.stratum === k);
  console.log(
    JSON.stringify(
      Object.fromEntries(
        ['english', 'ja-title', 'ja-people', 'discord', 'archive'].map((k) => [
          k,
          {
            n: by(k).length,
            picked: by(k).filter((r) => r.pick).length,
            native: by(k).filter((r) => r.native).length,
            right: by(k).filter((r) => r.right === true).length,
            wrong: by(k).filter((r) => r.right === false).length,
          },
        ]),
      ),
      null,
      1,
    ),
  );
}
void main();
