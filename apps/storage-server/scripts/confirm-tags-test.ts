/**
 * The check of the tags the models suggest against the book itself (stage5/confirm.ts), the paid
 * test: does it stop the tags known to be wrong, and how many right ones does it keep?
 *
 * WHAT SHIPS (written before any answer): for a book of any library, every tag only the models gave
 *   it (no source states it) is put to the two models of --pair, with the book's title, series and
 *   description and the book itself (`lookAtBook`: 24 pages, or 12,000 words); the tag is added only
 *   when both say it fits and point at a page shown or at words that stand in the text
 *   (`confirmedOf`). Books on the erotic shelves (`pairUnmeasured`) are not shown to a model.
 * HERE: the same code, question, models and settings, on the libraries' own files, once per book.
 * DIFFERENT HERE: title and description are the ones stage 5 stored; the series is Calibre's now.
 *
 * THE BOOKS (all named by id; labels only score, they decide nothing):
 *   manga-labels   every manga read page by page on 2026-12-28 that has such a tag
 *   manga-pages    the manga read page by page on 2026-12-29 (random 40, doubtful 24)
 *   manga-unseen   more at random, no labels yet: every tag that passes is read afterwards
 *   english        every labeled English book with a tag from the models; --en-recheck: 28 labels
 *                  called wrong were read again in the books, blind, before any answer (2026-12-30)
 *
 * GOOD ENOUGH (written before any answer), per group:
 *   1. right: no tag that passes is wrong by the labels; for manga-unseen by the pages.
 *   2. kept: at least 80 % of the right tags still pass (a book without an answer keeps none).
 * A group that misses either does not ship; `score` exits 1.
 *
 *   prepare --db <cleanup.db copy> --main <ttsu.db copy> --lib <manga metadata copy>
 *           --en-lib <english metadata copy> --labels <manga-pair-labels.json>
 *           --pages <dir with pages.json, blind/> --en-labels <english/genre-labels.json>
 *           --en-recheck <relabel.json> --books <the libraries' folder> --work <dir>
 *           [--pair cheaper|stronger]                                     (PC, free; prints the price)
 *   ask     --work <dir> --key-dir <dir with ai-secrets.key> --cap <usd> [--pair …] [--fake]   (NAS)
 *   score   --work <dir> [--pair …] [--verdicts <file>]                   (PC, free)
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
  CONFIRM_PAIRS,
  confirmedOf,
  confirmSpec,
  confirmTags,
  placeFor,
  shownBy,
  type ConfirmAnswer,
  type ConfirmEvidence,
  type ConfirmPair,
} from '../src/cleanup/stage5/confirm';
import { lookAtBook } from '../src/cleanup/stage5/book-look';
import { pairUnmeasured } from '../src/cleanup/stage5/gate';
import type { TagLang } from '../src/cleanup/stage5/tag-list';
import { TAG_IDS } from '../src/cleanup/stage5/vocab';
import { openSourceFile } from '../src/calibre/source-fs';
import { cleanupAi, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const mode = process.argv[2];
const pair = (arg('pair') ?? 'cheaper') as ConfirmPair;
const CONFIRM_ROLES = CONFIRM_PAIRS[pair];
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
/** The sheets are stored by name: the folder is another one on the NAS. */
const items = () =>
  json<Item[]>(file('items.json')).map((i) => {
    const l = i.evidence.look;
    if (l.kind === 'pages') l.sheets = l.sheets.map((f) => path.join(work, 'sheets', f));
    return i;
  });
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

