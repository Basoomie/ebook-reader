/**
 * Manga stage 5 with AniList in the evidence: Haiku AND Luna (production's pair) answer the labeled
 * manga-library books that have a matching AniList entry, on stage 5's stored evidence plus an
 * `anilist` object (genres and non-spoiler tags of rank >= 40), under a stage key of its own, on a
 * fresh working cleanup.db (nothing live is written). Answers are written as JSON lines.
 *
 *   npx ts-node --transpile-only scripts/manga-s5-anilist.ts --items <items.db> --seed <seed.db>
 *     --key-dir <dir> --ani <ani-items.json> --work <work.db> --out <answers.jsonl> [--limit 1]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import { createHash } from 'crypto';
import { gunzipSync, gzipSync } from 'zlib';
import { AiRunner } from '../src/ai/runner';
import { runSpend } from '../src/ai/spend';
import { waitText } from '../src/ai/waits';
import { CLEANUP_AI_SOURCE, cleanupFeatureOf } from '../src/cleanup/ai-features';
import {
  STAGE5_SPEC,
  STAGE5_SYSTEM,
  stage5UserText,
  type Stage5Answer,
  type Stage5Evidence,
} from '../src/cleanup/stage5/prompt';
import { cleanupAi, migrateWorkingCopy, readAiSeed } from './lib/cleanup-ai';

type Ev = Stage5Evidence & { anilist?: { genres: string[]; tags: string[] } };

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HAIKU = 'claude-haiku-5-5';
const LUNA = 'gpt-6-luna';

const BASE = process.argv.includes('--base');
const SYSTEM = BASE
  ? STAGE5_SYSTEM
  : `${STAGE5_SYSTEM}

Some books also carry "anilist": the genres and the story tags of the book's series on AniList, a manga database. They describe the whole series. Use them as evidence like the description, but only for ids that exist in the lists above.${
      process.argv.includes('--rule')
        ? `

State a genre or tag only when the description, the store categories or the AniList lists support it. Never add one from what you remember about the series or its popularity.`
        : ''
    }`;

async function main() {
  const work = arg('work')!;
  for (const x of [work, work + '-wal', work + '-shm']) fs.rmSync(x, { force: true });
  const db = new Database(work);
  db.pragma('journal_mode = WAL');
  const main = new Database(arg('seed')!, { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('key-dir')!);
  if (!seed.keys.anthropicApiKey || !seed.keys.openaiApiKey) throw new Error('keys not read');
  migrateWorkingCopy(db);
  const items = new Database(arg('items')!, { readonly: true, fileMustExist: true });
  const ani = JSON.parse(fs.readFileSync(arg('ani')!, 'utf8')) as Record<
    string,
    { genres: string[]; tags: string[] }
  >;
  const rows = items.prepare(`SELECT * FROM items`).all() as {
    item_key: string;
    evidence: Buffer;
    evidence_version: number;
    updated_at: number;
  }[];
  const SPEC = {
    ...STAGE5_SPEC,
    stage: BASE ? 'calibre5-base' : process.argv.includes('--rule') ? 'calibre5-ar' : 'calibre5-a',
    promptVersion: 'calibre5-anilist-1',
    system: SYSTEM,
    userText: (e: Ev) => {
      const base = JSON.parse(stage5UserText(e)) as Record<string, unknown>;
      if (e.anilist) base.anilist = e.anilist;
      return JSON.stringify(base, null, 1);
    },
    tasks: {
      primary: 'measure.haiku',
      secondary: 'measure.luna',
      upgradePrimary: 'measure.haiku',
      upgradeSecondary: 'measure.luna',
    },
  } as unknown as typeof STAGE5_SPEC;
  const put = db.prepare(
    `INSERT OR IGNORE INTO ai_items (stage, item_key, evidence, evidence_version, evidence_hash, labeled, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const keys: string[] = [];
  db.transaction(() => {
    for (const r of rows) {
      const only = arg('only')
        ? new Set(JSON.parse(fs.readFileSync(arg('only')!, 'utf8')) as string[])
        : null;
      if (only && !only.has(r.item_key)) continue;
      const a = BASE ? undefined : ani[r.item_key];
      if (!BASE && !a) continue;
      const ev = JSON.parse(gunzipSync(r.evidence).toString('utf8')) as Ev;
      if (a) ev.anilist = a;
      const body = JSON.stringify(ev);
      put.run(
        SPEC.stage,
        r.item_key,
        gzipSync(Buffer.from(body, 'utf8')),
        r.evidence_version,
        createHash('sha1').update(body).digest('hex'),
        1,
        r.updated_at,
      );
      keys.push(r.item_key);
    }
  })();
  const { core } = cleanupAi(db, { seed, log });
  const limit = Number(arg('limit') ?? 1);
  core.updateSettings({
    spendLimitUsd: Math.round((core.room().spentUsd + limit) * 100) / 100,
    modes: { [HAIKU]: 'direct', [LUNA]: 'direct' },
    directWorkers: 8,
  });
  const runner = new AiRunner({
    db,
    core,
    source: CLEANUP_AI_SOURCE,
    featureOf: cleanupFeatureOf,
    modelFor: (t) => (t === 'measure.haiku' ? HAIKU : t === 'measure.luna' ? LUNA : ''),
    onlyLabeled: () => false,
    log,
  });
  const RUN = 'manga-s5-anilist';
  runner.enqueue(SPEC, 'primary', keys, RUN);
  runner.enqueue(SPEC, 'secondary', keys, RUN);
  log(`asking ${keys.length} books, cap $${limit}`);
  let last = '';
  for (;;) {
    const r = await runner.step(SPEC, RUN, () => false);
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
      const x = runner.answerOf(SPEC, role, k);
      return x?.state === 'answered' ? (x.answer as Stage5Answer) : null;
    };
    out.push(JSON.stringify({ key: k, H: a('primary'), U: a('secondary') }));
  }
  fs.writeFileSync(arg('out')!, out.join('\n') + '\n');
  log(`done, $${runSpend(db, SPEC.stage, RUN).costUsd.toFixed(4)}`);
  db.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
