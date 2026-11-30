/**
 * Manga part C, stop 1: the identification sample. From manga-c-plan.ts's report, a stratified,
 * seeded draw of the books the import would convert (Japanese names with and without people,
 * English/romaji/garbled names, Discord's folders, archives and Kindle files), and for it:
 *   sample.json   the drawn books with what their names say;
 *   firsts.txt    their first pictures' paths, NUL-separated (copied on the NAS with ionice);
 *   probe.cjs     a Node program the fetch container runs (docker exec: its VPN, one request at a
 *                 time at BOOK☆WALKER's pace): AniList for each English series name, BOOK☆WALKER's
 *                 search for each book (title + volume, then title alone), the detail pages and
 *                 covers of the first candidates. It prints the answers as JSON; nothing else.
 * Fetches nothing itself.
 *
 *   npx ts-node --transpile-only scripts/manga-c-sample.ts <plan.json> <outdir> [count] [seed]
 */
import fs from 'fs';
import path from 'path';
import { pyQuote } from '../src/cleanup/stage4/pick';

const [, , planFile, outDir, countArg, seedArg] = process.argv;
const plan = JSON.parse(fs.readFileSync(planFile, 'utf8')) as {
  units: {
    kind: string;
    rel: string;
    pages: number;
    listed: string | null;
    hold: string | null;
    first: string | null;
    names: {
      title: string;
      volume: number | null;
      part: string | null;
      authors: string[];
      japanese: boolean;
      series: string | null;
    };
  }[];
  files: {
    rel: string;
    kind: string;
    format: string;
    names: {
      title: string;
      volume: number | null;
      japanese: boolean;
      authors: string[];
      series: string | null;
    };
  }[];
};
const count = Number(countArg ?? 120);
let seed = Number(seedArg ?? 20261130);
const rnd = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const shuffle = <T>(xs: T[]) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
type Pick = {
  stratum: string;
  rel: string;
  kind: string;
  first: string | null;
  names: (typeof plan.units)[number]['names'];
};
const books = plan.units.filter((u) => !u.listed && u.hold !== 'webpage');
const stratum = (u: (typeof books)[number]) =>
  u.rel.startsWith('Discord/')
    ? 'discord'
    : !u.names.japanese
      ? 'english'
      : u.names.authors.length
        ? 'ja-people'
        : 'ja-title';
const want: Record<string, number> = {
  english: Math.round(count * 0.3),
  'ja-title': Math.round(count * 0.3),
  'ja-people': Math.round(count * 0.2),
  discord: Math.round(count * 0.12),
};
const picks: Pick[] = [];
for (const [s, n] of Object.entries(want)) {
  // At most 3 volumes of one series folder (series repeat their name forms).
  const per = new Map<string, number>();
  for (const u of shuffle(books.filter((b) => stratum(b) === s))) {
    if (picks.filter((p) => p.stratum === s).length >= n) break;
    const series = u.rel.split('/').slice(0, 2).join('/');
    if ((per.get(series) ?? 0) >= 3) continue;
    per.set(series, (per.get(series) ?? 0) + 1);
    picks.push({ stratum: s, rel: u.rel, kind: u.kind, first: u.first, names: u.names });
  }
}
// Archives and Kindle files: their names only (their first page needs the archive).
for (const f of shuffle(
  plan.files.filter((x) => ['archive', 'book'].includes(x.kind) && !/PDF/.test(x.format)),
).slice(0, count - picks.length))
  picks.push({
    stratum: 'archive',
    rel: f.rel,
    kind: f.kind,
    first: null,
    names: { ...f.names, part: null } as Pick['names'],
  });

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'sample.json'), JSON.stringify(picks, null, 1));
fs.writeFileSync(
  path.join(outDir, 'firsts.txt'),
  picks
    .filter((p) => p.first)
    .map((p) => p.first)
    .join('\0') + '\0',
);

