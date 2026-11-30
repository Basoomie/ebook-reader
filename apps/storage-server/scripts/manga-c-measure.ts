/**
 * Manga part C, stop 1: the identification measured on the labeled sample, with the shipped code.
 * Each sample book goes through identify-pictures.ts's `identifyStep` with a real FetchQueue in a
 * scratch cleanup.db; the queue's requests are answered from the probe's saved answers
 * (probe-out*.jsonl from a container on the fetch VPN: AniList, BOOK☆WALKER's searches, detail
 * pages and covers). A request the probe never asked leaves that book "needs a probe" and goes to
 * probe-next.json (the next probe round's requests). The library route uses the libraries'
 * export (library.jsonl, from the reader's snapshot copies). Fetches nothing.
 *
 * Writes results.json (per book: names, the decision, the record, the cover distance, every
 * candidate the searches answered, the label and right/wrong) and evidence.html (the book's first
 * page beside each candidate's cover, title and credits: the sheet the labels are made from).
 *
 *   npx ts-node --transpile-only scripts/manga-c-measure.ts <dir> [labels.json] [--max-bits N]
 *
 * <dir> holds sample/sample.json, sample/probe.cjs (round 1's requests), firsts/, library.jsonl
 * and probe-out*.jsonl.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { bookNames } from '../src/cleanup/arrivals/identify-names';
import {
  identifyStep,
  nameKey,
  coverDistance,
  scanHashes,
  storeHashes,
  type IdentifyState,
  type LibraryManga,
} from '../src/cleanup/arrivals/identify-pictures';
import { openCleanupDatabase } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { parseBwDetail, parseBwList } from '../src/cleanup/stage4/parse';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { brotliCompressSync } from 'zlib';

const args = process.argv.slice(2);
const dir = args[0];
const labelsFile = args[1] && !args[1].startsWith('--') ? args[1] : null;
const maxBits = Number(args[args.indexOf('--max-bits') + 1] || 0) || 12;

type Sample = {
  stratum: string;
  rel: string;
  kind: string;
  first: string | null;
};
const sample = JSON.parse(
  fs.readFileSync(path.join(dir, 'sample', 'sample.json'), 'utf8'),
) as Sample[];

type Ans = { key: string; kind: string; url: string; status?: number; text?: string; b64?: string };
const answers: Ans[] = [];
for (const f of fs.readdirSync(dir).filter((x) => /^probe-out.*\.jsonl$/.test(x)))
  for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n'))
    if (line.trim()) answers.push(JSON.parse(line) as Ans);
const norm = (u: string) => {
  try {
    return decodeURIComponent(u.replace(/\+/g, ' '));
  } catch {
    return u;
  }
};
const byUrl = new Map<string, Ans>();
for (const a of answers) if (a.kind !== 'anilist') byUrl.set(norm(a.url), a);
// AniList's answers by the search string asked (the probe's requests carry the body).
const asked: { key: string; kind: string; url: string; body?: string }[] = [];
for (const f of fs.readdirSync(path.join(dir, 'sample')).filter((x) => /^probe.*\.cjs$/.test(x))) {
  const s = fs.readFileSync(path.join(dir, 'sample', f), 'utf8');
  asked.push(...(eval(s.slice(s.indexOf('['), s.indexOf('];') + 1)) as typeof asked));
}
for (const f of fs.readdirSync(dir).filter((x) => /^probe-next.*\.asked\.json$/.test(x)))
  asked.push(...(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as typeof asked));
const anilistBy = new Map<string, Ans>();
const answerByKey = new Map(answers.map((a) => [a.key, a]));
for (const r of asked)
  if (r.kind === 'anilist' && r.body) {
    const a = answerByKey.get(r.key);
    const s = (JSON.parse(r.body) as { variables: { s: string } }).variables.s;
    if (a) anilistBy.set(s, a);
  }
// Round 3's AniList answers carry the search string asked.
for (const a of answers as (Ans & { s?: string })[])
  if (a.kind === 'anilist' && a.s !== undefined && (a.status ?? 0) < 400) anilistBy.set(a.s, a);

const labels: Record<string, { bw: string | null; note?: string }> =
  labelsFile && fs.existsSync(labelsFile) ? JSON.parse(fs.readFileSync(labelsFile, 'utf8')) : {};

/** The libraries' manga series by name key, as `ArrivalRun.libraryManga` builds it. */
function libraryManga(): Map<string, LibraryManga[]> {
  const rows = fs
    .readFileSync(path.join(dir, 'library.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map(
      (l) => JSON.parse(l) as { lib: string; series: string | null; authors: string; tags: string },
    );
  // manga-library: the library whose books are nearly all manga (the move's target).
  const per = new Map<string, { n: number; manga: number }>();
  const isManga = (t: string) => t.split(',').some((x) => x === 'マンガ' || x === '画像のみ');
  for (const r of rows) {
    const p = per.get(r.lib) ?? { n: 0, manga: 0 };
    p.n++;
    if (isManga(r.tags ?? '')) p.manga++;
    per.set(r.lib, p);
  }
  const mangaLibs = new Set([...per].filter(([, p]) => p.manga / p.n > 0.8).map(([k]) => k));
  const map = new Map<string, LibraryManga[]>();
  for (const r of rows) {
    if (!r.series) continue;
    if (!mangaLibs.has(r.lib) && !isManga(r.tags ?? '')) continue;
    const k = nameKey(r.series);
    const authors = (r.authors ?? '').split(' & ').filter(Boolean);
    const list = map.get(k) ?? [];
    if (!list.some((x) => x.authors.join('&') === authors.join('&')))
      list.push({ series: r.series, authors });
    map.set(k, list);
  }
  return map;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const thumb = async (b: Buffer) =>
  `data:image/jpeg;base64,${(
    await sharp(b, { failOn: 'none' })
      .resize(170)
      .jpeg({ quality: 70 })
      .toBuffer()
      .catch(() => Buffer.alloc(0))
  ).toString('base64')}`;

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ttsu-mc-measure-'));
  const db = openCleanupDatabase(path.join(tmp, 'cleanup.db'));
  const q = new FetchQueue(db, path.join(tmp, 'cache'), () => getSettings(db).fetch);
  const manga = libraryManga();
  let clock = Date.now();
  const next: { key: string; kind: string; url: string; body?: string }[] = [];
  const out: Record<string, unknown>[] = [];
  let html = `<!doctype html><meta charset="utf-8"><style>body{font:13px sans-serif;margin:8px}
.u{display:flex;gap:8px;border-bottom:2px solid #888;padding:6px 0;align-items:flex-start}
.u img{height:230px;border:1px solid #ccc}.c{width:175px}.n{width:280px}.pick{outline:4px solid #e60}
.ok{color:#060}.no{color:#a00}</style>`;
  for (let i = 0; i < sample.length; i++) {
    const s = sample[i];
    const names = bookNames(s.rel.split('/').filter(Boolean));
    const firstFile = s.first ? path.join(dir, 'firsts', s.first) : null;
    const firstBytes = firstFile && fs.existsSync(firstFile) ? fs.readFileSync(firstFile) : null;
    // Only page 1 was copied for the sample (the shipped step reads the first three pages).
    const pageHashes = firstBytes ? await scanHashes([firstBytes]) : [];
    let st: IdentifyState = { names, step: 'start', pageHashes };
    const missing: string[] = [];
    const deps = {
      db,
      queue: q,
      manga: () => manga,
      coverMaxBits: maxBits,
      anilist: () => true,
      libraryId: 'lib',
    };
    for (let k = 0; k < 12 && st.step !== 'decided' && !missing.length; k++) {
      st = await identifyStep(deps, i + 1, path.join(tmp, 'none.epub'), st, s.kind === 'webpage');
      for (let j = 0; j < 10; j++) {
        clock += 60_000;
        const got = q.claim(clock, 0, '1.6.0').requests;
        if (!got.length) break;
        for (const c of got) {
          let a: Ans | undefined;
          if (c.url.includes('anilist')) {
            const v = (JSON.parse(c.body ?? '{}') as { variables?: { s?: string } }).variables?.s;
            a = v !== undefined ? anilistBy.get(v) : undefined;
            if (!a)
              next.push({ key: `anilist:${v}`, kind: 'anilist', url: c.url, body: c.body ?? '' });
          } else {
            a = byUrl.get(norm(c.url));
            if (!a)
              next.push({
                key: `${c.url.includes('/search/') ? 'bw' : c.url.includes('rimg') ? 'img' : 'bw-detail'}:${norm(c.url)}`,
                kind: c.url.includes('/search/')
                  ? 'bw-search'
                  : c.url.includes('rimg') || /\.(jpe?g|png|webp)/i.test(c.url)
                    ? 'img'
                    : 'bw-detail',
                url: c.url,
              });
          }
          if (!a) {
            // Drained from the queue (the book stops here), so no later book claims it again.
            missing.push(c.url);
            q.report(
              c.id,
              c.leaseToken,
              { status: 404, ms: 1, error: null, body: null, encoding: null },
              clock,
            );
            continue;
          }
          const body = a.b64 ? Buffer.from(a.b64, 'base64') : Buffer.from(a.text ?? '');
          q.report(
            c.id,
            c.leaseToken,
            {
              status: a.status ?? 200,
              ms: 1,
              error: null,
              body: brotliCompressSync(body),
              encoding: 'br',
            },
            clock,
          );
        }
      }
    }
    // Every candidate the searches answered (for the evidence sheet), with its cover distance.
    const cands: {
      url: string;
      title: string;
      credits: string;
      distance: number | null;
      img: string | null;
    }[] = [];
    const lists = answers.filter(
      (x) =>
        x.kind === 'bw-search' &&
        [st.query, names.title].some(
          (t) => t && norm(x.url).endsWith(`word=${t}`.replace(/\s+/g, ' ')),
        ),
    );
    // The series lists those searches lead to (BOOK☆WALKER shows a manga as one series result).
    for (const a of [...lists])
      for (const [url] of a.text ? parseBwList(a.text).slice(0, 8) : [])
        if (/\/series\//.test(url)) {
          const l = byUrl.get(norm(url));
          if (l) lists.unshift(l);
        }
    for (const a of lists)
      for (const [url, title] of a.text ? parseBwList(a.text) : [])
        if (/\/de[0-9a-f-]{20,}/.test(url) && !cands.some((c) => c.url === url)) {
          const d = byUrl.get(norm(url));
          const det = d?.text ? parseBwDetail(d.text) : null;
          const imgUrl = d?.text
            ? (/<meta property="og:image" content="([^"]+)"/.exec(d.text)?.[1] ?? null)
            : null;
          const img = imgUrl ? byUrl.get(norm(imgUrl)) : undefined;
          const ib = img?.b64 ? Buffer.from(img.b64, 'base64') : null;
          const h = ib ? await storeHashes(ib) : [];
          cands.push({
            url,
            title: det?.title || title,
            credits: (det?.credits ?? []).map((x) => `${x.role}:${x.name}`).join(' '),
            distance: coverDistance(h, pageHashes),
            img: ib ? await thumb(ib) : null,
          });
        }
    // The sheet shows the closest covers first (the pick is outlined wherever it falls).
    cands.sort((x, y) => (x.distance ?? 99) - (y.distance ?? 99));
    const label = labels[s.rel];
    const chosen =
      st.identity?.how === 'bookwalker' ? (st.identity.record?.url ?? st.pick?.url ?? null) : null;
    const row = {
      i,
      stratum: s.stratum,
      kind: s.kind,
      rel: s.rel,
      names,
      native: st.native ?? null,
      query: st.query ?? null,
      step: st.step,
      how: st.identity?.how ?? null,
      identity: st.identity ?? null,
      held: st.held ?? null,
      pick: st.pick ?? null,
      distance: st.identity?.record?.distance ?? null,
      missing,
      cands: cands.map(({ img: _img, ...c }) => c),
      label: label ?? null,
      // Right: the automatic record is the labeled one (a library identity is checked by title).
      right:
        label && st.step === 'decided'
          ? st.identity
            ? st.identity.how === 'bookwalker'
              ? label.bw === chosen
              : label.bw !== undefined
            : null
          : null,
    };
    out.push(row);
    const page = firstBytes ? await thumb(firstBytes) : null;
    html += `<div class="u" id="u${i}"><div class="n"><b>#${i} ${s.stratum}</b><br>${esc(s.rel)}<br>→ ${esc(names.title)} | ${names.volume ?? names.part ?? ''} | ${esc(names.authors.join('、'))}${st.native ? `<br>AniList: ${esc(st.native)}` : ''}<br><span class="${st.identity ? 'ok' : 'no'}">${st.identity ? `${st.identity.how}: ${esc(st.identity.title)}` : esc(st.held ?? (missing.length ? 'needs a probe' : st.step))}</span></div>${page ? `<img src="${page}">` : '<div>(no first page)</div>'}`;
    for (const [k, c] of cands.slice(0, 5).entries())
      html += `<div class="c ${chosen === c.url || st.pick?.url === c.url ? 'pick' : ''}">${c.img ? `<img src="${c.img}">` : '<div>(no cover)</div>'}<br><b>${k + 1}</b> ${esc(c.title)}<br>d=${c.distance ?? '?'}<br>${esc(c.credits)}<br><small>${esc(c.url.slice(23, 61))}</small></div>`;
    html += '</div>';
  }
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(dir, 'evidence.html'), html);
  const uniq = [...new Map(next.map((r) => [r.key, r])).values()];
  fs.writeFileSync(path.join(dir, 'probe-next.json'), JSON.stringify(uniq, null, 1));
  type Row = (typeof out)[number] & {
    stratum: string;
    how: string | null;
    held: string | null;
    right: boolean | null;
    missing: string[];
  };
  const rows = out as Row[];
  const strata = [...new Set(rows.map((r) => r.stratum))];
  const sum = (rs: Row[]) => ({
    n: rs.length,
    library: rs.filter((r) => r.how === 'library').length,
    bookwalker: rs.filter((r) => r.how === 'bookwalker').length,
    held: rs.filter((r) => !r.how && !r.missing.length).length,
    needsProbe: rs.filter((r) => r.missing.length).length,
    right: rs.filter((r) => r.right === true).length,
    wrong: rs.filter((r) => r.right === false).length,
  });
  console.log(
    JSON.stringify(
      {
        maxBits,
        all: sum(rows),
        ...Object.fromEntries(strata.map((k) => [k, sum(rows.filter((r) => r.stratum === k))])),
        nextProbe: uniq.length,
      },
      null,
      1,
    ),
  );
}
void main();
