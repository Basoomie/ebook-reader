/**
 * ヤンデレ, ツンデレ and 逆ハーレム for new books, the paid test (the user's "Yes, run the test",
 * 2026-12-28): are the three tags right, how many books that should have them get them, and does
 * any other tag get worse with the longer list?
 *
 * WHAT SHIPS (written before any answer):
 *   Japanese novels   a daily run's stage 5 (arrivals/stage5-pass.ts): stage5SpecFor("Tags you can
 *                     pick" with the three), stage5.upgradePrimary AND stage5.upgradeSecondary, the
 *                     live settings, ownTerms: a list tag when both models give it.
 *   Manga             the same question and models; mangaTerms with strongPairTerms and
 *                     listPairTerms: a list tag when both models give it (manga library only).
 *   English books     a daily run's stage 5 (stage5/en): stage5EnSpecFor(the list),
 *                     stage5en.primary AND stage5en.secondary, enOwnTerms.
 * HERE: the same code, prompts, models and settings on books of the three libraries, each book's
 * evidence as the stage stored it (the builder a daily run uses). Random books are asked three
 * times at the same moment: `old` (the list without the three: today's library question), `old2`
 * (the same again: how much two askings differ by themselves) and `new` (with the three).
 * Reference books (an outside source or the blurb names one of the three) are asked `new` only.
 * DIFFERENCES from what ships: library books, not newly arrived ones; one answer per question;
 * a novel's アニメ化 rule reads its own title and text, not its series' other volumes; the three
 * tags are put on the list in the test's settings (the copy predates the user adding them).
 * NEVER IN A SAMPLE: books on the erotic shelves (gate.ts pairUnmeasured), books whose title, blurb
 * or categories pair adult words with words for the young, manga-library 1232 and 5430.
 *
 * GOOD ENOUGH (written before any answer), per group:
 *   1. right: every one of the three tags the shipped code would give is checked by reading the
 *      book's blurb (verdicts.json); at least 95 % right.
 *   2. found: of the reference books, how many get their tag (novels 68 %, English 70 %: each
 *      group's standing bar; manga has none today, the number is reported).
 *   3. other tags: `old` against `new`, every difference listed beside `old` against `old2`; no
 *      book may lose a right term or gain a wrong one because of the list.
 * A group that misses a bar does not ship; `score` exits 1.
 *
 *   prepare --db <cleanup.db copy> --main <ttsu.db copy> --calibre <dir with the server's copies>
 *           --work <dir>                                        (PC: items.json, test.db, seed.db)
 *   ask     --work <dir> --key-dir <dir with ai-secrets.key> [--fake]     (NAS; cap $10)
 *   score   --work <dir> [--verdicts <file>]                               (PC)
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type { AiCoreDeps } from '../src/ai/core';
import type { BatchItem, CallResult } from '../src/ai/providers';
import { ungz } from '../src/ai/runner';
import { runSpend } from '../src/ai/spend';
import type { AiStageSpec } from '../src/ai/types';
import { waitNeedsUser, waitText } from '../src/ai/waits';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import type { Format } from '../src/cleanup/stage4/rules-v3';
import type { CatalogResult } from '../src/cleanup/stage5/catalogs/lookup';
import { unitKeyOf } from '../src/cleanup/stage5/catalogs/store';
import {
  LIST_TAGS_MEASURED,
  isNovelOfAnime,
  listPairTerms,
  ownTerms,
  strongPairTerms,
  type OwnTerms,
} from '../src/cleanup/stage5/decide';
import { enOwnTerms } from '../src/cleanup/stage5/en/decide';
import { enAdaptationText } from '../src/cleanup/stage5/en/evidence';
import {
  STAGE5_EN_EVIDENCE_VERSION,
  STAGE5_EN_SPEC,
  stage5EnSpecFor,
  type Stage5EnEvidence,
} from '../src/cleanup/stage5/en/prompt';
import { adaptationText, type Stage5Item } from '../src/cleanup/stage5/evidence';
import { pairUnmeasured } from '../src/cleanup/stage5/gate';
import { mangaTerms } from '../src/cleanup/stage5/manga-terms';
import {
  STAGE5_EVIDENCE_VERSION,
  STAGE5_SPEC,
  stage5SpecFor,
  type Stage5Answer,
} from '../src/cleanup/stage5/prompt';
import { effectiveVocab, type TagListSetting } from '../src/cleanup/stage5/tag-list';
import { BY_ID } from '../src/cleanup/stage5/vocab';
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
  if (mode === 'ask') fs.appendFileSync(file('ask.log'), `${line}\n`);
};

const CAP_USD = 10;
const SEED = 20261228;
const THREE = [...LIST_TAGS_MEASURED];
/** The live list (read from the live app 2026-12-28): the three, in this order, nothing removed. */
const LIST: TagListSetting = {
  removed: [],
  added: THREE.map((label) => ({ group: 'tag' as const, label })),
};
const LIBS = {
  novels: '6efee4ba-c851-4f7b-9804-998f52a5d024',
  manga: 'd14fd244-7ce4-4406-8e72-96f0477e1091',
  english: 'a1727eb4-890c-4bfe-9cbd-1901e2a021b2',
} as const;
type Group = keyof typeof LIBS;
const GROUPS = Object.keys(LIBS) as Group[];
const RANDOM: Record<Group, number> = { novels: 120, manga: 120, english: 100000 };
const BLURB_MAX = 80;
const NEVER: Record<Group, number[]> = { novels: [], manga: [1232, 5430], english: [] };

