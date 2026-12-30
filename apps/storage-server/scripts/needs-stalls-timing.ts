/**
 * The /cleanup page's "Needs you" questions (2026-12-29): the six lists it asks once a minute per
 * library, each through the server's own router on copies of the live databases, one process per
 * list so none warms another. Per list: the first answer, the second, and the first after the
 * reader made a new copy of the library's metadata.db; for each the time, the longest the main
 * thread was held and the reads from disk (every one goes through shfs on the NAS).
 *   node -r ts-node/register/transpile-only scripts/needs-stalls-timing.ts <folder> [out folder for answers]
 * The folder holds ttsu.db, cleanup.db and cache/calibre/<library>.db. Never the live databases:
 * it migrates the copies in place.
 */
import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createHash } from 'crypto';
import { openDatabase } from '../src/db/database';
import { openCleanupDatabase, primaryLibraryOf } from '../src/cleanup/cleanup-db';
import { CleanupService } from '../src/cleanup/cleanup-service';
import { createCleanupRouter } from '../src/cleanup/routes';
import { snapshotFile } from '../src/calibre/indexer';

const ROUTES: Record<string, string> = {
  'stage3/pairs': 'view=review&limit=1',
  'move/held': 'offset=0&limit=1',
  'lang-move/review': 'offset=0&limit=1',
  'shared-ids/editions': 'offset=0&limit=1',
  'series-pairs': '',
  formats: '',
};
/** What else the page asks when it opens and once a minute (cleanup-books.svelte, +page.svelte). */
const PAGE = [
  'libraries',
  'status',
  'status?again=1',
  'arrivals',
  'placeholders?offset=0&epubOffset=0',
  'review?offset=0',
  'titles/shortened?offset=0&limit=1',
  'batches?offset=0&limit=50',
  'settings',
  'quarantine',
  'trash',
  'move',
  'lang-move',
  'shared-ids',
  ...['added', 'identical', 'duplicate', 'reviews', 'failed'].map(
    (l) => `arrivals/lists/${l}?offset=0&limit=1`,
  ),
];
/** The whole lists, for comparing two builds' answers. */
const WHOLE = [
  ...[0, 200, 400].map((o) => ['stage3/pairs', `view=review&limit=200&offset=${o}`]),
  ...[
    'duplicate',
    'superset',
    'keep_both',
    'never',
    'image_only',
    'pictures',
    'errors',
    'spread',
  ].map((v) => ['stage3/pairs', `view=${v}&limit=200`]),
  ['stage3/pairs', `view=review&limit=50&q=${encodeURIComponent('の')}`],
  ...['omnibus', 'errors', 'image_only'].map((v) => ['stage3/books', `view=${v}&limit=200`]),
  ...[0, 100].map((o) => ['move/held', `limit=100&offset=${o}`]),
  ...[0, 100].map((o) => ['lang-move/review', `limit=100&offset=${o}`]),
  ...[0, 50, 100, 150].map((o) => ['shared-ids/editions', `limit=50&offset=${o}`]),
  ['shared-ids/editions', `limit=50&q=${encodeURIComponent('の')}`],
  ['shared-ids', ''],
  ['series-pairs', ''],
  ['formats', ''],
];

const [dir, a1, a2, a3] = process.argv.slice(2);

function open() {
  const main = openDatabase(path.join(dir, 'ttsu.db'));
  const cleanup = openCleanupDatabase(path.join(dir, 'cleanup.db'), {
    primaryLibrary: (c) => primaryLibraryOf(c, main),
  });
  const calibreDir = path.join(dir, 'calibre-none');
  fs.mkdirSync(calibreDir, { recursive: true });
  const service = new CleanupService({
    cleanup,
    main,
    calibreDir,
    cacheDir: path.join(dir, 'cache'),
    indexerEnabled: () => false,
    log: () => undefined,
    logError: () => undefined,
  });
  return { main, cleanup, service };
}

async function serve(service: CleanupService) {
  const app = express();
  app.use(createCleanupRouter({ service } as never));
  app.use(((
    err: Error & { status?: number; code?: string },
    _q: unknown,
    res: express.Response,
    _n: unknown,
  ) => {
    res.status(err.status ?? 500).json({ error: err.code ?? err.message });
  }) as unknown as express.RequestHandler);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return (route: string, query: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http
        .get({ port, host: '127.0.0.1', path: `/cleanup/${route}?${query}` }, (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode!, body }));
        })
        .on('error', reject);
    });
}

