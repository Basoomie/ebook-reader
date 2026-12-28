/**
 * BOOK☆WALKER's ジャンル tags, the paid test (the user's "Run the test", 2026-12-28): do the models
 * that decide a new book's genres and tags do better or worse when they are shown those tags?
 *
 * What ships: a new arrival's stage 5 (arrivals/stage5-pass.ts): stage5SpecFor(the tag list),
 * upgradePrimary AND upgradeSecondary, the live settings, ownTerms (rules 14). Here: the same
 * code, prompt, models and settings on the 40 labeled text books whose evidence the tags change,
 * each asked twice, with its evidence as stored (`old`) and with the tags (`new`).
 * Differences from what ships: labeled library books, not new ones; one answer per question.
 *
 * Good enough (written before any answer): with the tags
 *   1. no genre or tag is wrong that is not wrong without them,
 *   2. genres found and tags found are not lower than without them,
 *   3. the app's own bars hold (gate.stage5: genres 95 % right, 85 % found; tags 95 % right, 68 %
 *      found).
 * Any miss = the tags are not shown to the models.
 *
 *   prepare --items <labeled.json of bw-tags-rehearse --labeled-out> --db <cleanup.db copy>
 *           --main <ttsu.db copy> --work <dir>          (PC: test.db and seed.db, small)
 *   ask     --work <dir> --key-dir <dir with ai-secrets.key> [--fake]       (NAS; $2 cap)
 *   score   --work <dir> --labels <genre-labels.json>                       (PC)
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { AiCoreDeps } from '../src/ai/core';
import type { BatchItem, CallResult } from '../src/ai/providers';
import { runSpend } from '../src/ai/spend';
import { waitNeedsUser, waitText } from '../src/ai/waits';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import { isNovelOfAnime, ownTerms } from '../src/cleanup/stage5/decide';
import { adaptationText, type Stage5Item } from '../src/cleanup/stage5/evidence';
import { belowBars, loadGenreLabels, scoreSet } from '../src/cleanup/stage5/gate';
import {
  STAGE5_EVIDENCE_VERSION,
  stage5SpecFor,
  type Stage5Answer,
} from '../src/cleanup/stage5/prompt';
import { effectiveVocab } from '../src/cleanup/stage5/tag-list';
import { BY_ID, TAG_IDS } from '../src/cleanup/stage5/vocab';
import { cleanupAi, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const mode = process.argv[2];
const work = path.resolve(arg('work')!);
const file = (n: string) => path.join(work, n);
const log = (m: string) => {
  const line = `${new Date().toISOString()} ${m}`;
  console.log(line);
  if (mode === 'ask') fs.appendFileSync(file('ask.log'), `${line}\n`);
};
const RUN = 'bw-tags-paid-test';
/** The app reserves about three times what these questions cost (0.35 expected). */
const CAP_USD = 2;
const ROLES = ['upgradePrimary', 'upgradeSecondary'] as const;
const ARMS = ['old', 'new'] as const;

interface Item {
  gid: string;
  title: string;
  old: Stage5Item;
  new: Stage5Item;
}
const items = () => JSON.parse(fs.readFileSync(file('items.json'), 'utf8')) as Item[];
const specOf = (db: Database.Database) => stage5SpecFor(effectiveVocab(getSettings(db).tagList));

function prepare() {
  fs.mkdirSync(work, { recursive: true });
  for (const n of ['test.db', 'seed.db']) fs.rmSync(file(n), { force: true });
  fs.copyFileSync(arg('items')!, file('items.json'));
  const from = new Database(arg('db')!, { readonly: true, fileMustExist: true });
  const db = new Database(file('test.db'));
  migrateCleanup(db, { beforeAiMove: () => undefined });
  const rows = from.prepare('SELECT * FROM settings').all() as Record<string, unknown>[];
  for (const r of rows) {
    const c = Object.keys(r);
    db.prepare(
      `INSERT OR REPLACE INTO settings (${c.join()}) VALUES (${c.map(() => '?').join()})`,
    ).run(...Object.values(r));
  }
  const s = getSettings(db);
  log(
    `${items().length} books; models ${ROLES.map((r) => s.models[`stage5.${r}`]).join(' + ')}; ` +
      `prompt ${specOf(db).promptVersion}; labeledOnly ${s.ai.labeledOnly}`,
  );
  db.close();
  const main = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const seed = new Database(file('seed.db'));
  for (const t of ['ai_secrets', 'ai_settings']) {
    const { sql } = main.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(t) as {
      sql: string;
    };
    seed.exec(sql);
    for (const r of main.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[])
      seed
        .prepare(
          `INSERT INTO ${t} VALUES (${Object.keys(r)
            .map(() => '?')
            .join()})`,
        )
        .run(...Object.values(r));
  }
  seed.close();
}

