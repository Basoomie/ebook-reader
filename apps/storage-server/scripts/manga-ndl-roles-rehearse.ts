/**
 * Rules 17 (docs/design/manga-ndl-roles.md section 6): the run the deploy causes, on a working copy
 * of a cleanup.db, per Calibre library: stage 4's one-time NDL pass and its lookups, then the AI
 * step deciding again (rules 17; no question is asked: the evidence is unchanged), the series step
 * and the gates. NDL Search is answered from the measurement's saved answers (one file per book
 * and query); a request the measurement never made is answered "gone" and counted. Reports every
 * book whose open stage-4 proposal of any field changed, before and after, and the gates. Writes
 * only the working copy.
 *
 *   npx tsx scripts/manga-ndl-roles-rehearse.ts --db <cleanup.db copy> --work <dir>
 *     --main <ttsu.db copy> --metadata <libraryId>=<metadata.db copy> [...]
 *     --dbdir <dir with cleanup/reference-sample> --library <id>[,<id>]
 *     --ndl <dir of <lib8>-<calibre id>-<isbn|title|title2>.xml> --cands <cands.json>
 *     [--reuse] [--no-ndl] [--out report.json]
 *
 * --no-ndl: every NDL request answered "gone" (the rule never fires): the same run without the
 * rule, for the difference that is the rule's alone (the rest is this copy's surroundings: covers
 * not on this PC, a Calibre snapshot taken at another time).
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { brotliCompressSync } from 'zlib';
import { SNAPSHOT_DIRNAME } from '../src/calibre/indexer';
import { gateParts } from '../src/cleanup/gate-parts';
import { getSettings } from '../src/cleanup/settings';
import { getStage } from '../src/cleanup/stages';
import { scoreAiGate } from '../src/cleanup/stage4/ai-gate';
import { Stage4Ai } from '../src/cleanup/stage4/ai-step';
import { Stage4Analysis, type Stage4Progress } from '../src/cleanup/stage4/analysis';
import { FetchQueue } from '../src/cleanup/stage4/queue';
import { cleanupAi, migrateWorkingCopy, readAiSeed } from './lib/cleanup-ai';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const args = (n: string) =>
  process.argv.flatMap((a, i) => (a === `--${n}` ? [process.argv[i + 1]] : []));
const log = (m: string) => console.log(`${new Date().toLocaleTimeString()} ${m}`);

type Row = { lib: string; uuid: string; field: string; cls: string; new_json: string | null };
/** Every open stage-4 proposal, by library|uuid|field. */
function openProposals(db: Database.Database, lib: string): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const r of db
    .prepare(
      `SELECT library_id AS lib, calibre_uuid AS uuid, field, class AS cls, new_json FROM proposed_changes
       WHERE stage = 4 AND library_id = ? AND state = 'proposed'`,
    )
    .iterate(lib) as Iterable<Row>)
    out.set(`${r.lib}|${r.uuid}|${r.field}`, r);
  return out;
}
function counts(db: Database.Database, lib: string) {
  return db
    .prepare(
      `SELECT field, class, COUNT(*) AS n FROM proposed_changes
       WHERE stage = 4 AND library_id = ? AND state = 'proposed' GROUP BY 1, 2 ORDER BY 1, 2`,
    )
    .all(lib);
}

