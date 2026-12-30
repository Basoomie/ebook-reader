/**
 * Why a new file was not added, for "Copies of books you have" and its filter chips (the user,
 * 2026-12-30). Read only.
 */
import type { listDb } from '../list-search';
import type { BestCopy } from '../stage3-rules';

export const COPY_REASONS = {
  identical: 'Identical file',
  tied: 'Tied on every check',
  yours: 'Yours was better',
  chosen: 'Your choice',
  twice: 'Twice in this run',
  other: 'Another reason',
} as const;

export type CopyReason = keyof typeof COPY_REASONS;

const MEASURE_WORDS: Record<string, string> = {
  text: 'more text',
  images: 'better pictures',
  ruby: 'furigana',
  toc: 'a table of contents',
  cover: 'a bigger cover',
};

interface CopyRow {
  id: number;
  outcome: string;
  calibre_id: number | null;
  detail: string | null;
  best: string | null;
}

export function copyReason(r: Omit<CopyRow, 'id'>): { reason: CopyReason; why: string } {
  if (r.outcome === 'identical')
    return {
      reason: 'identical',
      why:
        r.calibre_id === null
          ? 'The very same file as another one in this run.'
          : 'The very same file as the book you have.',
    };
  if (r.detail?.startsWith('You chose')) return { reason: 'chosen', why: `${r.detail}.` };
  if (r.calibre_id === null)
    return { reason: 'twice', why: 'The same book as another new file in this run.' };
  const best = r.best ? (JSON.parse(r.best) as BestCopy) : null;
  if (best?.by === 'tie')
    return {
      reason: 'tied',
      why: 'Same text, and no difference in pictures, cover, furigana or contents: your older copy stays.',
    };
  if (best?.by === 'measures') {
    const better = best.measures
      .filter((m) => m.winner !== 'tie')
      .map((m) => MEASURE_WORDS[m.name])
      .filter(Boolean);
    return {
      reason: 'yours',
      why: `Same text, and your copy has ${better.join(' and ') || 'the better file'}.`,
    };
  }
  return { reason: 'other', why: r.detail ?? '' };
}

/** A run's copies (identical files and the same text), with their reason, counted and paged. */
export function runCopies(
  db: ReturnType<typeof listDb>,
  o: { runId: number; reason: string | null; offset: number; limit: number; where: string },
): { total: number; items: unknown[]; reasons: { id: CopyReason; label: string; n: number }[] } {
  const rows = db
    .prepare(
      `SELECT f.id, f.outcome, f.calibre_id, f.detail,
         (SELECT json_extract(v.value, '$.best')
            FROM json_each(f.facts_json, '$.verdicts') v
            WHERE json_extract(v.value, '$.otherKey') = f.calibre_id LIMIT 1) AS best
       FROM calibre_arrival_files AS f INDEXED BY calibre_arrival_files_run
       WHERE f.run_id = ? AND f.outcome IN ('duplicate', 'identical') AND f.gone_at IS NULL${o.where}
       ORDER BY f.outcome, f.id`,
    )
    .all(o.runId) as CopyRow[];
  const all = rows.map((r) => ({ id: r.id, ...copyReason(r) }));
  const reasons = (Object.keys(COPY_REASONS) as CopyReason[])
    .map((id) => ({ id, label: COPY_REASONS[id], n: all.filter((x) => x.reason === id).length }))
    .filter((x) => x.n > 0);
  const shown = o.reason ? all.filter((x) => x.reason === o.reason) : all;
  const page = shown.slice(o.offset, o.offset + o.limit);
  const full = db.prepare(
    `SELECT id, pair_key, rel_path, size, mtime_ms, format, kind, outcome, detail, calibre_id,
       calibre_uuid, calibre_library_id, run_id, decided_at, archive_id,
       json_extract(facts_json, '$.title') AS title
     FROM calibre_arrival_files WHERE id = ?`,
  );
  return {
    total: shown.length,
    items: page.map((x) => ({
      ...(full.get(x.id) as object),
      detail: x.why,
      reason: x.reason,
      reasonLabel: COPY_REASONS[x.reason],
    })),
    reasons,
  };
}