async function ask(providers?: AiCoreDeps['providers']) {
  log('SCRIPT START');
  if (fs.existsSync(file('answers.json'))) throw new Error('answers.json exists: already asked');
  const db = new Database(file('test.db'), { fileMustExist: true });
  const main = new Database(file('seed.db'), { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('key-dir')!);
  if (providers) seed.keys = { anthropicApiKey: 'fake', openaiApiKey: 'fake' };
  if (!seed.keys.anthropicApiKey || !seed.keys.openaiApiKey) throw new Error('keys not read');
  const { core, runner } = cleanupAi(db, { seed, log, providers });
  // The live settings as they are; only this run's own spending cap.
  core.updateSettings({ spendLimitUsd: core.room().spentUsd + CAP_USD });
  const spec = specOf(db);
  const list = items();
  const key = (arm: string, gid: string) => `${arm}:${gid}`;
  runner.putItems(
    spec,
    ARMS.flatMap((arm) =>
      list.map((i) => ({ key: key(arm, i.gid), evidence: i[arm], labeled: true })),
    ),
    STAGE5_EVIDENCE_VERSION,
  );
  const keys = ARMS.flatMap((arm) => list.map((i) => key(arm, i.gid)));
  for (const r of ROLES) runner.enqueue(spec, r, keys, RUN);
  log(`asking ${keys.length} x ${ROLES.length}, cap $${CAP_USD}`);
  let last = '';
  for (;;) {
    const r = await runner.step(spec, RUN, () => false);
    if (r.pending === 0) break;
    const w = `${r.pending} open${r.wait ? `; ${waitText(r.wait)}` : ''}`;
    if (w !== last) log(w);
    last = w;
    if (r.wait && waitNeedsUser(r.wait)) throw new Error('stopped: needs the user');
    await new Promise((x) => setTimeout(x, 2000));
  }
  const out = keys.map((k) => ({
    key: k,
    answers: ROLES.map((r) => runner.answerOf(spec, r, k)),
  }));
  const cost = (runSpend(db, spec.stage, RUN) as { costUsd: number }).costUsd;
  fs.writeFileSync(file('answers.json'), JSON.stringify({ cost, out }, null, 1));
  log(`SCRIPT END, $${cost.toFixed(4)}`);
  db.close();
}

function score() {
  const db = new Database(file('test.db'), { readonly: true });
  const bars = getSettings(db).gate.stage5;
  const labels = loadGenreLabels(arg('labels')!)!;
  const list = items();
  const { cost, out } = JSON.parse(fs.readFileSync(file('answers.json'), 'utf8')) as {
    cost: number;
    out: { key: string; answers: ({ state: string; answer: Stage5Answer } | null)[] }[];
  };
  const terms = Object.fromEntries(
    ARMS.map((arm) => [
      arm,
      new Map(
        list.map((i) => {
          const a = out.find((o) => o.key === `${arm}:${i.gid}`)!.answers;
          const [p, s] = a.map((x) => (x?.state === 'answered' ? x.answer : null));
          const own = ownTerms({
            primary: p,
            secondary: s,
            ranobedbTags: i[arm].ranobedb_tags,
            storeCategories: i[arm].amazon_categories,
            adaptationText: adaptationText(i[arm]),
            novelOfAnime: () => isNovelOfAnime(i[arm].title, adaptationText(i[arm])),
          });
          return [i.gid, { asked: own.asked, ids: new Set(Object.keys(own.terms)) }];
        }),
      ),
    ]),
  );
  const isTag = (id: string) => TAG_IDS.has(id);
  const isGenre = (id: string) => !isTag(id) && BY_ID.get(id)?.kind !== 'adaptation';
  const scores = Object.fromEntries(
    ARMS.map((arm) => {
      const got = (g: string) => terms[arm].get(g)?.ids ?? null;
      const s = {
        genres: scoreSet(labels.genres, got, isGenre),
        tags: scoreSet(labels.tags, got, isTag),
      };
      return [arm, s];
    }),
  );
  console.log(`cost $${cost.toFixed(4)}`);
  for (const arm of ARMS) {
    const s = scores[arm];
    const unanswered = [...terms[arm]].filter(([, t]) => !t.asked).map(([g]) => g);
    for (const k of ['genres', 'tags'] as const)
      console.log(
        `${arm} ${k}: ${s[k].books} books; found ${s[k].found}/${s[k].core} (${s[k].foundPercent} %), ` +
          `right ${s[k].right}/${s[k].applied} (${s[k].rightPercent} %), wrong ${s[k].wrong.map((w) => `${w.gid}:${w.id}`).join(' ') || '-'}`,
      );
    console.log(`${arm} below the bars: ${belowBars(s, bars).join('; ') || 'none'}`);
    console.log(`${arm} without both answers: ${unanswered.join(' ') || 'none'}`);
  }
  for (const i of list) {
    const a = terms.old.get(i.gid)!.ids;
    const b = terms.new.get(i.gid)!.ids;
    const judge = (id: string) => {
      const l = (isTag(id) ? labels.tags : labels.genres)[i.gid];
      return !l
        ? 'no label'
        : l[0].includes(id)
          ? 'required'
          : l[1].includes(id)
            ? 'right'
            : 'WRONG';
    };
    const plus = [...b].filter((x) => !a.has(x)).map((x) => `+${x} (${judge(x)})`);
    const minus = [...a].filter((x) => !b.has(x)).map((x) => `-${x} (${judge(x)})`);
    if (plus.length + minus.length)
      console.log(
        `${i.gid} ${i.title}: ${[...plus, ...minus].join(' ')} | tags shown: ${i.new.store_categories.filter((c) => !i.old.store_categories.includes(c)).join('、')}`,
      );
  }
}

/** Both providers answered from memory (a rehearsal of `ask`: nothing leaves this PC). */
const fake: AiCoreDeps['providers'] = (provider) => {
  const batches = new Map<string, BatchItem[]>();
  const json = {
    genres: ['fantasy'],
    nonfiction_subjects: [],
    tags: ['magic'],
    anime_adaptation: false,
    manga_adaptation: false,
    confidence: 'high',
    basis: 'description',
  };
  const answer = (): CallResult => ({
    kind: 'answered',
    text: JSON.stringify(json),
    json,
    usage: { input: 3000, output: 100, cacheRead: 0, cacheWrite: 0 },
  });
  return {
    provider,
    listModels: async () => ['claude-sonnet-5-5', 'gpt-6.1-sol'],
    call: async () => answer(),
    submitBatch: async (items: BatchItem[]) => {
      const id = `fake-${batches.size + 1}`;
      batches.set(id, items);
      return { id, inputFileId: null };
    },
    batchStatus: async (id: string) => ({
      ended: true,
      status: 'ended',
      failed: false,
      done: batches.get(id)!.length,
    }),
    batchResults: async (id: string) =>
      batches.get(id)!.map((b) => ({ customId: b.customId, result: answer() })),
    cancelBatch: async () => undefined,
  };
};

async function main() {
  if (mode === 'prepare') prepare();
  else if (mode === 'ask') await ask(process.argv.includes('--fake') ? fake : undefined);
  else if (mode === 'score') score();
  else throw new Error('prepare | ask | score');
}
main().catch((e) => {
  log(`FAILED ${String(e)}`);
  process.exit(1);
});
