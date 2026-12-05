/**
 * English books part C: the English stage-2 rules scored on part B's labeled books, from the
 * evidence part B stored for each file (OPF fields, front pages, the source file's name). No
 * EPUB is read: this is for writing the rules; the gate itself runs on the files.
 *
 *   npx ts-node --transpile-only scripts/english-c-measure.ts --root <.tmp-e2e/english-b>
 *     --half build|held [--misses] [--only B014,B015] [--series]
 */
import fs from 'fs';
import path from 'path';
import { decideEn, type EnFileFacts } from '../src/cleanup/en/decide';
import { personName, splitPeople, type EnCreator } from '../src/cleanup/en/names';
import { nameKeyEn, normEn, titleKeyEn } from '../src/cleanup/en/text';

interface Label {
  id: string;
  title: string;
  title_alt?: string[];
  authors: string[];
  authors_alt?: string[];
  authors_first_alt?: string[];
  illustrators?: string[];
  series: string | null;
  series_alt?: string[];
  number: number | string | null;
  number_alt?: (number | string)[];
  edition?: string;
}
interface Meta {
  tag: string;
  attrs: Record<string, string>;
  text: string;
}
interface Evidence {
  path: string;
  opf_meta: Meta[];
  front: { doc: string; text: string }[];
  copyright_pages?: { doc: string; text: string }[];
}

const arg = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? '') : null;
};
const root = arg('root') ?? 'C:/Data/Projects/local-ttsu/.tmp-e2e/english-b';
const half = arg('half') ?? 'build';
const only = arg('only')?.split(',') ?? null;
const showMisses = process.argv.includes('--misses');
const showSeries = process.argv.includes('--series');

const labels: Label[] = fs
  .readdirSync(path.join(root, 'labels'))
  .filter((f) => f.startsWith(half === 'held' ? 'held' : 'build') && f.endsWith('.json'))
  .sort()
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(root, 'labels', f), 'utf8')) as Label[]);

const PAGE_DOCS = 8;
const PAGE_CHARS = 3000;

/** The front pages part B stored, then its copyright pages (a document once, its longer text). */
function pagesOf(ev: Evidence): string[] {
  const docs = new Map<string, string>();
  for (const d of [...ev.front.slice(0, PAGE_DOCS), ...(ev.copyright_pages ?? [])]) {
    const text = d.text.slice(0, PAGE_CHARS);
    if ((docs.get(d.doc) ?? '').length < text.length) docs.set(d.doc, text);
  }
  return [...docs.values()];
}

