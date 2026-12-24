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
 *     --card links|series-links|rdb-series|wrong-volume|shared-ids|bookmeter-links|bookmeter-more \
 *     --fetch-cache <CACHE_DIR/cleanup, read only> --out <results.json>
 *   node node_modules/ts-node/dist/bin.js --transpile-only scripts/pipeline-whole.ts compare \
 *     --whole <results.json> --scoped <results.json> [--books <file: one uuid per line>]
 *
 * One pipeline P1 (the id cards): `daily` runs a card's DAILY pass (the one a new-arrivals run
 * steps, `forRun`, listing only) for the books of `--scope` (one uuid per line), `--chunk` books
 * a run, and writes what it gave them; `compare` then proves it against the whole-library file.
 * `--fetch openbd,ndlsearch,googlebooks --local-cache <dir under .tmp-e2e>` asks those sites from
 * this PC for the answers nobody fetched (stored in the local folder, never in the NAS's cache);
 * a request to any other site is marked failed, in the whole-library run and the daily one alike
 * (as when the site is down: those ids stay undecided in both, and the tool counts them).
 *
 * `bookmeter-more` (More Bookmeter matches, `run` only) also asks the models: here only their
 * stored answers count. A question never answered is counted (`notAsked`, what a real look would
 * pay for), marked failed and never sent: no key is read and no money is spent.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import { brotliDecompressSync } from 'zlib';
import path from 'path';
import { SNAPSHOT_DIRNAME } from '../src/calibre/indexer';
import { migrateCleanup } from '../src/cleanup/cleanup-db';
import { compareResults, type StepResults } from '../src/cleanup/pipeline/compare';
import { AiCore } from '../src/ai/core';
import { AiRunner, type AiStepResult } from '../src/ai/runner';
import type { AiStageSpec } from '../src/ai/types';
import { CLEANUP_AI_SOURCE, cleanupFeatureOf } from '../src/cleanup/ai-features';
import { RdbSeriesPass } from '../src/cleanup/rdb-series/pass';
import { SeriesLinksPass } from '../src/cleanup/series-links/pass';
import { getSettings } from '../src/cleanup/settings';
import { SharedIdsPass } from '../src/cleanup/shared-ids/pass';
import { Stage4Analysis } from '../src/cleanup/stage4/analysis';
import { BookmeterListings } from '../src/cleanup/stage4/bookmeter-listing';
import { BookmeterMore } from '../src/cleanup/stage4/bookmeter-more';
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
            // Every book's row: the daily pass decides the whole library as the card's run does.
            `SELECT calibre_uuid AS u, sid, bid, outcome, name, idx, why, proposed FROM rdb_series_books
             WHERE library_id = ?`,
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
            `SELECT calibre_uuid AS u, saved_id, state, decision_json AS decision, proposed
             FROM bookmeter_listing_books WHERE library_id = ?`,
          )
          .all(lib) as ({ u: string } & Row)[]
      ).map(({ u, ...row }) => ({ u, row })),
  },
  'bookmeter-more': {
    state: 'bookmeter_more_state',
    rows: (db, lib) =>
      (
        db
          .prepare(
            `SELECT b.calibre_uuid AS u, b.calibre_id AS cid, b.state, b.source, b.failed_check,
               b.hit_json AS hit, b.stores_json AS stores,
               (SELECT c.new_json FROM proposed_changes c WHERE c.library_id = b.library_id
                  AND c.calibre_uuid = b.calibre_uuid AND c.field = 'identifiers' AND c.state = 'proposed'
                  AND c.analysis_id LIKE 'bookmeter-more:%') AS proposed,
               (SELECT c.old_json FROM proposed_changes c WHERE c.library_id = b.library_id
                  AND c.calibre_uuid = b.calibre_uuid AND c.field = 'identifiers' AND c.state = 'proposed'
                  AND c.analysis_id LIKE 'bookmeter-more:%') AS old
             FROM bookmeter_more_books b WHERE b.library_id = ?`,
          )
          .all(lib) as ({ u: string } & Row)[]
      ).map(({ u, ...row }) => ({ u, row })),
  },
};

