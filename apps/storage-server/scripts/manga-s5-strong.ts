/**
 * Manga stage 5 with the stronger pair: Sonnet 5.5 + Sol answer the labeled manga-library books
 * on stage 5's stored evidence and prompt (unchanged), under a stage key of their own, on a fresh
 * working cleanup.db (nothing live is written). Answers are written as JSON lines for scoring.
 *
 *   npx ts-node --transpile-only scripts/manga-s5-strong.ts --items <items.db> --seed <seed.db>
 *     --key-dir <dir with ai-secrets.key> --work <work.db> --out <answers.jsonl> [--limit 1]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import { AiRunner } from '../src/ai/runner';
import { runSpend } from '../src/ai/spend';
import { waitText } from '../src/ai/waits';
import { CLEANUP_AI_SOURCE, cleanupFeatureOf } from '../src/cleanup/ai-features';
import { STAGE5_SPEC, type Stage5Answer } from '../src/cleanup/stage5/prompt';
import { cleanupAi, migrateWorkingCopy, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SONNET = 'claude-sonnet-5-5';
const SOL = 'gpt-6.1-sol';

async function main() {
  const work = arg('work')!;
  const reuse = process.argv.includes('--reuse');
  if (!reuse) for (const x of [work, work + '-wal', work + '-shm']) fs.rmSync(x, { force: true });
  const db = new Database(work);
  db.pragma('journal_mode = WAL');
  const main = new Database(arg('seed')!, { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('key-dir')!);
  if (!seed.keys.anthropicApiKey || !seed.keys.openaiApiKey) throw new Error('keys not read');
  migrateWorkingCopy(db);
  const items = new Database(arg('items')!, { readonly: true, fileMustExist: true });
  const rows = items.prepare(`SELECT * FROM items`).all() as {
    item_key: string;
    evidence: Buffer;
    evidence_version: number;
    evidence_hash: string;
    labeled: number;
    updated_at: number;
  }[];
  const SPEC = {
    ...STAGE5_SPEC,
    stage: 'calibre5-m',
    tasks: {
      primary: 'measure.sonnet',
      secondary: 'measure.sol',
      upgradePrimary: 'measure.sonnet',
      upgradeSecondary: 'measure.sol',
    },
  } as typeof STAGE5_SPEC;
  const put = db.prepare(
    `INSERT OR IGNORE INTO ai_items (stage, item_key, evidence, evidence_version, evidence_hash, labeled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (const r of rows)
      put.run(
        SPEC.stage,
        r.item_key,
        r.evidence,
        r.evidence_version,
        r.evidence_hash,
        1,
        r.updated_at,
      );
  })();
  const keys = rows.map((r) => r.item_key);
  const { core } = cleanupAi(db, { seed, log });
  const limit = Number(arg('limit') ?? 1);
  core.updateSettings({
    spendLimitUsd: Math.round((core.room().spentUsd + limit) * 100) / 100,
    modes: { [SONNET]: 'direct', [SOL]: 'direct' },
    directWorkers: 8,
  });
  const strong = new AiRunner({
    db,
    core,
    source: CLEANUP_AI_SOURCE,
    featureOf: cleanupFeatureOf,
    modelFor: (t) => (t === 'measure.sonnet' ? SONNET : t === 'measure.sol' ? SOL : ''),
    onlyLabeled: () => false,
    log,
  });
  const RUN = 'manga-s5-strong';
  if (!reuse) {
    strong.enqueue(SPEC, 'primary', keys, RUN);
    strong.enqueue(SPEC, 'secondary', keys, RUN);
  }
  log(`asking ${keys.length} books, cap $${limit}`);
  let last = '';
  for (;;) {
    const r = await strong.step(SPEC, RUN, () => false);
    if (r.pending === 0) break;
    const w = r.wait ? waitText(r.wait) : '';
    if (w && w !== last) log(w);
    last = w;
    if (runSpend(db, SPEC.stage, RUN).costUsd >= limit) {
      log('cap reached; stopped');
      break;
    }
    await sleep(1500);
  }
  const out: string[] = [];
  for (const k of keys) {
    const a = (role: 'primary' | 'secondary') => {
      const x = strong.answerOf(SPEC, role, k);
      return x?.state === 'answered' ? (x.answer as Stage5Answer) : null;
    };
    out.push(JSON.stringify({ key: k, S: a('primary'), O: a('secondary') }));
  }
  fs.writeFileSync(arg('out')!, out.join('\n') + '\n');
  log(`done, $${runSpend(db, SPEC.stage, RUN).costUsd.toFixed(4)}`);
  db.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
