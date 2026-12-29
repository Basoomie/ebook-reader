/**
 * The user's tags in a question of their own (stage5/your-tags.ts), the paid test: is a tag the
 * new question gives right, how many books that should have one get it, and how does that compare
 * with the earlier way (the tags inside the stage's own question, measured 2026-12-28)?
 *
 * WHAT SHIPS (written before any answer):
 *   Every new book (Japanese novels, manga, English books): beside the stage's own question, which
 *   is unchanged, `yourTagsSpec(the list, the book's language)` is asked with
 *   stage5.upgradePrimary AND stage5.upgradeSecondary (English: stage5en.upgradePrimary AND
 *   stage5en.upgradeSecondary), the live settings; a tag is the book's when both give it
 *   (`yourTagsOf`).
 * HERE: the same code, question, models and settings, on the books of the 2026-12-28 test
 * (`items.json` of that run: the same sample, each book's evidence as the stage stored it), so the
 * two ways are compared on equal terms. Every book is asked once.
 * THE LIST in the test: ヤンデレ / Yandere, ツンデレ / Tsundere, 逆ハーレム / Reverse harem, group
 * Tags, no meaning line: the live list as it will be at release.
 * DIFFERENCES from what ships: library books, not newly arrived ones; one answer per question.
 * NEVER IN THE SAMPLE (as on 2026-12-28): books on the erotic shelves, books whose title, blurb or
 * categories pair adult words with words for the young, manga-library 1232 and 5430. Also left
 * out now: japanese-library 27821 (the 2026-12-28 test did not judge it and counted it against;
 * it is not opened again).
 * NO REFERENCE BOOKS: English (no English book's title or blurb names one of the three).
 *
 * GOOD ENOUGH (written before any answer), per group:
 *   1. right: every tag given is checked by reading the book's title and blurb (verdicts.json; a
 *      tag not read counts against); at least 95 % right.
 *   2. found: of the books whose own title or blurb names a tag, at least as many as the earlier
 *      way found on the same books (novels 77 of 81, manga 31 of 32); the books only an outside
 *      site names are reported, no bar.
 *   3. random books: how many get a tag, each one read.
 * A group that misses a bar does not ship; `score` exits 1.
 *
 *   prepare --db <cleanup.db copy> --main <ttsu.db copy> --work <dir>      (PC: test.db, seed.db)
 *   ask     --work <dir> --key-dir <dir with ai-secrets.key> [--fake]      (NAS; cap $5)
 *   score   --work <dir> --before <answers.json of 2026-12-28> [--verdicts <file>]   (PC)
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { AiCoreDeps } from '../src/ai/core';
import type { BatchItem, CallResult } from '../src/ai/providers';
import { runSpend } from '../src/ai/spend';
import type { AiStageSpec } from '../src/ai/types';
import { waitNeedsUser, waitText } from '../src/ai/waits';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { type TagListSetting } from '../src/cleanup/stage5/tag-list';
import {
  YOUR_ROLES,
  YOUR_TAGS_EVIDENCE_VERSION,
  yourTagsOf,
  yourTagsSpec,
  type YourTagsAnswer,
} from '../src/cleanup/stage5/your-tags';
import { cleanupAi, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const mode = process.argv[2];
const work = path.resolve(arg('work') ?? '.');
const file = (n: string) => path.join(work, n);
const log = (m: string) => {
  const line = `${new Date().toISOString()} ${m}`;
  console.log(line);
  if (mode === 'ask') fs.appendFileSync(file('ask2.log'), `${line}\n`);
};

const CAP_USD = 5;
const LIST: TagListSetting = {
  removed: [],
  added: [
    { group: 'tag', label: 'ヤンデレ', en: 'Yandere' },
    { group: 'tag', label: 'ツンデレ', en: 'Tsundere' },
    { group: 'tag', label: '逆ハーレム', en: 'Reverse harem' },
  ],
};
type Group = 'novels' | 'manga' | 'english';
const GROUPS: Group[] = ['english', 'manga', 'novels'];
/** Left out since the 2026-12-28 run (see the header). */
const LEFT_OUT = new Set(['novels:27821']);

