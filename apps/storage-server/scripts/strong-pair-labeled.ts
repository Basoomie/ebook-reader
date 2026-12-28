/**
 * The stronger pair's own accuracy on the labeled books (Sonnet and Sol: setup J, the new
 * arrivals'), from stored answers only: nothing is asked. The J gate counted what that pair
 * settled as unconfirmed (isConfirmed left `upgrade_models` out), so its accuracy was never
 * reported. Every labeled book of the libraries is decided with J by the arrivals' own code and
 * each value the stronger pair settled is scored, apart by whether E's pair gave the same value.
 *
 *   npx ts-node --transpile-only scripts/strong-pair-labeled.ts --db <cleanup.db copy>
 *     --main <ttsu.db copy> --cache <folder holding calibre/<library>.db>
 *     --labels <folder holding cleanup/reference-sample/> --libraries <id,id> --out <report.json>
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import {
  decideStage4Ai,
  decideStage4AiUpgrade,
  outcomeValues,
  stage4NeedsUpgrade,
} from '../src/cleanup/stage4/ai-decide';
import { gateValue } from '../src/cleanup/stage4/ai-gate';
import { STAGE4_AI_FIELDS, STAGE4_SPEC, stage4EvidenceText } from '../src/cleanup/stage4/ai-prompt';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { FIELD_NAMES, SCORED_FIELDS, fieldRight } from '../src/cleanup/stage4/score';
import { cleanupAi } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
type Cell = { n: number; right: number; wrong: unknown[] };

function main() {
  const db = new Database(arg('db')!, { readonly: true, fileMustExist: true });
  const mainDb = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const cache = path.resolve(arg('cache')!);
  const log = (m: string) => console.log(m);
  const cells: Record<string, Cell> = {};
  const counts = {
    labeled: 0,
    noEvidence: 0,
    settledWithoutStrong: 0,
    noStrongAnswer: 0,
    strong: 0,
  };
  for (const LIB of arg('libraries')!.split(',')) {
    const analysis = new Stage4Analysis({
      libraryId: LIB,
      cleanup: db,
      main: mainDb,
      calibreDir: '',
      cacheDir: cache,
      dbDir: path.resolve(arg('labels')!),
      queue: new FetchQueue(db, path.join(cache, 'cleanup'), () => getSettings(db).fetch),
      log,
    });
    const { runner } = cleanupAi(db, { log });
    const p = getStage(db, LIB, 4).progress as unknown as Stage4Progress;
    for (const b of analysis.labeledBooks(p)) {
      counts.labeled++;
      const key = `${LIB}:${b.uuid}`;
      const inp = analysis.aiInputs(p, b.uuid);
      const ev = runner.evidenceOf(STAGE4_SPEC, key);
      if (!inp || !ev) {
        counts.noEvidence++;
        continue;
      }
      const ans = (r: 'primary' | 'secondary' | 'upgradePrimary' | 'upgradeSecondary') => {
        const x = runner.answerOf(STAGE4_SPEC, r, key);
        return x?.state === 'answered' ? x.answer : null;
      };
      const cheap = { primary: ans('primary'), secondary: ans('secondary') };
      const text = stage4EvidenceText(ev.evidence);
      const e = decideStage4Ai(inp.decision, cheap, text);
      if (!stage4NeedsUpgrade(e, 'J')) {
        counts.settledWithoutStrong++;
        continue;
      }
      const strong = { primary: ans('upgradePrimary'), secondary: ans('upgradeSecondary') };
      if (!strong.primary || !strong.secondary) {
        counts.noStrongAnswer++;
        continue;
      }
      counts.strong++;
      const j = decideStage4AiUpgrade('J', inp.decision, cheap, strong, text);
      const v = outcomeValues(j, true);
      const ve = outcomeValues(e, true);
      const group = ['manga', 'image-only'].includes(b.gold.fmt) ? 'manga' : 'text';
      for (const f of SCORED_FIELDS) {
        if (v[f]?.source !== 'upgrade_models') continue;
        const ok = fieldRight(f, gateValue(f, v), b.gold);
        if (ok === null) continue;
        const field = STAGE4_AI_FIELDS[f] as unknown as { same(a: unknown, b: unknown): boolean };
        const same = (a: unknown, b: unknown) =>
          a === null || a === undefined || b === null || b === undefined
            ? a === b
            : field.same(a, b);
        const how =
          !ve[f]?.flagged && same(ve[f]?.value, v[f]?.value) ? 'both pairs' : 'strong only';
        const got = gateValue(f, v);
        // An empty answer is never written: scored apart from the values a book would get.
        const what = got === null || (Array.isArray(got) && !got.length) ? 'empty' : 'value';
        for (const k of [
          `${group}|${FIELD_NAMES[f]}|${what}|${how}`,
          `${group}|${FIELD_NAMES[f]}|${what}|all`,
        ]) {
          const c = (cells[k] ??= { n: 0, right: 0, wrong: [] });
          c.n++;
          if (ok) c.right++;
          else
            c.wrong.push({
              gid: b.gid,
              title: inp.decision.values.t,
              got: gateValue(f, v),
              label: b.gold[f],
              e: gateValue(f, ve),
              eSource: ve[f]?.source,
            });
        }
      }
    }
  }
  for (const [k, c] of Object.entries(cells).sort())
    console.log(`${k}: ${c.right} of ${c.n} right (${((100 * c.right) / c.n).toFixed(1)} %)`);
  console.log(JSON.stringify(counts));
  writeFileSync(arg('out')!, JSON.stringify({ counts, cells }, null, 1));
}
main();