async function main() {
  const work = arg('work')!;
  fs.mkdirSync(work, { recursive: true });
  const file = path.join(work, 'cleanup.db');
  const reuse = process.argv.includes('--reuse');
  if (!reuse) {
    for (const x of [file, file + '-wal', file + '-shm']) fs.rmSync(x, { force: true });
    fs.copyFileSync(arg('db')!, file);
  }
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  const main = new Database(arg('main')!, { readonly: true, fileMustExist: true });
  const seed = readAiSeed(db, main, null);
  migrateWorkingCopy(db);
  const { runner } = cleanupAi(db, { seed, log });

  // The measurement's NDL answers, by library|uuid -> calibre id.
  const ndlDir = arg('ndl')!;
  const noNdl = process.argv.includes('--no-ndl');
  const cands = JSON.parse(fs.readFileSync(arg('cands')!, 'utf8')) as {
    lib: string;
    uuid: string;
    id: number;
  }[];
  const idOf = new Map(cands.map((c) => [`${c.lib}|${c.uuid}`, c.id]));
  const fetchCache = path.join(work, 'fetchcache');
  fs.mkdirSync(fetchCache, { recursive: true });
  const queue = new FetchQueue(db, fetchCache, () => getSettings(db).fetch, log);
  // NDL Search rows the live server answered (the shared-ids pass) point into its cache: asked
  // again here, from the measurement's answers.
  db.prepare(
    `UPDATE fetch_requests SET state = 'queued', cache_file = NULL WHERE site = 'ndlsearch'`,
  ).run();
  const ndlStats = { answered: 0, notMeasured: [] as string[] };
  /** Answers the waiting NDL Search requests from the measurement's files. */
  const answerNdl = () => {
    const rows = db
      .prepare(
        `SELECT f.id, f.key, w.library_id AS lib, w.calibre_uuid AS uuid, w.step
         FROM fetch_requests f JOIN fetch_waiters w ON w.request_id = f.id
         WHERE f.site = 'ndlsearch' AND f.state = 'queued'`,
      )
      .all() as { id: number; key: string; lib: string; uuid: string; step: string }[];
    const now = Date.now();
    for (const r of rows) {
      const id = idOf.get(`${r.lib}|${r.uuid}`);
      const via = r.step.slice(4);
      const src = id ? path.join(ndlDir, `${r.lib.slice(0, 8)}-${id}-${via}.xml`) : null;
      if (!noNdl && src && fs.existsSync(src)) {
        const rel = queue.cacheFile('ndlsearch', r.key);
        fs.mkdirSync(path.dirname(path.join(fetchCache, rel)), { recursive: true });
        fs.writeFileSync(path.join(fetchCache, rel), brotliCompressSync(fs.readFileSync(src)));
        db.prepare(
          `UPDATE fetch_requests SET state = 'done', status = 200, cache_file = ?, finished_at = ?, updated_at = ? WHERE id = ?`,
        ).run(rel, now, now, r.id);
        ndlStats.answered++;
      } else {
        db.prepare(
          `UPDATE fetch_requests SET state = 'gone', status = 404, outcome = 'rehearsal: not measured', finished_at = ?, updated_at = ? WHERE id = ?`,
        ).run(now, now, r.id);
        ndlStats.notMeasured.push(`${r.lib.slice(0, 8)} ${r.uuid} ${via} ${r.key}`);
      }
      db.prepare(`UPDATE fetch_waiters SET ready = 1 WHERE request_id = ?`).run(r.id);
    }
    return rows.length;
  };

  const cacheDir = path.join(work, 'cache');
  const metadata = new Map(
    args('metadata').map((m) => [m.slice(0, m.indexOf('=')), m.slice(m.indexOf('=') + 1)]),
  );
  const libs = arg('library')!.split(',');
  const report: Record<string, unknown> = { libraries: {} };
  const t0 = Date.now();
  const parts: {
    lib: string;
    analysis: Stage4Analysis;
    ai: Stage4Ai;
    before: Map<string, Row>;
    beforeCounts: unknown;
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
      before: openProposals(db, lib),
      beforeCounts: counts(db, lib),
    });
  }

  // Stage 4's analysis: the one-time NDL pass, then its lookups.
  for (const { lib, analysis } of parts) {
    let still = 0;
    let lastWaiting = -1;
    for (;;) {
      const done = await analysis.step(() => false);
      answerNdl();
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
          const queued = db
            .prepare(`SELECT id, site, key FROM fetch_requests WHERE state IN ('queued', 'leased')`)
            .all() as { id: number; site: string; key: string }[];
          if (!queued.length) {
            log(`${lib}: lookups: nothing moves and nothing is queued: stopping`);
            report.stoppedAt = `${lib} lookups`;
            break;
          }
          log(`${lib}: ${queued.length} other requests taken as given up`);
          const now = Date.now();
          const gone = db.prepare(
            `UPDATE fetch_requests SET state = 'gone', status = 404, outcome = 'rehearsal: not in the cache', finished_at = ?, updated_at = ? WHERE id = ?`,
          );
          for (const q of queued) gone.run(now, now, q.id);
          db.prepare(
            `UPDATE fetch_waiters SET ready = 1 WHERE request_id IN (${queued.map((q) => q.id).join(',')})`,
          ).run();
          if (!report.otherGivenUp) report.otherGivenUp = [] as string[];
          (report.otherGivenUp as string[]).push(...queued.map((q) => `${q.site} ${q.key}`));
          still = 0;
        }
      }
      lastWaiting = waiting;
    }
    const p = analysis.progress() as Stage4Progress;
    log(`${lib}: stage 4 analysis done, NDL pass ${JSON.stringify(p.ndlRoles)}`);
    (report.libraries as Record<string, unknown>)[lib] = { ndlRoles: p.ndlRoles };
  }
  report.ndl = { answered: ndlStats.answered, notMeasured: ndlStats.notMeasured };

  // The AI step: decides again from the stored answers; no question may be asked.
  for (const { lib, ai } of parts) {
    for (;;) {
      const phase = ai.progress()?.phase ?? 'none';
      const r = await ai.step(() => false);
      const a = ai.progress();
      if (!a) {
        log(`${lib}: the AI step has no progress: stopping`);
        report.stoppedAt = `${lib} ai`;
        break;
      }
      if (a.phase !== phase) log(`${lib}: AI ${phase} -> ${a.phase}`);
      if (r === 'done' && a.phase === 'done') break;
      if (r === 'wait') {
        const q = db
          .prepare(
            `SELECT COUNT(*) AS n FROM ai_requests WHERE stage = 'calibre4' AND state IN ('queued', 'sent')`,
          )
          .get() as { n: number };
        log(
          `${lib}: the AI step waits in ${a.phase} with ${q.n} questions: stopping (none may be asked)`,
        );
        report.stoppedAt = `${lib} ai ${a.phase} (${q.n} questions)`;
        break;
      }
    }
  }

  // Every book whose open stage-4 proposal of any field changed.
  const changed: Record<string, unknown>[] = [];
  for (const { lib, before, beforeCounts } of parts) {
    const after = openProposals(db, lib);
    const keys = new Set([...before.keys(), ...after.keys()]);
    const byBook = new Map<string, Record<string, unknown>>();
    for (const k of keys) {
      const b = before.get(k);
      const a = after.get(k);
      if (b && a && b.cls === a.cls && b.new_json === a.new_json) continue;
      const [l, uuid, field] = k.split('|');
      const e = byBook.get(`${l}|${uuid}`) ?? {
        lib: l,
        uuid,
        fields: {} as Record<string, unknown>,
      };
      (e.fields as Record<string, unknown>)[field] = {
        before: b ? { class: b.cls, new: JSON.parse(b.new_json ?? 'null') } : null,
        after: a ? { class: a.cls, new: JSON.parse(a.new_json ?? 'null') } : null,
      };
      byBook.set(`${l}|${uuid}`, e);
    }
    changed.push(...byBook.values());
    const L = (report.libraries as Record<string, Record<string, unknown>>)[lib];
    L.before = beforeCounts;
    L.after = counts(db, lib);
    L.changedBooks = byBook.size;
    L.gate4rules = (getStage(db, lib, 4).precision as { gate?: unknown }).gate;
    L.pauses = db
      .prepare(
        `SELECT stage, library_id, field, reason, detail FROM stage_field_pauses WHERE stage = 4 AND library_id IN (?, '')`,
      )
      .all(lib);
  }
  report.changed = changed;
  report.gate4ai = (() => {
    const books = gateParts<Parameters<typeof scoreAiGate>[0]>(db, 4, 'ai').flatMap((p) => p.data);
    const g = scoreAiGate(books);
    const brief = (x: typeof g.all) =>
      Object.fromEntries(
        Object.entries(x.fields).map(([f, s]) => [
          f,
          { auto: s.auto, autoRight: s.autoRight, autoPercent: s.autoPercent, wrong: s.wrong },
        ]),
      );
    return { books: g.books, text: brief(g.text), manga: brief(g.manga) };
  })();
  report.minutes = (Date.now() - t0) / 60000;
  fs.writeFileSync(arg('out') ?? path.join(work, 'report.json'), JSON.stringify(report, null, 1));
  log(`done in ${report.minutes} min: ${changed.length} books changed`);
}

void main();
