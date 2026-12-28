/**
 * Stage 5 rules 17 (2026-12-28, a manga also takes what the stronger pair agreed on) rehearsed on a
 * working copy of the live cleanup.db, rolled back: the library's decide, gate and propose phases
 * run from the stored answers with the rule off (`--pair off`) or on, and every open change is
 * written out with whether the planner holds it. Compare the two reports. Nothing is asked, fetched
 * or written to Calibre.
 *
 *   ts-node -T scripts/manga-pair-rehearse.ts --db <copy> --main <ttsu.db copy> --cache <dir with calibre/>
 *     --dbdir <dir with cleanup/reference-sample/> --library <id> --pair on|off --out <report.json>
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { getSettings } from '../src/cleanup/settings';
import { listFieldPauses } from '../src/cleanup/stage2-gate';
import { currentAnalysisId, getStage } from '../src/cleanup/stages';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { MangaCatalogs } from '../src/cleanup/stage5/catalogs/store';
import { stage5Holds, stage5LabelKinds } from '../src/cleanup/stage5/hold';
import * as decide from '../src/cleanup/stage5/decide';
import { Stage5 } from '../src/cleanup/stage5/step';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const LIBS = [arg('library')!];
// The rule off: the same code, the pair's terms empty.
if (arg('pair') === 'off')
  (decide as { strongPairTerms: unknown }).strongPairTerms = () => new Set<string>();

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
  db.exec('BEGIN');
  try {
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
        gate?: { manga?: unknown; below?: unknown; models?: unknown };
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
      for (let i = 0; !p5.catalogsWalked; i += 1) {
        if (i > 100_000) throw new Error(`the catalogs' walk of ${LIB} does not end`);
        await walk.catalogsStep(p4, p5, () => false);
      }
      const answers = arg('answers');
      if (answers) {
        const mine = LIB.startsWith('d14f') ? 'M' : 'J';
        const put = db.prepare(
          `UPDATE manga_catalog_units SET state = 'done', result_json = ?
           WHERE library_id = ? AND name = ? AND authors_json = ? AND state = 'open'`,
        );
        let n = 0;
        for (const l of readFileSync(answers, 'utf8').split('\n')) {
          if (!l.startsWith('U ')) continue;
          const [k, name, authors, result] = JSON.parse(l.slice(2));
          if (k === mine)
            n += put.run(result && JSON.stringify(result), LIB, name, authors).changes;
        }
        log(`  catalog answers taken from the live server: ${n}`);
      }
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
      const all: unknown[] = [];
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
        all.push({ uuid: r.calibre_uuid, ...item, change: ch });
        if (item.before !== r.new_json) differs.push(item);
      }
      const gone = [...before.keys()].filter((id) => !rows.some((r) => r.calibre_id === id));
      report[LIB] = {
        unitsOpen,
        pauses: pauses.map((p) => `${p.field}:${p.reason}`),
        gateBefore: { text: p5before.gate?.below ?? null, models: p5before.gate?.models ?? null },
        gate: {
          text: gate.below,
          models: (gate as unknown as { models: unknown }).models,
          mangaBelow: gate.manga.below,
          passed: gate.passed,
        },
        open: { before: before.size, after: rows.length, gone: gone.length },
        writable: writable.length,
        differs: differs.length,
        all,
        gateFull: gate,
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
