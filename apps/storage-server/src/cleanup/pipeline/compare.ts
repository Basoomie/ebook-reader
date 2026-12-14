/**
 * One pipeline, the proof "scoped = whole": a step run on the daily run's books only must give
 * each of those books exactly what the step's whole-library run gives it. Both runs' results are
 * a map from a book (its Calibre uuid) to the step's outcome rows for it; this compares the two
 * for the scoped books and lists every difference. Pure: `scripts/pipeline-whole.ts` makes the
 * whole-library side on a working copy, a work package's scoped run the other.
 */

/** A step's outcome for the books it looked at: uuid -> its rows (any JSON), in any order. */
export type StepResults = Record<string, unknown[]>;

export interface ResultDifference {
  uuid: string;
  /** `missing`: the scoped run has nothing for a book the whole run changed; `extra`: the reverse. */
  kind: 'missing' | 'extra' | 'different';
  whole: unknown[];
  scoped: unknown[];
}

/** A value with its object keys in order, so two equal results print the same text. */
export function canonical(v: unknown): string {
  const sort = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sort);
    if (x && typeof x === 'object') {
      const o = x as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(o)
          .sort()
          .map((k) => [k, sort(o[k])]),
      );
    }
    return x;
  };
  return JSON.stringify(sort(v));
}

const rowsOf = (rows: unknown[] | undefined) => (rows ?? []).map(canonical).sort();

/**
 * The differences between the whole-library run and the scoped run for `books` (the scoped
 * run's books; every book of either side when omitted). Empty = the scoped run is proven equal.
 */
export function compareResults(
  whole: StepResults,
  scoped: StepResults,
  books?: Iterable<string>,
): ResultDifference[] {
  const uuids = [...new Set(books ?? [...Object.keys(whole), ...Object.keys(scoped)])].sort();
  const out: ResultDifference[] = [];
  for (const uuid of uuids) {
    const w = rowsOf(whole[uuid]);
    const s = rowsOf(scoped[uuid]);
    if (w.length === s.length && w.every((x, i) => x === s[i])) continue;
    out.push({
      uuid,
      kind: s.length === 0 ? 'missing' : w.length === 0 ? 'extra' : 'different',
      whole: whole[uuid] ?? [],
      scoped: scoped[uuid] ?? [],
    });
  }
  return out;
}