/** Questions a real look would send (and pay for), per stage and model. */
const notAsked: Record<string, number> = {};
/** The models' stored answers only: a question never answered is counted and marked failed. */
class StoredAnswersRunner extends AiRunner {
  constructor(
    private readonly rdb: Database.Database,
    core: AiCore,
  ) {
    super({
      db: rdb,
      core,
      source: CLEANUP_AI_SOURCE,
      featureOf: cleanupFeatureOf,
      modelFor: (task) => getSettings(rdb).models[task] ?? '',
    });
  }
  override async step<E>(spec: AiStageSpec<E>, runId: string): Promise<AiStepResult> {
    for (const r of this.rdb
      .prepare(
        `SELECT model, COUNT(*) AS n FROM ai_requests
         WHERE stage = ? AND run_id = ? AND state IN ('queued', 'sent') GROUP BY model`,
      )
      .all(spec.stage, runId) as { model: string; n: number }[])
      notAsked[`${spec.stage} ${r.model}`] = (notAsked[`${spec.stage} ${r.model}`] ?? 0) + r.n;
    this.rdb
      .prepare(
        `UPDATE ai_requests SET state = 'failed', error = 'proof run: not asked'
         WHERE stage = ? AND run_id = ? AND state IN ('queued', 'sent')`,
      )
      .run(spec.stage, runId);
    return { pending: 0, wait: null, sent: 0, answered: 0 };
  }
}

/** Reads stored answers from the local folder first, then the NAS's cache (read only). */
class OverlayQueue extends FetchQueue {
  constructor(
    private readonly odb: Database.Database,
    local: string,
    private readonly shared: string,
    settings: ConstructorParameters<typeof FetchQueue>[2],
  ) {
    super(odb, local, settings);
  }
  private fromShared(id: number): Buffer | null {
    const r = this.odb.prepare('SELECT cache_file FROM fetch_requests WHERE id = ?').get(id) as
      | { cache_file: string | null }
      | undefined;
    if (!r?.cache_file) return null;
    try {
      return brotliDecompressSync(fs.readFileSync(path.join(this.shared, r.cache_file)));
    } catch {
      return null;
    }
  }
  override readAnswer(id: number): Buffer | null {
    return super.readAnswer(id) ?? this.fromShared(id);
  }
  override async readAnswerAsync(id: number): Promise<Buffer | null> {
    return (await super.readAnswerAsync(id)) ?? this.fromShared(id);
  }
}

const fetched: Record<string, number> = {};
const notFetched: Record<string, number> = {};
/**
 * The proof's fetcher: every waiting request of an allowed site asked from this PC at the site's
 * own pace and reported through the queue's own `report`; the others marked failed. Returns
 * whether anything moved.
 */
async function pump(db: Database.Database, queue: FetchQueue, allowed: Set<string>) {
  let moved = false;
  const skip = db
    .prepare(`SELECT id, site FROM fetch_requests WHERE state IN ('queued', 'leased')`)
    .all() as { id: number; site: string }[];
  for (const r of skip) {
    if (allowed.has(r.site)) continue;
    db.prepare(
      `UPDATE fetch_requests SET state = 'failed', error = 'proof run: not asked', lease_token = NULL,
         finished_at = ?, updated_at = ? WHERE id = ?`,
    ).run(Date.now(), Date.now(), r.id);
    // As the queue does when it gives up (More Bookmeter matches waits in its own table).
    db.prepare('UPDATE bookmeter_more_waiters SET ready = 1 WHERE request_id = ?').run(r.id);
    notFetched[r.site] = (notFetched[r.site] ?? 0) + 1;
    moved = true;
  }
  for (;;) {
    const left = (
      db
        .prepare(`SELECT COUNT(*) AS n FROM fetch_requests WHERE state IN ('queued', 'leased')`)
        .get() as { n: number }
    ).n;
    if (!left) return moved;
    const { requests } = queue.claim(Date.now(), 0, '99.0.0');
    if (!requests.length) {
      await new Promise((res) => setTimeout(res, 1000));
      continue;
    }
    for (const c of requests) {
      const t0 = Date.now();
      let answer: Parameters<FetchQueue['report']>[2];
      try {
        const res = await fetch(c.url, {
          method: c.method === 'POST' ? 'POST' : 'GET',
          headers: {
            'User-Agent': 'library-metadata-check/1.0',
            'Accept-Language': 'ja,en;q=0.5',
            Accept: c.accept ?? '*/*',
            ...(c.method === 'POST'
              ? {
                  'Content-Type': (c.body ?? '').trimStart().startsWith('{')
                    ? 'application/json'
                    : 'application/x-www-form-urlencoded',
                }
              : {}),
          },
          body: c.method === 'POST' ? (c.body ?? '') : undefined,
          signal: AbortSignal.timeout(60_000),
        });
        answer = {
          status: res.status,
          ms: Date.now() - t0,
          error: null,
          body: Buffer.from(await res.arrayBuffer()),
          encoding: 'identity',
        };
      } catch (e) {
        answer = {
          status: null,
          ms: Date.now() - t0,
          error: String(e),
          body: null,
          encoding: 'identity',
        };
      }
      queue.report(c.id, c.leaseToken, answer);
      fetched[c.site] = (fetched[c.site] ?? 0) + 1;
      moved = true;
    }
  }
}

