/**
 * The Calibre library's new arrivals runs (calibre_arrival_runs, state 'running'): the run's
 * phase, its compare part (or another phase's part, or the check against another library), the
 * bar's count for the phase, and the wait the run records (step-line.ts waitFor). Only the
 * fields the bar uses are read (json_extract: a big run's progress holds every file's pair).
 */
import { ARRIVAL_ANALYSIS_PREFIX } from '../../cleanup/stage4/analysis';
import { registerProgressSource } from '../registry';
import type { Need, ProgressEntry, ProgressWait, WaitReason } from '../types';
import { aiWait, cleanupLink, libraryName, n, str } from './common';

interface Row {
  id: number;
  library_id: string | null;
  mode: string;
  phase: string;
  waiting: string | null;
  wait_reason: string | null;
  count_json: string | null;
  cmp_stage: string | null;
  cmp_cursor: number | null;
  part_name: string | null;
  part_index: number | null;
  cross_at: number | null;
  cross_stage: string | null;
  cross_cursor: number | null;
  ai_phase: string | null;
  ai_pending: number | null;
  ai_decided: number | null;
  s5_phase: string | null;
  s5_pending: number | null;
  s5_decided: number | null;
}

const SQL = `
  SELECT id, library_id, mode, phase,
    json_extract(progress_json, '$.waiting') AS waiting,
    json_extract(progress_json, '$.wait.reason') AS wait_reason,
    json_extract(progress_json, '$.counts.' || phase) AS count_json,
    json_extract(progress_json, '$.cmp.stage') AS cmp_stage,
    json_extract(progress_json, '$.cmp.cursor') AS cmp_cursor,
    json_extract(progress_json, '$.part.name') AS part_name,
    json_extract(progress_json, '$.part.index') AS part_index,
    json_extract(progress_json, '$.cross.at') AS cross_at,
    json_extract(progress_json, '$.cross.stage') AS cross_stage,
    json_extract(progress_json, '$.cross.cursor') AS cross_cursor,
    json_extract(progress_json, '$.ai.phase') AS ai_phase,
    json_extract(progress_json, '$.ai.pending') AS ai_pending,
    json_extract(progress_json, '$.ai.decided') AS ai_decided,
    json_extract(progress_json, '$.s5.phase') AS s5_phase,
    json_extract(progress_json, '$.s5.pending') AS s5_pending,
    json_extract(progress_json, '$.s5.decided') AS s5_decided
  FROM calibre_arrival_runs WHERE state = 'running' ORDER BY id`;

/** Phases that wait on other entries: the fetch queue, a batch, the apply helper. */
const NEEDS: Record<string, Need[]> = {
  stage4: ['fetch'],
  identify: ['fetch'],
  add: ['apply'],
  convert: ['apply'],
  removals: ['batch'],
  write2: ['batch'],
  write4: ['batch'],
  write5: ['batch'],
  ids: ['fetch', 'batch'],
  move: ['batch'],
  langmove: ['batch'],
};

registerProgressSource({
  id: 'calibre-arrivals',
  tables: ['calibre_arrival_runs'],
  list(env) {
    const db = env.cleanupDb;
    if (!db) return [];
    const rows = db.prepare(SQL).all() as Row[];
    const aiCounts = db.prepare(
      `SELECT state, COUNT(*) AS n FROM ai_requests WHERE run_id = ? GROUP BY state`,
    );
    return rows.map((r): ProgressEntry => {
      let count: { done?: unknown; total?: unknown } = {};
      try {
        count = r.count_json ? (JSON.parse(r.count_json) as typeof count) : {};
      } catch {
        count = {};
      }
      const part =
        r.phase === 'compare'
          ? r.cross_stage && r.cmp_stage === 'decide'
            ? `${r.cmp_stage} › other library ${r.cross_at ?? 0}: ${r.cross_stage}`
            : r.cmp_stage
          : r.part_name;
      let wait: ProgressWait | null =
        r.wait_reason && r.waiting
          ? { reason: r.wait_reason as WaitReason, text: r.waiting }
          : null;
      // Asking the models: every question left out at a provider's batch is a wait (it answers
      // in its own time; the AI layer asks again a batch that stalls).
      if (!wait && (r.phase === 'ai' || r.phase === 'stage5')) {
        const states = Object.fromEntries(
          (aiCounts.all(`${ARRIVAL_ANALYSIS_PREFIX}${r.id}`) as { state: string; n: number }[]).map(
            (x) => [x.state, x.n],
          ),
        );
        wait = aiWait(states);
      }
      const name = libraryName(env, r.library_id);
      return {
        key: `arrivals:${r.library_id ?? ''}:${r.id}`,
        title: `New arrivals run ${r.id}${name ? ` (${name})` : ''}${r.mode === 'analyse' ? ', Preview' : ''}`,
        link: cleanupLink(r.library_id),
        step: str(r.waiting) && !wait ? `${r.phase}: ${r.waiting}` : r.phase,
        part,
        done: n(count.done),
        total: n(count.total),
        marks: [
          r.cmp_cursor,
          r.part_index,
          r.cross_at,
          r.cross_cursor,
          r.ai_phase,
          r.ai_pending,
          r.ai_decided,
          r.s5_phase,
          r.s5_pending,
          r.s5_decided,
        ],
        wait,
        needs: NEEDS[r.phase] ?? [],
      };
    });
  },
});