type Arm = 'old' | 'old2' | 'new';
const ARMS: Arm[] = ['old', 'old2', 'new'];
type SetName = 'random' | 'source' | 'blurb';

interface Item {
  group: Group;
  sets: SetName[];
  id: number;
  uuid: string;
  title: string;
  tags: string[];
  format: string | null;
  arms: Arm[];
  /** Which of the three an outside source states, and which the title or blurb names. */
  source: string[];
  blurb: string[];
  evidence: Stage5Item | Stage5EnEvidence;
  catalog?: CatalogResult | null;
}
const items = () => JSON.parse(fs.readFileSync(file('items.json'), 'utf8')) as Item[];
const keyOf = (arm: Arm, i: Item) => `${arm}:${i.group}:${i.id}`;

// ------------------------------------------------------------------------------------- prepare

const JA_WORDS: [string, RegExp][] = [
  ['ヤンデレ', /ヤンデレ/],
  ['ツンデレ', /ツンデレ/],
  ['逆ハーレム', /逆ハーレム|逆ハー(?!ド)/],
];
const EN_WORDS: [string, RegExp][] = [
  ['ヤンデレ', /yandere/i],
  ['ツンデレ', /tsundere/i],
  ['逆ハーレム', /reverse[ -]harem/i],
];
const RDB: Record<string, string> = {
  yandere: 'ヤンデレ',
  tsundere: 'ツンデレ',
  'reverse harem': '逆ハーレム',
};
const ANI: Record<string, string> = {
  Yandere: 'ヤンデレ',
  Tsundere: 'ツンデレ',
  'Male Harem': '逆ハーレム',
};
const ANI_MIN_RANK = 60;

const ADULT =
  /成人向け|アダルト|R-?18|18禁|官能|エロ|淫|調教|性奴|凌辱|陵辱|えっち|エッチ|セックス|SEX|処女|童貞|Hな|快楽|絶頂|媚薬|催眠|痴漢|寝取|NTR|お色気|ティーンズラブ|乳/i;
const YOUNG =
  /ロリ|ショタ|幼女|幼い|幼な|小学|中学|園児|幼稚園|保育園|子供|子ども|少女|少年|JS|JC|JK|女子高生|女子校生|高校生|制服|妹|未成年|ランドセル|児童|学園|生徒/;
const YOUNG_ALONE = /ロリ|ショタ|幼女|ランドセル|児童ポルノ/;
const ADULT_EN = /erotic|explicit|\bsex|smut|lewd|hentai|ecchi|adult/i;
const YOUNG_EN =
  /loli|shota|little girl|schoolgirl|underage|child|young girl|\bteen|student|school/i;
