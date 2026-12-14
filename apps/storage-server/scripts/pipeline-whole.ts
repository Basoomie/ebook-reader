/**
 * One pipeline, the proof "scoped = whole" (2026-12-13): one of the cleanup's cards run again
 * from the start ("Look again from the start", as a Preview) on a WORKING COPY of cleanup.db and
 * ttsu.db, with the card's own code, and what it gives each book written as a results file
 * (`src/cleanup/pipeline/compare.ts` `StepResults`: uuid -> the card's rows for the book).
 *
 * A work package that makes a card a step of the daily run runs its scoped step on the same copy
 * and compares the two files for the run's books (`--compare`): no difference = the scoped step
 * gives each new book what the whole-library run gives it.
 *
 * Stored store answers only: nothing is fetched (a card that needs an answer nobody asked for
 * stops there and the tool says so: those books are NOT measured), nothing is planned or written.
 * Never point it at a live database: the copy must sit under `.tmp-e2e`.
 *
 *   node node_modules/ts-node/dist/bin.js --transpile-only scripts/pipeline-whole.ts run \
 *     --copy <dir with cleanup.db, ttsu.db, snap/<library>.db> --library <id> \
 *     --card links|series-links|rdb-series|wrong-volume|shared-ids|bookmeter-links \
 *     --fetch-cache <CACHE_DIR/cleanup, read only> --out <results.json>
 *   node node_modules/ts-node/dist/bin.js --transpile-only scripts/pipeline-whole.ts compare \
 *     --whole <results.json> --scoped <results.json> [--books <file: one uuid per line>]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { SNAPSHOT_DIRNAME } from '../src/calibre/indexer';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { compareResults, type StepResults } from '../src/cleanup/pipeline/compare';
import { RdbSeriesPass } from '../src/cleanup/rdb-series/pass';
import { SeriesLinksPass } from '../src/cleanup/series-links/pass';
import { getSettings } from '../src/cleanup/settings';
import { SharedIdsPass } from '../src/cleanup/shared-ids/pass';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { BookmeterListings } from '../src/cleanup/stage4/bookmeter-listing';
import { LinkDiscovery } from '../src/cleanup/stage4/link-discovery';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { WrongVolumePass } from '../src/cleanup/wrong-volume/pass';
import { migrate } from '../src/db/migrations';

const say = console.log.bind(console);
const arg = (n: string): string | undefined => {
  const i = process.argv.indexOf(`--${n}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const need = (n: string): string => {
  const v = arg(n);
  if (!v) throw new Error(`--${n} is needed`);
  return v;
};

type Row = Record<string, unknown>;

/** Each card: its state table, and the rows it gives a book (only what it would change or list). */
const CARDS: Record<
  string,
  { state: string; rows: (db: Database.Database, lib: string) => { u: string; row: Row }[] }
> = {
  links: {
    state: 'link_discovery_state',
    rows: (db, lib) =>
      (
        db
          .prepare(
            `SELECT calibre_uuid AS u, site, how, store_id FROM link_discovery_picks
             WHERE library_id = ? AND state = 'ok' AND proposed = 1`,
          )
          .all(lib) as { u: string; site: string; how: string; store_id: string }[]
      ).map((r) => ({ u: r.u, row: { site: r.site, how: r.how, id: r.store_id } })),
  },
  'series-links': {
    state: 'series_links_state',
    rows: (db, lib) =>
      (
        db
          .prepare(
            `SELECT calibre_uuid AS u, part, state, value, natively, how, proposed, outcome
             FROM series_links_books WHERE library_id = ?`,
          )
          .all(lib) as ({ u: string } & Row)[]
      ).map(({ u, ...row }) => ({ u, row })),
  },
  'rdb-series': {
    state: 'rdb_series_state',
    rows: (db, lib) =>
      (
        db
          .prepare(
            `SELECT calibre_uuid AS u, sid, outcome, name, idx, proposed FROM rdb_series_books
             WHERE library_id = ? AND (proposed = 1 OR outcome NOT IN ('same', 'none'))`,
          )
          .all(lib) as ({ u: string } & Row)[]
      ).map(({ u, ...row }) => ({ u, row })),
  },
  'wrong-volume': {
    state: 'wrong_volume_state',
    rows: (db, lib) =>
      (
        db
          .prepare(
            `SELECT calibre_uuid AS u, isbn, state, verdict, removals_json, adds_json, proposed, outcome
             FROM wrong_volume_books WHERE library_id = ?`,
          )
          .all(lib) as ({ u: string } & Row)[]
      ).map(({ u, ...row }) => ({ u, row })),
  },
  'shared-ids': {
    state: 'shared_ids_state',
    rows: (db, lib) =>
      (
        db
          .prepare(
            `SELECT calibre_uuid AS u, key, value, how, proposed, outcome FROM shared_ids_removals
             WHERE library_id = ?`,
          )
          .all(lib) as ({ u: string } & Row)[]
      ).map(({ u, ...row }) => ({ u, row })),
  },
  'bookmeter-links': {
    state: 'bookmeter_listing_state',
    rows: (db, lib) =>
      (
        db
          .prepare(
            `SELECT calibre_uuid AS u, saved_id, state, proposed FROM bookmeter_listing_books
             WHERE library_id = ?`,
          )
          .all(lib) as ({ u: string } & Row)[]
      ).map(({ u, ...row }) => ({ u, row })),
  },
};

