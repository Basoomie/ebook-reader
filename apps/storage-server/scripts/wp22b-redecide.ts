/**
 * WP22b step 1: the English library's stage 5 decided again (rules version 4 and the approved
 * corrections) on a working copy of the live cleanup.db, from the answers it already stored. No
 * provider, no key, no request. Reports every value that changes, the labeled books field by
 * field (case-sensitive, as metadata.json will hold them), the gate, and the Japanese stage-5
 * values (which must not change).
 *
 *   npx vite-node scripts/wp22b-redecide.ts -- --db <copy of the live cleanup.db>
 *     --labels <labels-en.json> --out <dir> [--rules-only]
 *
 * --rules-only: without the corrections list (the rules' own effect).
 * --japanese: the Japanese library's stage 5 decided again instead (this branch's code on the
 *   live answers); every audio5 value must come out as the live server stored it, and no English
 *   value may change. Writes japanese-diff.txt.
 *
 * The working database is a fresh one at this branch's schema, filled from the copy's audio_*,
 * ai_* (stages audio5 and audio5en only) and settings tables; the copy is never changed.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { cleanupAi, migrateWorkingCopy } from './lib/cleanup-ai';
import { AudioStage5, ENGLISH_META } from '../src/cleanup/audio/stage5-meta';
import { setAudioStageMode } from '../src/cleanup/audio/audio-stages';
import { ENGLISH_AUDIO, JAPANESE_AUDIO, stageRow } from '../src/cleanup/audio/library';
import { EN_CORRECTIONS } from '../src/cleanup/audio/en/corrections';

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  throw new Error(`--${name} is required`);
}

const out = arg('out');
fs.mkdirSync(out, { recursive: true });
const dbFile = path.join(out, 'work-cleanup.db');
for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) fs.rmSync(f, { force: true });

const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
migrateWorkingCopy(db);
{
  const from = new Database(arg('db'), { readonly: true, fileMustExist: true });
  db.pragma('foreign_keys = OFF');
  const tables = (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]
  )
    .map((r) => r.name)
    .filter((t) => /^(audio_|ai_)/.test(t) || t === 'settings')
    .filter((t) => t !== 'audio_fetch_waiters');
  for (const t of tables) {
    const cols = (from.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map(
      (c) => c.name,
    );
    const mine = new Set(
      (db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name),
    );
    const use = cols.filter((c) => mine.has(c));
    if (!use.length) continue;
    // The AI tables of the Calibre stages are most of the file and say nothing here.
    const where =
      t.startsWith('ai_') && cols.includes('stage') ? `WHERE stage IN ('audio5', 'audio5en')` : '';
    const list = use.map((c) => `"${c}"`).join(', ');
    const put = db.prepare(
      `INSERT OR REPLACE INTO "${t}" (${list}) VALUES (${use.map(() => '?').join(', ')})`,
    );
    db.prepare(`DELETE FROM "${t}"`).run();
    const flush = db.transaction((rs: unknown[][]) => {
      for (const r of rs) put.run(...r);
    });
    let rows: unknown[][] = [];
    for (const r of from.prepare(`SELECT ${list} FROM "${t}" ${where}`).raw().iterate() as Iterable<
      unknown[]
    >) {
      rows.push(r);
      if (rows.length >= 5000) {
        flush(rows);
        rows = [];
      }
    }
    flush(rows);
  }
  from.close();
  db.pragma('foreign_keys = ON');
}

type Snap = Map<string, { value: unknown; source: string; flagged: number }>;
const snapshot = (stage: string): Snap => {
  const m: Snap = new Map();
  for (const r of db
    .prepare(
      `SELECT item_key, field, value_json, source, flagged FROM ai_values WHERE stage = ? ORDER BY item_key, field`,
    )
    .iterate(stage) as Iterable<{
    item_key: string;
    field: string;
    value_json: string;
    source: string;
    flagged: number;
  }>)
    m.set(`${r.item_key}\u0000${r.field}`, {
      value: JSON.parse(r.value_json),
      source: r.source,
      flagged: r.flagged,
    });
  return m;
};

const jaBefore = snapshot('audio5');
const enBefore = snapshot('audio5en');
const asked = () => (db.prepare('SELECT COUNT(*) AS n FROM ai_requests').get() as { n: number }).n;
const askedBefore = asked();
const labelsText = fs.readFileSync(arg('labels'), 'utf8');
if (process.argv.includes('--rules-only')) ENGLISH_META.corrections = [];
const japanese = process.argv.includes('--japanese');
const { runner } = cleanupAi(db, { log: () => undefined });
const stage = new AudioStage5({
  db,
  runner,
  library: japanese ? JAPANESE_AUDIO : ENGLISH_AUDIO,
  readLabels: () => ({ text: labelsText, error: null }),
  log: (m) => console.log(m),
});
setAudioStageMode(db, stageRow(japanese ? JAPANESE_AUDIO : ENGLISH_AUDIO, 5), 'analyse');

async function japaneseRun() {
  const t = Date.now();
  stage.redecide();
  const s4 = (stage.progress() as { stage4Id: string }).stage4Id;
  for (let i = 0; i < 100000; i++) {
    const r = await stage.step(() => false, s4);
    if (r === 'done') break;
    if (r === 'wait') throw new Error('stage 5 waits for answers (the evidence changed)');
  }
  const jaAfter = snapshot('audio5');
  const enAfter = snapshot('audio5en');
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const diff: string[] = [];
  for (const [k, v] of jaAfter)
    if (!same(jaBefore.get(k), v))
      diff.push(
        `changed ${k.replace('\u0000', ' | ')}: ${JSON.stringify(jaBefore.get(k))} -> ${JSON.stringify(v)}`,
      );
  for (const k of jaBefore.keys())
    if (!jaAfter.has(k)) diff.push(`gone ${k.replace('\u0000', ' | ')}`);
  let enChanged = 0;
  for (const [k, v] of enAfter) if (!same(enBefore.get(k), v)) enChanged++;
  const report = {
    japaneseRulesKey: stage.progress()!.rulesKey,
    seconds: Math.round((Date.now() - t) / 1000),
    aiRequests: { before: askedBefore, after: asked() },
    japaneseValues: { before: jaBefore.size, after: jaAfter.size, differences: diff.length },
    englishValuesChanged: enChanged + Math.abs(enAfter.size - enBefore.size),
  };
  fs.writeFileSync(path.join(out, 'japanese-diff.txt'), diff.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'japanese-report.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, null, 1));
  db.close();
}

async function main() {
  if (japanese) return japaneseRun();
  stage.redecide();
  const s4 = (stage.progress() as { stage4Id: string }).stage4Id;
  for (let i = 0; i < 100000; i++) {
    const r = await stage.step(() => false, s4);
    if (r === 'done') break;
    if (r === 'wait') throw new Error('stage 5 waits for answers (the evidence changed)');
  }
  const p = stage.progress()!;
  const enAfter = snapshot('audio5en');
  const jaAfter = snapshot('audio5');
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let jaChanged = 0;
  for (const [k, v] of jaAfter) if (!same(jaBefore.get(k), v)) jaChanged++;
  if (jaBefore.size !== jaAfter.size) jaChanged += Math.abs(jaBefore.size - jaAfter.size);

  // Every English value that changed.
  const names = new Map(
    (
      db
        .prepare('SELECT unit_key, name FROM audio_meta_units WHERE analysis_id = ?')
        .all(p.analysisId) as { unit_key: string; name: string }[]
    ).map((r) => [r.unit_key, r.name]),
  );
  const changes: string[] = [];
  for (const [k, v] of enAfter) {
    const b = enBefore.get(k);
    if (b && same(b.value, v.value) && b.source === v.source && b.flagged === v.flagged) continue;
    const [unit, field] = k.split('\u0000');
    if (field === 'categories') continue;
    changes.push(
      `${(names.get(unit) ?? unit).slice(0, 60)} | ${field}: ${JSON.stringify(b?.value)} [${b?.source ?? '-'}] -> ${JSON.stringify(v.value)} [${v.source}${v.flagged ? ', flagged' : ''}]`,
    );
  }

  // The labeled books, exact (as metadata.json will hold them).
  const labels = (
    JSON.parse(labelsText) as {
      books: {
        id: string;
        torrent: string;
        title?: string;
        authors?: string[];
        narrators?: string[];
        series?: [string, string | null, string | null][] | null;
        drama?: boolean;
        multi_narr?: boolean;
      }[];
    }
  ).books;
  const find = stage.unitFinder(p);
  const exact: string[] = [];
  const ser = (a: unknown) =>
    ((a as { name: string; position: number | null }[] | null) ?? [])
      .map((s) => `${s.name}${s.position !== null ? ` #${s.position}` : ''}`)
      .sort()
      .join(' | ');
  const lser = (a: [string, string | null, string | null][]) =>
    a
      .map(([n, pos]) => `${n}${pos !== null && pos !== '' ? ` #${Number(pos)}` : ''}`)
      .sort()
      .join(' | ');
  for (const l of labels) {
    const u = find(l.torrent);
    if (!u) {
      exact.push(`${l.id}: no unit`);
      continue;
    }
    const v = (f: string) => enAfter.get(`${u.unitKey}\u0000${f}`)?.value;
    const d: string[] = [];
    if (l.title && v('title') !== l.title) d.push(`title ${JSON.stringify(v('title'))}`);
    for (const f of ['authors', 'narrators'] as const)
      if (Array.isArray(l[f]) && !same(v(f) ?? [], l[f])) d.push(`${f} ${JSON.stringify(v(f))}`);
    if (Array.isArray(l.series) && ser(v('series')) !== lser(l.series))
      d.push(`series ${ser(v('series')) || '(none)'} / label ${lser(l.series)}`);
    for (const f of ['drama', 'multi_narr'] as const)
      if (typeof l[f] === 'boolean' && v(f) !== l[f]) d.push(`${f} ${JSON.stringify(v(f))}`);
    if (d.length) exact.push(`${l.id}: ${d.join('; ')}`);
  }
  const abridged = [...enAfter]
    .filter(([k, v]) => k.endsWith('\u0000abridged') && v.value === true)
    .map(([k]) => names.get(k.split('\u0000')[0]));

  const report = {
    englishRulesKey: p.rulesKey,
    corrections: EN_CORRECTIONS.length,
    aiRequests: { before: askedBefore, after: asked() },
    japaneseValues: { count: jaAfter.size, changed: jaChanged },
    gate: p.gate,
    englishChanges: changes.length,
    labeledNotExact: exact.length,
    abridgedTrue: abridged,
  };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(out, 'changes.txt'), changes.join('\n') + '\n');
  fs.writeFileSync(path.join(out, 'labeled-not-exact.txt'), exact.join('\n') + '\n');
  console.log(JSON.stringify({ ...report, gate: p.gate?.passed, fields: p.gate?.fields }, null, 1));
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
