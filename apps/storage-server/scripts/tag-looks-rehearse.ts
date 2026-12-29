/**
 * "Look for tags in my books" (stage5/tag-looks.ts) rehearsed on a working copy of the live
 * cleanup.db and the reader's copies of the libraries: the counts and prices of the window, and
 * the look with the free sources only, up to the write (nothing is written, no AI is asked). The
 * sites are asked for real, by the fetcher's own request at the queue's own pace; answers stay in
 * --work, so a second run asks nothing again. Prints how long the main thread was held.
 *
 *   ts-node -T scripts/tag-looks-rehearse.ts --db <copy> --main <ttsu.db copy>
 *     --cache <dir with calibre/> --work <dir> --out <report.json> [--sites '{"<tag id>":{"aniTag":["…"]}}']
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'fs';
import path from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import { Fetcher, VERSION } from '../../cleanup-fetch/src/fetcher';
import { getSettings, updateSettings } from '../src/cleanup/settings';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { SiteTags } from '../src/cleanup/stage5/site-tags';
import { changeTagList, userTags } from '../src/cleanup/stage5/tag-list';
import { TagLooks } from '../src/cleanup/stage5/tag-looks';
import { cleanupAi, migrateWorkingCopy, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? '' : process.argv[i + 1];
};
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const db = new Database(arg('db'), { fileMustExist: true });
  const mainDb = new Database(arg('main'), { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, mainDb);
  migrateWorkingCopy(db);
  // Only this look's requests: what the live server still had in line is not asked from here.
  if (!db.prepare('SELECT 1 FROM tag_looks').get())
    db.prepare(
      `UPDATE fetch_requests SET state = 'failed' WHERE state IN ('queued', 'leased')`,
    ).run();
  let list = getSettings(db).tagList;
  for (const [id, sites] of Object.entries(
    JSON.parse(arg('sites') || '{}') as Record<string, Record<string, string[]>>,
  ))
    list = changeTagList(list, [], { group: 'tag', edit: id, sites }).tagList;
  updateSettings(db, { tagList: list } as never);

  const { runner } = cleanupAi(db, { seed, log });
  const queue = new FetchQueue(db, path.resolve(arg('work')), () => getSettings(db).fetch, log);
  const libraries = (
    mainDb.prepare(`SELECT id, name, language FROM libraries`).all() as {
      id: string;
      name: string;
      language: string | null;
    }[]
  ).map((l) => ({
    id: l.id,
    name: l.name,
    lang: l.language === 'en' ? ('en' as const) : ('ja' as const),
  }));
  const looks = new TagLooks({
    cleanup: db,
    batches: {
      createBatch: () => {
        throw new Error('the rehearsal writes nothing');
      },
    } as never,
    runner,
    sites: new SiteTags(db, queue),
    libraries: () => libraries,
    copyOf: (id) => path.join(arg('cache'), 'calibre', `${id}.db`),
    writer: () => ({ ready: true, wait: null }),
    log,
    logError: (m, e) => log(`ERROR ${m} ${(e as Error)?.stack ?? ''}`),
  });
  const tags = userTags(list).map((t) => t.id);
  const libs = libraries.map((l) => l.id);
  const held = async <T>(what: string, f: () => Promise<T>): Promise<T> => {
    const h = monitorEventLoopDelay({ resolution: 5 });
    h.enable();
    const t = Date.now();
    const r = await f();
    h.disable();
    log(`${what}: ${Date.now() - t} ms, main thread held at most ${Math.round(h.max / 1e6)} ms`);
    return r;
  };
  const prices: Record<string, unknown> = {};
  for (const l of libraries)
    prices[l.name] = await held(`count ${l.name}`, () => looks.estimate(tags, [l.id]));
  for (const t of tags) prices[t] = await looks.estimate([t], libs);
  prices.all = await held('count again', () => looks.estimate(tags, libs));
  log(JSON.stringify(prices));

  const fetcher = new Fetcher(
    { serverUrl: '', token: '', serverTimeoutSeconds: 1 } as never,
    () => {},
  );
  const state = () =>
    db.prepare('SELECT * FROM tag_looks ORDER BY id DESC LIMIT 1').get() as {
      id: number;
      state: string;
      part_done: number;
      part_total: number;
      note: string | null;
    };
  await looks
    .start({ tags, libraries: libs, scope: 'free', price: 0 })
    .catch((e) => log(String(e)));
  const busy = new Set<Promise<void>>();
  let said = 0;
  const h = monitorEventLoopDelay({ resolution: 5 });
  h.enable();
  const longest: Record<string, number> = {};
  const timed = <T>(what: string, f: () => T): T => {
    const t = performance.now();
    const r = f();
    longest[what] = Math.max(longest[what] ?? 0, Math.round(performance.now() - t));
    return r;
  };
  for (;;) {
    h.reset();
    await looks.kick();
    const j = state();
    longest[`kick ${j.state}`] = Math.max(longest[`kick ${j.state}`] ?? 0, Math.round(h.max / 1e6));
    if (Date.now() - said > 15_000) {
      said = Date.now();
      log(
        `${j.state} ${j.part_done} of ${j.part_total} ${j.note ?? ''} ${JSON.stringify(longest)}`,
      );
    }
    // The write is where the rehearsal ends (its first batch is refused above).
    if (!['choose', 'sites', 'ai'].includes(j.state)) break;
    for (const c of timed('claim', () => queue.claim(Date.now(), 0, VERSION)).requests)
      busy.add(
        fetcher.fetchHttp(c as never).then((r) => {
          timed('report', () =>
            queue.report(c.id, c.leaseToken, { ...r, encoding: 'identity' } as never),
          );
        }),
      );
    for (const p of busy) void p.finally(() => busy.delete(p));
    await sleep(250);
  }
  const books = db
    .prepare(
      `SELECT library_id, calibre_id, title, found_json, state FROM tag_look_books WHERE look_id = ? ORDER BY 1, 2`,
    )
    .all(state().id) as { library_id: string; found_json: string | null }[];
  const n: Record<string, number> = {};
  for (const b of books)
    for (const [t, by] of Object.entries(
      JSON.parse(b.found_json ?? '{}') as Record<string, string[]>,
    ))
      for (const k of [
        `${b.library_id.slice(0, 8)} ${t}`,
        ...by.map((s) => `${b.library_id.slice(0, 8)} ${t} ${s}`),
      ])
        n[k] = (n[k] ?? 0) + 1;
  log(JSON.stringify(longest));
  writeFileSync(arg('out'), JSON.stringify({ prices, n, books }, null, 1));
  log(`${books.length} books ${JSON.stringify(n, null, 1)}`);
  log('END');
}

main().catch((e) => {
  console.error(e);
  console.log('END error');
  process.exit(1);
});