async function run() {
  const dir = path.resolve(need('copy'));
  if (!/\.tmp-e2e/.test(dir)) throw new Error('a working copy under .tmp-e2e only');
  const lib = need('library');
  const which = need('card');
  const card = CARDS[which];
  if (!card) throw new Error(`--card is one of ${Object.keys(CARDS).join(', ')}`);
  const out = path.resolve(need('out'));
  const db = new Database(path.join(dir, 'cleanup.db'));
  db.pragma('journal_mode = WAL');
  console.log = () => undefined;
  migrateCleanup(db, { beforeAiMove: () => undefined });
  const main = new Database(path.join(dir, 'ttsu.db'));
  migrate(main);
  console.log = say;
  // The reader's snapshot of the library, where the analysis looks for it.
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-whole-'));
  const snap = path.join(cacheDir, SNAPSHOT_DIRNAME, `${lib}.db`);
  fs.mkdirSync(path.dirname(snap), { recursive: true });
  fs.copyFileSync(path.join(dir, 'snap', `${lib}.db`), snap);
  try {
    // The stored answers are read from the fetch cache; no fetcher runs here, so nothing is asked.
    const queue = new FetchQueue(db, need('fetch-cache'), () => getSettings(db).fetch);
    const analysis = new Stage4Analysis({
      cleanup: db,
      libraryId: lib,
      main,
      calibreDir: '',
      cacheDir,
      dbDir: null,
      queue,
    });
    const common = {
      db,
      analysis,
      queue,
      batches: null as never,
      stage4Done: () => true,
      writeWait: () => 'proof run: nothing is written',
      log: (m: string) => say(m),
    };
    const pass = (which === 'links'
      ? new LinkDiscovery({ ...common, targetLibrary: () => lib, referenceFile: () => null })
      : which === 'series-links'
        ? new SeriesLinksPass({ ...common, main, libraryId: lib })
        : which === 'rdb-series'
          ? new RdbSeriesPass({ ...common, libraryId: lib })
          : which === 'wrong-volume'
            ? new WrongVolumePass({ ...common, main, libraryId: lib })
            : which === 'shared-ids'
              ? new SharedIdsPass({ ...common, main, libraryId: lib })
              : new BookmeterListings({
                  ...common,
                  targetLibrary: () => lib,
                  referenceFile: () => null,
                })) as unknown as {
      again(): void;
      setMode(m: 'analyse'): void;
      step(): Promise<string>;
    };
    const before = db
      .prepare(`SELECT progress_json FROM ${card.state} WHERE library_id = ?`)
      .get(lib) as { progress_json: string } | undefined;
    if ((JSON.parse(before?.progress_json ?? '{}') as { run?: number }).run) pass.again();
    pass.setMode('analyse');
    const t0 = Date.now();
    let waits = 0;
    let last = '';
    for (;;) {
      last = await pass.step();
      if (last === 'more') {
        waits = 0;
        await new Promise((res) => setImmediate(res));
        continue;
      }
      // A wait that does not end is an answer nobody fetched: the card stops there.
      if (last === 'wait' && ++waits < 20) {
        await new Promise((res) => setTimeout(res, 250));
        continue;
      }
      break;
    }
    const after = JSON.parse(
      (
        db.prepare(`SELECT progress_json FROM ${card.state} WHERE library_id = ?`).get(lib) as {
          progress_json: string;
        }
      ).progress_json,
    ) as { run?: number; phase?: string };
    // A Preview that ran to its end stops at its spot check (or at done when it proposes nothing).
    const complete = ['spot', 'write', 'done'].includes(String(after.phase));
    const results: StepResults = {};
    for (const { u, row } of card.rows(db, lib)) (results[u] ??= []).push(row);
    fs.writeFileSync(
      out,
      JSON.stringify({
        card: which,
        library: lib,
        run: after.run,
        phase: after.phase,
        complete,
        results,
      }),
    );
    say(
      `${which} ${lib}: run ${after.run}, phase ${after.phase}, last step '${last}', ` +
        `${Math.round((Date.now() - t0) / 1000)} s; ${Object.keys(results).length} books with rows`,
    );
    if (!complete)
      say(
        `NOT COMPLETE: the card stopped at '${after.phase}' waiting for an answer nobody fetched. ` +
          'Books past that point are not measured; a comparison with this file proves nothing for them.',
      );
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

function compare() {
  const load = (f: string) =>
    JSON.parse(fs.readFileSync(path.resolve(f), 'utf8')) as {
      card: string;
      complete: boolean;
      results: StepResults;
    };
  const whole = load(need('whole'));
  const scoped = load(need('scoped'));
  if (whole.card !== scoped.card) throw new Error(`two cards: ${whole.card} and ${scoped.card}`);
  const booksFile = arg('books');
  const books = booksFile
    ? fs
        .readFileSync(path.resolve(booksFile), 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    : undefined;
  const diff = compareResults(whole.results, scoped.results, books);
  for (const d of diff.slice(0, 50)) say(JSON.stringify(d));
  say(
    `${whole.card}: ${books ? books.length : 'all'} books compared, ${diff.length} differ` +
      (whole.complete && scoped.complete ? '' : ' (a run was NOT COMPLETE: no proof)'),
  );
  if (diff.length > 0 || !whole.complete || !scoped.complete) process.exitCode = 1;
}

(process.argv[2] === 'compare' ? Promise.resolve().then(compare) : run()).catch((e) => {
  console.error(e);
  process.exit(1);
});
