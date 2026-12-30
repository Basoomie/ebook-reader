/**
 * The check of the tags the models suggest (stage5/confirm.ts), the paid test: does it stop the
 * tags known to be wrong, and how many right ones does it keep?
 *
 * WHAT SHIPS (written before any answer): for a book of the manga library or an English library,
 *   every tag only the models gave it (no source states it) is put to stage5.upgradePrimary AND
 *   stage5.upgradeSecondary (English: stage5en.*) in the question `confirmSpec`; the tag is added
 *   only when both point at words that stand in the title or description (`confirmedOf`).
 * HERE: the same code, question, models, settings and stored text, asked once per book.
 *
 * THE BOOKS (all named by id; labels only score, they decide nothing):
 *   manga-labels   every manga read page by page on 2026-12-28 that has such a tag
 *   manga-pages    the manga read page by page on 2026-12-29 (random 40, doubtful 24)
 *   manga-unseen   60 more at random, no labels yet: every tag that passes is read afterwards
 *   english        every labeled English book with a tag from the models
 *
 * GOOD ENOUGH (written before any answer), per group:
 *   1. right: no tag that passes is wrong by the labels; for manga-unseen by the pages.
 *   2. kept: the share of the right tags that still pass is reported beside it, worst group first
 *      (no bar: a tag that is held leaves the book as it is today).
 * A group with a wrong tag passing does not ship; `score` exits 1.
 *
 *   prepare --db <cleanup.db copy> --main <ttsu.db copy> --lib <manga metadata copy>
 *           --labels <manga-pair-labels.json> --pages <dir with pages.json, blind/>
 *           --en-labels <english/genre-labels.json> --work <dir>          (PC, free; prints the price)
 *   ask     --work <dir> --key-dir <dir with ai-secrets.key> --cap <usd> [--fake]   (NAS)
 *   score   --work <dir> [--verdicts <file>]                              (PC, free)
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { AiCoreDeps } from '../src/ai/core';
import type { BatchItem, CallResult } from '../src/ai/providers';
import { modeOf, ungz } from '../src/ai/runner';
import { costOf, priceOf, runSpend } from '../src/ai/spend';
import { readAiSettings } from '../src/ai/settings';
import type { StoredAnswer } from '../src/ai/types';
import { waitNeedsUser, waitText } from '../src/ai/waits';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { getSettings } from '../src/cleanup/settings';
import {
  CONFIRM_EVIDENCE_VERSION,
  CONFIRM_ROLES,
  confirmedOf,
  confirmEvidence,
  confirmSpec,
  confirmTags,
  shownBy,
  type ConfirmAnswer,
  type ConfirmEvidence,
} from '../src/cleanup/stage5/confirm';
import type { TagLang } from '../src/cleanup/stage5/tag-list';
import { TAG_IDS } from '../src/cleanup/stage5/vocab';
import { cleanupAi, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const mode = process.argv[2];
const work = path.resolve(arg('work') ?? '.');
const file = (n: string) => path.join(work, n);
const json = <T>(f: string) => JSON.parse(fs.readFileSync(f, 'utf8')) as T;
const log = (m: string) => {
  const line = `${new Date().toISOString()} ${m}`;
  console.log(line);
  if (mode === 'ask') fs.appendFileSync(file('ask.log'), `${line}\n`);
};

type Group = 'manga-labels' | 'manga-pages' | 'manga-unseen' | 'english';
type Pair = [string[], string[]];
interface Item {
  group: Group;
  id: number | string;
  evidence: ConfirmEvidence;
  /** The checked tags the labels call right; null = not labeled (read afterwards). */
  right: string[] | null;
}
const langOf = (i: Item): TagLang => (i.group === 'english' ? 'en' : 'ja');
const keyOf = (i: Item) => `confirm:${i.group}:${i.id}`;
const items = () => json<Item[]>(file('items.json'));
const UNSEEN = 60;

/** About how many tokens a text is (as tag-looks.ts counts them). */
const tokensOf = (s: string) => {
  let latin = 0;
  for (const c of s) if (c <= '\u024f') latin++;
  return latin / 3 + ([...s].length - latin) * 1.1;
};

/** The same order every time, unrelated to the ids. */
const shuffled = (ids: number[]) => {
  let s = 20261229;
  const r = ids.map((id) => ((s = (s * 1103515245 + 12345) & 0x7fffffff), [s, id]));
  return r.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
};

