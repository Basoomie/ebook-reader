import type Database from 'better-sqlite3';
import { ARRIVAL_ANALYSIS_PREFIX } from '../stage4/analysis';

/**
 * What one daily run did, step by step, for the page (the cleanup pages' redesign, the user,
 * 2026-12-26: "Yes, send them"). Reading only: every number here is one the run or its cards
 * already stored; nothing is decided, written or changed by asking.
 *
 * Asked once per run by the page (and slowly while a run works), never on the page's poll: the
 * replaced-books count reads every replacement of the library.
 */
export interface RunDetail {
  id: number;
  libraryId: string | null;
  state: string;
  /** Work time per step in ms, waits for the disk left out (RunProgress.times). */
  times: Record<string, number>;
  /** Each step's own count as the run kept it (RunProgress.counts). */
  counts: Record<string, { done: number; total: number; bytesTotal?: number }>;
  /** Copies removed by the run's stage 1 and stage 3 (their applied removals). */
  removed: { s1: number; s3: number };
  /** Replaced books of this run: given the old copy's values, nothing to give, or gone. */
  inherited: { proposed: number; nothing: number; gone: number };
  /** The manga move of this run (null: the step did not run). */
  move: { tagged: number; auto: number; held: number; moved: number; note: string | null } | null;
  /** What each id and link card listed or wrote for this run's books, in this library. */
  ids: Record<string, { listed: number; written: number }>;
  /** The run's files so far, by outcome (the files this run was the first to see). */
  outcomes: Record<string, number>;
  /** Questions this run left for the user. */
  newReview: number;
}

/** The cards whose daily changes are stored under `<prefix>new:<run>` (stage 4's table). */
export const RUN_ID_CARDS: Record<string, string> = {
  wv: 'wrong-volume:new:',
  sid: 'shared-ids:new:',
  links: 'link-discovery:new:',
  sl: 'series-links:new:',
  rdb: 'rdb-series:new:',
  bl: 'bookmeter-listing:new:',
  bm: 'bookmeter-more:new:',
};

function parse<T>(text: string | null, otherwise: T): T {
  if (!text) return otherwise;
  try {
    return (JSON.parse(text) as T | null) ?? otherwise;
  } catch {
    return otherwise;
  }
}

export function runDetail(db: Database.Database, runId: number): RunDetail | null {
  const row = db
    .prepare(
      `SELECT id, library_id, state,
         json_extract(progress_json, '$.times') AS times,
         json_extract(progress_json, '$.counts') AS counts,
         json_extract(progress_json, '$.move') AS move
       FROM calibre_arrival_runs WHERE id = ?`,
    )
    .get(runId) as
    | {
        id: number;
        library_id: string | null;
        state: string;
        times: string | null;
        counts: string | null;
        move: string | null;
      }
    | undefined;
  if (!row) return null;
  const lib = row.library_id ?? '';
  const analysis = `${ARRIVAL_ANALYSIS_PREFIX}${runId}`;

  const removed = { s1: 0, s3: 0 };
  for (const r of db
    .prepare(
      `SELECT stage, SUM(n) AS n FROM proposal_counts
       WHERE library_id = ? AND stage IN (1, 3) AND analysis_id = ? AND field = 'book'
         AND state = 'applied' GROUP BY stage`,
    )
    .all(lib, analysis) as { stage: number; n: number }[])
    removed[r.stage === 1 ? 's1' : 's3'] = r.n;

  const inherited = { proposed: 0, nothing: 0, gone: 0 };
  for (const r of db
    .prepare(
      `SELECT i.state, COUNT(*) AS n FROM calibre_inherits i
       JOIN proposed_changes p ON p.id = i.removal_change_id
       WHERE i.library_id = ? AND p.analysis_id = ? GROUP BY i.state`,
    )
    .all(lib, analysis) as { state: keyof typeof inherited; n: number }[])
    inherited[r.state] = r.n;

  const ids: RunDetail['ids'] = {};
  const idCounts = db.prepare(
    `SELECT state, SUM(n) AS n FROM proposal_counts
     WHERE library_id = ? AND stage = 4 AND analysis_id = ?
       AND state IN ('proposed', 'queued', 'applied') GROUP BY state`,
  );
  for (const [card, prefix] of Object.entries(RUN_ID_CARDS)) {
    const c = { listed: 0, written: 0 };
    for (const r of idCounts.all(lib, `${prefix}${runId}`) as { state: string; n: number }[])
      if (r.state === 'applied') c.written += r.n;
      else c.listed += r.n;
    ids[card] = c;
  }

  const outcomes: Record<string, number> = {};
  for (const r of db
    .prepare(
      `SELECT outcome, COUNT(*) AS n FROM calibre_arrival_files INDEXED BY calibre_arrival_files_run
       WHERE run_id = ? AND gone_at IS NULL GROUP BY outcome`,
    )
    .all(runId) as { outcome: string; n: number }[])
    outcomes[r.outcome] = r.n;
  const newReview = (
    db.prepare('SELECT COUNT(*) AS n FROM calibre_arrival_reviews WHERE run_id = ?').get(runId) as {
      n: number;
    }
  ).n;

  const m = parse<{
    tagged?: number;
    auto?: number;
    held?: Record<string, number>;
    moved?: number;
    note?: string | null;
  } | null>(row.move, null);
  const counts: RunDetail['counts'] = {};
  for (const [phase, c] of Object.entries(
    parse<Record<string, { done?: number; total?: number; bytesTotal?: number }>>(row.counts, {}),
  ))
    counts[phase] = {
      done: c.done ?? 0,
      total: c.total ?? 0,
      ...(c.bytesTotal ? { bytesTotal: c.bytesTotal } : {}),
    };
  return {
    id: row.id,
    libraryId: row.library_id,
    state: row.state,
    times: parse<Record<string, number>>(row.times, {}),
    counts,
    removed,
    inherited,
    move: m
      ? {
          tagged: m.tagged ?? 0,
          auto: m.auto ?? 0,
          held: Object.values(m.held ?? {}).reduce((a, b) => a + b, 0),
          moved: m.moved ?? 0,
          note: m.note ?? null,
        }
      : null,
    ids,
    outcomes,
    newReview,
  };
}
