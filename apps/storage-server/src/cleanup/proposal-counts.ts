/**
 * Counts of proposals and of new arrivals' files, read from the tables cleanup.db 49's triggers
 * keep (proposal_counts, arrival_file_counts) instead of counting the rows on every page poll
 * (the server's stalls, part 3, 2026-11-30: 1-2 s a call on the loaded NAS). The same numbers as
 * COUNT(*) over the rows, kept up to date by every insert, update and delete.
 */
import type Database from 'better-sqlite3';
import { CURRENT_PROPOSALS_SQL } from './stages';

const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');

export interface ProposalCountQuery {
  library: string;
  stage: number;
  /** The analysis (proposals without one are never counted). */
  analysis: string;
  fields: readonly string[];
  states: readonly string[];
  /** Only this class (auto or review). */
  cls?: string;
}

/** How many proposals match: COUNT(*) WHERE stage, library_id, analysis_id, state IN, field IN. */
export function proposalCount(db: Database.Database, q: ProposalCountQuery): number {
  if (!q.analysis || q.fields.length === 0 || q.states.length === 0) return 0;
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(n), 0) AS n FROM proposal_counts
       WHERE library_id = ? AND stage = ? AND analysis_id = ?
         AND state IN (${marks(q.states.length)}) AND field IN (${marks(q.fields.length)})
         ${q.cls ? 'AND class = ?' : ''}`,
    )
    .get(q.library, q.stage, q.analysis, ...q.states, ...q.fields, ...(q.cls ? [q.cls] : [])) as {
    n: number;
  };
  return r.n;
}

/** The same, one count per state (every state asked for is in the answer, 0 when none). */
export function proposalCountsByState(
  db: Database.Database,
  q: Omit<ProposalCountQuery, 'cls'>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of q.states) out[s] = 0;
  if (!q.analysis || q.fields.length === 0 || q.states.length === 0) return out;
  for (const r of db
    .prepare(
      `SELECT state, SUM(n) AS n FROM proposal_counts
       WHERE library_id = ? AND stage = ? AND analysis_id = ?
         AND state IN (${marks(q.states.length)}) AND field IN (${marks(q.fields.length)})
       GROUP BY state`,
    )
    .all(q.library, q.stage, q.analysis, ...q.states, ...q.fields) as {
    state: string;
    n: number;
  }[])
    out[r.state] = r.n;
  return out;
}

/** A pair's file counts on the new-arrivals card (arrivals/views.ts), from arrival_file_counts. */
export function arrivalPairCounts(
  db: Database.Database,
  pairKey: string,
): { wouldAdd: number; added: number; waiting: number; notImported: number } {
  const n = (where: string) =>
    (
      db
        .prepare(
          `SELECT COALESCE(SUM(n), 0) AS n FROM arrival_file_counts
           WHERE pair_key = ? AND gone = 0 AND ${where}`,
        )
        .get(pairKey) as { n: number }
    ).n;
  return {
    // Compared books only, not a better copy already added.
    wouldAdd: n(
      `outcome IN ('new', 'better') AND compared = 1 AND NOT (outcome = 'better' AND added_as = 1)`,
    ),
    added: n(`outcome IN ('added', 'better') AND (outcome = 'added' OR added_as = 1)`),
    waiting: n(`outcome IN ('pending', 'waiting') AND kind IN ('epub', 'archive', 'volume')`),
    notImported: n(`outcome IN ('not_imported', 'unreadable')`),
  };
}

/**
 * Stage 2's counts per field, class and state: the current analysis plus everything queued,
 * applied, undone, kept or decided, exactly as counting those rows (`(CURRENT_PROPOSALS_SQL OR
 * decided_by IS NOT NULL) GROUP BY field, class, state`). The current proposals come from
 * proposal_counts; the decided ones outside them (none live, 2026-11-30) are counted from their
 * rows. Counting every stage-2 proposal took 0.13-0.2 s on the NAS, 1.4 s under load, on each
 * look at /cleanup (the server's stalls, part 4). An analysis_id NULL is '' in proposal_counts
 * and never the current one.
 */
export function stage2CountsOf(
  db: Database.Database,
  library: string,
  analysis: string | null,
): { field: string; class: string; state: string; n: number }[] {
  return db
    .prepare(
      `SELECT field, class, state, SUM(n) AS n FROM (
         SELECT field, class, state, n FROM proposal_counts WHERE stage = 2 AND library_id = ?
           AND ${CURRENT_PROPOSALS_SQL}
         UNION ALL
         SELECT field, class, state, COUNT(*) AS n FROM proposed_changes
         WHERE stage = 2 AND library_id = ? AND decided_by IS NOT NULL
           AND state NOT IN ('queued', 'applied', 'undone', 'kept')
           AND (analysis_id IS NULL OR ? IS NULL OR analysis_id <> ?)
         GROUP BY field, class, state
       ) GROUP BY field, class, state HAVING SUM(n) > 0
       ORDER BY state, field, class`,
    )
    .all(library, analysis, library, analysis, analysis) as {
    field: string;
    class: string;
    state: string;
    n: number;
  }[];
}

/** One count per state over every analysis whose id starts with `prefix` (a pass's runs). */
export function proposalCountsByPrefix(
  db: Database.Database,
  q: { library: string; stage: number; prefix: string; field: string; states: readonly string[] },
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of q.states) out[s] = 0;
  for (const r of db
    .prepare(
      `SELECT state, SUM(n) AS n FROM proposal_counts
       WHERE library_id = ? AND stage = ? AND field = ? AND substr(analysis_id, 1, ?) = ?
         AND state IN (${marks(q.states.length)})
       GROUP BY state`,
    )
    .all(q.library, q.stage, q.field, q.prefix.length, q.prefix, ...q.states) as {
    state: string;
    n: number;
  }[])
    out[r.state] = r.n;
  return out;
}
