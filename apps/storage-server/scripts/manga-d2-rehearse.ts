/**
 * Manga D2 stop 2: the run a deploy of the D2 fixes causes, per Calibre library, on a working
 * copy of the live cleanup.db (memory full-rehearsal-before-deploy): stage 4's one-time passes
 * and lookups (answered from the fetch cache; a request it can't answer is counted), the final
 * pass, the AI step (the real models only with --ai-key-dir and --limit; without them the
 * questions the changed evidence needs are counted and priced from the copy's own answers, and
 * the run stops there), then stage 5. Reports every library's proposals by field and class
 * before and after, the gates of both groups, the repick's counts and the requests the cache
 * could not answer. Writes only the working copy.
 *
 *   npx ts-node --transpile-only scripts/manga-d2-rehearse.ts --db <cleanup.db copy>
 *     --work <dir> --main <ttsu.db copy> --metadata <libraryId>=<metadata.db copy> [...]
 *     --fetchcache <dir holding fetch/> --dbdir <DB_DIR with cleanup/reference-sample>
 *     --library <id>[,<id>] [--ai-key-dir <dir>] [--limit <usd>] [--reuse] [--out report.json]
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { SNAPSHOT_DIRNAME } from '../src/calibre/indexer';
import { gateParts } from '../src/cleanup/gate-parts';
import { getSettings } from '../src/cleanup/settings';
import { getStage, setStageMode, updateStage } from '../src/cleanup/stages';
import { scoreAiGate } from '../src/cleanup/stage4/ai-gate';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { Stage5 } from '../src/cleanup/stage5/step';
import { cleanupAi, migrateWorkingCopy, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const args = (n: string) =>
  process.argv.flatMap((a, i) => (a === `--${n}` ? [process.argv[i + 1]] : []));
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function proposals(db: Database.Database, lib: string, stage: number) {
  return db
    .prepare(
      `SELECT field, class, COUNT(*) AS n FROM proposed_changes
       WHERE stage = ? AND library_id = ? AND state = 'proposed' GROUP BY 1, 2 ORDER BY 1, 2`,
    )
    .all(stage, lib);
}

/** The questions waiting for an answer, priced at the copy's own mean cost per answer. */
function questions(db: Database.Database, stage: string) {
  const rows = db
    .prepare(
      `SELECT model, COUNT(*) AS n FROM ai_requests WHERE stage = ? AND state IN ('queued', 'sent')
       GROUP BY model`,
    )
    .all(stage) as { model: string; n: number }[];
  return rows.map((r) => {
    const m = db
      .prepare(
        `SELECT AVG(cost_usd) AS c FROM ai_requests WHERE stage = ? AND model = ? AND state = 'answered'
           AND cost_usd IS NOT NULL`,
      )
      .get(stage, r.model) as { c: number | null };
    return { ...r, meanUsd: m.c, estimateUsd: m.c === null ? null : m.c * r.n };
  });
}