function inputs(ev: Evidence) {
  const metas = ev.opf_meta;
  const types = new Map<string, string>();
  for (const m of metas) {
    if (m.tag === 'meta' && m.attrs.property === 'title-type' && m.attrs.refines)
      types.set(m.attrs.refines.replace(/^#/, ''), m.text.trim());
  }
  const titles = metas
    .filter((m) => m.tag === 'title' && m.text.trim() !== '')
    .map((m) => ({ text: m.text.trim(), type: (m.attrs.id && types.get(m.attrs.id)) || null }));
  const main = titles.find((t) => t.type === 'main') ?? titles[0] ?? null;
  const creators: EnCreator[] = metas
    .filter((m) => m.tag === 'creator' && m.text.trim() !== '')
    .map((m) => ({
      name: m.text.trim(),
      role: m.attrs.role ?? m.attrs['opf:role'] ?? null,
      fileAs: m.attrs['file-as'] ?? null,
    }));
  const meta = (name: string) =>
    metas.find((m) => m.tag === 'meta' && (m.attrs.name === name || m.attrs.property === name));
  const cs = meta('calibre:series');
  const ci = meta('calibre:series_index');
  const bc = meta('belongs-to-collection');
  const gp = meta('group-position');
  const sname = cs?.attrs.content ?? bc?.text ?? null;
  const sindex = Number(ci?.attrs.content ?? gp?.text ?? NaN);
  const en: EnFileFacts = {
    titles,
    series: sname ? { name: sname, index: Number.isFinite(sindex) ? sindex : null } : null,
    pages: pagesOf(ev),
  };
  return { rawTitle: main?.text ?? null, creators, en, sourceName: path.basename(ev.path) };
}

const titleRight = (v: string, l: Label) =>
  [l.title, ...(l.title_alt ?? [])].some((t) => titleKeyEn(t) === titleKeyEn(v));
const firstRight = (v: string | undefined, l: Label) => {
  if (!v) return false;
  const firsts = [
    l.authors[0],
    ...(l.authors_first_alt ?? []),
    ...(l.authors_alt ? [l.authors_alt[0]] : []),
  ];
  return firsts.some((a) => a && nameKeyEn(a) === nameKeyEn(v));
};
const setRight = (v: string[], l: Label) => {
  const key = (xs: string[]) => [...new Set(xs.map((x) => nameKeyEn(x)))].sort().join('|');
  return [l.authors, ...(l.authors_alt ? [l.authors_alt] : [])].some((a) => key(a) === key(v));
};
const seriesKey = (x: string) =>
  normEn(x)
    .replace(/^the /, '')
    .replace(/ (?:series|trilogy|saga|collection|books)$/, '');

const n = { books: 0 };
const t = { right: 0, opf: 0, review: 0, rightOfAuto: 0, auto: 0 };
const a = { right: 0, opf: 0, review: 0, rightOfAuto: 0, auto: 0, set: 0, opfSet: 0 };
const s = { labeled: 0, given: 0, right: 0, number: 0, wrong: 0, givenNone: 0 };
const subFrom: Record<string, [number, number]> = {};
const misses: string[] = [];
const worse: string[] = [];
const seriesLines: string[] = [];

for (const l of labels) {
  if (only && !only.includes(l.id)) continue;
  const ev = JSON.parse(
    fs.readFileSync(path.join(root, 'evidence', `${l.id}.json`), 'utf8'),
  ) as Evidence;
  const inp = inputs(ev);
  const d = decideEn(inp.rawTitle, inp.creators, inp.en, inp.sourceName);
  n.books++;
  // Titles.
  const tr = titleRight(d.title.title, l);
  const calTitle = inp.rawTitle ?? '';
  const tOpf = titleRight(calTitle, l);
  if (tOpf) t.opf++;
  // What Calibre holds after the automatic changes: ours unless it goes to review.
  const tAuto = d.title.problem === null;
  const after = tAuto ? d.title.title : calTitle;
  if (titleRight(after, l)) t.right++;
  if (tAuto) {
    t.auto++;
    if (tr) t.rightOfAuto++;
  } else t.review++;
  const k = d.title.subtitleFrom ?? 'none';
  subFrom[k] = subFrom[k] ?? [0, 0];
  subFrom[k][0]++;
  if (tr) subFrom[k][1]++;
  if (tOpf && !titleRight(after, l)) worse.push(l.id + ' title');
  if (!titleRight(after, l))
    misses.push(
      `${l.id} TITLE${tAuto ? '' : ' (review: ' + d.title.problem + ')'}\n    ours : ${d.title.title}  [sub from ${k}${d.title.cutSubtitle ? ', name cut' : ''}]\n    opf  : ${calTitle}\n    label: ${l.title}${l.title_alt ? '  ALT ' + JSON.stringify(l.title_alt) : ''}`,
    );
  // Authors: what Calibre takes from the file is every author-role creator, split at & / and / with.
  const calAuthors = inp.creators
    .filter((c) => !c.role || c.role === 'aut')
    .flatMap((c) => c.name.split(/\s*&\s*|\s+(?:and|with)\s+/i))
    .map((x) => x.trim())
    .filter((x) => x !== '');
  const aAuto = d.people.problem === null;
  const afterA = aAuto ? d.people.authors : calAuthors;
  if (firstRight(afterA[0], l)) a.right++;
  if (firstRight(calAuthors[0], l)) a.opf++;
  if (setRight(afterA, l)) a.set++;
  if (setRight(calAuthors, l)) a.opfSet++;
  if (aAuto) {
    a.auto++;
    if (firstRight(d.people.authors[0], l)) a.rightOfAuto++;
  } else a.review++;
  if (firstRight(calAuthors[0], l) && !firstRight(afterA[0], l)) worse.push(l.id + ' first author');
  if (setRight(calAuthors, l) && !setRight(afterA, l)) worse.push(l.id + ' authors');
  if (!firstRight(afterA[0], l) || (showMisses && !setRight(afterA, l)))
    misses.push(
      `${l.id} AUTHORS${aAuto ? '' : ' (review: ' + d.people.problem + ')'}${firstRight(afterA[0], l) ? ' (first right, set differs)' : ''}\n    ours : ${d.people.authors.join('; ')}   dropped: ${d.people.dropped.map((x) => `${x.name} (${x.credit})`).join(', ')}   ill: ${d.people.illustrators.join('; ')}\n    opf  : ${inp.creators.map((c) => c.name + (c.role ? `[${c.role}]` : '')).join(' || ')}\n    label: ${l.authors.join('; ')}${l.authors_alt ? '  ALT ' + JSON.stringify(l.authors_alt) : ''}${l.authors_first_alt ? '  FIRST-ALT ' + JSON.stringify(l.authors_first_alt) : ''}`,
    );
  // Series.
  const se = d.title.series;
  if (l.series) s.labeled++;
  if (se) {
    const names = l.series ? [l.series, ...(l.series_alt ?? [])].map(seriesKey) : [];
    const ok = names.includes(seriesKey(se.name));
    const numOk =
      ok &&
      (l.number === null ||
        Number(l.number) === se.number ||
        (l.number_alt ?? []).map(Number).includes(se.number ?? NaN));
    if (!l.series) s.givenNone++;
    else if (ok) {
      s.right++;
      if (numOk) s.number++;
    } else s.wrong++;
    s.given++;
    seriesLines.push(
      `${l.id} ${!l.series ? 'LABEL-NONE' : ok ? (numOk ? 'right' : 'right, number differs') : 'WRONG'}  ours: ${se.name} #${se.number ?? '-'} (${se.from})   label: ${l.series ?? '-'} #${l.number ?? '-'}`,
    );
  } else if (l.series) seriesLines.push(`${l.id} missing   label: ${l.series} #${l.number ?? '-'}`);
}

const pct = (x: number, of: number) => (of ? `${((100 * x) / of).toFixed(1)} %` : '–');
console.log(`half ${half}: ${n.books} books`);
console.log(
  `TITLE   after the automatic changes: ${t.right}/${n.books} right (${pct(t.right, n.books)});  the file's own title (what Calibre takes): ${t.opf}/${n.books} (${pct(t.opf, n.books)});  review ${t.review};  of the automatic ones ${t.rightOfAuto}/${t.auto} (${pct(t.rightOfAuto, t.auto)})`,
);
console.log(
  `        subtitle from: ${Object.entries(subFrom)
    .map(([k, v]) => `${k} ${v[1]}/${v[0]}`)
    .join(', ')}`,
);
console.log(
  `AUTHORS first author after the automatic changes: ${a.right}/${n.books} (${pct(a.right, n.books)});  the file's: ${a.opf}/${n.books} (${pct(a.opf, n.books)});  review ${a.review};  of the automatic ones ${a.rightOfAuto}/${a.auto} (${pct(a.rightOfAuto, a.auto)});  whole set ${a.set}/${n.books} (file ${a.opfSet})`,
);
console.log(
  `SERIES  labeled ${s.labeled}; given ${s.given}: right ${s.right} (number too ${s.number}), wrong ${s.wrong}, given where the label has none ${s.givenNone}`,
);
console.log(
  'MADE WORSE (right in the file, wrong after an automatic change): ' +
    worse.length +
    (worse.length ? ': ' + worse.join(', ') : ''),
);
if (showMisses) console.log(`\n${misses.join('\n')}`);
if (showSeries) console.log(`\n${seriesLines.join('\n')}`);
void personName;
void splitPeople;
