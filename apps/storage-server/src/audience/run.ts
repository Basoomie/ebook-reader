/** One run: every book's audience compared with what is saved (worker.ts; in place in tests). */
import type { AudienceBook, AudienceValue } from './rules';
import { audiences, formatOf } from './rules';
import { IMPRINTS } from './labels';
import { readLibrary, type ReadDeps } from './read';
import { readExtra, type Listed } from './extra';
import type { Change, Inherited } from './store';

export interface RunAnswer {
  changes: Change[];
  inherited: Inherited[];
  /** Books of the checked list without a row yet. */
  listed: Listed[];
  /** Books whose extra answer gave way to the rules', which now say something else. */
  overruled: string[];
  /** The light novels nothing speaks about: only they may have an extra answer. */
  noClue: string[];
}

interface Saved {
  book_id: string;
  auto: AudienceValue | null;
  mine: number | null;
  mine_series: 0 | 1;
  mine_at: number | null;
}

/** The volumes one correction covers: the series' books of the same format. */
export const volumesKey = (b: Pick<AudienceBook, 'series' | 'tags'>): string | null =>
  b.series === null ? null : `${b.series}\n${formatOf(b.tags)}`;

export async function runAudience(deps: ReadDeps): Promise<RunAnswer> {
  const { books, works } = await readLibrary(deps);
  const noClue = new Set<string>();
  const now = audiences(books, works, IMPRINTS, noClue);
  const { extra, listed } = readExtra(deps.ttsu, deps.list);
  for (const id of noClue) {
    const value = extra.get(id);
    if (value !== undefined) now.set(id, value);
  }
  const saved = new Map(
    (
      deps.ttsu
        .prepare('SELECT book_id, auto, mine, mine_series, mine_at FROM book_audience')
        .all() as Saved[]
    ).map((r) => [r.book_id, r]),
  );
  const changes: Change[] = [];
  const overruled: string[] = [];
  for (const [id, auto] of now) {
    const before = saved.get(id)?.auto;
    if (before === auto) continue;
    changes.push([id, auto]);
    if (before && before === extra.get(id)) overruled.push(id);
  }
  for (const [id, r] of saved) if (r.auto !== null && !now.has(id)) changes.push([id, null]);

  // A volume that came after you set its series gets your answer (the newest one).
  const series = new Map<string, Saved>();
  for (const b of books) {
    const r = saved.get(b.id);
    const key = volumesKey(b);
    if (!key || !r?.mine || !r.mine_series) continue;
    const best = series.get(key);
    if (!best || (r.mine_at ?? 0) > (best.mine_at ?? 0)) series.set(key, r);
  }
  const inherited: Inherited[] = [];
  if (series.size > 0)
    for (const b of books) {
      const key = volumesKey(b);
      const from = key === null ? undefined : series.get(key);
      if (from && now.has(b.id) && (saved.get(b.id)?.mine ?? null) === null)
        inherited.push([b.id, from.mine as AudienceValue, from.mine_at ?? 0]);
    }
  return { changes, inherited, listed, overruled, noClue: [...noClue] };
}
