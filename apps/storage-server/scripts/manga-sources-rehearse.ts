/**
 * Manga genres and tags only from the sources (2026-12-06), rehearsed on a working copy of the
 * live cleanup.db, rolled back at the end. Nothing is asked, fetched or written to Calibre.
 *
 *   1. The manga labels with the corrections (each a term the label's own standard makes true,
 *      checked by hand: `--corrections`) written to `--labels-out`, and the gate pointed at them.
 *   2. Per library: stage 5's decide, gate and propose phases run again from the stored answers
 *      and the catalogs' stored lookups (as the rules version deploy does).
 *   3. Every change the planner would write (stage5/hold.ts with the pauses the gate left), each
 *      with the book's tags in Calibre now and every added term's source, and every change that
 *      differs from the one open before.
 *
 *   node scripts/manga-sources-rehearse.js --db <copy> --main <ttsu.db copy> --cache <dir with calibre/>
 *     --labels <live manga-labels.json> --corrections <json> --labels-out <file> --out <report.json>
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import { currentAnalysisId, getStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { MangaCatalogs } from '../src/cleanup/stage5/catalogs/store';
import { stage5Holds, stage5LabelKinds } from '../src/cleanup/stage5/hold';
import { Stage5 } from '../src/cleanup/stage5/step';
import { GENRE_IDS, SUBJECT_IDS, TAG_IDS } from '../src/cleanup/stage5/vocab';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const LIBS = ['d14fd244-7ce4-4406-8e72-96f0477e1091', '6efee4ba-c851-4f7b-9804-998f52a5d024'];

type Pair = [string[], string[]];
interface Labels {
  genres: Record<string, Pair>;
  tags: Record<string, Pair>;
  [k: string]: unknown;
}

function correctLabels(): { applied: unknown[]; refused: unknown[] } {
  const L = JSON.parse(readFileSync(arg('labels')!, 'utf8')) as Labels;
  const fixes = JSON.parse(readFileSync(arg('corrections')!, 'utf8')) as {
    id: string;
    term: string;
    why: string;
  }[];
  const applied: unknown[] = [];
  const refused: unknown[] = [];
  for (const f of fixes) {
    const set =
      GENRE_IDS.has(f.term) || SUBJECT_IDS.has(f.term)
        ? 'genres'
        : TAG_IDS.has(f.term)
          ? 'tags'
          : null;
    const pair = set ? L[set][f.id] : undefined;
    if (!set || !pair) {
      refused.push({ ...f, reason: set ? `no ${set} label` : 'not a genre or tag' });
      continue;
    }
    if (pair[0].includes(f.term) || pair[1].includes(f.term)) {
      refused.push({ ...f, reason: 'already in the label' });
      continue;
    }
    pair[1].push(f.term);
    applied.push({ ...f, set });
  }
  writeFileSync(arg('labels-out')!, JSON.stringify(L));
  return { applied, refused };
}

interface Row {
  calibre_id: number;
  calibre_uuid: string;
  old_json: string;
  new_json: string;
  evidence_json: string;
  analysis_id: string;
}

async function main() {
  const db = new Database(arg('db')!, { fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const report: Record<string, unknown> = {};
  report.labels = correctLabels();
  db.exec('BEGIN');
  try {
    const g = getSettings(db).gate;
    updateSettings(db, { gate: { ...g, mangaLabelsFile: path.resolve(arg('labels-out')!) } });
    const settings = getSettings(db);
    const kinds = stage5LabelKinds(settings.tagList);
    const { runner } = cleanupAi(db, { log });
    const queue = new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch);
    for (const LIB of LIBS) {
      log(`library ${LIB}`);
      const open = () =>
        db
          .prepare(
            `SELECT calibre_id, calibre_uuid, old_json, new_json, evidence_json, analysis_id
             FROM proposed_changes
             WHERE stage = 5 AND library_id = ? AND field = 'tags' AND state = 'proposed' AND class = 'auto'
               AND analysis_id = ?
             ORDER BY calibre_id`,
          )
          .all(LIB, currentAnalysisId(db, LIB, 5)) as Row[];
      const before = new Map(open().map((r) => [r.calibre_id, r.new_json]));
      const p5before = getStage(db, LIB, 5).progress as {
        gate?: { manga?: unknown; below?: unknown };
      };
      const analysis = new Stage4Analysis({
        libraryId: LIB,
        cleanup: db,
        main: mainDb,
        calibreDir: '',
        cacheDir: cache,
        dbDir: null,
        queue,
        log,
      });
      const stage4Ai = new Stage4Ai({ db, libraryId: LIB, runner, analysis, log });
      const s5 = new Stage5({
        db,
        libraryId: LIB,
        runner,
        analysis,
        stage4Ai,
        dbDir: arg('dbdir') ?? null,
        catalogs: new MangaCatalogs(db, queue),
        log,
      });
      const priv = s5 as unknown as {
        decideStep: (
          a: Stage4Progress,
          b: unknown,
          c: () => boolean,
        ) => Promise<{ finished: boolean }>;
        gateStep: (a: Stage4Progress, b: unknown) => Promise<void>;
        proposeStep: (
          a: Stage4Progress,
          b: unknown,
          c: () => boolean,
        ) => Promise<{ finished: boolean }>;
      };
      const p4 = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
      const p5 = getStage(db, LIB, 5).progress as unknown as Record<string, unknown>;
      // The catalogs' walk (opens every work of the books decided, arrivals' too; nothing fetched
      // here): the works not looked up yet are counted, their books decided without them.
      const walk = s5 as unknown as {
        catalogsStep: (a: Stage4Progress, b: unknown, c: () => boolean) => Promise<string>;
      };
      p5.cursor = 0;
      p5.catalogsWalked = false;
      while (!p5.catalogsWalked) await walk.catalogsStep(p4, p5, () => false);
      const unitsOpen = (
        db
          .prepare(
            `SELECT COUNT(*) n FROM manga_catalog_units WHERE library_id = ? AND state = 'open'`,
          )
          .get(LIB) as { n: number }
      ).n;
      log(`  catalog works not looked up yet: ${unitsOpen}`);
      p5.cursor = 0;
      p5.decided = 0;
      for (;;) if ((await priv.decideStep(p4, p5, () => false)).finished) break;
      log('  decided');
      await priv.gateStep(p4, p5);
      const gate = p5.gate as { manga: Record<string, unknown>; below: string[]; passed: boolean };
      log(
        `  gate: text below ${JSON.stringify(gate.below)}; manga below ${JSON.stringify(gate.manga.below)}`,
      );
      p5.cursor = 0;
      p5.counts = undefined;
      p5.proposed = 0;
      for (;;) if ((await priv.proposeStep(p4, p5, () => false)).finished) break;
      const pauses = listFieldPauses(db, LIB, 5);
      const held = stage5Holds(db, LIB, pauses, settings.tagList);
      const own = db.prepare(
        `SELECT value_json FROM ai_values WHERE stage = 'calibre5' AND field = 'own' AND item_key = ?`,
      );
      const rows = open();
      const writable: unknown[] = [];
      const differs: unknown[] = [];
      for (const r of rows) {
        const ch = JSON.parse(r.new_json) as { add: string[]; remove: string[] };
        const ev = JSON.parse(r.evidence_json) as { title?: string };
        const o = own.get(`${LIB}:${r.calibre_uuid}`) as { value_json: string } | undefined;
        const item = {
          id: r.calibre_id,
          title: ev.title ?? null,
          tags: JSON.parse(r.old_json) as string[],
          add: ch.add.map((l) => `${l} (${kinds.get(l.toLowerCase()) ?? 'unknown'})`),
          remove: ch.remove,
          sources: o ? (JSON.parse(o.value_json) as { terms: unknown }).terms : null,
          held: held(r.calibre_uuid, r.new_json, r.evidence_json),
          before: before.get(r.calibre_id) ?? null,
        };
        if (!item.held) writable.push(item);
        if (item.before !== r.new_json) differs.push(item);
      }
      const gone = [...before.keys()].filter((id) => !rows.some((r) => r.calibre_id === id));
      report[LIB] = {
        unitsOpen,
        pauses: pauses.map((p) => `${p.field}:${p.reason}`),
        gateBefore: { text: p5before.gate?.below ?? null, manga: p5before.gate?.manga ?? null },
        gate: { text: gate.below, manga: gate.manga, passed: gate.passed },
        open: { before: before.size, after: rows.length, gone: gone.length },
        writable: writable.length,
        differs: differs.length,
        writableList: writable,
        differsList: differs.filter((x) => !writable.includes(x)),
        goneIds: gone,
      };
      log(
        `  open ${before.size} -> ${rows.length}, writable ${writable.length}, differs ${differs.length}`,
      );
    }
  } finally {
    db.exec('ROLLBACK');
  }
  writeFileSync(arg('out')!, JSON.stringify(report, null, 1));
  log('REHEARSE END');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