// The probe: AniList per English series folder; BOOK☆WALKER per book.
const english = [
  ...new Set(picks.filter((p) => !p.names.japanese && p.names.series).map((p) => p.names.series!)),
];
const requests: { key: string; kind: string; url: string; body?: string }[] = [];
const ANILIST = `query ($s: String) { Page(perPage: 5) { media(search: $s, type: MANGA) { id format title { romaji english native } synonyms staff(perPage: 8) { edges { role node { name { full native } } } } } } }`;
for (const s of english) {
  const clean = s.replace(/\b(v|vol)\s*\d+.*$/i, '').trim();
  requests.push({
    key: `anilist:${s}`,
    kind: 'anilist',
    url: 'https://graphql.anilist.co',
    body: JSON.stringify({ query: ANILIST, variables: { s: clean } }),
  });
}
for (const p of picks) {
  const t = p.names.title;
  if (!t) continue;
  const v = p.names.part ?? (p.names.volume !== null ? String(p.names.volume) : '');
  if (v)
    requests.push({
      key: `bw:${t} ${v}`,
      kind: 'bw-search',
      url: `https://bookwalker.jp/search/?word=${pyQuote(`${t} ${v}`)}`,
    });
  requests.push({
    key: `bw:${t}`,
    kind: 'bw-search',
    url: `https://bookwalker.jp/search/?word=${pyQuote(t)}`,
  });
}
const uniq = [...new Map(requests.map((r) => [r.key, r])).values()];
// String.raw: the program's own escapes (\n, \/ in its regex) are written as they are.
const js = String.raw`const R=${JSON.stringify(uniq)};
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const fs=require('fs');const OUT='/out/probe-out.jsonl';
// Resumable: what an earlier run answered (any HTTP status) is not asked again.
const done=new Set();if(fs.existsSync(OUT))for(const l of fs.readFileSync(OUT,'utf8').split('\n')){if(!l.trim())continue;try{const o=JSON.parse(l);if(o.status)done.add(o.url+'|'+(o.key||''));if(o.status)done.add(o.url);}catch{}}
let n=done.size;let netFails=0;
const emit=(o)=>{done.add(o.url);done.add(o.url+'|'+(o.key||''));fs.appendFileSync(OUT,JSON.stringify(o)+'\n');fs.writeFileSync('/out/probe.count',String(++n));};
const get=async(u,opt={})=>{try{const r=await fetch(u,{...opt,signal:AbortSignal.timeout(30000)});netFails=0;return r;}catch(e){if(++netFails>=3){fs.writeFileSync('/out/probe.count','NET '+n);process.exit(3);}throw e;}};
const H={'User-Agent':UA,'Accept-Language':'ja,en;q=0.5'};
async function details(body){const m=[...body.matchAll(/<a href="(https:\/\/bookwalker\.jp\/de[0-9a-f-]{20,}\/)"\s+class="m-book-item__title"/g)].slice(0,3).map(x=>x[1]);
for(const u of m){let h=null;if(!done.has(u)){await sleep(4000);try{const d=await get(u,{headers:H});h=await d.text();emit({key:'bw-detail:'+u,kind:'bw-detail',url:u,status:d.status,text:h});}catch(e){continue;}}
else{const prev=fs.readFileSync(OUT,'utf8').split('\n').find(l=>l.includes('"url":"'+u+'"')&&l.includes('"kind":"bw-detail"'));h=prev?JSON.parse(prev).text:null;}
const im=h&&/<meta property="og:image" content="([^"]+)"/.exec(h);if(im&&!done.has(im[1])){await sleep(2000);try{const c=await get(im[1],{headers:{'User-Agent':UA}});const bb=Buffer.from(await c.arrayBuffer());emit({key:'img:'+im[1],kind:'img',url:im[1],status:c.status,b64:bb.toString('base64')});}catch(e){}}}}
(async()=>{for(const r of R){if(done.has(r.url+'|'+r.key)){continue;}const t=Date.now();try{const res=await get(r.url,r.body?{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json','User-Agent':UA},body:r.body}:{headers:H});const body=await res.text();emit({...r,body:undefined,status:res.status,ms:Date.now()-t,text:body});
if(r.kind==='bw-search'&&res.ok)await details(body);if(res.status===429||res.status===403)await sleep(60000);}
catch(e){}await sleep(r.kind==='anilist'?1500:4000);}
fs.writeFileSync('/out/probe.count','DONE '+n);fs.writeFileSync('/out/probe-done','1');})();`;
fs.writeFileSync(path.join(outDir, 'probe.cjs'), js);
const by = picks.reduce<Record<string, number>>(
  (a, p) => ((a[p.stratum] = (a[p.stratum] ?? 0) + 1), a),
  {},
);
console.log(
  picks.length,
  'books',
  by,
  uniq.length,
  'first requests,',
  english.length,
  'English series',
);
