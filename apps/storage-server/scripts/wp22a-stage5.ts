/**
 * WP22a stop 1: the English library's stage 5 with the real models (setup E), on a copy of the
 * NAS rehearsal's cleanup.db (after its stage 4). API keys from a copy of ttsu.db and its
 * ai-secrets.key (never printed). Direct calls (the library is small); a spending limit.
 *
 *   npx ts-node --transpile-only scripts/wp22a-stage5.ts --db <copy/cleanup.db>
 *     --main <copy/ttsu.db> --ai-key-dir <dir with ai-secrets.key> --labels <labels-en.json>
 *     [--limit 1] [--estimate] [--out report.json]
 */
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync } from 'fs';
import { valueCounts } from '../src/cleanup/ai-decide/values';
import { getAudioStage, setAudioStageMode } from '../src/cleanup/audio/audio-stages';
import { ENGLISH_AUDIO, stageRow } from '../src/cleanup/audio/library';
import { AudioStage5 } from '../src/cleanup/audio/stage5-meta';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { cleanupAi, migrateWorkingCopy, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const has = (n: string) => process.argv.includes(`--${n}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t = () => new Date().toLocaleTimeString();

async function main() {
  const db = new Database(arg('db')!);
  db.pragma('journal_mode = WAL');
  const main = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('ai-key-dir') ?? null);
  migrateWorkingCopy(db);
  console.log(
    `keys: anthropic ${seed.keys.anthropicApiKey ? 'set' : 'MISSING'}, openai ${seed.keys.openaiApiKey ? 'set' : 'MISSING'}`,
  );
  const labelsText = readFileSync(arg('labels')!, 'utf8');
  const s = getSettings(db);
  db.prepare(`DELETE FROM settings WHERE key = 'ai'`).run();
  updateSettings(db, { ai: { ...s.ai, labeledOnly: false } });
  const row5 = stageRow(ENGLISH_AUDIO, 5);
  const row4 = stageRow(ENGLISH_AUDIO, 4);
  setAudioStageMode(db, row5, 'analyse');
  const { core, runner } = cleanupAi(db, {
    seed,
    log: (m) => console.log(`${t()} ${m}`),
  });
  // The copy carries this month's spending record (the limit is the month's total): the run
  // may spend at most --limit on top of it.
  const spentBefore = core.room().spentUsd;
  console.log(`spent this month before the run: $${spentBefore.toFixed(2)}`);
  core.updateSettings({
    spendLimitUsd: Math.ceil((spentBefore + Number(arg('limit') ?? 1)) * 100) / 100,
    modes: { 'claude-haiku-5-5': 'direct', 'gpt-6-luna': 'direct' },
  });
  const stage = new AudioStage5({
    db,
    runner,
    library: ENGLISH_AUDIO,
    readLabels: () => ({ text: labelsText, error: null }),
    log: (m) => console.log(`${t()} ${m}`),
  });
  const s4 = getAudioStage(db, row4).progress as { analysisId: string };
  let p = stage.progress();
  if (!p || p.stage4Id !== s4.analysisId) p = stage.restart();
  const t0 = Date.now();
  for (;;) {
    const r = await stage.step(() => false, s4.analysisId);
    p = stage.progress()!;
    if (has('estimate') && p.phase !== 'evidence') {
      console.log(`evidence done: ${p.units} units`);
      return;
    }
    if (r === 'done') break;
    if (r === 'wait') {
      const st = getAudioStage(db, row5);
      if (st.pauseReason) {
        console.log(`${t()} paused: ${st.pauseDetail}`);
        if (/limit/i.test(String(st.pauseReason))) break;
      }
      console.log(`${t()} ${p.phase} ${JSON.stringify(p.ai)}`);
      await sleep(10_000);
    }
  }
  const report = {
    minutes: (Date.now() - t0) / 60000,
    gate: p.gate,
    ai: p.ai,
    invented: p.invented,
    cost: p.cost,
    counts: p.counts,
    spent: db
      .prepare(
        `SELECT SUM(cost_usd) AS c, SUM(input_tokens) AS i, SUM(output_tokens) AS o, COUNT(*) AS n
         FROM ai_requests WHERE stage = 'audio5en'`,
      )
      .get(),
    byModel: db
      .prepare(
        `SELECT model, mode, COUNT(*) AS n, SUM(cost_usd) AS c FROM ai_requests
         WHERE stage = 'audio5en' GROUP BY model, mode`,
      )
      .all(),
    countsAll: valueCounts(db, 'audio5en'),
  };
  writeFileSync(arg('out') ?? 'wp22a-stage5-report.json', JSON.stringify(report, null, 1));
  console.log(
    JSON.stringify(
      { minutes: report.minutes, gate: p.gate, cost: p.cost, spent: report.spent },
      null,
      1,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