async function main() {
  const work = arg('work')!;
  fs.mkdirSync(work, { recursive: true });
  const file = path.join(work, 'cleanup.db');
  const reuse = process.argv.includes('--reuse');
  if (!reuse) {
    // One working copy, overwritten for each try.
    for (const x of [file, file + '-wal', file + '-shm']) fs.rmSync(x, { force: true });
    fs.copyFileSync(arg('db')!, file);
  }
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  const main = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, arg('ai-key-dir') ?? null);
  migrateWorkingCopy(db);
  // --answers-from <earlier working copy>: the answers an earlier run of this tool paid for, put
  // into this copy (questions with the same evidence are then never asked again).
  const from = arg('answers-from');
  if (from) {
    const cols = (db.prepare(`PRAGMA table_info(ai_requests)`).all() as { name: string }[])
      .map((c) => c.name)
      .join(', ');
    const maxId = (db.prepare(`SELECT MAX(id) AS m FROM ai_requests`).get() as { m: number }).m;
    db.prepare(`ATTACH DATABASE ? AS prev`).run(from);
    const n = db.transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO ai_batches SELECT * FROM prev.ai_batches`).run();
      return db
        .prepare(
          `INSERT OR IGNORE INTO ai_requests (${cols}) SELECT ${cols} FROM prev.ai_requests WHERE id > ?`,
        )
        .run(maxId).changes;
    })();
    db.prepare(`DETACH DATABASE prev`).run();
    log(`answers from ${from}: ${n} questions put in`);
  }
  const paid = !!arg('ai-key-dir') && !!arg('limit');
  log(
    `keys: anthropic ${seed.keys.anthropicApiKey ? 'set' : 'none'}, openai ${seed.keys.openaiApiKey ? 'set' : 'none'}; models ${paid ? `asked, limit $${arg('limit')}` : 'not asked'}`,
  );
  const { core, runner } = cleanupAi(db, { seed, log });
  // The limit is the month's: this month's spending so far (the copy's ledger) plus the cap.
  const spentBefore = core.room().spentUsd;
  core.updateSettings({ spendLimitUsd: paid ? spentBefore + Number(arg('limit')) : null });
  log(`this month so far $${spentBefore.toFixed(2)}; cap $${arg('limit') ?? 0}`);
  const cacheDir = path.join(work, 'cache');
  const metadata = new Map(
    args('metadata').map((m) => [m.slice(0, m.indexOf('=')), m.slice(m.indexOf('=') + 1)]),
  );
  const libs = arg('library')!.split(',');
  const queue = new FetchQueue(db, arg('fetchcache')!, () => getSettings(db).fetch, log);
  const report: Record<string, unknown> = { libraries: {} };
  const t0 = Date.now();
  const parts: {
    lib: string;
    analysis: Stage4Analysis;
    ai: Stage4Ai;
    before: unknown;
  }[] = [];
  for (const lib of libs) {
    const snap = path.join(cacheDir, SNAPSHOT_DIRNAME, `${lib}.db`);
    fs.mkdirSync(path.dirname(snap), { recursive: true });
    if (!reuse || !fs.existsSync(snap)) fs.copyFileSync(metadata.get(lib)!, snap);
    const analysis = new Stage4Analysis({
      cleanup: db,
      libraryId: lib,
      main,
      calibreDir: work,
      cacheDir,
      dbDir: arg('dbdir') ?? null,
      queue,
      log,
    });
    const ai = new Stage4Ai({ db, libraryId: lib, runner, analysis, log });
    parts.push({
      lib,
      analysis,
      ai,
      before: { stage4: proposals(db, lib, 4), stage5: proposals(db, lib, 5) },
    });
  }

  // --redo4 <library,...>: the AI step builds its evidence again (as after an evidence-build
  // bump: answers kept, only changed evidence asked) and decides again, with this code.
  for (const lib of (arg('redo4') ?? '').split(',').filter(Boolean)) {
    const p = getStage(db, lib, 4).progress as Record<string, unknown> & {
      ai?: Record<string, unknown>;
    };
    if (p.ai) {
      p.ai.evidenceBuild = 0;
      updateStage(db, lib, 4, { progress: p });
      log(`${lib}: stage 4's AI step set to build its evidence again (--redo4)`);
    }
  }
  // Stage 4: the analysis of every library, then the AI step of every library.
  const givenUp: string[] = [];
  for (const { lib, analysis } of parts) {
    let lastWaiting = -1;
    let still = 0;
    for (;;) {
      const done = await analysis.step(() => false);
      if (done) break;
      const p = analysis.progress()!;
      const waiting = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM stage4_books WHERE library_id = ? AND state IN ('waiting', 'read', 'ready')`,
          )
          .get(lib) as { n: number }
      ).n;
      if (p.phase === 'lookups') {
        still = waiting === lastWaiting ? still + 1 : 0;
        if (still > 200) {
          // Requests the cache can't answer (no fetcher runs here): taken as given up, counted.
          const queued = db
            .prepare(`SELECT id, site, key FROM fetch_requests WHERE state IN ('queued', 'leased')`)
            .all() as { id: number; site: string; key: string }[];
          if (!queued.length) {
            log(`${lib}: lookups: nothing moves and nothing is queued: stopping`);
            report.stoppedAt = `${lib} lookups`;
            break;
          }
          givenUp.push(...queued.map((q) => `${q.site} ${q.key}`));
          log(`${lib}: ${queued.length} requests the cache can't answer taken as given up`);
          const now = Date.now();
          const gone = db.prepare(
            `UPDATE fetch_requests SET state = 'gone', status = 404, outcome = 'rehearsal: not in the cache', finished_at = ?, updated_at = ? WHERE id = ?`,
          );
          for (const q of queued) gone.run(now, now, q.id);
          db.prepare(
            `UPDATE fetch_waiters SET ready = 1 WHERE request_id IN (${queued.map((q) => q.id).join(',')})`,
          ).run();
          still = 0;
        }
        if (still > 150) {
          const stuck = db
            .prepare(
              `UPDATE author_readings SET state = 'none', updated_at = ? WHERE state = 'asked'
               AND request_id IN (SELECT id FROM fetch_requests WHERE state = 'gone')`,
            )
            .run(Date.now()).changes;
          if (stuck) {
            givenUp.push(`author readings taken as none: ${stuck}`);
            still = 0;
          }
        }
      }
      lastWaiting = waiting;
    }
    const p = analysis.progress() as Stage4Progress & { repick?: unknown };
    log(`${lib}: stage 4 analysis done (${((Date.now() - t0) / 60000).toFixed(1)} min)`);
    (report.libraries as Record<string, unknown>)[lib] = { repick: p.repick };
  }
  report.givenUp = { count: givenUp.length, sample: givenUp.slice(0, 200) };

  // The libraries' AI checks in turns (one library's batches never hold the other's questions).
  let stopped = false;
  const done4 = new Set<string>();
  let lastLog = 0;
  while (!stopped && done4.size < parts.length) {
    let allWait = true;
    for (const { lib, ai } of parts) {
      if (done4.has(lib) || stopped) continue;
      const phase = ai.progress()?.phase ?? 'none';
      const r = await ai.step(() => false);
      const a = ai.progress();
      if (!a) {
        log(`${lib}: the AI step has no progress (the analysis is not done): stopping`);
        stopped = true;
        break;
      }
      if (a.phase !== phase) log(`${lib}: AI ${phase} -> ${a.phase}`);
      if (r === 'done' && a.phase === 'done') {
        done4.add(lib);
        continue;
      }
      if (r !== 'wait') {
        allWait = false;
        continue;
      }
      if (!paid && a.phase === 'models') {
        log(`${lib}: the models are not asked here: counting the questions`);
        stopped = true;
        break;
      }
      const st = getStage(db, lib, 4);
      if (st.pauseReason) {
        log(`${lib}: paused: ${st.pauseReason} ${st.pauseDetail ?? ''}`);
        stopped = true;
        break;
      }
    }
    if (allWait && !stopped && done4.size < parts.length) {
      if (Date.now() - lastLog > 300_000) {
        lastLog = Date.now();
        log(
          `waiting for answers: ${JSON.stringify(questions(db, 'calibre4').map((q) => [q.model, q.n]))}, spent $${(core.room().spentUsd - spentBefore).toFixed(2)}`,
        );
      }
      await sleep(20_000);
    }
  }
  report.questions4 = questions(db, 'calibre4');

  if (!stopped) {
    // Stage 5 of the libraries in turns, as stage 4's AI check.
    const s5s = parts.map(({ lib, analysis, ai }) => {
      setStageMode(db, lib, 5, 'analyse');
      const s5 = new Stage5({
        db,
        libraryId: lib,
        runner,
        analysis,
        stage4Ai: ai,
        dbDir: arg('dbdir') ?? null,
        log,
      });
      // A stage 5 that failed before is started again, as its card's "Run the analysis again"
      // does (a failed stage 5 never starts by itself).
      const err = s5.progress()?.error;
      if (err) {
        log(`${lib}: stage 5 had failed (${err}): started again`);
        s5.restart(lib);
      } else if ((arg('restart5') ?? '').split(',').includes(lib)) {
        // A stage 5 decided by older code on this copy, started again (--restart5 <library>).
        log(`${lib}: stage 5 started again (--restart5)`);
        s5.restart(lib);
      }
      return { lib, s5 };
    });
    const done5 = new Set<string>();
    while (!stopped && done5.size < s5s.length) {
      let allWait = true;
      for (const { lib, s5 } of s5s) {
        if (done5.has(lib)) continue;
        const p = s5.progress();
        if (p && p.phase === 'done' && !s5.needsWork(lib)) {
          done5.add(lib);
          const libs5 = report.libraries as Record<string, Record<string, unknown>>;
          libs5[lib].stage5Gate = p.gate;
          libs5[lib].stage5Counts = p.counts;
          log(`${lib}: stage 5 done`);
          continue;
        }
        const r = await s5.step(lib, () => false);
        if (r !== 'wait') {
          allWait = false;
          continue;
        }
        if (!paid && s5.progress()?.phase === 'models') {
          log(`${lib}: stage 5's models are not asked here: counting the questions`);
          stopped = true;
          break;
        }
      }
      if (allWait && !stopped) await sleep(5000);
    }
  }
  report.questions5 = questions(db, 'calibre5');

  // The gates as they stand over every library's part (the last library's step saw them all).
  const ruleParts = gateParts(db, 4, 'rules');
  report.gate4ai = (() => {
    const books = gateParts<Parameters<typeof scoreAiGate>[0]>(db, 4, 'ai').flatMap((p) => p.data);
    const g = scoreAiGate(books);
    const brief = (x: typeof g.all) =>
      Object.fromEntries(
        Object.entries(x.fields).map(([f, s]) => [
          f,
          { auto: s.auto, autoPercent: s.autoPercent, allPercent: s.allPercent, wrong: s.wrong },
        ]),
      );
    return {
      books: g.books,
      text: brief(g.text),
      manga: brief(g.manga),
      the600: brief(g.the600),
      checkD: brief(g.checkD),
      mangaBooks: g.manga.books,
    };
  })();
  report.ruleParts = ruleParts.map((p) => ({
    libraryId: p.libraryId,
    books: (p.data as unknown[]).length,
  }));
  for (const { lib, before } of parts) {
    const L = (report.libraries as Record<string, Record<string, unknown>>)[lib];
    L.before = before;
    L.after = { stage4: proposals(db, lib, 4), stage5: proposals(db, lib, 5) };
    L.gate4rules = (getStage(db, lib, 4).precision as { gate?: unknown }).gate;
    L.pauses = db
      .prepare(
        `SELECT stage, library_id, field, reason, detail FROM stage_field_pauses WHERE library_id IN (?, '')`,
      )
      .all(lib);
  }
  report.spentUsd = core.room().spentUsd - spentBefore;
  report.minutes = (Date.now() - t0) / 60000;
  fs.writeFileSync(arg('out') ?? path.join(work, 'report.json'), JSON.stringify(report, null, 1));
  log(`done in ${report.minutes} min`);
}

void main();
