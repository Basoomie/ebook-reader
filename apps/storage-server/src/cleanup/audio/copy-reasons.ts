/**
 * Why a new audiobook was not added, for "Copies of books you have" and its filter chips (the
 * user, 2026-12-30). Read only.
 */
import type { listDb } from '../list-search';
import { RULE_NAMES, type RuleId } from './dup-rules';

export const AUDIO_COPY_REASONS = {
  identical: 'Identical files',
  tied: 'Tied on every check',
  yours: 'Yours was better',
  same: 'Same recording',
} as const;

export type AudioCopyReason = keyof typeof AUDIO_COPY_REASONS;

export function audioCopyReason(
  outcome: string,
  /** The dropped arrival copies' comparisons with the kept one. */
  against: { rule?: RuleId | 'tie'; identicalTo?: number | null }[],
): { reason: AudioCopyReason; why: string } {
  if (outcome === 'identical' || against.some((a) => a.identicalTo))
    return { reason: 'identical', why: 'The very same files as the book you have.' };
  const rule = against.find((a) => a.rule !== undefined)?.rule;
  if (rule === 'tie')
    return {
      reason: 'tied',
      why: 'Same recording, and no difference in damage, chapters, files, sound format, bitrate or cover: your copy stays.',
    };
  if (rule !== undefined)
    return { reason: 'yours', why: `Same recording; your copy wins: ${RULE_NAMES[rule]}.` };
  return { reason: 'same', why: 'The same recording as the book you have.' };
}

interface ArrivalRow {
  unit_key: string;
  name: string;
  outcome: string;
  reason: string | null;
  design: string | null;
  detail_json: string;
}

/** A run's copies with their reason, counted and paged. */
export function runAudioCopies(
  db: ReturnType<typeof listDb>,
  o: {
    runId: number;
    analysisId: string | null;
    reason: string | null;
    offset: number;
    limit: number;
    /** The search box's condition on the rows ('' = none). */
    where: string;
  },
): { total: number; items: unknown[]; reasons: { id: string; label: string; n: number }[] } {
  const rows = db
    .prepare(
      `SELECT unit_key, name, outcome, reason, design, detail_json FROM audio_arrivals
       WHERE run_id = ? AND outcome IN ('identical', 'duplicate')${o.where} ORDER BY name`,
    )
    .all(o.runId) as ArrivalRow[];
  const against = db.prepare(
    `SELECT m.against_json FROM audio_dup_copies c
     JOIN audio_dup_members m ON m.copy_id = c.id AND m.role = 'drop'
     WHERE c.analysis_id = ? AND c.copy_key = ?`,
  );
  const all = rows.map((r) => {
    const keys = (JSON.parse(r.detail_json) as { arrivals?: string[] }).arrivals ?? [];
    const compared = keys.flatMap((k) =>
      (against.all(o.analysisId, k) as { against_json: string | null }[]).map((x) =>
        JSON.parse(x.against_json ?? '{}'),
      ),
    );
    return { row: r, ...audioCopyReason(r.outcome, compared) };
  });
  const reasons = (Object.keys(AUDIO_COPY_REASONS) as AudioCopyReason[])
    .map((id) => ({
      id,
      label: AUDIO_COPY_REASONS[id],
      n: all.filter((x) => x.reason === id).length,
    }))
    .filter((x) => x.n > 0);
  const shown = o.reason ? all.filter((x) => x.reason === o.reason) : all;
  return {
    total: shown.length,
    items: shown.slice(o.offset, o.offset + o.limit).map((x) => ({
      ...x.row,
      reason: x.why,
      reasonId: x.reason,
      reasonLabel: AUDIO_COPY_REASONS[x.reason],
    })),
    reasons,
  };
}