function prepare() {
  const c = new Database(arg('db')!, { readonly: true, fileMustExist: true });
  const lib = new Database(arg('lib')!, { readonly: true, fileMustExist: true });
  const uuids = new Map(
    lib.prepare('SELECT id, uuid FROM books').raw().all() as [number, string][],
  );
  const tagList = getSettings(c).tagList;
  const libs = getSettings(c).libraries;
  const evOf = c.prepare('SELECT evidence FROM ai_items WHERE stage = ? AND item_key = ?');
  const own = new Map<string, { terms: Record<string, string[]> }>();
  for (const r of c
    .prepare(
      `SELECT item_key, value_json FROM ai_values WHERE stage = 'calibre5' AND field = 'own'`,
    )
    .iterate() as Iterable<{ item_key: string; value_json: string }>)
    if (r.value_json.includes('"pair"')) own.set(r.item_key, JSON.parse(r.value_json));
  const keys = new Map<string, string>();
  for (const k of own.keys()) keys.set(k.slice(k.indexOf(':') + 1), k);
  const out: Item[] = [];
  const evidenceOf = (stage: string, key: string, lang: TagLang, ids: string[]) => {
    const r = evOf.get(stage, key) as { evidence: Buffer } | undefined;
    if (!r) return null;
    const e = ungz<{ title: string; description: string | null; opening_text: string | null }>(
      r.evidence,
    );
    return confirmEvidence(e, confirmTags(tagList, lang, ids));
  };
  const onlyPair = (key: string) =>
    Object.entries(own.get(key)?.terms ?? {})
      .filter(([, s]) => s.length === 1 && s[0] === 'pair')
      .map(([id]) => id);
  const rightOf = (ids: string[], g: Pair | undefined, t: Pair | undefined) =>
    ids.filter((id) => ((TAG_IDS.has(id) ? t : g) ?? [[], []]).some((x) => x.includes(id)));
  const used = new Set<number>();
  const manga = (group: Group, id: number, label: { genres?: Pair; tags?: Pair } | null) => {
    const key = keys.get(uuids.get(id) ?? '');
    if (!key || used.has(id)) return false;
    const ids = onlyPair(key);
    const e = ids.length ? evidenceOf('calibre5', key, 'ja', ids) : null;
    if (!e) return false;
    used.add(id);
    out.push({ group, id, evidence: e, right: label && rightOf(ids, label.genres, label.tags) });
    return true;
  };
  const labels = json<{ genres: Record<string, Pair>; tags: Record<string, Pair> }>(arg('labels')!);
  for (const g of new Set([...Object.keys(labels.genres), ...Object.keys(labels.tags)]))
    manga('manga-labels', Number(g.replace(/^n/, '')), {
      genres: labels.genres[g],
      tags: labels.tags[g],
    });
  // Read page by page on 2026-12-29; a book that was not read (sexual pages) is left out entirely.
  const pages = json<{ id: number; n?: number }[]>(path.join(arg('pages')!, 'pages.json'));
  const notRead = new Set(
    json<{ not_read: number[] }>(path.join(arg('pages')!, 'verdicts605.json')).not_read,
  );
  const blind = Object.assign(
    {},
    ...[1, 2, 3, 4].map((n) => json(path.join(arg('pages')!, 'blind', `out${n}.json`))),
  ) as Record<string, { genres: Pair; tags: Pair; gap: string | null }>;
  pages.forEach((p, i) => {
    const b = blind[String(p.n ?? i + 1)];
    if (b && !b.gap && !notRead.has(p.id)) manga('manga-pages', p.id, b);
  });
  const rest = [...uuids].filter(([id, u]) => !used.has(id) && !notRead.has(id) && keys.has(u));
  let n = 0;
  for (const id of shuffled(rest.map(([id]) => id))) {
    if (n >= UNSEEN) break;
    if (manga('manga-unseen', id, null)) n++;
  }
  // English: every id the models gave (its stage keeps no sources beside them).
  const en = json<{ books: Record<string, { id: string; genres: Pair; tags?: Pair }> }>(
    arg('en-labels')!,
  ).books;
  const find = c.prepare(
    `SELECT calibre_uuid FROM calibre_arrival_files WHERE sha256 = ? AND calibre_uuid IS NOT NULL
       AND outcome IN ('added', 'better')`,
  );
  const decided = c.prepare('SELECT library_id, result_json FROM en5_books WHERE calibre_uuid = ?');
  for (const [sha, l] of Object.entries(en)) {
    const u = find.get(sha) as { calibre_uuid: string } | undefined;
    const d = u && (decided.get(u.calibre_uuid) as { library_id: string; result_json: string });
    if (!d) continue;
    const ids = (JSON.parse(d.result_json) as { ids: string[] }).ids;
    const known = ids.filter((id) => !TAG_IDS.has(id) || l.tags);
    const e = evidenceOf('calibre5en', `${d.library_id}:${u.calibre_uuid}`, 'en', known);
    if (e)
      out.push({
        group: 'english',
        id: l.id,
        evidence: e,
        right: rightOf(known, l.genres, l.tags),
      });
  }
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(file('items.json'), JSON.stringify(out));
  // The settings and the keys (still encrypted) for the paid step.
  for (const f of ['test.db', 'seed.db']) fs.rmSync(file(f), { force: true });
  const db = new Database(file('test.db'));
  migrateCleanup(db, { beforeAiMove: () => undefined });
  const put = (to: Database.Database, t: string, from: Database.Database) => {
    for (const r of from.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]) {
      const k = Object.keys(r);
      to.prepare(
        `INSERT OR REPLACE INTO ${t} (${k.join()}) VALUES (${k.map(() => '?').join()})`,
      ).run(...Object.values(r));
    }
  };
  put(db, 'settings', c);
  db.close();
  const main = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const seed = new Database(file('seed.db'));
  for (const t of ['ai_secrets', 'ai_settings']) {
    seed.exec(
      main.prepare('SELECT sql FROM sqlite_master WHERE name = ?').pluck().get(t) as string,
    );
    put(seed, t, main);
  }
  seed.close();
  // The price, with the app's prices and settings.
  const s = readAiSettings(main);
  const models = getSettings(c).models as unknown as Record<string, string>;
  const price = (list: { e: ConfirmEvidence; lang: TagLang }[]) => {
    let sum = 0;
    for (const { e, lang } of list) {
      const spec = confirmSpec(lang);
      for (const r of CONFIRM_ROLES) {
        const p = priceOf(s, models[(spec.tasks as Record<string, string>)[r]]);
        if (!p) throw new Error('no price for a model');
        sum += costOf(
          p,
          {
            input:
              tokensOf(spec.system) +
              tokensOf(spec.userText(e)) +
              tokensOf(JSON.stringify(spec.schema)),
            // An answer repeats each tag with a short passage.
            output: 20 + 45 * e.tags.length,
            cacheRead: 0,
            cacheWrite: 0,
          },
          modeOf(s, models[(spec.tasks as Record<string, string>)[r]]) !== 'direct',
          s.batchPriceFactor,
        );
      }
    }
    return sum;
  };
  for (const g of ['english', 'manga-labels', 'manga-pages', 'manga-unseen'] as Group[]) {
    const mine = out.filter((i) => i.group === g);
    const tags = mine.reduce((a, i) => a + i.evidence.tags.length, 0);
    const right = mine.reduce((a, i) => a + (i.right?.length ?? 0), 0);
    log(
      `${g}: ${mine.length} books, ${tags} tags${g === 'manga-unseen' ? '' : `, right ${right}, wrong ${tags - right}`}, no text ${mine.filter((i) => !i.evidence.text).length}, $${price(mine.map((i) => ({ e: i.evidence, lang: langOf(i) }))).toFixed(2)}`,
    );
  }
  const all: { e: ConfirmEvidence; lang: TagLang }[] = [];
  for (const k of own.keys()) {
    const ids = onlyPair(k);
    const e = ids.length ? evidenceOf('calibre5', k, 'ja', ids) : null;
    if (e) all.push({ e, lang: 'ja' });
  }
  const english: typeof all = [];
  for (const r of c
    .prepare('SELECT library_id, calibre_uuid, result_json FROM en5_books')
    .all() as {
    library_id: string;
    calibre_uuid: string;
    result_json: string | null;
  }[]) {
    const ids = r.result_json ? (JSON.parse(r.result_json) as { ids: string[] }).ids : [];
    const e = ids.length
      ? evidenceOf('calibre5en', `${r.library_id}:${r.calibre_uuid}`, 'en', ids)
      : null;
    if (e) english.push({ e, lang: 'en' });
  }
  log(`every manga with such a tag: ${all.length} books, $${price(all).toFixed(2)}`);
  log(`every English book: ${english.length} books, $${price(english).toFixed(2)}`);
  log(`libraries in the list: ${libs.length}`);
  log(
    `models ${CONFIRM_ROLES.map(
      (r) => models[(confirmSpec('ja').tasks as Record<string, string>)[r]],
    )
      .map((m) => `${m} (${modeOf(s, m)})`)
      .join(' + ')}`,
  );
}

