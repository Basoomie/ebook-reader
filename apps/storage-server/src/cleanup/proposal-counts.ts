/**
 * Counts of proposals and of new arrivals' files, read from the tables cleanup.db 49's triggers
 * keep (proposal_counts, arrival_file_counts) instead of counting the rows on every page poll
 * (the server's stalls, part 3, 2026-11-30: 1-2 s a call on the loaded NAS). The same numbers as
 * COUNT(*) over the rows, kept up to date by every insert, update and delete.
 */
import type Database from 'better-sqlite3';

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
