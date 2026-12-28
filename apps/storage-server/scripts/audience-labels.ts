/**
 * Learns which imprints are written for one side (rules v7, docs/design/readers-filter.md) from
 * copies of the live databases and writes src/audience/labels.ts. Run it only for a deliberate
 * rules change, on copies, and measure the change before merging it.
 *
 *   npx ts-node -T scripts/audience-labels.ts <ttsu.db copy> <cleanup.db copy> <cleanup cache dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { migrate } from '../src/db/migrations';
import { saveFacts } from '../src/audience/store';
import { readLibrary } from '../src/audience/read';
import { F, K, M, WOMENS_LABELS, itemsOf, ownClues, workFactsKey } from '../src/audience/rules';

const SEX = M | F;
const NOVEL = '小説';

/** Labels taken from what their publisher says, or known adult and romance labels. */
const KNOWN: [string, number][] = [
  ['グラストnovels', M],
  ['美少女文庫', M],
  ['ベリーズファンタジー', F],
  ['蜜猫文庫', F],
  ['スターツ出版文庫', F],
];
const MENS = [
  '二次元ドリーム文庫',
  '二次元ぷち文庫',
  'あとみっく文庫',
  'オシリス文庫',
  'キルタイム',
];

class Tally {
  readonly sides = new Map<string, Map<number, number>>();
  readonly works = new Map<string, Set<string>>();
  add(label: string, side: number, work = '') {
    const c = this.sides.get(label) ?? new Map<number, number>();
    this.sides.set(label, c.set(side, (c.get(side) ?? 0) + 1));
    this.works.set(label, (this.works.get(label) ?? new Set<string>()).add(work));
  }
  /** The side of a label with at least 20 books and 98 % of them on it. */
  *oneSided(): Iterable<[string, number, number]> {
    for (const [label, c] of this.sides) {
      const total = [...c.values()].reduce((a, b) => a + b, 0);
      const [side, n] = [...c].sort((a, b) => b[1] - a[1])[0];
      if (total >= 20 && n / total >= 0.98) yield [label, side, total];
    }
  }
}

async function main() {
  const [ttsuFile, cleanupFile, cache] = process.argv.slice(2);
  const ttsu = new Database(ttsuFile);
  migrate(ttsu);
  const cleanup = new Database(cleanupFile, { readonly: true });
  const { books, works } = await readLibrary({
    ttsu,
    cleanup,
    cache,
    novels: true,
    full: true,
    pages: 32,
    save: (f) => saveFacts(ttsu, f),
    progress: (d, n) => d % 2000 === 0 && console.log(`${d} of ${n} read`),
  });
  const shelf = new Tally();
  const any = new Tally();
  const manga = new Tally();
  const all = new Map<string, number>();
  for (const it of itemsOf(books)) {
    const { book: b, imprint } = it;
    const novel = it.kind === 'LN' || (!b.english && it.kind === 'other' && b.tags.includes(NOVEL));
    if (!imprint || !(novel || it.kind === 'manga')) continue;
    const clues = ownClues(
      b,
      it.format,
      it.kind === 'manga' ? works.get(workFactsKey(b)) : undefined,
    );
    const id = b.bookwalker
      ?.replace(/^\/+|\/+$/g, '')
      .split('/')
      .pop()
      ?.replace(/^de/, '');
    if (
      b.page?.tags.some((t) => ['BL', 'TL', 'ボーイズラブ', 'ティーンズラブ'].includes(t)) &&
      id &&
      b.online?.url?.includes(id)
    )
      clues.set('bw', (clues.get('bw') ?? 0) | F);
    const sides = new Set([...clues.values()].map((v) => v & SEX).filter(Boolean));
    if (it.kind === 'manga') {
      if (sides.size === 1) manga.add(imprint, [...sides][0], b.seriesName ?? it.group ?? b.title);
      continue;
    }
    all.set(imprint, (all.get(imprint) ?? 0) + 1);
    if (b.page?.big) continue;
    const bw = clues.get('bw');
    if (it.kind === 'LN' && bw) shelf.add(imprint, bw & SEX || K);
    if (sides.size === 1) any.add(imprint, [...sides][0]);
  }
  const novels = new Map<string, number>();
  for (const [l, side] of shelf.oneSided()) if (side !== SEX) novels.set(l, side);
  for (const [l, side] of KNOWN) novels.set(l, side);
  // A BL / TL genre can only ever say "female": a clue on at least half of the label's books.
  for (const [l, side, n] of any.oneSided())
    if (!novels.has(l) && n * 2 >= all.get(l)! && side !== SEX) novels.set(l, side);
  for (const l of MENS) novels.set(l, M);
  for (const l of WOMENS_LABELS) if (!any.sides.get(l)?.get(M)) novels.set(l, F);
  const mangas = new Map<string, number>();
  for (const [l, side] of manga.oneSided())
    if (
      side !== SEX &&
      manga.works.get(l)!.size >= 5 &&
      !l.includes('ジーンシリーズ') &&
      !l.startsWith('百合姫')
    )
      mangas.set(l, side);
  const list = (m: Map<string, number>, side: number) =>
    [...m]
      .filter(([, s]) => s === side)
      .map(([l]) => l)
      .sort()
      .map((l) => `    ${JSON.stringify(l).replace(/^"|"$/g, "'")},`)
      .join('\n');
  const block = (m: Map<string, number>) =>
    [
      ['men', M],
      ['women', F],
      ['children', K],
    ]
      .map(([name, side]) => `  ${name}: [\n${list(m, side as number)}\n  ],`)
      .join('\n');
  fs.writeFileSync(
    path.join(__dirname, '..', 'src', 'audience', 'labels.ts'),
    `/**
 * The imprints written for one side: at least 98 % of their books with a clue of their own are on
 * it, 20 books or more (manga: 5 works or more), plus the known labels of
 * scripts/audience-labels.ts, which wrote this list from the live library of 2026-12-27.
 */
import { F, K, M } from './sides';
import type { Imprints } from './rules';

const NOVELS = {
${block(novels)}
};

const MANGA = {
${block(mangas)}
};

const sides = (l: { men: string[]; women: string[]; children: string[] }): Map<string, number> =>
  new Map([
    ...l.men.map((x): [string, number] => [x, M]),
    ...l.women.map((x): [string, number] => [x, F]),
    ...l.children.map((x): [string, number] => [x, K]),
  ]);

export const IMPRINTS: Imprints = { novels: sides(NOVELS), manga: sides(MANGA) };
`,
  );
  console.log(`novels ${novels.size}, manga ${mangas.size}`);
}

void main();