async function ask(providers?: AiCoreDeps['providers']) {
  log('SCRIPT START');
  if (fs.existsSync(file('answers.json'))) throw new Error('answers.json exists: already asked');
  const db = new Database(file('test.db'), { fileMustExist: true });
  const main = new Database(file('seed.db'), { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('key-dir') ?? null);
  if (providers) seed.keys = { anthropicApiKey: 'fake', openaiApiKey: 'fake' };
  if (!seed.keys.anthropicApiKey || !seed.keys.openaiApiKey) throw new Error('keys not read');
  const cap = Number(arg('cap'));
  if (!(cap > 0)) throw new Error('--cap is missing');
  const { core, runner } = cleanupAi(db, { seed, log, providers });
  // A restart goes on under the cap it started with.
  const capFile = file('cap.json');
  const limit = fs.existsSync(capFile)
    ? json<{ limit: number }>(capFile).limit
    : core.room().spentUsd + cap;
  fs.writeFileSync(capFile, JSON.stringify({ limit }));
  core.updateSettings({ spendLimitUsd: limit });
  const plans = (['ja', 'en'] as const).map((lang) => {
    const mine = items().filter((i) => langOf(i) === lang);
    return { lang, run: `confirm-test:${lang}`, spec: confirmSpec(lang), mine };
  });
  for (const p of plans) {
    runner.putItems(
      p.spec,
      p.mine.map((i) => ({ key: keyOf(i), evidence: i.evidence, labeled: true })),
      CONFIRM_EVIDENCE_VERSION,
    );
    for (const r of CONFIRM_ROLES) runner.enqueue(p.spec, r, p.mine.map(keyOf), p.run);
    log(`${p.run}: ${p.mine.length} x 2 (${p.spec.promptVersion})`);
  }
  const spent = () =>
    plans.reduce(
      (a, p) => a + (runSpend(db, p.spec.stage, p.run) as { costUsd: number }).costUsd,
      0,
    );
  for (let last = ''; ; ) {
    let pending = 0;
    const waits: string[] = [];
    for (const p of plans) {
      const r = await runner.step(p.spec, p.run, () => false);
      pending += r.pending;
      if (r.wait) {
        waits.push(waitText(r.wait));
        // Money held for answers on their way is given back as they come: wait for them, same cap.
        const held = r.wait.kind === 'limit_reached' && r.wait.reservedUsd > 0;
        if (!held && waitNeedsUser(r.wait)) throw new Error(`stopped: ${waitText(r.wait)}`);
      }
    }
    const w = `${pending} open, $${spent().toFixed(2)}${waits.length ? `; ${[...new Set(waits)].join('; ')}` : ''}`;
    if (w !== last) log((last = w));
    fs.writeFileSync(file('status.txt'), `${new Date().toISOString()} ${w}\n`);
    if (pending === 0) break;
    await new Promise((x) => setTimeout(x, providers ? 1 : 5000));
  }
  const out: Record<string, (StoredAnswer | null)[]> = {};
  for (const p of plans)
    for (const i of p.mine)
      out[keyOf(i)] = CONFIRM_ROLES.map((r) => runner.answerOf(p.spec, r, keyOf(i)));
  fs.writeFileSync(file('answers.json'), JSON.stringify({ cost: spent(), out }));
  log(`SCRIPT END $${spent().toFixed(3)}`);
  db.close();
}

function score() {
  const { cost, out } = json<{ cost: number; out: Record<string, (StoredAnswer | null)[]> }>(
    file('answers.json'),
  );
  const vf = arg('verdicts') ?? file('verdicts.json');
  const verdicts = fs.existsSync(vf) ? json<Record<string, string>>(vf) : {};
  const lines = [`cost $${cost.toFixed(3)}`];
  const failed: string[] = [];
  const toRead: unknown[] = [];
  const held: unknown[] = [];
  for (const g of ['english', 'manga-labels', 'manga-pages', 'manga-unseen'] as Group[]) {
    const t = { tags: 0, right: 0, wrong: 0, keptRight: 0, unread: 0, one: 0, noAnswer: 0 };
    const passedWrong: string[] = [];
    for (const i of items().filter((x) => x.group === g)) {
      const a = out[keyOf(i)] ?? [];
      const runner = { answerOf: (_: unknown, r: string) => a[CONFIRM_ROLES.indexOf(r as never)] };
      const ok = confirmedOf(
        runner as never,
        confirmSpec(langOf(i)),
        CONFIRM_ROLES,
        keyOf(i),
        i.evidence,
      );
      if (!ok) t.noAnswer++;
      for (const x of i.evidence.tags) {
        t.tags++;
        const k = `${g}:${i.id}:${x.id}`;
        const words = a.map(
          (s) =>
            (s?.answer as ConfirmAnswer | null)?.shown?.[
              x.name.normalize('NFKC').trim().toLowerCase()
            ] ?? null,
        );
        const good = i.right
          ? i.right.includes(x.id)
          : verdicts[k]
            ? verdicts[k] === 'right'
            : null;
        if (good) t.right++;
        else if (good === false) t.wrong++;
        const row = { key: k, title: i.evidence.title, tag: x.name, words, text: i.evidence.text };
        if (!ok?.has(x.id)) {
          if (
            a.some((s) =>
              shownBy((s?.answer as ConfirmAnswer | null) ?? null, i.evidence).has(x.id),
            )
          )
            t.one++;
          if (good !== false) held.push(row);
          continue;
        }
        if (good) t.keptRight++;
        else if (good === null) {
          t.unread++;
          toRead.push(row);
        } else passedWrong.push(`${i.id} ${x.name} «${words.join('» «')}»`);
      }
    }
    lines.push(
      `${g}: ${t.tags} tags; wrong ones ${t.wrong}, still added ${passedWrong.length}; right ones ${t.right}, kept ${t.keptRight}; one model only ${t.one}; not answered by both ${t.noAnswer}${t.unread ? `; added and not read yet ${t.unread}` : ''}`,
      ...passedWrong.map((x) => `   WRONG ${x}`),
    );
    if (passedWrong.length) failed.push(`${g}: ${passedWrong.length} wrong tags still added`);
    if (t.unread) failed.push(`${g}: ${t.unread} added tags not read`);
  }
  lines.push(failed.length ? `MISSED: ${failed.join(' | ')}` : 'every bar met');
  fs.writeFileSync(file('report.txt'), `${lines.join('\n')}\n`);
  fs.writeFileSync(file('to-read.json'), JSON.stringify(toRead, null, 1));
  fs.writeFileSync(file('held.json'), JSON.stringify(held, null, 1));
  console.log(lines.join('\n'));
  if (failed.length) process.exitCode = 1;
}

/** Stand-in models: each points at the start of the title for every other tag (nothing leaves this PC). */
const fake: AiCoreDeps['providers'] = (provider) => {
  const batches = new Map<string, BatchItem[]>();
  const answer = (user: string): CallResult => {
    const e = JSON.parse(user) as { title: string; suggested_tags: string[] };
    const json = {
      tags: e.suggested_tags.map((t, n) => ({
        tag: t.split(': ')[0],
        words: n % 2 ? 'ここにない言葉' : e.title.slice(0, 4),
        shows: true,
      })),
    };
    return {
      kind: 'answered',
      text: JSON.stringify(json),
      json,
      usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 },
    };
  };
  return {
    provider,
    listModels: async () => ['claude-sonnet-5-5', 'gpt-6.1-sol', 'claude-haiku-5-5', 'gpt-6-luna'],
    call: async (r: { user: string }) => answer(r.user),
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
      batches.get(id)!.map((b) => ({
        customId: b.customId,
        result: answer(b.call.user),
      })),
    cancelBatch: async () => undefined,
  } as unknown as ReturnType<NonNullable<AiCoreDeps['providers']>>;
};

if (mode === 'prepare') prepare();
else if (mode === 'score') score();
else if (mode === 'ask')
  ask(process.argv.includes('--fake') ? fake : undefined).catch((e) => {
    log(`SCRIPT END failed: ${(e as Error).stack}`);
    process.exit(1);
  });