const YOUNG_ALONE_EN = /\bloli|\bshota/i;

/** A book that is never sampled, opened or sent: by its tags, its stored terms and its own text. */
function leftOut(group: Group, shown: Set<string>, text: string): boolean {
  if (pairUnmeasured(shown)) return true;
  if (['お色気', '官能', 'Ecchi', 'Erotica'].some((t) => shown.has(t))) return true;
  if (group === 'english')
    return YOUNG_ALONE_EN.test(text) || (ADULT_EN.test(text) && YOUNG_EN.test(text));
  return YOUNG_ALONE.test(text) || (ADULT.test(text) && YOUNG.test(text));
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled<T>(list: T[], r: () => number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function prepare() {
  fs.mkdirSync(work, { recursive: true });
  for (const n of ['test.db', 'seed.db', 'items.json']) fs.rmSync(file(n), { force: true });
  const from = new Database(arg('db')!, { readonly: true, fileMustExist: true });
  const evOf = from.prepare('SELECT evidence FROM ai_items WHERE stage = ? AND item_key = ?');
  const ownOf = from.prepare(
    `SELECT value_json FROM ai_values WHERE stage = 'calibre5' AND item_key = ? AND field = 'own'`,
  );
  const en5Of = from.prepare(
    'SELECT result_json FROM en5_books WHERE library_id = ? AND calibre_uuid = ?',
  );
  const unitOf = from.prepare(
    'SELECT result_json FROM manga_catalog_units WHERE library_id = ? AND unit_key = ?',
  );
  const out: Item[] = [];
  const mix: Record<string, unknown> = {};
  for (const group of GROUPS) {
    const lib = LIBS[group];
    const cal = new Database(path.join(arg('calibre')!, `${lib}.db`), {
      readonly: true,
      fileMustExist: true,
    });
    const books = cal
      .prepare(
        `SELECT b.id, b.uuid, b.title, b.series_index AS idx,
           (SELECT s.name FROM books_series_link l JOIN series s ON s.id = l.series WHERE l.book = b.id) AS series
         FROM books b ORDER BY b.id`,
      )
      .all() as { id: number; uuid: string; title: string; idx: number; series: string | null }[];
    const tagsOf = cal.prepare(
      'SELECT t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag WHERE l.book = ?',
    );
    const r = rng(SEED + GROUPS.indexOf(group));
    const cand: (Item & { work?: string; idx: number })[] = [];
    const count = { books: books.length, noEvidence: 0, notAStory: 0, leftOut: 0 };
    const formats: Record<string, number> = {};
    for (const b of books) {
      if (NEVER[group].includes(b.id)) {
        count.leftOut++;
        continue;
      }
      const key = `${lib}:${b.uuid}`;
      const row = evOf.get(group === 'english' ? 'calibre5en' : 'calibre5', key) as
        | { evidence: Buffer }
        | undefined;
      if (!row) {
        count.noEvidence++;
        continue;
      }
      const ev = ungz<Stage5Item & Stage5EnEvidence>(row.evidence);
      const tags = (tagsOf.all(b.id) as { name: string }[]).map((t) => t.name);
      let format = ev.format;
      const own = ownOf.get(key) as { value_json: string } | undefined;
      const shown = new Set(tags);
      if (own)
        for (const id of Object.keys((JSON.parse(own.value_json) as OwnTerms).terms))
          shown.add(BY_ID.get(id)?.ja ?? id);
      if (group === 'english') {
        const res = en5Of.get(lib, b.uuid) as { result_json: string | null } | undefined;
        const x = res?.result_json
          ? (JSON.parse(res.result_json) as { format: string | null; ids: string[] })
          : null;
        format = x?.format ?? null;
        for (const id of x?.ids ?? []) shown.add(BY_ID.get(id)?.ja ?? id);
      }
      const cats = (ev.store_categories ?? ev.categories ?? []).join(' ');
      const text = `${ev.title}\n${ev.description ?? ''}\n${cats}\n${tags.join(' ')}`;
      if (leftOut(group, shown, text)) {
        count.leftOut++;
        continue;
      }
      formats[String(format)] = (formats[String(format)] ?? 0) + 1;
      // The group's books a daily run gives story tags: novels and light novels; comics.
      const story =
        group === 'novels'
          ? format === 'novel' || format === 'light novel'
          : group === 'manga'
            ? format === 'manga'
            : true;
      if (!story || !(ev.description || ev.opening_text || ev.pages)) {
        count.notAStory++;
        continue;
      }
      const words = group === 'english' ? EN_WORDS : JA_WORDS;
      const named = `${ev.title}\n${ev.description ?? ''}`;
      const blurb = words.filter(([, w]) => w.test(named)).map(([t]) => t);
      const source: string[] = [];
      for (const t of ev.ranobedb_tags ?? []) {
        const id = RDB[String(t.name).toLowerCase()];
        if (id && !source.includes(id)) source.push(id);
      }
      let catalog: CatalogResult | null | undefined;
      let unit: string | undefined;
      if (group === 'manga') {
        unit = unitKeyOf((b.series ?? ev.title).trim(), ev.authors);
        const u = unitOf.get(lib, unit) as { result_json: string | null } | undefined;
        catalog = u?.result_json ? (JSON.parse(u.result_json) as CatalogResult) : null;
        for (const t of catalog?.ani?.tags ?? []) {
          const id = t.rank >= ANI_MIN_RANK ? ANI[t.name] : undefined;
          if (id && !source.includes(id)) source.push(id);
        }
        if (
          [...(catalog?.mal?.genres ?? []), ...(catalog?.mal?.themes ?? [])].includes(
            'Reverse Harem',
          )
        )
          if (!source.includes('逆ハーレム')) source.push('逆ハーレム');
      }
      cand.push({
        group,
        sets: [],
        id: b.id,
        uuid: b.uuid,
        title: b.title,
        tags,
        format,
        arms: [],
        source,
        blurb,
        evidence: ev,
        ...(group === 'manga' ? { catalog } : {}),
        work: unit,
        idx: b.idx,
      });
    }
    const picked = new Map<number, Item>();
    const take = (c: Item, set: SetName, arms: Arm[]) => {
      const it = picked.get(c.id) ?? c;
      if (!it.sets.includes(set)) it.sets.push(set);
      for (const a of arms) if (!it.arms.includes(a)) it.arms.push(a);
      picked.set(c.id, it);
    };
    for (const c of shuffled(cand, r).slice(0, RANDOM[group])) take(c, 'random', ARMS);
    // The reference books: all a source names (a manga work's first two volumes), and up to
    // BLURB_MAX the blurb names.
    const perWork = new Map<string, number>();
    for (const c of [...cand].sort((a, b) => a.idx - b.idx || a.id - b.id)) {
      if (!c.source.length) continue;
      if (c.work) {
        const n = perWork.get(c.work) ?? 0;
        if (n >= 2) continue;
        perWork.set(c.work, n + 1);
      }
      take(c, 'source', ['new']);
    }
    for (const c of shuffled(
      cand.filter((x) => x.blurb.length),
      r,
    ).slice(0, BLURB_MAX))
      take(c, 'blurb', ['new']);
    const list = [...picked.values()].map(({ ...x }) => {
      delete (x as { work?: string }).work;
      delete (x as { idx?: number }).idx;
      return x;
    });
    out.push(...list);
    const n = (set: SetName) => list.filter((i) => i.sets.includes(set)).length;
    const fm = (l: { format: string | null }[]) => {
      const o: Record<string, number> = {};
      for (const i of l) o[String(i.format)] = (o[String(i.format)] ?? 0) + 1;
      return o;
    };
    mix[group] = {
      ...count,
      candidates: cand.length,
      formatsOfAll: formats,
      formatsOfCandidates: fm(cand),
      formatsOfRandom: fm(list.filter((i) => i.sets.includes('random'))),
      random: n('random'),
      sourceNames: { all: cand.filter((c) => c.source.length).length, asked: n('source') },
      blurbNames: { all: cand.filter((c) => c.blurb.length).length, asked: n('blurb') },
      perTag: Object.fromEntries(
        THREE.map((t) => [
          t,
          {
            source: list.filter((i) => i.source.includes(t)).length,
            blurb: list.filter((i) => i.blurb.includes(t)).length,
          },
        ]),
      ),
    };
    cal.close();
  }
  fs.writeFileSync(file('items.json'), JSON.stringify(out));
  fs.writeFileSync(file('mix.json'), JSON.stringify(mix, null, 1));
  console.log(JSON.stringify(mix, null, 1));

  const db = new Database(file('test.db'));
  migrateCleanup(db, { beforeAiMove: () => undefined });
  const rows = from.prepare('SELECT * FROM settings').all() as Record<string, unknown>[];
  for (const r of rows) {
    const c = Object.keys(r);
    db.prepare(
      `INSERT OR REPLACE INTO settings (${c.join()}) VALUES (${c.map(() => '?').join()})`,
    ).run(...Object.values(r));
  }
  updateSettings(db, { tagList: LIST });
  const s = getSettings(db);
  const questions = out.reduce((a, i) => a + i.arms.length * 2, 0);
  log(
    `${out.length} books, ${questions} questions; models ${['stage5.upgradePrimary', 'stage5.upgradeSecondary', 'stage5en.primary', 'stage5en.secondary'].map((t) => s.models[t]).join(', ')}; ` +
      `questions ${STAGE5_SPEC.promptVersion}, ${stage5SpecFor(effectiveVocab(s.tagList)).promptVersion}, ${STAGE5_EN_SPEC.promptVersion}, ${stage5EnSpecFor(s.tagList).promptVersion}; labeledOnly ${s.ai.labeledOnly}`,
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

// ----------------------------------------------------------------------------------------- ask

interface Plan {
  run: string;
  spec: AiStageSpec<never>;
  roles: string[];
  version: number;
  keys: string[];
  items: { key: string; evidence: unknown; labeled: boolean }[];
}

/** One run per question: the old list's and the new list's, Japanese and English. */
function plans(db: Database.Database): Plan[] {
  const s = getSettings(db);
  const list = items();
  const mk = (
    run: string,
    spec: AiStageSpec<never>,
    roles: string[],
    version: number,
    english: boolean,
    arms: Arm[],
  ): Plan => {
    const its = list
      .filter((i) => (i.group === 'english') === english)
      .flatMap((i) =>
        i.arms
          .filter((a) => arms.includes(a))
          .map((a) => ({ key: keyOf(a, i), evidence: i.evidence, labeled: true })),
      );
    return { run, spec, roles, version, keys: its.map((i) => i.key), items: its };
  };
  const up = ['upgradePrimary', 'upgradeSecondary'];
  const en = ['primary', 'secondary'];
  return [
    mk('three-tags:ja:old', STAGE5_SPEC as AiStageSpec<never>, up, STAGE5_EVIDENCE_VERSION, false, [
      'old',
      'old2',
    ]),
    mk(
      'three-tags:ja:new',
      stage5SpecFor(effectiveVocab(s.tagList)) as AiStageSpec<never>,
      up,
      STAGE5_EVIDENCE_VERSION,
      false,
      ['new'],
    ),
    mk(
      'three-tags:en:old',
      STAGE5_EN_SPEC as AiStageSpec<never>,
      en,
      STAGE5_EN_EVIDENCE_VERSION,
      true,
      ['old', 'old2'],
    ),
    mk(
      'three-tags:en:new',
      stage5EnSpecFor(s.tagList) as AiStageSpec<never>,
      en,
      STAGE5_EN_EVIDENCE_VERSION,
      true,
      ['new'],
    ),
  ];
}

async function ask(providers?: AiCoreDeps['providers']) {
  log('SCRIPT START');
  if (fs.existsSync(file('answers.json'))) throw new Error('answers.json exists: already asked');
  const db = new Database(file('test.db'), { fileMustExist: true });
  const main = new Database(file('seed.db'), { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('key-dir') ?? null);
  if (providers) seed.keys = { anthropicApiKey: 'fake', openaiApiKey: 'fake' };
  if (!seed.keys.anthropicApiKey || !seed.keys.openaiApiKey) throw new Error('keys not read');
  const { core, runner } = cleanupAi(db, { seed, log, providers });
  // The live settings as they are; only this run's own spending cap. A restart goes on under the
  // cap it started with (cap.json).
  const capFile = file('cap.json');
  const limit = fs.existsSync(capFile)
    ? (JSON.parse(fs.readFileSync(capFile, 'utf8')) as { limit: number }).limit
    : core.room().spentUsd + CAP_USD;
  fs.writeFileSync(capFile, JSON.stringify({ limit }));
  core.updateSettings({ spendLimitUsd: limit });
  const all = plans(db);
  for (const p of all) {
    runner.putItems(p.spec, p.items as never, p.version);
    for (const r of p.roles) runner.enqueue(p.spec, r as never, p.keys, p.run);
    log(`${p.run}: ${p.keys.length} x ${p.roles.length} (${p.spec.promptVersion})`);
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
      fs.writeFileSync(file('status.txt'), `${new Date().toISOString()} ${w}\n`);
    }
    last = w;
    if (pending === 0) break;
    await new Promise((x) => setTimeout(x, 5000));
  }
  const out: Record<string, unknown[]> = {};
  const cost: Record<string, number> = {};
  for (const p of all) {
    for (const k of p.keys) out[k] = p.roles.map((r) => runner.answerOf(p.spec, r as never, k));
    cost[p.run] = (runSpend(db, p.spec.stage, p.run) as { costUsd: number }).costUsd ?? 0;
  }
  fs.writeFileSync(file('answers.json'), JSON.stringify({ cost, out }));
  log(`SCRIPT END ${JSON.stringify(cost)}`);
  db.close();
}

// --------------------------------------------------------------------------------------- score

type Stored = { state: string; answer: Stage5Answer | null } | null;

/** The book's terms as the shipped code decides them from one asking. */
function decided(i: Item, a: Stored[]): { ids: Set<string>; asked: boolean; one: string[] } {
  const [p, s] = a.map((x) => (x?.state === 'answered' ? x.answer : null));
  // The three a single model gave (the other didn't): read for books the pair may have missed.
  const one = THREE.filter(
    (t) => (p?.tags.includes(t) ?? false) !== (s?.tags.includes(t) ?? false),
  );
  if (i.group === 'english') {
    const ev = i.evidence as Stage5EnEvidence;
    const o = enOwnTerms(p, s, i.format as Format | null, enAdaptationText(ev));
    return { ids: new Set(o.ids), asked: o.asked, one };
  }
  const ev = i.evidence as Stage5Item;
  let own = ownTerms({
    primary: p,
    secondary: s,
    ranobedbTags: ev.ranobedb_tags,
    storeCategories: ev.amazon_categories,
    adaptationText: adaptationText(ev),
    novelOfAnime: () => isNovelOfAnime(ev.title, adaptationText(ev)),
  });
  if (i.group === 'manga')
    own = mangaTerms(
      own,
      ev,
      i.catalog ?? undefined,
      ev.format ?? i.format,
      strongPairTerms(p, s),
      listPairTerms(p, s),
    );
  return { ids: new Set(Object.keys(own.terms)), asked: own.asked, one };
}

const BARS: Record<Group, { right: number; found: number | null }> = {
  novels: { right: 95, found: 68 },
  manga: { right: 95, found: null },
  english: { right: 95, found: 70 },
};
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)} %` : 'none');
const label = (id: string) => BY_ID.get(id)?.ja ?? id;

function score() {
  const armTerms: { group: string; id: number; arms: Record<Arm, string[]>; open: string[] }[] = [];
  const list = items();
  const { cost, out } = JSON.parse(fs.readFileSync(file('answers.json'), 'utf8')) as {
    cost: Record<string, number>;
    out: Record<string, Stored[]>;
  };
  const vfile = arg('verdicts') ?? file('verdicts.json');
  const verdicts = fs.existsSync(vfile)
    ? (JSON.parse(fs.readFileSync(vfile, 'utf8')) as Record<string, string>)
    : {};
  const lines: string[] = [];
  const say = (m = '') => lines.push(m);
  const toCheck: unknown[] = [];
  const failed: string[] = [];
  say(`cost ${JSON.stringify(cost)}`);
  for (const group of GROUPS) {
    const mine = list.filter((i) => i.group === group);
    const got = new Map<string, ReturnType<typeof decided>>();
    for (const i of mine)
      for (const a of i.arms) got.set(keyOf(a, i), decided(i, out[keyOf(a, i)] ?? []));
    const unanswered = [...got].filter(([, g]) => !g.asked).map(([k]) => k);
    say();
    say(
      `== ${group}: ${mine.length} books asked; without both answers: ${unanswered.join(' ') || 'none'}`,
    );
    // 1. right: every one of the three the shipped code gives (the `new` asking).
    let given = 0;
    let right = 0;
    let unread = 0;
    for (const i of mine) {
      const g = got.get(keyOf('new', i))!;
      for (const t of THREE) {
        if (!g.ids.has(t)) continue;
        given++;
        const k = `${group}:${i.id}:${t}`;
        const v = verdicts[k];
        if (v === 'right') right++;
        else if (v !== 'wrong') unread++;
        toCheck.push({
          key: k,
          verdict: v ?? null,
          sets: i.sets,
          title: i.title,
          tag: t,
          source: i.source,
          blurb: i.blurb,
          description: (i.evidence as Stage5Item).description,
          categories:
            (i.evidence as Stage5Item).store_categories ??
            (i.evidence as Stage5EnEvidence).categories,
        });
      }
    }
    const books = mine.filter((i) =>
      THREE.some((t) => got.get(keyOf('new', i))!.ids.has(t)),
    ).length;
    say(
      `1. right: ${given} tags given on ${books} of ${mine.length} books (filled); ${right} of ${given - unread} read are right (${pct(right, given - unread)}), ${unread} not read yet; bar ${BARS[group].right} %`,
    );
    if (unread) failed.push(`${group}: ${unread} given tags not read`);
    else if (given && (100 * right) / given < BARS[group].right)
      failed.push(`${group}: right ${pct(right, given)}`);
    for (const t of THREE) {
      const n = mine.filter((i) => got.get(keyOf('new', i))!.ids.has(t));
      say(
        `   ${t}: given ${n.length}; right ${n.filter((i) => verdicts[`${group}:${i.id}:${t}`] === 'right').length}, wrong ${
          n
            .filter((i) => verdicts[`${group}:${i.id}:${t}`] === 'wrong')
            .map((i) => i.id)
            .join(' ') || '-'
        }`,
      );
    }
    // 2. found: the reference books.
    for (const set of ['source', 'blurb'] as const) {
      const ref = mine.filter((i) => i.sets.includes(set));
      let should = 0;
      let found = 0;
      const missed: string[] = [];
      for (const i of ref)
        for (const t of i[set]) {
          should++;
          if (got.get(keyOf('new', i))!.ids.has(t)) found++;
          else missed.push(`${i.id}:${t}`);
        }
      const bar = set === 'source' ? null : BARS[group].found;
      say(
        `2. found (${set === 'source' ? 'an outside source names it' : 'the title or blurb names it'}): ${found} of ${should} (${pct(found, should)}) on ${ref.length} books${bar === null ? '' : `; bar ${bar} %`}`,
      );
      if (missed.length) say(`   missed: ${missed.join(' ')}`);
      if (bar !== null && should && (100 * found) / should < bar)
        failed.push(`${group}: found (${set}) ${pct(found, should)}`);
    }
    const single = mine.filter((i) => got.get(keyOf('new', i))!.one.length);
    say(
      `   one model alone gave one of the three: ${single.map((i) => `${i.id}:${got.get(keyOf('new', i))!.one.join('+')}`).join(' ') || 'none'}`,
    );
    for (const i of single)
      toCheck.push({
        key: `single:${group}:${i.id}`,
        sets: i.sets,
        title: i.title,
        tags: got.get(keyOf('new', i))!.one,
        description: (i.evidence as Stage5Item).description,
      });
    // 3. other tags: old against new, beside old against old2.
    const rnd = mine.filter((i) => i.sets.includes('random'));
    const others = (k: string) =>
      new Set([...got.get(k)!.ids].filter((x) => !LIST_TAGS_MEASURED.has(x)));
    const diff = (i: Item, a: Arm, b: Arm) => {
      const x = others(keyOf(a, i));
      const y = others(keyOf(b, i));
      return {
        plus: [...y].filter((t) => !x.has(t)),
        minus: [...x].filter((t) => !y.has(t)),
      };
    };
    // Every random book whose other terms are not the same in all three runs, with each run's
    // terms: read blind (term by term, not knowing the run) for the comparison on equal terms.
    for (const i of rnd) {
      const arms = Object.fromEntries(
        (['old', 'old2', 'new'] as Arm[]).map((a) => [a, [...others(keyOf(a, i))]]),
      ) as Record<Arm, string[]>;
      const all = new Set([...arms.old, ...arms.old2, ...arms.new]);
      const open = [...all].filter(
        (t) => !(arms.old.includes(t) && arms.old2.includes(t) && arms.new.includes(t)),
      );
      if (open.length) armTerms.push({ group, id: i.id, arms, open });
    }
    for (const [a, b] of [
      ['old', 'old2'],
      ['old', 'new'],
      ['old2', 'new'],
    ] as [Arm, Arm][]) {
      let changed = 0;
      let plus = 0;
      let minus = 0;
      let terms = 0;
      for (const i of rnd) {
        const d = diff(i, a, b);
        terms += others(keyOf(a, i)).size;
        plus += d.plus.length;
        minus += d.minus.length;
        if (d.plus.length + d.minus.length) changed++;
      }
      say(
        `3. other terms, ${a} -> ${b}: ${changed} of ${rnd.length} books differ; ${terms} terms in ${a}, +${plus} -${minus}`,
      );
    }
    for (const i of rnd) {
      const d = diff(i, 'old', 'new');
      const n = diff(i, 'old', 'old2');
      if (!(d.plus.length + d.minus.length)) continue;
      const k = `diff:${group}:${i.id}`;
      const show = (x: { plus: string[]; minus: string[] }) =>
        [...x.plus.map((t) => `+${label(t)}`), ...x.minus.map((t) => `-${label(t)}`)].join(' ') ||
        'same';
      say(
        `   ${i.id} ${i.title.slice(0, 40)}: new ${show(d)} | old2 ${show(n)} | ${verdicts[k] ?? 'not read'}`,
      );
      toCheck.push({
        key: k,
        verdict: verdicts[k] ?? null,
        title: i.title,
        new: show(d),
        old2: show(n),
        old: [...others(keyOf('old', i))].map(label),
        description: (i.evidence as Stage5Item).description,
        categories:
          (i.evidence as Stage5Item).store_categories ??
          (i.evidence as Stage5EnEvidence).categories,
      });
      if (!verdicts[k]) failed.push(`${group}: difference on ${i.id} not read`);
      else if (verdicts[k].startsWith('worse'))
        failed.push(`${group}: ${i.id} is worse with the list (${show(d)})`);
    }
  }
  say();
  say(
    failed.length
      ? `BARS MISSED OR NOT CHECKED (${failed.length}):\n  ${failed.join('\n  ')}`
      : 'EVERY BAR HELD',
  );
  fs.writeFileSync(file('to-check.json'), JSON.stringify(toCheck, null, 1));
  fs.writeFileSync(file('arm-terms.json'), JSON.stringify(armTerms));
  fs.writeFileSync(file('report.txt'), `${lines.join('\n')}\n`);
  console.log(lines.join('\n'));
  if (failed.length) process.exit(1);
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
    usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0 },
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
