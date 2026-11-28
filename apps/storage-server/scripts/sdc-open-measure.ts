/**
 * Open series items, the measurement (read only; nothing is changed): how many books and series each
 * open cause touches across the whole library, from series facts saved by series-order-run.ts
 * (--facts) and copies of cleanup.db and the reader's metadata.db snapshot. Uses the series step's
 * own functions, so a count is what the code reads today.
 *
 *   npx ts-node --transpile-only scripts/sdc-open-measure.ts --facts <facts.json> --choices <out.json>
 *     --db <copy/cleanup.db> --meta <copy of the reader's metadata.db snapshot> --out <report.json>
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import {
  afterName,
  isSideTitle,
  laterPart,
  leadingNumber,
  printedNumber,
  type SeriesBook,
  type SeriesChoice,
} from '../src/cleanup/stage4/series-order';
import { seriesKey } from '../src/cleanup/stage4/series-spelling';
import { nfkc } from '../src/cleanup/title-rules';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const books = JSON.parse(readFileSync(arg('facts')!, 'utf8')) as SeriesBook[];
const choices = JSON.parse(readFileSync(arg('choices')!, 'utf8')) as Record<
  string,
  { name: string; before: number | null; choice: SeriesChoice | null }
>;
const db = new Database(arg('db')!, { readonly: true, fileMustExist: true });
const meta = new Database(arg('meta')!, { readonly: true, fileMustExist: true });
const report: Record<string, unknown> = {};
const ex = (b: SeriesBook, extra: Record<string, unknown> = {}) => ({
  id: b.calibreId,
  title: b.title,
  series: b.name,
  index: b.index,
  from: b.indexFrom,
  choice: choices[String(b.calibreId)]?.choice?.index ?? null,
  ...extra,
});
const KANJI = '〇零一二三四五六七八九十百壱弐参';

// ---- A: books in a Calibre series that the series step has no facts for
{
  const inFacts = new Set(books.map((b) => b.uuid));
  const rows = meta
    .prepare(
      `SELECT b.id, b.uuid, b.title, s.name ser, b.series_index x FROM books b
       JOIN books_series_link l ON l.book = b.id JOIN series s ON s.id = l.series`,
    )
    .all() as { id: number; uuid: string; title: string; ser: string; x: number }[];
  const missing = rows.filter((r) => !inFacts.has(r.uuid));
  const inherit = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT calibre_uuid u FROM proposed_changes WHERE analysis_id = 'inherit'`,
        )
        .all() as {
        u: string;
      }[]
    ).map((r) => r.u),
  );
  const s4rows = new Set(
    (db.prepare('SELECT calibre_uuid u FROM stage4_series_order').all() as { u: string }[]).map(
      (r) => r.u,
    ),
  );
  const seriesOf = (rs: typeof rows) => new Set(rs.map((r) => seriesKey(r.ser))).size;
  report.A = {
    booksInSeries: rows.length,
    seriesInCalibre: seriesOf(rows),
    noFacts: missing.length,
    noFactsSeries: seriesOf(missing),
    noFactsReplacedCopies: missing.filter((r) => inherit.has(r.uuid)).length,
    replacedCopiesInSeries: rows.filter((r) => inherit.has(r.uuid)).length,
    noStepRow: rows.filter((r) => !s4rows.has(r.uuid)).length,
    noStepRowReplaced: rows.filter((r) => !s4rows.has(r.uuid) && inherit.has(r.uuid)).length,
    examples: missing.slice(0, 15).map((r) => `${r.id} ${r.title} | ${r.ser} #${r.x}`),
  };
}

// ---- B: a later part's volume (第N部 …) read as the series number when words stand between the
// name and the part (the series step's partThenVolume looks only right after the name).
{
  const hit: ReturnType<typeof ex>[] = [];
  const partRe = new RegExp(`第\\s*([0-9０-９]+|[${KANJI}]+)\\s*部`, 'u');
  for (const b of books) {
    const t = b.own[0] ?? b.title;
    const rest = afterName(t, b.name);
    if (rest === null) continue;
    const r = nfkc(rest).replace(/^[\s・:：\-‐―─~～〜,、?？!！]+/u, '');
    const m = partRe.exec(r);
    if (!m || m.index === 0) continue;
    const part = /^\d/u.test(m[1]) ? Number(m[1]) : KANJI.indexOf(m[1][0]) >= 0 ? m[1] : null;
    const n = printedNumber(t, b.name);
    if (n === null || laterPart(t, b.name)) continue;
    if (part === 1 || part === '一') continue;
    hit.push(ex(b, { printed: n, part: m[0] }));
  }
  report.B = {
    books: hit.length,
    series: new Set(hit.map((h) => seriesKey(h.series))).size,
    examples: hit.slice(0, 40),
  };
}

// ---- C: 「第N部 <words>」 with no volume number read as volume N (not a side book then).
{
  const hit: ReturnType<typeof ex>[] = [];
  const re = new RegExp(`^第?([${KANJI}]+|[0-9]+)部\\s*[^\\s0-9]`, 'u');
  for (const b of books) {
    const t = b.own[0] ?? b.title;
    const rest = afterName(t, b.name);
    if (rest === null) continue;
    const r = nfkc(rest).replace(/^[\s・:：\-‐―─~～〜,、?？!！]+/u, '');
    if (!re.test(r)) continue;
    const n = leadingNumber(rest);
    if (n === null) continue;
    hit.push(ex(b, { leading: n, sideIfNot: isSideTitle(t.replace(/第?[^部]+部/u, ''), b.name) }));
  }
  report.C = {
    books: hit.length,
    series: new Set(hit.map((h) => seriesKey(h.series))).size,
    examples: hit.slice(0, 40),
  };
}

// ---- D: a book whose own title holds a longer series name of the library (2+ books) than its own.
{
  const counts = new Map<string, { name: string; n: number }>();
  for (const b of books) {
    const k = seriesKey(b.name);
    const c = counts.get(k) ?? { name: b.name, n: 0 };
    c.n++;
    counts.set(k, c);
  }
  const names = [...counts].filter(([k, c]) => c.n >= 2 && k.length >= 4);
  const hit: ReturnType<typeof ex>[] = [];
  for (const b of books) {
    const k = seriesKey(b.name);
    const tk = seriesKey(b.own[0] ?? b.title);
    let best: string | null = null;
    for (const [k2, c] of names)
      if (k2 !== k && k2.startsWith(k) && tk.includes(k2) && (!best || k2.length > best.length))
        best = c.name;
    if (best) hit.push(ex(b, { longer: best }));
  }
  report.D = {
    books: hit.length,
    series: new Set(hit.map((h) => seriesKey(h.series))).size,
    examples: hit.slice(0, 60),
  };
}

// ---- E: series names that differ only by a trailing シリーズ.
{
  const names = meta
    .prepare(
      `SELECT s.name, COUNT(*) n FROM series s JOIN books_series_link l ON l.series = s.id GROUP BY s.id`,
    )
    .all() as { name: string; n: number }[];
  const byKey = new Map<string, { name: string; n: number }[]>();
  for (const r of names) {
    const k = seriesKey(r.name).replace(/シリーズ$/u, '');
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const pairs = [...byKey.values()].filter(
    (g) =>
      g.length > 1 &&
      g.some((r) => /シリーズ$/u.test(nfkc(r.name).replace(/[\s〉》」』)）]+$/u, ''))),
  );
  report.E = {
    groups: pairs.length,
    books: pairs.reduce((s, g) => s + g.reduce((t, r) => t + r.n, 0), 0),
    examples: pairs.slice(0, 60).map((g) => g.map((r) => `${r.name} (${r.n})`).join(' | ')),
  };
}

// ---- F: Calibre's number is a count in the title (4回目, 2週間, 16人), not a volume.
{
  const hit: ReturnType<typeof ex>[] = [];
  const re =
    /(\d+)\s*(?:人|禁|歳|才|年|月|週|日|時|分|秒|億|万|千|円|%|％|回|個|つ|名|匹|頭|世紀|階|号|度|倍|色)/gu;
  for (const b of books) {
    if (b.index === null) continue;
    const t = nfkc(b.own[0] ?? b.title);
    const nums = [...t.matchAll(re)].map((m) => Number(m[1]));
    if (!nums.includes(b.index)) continue;
    if (printedNumber(b.own[0] ?? b.title, b.name) === b.index) continue;
    const c = choices[String(b.calibreId)]?.choice;
    hit.push(ex(b, { stepGives: c?.index ?? null, review: c?.review ?? null }));
  }
  report.F = {
    books: hit.length,
    stepDiffers: hit.filter((h) => h.stepGives !== null && h.stepGives !== h.index).length,
    examples: hit.slice(0, 60),
  };
}

// ---- G: one series key, several spellings, in Calibre now and in open stage-4 series proposals.
{
  const spell = new Map<string, Map<string, number>>();
  const note = (name: string | null | undefined, src: string) => {
    if (!name) return;
    const k = seriesKey(name);
    const m = spell.get(k) ?? new Map<string, number>();
    m.set(`${src}:${name}`, (m.get(`${src}:${name}`) ?? 0) + 1);
    spell.set(k, m);
  };
  for (const r of meta
    .prepare(`SELECT s.name FROM books_series_link l JOIN series s ON s.id = l.series`)
    .all() as { name: string }[])
    note(r.name, 'calibre');
  for (const r of db
    .prepare(
      `SELECT new_json, analysis_id a, class FROM proposed_changes WHERE stage = 4 AND field = 'series' AND state = 'proposed'`,
    )
    .all() as { new_json: string; a: string; class: string }[]) {
    const v = JSON.parse(r.new_json) as { name?: string | null } | null;
    note(
      v?.name,
      `open-${r.a.startsWith('arrivals') ? 'arrivals' : r.a === 'inherit' ? 'inherit' : 'stage4'}`,
    );
  }
  const multi = [...spell].filter(
    ([, m]) => new Set([...m.keys()].map((x) => x.slice(x.indexOf(':') + 1))).size > 1,
  );
  const calibreMulti = multi.filter(
    ([, m]) =>
      new Set([...m.keys()].filter((x) => x.startsWith('calibre:')).map((x) => x.slice(8))).size >
      1,
  );
  report.G = {
    keysWithSeveralSpellings: multi.length,
    inCalibreItself: calibreMulti.length,
    calibreBooks: calibreMulti.reduce(
      (s, [, m]) =>
        s + [...m].filter(([x]) => x.startsWith('calibre:')).reduce((t, [, n]) => t + n, 0),
      0,
    ),
    examples: multi.slice(0, 40).map(([, m]) => [...m].map(([x, n]) => `${x} (${n})`).join(' | ')),
  };
}

writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
for (const [k, v] of Object.entries(report)) {
  const { examples: _examples, ...rest } = v as { examples?: unknown };
  console.log(k, JSON.stringify(rest));
}