const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function one(route: string, lib: string): Promise<void> {
  const { service } = open();
  const ask = await serve(service);
  const took = async (what = () => ask(route, `${ROUTES[route]}&library=${lib}`)) => {
    await rest(50);
    // The longest time between two turns of the event loop.
    let hold = 0;
    let last = performance.now();
    let watching = true;
    const turn = () => {
      const at = performance.now();
      hold = Math.max(hold, at - last);
      last = at;
      if (watching) setImmediate(turn);
    };
    setImmediate(turn);
    const reads = process.resourceUsage().fsRead;
    const t = performance.now();
    const r = await what();
    const ms = performance.now() - t;
    const read = process.resourceUsage().fsRead - reads;
    await rest(5);
    watching = false;
    return {
      ms: Math.round(ms),
      hold: Math.round(hold),
      reads: read,
      status: r.status,
      digest: digest(r.body),
    };
  };
  if (route === 'page') {
    // The page as it loads: its other questions one by one, then the six together, twice, and
    // together again after the reader made a new copy.
    const out: Record<string, unknown> = {};
    for (const q of PAGE) {
      const [r, query = ''] = q.split('?');
      out[q] = await took(() => ask(r, `${query}&library=${lib}`));
    }
    const six = async () => {
      const all = await Promise.all(
        Object.entries(ROUTES).map(([r, query]) => ask(r, `${query}&library=${lib}`)),
      );
      return { status: 200, body: all.map((x) => x.body).join('') };
    };
    out['the six together'] = await took(six);
    out['the six again'] = await took(six);
    const copy = snapshotFile(path.join(dir, 'cache'), lib);
    if (fs.existsSync(copy)) {
      const now = new Date();
      fs.utimesSync(copy, now, now);
      out['the six after a new copy'] = await took(six);
    }
    console.log(JSON.stringify({ lib, page: out }));
    process.exit(0);
  }
  const cold = await took();
  const warm = await took();
  // The reader made a new copy: the same books under a new date (this process's own link to it).
  const file = snapshotFile(path.join(dir, 'cache'), lib);
  let fresh = null;
  if (fs.existsSync(file)) {
    const now = new Date();
    fs.utimesSync(file, now, now);
    fresh = await took();
  }
  console.log(JSON.stringify({ route, lib, cold, warm, fresh }));
  process.exit(0);
}

async function answers(lib: string, out: string): Promise<void> {
  const { service } = open();
  const ask = await serve(service);
  const all: Record<string, unknown> = {};
  for (const [route, query] of WHOLE) {
    const r = await ask(route, `${query}&library=${lib}`);
    all[`${route}?${query}`] = { status: r.status, body: JSON.parse(r.body) };
  }
  fs.writeFileSync(path.join(out, `${lib}.json`), JSON.stringify(all, null, 1));
  console.log(`answers of ${lib}: ${Object.keys(all).length} lists`);
  process.exit(0);
}

const child = (...args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(
      process.execPath,
      [...process.execArgv, __filename, dir, ...args],
      { maxBuffer: 1 << 26 },
      (err, out, errOut) => (err ? reject(new Error(errOut || String(err))) : resolve(out.trim())),
    ),
  );

async function whole(): Promise<void> {
  const { service, cleanup, main } = open();
  const libs = service.cleanupLibraries();
  cleanup.close();
  main.close();
  const col = (r: { ms: number; hold: number; reads: number; status: number } | null) =>
    r
      ? `${String(r.ms).padStart(6)} ${String(r.hold).padStart(6)} ${String(r.reads).padStart(7)}${r.status === 200 ? '' : ` (${r.status})`}`
      : '-';
  console.log(
    `${''.padEnd(32)} first: ms   hold   reads | second: ms hold reads | new copy: ms hold reads`,
  );
  // Three processes at a time: each is one busy thread, so they don't slow each other.
  const jobs = libs.flatMap((lib) => Object.keys(ROUTES).map((route) => ({ lib, route })));
  for (let i = 0; i < jobs.length; i += 3) {
    const done = await Promise.all(jobs.slice(i, i + 3).map((j) => child('one', j.route, j.lib)));
    for (const line of done) {
      const r = JSON.parse(line.split('\n').pop()!);
      console.log(
        `${r.lib.slice(0, 8)} ${r.route.padEnd(22)} ${col(r.cold)} | ${col(r.warm)} | ${col(r.fresh)}`,
      );
    }
  }
  console.log('\nThe page as it loads:            ms   hold   reads');
  for (const line of await Promise.all(libs.map((l) => child('one', 'page', l)))) {
    const r = JSON.parse(line.split('\n').pop()!);
    for (const [k, v] of Object.entries(r.page))
      console.log(`${r.lib.slice(0, 8)} ${k.padEnd(44)} ${col(v as never)}`);
  }
  if (a1) {
    fs.mkdirSync(a1, { recursive: true });
    console.log((await Promise.all(libs.map((l) => child('answers', l, a1)))).join('\n'));
  }
  process.exit(0);
}

if (a1 === 'one') void one(a2, a3);
else if (a1 === 'answers') void answers(a2, a3);
else void whole();