async function run() {
  const daily = process.argv[2] === 'daily';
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
    const allowed = new Set((arg('fetch') ?? '').split(',').filter(Boolean));
    const local = arg('local-cache');
    if (allowed.size && (!local || !/\.tmp-e2e/.test(path.resolve(local))))
      throw new Error('--fetch needs --local-cache, a folder under .tmp-e2e');
    const queue = local
      ? new OverlayQueue(db, path.resolve(local), need('fetch-cache'), () => getSettings(db).fetch)
      : new FetchQueue(db, need('fetch-cache'), () => getSettings(db).fetch);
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
      ? new LinkDiscovery({
          ...common,
          targetLibrary: () => lib,
          referenceFile: () => null,
          scoped: daily,
        })
      : which === 'series-links'
        ? new SeriesLinksPass({ ...common, main, libraryId: lib, scoped: daily })
        : which === 'rdb-series'
          ? new RdbSeriesPass({ ...common, libraryId: lib, scoped: daily })
          : which === 'wrong-volume'
            ? new WrongVolumePass({ ...common, main, libraryId: lib, scoped: daily })
            : which === 'shared-ids'
              ? new SharedIdsPass({ ...common, main, libraryId: lib, scoped: daily })
              : which === 'bookmeter-more'
                ? new BookmeterMore({
                    ...common,
                    runner: new StoredAnswersRunner(db, new AiCore({ db: main, dbDir: cacheDir })),
                    targetLibrary: () => lib,
                    referenceFile: () => null,
                  })
                : new BookmeterListings({
                    ...common,
                    targetLibrary: () => lib,
                    referenceFile: () => null,
                    scoped: daily,
                  })) as unknown as {
      again(): void;
      setMode(m: 'analyse'): void;
      step(): Promise<string>;
      forRun(run: number, uuids: string[], write: boolean): Promise<string | null>;
      noteRun?(uuids: string[]): number;
    };
    if (process.argv[2] === 'rows') {
      // The card's rows as the copy holds them (after a `run`), with whether that run ended.
      const st = JSON.parse(
        (
          db.prepare(`SELECT progress_json FROM ${card.state} WHERE library_id = ?`).get(lib) as {
            progress_json: string;
          }
        ).progress_json,
      ) as { run?: number; phase?: string };
      const results: StepResults = {};
      for (const { u, row } of card.rows(db, lib)) (results[u] ??= []).push(row);
      const complete = ['spot', 'write', 'done'].includes(String(st.phase));
      fs.writeFileSync(
        out,
        JSON.stringify({
          card: which,
          library: lib,
          run: st.run,
          phase: st.phase,
          complete,
          results,
        }),
      );
      say(
        `${which} ${lib}: run ${st.run}, phase ${st.phase}; ${Object.keys(results).length} books with rows`,
      );
      return;
    }
    if (daily) {
      if (which === 'bookmeter-more') throw new Error('bookmeter-more: run only');
      await dailyRuns(db, queue, allowed, pass, which, lib, out);
      return;
    }
    const before = db
      .prepare(`SELECT progress_json FROM ${card.state} WHERE library_id = ?`)
      .get(lib) as { progress_json: string } | undefined;
    // --continue: the copy's own unfinished run goes on (after a run that stopped at answers
    // nobody had fetched, with --fetch for them now).
    if (
      (JSON.parse(before?.progress_json ?? '{}') as { run?: number }).run &&
      !process.argv.includes('--continue')
    )
      pass.again();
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
      if (last === 'wait' && allowed.size && (await pump(db, queue, allowed))) {
        waits = 0;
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
    // --then-on (every card): switch the card On after its look, as the user would, and report
    // what that did (a look that left nothing to write and nothing waiting needs no spot check;
    // any other is refused until its spot check passes).
    let thenOn: unknown;
    if (process.argv.includes('--then-on')) {
      const ld = pass as unknown as LinkDiscovery;
      const prefix = {
        links: 'link-discovery',
        'shared-ids': 'shared-ids',
        'series-links': 'series-links',
        'rdb-series': 'rdb-series',
        'wrong-volume': 'wrong-volume',
        'bookmeter-links': 'bookmeter-listing',
        'bookmeter-more': 'bookmeter-more',
      }[which];
      const count = (sql: string) => (db.prepare(sql).get(lib) as { n: number }).n;
      const open = `SELECT COUNT(*) AS n FROM proposed_changes WHERE library_id = ? AND analysis_id LIKE '${prefix}:%' AND state IN ('proposed','queued')`;
      const emptyLook = ld.emptyLook();
      const was = { approved: ld.approvedRules?.(), open: count(open) };
      let refused: string | null = null;
      try {
        ld.setMode('on');
        for (let i = 0; i < 50 && (await ld.step()) === 'more'; i++);
      } catch (err) {
        refused = (err as Error).message;
      }
      thenOn = {
        emptyLook,
        refused,
        mode: ld.state().mode,
        phase: ld.state().progress.phase,
        approvedBefore: was.approved,
        approvedAfter: ld.approvedRules?.(),
        openBefore: was.open,
        openAfter: count(open),
        batches: (db.prepare('SELECT COUNT(*) AS n FROM batches').get() as { n: number }).n,
      };
    }
    fs.writeFileSync(
      out,
      JSON.stringify({
        card: which,
        library: lib,
        run: after.run,
        phase: after.phase,
        complete,
        thenOn,
        fetched,
        notFetched,
        notAsked,
        progress: which === 'bookmeter-more' ? after : undefined,
        groups: which === 'shared-ids' ? groupsOf(db, lib) : undefined,
        results,
      }),
    );
    if (allowed.size)
      say(
        `asked from this PC: ${JSON.stringify(fetched)}; not asked: ${JSON.stringify(notFetched)}`,
      );
    say(
      `${which} ${lib}: run ${after.run}, phase ${after.phase}, last step '${last}', ` +
        `${Math.round((Date.now() - t0) / 1000)} s; ${Object.keys(results).length} books with rows`,
    );
    if (which === 'bookmeter-more')
      say(`questions no model has answered (not sent here): ${JSON.stringify(notAsked)}`);
    if (!complete)
      say(
        `NOT COMPLETE: the card stopped at '${after.phase}' waiting for an answer nobody fetched. ` +
          'Books past that point are not measured; a comparison with this file proves nothing for them.',
      );
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

type Group = { outcome: string; how: string | null; why: string | null; holders: string[] };
function groupsOf(db: Database.Database, key: string): Record<string, Group> {
  const out: Record<string, Group> = {};
  for (const g of db
    .prepare(
      'SELECT key, value, outcome, how, why, holders_json FROM shared_ids_groups WHERE library_id = ?',
    )
    .all(key) as {
    key: string;
    value: string;
    outcome: string;
    how: string | null;
    why: string | null;
    holders_json: string;
  }[])
    out[`${g.key}=${g.value}`] = {
      outcome: g.outcome,
      how: g.how,
      why: g.why,
      holders: (JSON.parse(g.holders_json) as string[]).sort(),
    };
  return out;
}

/** The card's daily pass, as a new-arrivals run steps it, over the scope in runs of --chunk books. */
async function dailyRuns(
  db: Database.Database,
  queue: FetchQueue,
  allowed: Set<string>,
  pass: {
    forRun(run: number, uuids: string[], write: boolean): Promise<string | null>;
    step(): Promise<string>;
    noteRun?(uuids: string[]): number;
  },
  which: string,
  lib: string,
  out: string,
) {
  const scope = fs
    .readFileSync(path.resolve(need('scope')), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const size = Number(arg('chunk') ?? scope.length);
  const key = `${lib}#new`;
  const prefix =
    which === 'shared-ids'
      ? 'shared-ids'
      : which === 'links'
        ? 'link-discovery'
        : which === 'series-links'
          ? 'series-links'
          : which === 'rdb-series'
            ? 'rdb-series'
            : which === 'bookmeter-links'
              ? 'bookmeter-listing'
              : 'wrong-volume';
  // The card's own open Preview changes would hold the daily pass's (one open change per field
  // and book): the whole-library file is made first, then its open changes are withdrawn here.
  const dropped = db
    .prepare(
      `DELETE FROM proposed_changes WHERE stage = 4 AND library_id = ? AND state = 'proposed'
         AND batch_id IS NULL AND analysis_id LIKE ? AND analysis_id NOT LIKE ?`,
    )
    .run(lib, `${prefix}:%`, `${prefix}:new:%`).changes;
  say(`${dropped} open changes of the card's own run withdrawn on the copy`);
  const results: StepResults = {};
  const groups: Record<string, Group> = {};
  const t0 = Date.now();
  let complete = true;
  let runs = 0;
  for (let i = 0; i < scope.length; i += size) {
    const chunk = scope.slice(i, i + size);
    const runId = 900_000 + runs++;
    let waits = 0;
    // Bookmeter links: the run only hands its books over; the pass works in its own loop.
    const handed = which === 'bookmeter-links';
    if (handed) pass.noteRun!(chunk);
    for (;;) {
      const r = handed
        ? await pass.step().then((x) => (x === 'idle' ? null : x))
        : await pass.forRun(runId, chunk, false);
      if (r === null) break;
      if (r === 'more') {
        await new Promise((res) => setImmediate(res));
        continue;
      }
      if (allowed.size && (await pump(db, queue, allowed))) {
        waits = 0;
        continue;
      }
      if (++waits < 20) {
        await new Promise((res) => setTimeout(res, 250));
        continue;
      }
      say(`NOT COMPLETE: run ${runId} stopped: ${r}`);
      complete = false;
      break;
    }
    if (!complete) break;
    // What this run gave: its rows replace an earlier run's for the same book (a book listed
    // before is judged again with the next run).
    const mine = new Set<string>();
    if (handed) {
      const ph = (
        JSON.parse(
          (
            db
              .prepare('SELECT progress_json FROM bookmeter_listing_state WHERE library_id = ?')
              .get(key) as { progress_json: string }
          ).progress_json,
        ) as { phase?: string }
      ).phase;
      if (ph !== 'done') {
        say(`NOT COMPLETE: the daily pass stopped at '${ph}'`);
        complete = false;
        break;
      }
    }
    // The two P3 cards give rows to other books too (the whole library; an author's other
    // books): a scope book's rows are those of the run it was handed to.
    const widely = which === 'rdb-series' || which === 'bookmeter-links';
    const inChunk = new Set(chunk);
    const inScope = new Set(scope);
    for (const { u, row } of CARDS[which].rows(db, key)) {
      if (widely && inScope.has(u) && !inChunk.has(u)) continue;
      if (!mine.has(u)) results[u] = [];
      mine.add(u);
      results[u].push(row);
    }
    if (which === 'shared-ids') Object.assign(groups, groupsOf(db, key));
  }
  fs.writeFileSync(
    out,
    JSON.stringify({
      card: which,
      library: lib,
      daily: true,
      scope,
      runs,
      complete,
      fetched,
      notFetched,
      groups: which === 'shared-ids' ? groups : undefined,
      results,
    }),
  );
  say(
    `${which} ${lib} daily pass: ${scope.length} books in ${runs} runs, ${Math.round((Date.now() - t0) / 1000)} s; ` +
      `${Object.keys(results).length} books with rows; asked from this PC ${JSON.stringify(fetched)}, not asked ${JSON.stringify(notFetched)}`,
  );
}

/**
 * Ids on several books: a value's decision covers every book holding it, so the daily pass is
 * right when (1) each value it decided is decided the same by the whole-library run, with the
 * same holders, (2) every value of the whole-library run that a scope book holds is among them,
 * and (3) the removals of those values are the same rows.
 */
function compareShared(
  whole: { groups: Record<string, Group>; results: StepResults },
  scoped: { groups: Record<string, Group>; results: StepResults; scope: string[] },
): string[] {
  const diff: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const [k, g] of Object.entries(scoped.groups))
    if (!same(g, whole.groups[k]))
      diff.push(
        `value ${k}: daily ${JSON.stringify(g)} whole ${JSON.stringify(whole.groups[k] ?? null)}`,
      );
  const scope = new Set(scoped.scope);
  for (const [k, g] of Object.entries(whole.groups))
    if (g.holders.some((u) => scope.has(u)) && !scoped.groups[k])
      diff.push(`value ${k}: held by a scope book, the daily pass never decided it`);
  const rows = (r: StepResults) => {
    const m = new Map<string, unknown>();
    for (const [u, list] of Object.entries(r))
      for (const row of list as { key: string; value: string }[])
        m.set(`${u} ${row.key}=${row.value}`, row);
    return m;
  };
  const w = rows(whole.results);
  const s = rows(scoped.results);
  for (const [k, row] of s)
    if (!same(row, w.get(k)))
      diff.push(
        `removal ${k}: daily ${JSON.stringify(row)} whole ${JSON.stringify(w.get(k) ?? null)}`,
      );
  for (const [k] of w) {
    const value = k.slice(k.indexOf(' ') + 1);
    if (scoped.groups[value] && !s.has(k)) diff.push(`removal ${k}: in the whole-library run only`);
  }
  return diff;
}

function compare() {
  const load = (f: string) =>
    JSON.parse(fs.readFileSync(path.resolve(f), 'utf8')) as {
      card: string;
      complete: boolean;
      results: StepResults;
      groups?: Record<string, Group>;
      scope?: string[];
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
  const diff: unknown[] =
    whole.card === 'shared-ids' && scoped.scope
      ? compareShared(
          { groups: whole.groups ?? {}, results: whole.results },
          { groups: scoped.groups ?? {}, results: scoped.results, scope: scoped.scope },
        )
      : compareResults(whole.results, scoped.results, books ?? scoped.scope);
  // The two P3 cards' daily passes decide other books too (the whole library; an author's
  // other books) and propose only for their own: outside the scope `proposed` is left aside.
  const widely = whole.card === 'rdb-series' || whole.card === 'bookmeter-links';
  const bare = (rows: unknown): string =>
    JSON.stringify(
      ((rows as Record<string, unknown>[] | undefined) ?? []).map((r) => ({
        ...r,
        proposed: null,
      })),
    );
  // A per-book card's daily pass gives rows to its scope only.
  if (whole.card !== 'shared-ids' && scoped.scope) {
    const scope = new Set(scoped.scope);
    // A book an earlier daily run listed and never wrote is judged again with each run (by
    // design): its row must be the whole-library run's.
    for (const u of Object.keys(scoped.results))
      if (
        !scope.has(u) &&
        (widely
          ? bare(scoped.results[u]) !== bare(whole.results[u])
          : JSON.stringify(scoped.results[u]) !== JSON.stringify(whole.results[u]))
      )
        diff.push({ uuid: u, why: 'a row for a book outside the scope that differs' });
  }
  for (const d of diff.slice(0, 50)) say(typeof d === 'string' ? d : JSON.stringify(d));
  say(
    `${whole.card}: ${(books ?? scoped.scope) ? (books ?? scoped.scope)!.length : 'all'} books compared, ${diff.length} differ` +
      (whole.complete && scoped.complete ? '' : ' (a run was NOT COMPLETE: no proof)'),
  );
  if (diff.length > 0 || !whole.complete || !scoped.complete) process.exitCode = 1;
}

(process.argv[2] === 'compare' ? Promise.resolve().then(compare) : run()).catch((e) => {
  console.error(e);
  process.exit(1);
});
