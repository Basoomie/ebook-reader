/**
 * English books part C: the English stage-2 gate on part B's labeled books, read from the real
 * files by the server's own reader (file-metadata.ts with en/file-facts.ts), each book as the
 * import leaves it in Calibre: the title and authors Calibre takes from the file.
 *
 *   npx ts-node --transpile-only scripts/english-c-gate.ts --files <dir> --index <labeled-index.json>
 *     --labels <english-b/labels> [--misses] [--write-labels <english/books.json>]
 */
import fs from 'fs';
import path from 'path';
import { readFileMetadata } from '../src/cleanup/file-metadata';
import { readEnFileFacts } from '../src/cleanup/en/file-facts';
import {
  calibreAuthorsFromFile,
  decideFileEn,
  proposeStage2En,
} from '../src/cleanup/en/stage2-rules';
import { evaluateGateEn, type EnLabel, type EnScoredBook } from '../src/cleanup/en/stage2-gate';
import { DEFAULT_SETTINGS } from '../src/cleanup/settings';
import type { CalibreFacts } from '../src/cleanup/stage2-rules';

const arg = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? '') : null;
};
const root = 'C:/Data/Projects/local-ttsu/.tmp-e2e';
const filesDir = arg('files') ?? `${root}/english-c/files/english`;
const indexFile = arg('index') ?? `${root}/english-c/labeled-index.json`;
const labelsDir = arg('labels') ?? `${root}/english-b/labels`;
const showMisses = process.argv.includes('--misses');

type Index = Record<string, { path: string; sha256: string; half: 'build' | 'held' }>;

async function main() {
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as Index;
  const labels = fs
    .readdirSync(labelsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(labelsDir, f), 'utf8')) as EnLabel[]);
  const out: Record<string, EnLabel> = {};
  const books: Record<'build' | 'held', EnScoredBook[]> = { build: [], held: [] };
  const series: string[] = [];
  let ill = 0;
  let illRight = 0;
  for (const l of labels) {
    const at = index[l.id];
    if (!at) throw new Error(`${l.id} is not in the index`);
    out[at.sha256] = { ...l, half: at.half };
    let file;
    try {
      file = await readFileMetadata(path.join(filesDir, at.path), { extra: readEnFileFacts });
    } catch (err) {
      console.log(`UNREADABLE ${l.id}: ${(err as Error).message}`);
      continue;
    }
    const cal: CalibreFacts = {
      title: file.title ?? '',
      titleSort: null,
      authors: calibreAuthorsFromFile(file.en?.creators ?? []),
      authorSort: null,
      tags: [],
      hasCover: !!file.cover,
      cover: file.cover,
      identifiers: {},
      publisher: file.publishers[0] ?? null,
      languages: ['eng'],
      illustrators: [],
    };
    const sourceName = path.basename(at.path);
    const proposals = proposeStage2En(cal, file, { calibreId: 1000 }, sourceName);
    books[at.half].push({ id: l.id, gold: { ...l, half: at.half }, cal, file, proposals });
    const d = decideFileEn(file, sourceName);
    if (d?.title.series)
      series.push(
        `${l.id}\t${d.title.series.name}\t${d.title.series.number ?? ''}\t${String(l.series ?? '')}\t${String(l.number ?? '')}`,
      );
    const ip = proposals.find((p) => p.field === 'illustrator');
    if (ip) {
      ill++;
      const want = new Set((l.illustrators ?? []).map((x) => x.toLowerCase()));
      const got = (ip.new as string[]).map((x) => x.toLowerCase());
      const right = got.length === want.size && got.every((x) => want.has(x));
      if (right) illRight++;
      else
        console.log(
          `ILLUSTRATOR ${l.id}: ours ${JSON.stringify(ip.new)} label ${JSON.stringify(l.illustrators ?? [])}`,
        );
    }
  }
  const s = { ...DEFAULT_SETTINGS };
  for (const half of ['build', 'held'] as const) {
    const g = evaluateGateEn(books[half], 0, s);
    const t = g.score.title.agree;
    const a = g.score.authors.agree;
    const pct = (x: number, n: number) => `${((100 * x) / Math.max(1, n)).toFixed(1)} %`;
    console.log(
      `${half}: ${g.labeled} books | TITLE ${t.applied}/${t.n} ${pct(t.applied, t.n)} (the file's ${t.file}/${t.n} ${pct(t.file, t.n)}, review ${t.review}) ${g.fields.title.ok ? 'passes' : 'FAILS: ' + g.fields.title.reason} | FIRST AUTHOR ${a.applied}/${a.n} ${pct(a.applied, a.n)} (the file's ${a.file}/${a.n}, review ${a.review}) ${g.fields.authors.ok ? 'passes' : 'FAILS: ' + g.fields.authors.reason} | other groups title ${g.score.title.conflict.n} authors ${g.score.authors.conflict.n}`,
    );
    if (showMisses)
      for (const m of g.misses)
        console.log(
          `  ${m.id} ${m.field}: ${JSON.stringify(m.value)}  LABEL ${JSON.stringify(m.label)}`,
        );
  }
  const all = evaluateGateEn([...books.build, ...books.held], 0, s);
  console.log(
    `both halves: title ${all.fields.title.ok ? 'passes' : all.fields.title.reason}; authors ${all.fields.authors.ok ? 'passes' : all.fields.authors.reason}; review share ${JSON.stringify(all.reviewShare)}`,
  );
  console.log(
    `illustrators proposed ${ill}, right ${illRight}; series read from ${series.length} files`,
  );
  const w = arg('write-labels');
  if (w) {
    fs.mkdirSync(path.dirname(w), { recursive: true });
    fs.writeFileSync(w, JSON.stringify(out, null, 1));
    console.log(`wrote ${Object.keys(out).length} labels to ${w}`);
  }
}
void main();
