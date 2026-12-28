/**
 * Manga part D2, stop 1: stages 4 and 5 measured on the labeled manga sample (read only).
 *
 * For each labeled book (keys = its japanese-library Calibre id before its move, found through
 * calibre_moves) it scores, with the gates' own comparison (stage4/score.ts fieldRight, the
 * stage-5 gate's core/ok sets):
 *   - decided: the current code's decided values (ai_values 'calibre4'; confirmed = automatic),
 *     what the stage-4 gate scores;
 *   - after On: what Calibre would hold once the library's open automatic proposals are written
 *     (Calibre's current values, mostly written while the books were in japanese-library, plus
 *     stage 4's and stage 5's open automatic proposals);
 *   - the series step's choice (stage4_series_order) for the number;
 *   - store ids (amazon_jp, bookwalker, bookmeter) after On;
 *   - stage 5: the decided terms (ai_values 'calibre5' own) and the format tag after On.
 *
 *   npx ts-node --transpile-only scripts/manga-d2-measure.ts --db <cleanup.db copy>
 *     --metadata <manga-library metadata.db copy> --labels <labels.jsonl> --library <id>
 *     [--strata <sample.jsonl>] [--out report.json]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import {
  SCORED_FIELDS,
  fieldRight,
  type ScoredField,
  type Stage4Gold,
} from '../src/cleanup/stage4/score';
import { gateValue } from '../src/cleanup/stage4/ai-gate';
import { isConfirmed, storedAiValues } from '../src/cleanup/stage4/ai-decide';
import { BY_ID, FORMAT_TAGS, GENRE_IDS, SUBJECT_IDS, TAG_IDS } from '../src/cleanup/stage5/vocab';

const arg = (name: string, dflt?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const db = new Database(arg('db')!, { readonly: true });
const md = new Database(arg('metadata')!, { readonly: true });
const LIB = arg('library')!;
const labels = fs
  .readFileSync(arg('labels')!, 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l) as Record<string, any>);
const strata = new Map<number, string>();
if (arg('strata'))
  for (const l of fs.readFileSync(arg('strata')!, 'utf8').trim().split('\n')) {
    const o = JSON.parse(l);
    strata.set(o.key, o.stratum);
  }

const jaToId = new Map<string, string>();
for (const [id, t] of BY_ID) jaToId.set(t.ja, id);
const fmtOfTag = new Map(Object.entries(FORMAT_TAGS).map(([f, t]) => [t.ja, f]));

const illusCol = (
  md.prepare("SELECT id FROM custom_columns WHERE label = 'illustrator'").get() as
    | { id: number }
    | undefined
)?.id;
const calibreBook = (id: number) => {
  const b = md
    .prepare('SELECT id, uuid, title, series_index FROM books WHERE id = ?')
    .get(id) as any;
  if (!b) return null;
  const list = (sql: string) => (md.prepare(sql).all(id) as { v: string }[]).map((r) => r.v);
  return {
    ...b,
    authors: list(
      'SELECT a.name v FROM books_authors_link l JOIN authors a ON a.id = l.author WHERE l.book = ? ORDER BY l.id',
    ),
    illustrators: illusCol
      ? list(
          `SELECT c.value v FROM books_custom_column_${illusCol}_link l JOIN custom_column_${illusCol} c ON c.id = l.value WHERE l.book = ?`,
        )
      : [],
    series:
      list(
        'SELECT s.name v FROM books_series_link l JOIN series s ON s.id = l.series WHERE l.book = ?',
      )[0] ?? null,
    publisher:
      list(
        'SELECT p.name v FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher WHERE l.book = ?',
      )[0] ?? null,
    tags: list(
      'SELECT t.name v FROM books_tags_link l JOIN tags t ON t.id = l.tag WHERE l.book = ?',
    ),
    ids: Object.fromEntries(
      (
        md.prepare('SELECT type, val FROM identifiers WHERE book = ?').all(id) as {
          type: string;
          val: string;
        }[]
      ).map((r) => [r.type, r.val]),
    ),
  };
};
const openAuto = db.prepare(
  `SELECT stage, field, new_json, source FROM proposed_changes
   WHERE library_id = ? AND calibre_uuid = ? AND state = 'proposed' AND class = 'auto'`,
);
const openReview = db.prepare(
  `SELECT stage, field, new_json, source FROM proposed_changes
   WHERE library_id = ? AND calibre_uuid = ? AND state = 'proposed' AND class = 'review'`,
);
const seriesStep = db.prepare(
  'SELECT * FROM stage4_series_order WHERE library_id = ? AND calibre_uuid = ?',
);
const ownTerms = db.prepare(
  "SELECT value_json FROM ai_values WHERE stage = 'calibre5' AND item_key = ? AND field = 'own'",
);
const move = db.prepare(
  "SELECT to_calibre_id id, to_uuid uuid FROM calibre_moves WHERE from_calibre_id = ? AND to_library_id = ? AND state = 'moved'",
);

type Tally = { scored: number; right: number; auto: number; autoRight: number; wrong: string[] };
const tally = (): Tally => ({ scored: 0, right: 0, auto: 0, autoRight: 0, wrong: [] });
const groups = new Map<string, Record<string, Tally>>();
const add = (group: string, field: string, ok: boolean, auto: boolean, note: string) => {
  for (const g of new Set([group, 'all'])) {
    if (!groups.has(g)) groups.set(g, {});
    const r = groups.get(g)!;
    r[field] ??= tally();
    const t = r[field];
    t.scored++;
    if (ok) t.right++;
    if (auto) {
      t.auto++;
      if (ok) t.autoRight++;
    }
    if (!ok && g === 'all') t.wrong.push(note);
  }
};

const setScore = (
  labelsSet: [string[], string[]] | undefined,
  got: string[],
  keep: (id: string) => boolean,
) => {
  if (!labelsSet) return null;
  const [core, ok] = labelsSet;
  const a = got.filter(keep);
  const good = new Set([...core, ...ok]);
  return {
    core: core.length,
    found: core.filter((c) => a.includes(c)).length,
    applied: a.length,
    right: a.filter((x) => good.has(x)).length,
    wrong: a.filter((x) => !good.has(x)),
    missed: core.filter((c) => !a.includes(c)),
  };
};
const s5 = {
  decided: { g: [0, 0, 0, 0], t: [0, 0, 0, 0] },
  after: { g: [0, 0, 0, 0], t: [0, 0, 0, 0] },
};
const s5wrong: string[] = [];
const isGenre = (x: string) => GENRE_IDS.has(x) || SUBJECT_IDS.has(x);
const isTag = (x: string) => TAG_IDS.has(x);

const books: any[] = [];
let missing = 0;
for (const L of labels) {
  const m = move.get(L.key, LIB) as { id: number; uuid: string } | undefined;
  if (!m) {
    missing++;
    continue;
  }
  const group = strata.get(L.key) ?? 'all';
  const gold = { ...L } as unknown as Stage4Gold;
  const ai = storedAiValues(db, `${LIB}:${m.uuid}`);
  const cal = calibreBook(m.id);
  const auto = openAuto.all(LIB, m.uuid) as {
    stage: number;
    field: string;
    new_json: string;
    source: string;
  }[];
  const review = openReview.all(LIB, m.uuid) as {
    stage: number;
    field: string;
    new_json: string;
  }[];
  const ser = seriesStep.get(LIB, m.uuid) as any;
  const p = (field: string, stage = 4) => auto.find((r) => r.stage === stage && r.field === field);
  // After On: Calibre's value unless an open automatic proposal changes it.
  const series = p('series')
    ? JSON.parse(p('series')!.new_json)
    : { name: cal?.series ?? null, index: cal?.series_index };
  let tags: string[] = [...(cal?.tags ?? [])];
  const t5 = p('tags', 5);
  if (t5) {
    const ch = JSON.parse(t5.new_json) as { add: string[]; remove: string[] };
    tags = tags
      .filter((t) => !ch.remove.includes(t))
      .concat(ch.add.filter((t) => !tags.includes(t)));
  }
  const fmtTags = tags.filter((t) => fmtOfTag.has(t)).map((t) => fmtOfTag.get(t)!);
  const after: Record<ScoredField, unknown> = {
    t: p('title') ? JSON.parse(p('title')!.new_json) : cal?.title,
    au: p('authors') ? JSON.parse(p('authors')!.new_json) : cal?.authors,
    il: p('illustrator') ? JSON.parse(p('illustrator')!.new_json) : cal?.illustrators,
    se: series.name ?? null,
    ix: series.name ? (series.index ?? null) : null,
    fmt: fmtTags.length === 1 ? fmtTags[0] : fmtTags.length ? fmtTags.join('+') : null,
  };
  const row: any = { key: L.key, id: m.id, group, fields: {} };
  for (const f of SCORED_FIELDS) {
    if (L[f] === undefined) continue; // a series-only label
    const dv = ai ? gateValue(f, ai) : null;
    const conf =
      !!ai &&
      (f === 'ix'
        ? isConfirmed('se', ai.se) && (gateValue('se', ai) === null || isConfirmed('ix', ai.ix))
        : isConfirmed(f, ai[f]));
    const okD = fieldRight(f, dv, gold);
    const okA = fieldRight(f, after[f], gold);
    if (okD !== null)
      add(
        group,
        `decided.${f}`,
        okD,
        conf,
        `${L.key} ${conf ? '' : '(guess) '}${JSON.stringify(dv)} vs ${JSON.stringify(L[f])}`,
      );
    if (okA !== null)
      add(
        group,
        `after.${f}`,
        okA,
        true,
        `${L.key} ${JSON.stringify(after[f])} vs ${JSON.stringify(L[f])}`,
      );
    row.fields[f] = {
      label: L[f],
      decided: dv,
      confirmed: conf,
      okDecided: okD,
      after: after[f],
      okAfter: okA,
    };
  }
  if (ser && L.ix !== '?' && L.se !== '?') {
    const okS =
      fieldRight('ix', ser.idx, gold) === true && fieldRight('se', ser.series, gold) === true;
    add(
      group,
      'step.series+ix',
      okS,
      !ser.guess && !ser.review,
      `${L.key} ${ser.series} #${ser.idx}${ser.guess ? ' guess' : ''}${ser.review ? ' review:' + ser.review : ''} vs ${L.se} #${L.ix}`,
    );
  }
  // Store ids after On.
  const ids = { ...(cal?.ids ?? {}) } as Record<string, string>;
  const pid = p('identifiers');
  if (pid) Object.assign(ids, JSON.parse(pid.new_json));
  for (const [k, lk] of [
    ['amazon_jp', 'amazon_jp'],
    ['bookwalker', 'bookwalker'],
    ['bookmeter', 'bookmeter'],
  ] as const) {
    const want = L.ids?.[lk];
    if (want === '?' || want === undefined) continue;
    const got = ids[k] ?? null;
    const alts = lk === 'bookmeter' ? [want, ...(L.ids.bookmeter_alt ?? [])] : [want];
    const ok = want === null ? got === null : alts.includes(got);
    add(group, `ids.${k}`, ok, true, `${L.key} ${got} vs ${want}`);
  }
  // Stage 5: the decided terms and what Calibre would hold.
  const own = ownTerms.get(`${LIB}:${m.uuid}`) as { value_json: string } | undefined;
  const decidedTerms: string[] = own ? Object.keys(JSON.parse(own.value_json).terms ?? {}) : [];
  const afterTerms = tags.map((t) => jaToId.get(t)).filter((x): x is string => !!x);
  for (const [which, terms] of [
    ['decided', decidedTerms],
    ['after', afterTerms],
  ] as const) {
    const g = setScore(L.genres, terms, isGenre);
    const t = setScore(L.tags, terms, isTag);
    const acc = s5[which];
    if (g) {
      acc.g[0] += g.core;
      acc.g[1] += g.found;
      acc.g[2] += g.applied;
      acc.g[3] += g.right;
      if (which === 'decided' && (g.wrong.length || g.missed.length))
        s5wrong.push(`${L.key} genres +${g.wrong} -${g.missed}`);
    }
    if (t) {
      acc.t[0] += t.core;
      acc.t[1] += t.found;
      acc.t[2] += t.applied;
      acc.t[3] += t.right;
      if (which === 'decided' && (t.wrong.length || t.missed.length))
        s5wrong.push(`${L.key} tags +${t.wrong} -${t.missed}`);
    }
  }
  row.review = review.map((r) => r.field);
  row.series = ser
    ? { series: ser.series, idx: ser.idx, guess: ser.guess, review: ser.review, reason: ser.reason }
    : null;
  books.push(row);
}

const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) : '-');
const lines: string[] = [];
const order = ['all', ...[...groups.keys()].filter((g) => g !== 'all').sort()];
for (const g of order) {
  lines.push(`## ${g}`);
  const r = groups.get(g)!;
  for (const f of Object.keys(r).sort()) {
    const t = r[f];
    lines.push(
      `${f.padEnd(18)} right ${pct(t.right, t.scored).padStart(5)} % (${t.right}/${t.scored})` +
        (f.startsWith('decided') || f.startsWith('step')
          ? `   automatic ${t.auto}, right when automatic ${pct(t.autoRight, t.auto)} %`
          : ''),
    );
  }
}
const s = (a: number[]) =>
  `found ${pct(a[1], a[0])} % (${a[1]}/${a[0]}), right ${pct(a[3], a[2])} % (${a[3]}/${a[2]})`;
lines.push(
  '## stage 5',
  `decided genres ${s(s5.decided.g)}; tags ${s(s5.decided.t)}`,
  `after On genres ${s(s5.after.g)}; tags ${s(s5.after.t)}`,
);
lines.push(`labels without a moved book: ${missing}`);
console.log(lines.join('\n'));
if (arg('out'))
  fs.writeFileSync(
    arg('out')!,
    JSON.stringify(
      { groups: Object.fromEntries(groups), stage5: s5, stage5Wrong: s5wrong, books },
      null,
      1,
    ),
  );
