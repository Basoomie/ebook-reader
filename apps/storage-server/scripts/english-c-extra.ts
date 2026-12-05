/**
 * English books part C: the text one copy of a labeled pair has that the other lacks, printed as
 * passages (for judging a pair by eye).  npx tsx scripts/english-c-extra.ts <A> <B> [--min 40]
 */
import fs from 'fs';
import path from 'path';
import { WORDS_BUNDLE } from '../src/counts/words-bundle';
import { wordKey } from '../src/cleanup/en/shingles';

const root = 'C:/Data/Projects/local-ttsu/.tmp-e2e/english-c';
const index = JSON.parse(fs.readFileSync(`${root}/labeled-index.json`, 'utf8')) as Record<
  string,
  { path: string }
>;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const bundle = require(WORDS_BUNDLE) as {
  bookWordsForServer(b: Blob, o?: unknown): Promise<{ words: string[] }>;
};
const W = 8;
async function words(id: string): Promise<string[]> {
  const buf = fs.readFileSync(path.join(`${root}/files/english`, index[id].path));
  return (await bundle.bookWordsForServer(new Blob([buf]))).words;
}
function shingles(ws: string[]): Set<string> {
  const k = ws.map(wordKey);
  const out = new Set<string>();
  for (let i = 0; i + W <= k.length; i++) out.add(k.slice(i, i + W).join(' '));
  return out;
}
function extra(a: string[], bSet: Set<string>, min: number, label: string) {
  const k = a.map(wordKey);
  const missing = new Uint8Array(a.length);
  for (let i = 0; i + W <= k.length; i++)
    if (!bSet.has(k.slice(i, i + W).join(' '))) missing[i] = 1;
  // A word is "extra" when every window over it is missing.
  const runs: [number, number][] = [];
  let s = -1;
  for (let i = 0; i <= a.length; i++) {
    const m = i < a.length && missing[i];
    if (m && s < 0) s = i;
    if (!m && s >= 0) {
      if (i - s >= min) runs.push([s, i + W - 1]);
      s = -1;
    }
  }
  const total = runs.reduce((n, [x, y]) => n + (y - x), 0);
  console.log(
    `\n== only in ${label}: ${runs.length} passages of ${min}+ words, ${total} words of ${a.length}`,
  );
  for (const [x, y] of runs) {
    const at = ((100 * x) / a.length).toFixed(1);
    const text = a.slice(x, Math.min(y, a.length));
    console.log(
      `  at ${at} % (${y - x} words): ${text.slice(0, 22).join(' ')} … ${text.slice(-10).join(' ')}`,
    );
  }
}
async function main() {
  const [A, B] = process.argv.slice(2);
  const i = process.argv.indexOf('--min');
  const min = i > 0 ? Number(process.argv[i + 1]) : 40;
  const [wa, wb] = [await words(A), await words(B)];
  extra(wa, shingles(wb), min, A);
  extra(wb, shingles(wa), min, B);
}
void main();