async function prepare() {
  const c = new Database(arg('db')!, { readonly: true, fileMustExist: true });
  const lib = new Database(arg('lib')!, { readonly: true, fileMustExist: true });
  const enLib = new Database(arg('en-lib')!, { readonly: true, fileMustExist: true });
  /** The book's file and series in a library's metadata copy. */
  const inCalibre = (db: Database.Database, root: string, uuid: string) => {
    const b = db
      .prepare(
        `SELECT b.id, b.path, d.name, (SELECT s.name FROM books_series_link l JOIN series s ON s.id = l.series
           WHERE l.book = b.id) AS series
         FROM books b JOIN data d ON d.book = b.id AND d.format = 'EPUB' WHERE b.uuid = ?`,
      )
      .get(uuid) as { id: number; path: string; name: string; series: string | null } | undefined;
    if (!b) return null;
    const tags = db
      .prepare('SELECT t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag WHERE l.book = ?')
      .pluck()
      .all(b.id) as string[];
    return {
      file: path.join(arg('books')!, root, b.path, `${b.name}.epub`),
      series: b.series,
      erotic: pairUnmeasured(new Set(tags)),
    };
  };
  const uuids = new Map(
    lib.prepare('SELECT id, uuid FROM books').raw().all() as [number, string][],
  );
  const tagList = getSettings(c).tagList;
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
  type Draft = Omit<Item, 'evidence'> & { file: string; e: Omit<ConfirmEvidence, 'look'> };
  const drafts: Draft[] = [];
  const skipped = { erotic: 0, noFile: 0 };
  const evidenceOf = (stage: string, key: string, lang: TagLang, ids: string[]) => {
    const r = evOf.get(stage, key) as { evidence: Buffer } | undefined;
    const tags = confirmTags(tagList, lang, ids);
    if (!r || !tags.length) return null;
    const e = ungz<{ title: string; description: string | null }>(r.evidence);
    const at = inCalibre(
      lang === 'ja' ? lib : enLib,
      lang === 'ja' ? 'manga-library' : 'english-library',
      key.slice(key.indexOf(':') + 1),
    );
    if (!at) {
      skipped.noFile++;
      return null;
    }
    if (at.erotic) {
      skipped.erotic++;
      return null;
    }
    return {
      file: at.file,
      e: { title: e.title, series: at.series, description: e.description || null, tags },
    };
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
    drafts.push({ group, id, ...e, right: label && rightOf(ids, label.genres, label.tags) });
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
  const recheck = json<Record<string, string[]>>(arg('en-recheck')!);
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
      drafts.push({
        group: 'english',
        id: l.id,
        ...e,
        right: [...new Set([...rightOf(known, l.genres, l.tags), ...(recheck[l.id] ?? [])])],
      });
  }
  const sheets = file('sheets');
  fs.mkdirSync(sheets, { recursive: true });
  const out: Item[] = [];
  const unread: string[] = [];
  let next = 0;
  const reader = async () => {
    for (let n = next++; n < drafts.length; n = next++) {
      const { file: epub, e, ...d } = drafts[n];
      try {
        const look = await lookAtBook(epub, openSourceFile, sheets, `${d.group}-${d.id}`);
        if (look.kind === 'pages') look.sheets = look.sheets.map((f) => path.basename(f));
        else if (!look.text) throw new Error('no text');
        out.push({ ...d, evidence: { ...e, look } });
      } catch (err) {
        unread.push(`${d.group} ${d.id}: ${(err as Error).message}`);
      }
      if (n % 50 === 0) log(`${n} of ${drafts.length} books looked at`);
    }
  };
  await Promise.all([reader(), reader(), reader()]);
  out.sort((x, y) => keyOf(x).localeCompare(keyOf(y)));
  log(`left out: ${skipped.erotic} on the erotic shelves, ${skipped.noFile} without a file`);
  log(`not readable: ${unread.length}${unread.map((u) => `\n   ${u}`).join('')}`);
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
              // A sheet, 1896 x 1368: 28-pixel patches (Claude), 32-pixel ones x 1.2 (GPT, assumed).
              (e.look.kind === 'pages' ? e.look.sheets.length : 0) *
                (models[(spec.tasks as Record<string, string>)[r]].startsWith('claude')
                  ? 68 * 49
                  : 60 * 43 * 1.2) +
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
      `${g}: ${mine.length} books, ${tags} tags${g === 'manga-unseen' ? '' : `, right ${right}, wrong ${tags - right}`}, pages ${mine.filter((i) => i.evidence.look.kind === 'pages').length}, text ${mine.filter((i) => i.evidence.look.kind === 'text').length}, $${price(mine.map((i) => ({ e: i.evidence, lang: langOf(i) }))).toFixed(2)}`,
    );
  }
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
  if (fs.existsSync(file(`answers-${pair}.json`)))
    throw new Error('the answers exist: already asked');
  const db = new Database(file('test.db'), { fileMustExist: true });
  const main = new Database(file('seed.db'), { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('key-dir') ?? null);
  if (providers) seed.keys = { anthropicApiKey: 'fake', openaiApiKey: 'fake' };
  if (!seed.keys.anthropicApiKey || !seed.keys.openaiApiKey) throw new Error('keys not read');
  const cap = Number(arg('cap'));
  if (!(cap > 0)) throw new Error('--cap is missing');
  const { core, runner } = cleanupAi(db, { seed, log, providers });
  // A restart goes on under the cap it started with.
  const capFile = file(`cap-${pair}.json`);
  const limit = fs.existsSync(capFile)
    ? json<{ limit: number }>(capFile).limit
    : core.room().spentUsd + cap;
  fs.writeFileSync(capFile, JSON.stringify({ limit }));
  core.updateSettings({ spendLimitUsd: limit });
  const plans = (['ja', 'en'] as const).map((lang) => {
    const mine = items().filter((i) => langOf(i) === lang);
    return { lang, run: `confirm-test:${pair}:${lang}`, spec: confirmSpec(lang), mine };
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
  fs.writeFileSync(file(`answers-${pair}.json`), JSON.stringify({ cost: spent(), out }));
  log(`SCRIPT END $${spent().toFixed(3)}`);
  db.close();
}

function score() {
  const { cost, out } = json<{ cost: number; out: Record<string, (StoredAnswer | null)[]> }>(
    file(`answers-${pair}.json`),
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
        const at = a.map((s) => placeFor((s?.answer as ConfirmAnswer | null) ?? null, x));
        const good = i.right
          ? i.right.includes(x.id)
          : verdicts[k]
            ? verdicts[k] === 'right'
            : null;
        if (good) t.right++;
        else if (good === false) t.wrong++;
        const row = { key: k, title: i.evidence.title, tag: x.name, at };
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
        } else passedWrong.push(`${i.id} ${x.name} ${JSON.stringify(at)}`);
      }
    }
    lines.push(
      `${g}: ${t.tags} tags; wrong ones ${t.wrong}, still added ${passedWrong.length}; right ones ${t.right}, kept ${t.keptRight}; one model only ${t.one}; not answered by both ${t.noAnswer}${t.unread ? `; added and not read yet ${t.unread}` : ''}`,
      ...passedWrong.map((x) => `   WRONG ${x}`),
    );
    if (passedWrong.length) failed.push(`${g}: ${passedWrong.length} wrong tags still added`);
    if (t.keptRight < 0.8 * t.right)
      failed.push(`${g}: kept ${t.keptRight} of ${t.right} right tags, under 80 %`);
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
    const e = JSON.parse(user) as {
      suggested_tags: string[];
      sheets?: { pages: string }[];
      text_of_the_book?: string;
    };
    const json = {
      tags: e.suggested_tags.map((t, n) => ({
        tag: t.split(': ')[0],
        pages: e.sheets ? [n % 2 ? 99999 : Number(e.sheets[0].pages.split(', ')[0])] : [],
        words: n % 2 ? 'ここにない言葉' : (e.text_of_the_book ?? '').slice(0, 20),
        fits: true,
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

if (mode === 'prepare') void prepare();
else if (mode === 'score') score();
else if (mode === 'ask')
  ask(process.argv.includes('--fake') ? fake : undefined).catch((e) => {
    log(`SCRIPT END failed: ${(e as Error).stack}`);
    process.exit(1);
  });