interface Item {
  group: Group;
  sets: ('random' | 'source' | 'blurb')[];
  id: number;
  title: string;
  /** Which tags an outside source states, and which the title or blurb names. */
  source: string[];
  blurb: string[];
  evidence: unknown;
}
const items = () =>
  (JSON.parse(fs.readFileSync(file('items.json'), 'utf8')) as Item[]).filter(
    (i) => !LEFT_OUT.has(`${i.group}:${i.id}`),
  );
const keyOf = (i: Item) => `tags:${i.group}:${i.id}`;

function prepare() {
  for (const n of ['test.db', 'seed.db']) fs.rmSync(file(n), { force: true });
  const from = new Database(arg('db')!, { readonly: true, fileMustExist: true });
  const db = new Database(file('test.db'));
  migrateCleanup(db, { beforeAiMove: () => undefined });
  for (const r of from.prepare('SELECT * FROM settings').all() as Record<string, unknown>[]) {
    const c = Object.keys(r);
    db.prepare(
      `INSERT OR REPLACE INTO settings (${c.join()}) VALUES (${c.map(() => '?').join()})`,
    ).run(...Object.values(r));
  }
  updateSettings(db, { tagList: LIST });
  const s = getSettings(db);
  const list = items();
  log(
    `${list.length} books, ${list.length * 2} questions; models ${[
      'stage5.upgradePrimary',
      'stage5.upgradeSecondary',
      'stage5en.upgradePrimary',
      'stage5en.upgradeSecondary',
    ]
      .map((t) => `${t}=${(s.models as Record<string, string>)[t]}`)
      .join(', ')}`,
  );
  for (const lang of ['ja', 'en'] as const) {
    const spec = yourTagsSpec(s.tagList, lang)!;
    log(`question ${spec.stage} ${spec.promptVersion}\n${spec.system}`);
  }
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

interface Plan {
  run: string;
  spec: AiStageSpec<never>;
  keys: string[];
  items: { key: string; evidence: unknown; labeled: boolean }[];
}

function plans(db: Database.Database): Plan[] {
  const list = items();
  return (['ja', 'en'] as const).map((lang) => {
    const its = list
      .filter((i) => (i.group === 'english') === (lang === 'en'))
      .map((i) => ({ key: keyOf(i), evidence: i.evidence, labeled: true }));
    return {
      run: `your-tags:${lang}`,
      spec: yourTagsSpec(getSettings(db).tagList, lang) as unknown as AiStageSpec<never>,
      keys: its.map((i) => i.key),
      items: its,
    };
  });
}

async function ask(providers?: AiCoreDeps['providers']) {
  log('SCRIPT START');
  if (fs.existsSync(file('answers2.json'))) throw new Error('answers2.json exists: already asked');
  const db = new Database(file('test.db'), { fileMustExist: true });
  const main = new Database(file('seed.db'), { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('key-dir') ?? null);
  if (providers) seed.keys = { anthropicApiKey: 'fake', openaiApiKey: 'fake' };
  if (!seed.keys.anthropicApiKey || !seed.keys.openaiApiKey) throw new Error('keys not read');
  const { core, runner } = cleanupAi(db, { seed, log, providers });
  // The live settings as they are; only this run's own spending cap. A restart goes on under the
  // cap it started with (cap2.json).
  const capFile = file('cap2.json');
  const limit = fs.existsSync(capFile)
    ? (JSON.parse(fs.readFileSync(capFile, 'utf8')) as { limit: number }).limit
    : core.room().spentUsd + CAP_USD;
  fs.writeFileSync(capFile, JSON.stringify({ limit }));
  core.updateSettings({ spendLimitUsd: limit });
  const all = plans(db);
  for (const p of all) {
    runner.putItems(p.spec, p.items as never, YOUR_TAGS_EVIDENCE_VERSION);
    for (const r of YOUR_ROLES) runner.enqueue(p.spec, r as never, p.keys, p.run);
    log(`${p.run}: ${p.keys.length} x 2 (${p.spec.promptVersion})`);
  }
  log(`cap $${CAP_USD}`);
  let last = '';
  for (;;) {
    let pending = 0;
    const waits: string[] = [];
    for (const p of all) {
      const r = await runner.step(p.spec, p.run, () => false);
      pending += r.pending;
      if (r.wait) {
        waits.push(waitText(r.wait));
        if (waitNeedsUser(r.wait)) throw new Error(`stopped: ${waitText(r.wait)}`);
      }
    }
    const spent = all.reduce(
      (a, p) => a + ((runSpend(db, p.spec.stage, p.run) as { costUsd: number }).costUsd ?? 0),
      0,
    );
    const w = `${pending} open, $${spent.toFixed(2)}${waits.length ? `; ${[...new Set(waits)].join('; ')}` : ''}`;
    if (w !== last) {
      log(w);
      fs.writeFileSync(file('status2.txt'), `${new Date().toISOString()} ${w}\n`);
    }
    last = w;
    if (pending === 0) break;
    await new Promise((x) => setTimeout(x, 5000));
  }
  const out: Record<string, unknown[]> = {};
  const cost: Record<string, number> = {};
  for (const p of all) {
    for (const k of p.keys) out[k] = YOUR_ROLES.map((r) => runner.answerOf(p.spec, r as never, k));
    cost[p.run] = (runSpend(db, p.spec.stage, p.run) as { costUsd: number }).costUsd ?? 0;
  }
  fs.writeFileSync(file('answers2.json'), JSON.stringify({ cost, out }));
  log(`SCRIPT END ${JSON.stringify(cost)}`);
  db.close();
}

type Stored = { model: string; state: string; answer: YourTagsAnswer | null } | null;

function score() {
  const { cost, out } = JSON.parse(fs.readFileSync(file('answers2.json'), 'utf8')) as {
    cost: Record<string, number>;
    out: Record<string, Stored[]>;
  };
  // The earlier way on the same books: the tags inside the stage's own question (arm `new`).
  const before = (
    JSON.parse(fs.readFileSync(arg('before')!, 'utf8')) as {
      out: Record<string, ({ state: string; answer: { tags: string[] } | null } | null)[]>;
    }
  ).out;
  const vfile = arg('verdicts') ?? file('verdicts2.json');
  const verdicts = fs.existsSync(vfile)
    ? (JSON.parse(fs.readFileSync(vfile, 'utf8')) as Record<string, string>)
    : {};
  const ids = LIST.added.map((a) => a.label);
  const db = new Database(':memory:');
  migrateCleanup(db, { beforeAiMove: () => undefined });
  updateSettings(db, { tagList: LIST });
  const list = getSettings(db).tagList;
  const lines: string[] = [`cost ${JSON.stringify(cost)}`];
  const toCheck: unknown[] = [];
  const failed: string[] = [];
  for (const group of GROUPS) {
    const mine = items().filter((i) => i.group === group);
    const spec = yourTagsSpec(list, group === 'english' ? 'en' : 'ja')!;
    const givenNow = (i: Item): string[] => {
      const a = out[keyOf(i)] ?? [];
      const runner = {
        answerOf: (_: unknown, role: string) => a[YOUR_ROLES.indexOf(role as never)],
      };
      return [...yourTagsOf(runner as never, spec, YOUR_ROLES, keyOf(i))];
    };
    const givenBefore = (i: Item): string[] => {
      const a = before[`new:${i.group}:${i.id}`] ?? [];
      const t = a.map((x) => (x?.state === 'answered' && x.answer ? new Set(x.answer.tags) : null));
      return t[0] && t[1] ? ids.filter((id) => t[0]!.has(id) && t[1]!.has(id)) : [];
    };
    const unanswered = mine.filter((i) =>
      (out[keyOf(i)] ?? []).some((x) => x?.state !== 'answered'),
    );
    let given = 0;
    let right = 0;
    let unread = 0;
    const wrong: string[] = [];
    for (const i of mine)
      for (const t of givenNow(i)) {
        given++;
        const k = `${group}:${i.id}:${t}`;
        if (verdicts[k] === 'right') right++;
        else if (verdicts[k]) wrong.push(`${i.id} ${t} (${verdicts[k]})`);
        else {
          unread++;
          toCheck.push({ key: k, title: i.title, evidence: i.evidence });
        }
      }
    const found = (set: 'blurb' | 'source', of: (i: Item) => string[]) => {
      let n = 0;
      let all = 0;
      for (const i of mine.filter((x) => x.sets.includes(set)))
        for (const t of set === 'blurb' ? i.blurb : i.source) {
          all++;
          if (of(i).includes(t)) n++;
        }
      return `${n} of ${all}`;
    };
    const random = mine.filter((i) => i.sets.includes('random'));
    const one = [
      ...new Set(
        mine.flatMap((i) =>
          (out[keyOf(i)] ?? []).flatMap((x, n) =>
            x?.state === 'answered' && x.answer
              ? x.answer.tags.filter((t) => !givenNow(i).includes(t)).map(() => `${i.id}:${n}`)
              : [],
          ),
        ),
      ),
    ].length;
    lines.push(
      `${group}: asked ${mine.length} (not answered by both: ${unanswered.length})`,
      `   given ${given}: right ${right}, wrong ${wrong.length}, not read ${unread}${wrong.length ? ` [${wrong.join('; ')}]` : ''}`,
      `   earlier way on the same books: given ${mine.reduce((a, i) => a + givenBefore(i).length, 0)}`,
      `   found where the title or blurb names it: ${found('blurb', givenNow)} (earlier way ${found('blurb', givenBefore)})`,
      `   found where only an outside site names it: ${found('source', givenNow)} (earlier way ${found('source', givenBefore)})`,
      `   random books with a tag: ${random.filter((i) => givenNow(i).length).length} of ${random.length} (earlier way ${random.filter((i) => givenBefore(i).length).length})`,
      `   one model alone (not written): ${one}`,
    );
    if (unread) failed.push(`${group}: ${unread} given tags not read`);
    if (given && right / given < 0.95)
      failed.push(`${group}: right ${right} of ${given} (bar 95 %)`);
    const [n, , all] = found('blurb', givenNow).split(' ').map(Number);
    const [b] = found('blurb', givenBefore).split(' ').map(Number);
    if (all && n < b) failed.push(`${group}: found ${n} of ${all}, the earlier way ${b}`);
  }
  lines.push(failed.length ? `MISSED: ${failed.join(' | ')}` : 'every bar met');
  fs.writeFileSync(file('report2.txt'), `${lines.join('\n')}\n`);
  fs.writeFileSync(file('to-check2.json'), JSON.stringify(toCheck, null, 1));
  console.log(lines.join('\n'));
  if (failed.length) process.exit(1);
}

/** Both providers answered from memory (a rehearsal of `ask`: nothing leaves this PC). */
const fake: AiCoreDeps['providers'] = (provider) => {
  const batches = new Map<string, BatchItem[]>();
  const json = { tags: [] };
  const answer = (): CallResult => ({
    kind: 'answered',
    text: JSON.stringify(json),
    json,
    usage: { input: 500, output: 20, cacheRead: 0, cacheWrite: 0 },
  });
  return {
    provider,
    listModels: async () => ['claude-sonnet-5-5', 'gpt-6.1-sol', 'claude-haiku-5-5', 'gpt-6-luna'],
    call: async () => answer(),
    submitBatch: async (its: BatchItem[]) => {
      const id = `fake-${provider}-${batches.size + 1}`;
      batches.set(id, its);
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
